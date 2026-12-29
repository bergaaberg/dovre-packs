/**
 * The OTel sink on Dovre 2.0's pack contract (core's docs/CANARY-SDK.md, on its `dovre-2.0` branch):
 * apps on this machine send OpenTelemetry straight in over OTLP/HTTP. index.ts is the 1.x pack; what's
 * kept, the tables and the numbers are the same: an allowlist of attributes, never a body, header or
 * user id, and a day of it (metrics a week).
 *
 * Its page is a script of its own (page/), through the contract's `app`, with the blocks for Terminal.
 * It's told when something comes in, and reads the tables again.
 *
 * Apps post to core's /ingest/otel-sink with a token made here. It's shown for ten minutes, from memory
 * only; Dovre keeps its hash. The token can send and never read.
 */
import { createHash } from "node:crypto";
import { decode, extraKeys, levelName, parseLogs, parseMetrics, parseTraces, type Signal } from "./otlp.ts";
import { encodeReply } from "./proto.ts";
import {
  BAD_ERR, ensureSchema, type ErrorSpan, insertLogs, insertPoints, insertSpans, LOG_RETENTION_MS, type LogEntry, MAX_LOGS, MAX_METRIC_ROWS, MAX_SPANS, METRIC_RETENTION_MS, type MetricTrend, prune, readLogs, readMetricTrends, readSummary, readTrace, readTraces, type ServiceSum, SPAN_RETENTION_MS, type TraceSpan, type TraceSum, WARN_ERR,
} from "./store.ts";
import { treeOrder } from "./view.ts";
import { pageOf } from "../page/kit.ts";
import { definePack, details, type PackContext, type PackUi, source } from "dovre/canary/sdk.ts";

const ID = "otel-sink";
const SHOWN_MS = 10 * 60_000;
/** warn and worse. */
const WARN = 13;
const REJECTED: Record<Signal, string> = { traces: "rejectedSpans", metrics: "rejectedDataPoints", logs: "rejectedLogRecords" };
const TONE = { ok: "ok", warn: "warn", bad: "bad", quiet: "neutral" } as const;
const WORD = { ok: "OK", warn: "Erroring", bad: "Failing", quiet: "Quiet" };
const KIND = ["", "internal", "server", "client", "producer", "consumer"];

type Seen = {
  services: ServiceSum[];
  errors: ErrorSpan[];
  counts: { spans: number; logs: number; metrics: number };
  /** The latest warnings and errors. */
  logs: LogEntry[];
  url: string;
  token?: { madeAt: number; usedAt?: number };
  /** A token just made, while it can be copied. */
  fresh?: string;
};
/** A log line as its page gets it. */
export type Line = { id: number; at: number; service: string; severity: number; level: string; text: string; trace?: string; attrs?: string };
/** What its page is told each time something came in. */
export type Now = {
  at: number;
  services: (Pick<ServiceSum, "name" | "version" | "environment" | "n" | "errors" | "rpm" | "errPct" | "p50" | "p95" | "status" | "lastAt"> & { hours: [number, number][] })[];
  traces: TraceSum[];
  logs: Line[];
  counts: Seen["counts"];
  url: string;
  token?: { madeAt: number; usedAt?: number };
  fresh?: string;
};
type Asked = { service?: string; failed?: boolean; level?: number };
type Opened = { trace: TraceSpan[]; logs: LogEntry[] } | { service: string; trends: MetricTrend[]; logs: LogEntry[] };

/** Record ids a command can carry. A service's name can be anything, so its id is a hash. */
const serviceId = (name: string) => `s-${createHash("sha256").update(name).digest("hex").slice(0, 24)}`;
const traceId = (id: string) => `t-${id}`;

function ago(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}
const round = (n: number) => String(Math.round(n * 1000) / 1000);
const ms = (n: number) => (n >= 1000 ? `${Math.round(n / 100) / 10} s` : `${Math.round(n * 10) / 10} ms`);
const pct = (s: ServiceSum) => ({ text: `${s.errPct}%`, tone: s.errPct >= BAD_ERR ? "bad" as const : s.errPct >= WARN_ERR ? "warn" as const : "neutral" as const });
const hot = (s: ServiceSum) => s.status === "warn" || s.status === "bad";
const wrong = (e: { err_type: string | null; http_status: number | null }) => e.err_type ?? (e.http_status ? `HTTP ${e.http_status}` : "Error");
const said = (l: LogEntry) => [l.body, [l.err_type, l.err_msg].filter(Boolean).join(": ")].filter(Boolean).join(" · ") || "(no text kept)";

