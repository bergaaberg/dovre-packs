/** The OTel sink on Dovre 2.0's contract, in its real app: let in by its token, read back, pruned, and inert whatever an app sends. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { startPacks } from "dovre/canary/sdk-testing.ts";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import { createOtelSinkPack2, type Now } from "../dovre2.ts";
import { readTraces, type TraceSum } from "../store.ts";

const START = Date.parse("2026-12-29T12:00:00Z");
const HOME = "packs otel-sink";
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const ns = (at: number) => `${BigInt(at) * 1_000_000n}`;
const kv = (o: Record<string, string | number>) => Object.entries(o).map(([key, v]) => ({ key, value: typeof v === "number" ? { intValue: String(v) } : { stringValue: v } }));
type Span = { id: number; parent?: number; trace?: string; name?: string; kind?: number; err?: string; msg?: string; at?: number; attrs?: Record<string, string | number> };
const span = (s: Span) => {
  const at = s.at ?? START - 60_000;
  return {
    traceId: s.trace ?? TRACE, spanId: s.id.toString(16).padStart(16, "0"), parentSpanId: s.parent ? s.parent.toString(16).padStart(16, "0") : "",
    name: s.name ?? "GET /pay", kind: s.kind ?? 2, startTimeUnixNano: ns(at), endTimeUnixNano: ns(at + 100), attributes: kv(s.attrs ?? {}),
    events: s.err ? [{ name: "exception", attributes: kv({ "exception.type": s.err, "exception.message": s.msg ?? "no" }) }] : [], status: { code: s.err ? 2 : 0 },
  };
};
const traces = (service: string, spans: Span[]) => ({ resourceSpans: [{ resource: { attributes: kv({ "service.name": service, "service.version": "1.4" }) }, scopeSpans: [{ spans: spans.map(span) }] }] });
const logs = (service: string, records: { text: string; severity?: number; trace?: string }[]) => ({
  resourceLogs: [{ resource: { attributes: kv({ "service.name": service }) }, scopeLogs: [{ logRecords: records.map((r) => ({ timeUnixNano: ns(START - 5000), severityNumber: r.severity ?? 9, body: { stringValue: r.text }, traceId: r.trace ?? "" })) }] }],
});
const metric = (service: string, name: string, value: number) => ({
  resourceMetrics: [{ resource: { attributes: kv({ "service.name": service }) }, scopeMetrics: [{ metrics: [{ name, unit: "MB", gauge: { dataPoints: [{ timeUnixNano: ns(START - 1000), asDouble: value }] } }] }] }],
});

async function start(env: Record<string, string> = {}) {
  const clock = { now: START };
  const pack = createOtelSinkPack2();
  const t = await startPacks([pack], { now: () => clock.now, env });
  const view = (command = HOME) => t.host.current().get(command)!;
  const says = (command = HOME) => { const v = view(command); return JSON.stringify([v.summary, v.blocks ?? v.sections]); };
  const record = (title: RegExp) => [...t.host.current().values()].find((v) => v.layout === "detail" && v.pack === "otel-sink" && title.test(v.title))!;
  const page = async (command: string) => (await t.get(command)).text();
  const press = (id: string) => { const a = view().actions!.find((x) => x.id === id)!; return t.act({ command: HOME, actionId: id, op: a.op, version: a.version }); };
  const token = async () => {
    const res = await press("token");
    assert.equal(res.get("act"), "ok");
    const made = /Bearer%20(dvi_[\w-]+)/.exec(says())![1]!;
    assert.ok(!res.toString().includes(made), "never in an address");
    return made;
  };
  const send = async (signal: string, body: unknown, tok?: string, headers: Record<string, string> = {}) =>
    (await t.ingest("otel-sink", `v1/${signal}`, { token: tok, body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }))!;
  const call = async (name: string, input: unknown = null) => { const r = (await t.call("otel-sink", name, input))!; assert.equal(r.error, undefined); return r.values.at(-1) as any; };
  /** What `watch` says, a value at a time, as it goes on until the page is left. */
  const watch = (input: unknown, signal: AbortSignal) => {
    const ctx = { db: t.db, now: () => clock.now, ingest: { url: "http://127.0.0.1/ingest/otel-sink", token: async () => ({ madeAt: START }) } };
    return (pack.app!.calls!.watch!.run as (ctx: unknown, input: unknown, o: { signal: AbortSignal }) => AsyncGenerator<Now>)(ctx, input, { signal });
  };
  return { ...t, call, watch, clock, view, says, record, page, press, token, send };
}

