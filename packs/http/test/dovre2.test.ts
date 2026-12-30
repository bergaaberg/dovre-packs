/** The HTTP client on Dovre 2.0's contract, in its real app, against a made-up API on this machine: found, filled in, sent there or to test and nowhere else, and never logged. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { recentActions, startPacks } from "dovre/canary/sdk-testing.ts";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import { type Back, createHttpPack2, isPasted, type KeptRow, type Listed, type Opened, type Outcome, type SentRow } from "../dovre2.ts";
import { addressesOf, findApis, prefixOf, search } from "../found.ts";
import { createSend, loopback, MAX_ANSWER, pretty, type Request, type Send } from "../wire.ts";

const SECRET = "tok-very-private";
const SPEC = {
  openapi: "3.1.0", info: { title: "Orders" }, servers: [{ url: "http://localhost/v2" }],
  components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } },
  paths: {
    "/orders": { get: { summary: "List orders", parameters: [{ name: "status", in: "query", schema: { type: "string" } }, { name: "limit", in: "query", required: true, schema: { type: "integer" } }] } },
    "/orders/{orderId}": {
      get: { summary: "One order", security: [{ key: [] }], parameters: [{ name: "orderId", in: "path", required: true, schema: { type: "integer" } }, { name: "X-Trace", in: "header" }] },
      delete: { summary: "Cancel an order", parameters: [{ name: "orderId", in: "path", required: true }] },
    },
    "/orders/{orderId}/refund": { post: { summary: "Refund an order", parameters: [{ name: "orderId", in: "path", required: true }], requestBody: { content: { "application/json": { example: { reason: "damaged", amount: 1249 } } } } } },
    "/login": { post: { requestBody: { content: { "application/x-www-form-urlencoded": { schema: { type: "object", properties: { user: {}, pass: {} } } } } } } },
    "/photo": { post: { requestBody: { content: { "multipart/form-data": {} } } } },
  },
};

/** An API on this machine that says what it got. */
async function api(t: TestContext) {
  const got: { line: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const answers: Record<string, (res: http.ServerResponse) => void> = {
    "/v2/orders/9": (res) => res.writeHead(200, { "content-type": "application/json" }).end('{"id":12345678901234567890,"name":"</script><b>x","none":[],"lines":[{"sku":"A"}]}'),
    "/v2/orders/404": (res) => res.writeHead(404, { "content-type": "application/problem+json" }).end('{"title":"No such order"}'),
    "/v2/orders/302": (res) => res.writeHead(302, { location: "https://elsewhere.example/" }).end(),
    "/zip": (res) => res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }).end(gzipSync("unpacked")),
    "/big": (res) => res.writeHead(200, { "content-type": "text/plain" }).end("x".repeat(MAX_ANSWER + 5000)),
    "/bytes": (res) => res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([1, 0, 2])),
    "/slow": () => {},
    "/broken": (res) => res.destroy(),
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      got.push({ line: `${req.method} ${req.url}`, headers: req.headers, body });
      const say = answers[req.url!.split("?")[0]!];
      if (say) say(res);
      else res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { got, origin: `http://localhost:${(server.address() as AddressInfo).port}` };
}

