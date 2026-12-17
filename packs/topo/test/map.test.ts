/**
 * Topo's catalog model & Apps views (dovre-packs#72, dovre-packs#189): `topoModel` (tiers, findings,
 * links, off-the-map items), `/apps` catalog (domain grouping & filters, health, PRs, moves, quiet
 * needs-attention disclosure), `/apps/:id` Dossier (standard docs ordering, direct health links,
 * `topo/app-*` host slots), and `/topo` + `/atlas` 301 redirects.
 */
import test from "node:test";
import assert from "node:assert/strict";
import yaml from "yaml";
import { parsePeak } from "@bergaaberg/peak";
import { html, type Pack, type Snapshot } from "dovre/pack.ts";
import { HOSTILE as H, assertFragment, assertInert, packApp } from "dovre/pack-testing.ts";
import { createTopoPack, topoModel } from "../index.ts";
import { parseText, type TopoEntry } from "../scan.ts";
import { drift } from "../drift.ts";
import { checkRules } from "../rules.ts";
import { appsPage, dossierPage } from "../view.ts";

const entry = (repo: string, text: string): TopoEntry => {
  const r = parseText(text);
  if (!("peak" in r)) throw new Error(r.problems.join(" "));
  return { repo, full: `acme/${repo}`, web: `https://github.com/acme/${repo}`, blob: `https://github.com/acme/${repo}/blob/HEAD/`, file: "peak.yaml", peak: r.peak, ...(r.domain ? { domain: r.domain } : {}) };
};

const FIXTURE = [
  entry("web", "name: Web\ndomain: publishing\ntier: active\nowner: '@o'\ndocs:\n  architecture: ARCHITECTURE.md\n  rules: AGENTS.md\nruns:\n  workers: [web]\n  buckets: [web-assets]\nuses: [acme/api, sentry]\nhealth:\n  links: [https://status.web.example/health]\n"),
  entry("api", "name: API\ndomain: platform\ntier: active\nowner: '@o'\ndocs:\n  architecture: ARCHITECTURE.md\n  rules: AGENTS.md\nruns:\n  workers: [api]\n  databases: [api-db]\n  queues: [api-jobs]\nuses: [acme/auth, acme/gone]\n"),
  entry("auth", "name: Auth\ntier: deprecated\n"),
  entry("docs", "name: Docs\ndomain: publishing\ntier: maintained\nuses: [acme/web]\n"),
  entry("lab", "name: Lab\ntier: scratch\n"),
];

test("topoModel: bands by tier, uses and used by, services, findings bad first, glyphs with what's missing, and look-alikes off the map", () => {
  const cloud = { at: 1, account: "a", have: { workers: ["web", "api", "api-cron"], databases: [], buckets: ["web-assets"], queues: ["api-jobs"], stores: [] }, failed: [] };
  const findings = checkRules({ entries: FIXTURE, owners: ["acme"], followedKnown: true });
  const m = topoModel({ entries: FIXTURE, findings, drift: drift(FIXTURE, cloud), coverage: [{ repo: "bare", full: "acme/bare", kind: "uncataloged", lines: [] }] });
  const by = Object.fromEntries(m.places.map((p) => [p.entry.repo, p]));
  assert.deepEqual(m.places.map((p) => [p.entry.repo, p.band]), [["web", 0], ["api", 0], ["auth", 2], ["docs", 1], ["lab", 2]]);
  assert.equal(by.auth!.deprecated, true);
  assert.deepEqual([by.web!.uses, by.web!.services, by.api!.usedBy, by.web!.usedBy], [["acme/api"], ["sentry"], ["acme/web"], ["acme/docs"]]);
  assert.deepEqual(by.api!.uses, ["acme/auth"], "a repo that isn't followed isn't drawn");
  assert.deepEqual(by.api!.findings.map((f) => [f.sev, f.tag]), [["bad", "missing"], ["warn", "rule: uses"], ["warn", "rule: uses"]]);
  assert.deepEqual(by.api!.glyphs, [{ kind: "workers", miss: false }, { kind: "databases", miss: true }, { kind: "queues", miss: false }]);
  assert.deepEqual(m.off.map((o) => o.key), ["acme/bare", "cf:workers:api-cron"]);
  assert.deepEqual(by.api!.looks, ["cf:workers:api-cron"], "api-cron looks like api's");
});