test("nothing gets in before there's a token; it's shown ten minutes, and never logged", async () => {
  const t = await start();
  assert.equal(t.view().summary, "Not set up");
  assert.equal((await t.send("traces", traces("api", [{ id: 1 }]))).status, 401);
  const token = await t.token();
  assert.equal(t.view().summary, "Nothing in yet");
  assert.match(t.says(), /127\.0\.0\.1:4849\/ingest\/otel-sink/);
  assert.equal((await t.send("traces", traces("api", [{ id: 1 }]), token)).status, 200);
  t.clock.now += 10 * 60_000;
  await t.host.refresh();
  assert.ok(!t.says().includes(token));
  assert.equal((await t.send("traces", traces("api", [{ id: 2 }]), token)).status, 200, "it still works");
  const log = JSON.stringify((await t.db.prepare("SELECT * FROM actions").all()).results);
  assert.match(log, /otel-sink\.token/);
  assert.ok(!log.includes(token) && !t.lines.join().includes(token));
  await t.press("revoke");
  assert.equal((await t.send("traces", traces("api", [{ id: 3 }]), token)).status, 401);
  assert.match(t.says(), /Nothing gets in until you make one/);
});

test("what apps send shows by service, with its failed traces, metrics and logs", async () => {
  const t = await start();
  const token = await t.token();
  const spans: Span[] = [{ id: 1, err: "CardDeclined", msg: "card of ann@example.com", attrs: { "http.request.header.authorization": "Bearer s3cret" } }, { id: 2, parent: 1, name: "POST bank", kind: 3 }];
  const more: Span[] = [3, 4, 5, 6].map((id) => ({ id, trace: TRACE.slice(0, 31) + id, ...(id < 5 ? { err: "Timeout" } : {}) }));
  const zipped = gzipSync(JSON.stringify(traces("shop.api", [...spans, ...more])));
  const ok = await t.send("traces", zipped, token, { "content-encoding": "gzip" });
  assert.deepEqual([ok.status, ok.headers.get("content-type"), await ok.text()], [200, "application/json", "{}"]);
  assert.equal((await t.send("logs", logs("shop.api", [{ text: "all good" }, { text: "queue is full", severity: 13, trace: TRACE }]), token)).status, 200);
  assert.equal((await t.send("metrics", metric("shop.api", "heap.used", 42.5), token)).status, 200);
  await t.host.refresh();

  assert.equal(t.view().summary, "1 of 1 services erroring");
  assert.match(t.says(), /queue is full/);
  assert.doesNotMatch(t.says(), /all good/, "only warnings and worse on the front page");
  assert.match(t.says("now"), /shop\.api is failing/);
  const service = await t.page(t.record(/^shop\.api$/).command);
  for (const text of ["3 (60%)", "heap.used", "42.5 MB", "all good", "1.4"]) assert.ok(service.includes(text), text);
  const trace = await t.page(t.record(/CardDeclined in GET \/pay/).command);
  for (const text of ["· POST bank", "[email]", "queue is full"]) assert.ok(trace.includes(text), text);
  const { results } = await t.db.prepare("SELECT * FROM otel_sink_spans").all();
  assert.doesNotMatch(JSON.stringify(results), /s3cret|ann@example/);
  assert.deepEqual(t.lines, []);
});

test("a day later the spans and logs are gone, and a refused request says why", async () => {
  const t = await start({ OTEL_SINK_LOG_BODIES: "off" });
  const token = await t.token();
  await t.send("traces", traces("api", [{ id: 1, err: "Oops" }]), token);
  await t.send("logs", logs("api", [{ text: "private words", severity: 17 }]), token);
  await t.host.refresh();
  assert.doesNotMatch(t.says(), /private words/);
  assert.match(t.says(), /1 spans, 1 log records/);
  t.clock.now += 25 * 3600_000;
  await t.host.refresh();
  assert.match(t.says(), /0 spans, 0 log records/);
  assert.equal((await t.send("nope", {}, token)).status, 404);
  assert.equal((await t.send("traces", new TextEncoder().encode("{"), token)).status, 400);
  assert.equal((await t.send("traces", {}, token, { "content-type": "text/plain" })).status, 415);
});

test("traces in a list: newest first, by service, and only those that failed", async () => {
  const t = await start();
  const token = await t.token();
  const id = (n: number) => TRACE.slice(0, 31) + n;
  await t.send("traces", traces("web", [{ id: 1, trace: id(1), name: "GET /a", at: START - 50_000 }, { id: 2, trace: id(2), name: "POST /b", at: START - 40_000 }, { id: 3, trace: id(3), name: "GET /c", at: START - 30_000 }]), token);
  await t.send("traces", traces("api", [{ id: 4, parent: 2, trace: id(2), name: "inner", at: START - 39_950, err: "Timeout" }]), token);
  const short = (list: TraceSum[]) => list.map((x) => [x.name, x.service, x.spans, x.errors, x.dur_us, x.err_type]);
  const b = ["POST /b", "web", 2, 1, 150_000, "Timeout"];
  assert.deepEqual(short(await readTraces(t.db, {})), [["GET /c", "web", 1, 0, 100_000, null], b, ["GET /a", "web", 1, 0, 100_000, null]]);
  assert.deepEqual(short(await readTraces(t.db, { failed: true })), [b]);
  assert.deepEqual(short(await readTraces(t.db, { service: "api" })), [b], "named by where it started");
  assert.deepEqual(await readTraces(t.db, { service: "' OR 1=1 --" }), []);
  assert.equal((await readTraces(t.db, {}, 1)).length, 1);
});

