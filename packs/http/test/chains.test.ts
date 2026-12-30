/** Chains: what a file says and reads back, what's linked when one is made of what was sent, and a whole run in the pack's real app against a made-up API. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { recentActions, startPacks } from "./app.ts";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import type { ChainRow, Known, Shown } from "../chain-calls.ts";
import { type Chain, chainFrom, chainOf, chainRead, chainWritten, fillJson, jsonOf, type RequestStep, scrubChain, valueAt, type Was, type Written } from "../chains.ts";
import { type Back, createHttpPack2, type SentRow } from "../dovre2.ts";
import { jsonLeaves } from "../leaves.ts";
import { specAnswer } from "../openapi.ts";

const SECRET = "tok-very-private";
const BIG = "12345678901234567890";
const obj = (properties: object) => ({ type: "object", properties });
const json = (schema: object) => ({ content: { "application/json": { schema } } });
const SPEC = {
  openapi: "3.1.0", components: { schemas: { Car: obj({ plate: { type: "string" }, code: { type: "integer" } }) } },
  paths: {
    "/users": { post: { summary: "Create a user", requestBody: json(obj({ kind: { type: "string", example: "new" } })), responses: { 201: json(obj({ userId: { type: "string" } })) } } },
    "/codes": { post: { summary: "Confirm the code", requestBody: json(obj({ code: { type: "string" } })) } },
    "/status": { get: { summary: "Is it ready", responses: { 200: json(obj({ state: { type: "string" } })) } } },
    "/cars/{plate}": { get: { summary: "Find a car", parameters: [{ name: "plate", in: "path", required: true }], responses: { 200: json({ $ref: "#/components/schemas/Car" }) } } },
    "/quotes": { post: { summary: "Price it", requestBody: json(obj({ carCode: { type: "integer" }, note: { type: "string" } })), responses: { 200: json(obj({ id: { type: "string" }, lines: { type: "array", items: obj({ sum: { type: "number" } }) } })) } } },
    "/quotes/{quoteId}/buy": { post: { summary: "Buy it", parameters: [{ name: "quoteId", in: "path", required: true }] } },
    "/login": { post: { summary: "Sign in", requestBody: { content: { "application/x-www-form-urlencoded": { schema: obj({ user: {}, pass: {} }) } } } } },
  },
};
const id = (method: string, path: string) => `${method} ${path} cover-api`;
const step = (key: string, method: string, path: string, more: Partial<RequestStep> = {}): RequestStep => ({ key, title: key, id: id(method, path), method, path: {}, query: {}, headers: "", later: [], ...more });

async function start(t: TestContext, now?: () => number) {
  const got: { line: string; as?: string; body: string }[] = [];
  const say = { tries: 0, ready: 2, buy: 201 };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const line = `${req.method} ${req.url}`;
      got.push({ line, as: req.headers["x-customer"] as string | undefined, body });
      const answer = (status: number, text: string) => res.writeHead(status, { "content-type": "application/json" }).end(text);
      if (line === "POST /users") return answer(201, `{"userId":"user-${got.length}","seq":${BIG}}`);
      if (line === "GET /status") return ++say.tries < say.ready ? answer(say.tries === 1 ? 404 : 200, '{"state":"Pending"}') : answer(200, '{"state":"Ready"}');
      if (line.startsWith("GET /cars/")) return answer(200, `{"plate":"EL1","code":${BIG},"odd":"a\\nX-Evil: 1","none":null}`);
      if (line === "POST /quotes") return answer(200, '{"id":"q/7","lines":[{"sum":1.50}]}');
      if (line.endsWith("/buy")) return answer(say.buy, '{"policy":"P-1"}');
      answer(200, "{}");
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "dovre-chain-"));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const put = (name: string, text: string) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  put("code/cover-api/.git/HEAD", "");
  put("code/cover-api/openapi.json", JSON.stringify(SPEC));
  put("code/cover-api/Properties/launchSettings.json", JSON.stringify({ profiles: { a: { applicationUrl: origin } } }));
  const keep = join(dir, "keep");
  const toTest: string[] = [];
  const app = await startPacks([createHttpPack2({ dir: join(dir, "code"), keep, everyMs: 5, test: { "cover-api": "https://cover.test.example.com" }, as: { "Cover-API": [{ name: "Staff", headers: { "X-Staff": "true" } }, { name: "A customer", headers: { "X-Customer": "{{userId}}" } }] } })], { now });
  const all = async (name: string, input: unknown) => { const r = await app.call("http", name, input); return { values: r!.values as any[], error: r!.error }; };
  const call = async <T = any>(name: string, input?: unknown) => (await all(name, input)).values.at(-1) as T;
  const begin = (chain: Chain, more: object = {}) => call<{ run: number; from: number; items: Shown[]; no?: string }>("start-run", { chain, where: "local", ...more });
  /** Each request of a run as the page asks for it, until one doesn't go through. */
  async function run(r: { run: number; from: number; items: Shown[] }, typed: object = {}) {
    const went: any[] = [];
    for (let n = r.from; n < r.items.length; n++) {
      const x = r.items[n]!;
      const last = await call(x.method === "GET" ? "run-get" : "run-send", { run: r.run, n, typed, ...(x.ask || x.needs.length ? { yes: true } : {}) });
      went.push(last);
      if (!last.ok) break;
    }
    return went;
  }
  return { ...app, got, say, origin, keep, put, call, all, begin, run, file: (name: string) => readFileSync(join(keep, "chains", `${name}.http`), "utf8") };
}

