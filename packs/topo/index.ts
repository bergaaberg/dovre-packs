/**
 * Topo (`topo`): app catalog & architecture dossiers from each repo's `peak.yaml` (bergaaberg/peak).
 * Locally it reads checkouts under the code folder and the forge's copies (default branch) for
 * un-checked-out repos; hosted it reads the forge. Serves `/apps` (catalog grouped by domain &
 * tier) and `/apps/:id` (App Dossier hosting `topo/app-status`, `topo/app-work`, `topo/app-activity`,
 * and `topo/app-checks` slots), keeping `/topo` and `/atlas` as 301 redirects. Also checks
 * Cloudflare drift, runs peak rules, injects slots (`/agents/new`, PR cards, New work), provides
 * Bino/MCP orientation, and opens peak.yaml fix PRs (`topo.peak-pr`).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { type AppEnv, type Html, type LookupKind, type Pack, type PackContext, type PackOrient, type PackTool, type Snapshot, strictOrigin } from "dovre/pack.ts";
import { TopoCatalog } from "./catalog.ts";
import { CloudInventory } from "./cloud.ts";
import { declaresCloudflare, drift } from "./drift.ts";
import { type FixDone, runFix, WRITE } from "./fix.ts";
import { ForgeCatalog } from "./forge.ts";
import { appHref, keyOf, topoModel } from "./map.ts";
import { driftNeeds, RING, topoBrief } from "./needs.ts";
import { matchOwns, topoChecksLines, topoMapLines, topoRepoBrief, topoReviewContext } from "./orient.ts";
import { checkRules, parseBoundaries, rulesOff } from "./rules.ts";
import { domainOf, TopoScanner } from "./scan.ts";
import { CSS } from "./style.ts";
import { appsPage, binoLines, componentField, dossierPage, driftLines, type DriftView, notFoundAppPage, prFacts, prLead, projectsPanel, ruleLines, type RulesView, rulesSettings } from "./view.ts";

export { TopoScanner, type TopoEntry, type TopoProblem, type TopoRepo } from "./scan.ts";
export { ForgeCatalog, type ForgeRead } from "./forge.ts";
export { TopoCatalog, type Coverage } from "./catalog.ts";
export { CloudInventory, type CloudRead } from "./cloud.ts";
export { drift, type Drift, type Missing, type Orphan } from "./drift.ts";
export { checkRules, type Finding, parseBoundaries, RULES, type RuleId, rulesOff } from "./rules.ts";
export { matchOwns, topoReviewContext } from "./orient.ts";
export { driftNeeds, RING, topoBrief } from "./needs.ts";
export { appHref, appsAt, topoModel } from "./map.ts";
export { claimText, dropText, runFix, startText, wranglerRuns } from "./fix.ts";

export type TopoDeps = {
  /** Keeps what it read for 30 s; default: one over `ctx.codeDir` (none without a code folder). */
  scanner?: TopoScanner;
  /** Keeps what it read for 15 min (the forge's answer up to a day, or until a push); default: one over `ctx.forge()`. */
  forge?: ForgeCatalog;
  /** Keeps what it read for 15 min; default: one over the CF_ACCOUNT_ID and CF_API_TOKEN settings. */
  cloud?: CloudInventory;
};

/** Branches a peak.yaml is read from, as far as Topo can tell from a push. */
const MAIN = /^(main|master)$/;

/** When I last pushed to a main branch (ms), from the gathered moves: a peak.yaml may have changed there. */
export function lastPush(s: Snapshot | undefined): number | undefined {
  if (!s?.moves.ok) return undefined;
  let last: number | undefined;
  for (const m of s.moves.value) {
    if (m.type !== "PushEvent" || !MAIN.test(m.title ?? "")) continue;
    const at = Date.parse(m.at);
    if (Number.isFinite(at) && (last === undefined || at > last)) last = at;
  }
  return last;
}