function logTable(ui: PackUi, title: string, logs: LogEntry[], now: number, o: { service?: boolean; opens?: (l: LogEntry) => string | undefined } = {}) {
  return ui.table({
    title, items: logs, id: (l) => l.id, opens: o.opens, empty: "Nothing logged.",
    columns: [
      { label: "Log", value: said },
      { label: "Level", value: (l) => ({ text: levelName(l.severity), tone: l.severity >= 17 ? "bad" : l.severity >= WARN ? "warn" : "neutral" }) },
      o.service && { label: "Service", value: (l) => l.service },
      { label: "When", value: (l) => ago(l.at_us / 1000, now), minor: true },
    ],
  });
}

const line = (l: LogEntry): Line => ({
  id: l.id, at: l.at_us / 1000, service: l.service, severity: l.severity, level: levelName(l.severity), text: said(l),
  ...(l.trace_id ? { trace: l.trace_id } : {}), ...(l.attrs ? { attrs: l.attrs } : {}),
});
/** How often a page is told at most, and how often when nothing comes in, as the numbers are of the last minutes. */
const TELL_MS = 1000;
const STILL_MS = 30_000;

export function createOtelSinkPack2() {
  /** Pages waiting to hear that something came in. */
  const waiting = new Set<() => void>();
  const came = () => { for (const tell of [...waiting]) tell(); };
  /** Until something comes in, `ms` have gone, or the page is left. */
  const next = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
    const end = () => { clearTimeout(timer); waiting.delete(end); signal.removeEventListener("abort", end); done(); };
    const timer = setTimeout(end, ms);
    waiting.add(end);
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
  });
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
  });
  const asked = (v: unknown): Asked => {
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    return {
      ...(typeof o.service === "string" && o.service && o.service.length <= 1000 ? { service: o.service } : {}),
      ...(o.failed === true ? { failed: true } : {}), ...(typeof o.level === "number" && o.level > 0 ? { level: Math.min(24, Math.floor(o.level)) } : {}),
    };
  };
  async function nowOf(ctx: PackContext, a: Asked): Promise<Now> {
    await ensureSchema(ctx.db);
    const [kept, traces, logs, token] = await Promise.all([
      readSummary(ctx.db, ctx.now(), new Map()), readTraces(ctx.db, a), readLogs(ctx.db, { service: a.service, minSeverity: a.level }, 200), ctx.ingest.token(),
    ]);
    if (!kept.ok) throw new Error(kept.error);
    const shown = fresh && ctx.now() - fresh.at < SHOWN_MS ? fresh.token : undefined;
    return {
      at: kept.at,
      services: kept.services.map((s) => ({
        name: s.name, version: s.version, environment: s.environment, n: s.n, errors: s.errors, rpm: s.rpm, errPct: s.errPct, p50: s.p50, p95: s.p95, status: s.status, lastAt: s.lastAt,
        hours: s.hourly.map((h): [number, number] => [h.n, h.e]),
      })),
      traces, logs: logs.map(line), counts: kept.counts, url: ctx.ingest.url, ...(token ? { token } : {}), ...(shown ? { fresh: shown } : {}),
    };
  }
  let fresh: { token: string; at: number } | undefined;
  /** The services shown last, by the id their record has. */
  let named = new Map<string, string>();
  /** Rows in since the last prune: past a tenth of a cap, taking more in prunes by itself. */
  const since = { traces: 0, logs: 0, metrics: 0 };

  const pruned = async (ctx: PackContext) => {
    since.traces = since.logs = since.metrics = 0;
    await prune(ctx.db, ctx.now());
  };

  return definePack({
    id: ID,
    name: "OTel sink",
    icon: "chart",
    about: "Traces, metrics and logs your apps send straight in, kept for a day.",
    execution: "local-only",
    settings: [
      { key: "OTEL_SINK_ATTRIBUTES", label: "Extra attributes to keep", description: "By commas, besides the built-in list. Bodies, headers, cookies, tokens and user ids are never kept." },
      { key: "OTEL_SINK_LOG_BODIES", label: "Log bodies", description: "\"off\" keeps log records without their text." },
    ],
    // The tables are store.ts's to make (ensureSchema, all `IF NOT EXISTS`). A pack has the database
    // only with a migration of its own, so this one makes the first of them, as it does.
    migrations: [{ id: "1", sql: "CREATE TABLE IF NOT EXISTS otel_sink_services (name TEXT PRIMARY KEY, version TEXT, environment TEXT, source TEXT NOT NULL, first_us INTEGER NOT NULL, last_us INTEGER NOT NULL)" }],

    ingest: {
      maxBytes: 4 * 1024 * 1024,
      async take(ctx, input) {
        const d = await decode(input);
        if ("error" in d) return { status: d.status, body: d.error };
        await ensureSchema(ctx.db);
        const now = ctx.now();
        const extra = extraKeys(ctx.settings.OTEL_SINK_ATTRIBUTES);
        let rejected = 0;
        let why = "";
        if (d.signal === "traces") {
          const p = parseTraces(d.req as never, { now, retentionMs: SPAN_RETENTION_MS, extra });
          since.traces += await insertSpans(ctx.db, p.rows, p.services, "otlp", now);
          ({ rejected, why } = p);
        } else if (d.signal === "logs") {
          const p = parseLogs(d.req as never, { now, retentionMs: LOG_RETENTION_MS, extra, bodies: (ctx.settings.OTEL_SINK_LOG_BODIES ?? "").trim().toLowerCase() !== "off" });
          since.logs += await insertLogs(ctx.db, p.rows, p.services, "otlp", now);
          ({ rejected, why } = p);
        } else {
          const p = parseMetrics(d.req as never, { now, retentionMs: METRIC_RETENTION_MS, extra });
          since.metrics += await insertPoints(ctx.db, p.rows, p.services, "otlp", now);
          ({ rejected, why } = p);
        }
        if (since.traces > MAX_SPANS / 10 || since.logs > MAX_LOGS / 10 || since.metrics > MAX_METRIC_ROWS / 10) await pruned(ctx);
        came();
        if (d.proto) return { status: 200, body: encodeReply(rejected, why), contentType: "application/x-protobuf" };
        return { status: 200, body: JSON.stringify(rejected || why ? { partialSuccess: { [REJECTED[d.signal]]: rejected, errorMessage: why } } : {}), contentType: "application/json" };
      },
    },

    app: {
      ...pageOf(import.meta.url),
      // The token's buttons stay Dovre's own, as they ask first.
      covers: "blocks",
      calls: {
        watch: {
          about: "Say what's there, and again each time something comes in",
          async *run(ctx, input, { signal }) {
            const a = asked(input);
            while (!signal.aborted) {
              // Heard from here on, so what comes in while it's read isn't missed.
              const heard = next(STILL_MS, signal);
              yield await nowOf(ctx, a);
              await heard;
              if (!signal.aborted) await pause(TELL_MS, signal);
            }
          },
        },
        trace: {
          about: "Open a trace",
          run: async (ctx, input) => {
            const id = typeof input === "string" && /^[0-9a-f]{32}$/.test(input) ? input : undefined;
            await ensureSchema(ctx.db);
            if (!id) return { spans: [], logs: [] };
            const [spans, logs] = await Promise.all([readTrace(ctx.db, id), readLogs(ctx.db, { trace: id }, 50)]);
            return {
              spans: treeOrder(spans).map(({ s, depth }) => ({
                id: s.span_id, depth, name: s.name, service: s.service, kind: KIND[s.kind] ?? "", start: s.start_us, took: s.dur_us, failed: Boolean(s.err),
                ...(s.err ? { wrong: wrong(s) } : {}), ...(s.err_msg ? { said: s.err_msg } : {}), ...(s.http_status ? { status: s.http_status } : {}),
                ...(s.http_method || s.http_route ? { http: [s.http_method, s.http_route].filter(Boolean).join(" ") } : {}), ...(s.attrs ? { attrs: s.attrs } : {}),
              })),
              logs: logs.map(line),
            };
          },
        },
        metrics: {
          about: "Read a service's metrics over a week",
          run: async (ctx, input): Promise<MetricTrend[]> => {
            await ensureSchema(ctx.db);
            return typeof input === "string" && input.length <= 1000 ? readMetricTrends(ctx.db, input, ctx.now()) : [];
          },
        },
      },
    },

    sources: {
      sink: source({
        label: "What came in",
        everyMs: 60_000,
        load: async (ctx): Promise<Seen> => {
          await ensureSchema(ctx.db);
          await pruned(ctx);
          const kept = await readSummary(ctx.db, ctx.now(), new Map());
          if (!kept.ok) throw new Error(kept.error);
          named = new Map(kept.services.map((s) => [serviceId(s.name), s.name]));
          if (fresh && ctx.now() - fresh.at >= SHOWN_MS) fresh = undefined;
          return {
            services: kept.services, errors: kept.errors, counts: kept.counts,
            logs: await readLogs(ctx.db, { minSeverity: WARN }, 30),
            url: ctx.ingest.url, token: await ctx.ingest.token(), ...(fresh ? { fresh: fresh.token } : {}),
          };
        },
      }),
    },

    details: details({
      load: async (ctx, { id }): Promise<Opened | undefined> => {
        await ensureSchema(ctx.db);
        const trace = /^t-([0-9a-f]{32})$/.exec(id)?.[1];
        if (trace) return { trace: await readTrace(ctx.db, trace), logs: await readLogs(ctx.db, { trace }, 50) };
        const service = named.get(id);
        return service === undefined ? undefined : { service, trends: await readMetricTrends(ctx.db, service, ctx.now()), logs: await readLogs(ctx.db, { service }, 50) };
      },
      show({ data, now, ui }) {
        if (!data) return {};
        if ("trace" in data) {
          const start = Math.min(...data.trace.map((s) => s.start_us));
          return {
            blocks: [
              ui.table({
                title: "Spans", items: treeOrder(data.trace), id: ({ s }) => s.span_id, empty: "Its spans are gone. They're kept a day.",
                columns: [
                  { label: "Span", value: ({ s, depth }) => `${"· ".repeat(Math.min(depth, 8))}${s.name}` },
                  { label: "Service", value: ({ s }) => [s.service, KIND[s.kind]].filter(Boolean).join(" · "), minor: true },
                  { label: "Started", value: ({ s }) => `+${ms((s.start_us - start) / 1000)}`, num: true, minor: true },
                  { label: "Took", value: ({ s }) => ms(s.dur_us / 1000), num: true },
                  { label: "Went", value: ({ s }) => (s.err ? { text: wrong(s), tone: "bad" } : s.http_status ? String(s.http_status) : "") },
                ],
              }),
              data.logs.length > 0 && logTable(ui, "Logs", data.logs, now, { service: true }),
            ],
          };
        }
        return {
          blocks: [
            data.trends.length > 0 && ui.table({
              title: "Metrics", items: data.trends, id: (m) => m.name,
              columns: [
                { label: "Metric", value: (m) => m.name },
                { label: "Last hour with any", value: (m) => { const v = m.values.findLast((x) => x !== null); return v == null ? "" : `${round(v)}${m.unit ? ` ${m.unit}` : ""}`; }, num: true },
                { label: "Over 7 days", value: (m) => { const v = m.values.filter((x) => x !== null); return v.length ? `${round(Math.min(...v))} to ${round(Math.max(...v))}` : ""; }, num: true, minor: true },
              ],
            }),
            logTable(ui, "Logs", data.logs, now),
          ],
        };
      },
    }),

    actions: {
      token: {
        about: "Make the token apps send with, in place of the last one",
        run: async (ctx) => {
          fresh = { token: await ctx.ingest.newToken(), at: ctx.now() };
          return { ok: true, message: "The new token is on this page for ten minutes. An earlier one no longer works." };
        },
      },
      revoke: {
        about: "Take the token back, so nothing more gets in",
        run: async (ctx) => {
          await ctx.ingest.revoke();
          fresh = undefined;
          return { ok: true, message: "Nothing gets in until you make a new token. What's here stays its day." };
        },
      },
    },

    show({ sources, now, ui }) {
      const s = sources.sink.data;
      if (!s) return { summary: sources.sink.error ? "Not read" : "Reading…", page: { blocks: [ui.facts("OTel sink", [{ label: "Now", value: sources.sink.error ?? "Reading…" }])] } };
      const troubled = s.services.filter(hot);
      const worst = troubled.some((x) => x.status === "bad") ? "bad" as const : "warn" as const;
      const failed = [...Map.groupBy(s.errors, (e) => e.trace_id)];
      const known = new Set(failed.map(([id]) => id));
      const opens = (l: { trace_id: string | null }) => (l.trace_id && known.has(l.trace_id) ? traceId(l.trace_id) : undefined);

      return {
        summary: !s.services.length ? (s.token ? "Nothing in yet" : "Not set up") : troubled.length ? `${troubled.length} of ${s.services.length} services erroring` : `${s.services.length} ${s.services.length === 1 ? "service" : "services"}, none erroring`,
        ...(troubled.length ? { badge: { text: String(troubled.length), tone: worst } } : {}),
        entries: [
          ...s.services.map((x) =>
            ui.record({
              id: serviceId(x.name), title: x.name, group: "Services",
              note: x.status === "quiet" ? `Quiet · last heard ${ago(x.lastAt, now)}` : `${x.rpm} a minute · ${x.errPct}% errors · p95 ${ms(x.p95)}`,
              facts: [
                { label: "State", value: { text: WORD[x.status], tone: TONE[x.status] } },
                { label: "Requests, 15 minutes", value: `${x.n} (${x.rpm} a minute)` },
                { label: "Failed", value: { ...pct(x), text: `${x.errors} (${x.errPct}%)` } },
                x.n > 0 && { label: "Took", value: `p50 ${ms(x.p50)}, p95 ${ms(x.p95)}` },
                x.version && { label: "Version", value: x.version },
                x.environment && { label: "Environment", value: x.environment },
                { label: "Last heard", value: ago(x.lastAt, now) },
              ],
              blocks: [
                x.hourly.some((h) => h.n) && ui.chart({
                  title: "Requests by hour (UTC)", items: x.hourly, label: (h) => new Date(h.at).toISOString().slice(11, 16),
                  series: [{ label: "Requests", value: (h) => h.n }, { label: "Failed", value: (h) => h.e, tone: "bad" }],
                }),
              ],
            })),
          ...failed.map(([id, [e]]) =>
            ui.record({
              id: traceId(id), title: `${wrong(e!)} in ${e!.name}`, group: "Failed traces", note: `${e!.service} · ${ago(e!.start_us / 1000, now)}`,
              facts: [
                { label: "Service", value: e!.service, opens: serviceId(e!.service) },
                e!.err_msg && { label: "Said", value: { text: e!.err_msg, tone: "bad" } },
                { label: "When", value: ago(e!.start_us / 1000, now) },
                { label: "Trace", value: id, mono: true },
              ],
            })),
        ],
        page: {
          blocks: ui.blocks([
            s.fresh && ui.facts("New token, shown for ten minutes", [
              { label: "OTEL_EXPORTER_OTLP_HEADERS", value: `Authorization=Bearer%20${s.fresh}`, mono: true },
            ]),
            s.services.length > 0 && ui.table({
              title: "Services", items: [...s.services].sort((a, b) => Number(hot(b)) - Number(hot(a)) || a.name.localeCompare(b.name)), id: (x) => serviceId(x.name), opens: (x) => serviceId(x.name),
              columns: [
                { label: "Service", value: (x) => x.name },
                { label: "State", value: (x) => ({ text: WORD[x.status], tone: TONE[x.status] }) },
                { label: "A minute", value: (x) => x.rpm, num: true, minor: true },
                { label: "Errors", value: pct, num: true },
                { label: "p95", value: (x) => (x.n ? ms(x.p95) : ""), num: true, minor: true },
              ],
            }),
            failed.length > 0 && ui.table({
              title: "Failed traces", items: failed.slice(0, 20), id: ([id]) => id, opens: ([id]) => traceId(id),
              columns: [
                { label: "What", value: ([, [e]]) => `${wrong(e!)} in ${e!.name}` },
                { label: "Service", value: ([, [e]]) => e!.service },
                { label: "When", value: ([, [e]]) => ago(e!.start_us / 1000, now), minor: true },
              ],
            }),
            s.logs.length > 0 && logTable(ui, "Latest warnings and errors", s.logs, now, { service: true, opens }),
            ui.facts("Sending here", [
              { label: "OTEL_EXPORTER_OTLP_ENDPOINT", value: s.url, mono: true },
              { label: "OTEL_EXPORTER_OTLP_PROTOCOL", value: "http/protobuf", mono: true },
              { label: "Token", value: s.token ? `Made ${ago(s.token.madeAt, now)}, ${s.token.usedAt ? `last used ${ago(s.token.usedAt, now)}` : "not used yet"}` : { text: "None. Nothing gets in until you make one.", tone: "warn" } },
              { label: "Kept now", value: `${s.counts.spans} spans, ${s.counts.logs} log records, ${s.counts.metrics} metric hours` },
            ]),
          ]),
          actions: [
            ui.act("token", { label: s.token ? "Replace the token" : "Make a token", question: s.token ? "Make a new token? Apps with the old one stop getting in." : "Make the token your apps send with?" }),
            ...(s.token ? [ui.act("revoke", { label: "Take the token back", question: "Shut the address? Nothing gets in until you make a new token.", tone: "bad" })] : []),
          ],
        },
        home: {
          attention: troubled.map((x) => ({
            id: ui.link(serviceId(x.name)), kind: "failed_checks" as const, label: "Service", title: ui.text(`${x.name} is ${x.status === "bad" ? "failing" : "erroring"}`),
            note: `${x.errors} of ${x.n} requests failed in 15 minutes`, timestamp: x.lastAt, command: ui.link(serviceId(x.name)),
          })),
        },
      };
    },
  });
}