const ONBOARD: Chain = { name: "Onboarded user", asks: [{ name: "kind", value: "new" }], steps: [
  step("users", "POST", "/users", { body: '{"kind": "{{kind}}"}' }),
  step("codes", "POST", "/codes", { body: '{"code":"{{code}}"}', later: ["code"], headers: "X-Customer: {{users.response.body.$.userId}}" }),
  step("status", "GET", "/status", { wait: { field: "$.state", is: "Ready", seconds: 5 } }),
] };
const buying = (chain: string): Chain => ({ name: "Buys cover", asks: [{ name: "plate", value: "EL 1" }, { name: "membership", value: "union" }], steps: [
  { key: "user", title: "Onboard", chain, with: { kind: "{{membership}}" } },
  step("car", "GET", "/cars/{plate}", { path: { plate: "{{plate}}" } }),
  step("quote", "POST", "/quotes", { body: '{\n  "carCode": {{car.response.body.$.code}},\n  "note": "for \\"{{plate}}\\""\n}', headers: "X-Customer: {{user.response.body.$.userId}}" }),
  step("buy", "POST", "/quotes/{quoteId}/buy", { path: { quoteId: "{{quote.response.body.$.id}}" }, ask: true }),
] });

test("the single values in some JSON are found, with what's still to be filled in", () => {
  const text = '{ "a": "x\\"}", "b": [ { "c": 1.50 }, {{id}} ], "odd name": 1, "n": null, "é": "{{q}}", "e": {} }';
  assert.deepEqual(jsonLeaves(text)!.map((l) => [l.path, l.kind, text.slice(l.start, l.end)]), [
    ["$.a", "str", '"x\\"}"'], ["$.b[0].c", "num", "1.50"], ["$.b[1]", "ref", "{{id}}"], ["$.n", "word", "null"], ["$.é", "str", '"{{q}}"'],
  ]);
  for (const bad of ["", "{", "a=b", "{{a}", '{"a":{{b}} 1}']) assert.equal(jsonLeaves(bad), undefined, bad);
  assert.equal(jsonLeaves("[".repeat(3000) + "]".repeat(3000)), undefined);
  assert.equal(jsonLeaves(JSON.stringify(Array(500).fill(1)))!.length, 300);
});

test("a value goes in as text in quotes, and as it is outside of them", () => {
  const v = jsonOf(`{"n":${BIG},"s":"a\\"b","l":[1.50],"__proto__":{"x":1}}`);
  const look = (inside: string) => valueAt(v, inside);
  assert.equal(fillJson('{"a":{{$.n}},"b":"n {{$.n}}","c":"{{$.s}}","d":{{$.s}},"e":{{$.l}}}', look), `{"a":${BIG},"b":"n ${BIG}","c":"a\\"b","d":"a\\"b","e":[1.50]}`);
  assert.deepEqual([valueAt(v, "$.toString"), valueAt(v, "$.l.length"), valueAt(v, "$.l[4]"), valueAt(v, "$..x"), valueAt("abc", "$[0]")], [undefined, undefined, undefined, undefined, undefined]);
});

