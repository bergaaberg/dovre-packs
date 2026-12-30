# http

## 1.9.0 — 2026-12-30

- On Dovre 2.0, chains: requests sent one after another, each with what it needs from the answers before it. A value comes from an earlier step, from what's typed at the start, or from what's typed when the run gets there. A step can be another chain, can ask first and show exactly what it will send, and one that only reads can ask again until a field has a value.
- A run stops at the first failure, open on what was sent and answered. `Run on from here` keeps the answers from the steps before. They're in memory only: gone at midnight, and when Dovre stops.
- `Make a chain of these` turns what you sent today into steps, linked by the values that were used.
- A chain is kept as one `.http` file, in `chains` in the `keep` folder, without what signs you in. The new `as` option says who a step can be sent as, as headers by API.

## 1.8.0 — 2026-12-30

- On Dovre 2.0, what you sent today is listed on the page, and a press brings a request back with its answer. It's in memory only: gone at midnight, and when Dovre stops.
- `Keep` saves a request as a `.http` file in the folder the new `keep` option names, and it's then listed first on the page. Its answer is never saved, and what signs you in is left out: tokens, passwords, cookies and API keys. Change its name in place, and take it out with an undo. Without `keep` there's no button.

## 1.7.0 — 2026-12-29

- On Dovre 2.0, an id in an answer leads on: press the arrow beside it, and the request that takes it opens filled in, in any of your APIs. One that only reads is sent right away. The back button goes to the answer you came from. It goes by names, such as `customerId` or an `id` in `customer`.
- A gap that's only called `id` is no longer filled in with an id typed for something else.
- In an answer, Enter on `Show 100 more` works.

## 1.6.0 — 2026-12-29

- On Dovre 2.0, a wait shows when it takes more than a quarter of a second: faint cards where your APIs will be, and a moving line under the search field while it finds or opens a request.

## 1.5.0 — 2026-12-29

- On Dovre 2.0, a new look and more to work with. Your APIs are listed before you search. The body is a code field with colours that says which line isn't valid JSON, and headers are rows: paste several lines and each gets its own. Headers you typed follow along to the next request to the same API, and to no other.
- An answer is a tree to fold, search and copy from, with long numbers as they were written. Send the same request again and it marks what changed since last time. While you wait it says for how long, and how long it took last time.
- A body whose description allows null first is filled in from what comes after it, where it used to be just `null`.
- Needs a core `dovre-2.0` with `covers` and `motion` for a pack's own page. The 1.x pack is unchanged.

## 1.4.0 — 2026-12-29

- On Dovre 2.0, an API's own description can be read from test or this machine: `descriptions` has the address by checkout. It wins over the file in the checkout, and is asked for once an hour and on Look again. One that can't be read says so, and keeps the one from before, or the file when there never was one.
- A checkout with many OpenAPI files has up to 30 read, not 5, and says so when there are more.

## 1.3.0 — 2026-12-29

- Runs on Dovre 2.0 too, as a new client and not a port: `createHttpPack2` in `dovre2.ts`, on core's `dovre-2.0` branch. Find a request over every OpenAPI file in the checkouts, or paste a URL or a curl; fill in what's missing in the path; send it to this machine or to test. Where an API answers on this machine comes from its `launchSettings.json`, and where test is from the instance (`test`, `testOrigins`); nothing else gets a request. What's sent and answered is on that page only. Not there yet: signing in for you, comparing, following, keeping and chains. Local only. The 1.x pack is unchanged.

## 1.2.3 — 2026-12-18

- Drops the page description Bino read (`about`, retired in pack API 2.14); the "needs your click" pill styles itself instead of borrowing core's chat class.

## 1.2.2 — 2026-11-14

- First run suggests it where a checkout has .http files. Nothing changes in what it does.

## 1.2.1 — 2026-11-10

- Moved to Pack API 2.0 (dovre#484): needs Dovre with pack contract 2. Nothing changes in what it does. Its manifest now says `db: "raw"`, shown on its card: it keeps its own tables in Dovre's database. It fills otel-sink's own place only; core's `span.actions` slot is gone.

## 1.2.0 — 2026-11-10

- "Open in HTTP client" on a trace's span fills otel-sink's own place (`"otel-sink/span.actions"`, with `uses: ["otel-sink"]`), and what it's handed there is checked before it's read. Needs core API 1.39. It still fills core's `span.actions` slot as well, so an older otel-sink keeps its button; update otel-sink to 1.2.0 with it.

## 1.1.5 — 2026-11-10

- `HTTP_SECRETS` is marked as naming the settings it reads (`namesKeys`), so the secrets it fills in count as its own and the Packs page lists them. Nothing changes in what it sends. Needs core API 1.36.

## 1.1.4 — 2026-11-09

- Takes `strictOrigin` and core's types from the SDK (`dovre/pack.ts`), not core's internals. Nothing changes in what it does. Needs core API 1.27.

## 1.1.3 — 2026-11-09

- Logs its writes with `ctx.logged`, not core's `logAction`. Same names in the actions log. Needs core API 1.25.

## 1.1.2 — 2026-11-09

- Imports core through its SDK, `dovre/pack.ts`, in place of core's own files. Needs core API 1.24.

## 1.1.1 — 2026-11-09

- The old `…Crate` export alias is gone: import the `…Pack` name.

## 1.1.0 — 2026-11-02

- Checkouts come from core (`ctx.checkouts()` / `ctx.checkout()`, API 1.7): in a pack session (`node src/run.ts http <checkout>`) only that one is offered (dovre#368).

## 1.0.0 — 2026-11-02

- First versioned release: the pack as it was when packs got their own versions.