function folder(t: TestContext, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "dovre-http-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const settings = (origin: string) => JSON.stringify({ profiles: { api: { applicationUrl: origin, environmentVariables: { Db: `Password=${SECRET}` } } } });

async function start(t: TestContext, o: { spec?: unknown; local?: string; descriptions?: Record<string, string>; onTest?: (r: Request) => Awaited<ReturnType<Send>>; now?: () => number; keep?: string } = {}) {
  const { got, origin } = await api(t);
  const dir = folder(t, {
    "orders-api/.git/HEAD": "", "orders-api/src/openapi.json": `\ufeff${JSON.stringify(o.spec ?? SPEC)}`, "orders-api/src/Api/Properties/launchSettings.json": settings(o.local ?? origin),
    "billing-api/.git/HEAD": "", "billing-api/Properties/launchSettings.json": settings("https://localhost:7001"),
    "orders-worktree/.git": "gitdir: elsewhere", "orders-worktree/openapi.json": JSON.stringify(SPEC),
    "broken-api/.git/HEAD": "", "broken-api/openapi.json": "{}",
  });
  const real = createSend({ timeoutMs: 400 });
  const toTest: Request[] = [];
  const pack = createHttpPack2({
    dir, test: { "Orders-API": "https://orders.test.example.com" }, testOrigins: ["https://other.test.example.com"], descriptions: o.descriptions, keep: o.keep,
    send: async (r, how) => {
      if (loopback(r.url.hostname)) return real(r, how);
      toTest.push(r);
      if (o.onTest) return o.onTest(r);
      return { status: 200, reason: "OK", ms: 1, size: 2, cut: false, type: "application/json", headers: [], text: "{}", binary: false };
    },
  });
  const app = await startPacks([pack], { now: o.now });
  const call = async <T>(name: string, input: unknown) => {
    const r = await app.call("http", name, input);
    return { said: r!.values.at(-1) as T, error: r!.error };
  };
  const open = async (input: unknown) => (await call<Opened & { no?: string }>("open", input)).said;
  const get = async (input: object) => (await call<Outcome>("get", input)).said as Record<string, any>;
  const send = (input: object) => call<Record<string, any>>("send", input);
  return { ...app, get2: app.get, got, origin, dir, toTest, call, open, get, sendIt: send };
}
const ONE = "GET /orders/{orderId} orders-api";
const REFUND = "POST /orders/{orderId}/refund orders-api";

test("the checkouts' APIs are found, a worktree isn't one, and a settings file gives its address only", async (t) => {
  const d = await start(t);
  const found = await findApis(d.dir, {});
  assert.deepEqual(found.map((a) => [a.name, a.ops.length, a.local, Boolean(a.problem)]), [
    ["billing-api", 0, "https://localhost:7001", false], ["broken-api", 0, undefined, true], ["orders-api", 6, `${d.origin}/v2`, false],
  ]);
  assert.ok(!JSON.stringify(found).includes(SECRET));
  const home = d.host.current().get("packs http")!;
  assert.equal(home.summary, "6 requests in 1 API");
  assert.match(JSON.stringify(home), /broken-api/);
  assert.ok(![...d.host.current().values()].some((v) => JSON.stringify(v).includes(SECRET)));
  await assert.rejects(findApis(join(d.dir, "nope"), {}), "a folder that's gone is a failure, not no APIs");
});

const answer = (text: string, more: object = {}) => ({ status: 200, reason: "OK", ms: 1, size: text.length, cut: false, type: "application/json", headers: [], text, binary: false, ...more });
const DEPLOYED = JSON.stringify({ openapi: "3.1.0", servers: [{ url: "/v3" }], paths: { "/deployed/{id}": { get: { summary: "Only on test" } } } });
const AT = "https://orders.test.example.com/openapi/v1.json";

test("a description on test wins over the checkout's file, and one that fails says so and keeps what it had", async (t) => {
  let say: Awaited<ReturnType<Send>> = answer(`<title>${SECRET}</title>`);
  const d = await start(t, { descriptions: { "orders-API": AT }, onTest: () => say });
  const find = async (q: string) => (await d.call<ReturnType<typeof search>>("find", q)).said.hits.map((h) => h.id);
  const orders = () => JSON.stringify([...d.host.current().values()].find((v) => v.title === "orders-api"));
  const again = async () => {
    const asked = d.toTest.length;
    const a = d.host.current().get("packs http")!.actions!.find((x) => x.id === "read")!;
    await d.act({ command: "packs http", actionId: a.id, op: a.op, version: a.version });
    assert.equal(d.toTest.length, asked + 1);
  };

  assert.deepEqual(d.toTest.map((r) => [r.method, r.url.href]), [["GET", AT]]);
  assert.deepEqual(await find("refund"), [REFUND], "never read, so the file stands in");
  assert.match(orders(), /isn't an OpenAPI description.*file in the checkout/);
  assert.ok(!orders().includes(SECRET), "what it answered isn't said back");

  say = answer(`\ufeff${DEPLOYED}`);
  await again();
  assert.deepEqual([await find("refund"), await find("deployed")], [[], ["GET /deployed/{id} orders-api"]]);
  assert.doesNotMatch(orders(), /Not up to date/);
  assert.deepEqual((await d.open({ id: "GET /deployed/{id} orders-api" })).at, { local: `${d.origin}/v3`, test: "https://orders.test.example.com/v3" });

  for (const [bad, why] of [[answer("", { status: 503 }), /answered 503/], [answer(DEPLOYED, { cut: true }), /too big/], [{ failed: "Nothing answers there.", down: true }, /Nothing answers/]] as const) {
    say = bad;
    await again();
    assert.match(orders(), why);
    assert.match(orders(), /one from before/);
    assert.deepEqual(await find("deployed"), ["GET /deployed/{id} orders-api"]);
  }
});

test("a description is asked for once an hour, and one that failed the next time round", async (t) => {
  const clock = { now: Date.UTC(2026, 11, 29, 8) };
  let say: Awaited<ReturnType<Send>> = answer(DEPLOYED);
  const d = await start(t, { descriptions: { "orders-api": AT }, onTest: () => say, now: () => clock.now });
  const later = async (minutes: number) => {
    clock.now += minutes * 60_000;
    await d.host.refresh();
    return d.toTest.length;
  };
  assert.deepEqual([await later(11), await later(11)], [1, 1]);
  say = answer("", { status: 500 });
  assert.deepEqual([await later(40), await later(11)], [2, 3]);
});

test("a description is only asked for on test or this machine, and an API needs no checkout for it", async (t) => {
  const { origin } = await api(t);
  const d = await start(t, { descriptions: { evil: "https://api.example.com/openapi.json", bad: "nonsense", here: `${origin}/v2/orders/9`, "far-api": "https://other.test.example.com/o.json" }, onTest: () => answer(DEPLOYED) });
  assert.deepEqual(d.toTest.map((r) => r.url.href), ["https://other.test.example.com/o.json"]);
  const page = JSON.stringify([...d.host.current().values()]);
  assert.match(page, /isn't known to be test/);
  assert.match(page, /isn't a whole one/);
  assert.match(page, /answered isn't an OpenAPI description/);
  assert.deepEqual((await d.open({ id: "GET /deployed/{id} far-api" })).at, { test: "https://other.test.example.com/v3" });
});

test("a checkout with many descriptions has them all, and says when some are left out", async (t) => {
  const spec = (n: number) => JSON.stringify({ openapi: "3.0.0", paths: { [`/p${n}?a={a}`]: { get: {} } } });
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`x/p${i}/openapi-p${i}.json`, spec(i)]));
  assert.equal((await findApis(folder(t, { "x/.git/HEAD": "", ...many(12) }), {})).flatMap((a) => a.ops).length, 12);
  const over = await findApis(folder(t, { "x/.git/HEAD": "", ...many(32) }), {});
  assert.equal(over.flatMap((a) => a.ops).length, 30);
  assert.match(over.find((a) => a.problem)!.problem!, /Left out: 2\./);
});

test("addresses: this machine's only, https first, and a description's own path before the rest", () => {
  assert.deepEqual(addressesOf(`{"applicationUrl": "http://+:5000;https://localhost:5001;https://api.example.com;ftp://localhost", "x":{"applicationUrl":"http://127.0.0.1:80/a"}}`), ["https://localhost:5001", "http://localhost:5000", "http://127.0.0.1"]);
  assert.deepEqual(["https://x.example/v2/", "/v3", "http://localhost", "", "https://{env}.example/a"].map(prefixOf), ["/v2", "/v3", "", "", ""]);
  assert.deepEqual(["localhost", "127.0.0.1", "127.9.9.9", "[::1]"].map(loopback), [true, true, true, true]);
  assert.deepEqual(["localhost.example.com", "127.0.0.1.example.com", "10.0.0.1", "[::2]", "0.0.0.0", ""].map(loopback), [false, false, false, false, false, false]);
});

test("find takes words in any order, and has the ones in a path first", async (t) => {
  const d = await start(t);
  const find = async (q: unknown) => (await d.call<ReturnType<typeof search>>("find", q)).said;
  assert.deepEqual((await find("refund order")).hits.map((h) => h.path), ["/orders/{orderId}/refund"]);
  assert.deepEqual((await find("orders")).hits.map((h) => `${h.method} ${h.path}`).slice(0, 2), ["GET /orders", "DELETE /orders/{orderId}"]);
  assert.deepEqual((await find("cancel")).hits.map((h) => h.method), ["DELETE"]);
  for (const q of ["", "  ", "nothing here", null, { a: 1 }, "x".repeat(2000)]) assert.deepEqual(await find(q), { hits: [], more: 0 });
  assert.equal(search(await findApis(d.dir, {}), "orders", 2).more, 2 + 1 + 1);
});

test("the page lists the APIs there are, and looking again asks for the descriptions once more", async (t) => {
  const d = await start(t, { descriptions: { "orders-api": AT }, onTest: () => answer("", { status: 503 }) });
  const listed = (await d.call<Listed[]>("apis", null)).said;
  assert.deepEqual(listed.map((a) => [a.name, a.count, a.local, a.test, Boolean(a.problem)]), [["broken-api", 0, false, false, true], ["orders-api", 6, true, true, true]]);
  assert.ok(!JSON.stringify(listed).includes(SECRET));
  assert.equal((await d.call("look", null)).error, undefined);
  assert.equal(d.toTest.length, 2);
});

test("a body that can be left out still starts from what it holds, not from null", async (t) => {
  const schema = { oneOf: [{ type: "null" }, { type: "object", properties: { age: { type: ["null", "integer"] } } }] };
  const d = await start(t, { spec: { openapi: "3.1.0", paths: { "/user": { post: { requestBody: { content: { "application/json": { schema } } } } } } } });
  assert.deepEqual(JSON.parse((await d.open({ id: "POST /user orders-api" })).body!.text), { age: 0 });
});

test("a request comes with its gaps, what it can be asked, and a body to start from", async (t) => {
  const d = await start(t);
  const one = await d.open({ id: ONE });
  assert.deepEqual([one.method, one.path, one.at], ["GET", "/orders/{orderId}", { local: `${d.origin}/v2`, test: "https://orders.test.example.com/v2" }]);
  assert.deepEqual(one.gaps.map((g) => g.name), ["orderId"]);
  assert.equal(one.headers, "X-Trace: ");
  assert.equal(one.signIn, true);
  assert.equal(one.body, undefined);
  assert.deepEqual((await d.open({ id: "GET /orders orders-api" })).query.map((q) => [q.name, q.required]), [["status", false], ["limit", true]]);
  assert.deepEqual(JSON.parse((await d.open({ id: REFUND })).body!.text), { reason: "damaged", amount: 1249 });
  assert.deepEqual((await d.open({ id: "POST /login orders-api" })).body, { text: "user=\npass=", kind: "form" });
  assert.match((await d.open({ id: "POST /photo orders-api" })).notes.join(), /can't be sent from here yet/);
  for (const input of [null, {}, { id: "GET /nope orders-api" }, { id: 1 }, "x"]) assert.ok((await d.open(input)).no);
});

test("what's typed goes where it belongs, encoded, and long numbers come back as they were", async (t) => {
  const d = await start(t);
  const nine = await d.get({ id: ONE, where: "local", path: { orderId: " 9 " }, headers: `Authorization: Bearer ${SECRET}\nX-Trace: ` });
  assert.equal(nine.answer.status, 200);
  assert.equal(nine.answer.text, '{\n  "id": 12345678901234567890,\n  "name": "</script><b>x",\n  "none": [],\n  "lines": [\n    {\n      "sku": "A"\n    }\n  ]\n}');
  assert.equal(d.got[0]!.headers.authorization, `Bearer ${SECRET}`);
  assert.ok(!("x-trace" in d.got[0]!.headers), "a header left empty isn't sent");

  await d.get({ id: ONE, path: { orderId: "a/../b?c#d" } });
  await d.get({ id: "GET /orders orders-api", query: { status: "a&b=c", limit: "2", other: "no" } });
  const refund = await d.sendIt({ id: REFUND, path: { orderId: "9" }, body: '{"amount": 1}' });
  await d.sendIt({ id: "POST /login orders-api", body: "user=a b\npass=x&y=z" });
  assert.deepEqual(d.got.slice(1).map((g) => g.line), ["GET /v2/orders/a%2F..%2Fb%3Fc%23d", "GET /v2/orders?status=a%26b%3Dc&limit=2", "POST /v2/orders/9/refund", "POST /v2/login"]);
  assert.equal(refund.error, undefined);
  assert.deepEqual([d.got[3]!.body, d.got[3]!.headers["content-type"]], ['{"amount": 1}', "application/json"]);
  assert.equal(d.got[4]!.body, "user=a%20b&pass=x%26y%3Dz");

  assert.equal((await d.get({ id: ONE, path: { orderId: "404" } })).answer.status, 404);
  const moved = (await d.get({ id: ONE, path: { orderId: "302" } })).answer;
  assert.equal(moved.status, 302, "shown, and not followed");
});

test("nothing half filled in is sent, and nothing goes past what the description has", async (t) => {
  const d = await start(t);
  const at = { orderId: "9" };
  for (const [input, why] of [
    [{ id: ONE }, /Fill in orderId/], [{ id: ONE, path: { orderId: " " } }, /Fill in orderId/], [{ id: ONE, path: { orderId: ".." } }, /can't be \.\./],
    [{ id: "GET /orders orders-api" }, /Fill in limit/], [{ id: "GET /nope orders-api" }, /isn't in any description/],
    [{ id: ONE, path: at, headers: "Host: evil.example" }, /set by the connection/], [{ id: ONE, path: at, headers: "nonsense" }, /one to a line/],
    [{ id: ONE, path: at, headers: "X-A: \u2603" }, /can't be sent/], [null, /isn't a request/], [{ id: REFUND, path: at }, /POST isn't sent this way/],
  ] as const) assert.match((await d.get(input as object)).no, why);
  const bad = await d.sendIt({ id: REFUND, path: at, body: "{nope" });
  assert.match(bad.said.no, /isn't valid JSON/);
  assert.ok(bad.error, "refused, so Dovre's list of writes doesn't say it went well");
  assert.match((await d.sendIt({ id: ONE, path: at })).said.no, /GET isn't sent this way/);
  assert.deepEqual(d.got, []);
});

test("only this machine and known test addresses get a request, pasted ones too", async (t) => {
  const d = await start(t);
  const evil = ["https://api.example.com/", "https://orders.test.example.com.evil.example/", "http://orders.test.example.com/", "https://orders.test.example.com:8443/", "http://10.0.0.1/", "http://localhost.evil.example/", "http://169.254.169.254/", "https://me:pw@orders.test.example.com/", "ftp://localhost/", "file:///etc/passwd"];
  for (const url of evil) {
    const no = (await d.get({ method: "GET", url, headers: "" })).no;
    assert.ok(no, url);
    assert.ok(!no.includes("pw"), "a password in it isn't said back");
    assert.ok((await d.open({ text: `curl '${url}'` })).no, url);
  }
  assert.deepEqual([d.got, d.toTest], [[], []]);

  await d.get({ id: ONE, where: "test", path: { orderId: "9" } });
  await d.get({ method: "GET", url: "https://other.test.example.com/a", headers: "" });
  assert.deepEqual(d.toTest.map((r) => r.url.href), ["https://orders.test.example.com/v2/orders/9", "https://other.test.example.com/a"]);
  assert.deepEqual(d.got, []);
});

test("a pasted curl or URL opens as it is", async (t) => {
  const d = await start(t);
  assert.deepEqual(["curl x", " https://a", "orders", "curling"].map(isPasted), [true, true, false, false]);
  const curl = await d.open({ text: `curl -X PUT '${d.origin}/a?b=1' \\\n  -H 'X-Key: k' -H 'Accept-Encoding: br' --json '{"a":1}'` });
  assert.deepEqual([curl.method, curl.path, curl.body!.text, curl.body!.kind], ["PUT", `${d.origin}/a?b=1`, '{\n  "a": 1\n}', "json"]);
  assert.doesNotMatch(curl.headers, /encoding/i);
  const r = await d.sendIt({ method: curl.method, url: curl.path, headers: curl.headers, body: curl.body!.text });
  assert.equal(r.said.answer.status, 200);
  assert.deepEqual([d.got[0]!.line, d.got[0]!.headers["x-key"]], ["PUT /a?b=1", "k"]);
  assert.equal((await d.open({ text: `${d.origin}/it's?x='y'` })).path, `${d.origin}/it%27s?x=%27y%27`);
  assert.ok((await d.open({ text: "curl 'unclosed" })).no);
});

test("no answer says whether it may have gone through", async (t) => {
  const d = await start(t);
  const url = (path: string) => ({ url: d.origin + path, headers: "" });
  assert.deepEqual(await d.get({ method: "GET", ...url("/slow") }), { failed: "No answer in 0 seconds.", down: false, mayHave: false });
  const slow = await d.sendIt({ method: "POST", ...url("/slow") });
  assert.deepEqual([slow.said.mayHave, Boolean(slow.error)], [true, true]);
  assert.equal((await d.sendIt({ method: "POST", ...url("/broken") })).said.mayHave, true);
  const down = (await d.sendIt({ method: "POST", url: "http://localhost:1/", headers: "" })).said;
  assert.deepEqual(down, { failed: "Nothing answers there.", down: true, mayHave: false });

  const answer = async (path: string) => (await d.get({ method: "GET", ...url(path) })).answer;
  assert.equal((await answer("/zip")).text, "unpacked");
  assert.deepEqual(((a) => [a.cut, a.size, a.text.length])(await answer("/big")), [true, MAX_ANSWER, MAX_ANSWER]);
  assert.deepEqual(((a) => [a.binary, a.text])(await answer("/bytes")), [true, ""]);
});

test("a page that's left stops its request", async (t) => {
  const { origin, got } = await api(t);
  const stop = new AbortController();
  const waiting = createSend()({ method: "GET", url: new URL(`${origin}/slow`), headers: [] }, { signal: stop.signal, now: Date.now });
  while (!got.length) await new Promise((r) => setTimeout(r, 5));
  stop.abort();
  assert.deepEqual(await waiting, { failed: "It was stopped.", down: false });
});

test("Dovre lists that a write ran and how it went, and nothing keeps what was in it", async (t) => {
  const d = await start(t);
  const headers = `Authorization: Bearer ${SECRET}`;
  await d.get({ id: ONE, path: { orderId: SECRET }, headers });
  await d.sendIt({ id: REFUND, path: { orderId: SECRET }, headers, body: `{"a":"${SECRET}"}` });
  await d.sendIt({ method: "POST", url: `http://localhost:1/${SECRET}`, headers, body: SECRET });
  const listed = await recentActions(d.db, 10) as { kind: string; ok: unknown }[];
  assert.deepEqual(listed.map((a) => [a.kind, Boolean(a.ok)]).reverse(), [["http.send", true], ["http.send", false]]);
  const kept = JSON.stringify([listed, d.lines, [...d.host.current().values()]]);
  assert.ok(!kept.includes(SECRET));
});

test("hostile text in a description stays text", async (t) => {
  const path = `/a/{${H.replace(/[{}/\s]/g, "")}}`;
  const d = await start(t, { spec: { openapi: "3.0.0", info: { title: H }, paths: { [path]: { get: { summary: H, tags: [H], parameters: [{ name: H, in: "query", description: H }] } }, "/ok": { get: { summary: H } } } } });
  for (const command of ["packs http", ...[...d.host.current().values()].filter((v) => v.pack === "http" && v.layout === "detail").map((v) => v.command)]) {
    const page = await (await d.get2(command)).text();
    assert.ok(!page.includes(H), command);
  }
  const { hits } = (await d.call<ReturnType<typeof search>>("find", "/ok")).said;
  assert.equal(hits[0]!.about, H.replace(/[\r\n\t]+/g, " ").trim().slice(0, 120));
});

test("pretty leaves what isn't JSON alone, and changes no value", () => {
  assert.equal(pretty("a: b"), "a: b");
  assert.equal(pretty('"a\\"{,"'), '"a\\"{,"');
  const long = '{"a":1.10,"b":[1e5,true,null,"x:,[]"],"c":{},"d":""}';
  assert.equal(pretty(long).replace(/\n\s*/g, "").replace(/": /g, '":'), long);
});

test("an answer's ids lead to the requests that take them, asked by name and never kept", async (t) => {
  const d = await start(t);
  const ask = async (input: unknown) => (await d.call<{ id: string; gap: string }[][]>("follow", input)).said;
  const [id, named, none] = await ask({ id: "GET /orders orders-api", fields: [["id"], ["orderId", H], [H, H]] }) as [{ id: string; gap: string }[], unknown[], unknown[]];
  assert.deepEqual(id.map((x) => [x.id, x.gap]), [[ONE, "orderId"], ["DELETE /orders/{orderId} orders-api", "orderId"], [REFUND, "orderId"]]);
  assert.deepEqual([named.length, none.length], [3, 0]);
  for (const bad of [undefined, null, [], { fields: "id" }]) assert.deepEqual(await ask(bad), []);
  assert.equal(d.got.length, 0, "nothing is sent by asking");
  assert.equal((await recentActions(d.db)).length, 0);
});

test("what was sent today comes back with its answer, and is in no log, page or file", async (t) => {
  let at = new Date(2026, 5, 1, 12).getTime();
  const keep = join(folder(t, {}), "http");
  const d = await start(t, { keep, now: () => at });
  const list = async () => (await d.call<SentRow[]>("sent", undefined)).said;
  const again = async (n: unknown) => (await d.call<Back & { no?: string }>("again", n)).said;
  const headers = `Authorization: Bearer ${SECRET}`;
  await d.get({ id: ONE, where: "local", path: { orderId: "9" }, headers });
  await d.sendIt({ id: REFUND, where: "test", path: { orderId: "a/b" }, headers, body: '{"reason":"x"}' });
  await d.get({ id: ONE, where: "local", path: {} });
  await d.get({ method: "GET", url: `${d.origin}/zip?q=1`, headers: "X-A: 1" });
  await d.sendIt({ method: "POST", url: "http://localhost:1/x", headers: "", body: "b" });
  assert.deepEqual((await list()).map((x) => [x.method, x.line, x.where, x.status ?? x.failed]), [
    ["POST", "/x", "", "Nothing answers there."], ["GET", "/zip?q=1", "", 200], ["POST", "/v2/orders/a%2Fb/refund", "test", 200], ["GET", "/v2/orders/9", "local", 200],
  ], "the one that was refused was never sent");
  assert.ok(!JSON.stringify(await list()).includes(SECRET), "the list has no headers or answers");
  const [, zip, refund, one] = await list();
  const back = await again(one!.n);
  assert.deepEqual([back.opened.id, back.where, back.filled.path, back.filled.headers, back.sent!.at], [ONE, "local", { orderId: "9" }, headers, at]);
  assert.match((back.sent!.outcome as { answer: { text: string } }).answer.text, /12345678901234567890/);
  assert.equal((await again(refund!.n)).filled.body, '{"reason":"x"}');
  assert.equal((await again(zip!.n)).opened.path, `${d.origin}/zip?q=1`);
  assert.equal(d.got.length, 2, "nothing is sent by opening one");
  for (const bad of [0, "1", null, {}]) assert.ok((await again(bad)).no);
  const pages = JSON.stringify([d.lines, await recentActions(d.db, 20), [...d.host.current().values()]]);
  for (const s of [SECRET, "a%2Fb", "12345678901234567890"]) assert.ok(!pages.includes(s), s);
  assert.ok(!existsSync(keep), "nothing's on disk until something is kept");
  at += 86_400_000;
  assert.deepEqual(await list(), []);
  assert.ok((await again(one!.n)).no);
});

test("a request is kept as a file, without what signs anyone in, and opens as it was", async (t) => {
  const keep = join(folder(t, {}), "http");
  const d = await start(t, { keep });
  const keepIt = async (input: object) => (await d.call<{ id: string; hash: string; name: string; left: string[]; no?: string }>("keep", input)).said;
  const reopen = async (id: unknown) => (await d.call<Back & { no?: string }>("reopen", id)).said;
  const file = (id: string) => readFileSync(join(keep, `${id}.http`), "utf8");
  const k = await keepIt({ id: REFUND, where: "test", path: { orderId: "a/b 9" }, headers: `Authorization: Bearer ${SECRET}\nX-Trace: 7`, body: `{\n  "amount": 12345678901234567890,\n  "password": "${SECRET}"\n}`, name: "Refund, \n### twice" });
  assert.deepEqual([k.id, k.name, k.left], ["refund-twice", "Refund, ### twice", ["Authorization", "password"]]);
  assert.equal(file(k.id), `### Refund, ### twice\n# @from ${REFUND}\nPOST https://orders.test.example.com/v2/orders/a%2Fb%209/refund\nContent-Type: application/json\nAuthorization:\nX-Trace: 7\n\n{\n  "amount": 12345678901234567890,\n  "password": ""\n}\n`);
  const back = await reopen(k.id);
  assert.deepEqual([back.opened.id, back.where, back.filled, back.kept!.name], [REFUND, "test", { path: { orderId: "a/b 9" }, query: {}, headers: "Content-Type: application/json\nAuthorization:\nX-Trace: 7", body: '{\n  "amount": 12345678901234567890,\n  "password": ""\n}' }, k.name]);

  // Half filled in, a query, a form, and a pasted one.
  const half = await keepIt({ id: "GET /orders orders-api", where: "local", query: { status: "a&b", nope: "1" }, headers: "" });
  assert.deepEqual((await reopen(half.id)).filled.query, { status: "a&b" });
  assert.deepEqual((await reopen((await keepIt({ id: ONE, where: "local", path: {}, headers: "" })).id)).filled.path, { orderId: "" });
  const form = await keepIt({ id: "POST /login orders-api", where: "local", headers: "", body: `user=Å & b\npass=${SECRET}` });
  assert.deepEqual([form.left, (await reopen(form.id)).filled.body], [["pass"], "user=Å & b\npass="]);
  const pasted = await keepIt({ method: "POST", url: `${d.origin}/x?api_key=${SECRET}&n=1`, headers: "", body: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc and more" });
  assert.deepEqual([(await reopen(pasted.id)).opened.path, (await reopen(pasted.id)).filled.body], [`${d.origin}/x?api_key=&n=1`, " and more"]);
  assert.ok((await keepIt({ method: "GET", url: "https://elsewhere.example/", headers: "" })).no);
  assert.ok(!readdirSync(keep).some((f) => file(f.slice(0, -5)).includes(SECRET)));

  // The same name again is another file, and saving over one needs it to be as it was.
  assert.equal((await keepIt({ id: REFUND, path: {}, headers: "", name: "Refund twice" })).id, "refund-twice-2");
  const over = await keepIt({ id: REFUND, path: { orderId: "1" }, headers: "", name: "Mine", kept: k });
  assert.deepEqual([over.id, over.no], [k.id, undefined]);
  assert.match((await keepIt({ id: REFUND, path: {}, headers: "", kept: k })).no!, /changed/);
  for (const id of ["../x", "..", "nope", 1, null]) { assert.ok((await reopen(id)).no); assert.ok((await keepIt({ id: ONE, headers: "", kept: { id, hash: k.hash } })).no); }

  // Dovre's own pages have its name and place, and no value.
  const pages = JSON.stringify([d.lines, await recentActions(d.db, 40), [...d.host.current().values()]]);
  assert.match(pages, /Mine/);
  for (const s of [SECRET, "a%2Fb", "status=", "/x?", "refund twice?"]) assert.ok(!pages.includes(s), s);
});

test("a kept request can be renamed, taken out and put back, and a file of somebody's own opens too", async (t) => {
  const keep = folder(t, {
    "own.http": `\ufeff// mine\r\n### ${H.replace(/[\r\n]/g, " ")}\r\n# @from GET /orders/{orderId} orders-api\r\nGET http://localhost:9999/elsewhere/orders/77?limit=2 HTTP/1.1\r\nX-Trace: 1\r\n`,
    "moved.http": "### Moved\n# @from GET /old/{id} orders-api\nGET http://localhost:1/old/5\n", "far.http": "GET https://elsewhere.example/\n", "junk.http": "hello\n", "other.txt": "GET http://localhost/\n",
  });
  const d = await start(t, { keep });
  const list = async () => (await d.call<KeptRow[]>("kept", undefined)).said;
  const call = async (name: string, input: unknown) => (await d.call<any>(name, input)).said;
  assert.deepEqual((await list()).map((k) => k.id).sort(), ["far", "junk", "moved", "own"]);
  assert.ok((await list()).find((k) => k.id === "junk")!.problem);
  const own = await call("reopen", "own") as Back;
  assert.deepEqual([own.opened.id, own.where, own.filled.path, own.filled.query], [ONE, "local", { orderId: "77" }, { limit: "2" }]);
  const moved = await call("reopen", "moved") as Back;
  assert.deepEqual([moved.opened.id, moved.opened.path, moved.opened.notes.length], [undefined, "http://localhost:1/old/5", 1]);
  assert.match((await call("reopen", "far")).no, /isn't known to be test/);
  const page = await (await d.get2("packs http")).text();
  assert.ok(!page.includes(H));

  const named = await call("name", { id: "moved", hash: moved.kept!.hash, name: "  Another\nname " });
  assert.deepEqual([named.id, named.name], ["moved", "Another name"]);
  assert.match(readFileSync(join(keep, "moved.http"), "utf8"), /^### Another name\n# @from GET \/old/);
  assert.ok((await call("name", { id: "moved", hash: moved.kept!.hash, name: "Late" })).no);
  assert.deepEqual(await call("remove", "moved"), {});
  assert.ok((await call("remove", "moved")).no);
  const back = await call("restore", "moved");
  assert.equal((await call("reopen", back.id)).kept.name, "Another name");
  assert.ok((await call("restore", "moved")).no);

  // Everywhere else it takes two presses.
  const record = [...d.host.current().values()].find((v) => v.title === "Another name")!;
  const a = record.actions!.find((x) => x.id === "forget")!;
  await d.act({ command: record.command, actionId: a.id, op: a.op, version: a.version });
  assert.ok(!(await list()).some((k) => k.name === "Another name"));
});

test("without a folder nothing can be kept", async (t) => {
  const d = await start(t);
  assert.equal((await d.open({ id: ONE })).keeps, undefined);
  assert.ok((await d.call<{ no?: string }>("keep", { id: ONE, headers: "" })).said.no);
  assert.deepEqual((await d.call("kept", undefined)).said, []);
});