test("a file reads back as it was written, and has no secret in it", () => {
  const request = { name: "", method: "POST", url: "http://localhost/quotes/{{quote.response.body.$.id}}?a={{plate}}", headers: "X-A: 1", from: id("POST", "/quotes") };
  const w: Written = { name: "All of it", asks: [{ name: "plate", value: "EL 1 = x" }, { name: "empty", value: "" }], steps: [
    { key: "user", title: "Somebody", chain: "onboarded-user", with: { kind: "{{plate}}", other: "a = b" } },
    { key: "a", title: "First", ask: true, later: ["code"], wait: { field: "$.a[0].b", is: "x, y = 3", seconds: 7 }, request: { ...request, name: "First", body: "{\n\n  \"a\": 1\n}\n" } },
    { key: "b", title: "", later: [], request: { name: "", method: "GET", url: "http://localhost/x", headers: "" } },
  ] };
  assert.deepEqual(chainRead(chainWritten(w)), w);
  assert.deepEqual(chainRead(chainWritten(w).replaceAll("\n", "\r\n")), w);
  for (const bad of ["", "@a = 1\n", "### one\n# @run ../x\n", "### one\nhello\n", "### a\n# @name x\nGET http://localhost/\n\n### b\n# @name x\nGET http://localhost/\n"]) assert.equal(chainRead(bad), undefined, bad);

  const headers = `Authorization: Bearer ${SECRET}\nCookie: {{session}}\nX-Api-Key: a{{plate}}`;
  const { chain, left } = scrubChain({ ...w, asks: [{ name: "Authorization", value: SECRET }, { name: "plate", value: "EL1" }], steps: [{ ...w.steps[1]!, request: { ...request, headers, body: `{"password":"{{password}}","token":"${SECRET}","n":{{plate}}}` } } as Written["steps"][number], { key: "u", title: "", chain: "x", with: { password: SECRET } }] });
  assert.ok(!chainWritten(chain).includes(SECRET));
  assert.deepEqual(left.sort(), ["Authorization", "X-Api-Key", "password", "token"]);
  assert.match(chainWritten(chain), /Cookie: \{\{session\}\}[\s\S]*"password":"\{\{password\}\}","token":"","n":\{\{plate\}\}/);
});

test("what a page says is checked before it's a chain", () => {
  const ok = { name: "a\nb", asks: [{ name: "x y", value: "" }, { name: "x", value: "1\n2" }, { name: "x", value: "again" }], steps: [step("a", "GET", "/status", { wait: { field: "$.a", is: "", seconds: 1e9 } })] };
  const c = chainFrom(ok) as Chain;
  assert.deepEqual([c.name, c.asks, (c.steps[0] as RequestStep).wait!.seconds], ["a b", [{ name: "x", value: "1 2" }], 120]);
  const s = ok.steps[0]!;
  for (const steps of [[s, s], [{ ...s, key: "a b" }], [{ ...s, method: "FETCH" }], [{ key: "a", chain: "../x" }], [{ ...s, id: undefined }], [null], Array(51).fill(s), "x"]) assert.ok("no" in chainFrom({ name: "", steps }), JSON.stringify(steps).slice(0, 80));
});

