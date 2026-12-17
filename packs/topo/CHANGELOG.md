# topo

## 1.4.0 — 2026-12-17

- Adds `architecture-doc`, `rules-doc`, and `boundary` (`TOPO_BOUNDARIES`) rules to `packs/topo/rules.ts` alongside a read-only `topo_checks` MCP tool.
- Fills Core's `review.context` slot (`PACK_API 2.13`) by matching changed PR files against component `owns` patterns (`matchOwns`) and attaching component `rules` plus `docs.architecture` / `docs.design` / `docs.rules`.

## 1.3.0 — 2026-12-17

- Replaces the procedural SVG contour map on `/topo` with the `/apps` catalog (grouped/filterable by domain and tier, showing health dot, deployed runs, open PRs, last shipped date, and checks) and `/apps/:id` App Dossier hosting `topo/app-status`, `topo/app-work`, `topo/app-activity`, and `topo/app-checks` slots.
- Preserves optional `domain` from `peak.yaml`, removes the dead `/ops#` link in favor of direct `health.links`, orders standard `docs` keys first, moves Topo into the Apps navigation group, and keeps `/topo` and `/atlas` as 301 redirects to `/apps`.

## 1.2.0 — 2026-12-16

- Exposes `Pack.orient` (`map`, `brief`, `next`) and read-only lookups (`map`, `brief`, `checks`) so Bino and MCP agents can query `peak.yaml` architecture, components, docs, and drift checks.
- Needs Dovre with pack API 2.11.

## 1.1.6 — 2026-11-14

- First run suggests it where a checkout has a peak.yaml. Nothing changes in what it does.

## 1.1.5 — 2026-11-10

- Moved to Pack API 2.0 (dovre#484): needs Dovre with pack contract 2. Nothing changes in what it does.

## 1.1.4 — 2026-11-09

- Lists checkouts only through `ctx.checkouts()`, without its own fallback into core's internals. Nothing changes on a core that runs it.

## 1.1.3 — 2026-11-09

- Takes `strictOrigin` and core's types from the SDK (`dovre/pack.ts`), not core's internals. Nothing changes in what it does. Needs core API 1.27.

## 1.1.2 — 2026-11-09

- Imports core through its SDK, `dovre/pack.ts`, in place of core's own files. Needs core API 1.24.

## 1.1.1 — 2026-11-08

- Tests follow core: New work's page moved into the issues pack (dovre#402), and a proposal's `text` is optional now that one can carry `files` (API 1.17). The pack itself is unchanged.

## 1.1.0 — 2026-11-02

- Checkouts come from core (`ctx.checkouts()`, API 1.7): in a pack session only its one checkout is scanned. The scan now reads git checkouts only, as the checkout list already did (dovre#368).

## 1.0.0 — 2026-11-02

- First versioned release: the pack as it was when packs got their own versions.