export function createTopoPack(o: TopoDeps = {}): Pack {
  let catalog: TopoCatalog | undefined;
  let cloud: CloudInventory | undefined;
  /** How the last fix PR went, by the place it was asked from: shown once on its page. */
  const done = new Map<string, FixDone>();
  const cloudOf = (ctx: PackContext) => (cloud ??= o.cloud ?? new CloudInventory({ env: () => ({ account: ctx.env.CF_ACCOUNT_ID, token: ctx.env.CF_API_TOKEN }) }));
  /** Drift as of the last reads: the files against the last Cloudflare read. */
  const driftOf = (ctx: PackContext): DriftView => {
    const c = cloudOf(ctx);
    const entries = of(ctx).list();
    const read = c.configured() ? c.peek() : undefined;
    return { configured: c.configured(), read, drift: read ? drift(entries, read) : undefined, declares: declaresCloudflare(entries) };
  };
  /** The rule findings as of the last reads. */
  const rulesOf = (ctx: PackContext): RulesView => {
    const t = of(ctx);
    const { off, unknown } = rulesOff(ctx.env.TOPO_RULES_OFF);
    const { rules: boundaries, invalid: invalidBoundaries } = parseBoundaries(ctx.env.TOPO_BOUNDARIES);
    const f = ctx.forge();
    const read = t.forge?.peek();
    const findings = checkRules({
      entries: t.list(),
      problems: t.problems(),
      bare: t.bare(),
      owners: (f?.owners ?? "").split(",").map((owner) => owner.trim()).filter(Boolean),
      followedKnown: !!read && !read.error,
      unread: read?.failed,
      off,
      boundaries,
      hasRulesFile: (e) => !!e.dir && (existsSync(join(e.dir, "AGENTS.md")) || existsSync(join(e.dir, "CLAUDE.md"))),
    });
    return { findings, off, unknown, ...(invalidBoundaries.length ? { invalidBoundaries } : {}) };
  };
  /** The catalog over the code folder and the forge (made on first use, so every hook works before init too). */
  const of = (ctx: PackContext): TopoCatalog => {
    if (catalog) return catalog;
    const codeDir = ctx.hosted ? undefined : ctx.codeDir;
    const checkouts = () => ctx.checkouts?.() ?? [];
    const scanner = o.scanner ?? (codeDir ? new TopoScanner(codeDir, { names: checkouts }) : undefined);
    const forge = o.forge ?? new ForgeCatalog({ forge: () => ctx.forge() });
    return (catalog = new TopoCatalog({ scanner, forge, checkouts }));
  };
  /** Fresh forge and Cloudflare reads, then the page's region redrawn. */
  const reload = async (ctx: PackContext, force = false) => {
    const f = of(ctx).forge;
    const c = cloudOf(ctx);
    const before = [f?.peek(), c.peek()];
    const pushed = force ? undefined : lastPush(ctx.snapshot());
    const after = await Promise.all([f?.can() ? f.load(force || (pushed ? { after: pushed } : false)) : before[0], c.load(force)]);
    if (after.some((r, i) => r !== before[i])) ctx.publish(["topo"]);
  };
  const briefText = (ctx: PackContext, repo: string): string | undefined => {
    const t = of(ctx);
    const entry = t.entry(repo);
    if (entry) return topoRepoBrief(entry, rulesOf(ctx).findings, driftOf(ctx).drift);
    const q = repo.trim().toLowerCase();
    const qs = q.replace(/^.*\//, "");
    const bad = t.problems().find((p) => p.full?.toLowerCase() === q || p.repo.toLowerCase() === q || (p.full ?? p.repo).replace(/^.*\//, "").toLowerCase() === qs);
    return bad ? `**${bad.full ?? bad.repo}** has an invalid \`${bad.file}\`: ${bad.problems.join("; ")}` : undefined;
  };
  const checksLines = (ctx: PackContext, repo?: string, includeWarnings = false) =>
    topoChecksLines({
      findings: rulesOf(ctx).findings,
      problems: of(ctx).problems(),
      drift: driftOf(ctx).drift,
      ...(includeWarnings ? { warnings: of(ctx).list() } : {}),
      ...(repo ? { repo } : {}),
    });
  return {
    manifest: {
      api: "2.13",
      version: "1.4.0",
      id: "topo",
      name: "Topo",
      description: "App catalog and architecture dossiers from peak.yaml: domains, tiers, components, docs, dependencies, and Cloudflare drift",
      domain: "general",
      markers: ["peak.yaml"],
      execution: "any",
      everyMs: 15 * 60_000,
      hosts: [
        { name: "app-status", about: "Live health, deployments, or runtime status shown on an app's Dossier" },
        { name: "app-work", about: "Open tasks, bugs, or initiatives shown on an app's Dossier" },
        { name: "app-activity", about: "Recent deploys, runs, or activity shown on an app's Dossier" },
        { name: "app-checks", about: "Additional policy, architecture, or audit checks shown on an app's Dossier" },
      ],
      settings: [
        { key: "CF_ACCOUNT_ID", label: "Cloudflare account id", help: "For drift: what the peak.yaml files declare on Cloudflare against what's there." },
        {
          key: "CF_API_TOKEN",
          label: "Cloudflare API token (read-only)",
          secret: true,
          help: "Workers Scripts, D1, Workers KV Storage, Workers R2 Storage and Queues Read. Without it Topo doesn't check drift.",
        },
        { key: "TOPO_RULES_OFF", label: "Rules switched off", help: "Rule ids, comma-separated: owner, component, scratch-runs-nothing, uses, architecture-doc, rules-doc, boundary. Every rule is on unless named here." },
        { key: "TOPO_BOUNDARIES", label: "Dependency boundaries", help: "Comma- or newline-separated rules like publishing -> !internal, tier:active -> !tier:scratch." },
      ],
      rings: [{ kind: RING, label: "Topo finds drift", hint: "Something a peak.yaml declares isn't on Cloudflare, or something there is in no peak.yaml", off: true }],
      paths: ["apps", "atlas"],
    },
    writes: [{ kind: WRITE, label: "Open a PR fixing a repo's peak.yaml" }],
    init: (ctx) => void of(ctx),
    refresh: (ctx) => reload(ctx),
    styles: CSS,
    nav: () => [{ href: "/apps", title: "Apps", icon: "contours", group: "Apps" }],
    pages: () => [{ title: "Apps", href: "/apps", icon: "⛰", about: "App catalog, architecture dossiers, ownership, and Cloudflare drift", also: ["apps", "topo", "atlas", "catalog", "peak", "range", "manifest", "repos", "coverage"] }],
    finds: (ctx) =>
      of(ctx)
        .list()
        .slice(0, 200)
        .map((e) => {
          const dom = domainOf(e);
          return {
            title: e.peak.name,
            sub: `${dom ? `${dom} · ` : ""}${e.peak.tier} · ${e.full ?? e.repo}`,
            href: appHref(e),
            also: [e.repo, ...(e.full ? [e.full] : []), ...(dom ? [dom] : [])],
          };
        }),
    needs: (ctx) => {
      const d = driftOf(ctx);
      return d.read ? driftNeeds(d.drift, d.read.at) : [];
    },
    brief: (ctx) => topoBrief({ drift: driftOf(ctx).drift, findings: rulesOf(ctx).findings, problems: of(ctx).problems() }),
    bino: (ctx) => {
      const d = driftLines(driftOf(ctx).drift, 500);
      const r = ruleLines(rulesOf(ctx).findings, 300);
      return [d, r, binoLines(of(ctx).list(), 1400 - d.length - r.length)].filter(Boolean).join("\n");
    },
    orient: (ctx): PackOrient => ({
      map: () => topoMapLines(of(ctx).list(), of(ctx).coverage()),
      brief: (repo) => briefText(ctx, repo),
      next: ({ repo }) => checksLines(ctx, repo),
    }),
    lookups: (ctx): LookupKind[] => [
      {
        kind: "map",
        when: "Catalog of repos with peak.yaml (domain, tier, components, runs) and coverage counts.",
        fields: [],
        run: () => {
          const lines = topoMapLines(of(ctx).list(), of(ctx).coverage());
          return lines.length ? lines.join("\n") : "No cataloged repos found.";
        },
      },
      {
        kind: "brief",
        when: "A single repo's peak.yaml summary: domain, tier, owner, components, docs, runs, dependencies, and any findings or drift.",
        fields: [{ name: "repo", about: "repo name or owner/name", required: true, max: 120 }],
        run: (a) => briefText(ctx, a.repo ?? "") ?? `No peak.yaml found for ${a.repo ?? "?"}.`,
      },
      {
        kind: "checks",
        when: "Architecture/policy rule findings, invalid peak.yaml files, and Cloudflare drift across repos (or for one repo).",
        fields: [{ name: "repo", about: "optional repo name or owner/name", max: 120 }],
        run: (a) => {
          const lines = checksLines(ctx, a.repo || undefined);
          return lines.length ? lines.join("\n") : a.repo ? `No Topo findings or drift for ${a.repo}.` : "No Topo findings or drift.";
        },
      },
    ],
    tools: (ctx): PackTool[] => [
      {
        name: "checks",
        description: "Run Topo's portfolio architecture, rules, boundary, and Cloudflare drift checks (across all repos or for one repo).",
        readOnly: true,
        input: {
          type: "object",
          properties: {
            repo: { type: "string", description: "Optional repo name or owner/name" },
            include_warnings: { type: "boolean", description: "Include peak.yaml parser warnings" },
          },
        },
        run(args) {
          const repo = typeof args.repo === "string" && args.repo.trim() ? args.repo.trim() : undefined;
          const includeWarnings = args.include_warnings === true;
          const lines = checksLines(ctx, repo, includeWarnings);
          return { text: lines.length ? lines.join("\n") : repo ? `All Topo checks clear for ${repo}.` : "All Topo checks clear." };
        },
      },
    ],
    settings: (ctx) => {
      const { off, unknown, invalidBoundaries } = rulesOf(ctx);
      return rulesSettings(off, unknown, invalidBoundaries);
    },
    slots: (ctx) => ({
      "agents.new": ({ repo }) => componentField(repo, of(ctx).get(repo)),
      "pr.lead": ({ repo }) => prLead(of(ctx).get(repo)),
      "pr.facts": ({ repo }) => prFacts(of(ctx).entry(repo)),
      "review.context": ({ repo, files }) => topoReviewContext(of(ctx).entry(repo), files),
      "work.new": () => projectsPanel(of(ctx).list(), ctx.hosted),
    }),
    routes: (app, ctx) => {
      const prOpts = (...keys: string[]) => {
        const f = ctx.forge();
        if (!f?.propose || !f.file) return undefined;
        let said: FixDone | undefined;
        for (const k of keys) {
          const low = k.toLowerCase();
          if (!low) continue;
          const hit = done.get(low);
          if (hit) {
            said = hit;
            done.delete(low);
            break;
          }
        }
        return { login: f.login, ...(said ? { said: { ok: said.ok, text: said.text, ...(said.ok ? { url: said.url } : {}) } } : {}) };
      };

      const ensureFresh = async (force: boolean) => {
        const t = of(ctx);
        if (force) t.scanner?.scan(true);
        if (!ctx.forge()) await ctx.gathered();
        await reload(ctx, force).catch((e) => ctx.log(`topo: ${String((e as Error)?.message ?? e)}`));
        return t;
      };

      const handlePr = async (c: Context<AppEnv>) => {
        const t = of(ctx);
        const r = await runFix(await c.req.parseBody(), { entries: t.list(), drift: driftOf(ctx).drift, bare: t.bare() }, ctx.forge());
        if (done.size > 50) done.clear();
        done.set(r.key, r);
        const target = t.entry(r.key);
        return c.redirect(target ? appHref(target) : `/apps?at=${encodeURIComponent(r.key)}`, 303);
      };

      app.use("/apps/pr", strictOrigin);
      app.post("/apps/pr", handlePr);
      app.use("/topo/pr", strictOrigin);
      app.post("/topo/pr", handlePr);

      app.get("/atlas", (c) => c.redirect(`/apps${new URL(c.req.url).search}`, 301));
      app.get("/topo", (c) => {
        const url = new URL(c.req.url);
        const at = url.searchParams.get("at");
        if (at) {
          const matched = of(ctx).entry(at);
          if (matched) return c.redirect(appHref(matched), 301);
        }
        return c.redirect(`/apps${url.search}`, 301);
      });

      app.get("/apps", async (c) => {
        const force = c.req.query("refresh") === "1" || c.req.query("fresh") === "1";
        const t = await ensureFresh(force);
        return ctx.page(c, {
          title: "Apps · Dovre",
          current: "/apps",
          body: appsPage({
            entries: t.list(),
            coverage: t.coverage(),
            unread: t.unread(),
            hosted: ctx.hosted,
            reads: { checkouts: !!t.scanner, forge: !!t.forge?.can() },
            drift: driftOf(ctx),
            rules: rulesOf(ctx),
            at: c.req.query("at"),
            domain: c.req.query("domain"),
            tier: c.req.query("tier"),
            snapshot: ctx.snapshot(),
            pr: prOpts(c.req.query("at") ?? ""),
          }),
        });
      });

      app.get("/apps/:id", async (c) => {
        const force = c.req.query("refresh") === "1" || c.req.query("fresh") === "1";
        const t = await ensureFresh(force);
        const rawId = c.req.param("id");
        const entry = t.entry(rawId);
        if (!entry) {
          const r = await ctx.page(c, { title: "App not found · Dovre", current: "/apps", body: notFoundAppPage(rawId) });
          return new Response(r.body, { status: 404, headers: r.headers });
        }
        const driftView = driftOf(ctx);
        const rulesView = rulesOf(ctx);
        const coverage = t.coverage();
        const model = topoModel({ entries: t.list(), coverage, findings: rulesView.findings, drift: driftView.drift });
        const place = model.places.find((p) => p.key === keyOf(entry)) ?? model.places.find((p) => p.entry.repo.toLowerCase() === entry.repo.toLowerCase())!;
        const domain = domainOf(entry);
        const slotArg = {
          repo: entry.repo,
          full: entry.full ?? "",
          name: entry.peak.name,
          tier: entry.peak.tier,
          domain: domain ?? "",
          url: entry.peak.url ?? "",
        };
        const nonEmpty = (xs: (Html | "")[]) => xs.filter((x): x is Html => x !== "");
        const slots = {
          status: nonEmpty(ctx.fillOwn("app-status", slotArg)),
          work: nonEmpty(ctx.fillOwn("app-work", slotArg)),
          activity: nonEmpty(ctx.fillOwn("app-activity", slotArg)),
          checks: nonEmpty(ctx.fillOwn("app-checks", slotArg)),
        };
        return ctx.page(c, {
          title: `${entry.peak.name} · Apps · Dovre`,
          current: "/apps",
          body: dossierPage({
            entry,
            place,
            model,
            hosted: ctx.hosted,
            slots,
            snapshot: ctx.snapshot(),
            unread: t.unread(),
            drift: driftView,
            rules: rulesView,
            unusable: coverage.filter((f) => f.kind === "problems").length,
            pr: prOpts(keyOf(entry), entry.repo),
          }),
        });
      });
    },
  };
}

export const topoPack = createTopoPack();