test("what was sent is linked by the values that were used, whatever they were called", () => {
  const was = (title: string, i: string | undefined, method: string, more: Partial<Was>): Was => ({ ...(i ? { id: `${method} ${i} cover-api` } : {}), title, method, url: `http://localhost${i ?? "/x"}`, path: {}, query: {}, headers: "", ...more });
  const c = chainOf([
    was("User", "/users", "POST", { body: '{"kind":"new"}', headers: `Authorization: Bearer ${SECRET}`, answer: `{"userId":"u-77","age":3,"ok":true,"token":"abcd1234"}` }),
    was("Ready", "/status", "GET", { answer: '{"state":"Pending"}' }),
    was("Ready", "/status", "GET", { headers: "X-Customer: u-77\nX-Trace:", answer: '{"state":"Ready"}' }),
    was("Car", "/cars/{plate}", "GET", { path: { plate: "EL1" }, headers: `Authorization: Bearer ${SECRET}`, answer: `{"code":${BIG},"items":[{"id":3}]}` }),
    was("Quote", "/quotes", "POST", { body: `{ "carCode": ${BIG}, "years": 3, "itemId": 3, "note": "u-77", "ok": true }`, headers: "Authorization: Bearer abcd1234", answer: '{"id":"q-1a"}' }),
    was("Buy", "/quotes/{quoteId}/buy", "POST", { path: { quoteId: "q-1a" }, query: { a: "1", b: "" } }),
    was("Car", "/cars/{plate}", "GET", { path: { plate: "XX9" } }),
  ], "New chain");
  const [user, ready, car, quote, buy, car2] = c.steps as RequestStep[];
  assert.deepEqual(c.steps.map((s) => s.key), ["users", "status", "cars", "quotes", "buy", "cars2"]);
  assert.deepEqual(c.asks, [{ name: "Authorization", value: SECRET }, { name: "plate", value: "EL1" }, { name: "plate2", value: "XX9" }]);
  assert.deepEqual([user!.headers, user!.body], ["Authorization: Bearer {{Authorization}}", '{"kind":"new"}']);
  assert.equal(ready!.headers, "X-Customer: {{users.response.body.$.userId}}");
  assert.deepEqual([car!.path, car2!.path], [{ plate: "{{plate}}" }, { plate: "{{plate2}}" }]);
  assert.equal(quote!.body, '{ "carCode": {{cars.response.body.$.code}}, "years": 3, "itemId": {{cars.response.body.$.items[0].id}}, "note": "{{users.response.body.$.userId}}", "ok": true }');
  assert.equal(quote!.headers, "Authorization: Bearer {{users.response.body.$.token}}");
  assert.deepEqual([buy!.path, buy!.query], [{ quoteId: "{{quotes.response.body.$.id}}" }, { a: "1" }]);
  assert.ok(!("no" in chainFrom(c)));
});

test("a chain with a chain in it runs to the end, each step with what it needs", async (t) => {
  const d = await start(t);
  const inner = await d.call("keep-chain", { chain: ONBOARD, where: "local" });
  assert.deepEqual([inner.id, inner.left], ["onboarded-user", []]);
  const chain = buying(inner.id);
  const known = await d.call<Known[]>("steps", { chain });
  assert.deepEqual(known.map((k) => k.gives), [["$.userId", "$.state"], ["$.plate", "$.code"], ["$.id", "$.lines[0].sum"], []]);
  assert.deepEqual([known[0]!.asks, known[0]!.inner, known[1]!.as!.map((a) => a.name)], [ONBOARD.asks, ["users", "codes", "status"], ["Staff", "A customer"]]);

  const r = await d.begin(chain);
  assert.deepEqual(r.items.map((x) => [x.key, x.needs, x.ask]), [["user/users", [], false], ["user/codes", ["code"], false], ["user/status", [], false], ["car", [], false], ["quote", [], false], ["buy", [], true]]);
  assert.equal(d.got.length, 0, "nothing's sent before it's asked for");
  assert.ok((await d.call("run-get", { run: r.run, n: 3 })).no, "not out of turn");
  assert.ok((await d.call("run-get", { run: r.run, n: 0 })).no, "a POST isn't sent as something that reads");

  assert.ok((await d.call("run-send", { run: r.run, n: 0 })).ok);
  assert.match((await d.call("run-send", { run: r.run, n: 1, typed: { code: "42" } })).no, /asks first/);
  assert.match((await d.call("preview", { run: r.run, n: 1 })).no, /Fill in code first/);
  const seen = await d.call("preview", { run: r.run, n: 1, typed: { code: '4"2' } });
  assert.equal(d.got.length, 1, "showing it sends nothing");
  const code = await d.call("run-send", { run: r.run, n: 1, typed: { code: '4"2' }, yes: true });
  assert.equal(code.text, seen.text, "what was shown is what was sent");
  assert.deepEqual(code.as, { name: "A customer", api: "cover-api", headers: "X-Customer: user-1" });
  const { values } = await d.all("run-get", { run: r.run, n: 2 });
  assert.deepEqual(values.map((v) => v.tries ?? v.ok), [1, true], "a 404 isn't there yet");
  const went = await d.run({ ...r, from: 3 });
  assert.deepEqual(went.map((w) => w.ok), [true, true, true]);
  assert.deepEqual(d.got.map((g) => [g.line, g.as ?? ""]), [["POST /users", ""], ["POST /codes", "user-1"], ["GET /status", ""], ["GET /status", ""], ["GET /cars/EL%201", ""], ["POST /quotes", "user-1"], ["POST /quotes/q%2F7/buy", ""]]);
  assert.deepEqual([d.got[0]!.body, d.got[1]!.body, d.got[5]!.body], ['{"kind": "union"}', '{"code":"4\\"2"}', `{\n  "carCode": ${BIG},\n  "note": "for \\"EL 1\\""\n}`]);
  assert.deepEqual(await d.call<SentRow[]>("sent"), [], "a run isn't in what was sent by hand");
});