test("appsPage: domain grouping, domain/tier filters, snapshot PRs and last shipped, and quiet Needs attention disclosure", () => {
  const snapshot = {
    prs: {
      ok: true,
      value: {
        mine: [{ repo: "acme/web", number: 42, title: "Ship header", url: "https://github.com/acme/web/pull/42", draft: false, updatedAt: "", branch: "feat/h", author: "me", review: null, checks: "ok", openThreads: 0, body: "", additions: 1, deletions: 0, headSha: "abc", labels: [], files: [], reviews: [], requested: [], runs: [] }],
        review: [{ repo: "acme/web", number: 43, title: "Fix cache", url: "https://github.com/acme/web/pull/43", draft: false, updatedAt: "", branch: "fix/c", author: "bob", review: null, checks: "ok", openThreads: 0, body: "", additions: 1, deletions: 0, headSha: "def", labels: [], files: [], reviews: [], requested: [], runs: [] }],
      },
    },
    moves: {
      ok: true,
      value: [{ at: "2026-12-10T14:22:00Z", actor: "me", bot: false, repo: "acme/web", type: "ReleaseEvent", verb: "released", title: "v1.4.0", url: "https://github.com/acme/web/releases/tag/v1.4.0" }],
    },
  } as unknown as Snapshot;

  const page = String(appsPage({ entries: FIXTURE, coverage: [{ repo: "bare", full: "acme/bare", kind: "uncataloged", lines: [] }], snapshot }));
  assert.match(page, /5 cataloged apps · 2 domains/);
  assert.match(page, /<tr class="topo-group"><th colspan="7">platform \(1\)/);
  assert.match(page, /<tr class="topo-group"><th colspan="7">publishing \(2\)/);
  assert.match(page, /<tr class="topo-group"><th colspan="7">unassigned \(2\)/);
  assert.match(page, /href="\/apps\/web"/);
  assert.match(page, /href="\/apps\/web#work">2<\/a>/, "shows 2 open PRs for web");
  assert.match(page, />2026-12-10<\/span>/, "shows last shipped date for web");
  assert.match(page, /<details class="topo-attention"><summary>Needs attention: 1 without peak\.yaml<\/summary>/);
  assert.doesNotMatch(page, /\/ops#/, "never links to dead /ops#");
  assertFragment("appsPage", page);

  const byDom = String(appsPage({ entries: FIXTURE, domain: "publishing" }));
  assert.match(byDom, /Catalog[\s\S]*2 apps/);
  assert.match(byDom, /Web/);
  assert.match(byDom, /Docs/);
  assert.doesNotMatch(byDom, /API|Auth|Lab/);
  assert.doesNotMatch(byDom, /class="topo-group"/, "flat table when filtered to a single domain");

  const unassigned = String(appsPage({ entries: FIXTURE, domain: "_none", tier: "scratch" }));
  assert.match(unassigned, /Lab/);
  assert.doesNotMatch(unassigned, /Web|API|Auth|Docs/);
});

test("dossierPage: ordered docs, direct health links (no /ops#), dependencies, and 404 for unknown apps", async () => {
  const e = entry("quill", `name: Quill
domain: publishing
tier: active
owner: '@o'
url: https://quill.example
docs:
  notes: docs/NOTES.md
  runbook: RUNBOOK.md
  architecture: ARCHITECTURE.md
  rules: AGENTS.md
  adr: docs/ADR.md
  design: DESIGN.md
health:
  links: [https://quill.example/healthz]
components:
  - name: web
    owns: [src/]
    rules: AGENTS.md
    owner: '@web'
uses: [acme/api, stripe]
`);
  const api = entry("api", "name: API\ndomain: platform\n");
  const model = topoModel({ entries: [e, api] });
  const out = String(dossierPage({
    entry: e,
    place: model.places[0]!,
    model,
    hosted: false,
    slots: { status: [], work: [], activity: [], checks: [] },
  }));
  // Standard docs keys come in DOC_ORDER before custom keys.
  const archIdx = out.indexOf(">architecture<");
  const designIdx = out.indexOf(">design<");
  const adrIdx = out.indexOf(">adr<");
  const rulesIdx = out.indexOf(">rules<");
  const runbookIdx = out.indexOf(">runbook<");
  const notesIdx = out.indexOf(">notes<");
  assert.ok(archIdx > 0 && archIdx < designIdx && designIdx < adrIdx && adrIdx < rulesIdx && rulesIdx < runbookIdx && runbookIdx < notesIdx, "standard docs keys sorted before custom keys");
  assert.match(out, /href="https:\/\/quill\.example\/healthz"/);
  assert.doesNotMatch(out, /\/ops#/, "no dead /ops# link");
  assert.match(out, /href="\/apps\/api">api<\/a>/);
  assert.match(out, /stripe · service/);
  assertFragment("dossierPage", out);
});

test("/apps/:id hosts topo/app-* slots from other packs, handles /topo and /atlas 301 redirects, and returns 404 for unknown app", async () => {
  const gotArgs: unknown[] = [];
  const consumer: Pack = {
    manifest: { api: "2.11", id: "metrics", name: "Metrics", description: "Test slot filler", domain: "general", uses: ["topo"] },
    slots: () => ({
      "topo/app-status": (arg) => (gotArgs.push(["status", arg]), html`<p>Up 99.9%</p>`),
      "topo/app-work": (arg) => (gotArgs.push(["work", arg]), html`<p>2 open tasks</p>`),
      "topo/app-activity": (arg) => (gotArgs.push(["activity", arg]), html`<p>Deployed 1h ago</p>`),
      "topo/app-checks": (arg) => (gotArgs.push(["checks", arg]), html`<p>Cross-app check passed</p>`),
    }),
  };

  const pack = createTopoPack();
  const { get } = packApp([pack, consumer], {
    hosted: true,
    forge: {
      id: "github",
      name: "GitHub",
      can: [],
      host: "github.com",
      repos: async () => ["acme/web", "acme/api"],
      file: async (repo, path) =>
        path === "peak.yaml"
          ? repo === "acme/web"
            ? "name: Web\ndomain: publishing\ntier: active\nowner: '@o'\nurl: https://web.example\nhealth:\n  links: [https://web.example/health]\nuses: [acme/api]\n"
            : "name: API\ndomain: platform\nowner: '@o'\n"
          : undefined,
    },
  });

  const dossierRes = await get("/apps/web");
  assert.equal(dossierRes.status, 200);
  const body = await dossierRes.text();
  assert.match(body, /Up 99\.9%/);
  assert.match(body, /2 open tasks/);
  assert.match(body, /Deployed 1h ago/);
  assert.match(body, /Cross-app check passed/);
  assert.match(body, /href="https:\/\/web\.example\/health"/);
  assert.doesNotMatch(body, /\/ops#/);
  assert.equal(gotArgs.length, 4);
  assert.deepEqual(gotArgs[0], ["status", { repo: "web", full: "acme/web", name: "Web", tier: "active", domain: "publishing", url: "https://web.example" }]);

  assert.equal((await get("/apps/does-not-exist")).status, 404);

  const topoRedir = await get("/topo?at=acme/web");
  assert.deepEqual([topoRedir.status, topoRedir.headers.get("location")], [301, "/apps/web"]);

  const topoPlain = await get("/topo");
  assert.deepEqual([topoPlain.status, topoPlain.headers.get("location")], [301, "/apps"]);

  const atlasRedir = await get("/atlas?tier=active");
  assert.deepEqual([atlasRedir.status, atlasRedir.headers.get("location")], [301, "/apps?tier=active"]);
});

test("appsPage & dossierPage stay inert with hostile repo, domain, tier, docs, health links, and service names", () => {
  const evil = entry("evil", `name: ${JSON.stringify(H)}\ntier: ${JSON.stringify(H)}\ndocs:\n  architecture: ${JSON.stringify(`${H}.md`)}\n  ${JSON.stringify(H)}: ${JSON.stringify(`other/${H}.md`)}\nhealth:\n  links: [https://example.com/${encodeURIComponent(H)}]\nruns:\n  workers: [${JSON.stringify(H)}]\nuses: [acme/web, ${JSON.stringify({ service: "x" })}]\n`);
  const e = { ...evil, repo: H, full: `acme/${H}`, domain: H };
  const orphans = [{ kind: "workers" as const, name: H }, { kind: "objects" as const, name: H, worker: H }];
  const entries = [...FIXTURE, e];
  const driftView = { configured: true, declares: true, drift: { missing: [], orphans } };

  for (const at of [undefined, `acme/${H}`.toLowerCase(), `cf:workers:${H}`]) {
    const p = String(appsPage({ entries, drift: driftView, at }));
    assertInert(`apps ${at}`, p);
    assertFragment(`apps ${at}`, p);
  }
  const model = topoModel({ entries, drift: driftView.drift });
  const evilPlace = model.places.find((p) => p.entry.repo === H)!;
  const d = String(dossierPage({
    entry: e,
    place: evilPlace,
    model,
    hosted: true,
    slots: { status: [html`${H}`], work: [html`${H}`], activity: [html`${H}`], checks: [html`${H}`] },
    drift: driftView,
  }));
  assertInert("dossier hostile", d);
  assertFragment("dossier hostile", d);
});