test("its page hears what comes in, as it was asked for, until it's left", async () => {
  const t = await start();
  const token = await t.token();
  const page = new AbortController();
  const said = t.watch({ service: "api", failed: true, level: 17 }, page.signal);
  const first = (await said.next()).value as Now;
  assert.deepEqual([first.services, first.traces, first.logs, first.counts.spans], [[], [], [], 0]);
  assert.equal(first.fresh, token, "while it can be copied");
  const then = said.next();
  await t.send("traces", traces("api", [{ id: 1, err: "Oops" }, { id: 2, trace: TRACE.slice(0, 31) + "1" }]), token);
  await t.send("logs", logs("api", [{ text: "fine" }, { text: "broke", severity: 17, trace: TRACE }]), token);
  await t.send("logs", logs("other", [{ text: "not mine", severity: 17 }]), token);
  const now = (await then).value as Now;
  assert.deepEqual([now.traces.map((x) => x.trace_id), now.logs.map((l) => [l.text, l.trace])], [[TRACE], [["broke", TRACE]]]);
  assert.deepEqual([now.services.find((s) => s.name === "api")!.n, now.services[0]!.hours.length], [2, 24]);
  const last = said.next();
  page.abort();
  assert.equal((await last).done, true);
  const odd = new AbortController();
  for (const input of [null, 1, "x", { service: 5, failed: "yes", level: -1 }, { service: "x".repeat(2000), level: NaN }]) {
    const it = t.watch(input, odd.signal);
    assert.equal((await it.next()).value.traces.length, 2, "what can't be read isn't a filter");
    await it.return(undefined);
  }
  odd.abort();
});

test("its page opens a trace in order, and a service's week of metrics", async () => {
  const t = await start();
  const token = await t.token();
  const bad = `${H}\u202e`;
  await t.send("traces", traces(bad, [{ id: 2, parent: 1, name: "inner", kind: 3, err: bad, msg: bad, at: START - 59_950 }, { id: 1, name: bad, attrs: { "http.request.method": "GET", "http.route": "/pay", "http.response.status_code": 502 } }]), token);
  await t.send("logs", logs(bad, [{ text: bad, severity: 17, trace: TRACE }]), token);
  await t.send("metrics", metric(bad, "heap.used", 42.5), token);
  const got = await t.call("trace", TRACE);
  assert.deepEqual(got.spans.map((s: any) => [s.depth, s.kind, s.failed, s.http, s.status]), [[0, "server", true, "GET /pay", 502], [1, "client", true, undefined, undefined]]);
  assert.deepEqual([got.logs.length, got.logs[0].level], [1, "error"]);
  for (const input of [null, 1, {}, "nope", `${TRACE}'`, TRACE.toUpperCase()]) assert.deepEqual(await t.call("trace", input), { spans: [], logs: [] });
  const [heap] = await t.call("metrics", got.spans[0].service);
  assert.deepEqual([heap.name, heap.unit, heap.values.length, heap.values.at(-1) ?? heap.values.at(-2)], ["heap.used", "MB", 168, 42.5]);
  for (const input of [null, 1, {}, "nobody", "x".repeat(2000)]) assert.deepEqual(await t.call("metrics", input), []);
  assert.deepEqual(t.lines, []);
});

test("whatever an app sends is text", async () => {
  const t = await start({ OTEL_SINK_ATTRIBUTES: "region" });
  const token = await t.token();
  const bad = `${H}‮ javascript:alert(1)`;
  await t.send("traces", traces(bad, [1, 2, 3].map((id) => ({ id, name: bad, err: bad, msg: bad, attrs: { region: bad } }))), token);
  await t.send("traces", traces("x".repeat(5000), [{ id: 9, parent: 9 }]), token);
  await t.send("logs", logs(bad, [{ text: bad, severity: 17, trace: TRACE }]), token);
  await t.send("metrics", metric(bad, bad, 1), token);
  await t.host.refresh();
  assert.notEqual(t.view().summary, "Can't be shown", t.lines.join());
  const views = [...t.host.current().values()].filter((v) => v.pack === "otel-sink");
  assert.ok(views.length >= 4);
  for (const v of views) {
    const html = await t.page(v.command);
    assert.ok(!html.includes(H), v.command);
    assert.doesNotMatch(html, /<img|<script>|href="javascript:|onerror="?=/i, v.command);
  }
  assert.deepEqual(t.lines, []);
});