test("it stops at the first failure, and runs on with the answers from before", async (t) => {
  let at = new Date(2026, 5, 1, 12).getTime();
  const d = await start(t, () => at);
  d.say.ready = 0;
  const { id: inner } = await d.call("keep-chain", { chain: ONBOARD, where: "local" });
  const chain = buying(inner);
  d.say.buy = 409;
  const r = await d.begin(chain);
  const went = await d.run(r, { code: "1" });
  assert.deepEqual(went.map((w) => w.ok), [true, true, true, true, true, false]);
  assert.equal(went.at(-1).outcome.answer.status, 409);

  d.say.buy = 201;
  const sent = d.got.length;
  const on = await d.begin(chain, { last: r.run, from: "buy" });
  assert.equal(on.from, 5);
  assert.ok((await d.run(on))[0].ok);
  assert.deepEqual(d.got.slice(sent).map((g) => g.line), ["POST /quotes/q%2F7/buy"], "nothing before it is sent again");
  // Into a chain that's a step, and with another step before it that has nothing to do with it.
  const inside = await d.begin(chain, { last: on.run, from: "user/status" });
  assert.deepEqual([inside.from, (await d.run(inside)).length], [2, 4]);

  const [user, car, ...rest] = chain.steps;
  const other = { ...chain, steps: [user!, { ...car as RequestStep, path: { plate: "ZZ" } }, ...rest] };
  assert.match((await d.begin(other, { last: inside.run, from: "buy" })).no!, /has changed/);
  assert.ok(!(await d.begin(other, { last: inside.run, from: "car" })).no, "what's after it may change");
  assert.match((await d.begin(chain, { last: inside.run, from: "buy", where: "test" })).no!, /from the start/);
  assert.ok((await d.begin(chain, { last: 99, from: "buy" })).no);
  assert.ok((await d.begin(chain, { from: "nope" })).no);
  at += 86_400_000;
  assert.match((await d.call("run-send", { run: inside.run, n: 0 })).no, /doesn't remember/);
});

test("what can't be filled in, or shouldn't be, isn't sent, and says no value", async (t) => {
  const d = await start(t);
  const car = step("car", "GET", "/cars/{plate}", { path: { plate: "a" } });
  const tries: [Partial<RequestStep> & { key?: string }, RegExp][] = [
    [{ headers: "X-A: {{car.response.body.$.odd}}" }, /more than one line/], [{ headers: "X-A: {{car.response.body.$.none}}" }, /null/], [{ headers: "X-A: {{car.response.body.$.nope}}" }, /no nope in the answer from car/],
    [{ headers: "X-A: {{later.response.body.$.a}}" }, /no step called later/], [{ body: '{"a":{{nope}}}' }, /Fill in nope/],
  ];
  for (const [more, why] of tries) {
    const r = await d.begin({ name: "", asks: [], steps: [car, step("x", "POST", "/quotes", more)] });
    const went = await d.run(r);
    assert.match(went.at(-1).no, why);
    assert.ok(!went.at(-1).no.includes("Evil"));
  }
  assert.ok(d.got.every((g) => g.line.startsWith("GET /cars")));
  // An address with an answer in it goes nowhere that a typed one wouldn't.
  const url = async (u: string) => (await d.run(await d.begin({ name: "", asks: [{ name: "host", value: "elsewhere.example" }], steps: [{ key: "x", title: "", method: "GET", url: u, path: {}, query: {}, headers: "", later: [] }] }))).at(-1).no;
  assert.match(await url("https://{{host}}/"), /isn't known to be test/);
  assert.match(await url("{{host}}"), /isn't a request/);
  // One that never gets ready.
  d.say.ready = 1e9;
  const slow = await d.run(await d.begin({ name: "", asks: [], steps: [step("s", "GET", "/status", { wait: { field: "$.state", is: "Ready", seconds: 1 } })] }));
  assert.deepEqual([slow[0].ok, slow[0].why], [false, "state wasn't Ready after 1 s."]);
});

test("a chain can't have itself in it, at any depth", async (t) => {
  const d = await start(t);
  const one = (name: string, chain: string) => `# Chain: ${name}\n\n### x\n# @name x\n# @run ${chain}\n`;
  d.put("keep/chains/a.http", one("A", "b"));
  d.put("keep/chains/b.http", one("B", "a"));
  d.put("keep/chains/junk.http", "hello");
  const rows = await d.call<ChainRow[]>("chains");
  assert.deepEqual(rows.map((r) => [r.id, r.holds.sort(), Boolean(r.problem)]).sort(), [["a", ["a", "b"], false], ["b", ["a", "b"], false], ["junk", [], true]]);
  const { chain } = await d.call("chain", "a");
  assert.match((await d.begin(chain, { id: "a" })).no!, /itself/);
  assert.match((await d.begin(chain)).no!, /itself/);
  assert.match((await d.call<Known[]>("steps", { chain, id: "a" }))[0]!.problem!, /itself/);
  assert.match((await d.begin({ ...chain, steps: [{ ...chain.steps[0], chain: "gone" }] })).no!, /isn't kept/);
});

test("a chain is kept without what signs anyone in, opens as it was, and Dovre's pages have no value of it", async (t) => {
  const d = await start(t);
  const chain: Chain = { name: "Mine", asks: [{ name: "plate", value: "EL-SECRET" }, { name: "token", value: SECRET }], steps: [
    step("car", "GET", "/cars/{plate}", { title: "Find it", path: { plate: "{{plate}}" }, query: { "a b": "c&{{plate}}" }, headers: "Authorization: Bearer {{token}}" }),
    step("in", "POST", "/login", { title: "Sign in", body: `user=Å & {{plate}}\npass=${SECRET}`, ask: true }),
    { key: "x", title: H.replace(/\s+/g, " ").trim().slice(0, 100), method: "GET", url: `${d.origin}/x?q={{plate}}`, path: {}, query: {}, headers: "", later: [] },
  ] };
  const k = await d.call("keep-chain", { chain, where: "test" });
  assert.deepEqual([k.id, k.left], ["mine", ["token", "pass"]]);
  const text = d.file("mine");
  assert.ok(!text.includes(SECRET));
  assert.match(text, /^# Chain: Mine\n@plate = EL-SECRET\n@token = \n\n### Find it\n# @name car\n# @from GET \/cars\/\{plate\} cover-api\nGET https:\/\/cover\.test\.example\.com\/cars\/\{\{plate\}\}\?a%20b=c%26\{\{plate\}\}\nAuthorization: Bearer \{\{token\}\}\n/);
  assert.match(text, /Content-Type: application\/x-www-form-urlencoded\n\nuser=%C3%85%20%26%20\{\{plate\}\}\n&pass=\n/);
  const back = await d.call("chain", "mine");
  assert.equal(back.where, "test");
  const [car, login, x] = back.chain.steps as RequestStep[];
  assert.deepEqual(car, { ...chain.steps[0], });
  assert.deepEqual([login!.body, login!.ask, x!.url, x!.id], ["user=Å & {{plate}}\npass=", true, `${d.origin}/x?q={{plate}}`, undefined]);

  // As one request, with what's known filled in.
  const alone = await d.call<Back>("alone", { chain, key: "in", where: "local" });
  assert.deepEqual([alone.opened.id, alone.filled.body], [id("POST", "/login"), `user=Å & EL-SECRET\npass=${SECRET}`]);
  assert.equal((await d.call<Back>("alone", { chain, key: "x", where: "local" })).opened.path, `${d.origin}/x?q=EL-SECRET`);
  assert.equal(d.got.length, 0);

  assert.match((await d.call("keep-chain", { chain, where: "local", kept: { id: "mine", hash: "old" } })).no, /changed/);
  assert.equal((await d.call("keep-chain", { chain: { ...chain, name: "Yours" }, where: "local", kept: k })).id, "mine");
  await d.run(await d.begin(chain), {});
  const pages = JSON.stringify([d.lines, await recentActions(d.db, 40), [...d.host.current().values()]]);
  assert.match(pages, /Yours/);
  for (const s of [SECRET, "EL-SECRET", "a%20b", "{{plate}}"]) assert.ok(!pages.includes(s), s);
  for (const v of [...d.host.current().values()].filter((v) => v.pack === "http")) assert.ok(!(await (await d.get(v.command)).text()).includes(H), v.command);

  assert.deepEqual(await d.call("remove-chain", "mine"), {});
  assert.deepEqual(readdirSync(join(d.keep, "chains")), []);
  assert.equal((await d.call("restore-chain", "mine")).id, "yours");
  for (const bad of ["../x", "nope", null, 1, {}]) { assert.ok((await d.call("chain", bad)).no); assert.ok((await d.call("remove-chain", bad)).no); }
  const record = [...d.host.current().values()].find((v) => v.title === "Yours")!;
  const a = record.actions!.find((x) => x.id === "forget-chain")!;
  await d.act({ command: record.command, actionId: a.id, op: a.op, version: a.version });
  assert.deepEqual(await d.call("chains"), []);
});

test("a chain of what was sent runs right away", async (t) => {
  const d = await start(t);
  await d.call("send", { id: id("POST", "/users"), where: "local", headers: "", body: '{"kind":"new"}' });
  await d.call("get", { id: id("GET", "/cars/{plate}"), where: "local", path: { plate: "EL1" }, headers: "X-Customer: user-1" });
  await d.call("send", { id: id("POST", "/quotes"), where: "local", headers: "", body: `{"carCode":${BIG}}` });
  const ns = (await d.call<SentRow[]>("sent")).map((x) => x.n);
  const { chain } = await d.call<{ chain: Chain }>("chain-of", ns);
  assert.deepEqual(chain.steps.map((s) => s.title), ["Create a user", "Find a car", "Price it"]);
  assert.ok((await d.call("chain-of", [99])).no);
  const went = await d.run(await d.begin(chain));
  assert.deepEqual(went.map((w) => w.ok), [true, true, true]);
  assert.deepEqual(d.got.slice(3).map((g) => [g.line, g.as ?? "", g.body]), [["POST /users", "", '{"kind":"new"}'], ["GET /cars/EL1", "user-4", ""], ["POST /quotes", "", `{"carCode":${BIG}}`]]);
});

test("a description's answers give their fields, by example or by schema", () => {
  const spec = (responses: object) => JSON.stringify({ openapi: "3.0.0", paths: { "/a": { get: { responses } } } });
  assert.deepEqual(specAnswer(spec({ 404: json(obj({ x: {} })), 201: json(obj({ a: { type: "integer" } })) }), "GET", "/a"), { a: 0 });
  assert.deepEqual(specAnswer(spec({ 200: { content: { "application/json": { example: { b: 1 } } } } }), "GET", "/a"), { b: 1 });
  assert.equal(specAnswer(spec({ 204: { description: "None" } }), "GET", "/a"), undefined);
  assert.deepEqual(specAnswer(JSON.stringify({ swagger: "2.0", paths: { "/a": { get: { responses: { 200: { schema: obj({ c: { type: "string" } }) } } } } } }), "GET", "/a"), { c: "string" });
});
