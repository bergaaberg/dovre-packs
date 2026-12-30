# otel-sink

## 1.5.0 — 2026-12-29

- On Dovre 2.0, a wait shows when it takes more than a quarter of a second: faint shapes for the page, a service's traces, its metrics and a trace's waterfall. The page was blank until then.
- Picking a service, Failed or a log level while the list is held still reads it once. It used to stay empty, or as it was.

## 1.4.0 — 2026-12-29

- On Dovre 2.0, it has a page of its own that follows along as things come in: services with a day of requests by hour, their traces and logs, and a week of each metric. A trace opens beside the list as a waterfall, on the span that failed deepest. Hold it still when it moves too fast.
- Needs a core `dovre-2.0` with `covers` and `motion` for a pack's own page. The 1.x pack is unchanged.

## 1.3.0 — 2026-12-29

- Runs on Dovre 2.0 too: `createOtelSinkPack2` in `dovre2.ts`, on core's `dovre-2.0` branch. Apps send to `/ingest/otel-sink` with a token made on its page. Local only. Not there yet: a service's repo (`OTEL_SINK_SERVICES`), Investigate, and the version on Deploys. The 1.x pack is unchanged.

## 1.2.2 — 2026-12-18

- Drops the page descriptions Bino read (`about`, retired in pack API 2.14).

## 1.2.1 — 2026-11-10

- Moved to Pack API 2.0 (dovre#484): needs Dovre with pack contract 2. Nothing changes in what it does. Its manifest now says `db: "raw"`, shown on its card: it keeps its own tables in Dovre's database.

## 1.2.0 — 2026-11-10

- The buttons beside an HTTP span are this pack's own place now (`hosts`: `span.actions`, filled by other packs as `"otel-sink/span.actions"`), not core's `span.actions` slot. Needs core API 1.39. Update `http` with it (1.2.0): an older `http` only fills core's slot, so its "Open in HTTP client" button is gone from a trace until it's updated too.

## 1.1.4 — 2026-11-10

- Needs core API 1.28 (it declared 1.24): It uses the `D1` types (1.27) and its tests `openDb`, `createWorker` and `ingestToken` (1.27, 1.28), so it says so. Nothing changes in what it does.

## 1.1.3 — 2026-11-09

- Takes core's types from the SDK (`dovre/pack.ts`), not core's internals. Nothing changes in what it does.

## 1.1.2 — 2026-11-09

- Imports core through its SDK, `dovre/pack.ts`, in place of core's own files. Needs core API 1.24.

## 1.1.1 — 2026-11-09

- Its pulse is `pulse` (`PulseFeed`), core's name for it; `avatar` was the old one.

## 1.1.0 — 2026-11-02

- A service's page says which repo and version it runs, linked on the forge (`OTEL_SINK_SERVICES`).
- Investigate on an erroring service and on a failing trace: hands Bino or an agent the service, span names, error types and counts, with the repo (never an error's message).
- Metrics show their week: hourly means over 7 days as a sparkline, with the range.

## 1.0.0 — 2026-11-02

- First versioned release: the pack as it was when packs got their own versions.
