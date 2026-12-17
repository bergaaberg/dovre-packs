/**
 * Topo's views: the Apps catalog (/apps), App Dossier (/apps/:id) with host slots (topo/app-*),
 * architecture/docs/dependencies, and quiet drift/rule disclosures; plus core slots (PR cards,
 * New work, /agents/new) and Bino's lines.
 */
import { html } from "hono/html";
import { type Child, Confirm, ConfirmSubmit, Empty, type Html, Item, Link, List, newTab, Notice, PageHeader, Panel, Pill, safeUrl, type Snapshot, type Tone } from "dovre/pack.ts";
import { type Kind, KINDS, runsIn, SPEC_URL, type Peak } from "@bergaaberg/peak";
import type { Coverage } from "./catalog.ts";
import type { CloudRead } from "./cloud.ts";
import { CF_NAMES, type Drift, type Missing, type Orphan } from "./drift.ts";
import { appHref, appsAt, clip, type Glyph, keyOf, type Off, offKind, offName, orphanKey, type Place, type RepoFinding, topoModel, type TopoModel } from "./map.ts";
import { type Finding, RULES, type RuleId } from "./rules.ts";
import { domainOf, type TopoEntry, type TopoRepo } from "./scan.ts";
import { WRITE } from "./fix.ts";

/** Where an account's API tokens are edited. */
const TOKENS_URL = "https://dash.cloudflare.com/profile/api-tokens";
const NONE_DOMAIN = "_none";
const DOC_ORDER = ["architecture", "design", "adr", "rules", "runbook"] as const;
const TIER_RANK: Record<string, number> = { active: 0, production: 0, maintained: 1, scratch: 2, deprecated: 3, archive: 3 };

/** Fix PRs, when the forge can open them: who I am there (a new file's owner), and how the last one went. */
export type PrOpts = { login?: string; said?: { ok: boolean; text: string; url?: string } };
const PR_KIND = `topo.${WRITE}`;
const said = (pr?: PrOpts) => (pr?.said ? Notice({ tone: pr.said.ok ? "ok" : "warn", children: html`${pr.said.text}${pr.said.url ? html` ${Link(pr.said.url, "Open the PR")}` : ""}` }) : "");

/** Drops a missing thing from the repo's peak.yaml, in a PR. */
const dropPr = (e: TopoEntry, m: { kind: string; name: string; worker?: string }, what: string) =>
  e.full
    ? Confirm({ kind: PR_KIND, action: "/apps/pr", fields: { what: "drop", repo: e.full, kind: m.kind, name: m.name, ...(m.worker ? { worker: m.worker } : {}) }, label: "PR: take it out", question: html`Open a PR on ${e.full} taking ${what} <code>${m.name}</code> out of ${e.file}? It isn't on Cloudflare.` })
    : "";

function claimOrphanPr(e: TopoEntry, o: Orphan): Html | "" {
  if (!e.full) return "";
  const claimable = o.kind !== "objects" || !!e.peak.runs?.workers?.some((w) => w.name === o.worker);
  if (!claimable) return "";
  return Confirm({
    kind: PR_KIND,
    action: "/apps/pr",
    fields: { what: "claim", repo: e.full, kind: o.kind, name: o.name, ...(o.worker ? { worker: o.worker } : {}) },
    label: `PR: claim it in ${e.repo}`,
    question: html`Open a PR on ${e.full} adding <code>${o.name}</code> to ${o.kind === "objects" ? html`<code>${o.worker}</code>'s objects` : html`<code>runs.${o.kind}</code>`} in ${e.file}?`,
  });
}

function tierTone(tier?: string): Tone {
  if (!tier) return "neutral";
  const t = tier.toLowerCase();
  if (t === "active" || t === "production") return "ok";
  if (t === "core" || t === "platform") return "accent";
  if (t === "deprecated" || t === "archive") return "warn";
  return "neutral";
}

const tierRank = (tier?: string) => TIER_RANK[(tier ?? "active").toLowerCase()] ?? 2;

/**
 * Where a repo's file opens: the code viewer for a checkout, else its page on the forge (the
 * default branch). Without a path, the repo itself.
 */
export function fileHref(r: TopoRepo, path?: string): string | undefined {
  if (r.dir) return `/code/${encodeURIComponent(r.repo)}${path ? `?path=${encodeURIComponent(path)}` : ""}`;
  if (path && r.blob) return r.blob + path.split("/").map(encodeURIComponent).join("/");
  return r.web;
}

/** An agent can start in it: there's a checkout here, or hosted (the Mac's agents pick the checkout). */
const agentable = (r: TopoRepo, hosted: boolean) => !!r.dir || hosted;
const agentHref = (r: TopoRepo, prompt?: string) => `/agents/new?repo=${encodeURIComponent(r.repo)}${prompt ? `&prompt=${encodeURIComponent(prompt)}` : ""}`;

/** "Code →" into the viewer, or "Repo ↗" on the forge. */
function codeLink(r: TopoRepo, cls: string, label = "Code"): Html | "" {
  if (r.dir) return html`<a class="${cls}" href="${safeUrl(fileHref(r))}">${label}${cls === "t2" ? " →" : ""}</a>`;
  return r.web ? Link(r.web, "Repo ↗", cls) : "";
}

function hostLabel(u: string, fallback: string): string {
  try {
    const parsed = new URL(u);
    const p = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.host}${p} ↗`;
  } catch {
    return `${fallback} ↗`;
  }
}

function repoLinks(entry: TopoEntry, hosted: boolean): Html {
  const parts: Child[] = [];
  if (entry.peak.url) {
    parts.push(html`<a class="t2" href="${safeUrl(entry.peak.url)}" target="_blank" rel="noopener noreferrer">${hostLabel(entry.peak.url, "Site")}</a>`);
  }
  parts.push(codeLink(entry, "t2"));
  if (agentable(entry, hosted)) parts.push(html`<a class="t2" href="${agentHref(entry)}">Agent →</a>`);
  const open = fileHref(entry, entry.file);
  if (open) parts.push(html`<a class="t2" href="${safeUrl(open)}"${newTab(safeUrl(open))}>${entry.file}</a>`);
  for (const link of entry.peak.health?.links ?? []) {
    const safe = safeUrl(link);
    if (!safe) continue;
    parts.push(html`<a class="t2" href="${safe}"${newTab(safe)}>${hostLabel(link, "Health")}</a>`);
  }
  return html`<div class="buttons">${parts}</div>`;
}

/** What the page knows about drift: whether Cloudflare is set up, its last read, and the findings. */
export type DriftView = { configured: boolean; read?: CloudRead; drift?: Drift; /** Some file declares Cloudflare runs. */ declares: boolean };

/** What the page knows about the rules: the findings, which rules are off, unknown words in TOPO_RULES_OFF, and invalid TOPO_BOUNDARIES rules. */
export type RulesView = { findings: Finding[]; off: Set<RuleId>; unknown: string[]; invalidBoundaries?: string[] };

/** Host slots rendered on an app's Dossier page (`topo/app-*`). */
export type AppSlots = { status: Html[]; work: Html[]; activity: Html[]; checks: Html[] };

/** Topo's panel on Settings: each rule, whether it's on, and configured boundaries. */
export function rulesSettings(off: Set<RuleId>, unknown: string[], invalidBoundaries: string[] = []): Html {
  return html`<p class="notes">Rules: ${RULES.map((r, i) => html`${i ? "; " : ""}<code>${r.id}</code> ${off.has(r.id) ? "(off)" : "(on)"} ${r.about}`)}${unknown.length ? html` Not rules, so ignored: ${unknown.join(", ")}.` : ""} Switch one off by naming it in <code>TOPO_RULES_OFF</code>.</p><p class="notes">Boundaries (<code>TOPO_BOUNDARIES</code>): comma- or newline-separated rules like <code>publishing -> !internal</code> or <code>tier:active -> !tier:scratch</code>.${invalidBoundaries.length ? html` Invalid (ignored): ${invalidBoundaries.join(", ")}.` : ""}</p>`;
}

// ── Glyphs & shared pieces ────────────────────────────────────────────────

const f1 = (n: number) => (Math.round(n * 10) / 10).toString();
const worst = (fs: RepoFinding[]) => (fs.some((f) => f.sev === "bad") ? "bad" : "warn");
const glyphKind = (k: Kind | "objects"): Kind => (k === "objects" ? "workers" : k);
const GLYPH_NAMES: Record<Kind, string> = { workers: "worker", databases: "database", stores: "store", buckets: "bucket", queues: "queue" };

/** A resource's mark: worker ■, database ●, store ◆, bucket ▲, queue ▬. */
function glyph(kind: Kind, cx: number, cy: number, miss = false): Html {
  const cls = `topo-g${miss ? " miss" : ""}`;
  const x = f1(cx);
  const y = f1(cy);
  switch (kind) {
    case "databases":
      return html`<circle class="${cls}" cx="${x}" cy="${y}" r="3.5"></circle>`;
    case "stores":
      return html`<path class="${cls}" d="M${x} ${f1(cy - 4)} L${f1(cx + 4)} ${y} L${x} ${f1(cy + 4)} L${f1(cx - 4)} ${y} Z"></path>`;
    case "buckets":
      return html`<path class="${cls}" d="M${x} ${f1(cy - 4)} L${f1(cx + 4)} ${f1(cy + 3.5)} L${f1(cx - 4)} ${f1(cy + 3.5)} Z"></path>`;
    case "queues":
      return html`<rect class="${cls}" x="${f1(cx - 5.5)}" y="${f1(cy - 2)}" width="11" height="4"></rect>`;
    default:
      return html`<rect class="${cls}" x="${f1(cx - 3.5)}" y="${f1(cy - 3.5)}" width="7" height="7"></rect>`;
  }
}

/** A mark on its own, for rows and lists. */
const glyphIcon = (kind: Kind, miss = false) => html`<svg class="topo-gi" viewBox="0 0 12 10" aria-hidden="true">${glyph(kind, 6, 5, miss)}</svg>`;

function findingBox(f: { sev: string; tag: string; why: string; fix: string }): Html {
  return html`<div class="topo-f"><span class="topo-sev ${f.sev}">${f.tag}</span> ${f.why} <span class="topo-fix">Fix: ${f.fix}</span></div>`;
}

const section = (title: string, body: Child) => html`<div class="topo-cs"><h3>${title}</h3>${body}</div>`;
const none = (s: string) => html`<p class="topo-none">${s}</p>`;
const btn = (href: string, label: string, primary = false, title?: string) =>
  html`<a class="btn sm${primary ? " primary" : " ghost"}" href="${safeUrl(href)}"${newTab(safeUrl(href))}${title ? html` title="${title}"` : ""}>${label}</a>`;

/** Every runs entry in every environment, with the environments that list it and whether it's missing there. */
function runsOf(p: Place): { kind: Kind; name: string; envs: { env: string; miss: boolean }[] }[] {
  const peak = p.entry.peak;
  const out = new Map<string, { kind: Kind; name: string; envs: { env: string; miss: boolean }[] }>();
  for (const env of ["production", ...Object.keys(peak.environments ?? {}).filter((e) => e !== "production")]) {
    const runs = runsIn(peak, env);
    for (const kind of KINDS) {
      for (const r of runs[kind] ?? []) {
        const k = `${kind}\n${r.name}`;
        const miss = p.missing.some((m) => m.kind === kind && m.name === r.name && m.envs.includes(env));
        const row = out.get(k) ?? { kind, name: r.name, envs: [] };
        row.envs.push({ env, miss });
        out.set(k, row);
      }
    }
  }
  return [...out.values()];
}

function findingsCell(fs: RepoFinding[]): Html {
  return fs.length ? html`<span class="topo-sev ${worst(fs)}">${fs.length} ${fs.length === 1 ? "finding" : "findings"}</span>` : html`<span class="topo-sev ok">clear</span>`;
}

function repoMatch(candidate: string, r: Pick<TopoRepo, "repo" | "full">): boolean {
  const c = candidate.trim().toLowerCase();
  if (!c) return false;
  if (r.full && c.includes("/")) return r.full.toLowerCase() === c;
  const cShort = c.replace(/^.*\//, "");
  const rShort = (r.full ?? r.repo).replace(/^.*\//, "").toLowerCase();
  return cShort === rShort || r.repo.toLowerCase() === cShort;
}

type PrItem = Extract<Snapshot["prs"], { ok: true }>["value"]["mine"][number];
type MoveItem = Extract<Snapshot["moves"], { ok: true }>["value"][number];

function openPrsFor(entry: TopoRepo, snapshot?: Snapshot): PrItem[] {
  if (!snapshot?.prs.ok) return [];
  const seen = new Set<string>();
  const out: PrItem[] = [];
  for (const pr of [...snapshot.prs.value.mine, ...snapshot.prs.value.review]) {
    if (!repoMatch(pr.repo, entry)) continue;
    const k = `${pr.repo}#${pr.number}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(pr);
  }
  return out;
}

function movesFor(entry: TopoRepo, snapshot?: Snapshot): MoveItem[] {
  if (!snapshot?.moves.ok) return [];
  return [...snapshot.moves.value]
    .filter((m) => repoMatch(m.repo, entry))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function lastShippedOf(moves: MoveItem[]): MoveItem | undefined {
  return moves.find((m) => /release|deploy|merge|push/i.test(`${m.type} ${m.verb}`)) ?? moves[0];
}

function healthOf(p: Place): { tone: "ok" | "warn" | "bad"; label: string } {
  if (p.findings.some((f) => f.sev === "bad")) return { tone: "bad", label: "missing" };
  if (p.findings.length) return { tone: "warn", label: "warn" };
  return { tone: "ok", label: "ok" };
}

function sortedDocs(docs: Record<string, string>): [string, string][] {
  const rank = new Map<string, number>(DOC_ORDER.map((k, i) => [k, i]));
  return Object.entries(docs)
    .filter(([, path]) => typeof path === "string" && path.trim())
    .sort(([a], [b]) => {
      const ra = rank.get(a.toLowerCase());
      const rb = rank.get(b.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.localeCompare(b);
    });
}

// ── Off-the-map cards and folding ─────────────────────────────────────────

function offCard(o: Off, model: TopoModel, hosted: boolean, pr?: PrOpts): Html {
  if (o.what === "orphan") {
    const like = o.like ? model.places.find((p) => p.key === o.like) : undefined;
    const kind = CF_NAMES[o.orphan.kind][0];
    const claim = pr && like ? claimOrphanPr(like.entry, o.orphan) : "";
    return html`
      ${said(pr)}<div class="topo-ch"><h2>${offName(o)}</h2>${Pill({ children: kind })}</div>
      <p class="topo-sub">On Cloudflare, in no peak.yaml</p>
      ${findingBox({
        sev: "warn",
        tag: "unclaimed",
        why: `It's on Cloudflare, and no peak.yaml lists it under runs.${like ? ` The name looks like ${like.entry.full ?? like.entry.repo}'s.` : ""}`,
        fix: like ? `Add it under runs in ${like.entry.full ?? like.entry.repo}, or delete it if it's left over.` : "Add it under runs in the repo that deploys it, or delete it if it's left over. A name ending in * claims by prefix.",
      })}
      <div class="buttons">${like && agentable(like.entry, hosted) ? btn(agentHref(like.entry, claimPrompt(o.orphan, like.entry.file)), `Claim it in ${like.entry.repo}`, true) : ""}${claim}${like ? btn(appHref(like.entry), `Open ${like.entry.repo}`) : ""}</div>
    `;
  }
  const r = o.repo;
  const bare = o.what === "bare";
  const open = r.file ? fileHref(r, r.file) : undefined;
  const start = pr && bare && r.full ? startForm(r, pr) : "";
  return html`
    ${said(pr)}<div class="topo-ch"><h2>${r.repo}</h2>${Pill({ children: "repo" })}</div>
    <p class="topo-sub">${r.full ?? r.repo}</p>
    ${findingBox(
      bare
        ? { sev: "warn", tag: "coverage", why: "It's followed, but has no peak.yaml, so Topo knows nothing about it.", fix: "Write one. An agent can draft it from the repo." }
        : { sev: "bad", tag: "unreadable", why: `${r.file} can't be used: ${r.lines.join(" ")}`, fix: `Fix it, then run ${CHECK}.` },
    )}
    <div class="buttons">${
      agentable(r, hosted)
        ? bare
          ? btn(agentHref(r, draftPrompt()), "Write peak.yaml", true, "Start an agent session that drafts one")
          : btn(agentHref(r, fixPrompt({ file: r.file!, problems: r.lines })), "Fix with an agent", true, "Start an agent session that fixes it")
        : ""
    }${open ? btn(open, `Open ${r.file}`) : codeLink(r, "btn sm ghost")}</div>
    ${start}
  `;
}

/** A new peak.yaml in a PR: what it's called and who answers for it; the worker comes from its wrangler config. */
function startForm(r: Coverage, pr: PrOpts): Html {
  const short = r.repo.replace(/^.*\//, "");
  return section(
    "Or open a PR with a first one",
    html`<form method="post" action="/apps/pr" class="fields"><input type="hidden" name="what" value="start"><input type="hidden" name="repo" value="${r.full}">
      <label class="field"><span class="label">Name</span><input name="name" value="${short}" required maxlength="100"></label>
      <label class="field"><span class="label">Description</span><input name="description" maxlength="300" placeholder="Empty: the README's first paragraph"></label>
      <label class="field"><span class="label">Tier</span><select name="tier"><option>active</option><option>maintained</option><option>scratch</option></select></label>
      <label class="field"><span class="label">Owner</span><input name="owner" value="${pr.login ? `@${pr.login}` : ""}" maxlength="100"></label>
      <div class="field">${ConfirmSubmit({ kind: PR_KIND, label: "Open the PR", question: html`Open a PR on ${r.full} adding peak.yaml? The worker and its Durable Object classes come from its wrangler config, if it has one.` })}</div>
    </form>`,
  );
}

/** Names folded by a shared prefix ending in `-`: each name goes under its longest prefix that 3 or more names end up in; the rest stay single. */
export function foldNames<T>(items: T[], nameOf: (t: T) => string): { prefix?: string; items: T[] }[] {
  const prefixes = (n: string) => [...n.matchAll(/-/g)].map((m) => n.slice(0, m.index! + 1)).filter((p) => p.length > 1 && p.length < n.length);
  const count = new Map<string, number>();
  for (const t of items) for (const p of prefixes(nameOf(t))) count.set(p, (count.get(p) ?? 0) + 1);
  const live = new Set([...count].filter(([, n]) => n >= 3).map(([p]) => p));
  const pick = (t: T) => prefixes(nameOf(t)).reverse().find((x) => live.has(x));
  for (let again = true; again; ) {
    again = false;
    const members = new Map<string, number>();
    for (const t of items) {
      const p = pick(t);
      if (p) members.set(p, (members.get(p) ?? 0) + 1);
    }
    for (const p of live) if ((members.get(p) ?? 0) < 3) (live.delete(p), (again = true));
  }
  const rows: { prefix?: string; items: T[] }[] = [];
  const at = new Map<string, { prefix?: string; items: T[] }>();
  for (const t of items) {
    const p = pick(t);
    if (!p) rows.push({ items: [t] });
    else if (at.has(p)) at.get(p)!.items.push(t);
    else {
      const r = { prefix: p, items: [t] };
      at.set(p, r);
      rows.push(r);
    }
  }
  return rows;
}

/** The unclaimed and uncataloged rows, a closed group per kind; shared prefixes fold into one row. */
function offGroups(off: Off[], at: string): Html {
  const groups = new Map<string, { label: string; noun: string; offs: Off[] }>();
  for (const o of off) {
    const [id, label, noun] = o.what === "orphan" ? [`cf:${o.orphan.kind}`, CF_NAMES[o.orphan.kind][1], CF_NAMES[o.orphan.kind][1]] : ["off", "Uncataloged", "repos"];
    const g = groups.get(id) ?? { label, noun, offs: [] };
    g.offs.push(o);
    groups.set(id, g);
  }
  const link = (o: Off) => html`<a href="${appsAt(o.key)}">${offName(o)}</a>`;
  const cells = (o: Off) =>
    o.what === "orphan"
      ? html`<td>unclaimed</td><td>${CF_NAMES[o.orphan.kind][0]}</td><td><span class="topo-sev warn">no file claims it</span></td>`
      : html`<td>uncataloged</td><td>repo</td><td><span class="topo-sev ${o.what === "bare" ? "warn" : "bad"}">${o.what === "bare" ? "no peak.yaml" : "unreadable"}</span></td>`;
  const rowOf = (o: Off) => html`<tr class="${o.key === at ? "on" : ""}"><th scope="row">${o.what === "orphan" ? html`<code>${link(o)}</code>` : link(o)}</th>${cells(o)}</tr>`;
  return html`${[...groups.values()].map(
    (g) => html`<details class="topo-quiet"${g.offs.some((o) => o.key === at) ? " open" : ""}><summary>${g.label}: ${g.offs.length} ${g.offs[0]!.what === "orphan" ? "unclaimed" : g.offs.length === 1 ? "repo" : g.noun}</summary><div class="topo-tw"><table class="topo-table"><tbody>${foldNames(g.offs, offName).map((r) =>
      r.prefix
        ? html`<tr><td colspan="4"><details class="topo-quiet"${r.items.some((o) => o.key === at) ? " open" : ""}><summary><code>${r.prefix}*</code> · ${r.items.length} ${g.noun}</summary><p class="topo-chips">${r.items.map((o) => html`<a class="topo-pchip${o.key === at ? " on" : ""}" href="${appsAt(o.key)}">${offName(o)}</a>`)}</p></details></td></tr>`
        : rowOf(r.items[0]!),
    )}</tbody></table></div></details>`,
  )}`;
}

// ── Shared notices ────────────────────────────────────────────────────────

function notices(o: { hosted: boolean; reads?: { checkouts: boolean; forge: boolean }; unread?: { error?: string; failed: string[] }; drift?: DriftView; rules?: RulesView; unusable: number }): Html[] {
  const out: Html[] = [];
  if (o.reads && !o.reads.checkouts && !o.reads.forge) out.push(Notice({ tone: "warn", children: "Nothing to read: there's no code folder here, and the forge can't read repos' files." }));
  if (o.unread?.error) out.push(Notice({ tone: "warn", children: html`${o.unread.error}. What's shown is from the last read that worked.` }));
  if (o.unread?.failed.length) {
    out.push(Notice({ tone: "warn", children: html`Couldn't read ${o.unread.failed.length === 1 ? "one repo" : `${o.unread.failed.length} repos`} this time: ${o.unread.failed.slice(0, 8).join(", ")}${o.unread.failed.length > 8 ? ", …" : ""}.` }));
  }
  const d = o.drift;
  if (d && !d.configured && d.declares) out.push(Notice({ children: html`Set <code>CF_ACCOUNT_ID</code> and <code>CF_API_TOKEN</code> (read-only) in Settings to check what the files declare against Cloudflare.` }));
  if (d?.configured && d.read?.failed.length) {
    const scopes = [...new Set(d.read.failed.flatMap((f) => (f.scope ? [f.scope] : [])))];
    const fix = scopes.length
      ? html` To fix it, edit the token in <code>CF_API_TOKEN</code> at ${Link(TOKENS_URL, "Cloudflare → API Tokens")} and add ${scopes.map((s, i) => html`${i ? (i === scopes.length - 1 ? " and " : ", ") : ""}<strong>${s}</strong>`)} (Account, Read). Editing keeps the token's value, so nothing here changes.${o.hosted ? html` For a new token instead: <code>wrangler secret put CF_API_TOKEN</code> on this Worker.` : html` For a new token instead: Settings → Topo.`}`
      : "";
    out.push(Notice({ tone: "warn", children: html`Couldn't read from Cloudflare this time, so these aren't checked: ${d.read.failed.map((f, i) => html`${i ? "; " : ""}${CF_NAMES[f.what][1]} (${f.why})`)}.${fix}` }));
  }
  if (d?.drift?.orphans.length && o.unusable) {
    out.push(Notice({ children: html`${o.unusable === 1 ? "One file has" : `${o.unusable} files have`} problems, so what ${o.unusable === 1 ? "it claims" : "they claim"} isn't counted: some unclaimed things may be theirs.` }));
  }
  if (o.rules?.unknown.length) {
    out.push(Notice({ tone: "warn", children: html`<code>TOPO_RULES_OFF</code> names ${o.rules.unknown.length === 1 ? "something that isn't a rule" : "things that aren't rules"}: ${o.rules.unknown.join(", ")}. The rules are ${RULES.map((x, i) => html`${i ? ", " : ""}<code>${x.id}</code>`)}.` }));
  }
  if (o.rules?.invalidBoundaries?.length) {
    out.push(Notice({ tone: "warn", children: html`<code>TOPO_BOUNDARIES</code> has invalid ${o.rules.invalidBoundaries.length === 1 ? "rule" : "rules"} (ignored): ${o.rules.invalidBoundaries.join(", ")}. Use <code>from -> !to</code> (e.g. <code>publishing -> !internal</code>).` }));
  }
  return out;
}

// ── /apps catalog page ────────────────────────────────────────────────────

function filterHref(domain?: string, tier?: string): string {
  const qs = new URLSearchParams();
  if (domain) qs.set("domain", domain);
  if (tier) qs.set("tier", tier);
  const s = qs.toString();
  return s ? `/apps?${s}` : "/apps";
}

function appRow(p: Place, snapshot?: Snapshot, pickedKey?: string): Html {
  const { entry } = p;
  const peak = entry.peak;
  const domain = domainOf(entry);
  const health = healthOf(p);
  const prs = openPrsFor(entry, snapshot);
  const shipped = lastShippedOf(movesFor(entry, snapshot));
  const glyphs = p.glyphs.slice(0, 6);
  const runsTitle = p.glyphs.length ? `${p.glyphs.length} deployed ${p.glyphs.length === 1 ? "resource" : "resources"}` : "";
  return html`<tr class="${pickedKey && p.key === pickedKey ? "on" : ""}">
    <th scope="row">
      <a class="topo-appname" href="${appHref(entry)}">${peak.name}</a>
      <span class="topo-repo mono sm t3">${entry.full ?? entry.repo}</span>
      ${peak.description ? html`<div class="topo-desc">${clip(peak.description, 110)}</div>` : ""}
    </th>
    <td><div class="topo-meta-pills">${domain ? Pill({ children: domain }) : ""}${Pill({ tone: tierTone(peak.tier), children: peak.tier })}</div></td>
    <td><span class="topo-health"><span class="topo-hdot ${health.tone}" aria-hidden="true"></span>${health.label}</span></td>
    <td title="${runsTitle}">${glyphs.length ? html`<span class="topo-health">${glyphs.map((g) => glyphIcon(g.kind, g.miss))}${p.glyphs.length > 6 ? html`<span class="topo-cell-sub">+${p.glyphs.length - 6}</span>` : ""}</span>` : html`<span class="t3">–</span>`}</td>
    <td>${prs.length ? html`<a href="${appHref(entry)}#work">${prs.length}</a>` : html`<span class="t3">–</span>`}</td>
    <td>${shipped ? html`<span class="topo-cell-sub" title="${shipped.verb}${shipped.title ? ` ${shipped.title}` : ""}">${shipped.at.slice(0, 10)}</span>` : html`<span class="t3">–</span>`}</td>
    <td>${findingsCell(p.findings)}</td>
  </tr>`;
}

function catalogPanel(places: Place[], domains: string[], domainFilter: string, snapshot?: Snapshot, pickedKey?: string): Html {
  const sortPlaces = (ps: Place[]) => [...ps].sort((a, b) => tierRank(a.entry.peak.tier) - tierRank(b.entry.peak.tier) || a.entry.peak.name.localeCompare(b.entry.peak.name));
  const grouped = domains.length > 0 && !domainFilter;
  const body = (() => {
    if (!places.length) {
      return html`<div class="topo-drift-clear"><span>No cataloged apps match this filter.</span> <a href="/apps">Show all</a></div>`;
    }
    if (!grouped) {
      return html`<div class="topo-tw"><table class="topo-table"><thead><tr><th scope="col">App</th><th scope="col">Domain · Tier</th><th scope="col">Health</th><th scope="col">Runs</th><th scope="col">Open PRs</th><th scope="col">Last shipped</th><th scope="col">Checks</th></tr></thead><tbody>
        ${sortPlaces(places).map((p) => appRow(p, snapshot, pickedKey))}
      </tbody></table></div>`;
    }
    const unassigned = places.filter((p) => !domainOf(p.entry));
    const sections = [
      ...domains
        .map((d) => ({ label: d, rows: sortPlaces(places.filter((p) => domainOf(p.entry) === d)) }))
        .filter((s) => s.rows.length > 0),
      ...(unassigned.length ? [{ label: "unassigned", rows: sortPlaces(unassigned) }] : []),
    ];
    return html`<div class="topo-tw"><table class="topo-table"><thead><tr><th scope="col">App</th><th scope="col">Domain · Tier</th><th scope="col">Health</th><th scope="col">Runs</th><th scope="col">Open PRs</th><th scope="col">Last shipped</th><th scope="col">Checks</th></tr></thead><tbody>
      ${sections.map((s) => html`<tr class="topo-group"><th colspan="7">${s.label} (${s.rows.length})</th></tr>${s.rows.map((p) => appRow(p, snapshot, pickedKey))}`)}
    </tbody></table></div>`;
  })();
  return Panel({ title: "Catalog", meta: `${places.length} ${places.length === 1 ? "app" : "apps"}`, flush: true, children: body });
}

function attentionSummary(off: Off[]): string {
  const problems = off.filter((o) => o.what === "problems").length;
  const bare = off.filter((o) => o.what === "bare").length;
  const orphans = off.filter((o) => o.what === "orphan").length;
  const bits: string[] = [];
  if (problems) bits.push(`${problems} unreadable peak.yaml`);
  if (bare) bits.push(`${bare} without peak.yaml`);
  if (orphans) bits.push(`${orphans} unclaimed on Cloudflare`);
  return `Needs attention: ${bits.join(" · ")}`;
}

/** /apps catalog page. */
export function appsPage(opts: {
  entries: TopoEntry[];
  coverage?: Coverage[];
  unread?: { error?: string; failed: string[] };
  reads?: { checkouts: boolean; forge: boolean };
  hosted?: boolean;
  drift?: DriftView;
  rules?: RulesView;
  at?: string;
  domain?: string;
  tier?: string;
  snapshot?: Snapshot;
  pr?: PrOpts;
}): Html {
  const { entries, coverage = [], unread, reads, hosted = false, drift, rules, snapshot } = opts;
  const model = topoModel({ entries, coverage, findings: rules?.findings, drift: drift?.drift });

  const domains = [...new Set(model.places.map((p) => domainOf(p.entry)).filter((d): d is string => !!d))].sort();
  const hasUnassigned = domains.length > 0 && model.places.some((p) => !domainOf(p.entry));
  const tiers = [...new Set(model.places.map((p) => p.entry.peak.tier.toLowerCase()))].sort((a, b) => tierRank(a) - tierRank(b) || a.localeCompare(b));

  const domainFilter = (opts.domain ?? "").trim().toLowerCase();
  const tierFilter = (opts.tier ?? "").trim().toLowerCase();
  const filteredPlaces = model.places.filter((p) => {
    const dom = (domainOf(p.entry) ?? "").toLowerCase();
    if (domainFilter === NONE_DOMAIN && dom) return false;
    if (domainFilter && domainFilter !== NONE_DOMAIN && dom !== domainFilter) return false;
    if (tierFilter && p.entry.peak.tier.toLowerCase() !== tierFilter) return false;
    return true;
  });

  const atRaw = opts.at ?? "";
  const atLower = atRaw.toLowerCase();
  const off = model.off.find((o) => o.key === atRaw || o.key === atLower);
  const pickedKey = !off && atLower ? model.places.find((p) => p.key === atLower)?.key : undefined;

  const bad = model.places.reduce((n, p) => n + p.findings.filter((f) => f.sev === "bad").length, 0);
  const warn = model.places.reduce((n, p) => n + p.findings.filter((f) => f.sev === "warn").length, 0) + model.off.length;
  const clear = drift?.configured && drift.drift && !drift.drift.missing.length && !drift.drift.orphans.length;
  const sub = `${entries.length} cataloged ${entries.length === 1 ? "app" : "apps"}${domains.length ? ` · ${domains.length} ${domains.length === 1 ? "domain" : "domains"}` : ""}${bad ? ` · ${bad} missing on Cloudflare` : ""}${warn ? ` · ${warn} to look at` : ""}${clear ? " · Cloudflare matches the files" : ""}.`;

  const filterBar =
    domains.length > 0 || tiers.length > 1
      ? html`<div class="topo-filters" aria-label="Filter apps">
          ${domains.length
            ? html`<div class="topo-fgroup">
                <span class="topo-flabel">Domain</span>
                <a class="topo-pchip${!domainFilter ? " on" : ""}" href="${filterHref(undefined, tierFilter || undefined)}">All</a>
                ${domains.map((d) => html`<a class="topo-pchip${domainFilter === d ? " on" : ""}" href="${filterHref(d, tierFilter || undefined)}">${d}</a>`)}
                ${hasUnassigned ? html`<a class="topo-pchip${domainFilter === NONE_DOMAIN ? " on" : ""}" href="${filterHref(NONE_DOMAIN, tierFilter || undefined)}">Unassigned</a>` : ""}
              </div>`
            : ""}
          ${tiers.length > 1
            ? html`<div class="topo-fgroup">
                <span class="topo-flabel">Tier</span>
                <a class="topo-pchip${!tierFilter ? " on" : ""}" href="${filterHref(domainFilter || undefined, undefined)}">All</a>
                ${tiers.map((t) => html`<a class="topo-pchip${tierFilter === t ? " on" : ""}" href="${filterHref(domainFilter || undefined, t)}">${t}</a>`)}
              </div>`
            : ""}
        </div>`
      : "";

  return html`
    ${PageHeader({
      title: "Apps",
      sub,
      actions: html`
        <a class="btn" href="/apps?refresh=1">Rescan</a>
        <a class="btn primary" href="/agents/new">New agent session</a>
      `,
    })}
    <div data-live id="topo">
      ${notices({ hosted, reads, unread, drift, rules, unusable: coverage.filter((f) => f.kind === "problems").length })}
      ${said(off ? undefined : opts.pr)}
      ${off ? html`<div class="topo-card">${offCard(off, model, hosted, opts.pr)}</div>` : ""}
      ${!model.places.length && !model.off.length
        ? Empty({ title: "No apps yet", children: html`<p>Topo catalogs an app once its repo has a peak.yaml (the format: ${Link(SPEC_URL, "peak.yaml spec")}).</p>` })
        : html`${model.places.length ? html`${filterBar}${catalogPanel(filteredPlaces, domains, domainFilter, snapshot, pickedKey)}` : ""}${
            model.off.length
              ? html`<details class="topo-attention"${off ? " open" : ""}><summary>${attentionSummary(model.off)}</summary><div class="topo-attention-body">${offGroups(model.off, off?.key ?? "")}</div></details>`
              : ""
          }`}
    </div>
  `;
}

// ── /apps/:id App Dossier page ────────────────────────────────────────────

/** /apps/:id App Dossier page: summary header, topo/app-* host slots, architecture, and quiet drift/rules. */
export function dossierPage(opts: {
  entry: TopoEntry;
  place: Place;
  model: TopoModel;
  hosted: boolean;
  slots: AppSlots;
  snapshot?: Snapshot;
  unread?: { error?: string; failed: string[] };
  drift?: DriftView;
  rules?: RulesView;
  unusable?: number;
  pr?: PrOpts;
}): Html {
  const { entry, place, model, hosted, slots, snapshot, pr } = opts;
  const peak = entry.peak;
  const domain = domainOf(entry);
  const health = healthOf(place);
  const runs = runsOf(place);
  const objects = place.missing.filter((m) => m.kind === "objects");
  const docs = sortedDocs(peak.docs ?? {});
  const prs = openPrsFor(entry, snapshot);
  const moves = movesFor(entry, snapshot).slice(0, 5);
  const named = (key: string) => model.places.find((x) => x.key === key);
  const warnUse = (k: string) => place.findings.some((f) => f.uses && f.uses.toLowerCase() === (named(k)?.entry.full ?? "").toLowerCase());
  const envs = ["production", ...Object.keys(peak.environments ?? {}).filter((e) => e !== "production")];

  const hasStatus = slots.status.length > 0 || runs.length > 0 || (peak.health?.workers?.length ?? 0) > 0 || (peak.health?.links?.length ?? 0) > 0 || envs.length > 1;
  const hasWork = slots.work.length > 0 || prs.length > 0;
  const hasActivity = slots.activity.length > 0 || moves.length > 0;
  const showGrid = hasStatus || hasWork || hasActivity;

  const driftCount = place.findings.length + place.looks.length + slots.checks.length;
  const driftBad = place.findings.some((f) => f.sev === "bad");

  return html`
    <p class="topo-crumb"><a href="/apps">← Apps</a></p>
    <div data-live id="topo">
      ${notices({ hosted, unread: opts.unread, drift: opts.drift, rules: opts.rules, unusable: opts.unusable ?? 0 })}
      ${said(pr)}
      <section class="topo-head" aria-label="App summary">
        <div class="topo-ch">
          <span class="topo-hdot ${health.tone}" aria-hidden="true"></span>
          <h2>${peak.name}</h2>
          ${domain ? Pill({ tone: "accent", children: domain }) : ""}
          ${Pill({ tone: tierTone(peak.tier), children: peak.tier })}
        </div>
        <p class="topo-sub">${entry.full ?? entry.repo} · owner ${peak.owner ?? "none"}${peak.provider ? ` · ${peak.provider}` : ""}</p>
        ${peak.description ? html`<p class="topo-about">${peak.description}</p>` : ""}
        ${repoLinks(entry, hosted)}
      </section>

      ${showGrid
        ? html`<div class="topo-dossier">
            ${hasStatus
              ? html`<section class="topo-slot" id="status" aria-label="Status">
                  <h3 class="topo-slot-head">Status</h3>
                  <div class="topo-slot-body">
                    <p class="topo-sub"><span class="topo-sev ${health.tone}">${health.label}</span> · ${runs.length} ${runs.length === 1 ? "run" : "runs"} · ${envs.join(", ")}</p>
                    ${slots.status.map((x) => html`<div class="topo-slot-body">${x}</div>`)}
                  </div>
                </section>`
              : ""}
            ${hasWork
              ? html`<section class="topo-slot" id="work" aria-label="Work">
                  <h3 class="topo-slot-head">Work &amp; PRs</h3>
                  <div class="topo-slot-body">
                    ${slots.work.map((x) => html`<div class="topo-slot-body">${x}</div>`)}
                    ${prs.length
                      ? html`<ul class="topo-prs">${prs.map(
                          (p) => html`<li><a href="${safeUrl(p.url)}"${newTab(safeUrl(p.url))}>#${p.number} ${p.title}</a>${p.draft ? html` ${Pill({ children: "draft" })}` : ""}${p.review ? html` <span class="t3 sm">${p.review.toLowerCase().replace(/_/g, " ")}</span>` : ""}</li>`,
                        )}</ul>`
                      : ""}
                  </div>
                </section>`
              : ""}
            ${hasActivity
              ? html`<section class="topo-slot" id="activity" aria-label="Activity">
                  <h3 class="topo-slot-head">Activity</h3>
                  <div class="topo-slot-body">
                    ${slots.activity.map((x) => html`<div class="topo-slot-body">${x}</div>`)}
                    ${moves.length
                      ? html`<ul class="topo-moves">${moves.map(
                          (m) => html`<li><span class="t3 sm">${m.at.slice(0, 10)}</span> ${Link(m.url, `${m.verb}${m.title ? ` ${m.title}` : ""}`)}</li>`,
                        )}</ul>`
                      : ""}
                  </div>
                </section>`
              : ""}
          </div>`
        : ""}

      <div class="topo-arch">
        <div class="topo-panel">
          ${section(
            "Docs",
            docs.length
              ? html`<p class="topo-chips">${docs.map(([key, path]) => {
                  const href = fileHref(entry, path);
                  return href ? html`<a class="topo-pchip" href="${safeUrl(href)}"${newTab(safeUrl(href))} title="${path}">${key}</a>` : html`<span class="topo-pchip" title="${path}">${key}</span>`;
                })}</p>`
              : none("No docs listed in peak.yaml."),
          )}
          ${section(
            "Components & ownership",
            peak.components?.length
              ? html`<ul class="topo-comps">${peak.components.map((c) => {
                  const rulesHref = c.rules ? fileHref(entry, c.rules) : undefined;
                  return html`<li><strong>${c.name}</strong> <span class="topo-owns mono sm t3">owns ${c.owns.join(", ")}${c.owner ? ` · owner ${c.owner}` : ""}${c.rules ? html` · rules: ${rulesHref ? html`<a href="${safeUrl(rulesHref)}"${newTab(safeUrl(rulesHref))}>${c.rules}</a>` : c.rules}` : ""}</span>${
                    agentable(entry, hosted) ? html`<span class="topo-envs"><a href="${agentHref(entry, focusPrompt(peak, c))}">Focus agent</a></span>` : ""
                  }</li>`;
                })}</ul>`
              : none("No components declared."),
          )}
        </div>

        <div class="topo-panel">
          ${section(
            "Runs & environments",
            runs.length || objects.length
              ? html`<ul class="topo-runs">${runs.map(
                  (r) => html`<li>${glyphIcon(r.kind, r.envs.some((e) => e.miss))}<span class="topo-rn"><span class="t3">${GLYPH_NAMES[r.kind]}</span> ${r.name}</span><span class="topo-envs">${r.envs.map(
                    (e) => html`<span class="topo-env${e.miss ? " miss" : ""}">${e.env}${e.miss ? ": missing" : ""}</span>`,
                  )}${pr && r.envs.some((e) => e.miss) ? dropPr(entry, r, GLYPH_NAMES[r.kind]) : ""}</span></li>`,
                )}${objects.map((m) => html`<li>${glyphIcon("workers", true)}<span class="topo-rn"><span class="t3">class on ${m.worker}</span> ${m.name}</span><span class="topo-envs"><span class="topo-env miss">missing</span>${pr ? dropPr(entry, m, `the class on ${m.worker}`) : ""}</span></li>`)}</ul>`
              : none("Nothing deployed. A library or tool."),
          )}
          ${section(
            "Uses",
            place.uses.length || place.services.length
              ? html`<p class="topo-chips">${place.uses.map((k) => {
                  const target = named(k);
                  return html`<a class="topo-pchip${warnUse(k) ? " warn" : ""}" href="${target ? appHref(target.entry) : appsAt(k)}">${target?.entry.repo ?? k}</a>`;
                })}${place.services.map((s) => html`<span class="topo-pchip svc">${s} · service</span>`)}</p>`
              : none("Nothing."),
          )}
          ${section(
            "Used by",
            place.usedBy.length
              ? html`<p class="topo-chips">${place.usedBy.map((k) => {
                  const target = named(k);
                  return html`<a class="topo-pchip" href="${target ? appHref(target.entry) : appsAt(k)}">${target?.entry.repo ?? k}</a>`;
                })}</p>`
              : none("No cataloged repo."),
          )}
        </div>
      </div>

      ${driftCount === 0
        ? html`<div class="topo-drift"><div class="topo-drift-clear"><span>Drift &amp; rules</span><span class="topo-sev ok">clear</span></div></div>`
        : html`<details class="topo-drift"${driftBad || pr?.said || slots.checks.length ? " open" : ""}>
            <summary><span>Drift &amp; rules</span><span class="topo-sev ${driftBad ? "bad" : "warn"}">${driftCount} ${driftCount === 1 ? "item" : "items"}</span></summary>
            <div class="topo-drift-body">
              ${place.findings.map(findingBox)}
              ${slots.checks.map((x) => html`<div class="topo-slot-body">${x}</div>`)}
              ${place.looks.length
                ? section(
                    "Unclaimed, looks like this repo's",
                    html`<ul class="topo-runs">${place.looks.map((k) => {
                      const o = model.off.find((x) => x.key === k);
                      if (o?.what !== "orphan") return "";
                      return html`<li>${glyphIcon(glyphKind(o.orphan.kind))}<span class="topo-rn"><span class="t3">${offKind(o)}</span> ${offName(o)}</span><span class="topo-envs"><a href="${appsAt(k)}">Claim or delete</a>${pr ? claimOrphanPr(entry, o.orphan) : ""}</span></li>`;
                    })}</ul>`,
                  )
                : ""}
              <div class="buttons">${place.findings.length && agentable(entry, hosted) ? btn(agentHref(entry, findingsPrompt(entry.file, place.findings)), "Fix with an agent", true, "Start an agent session that fixes them") : ""}</div>
            </div>
          </details>`}
    </div>
  `;
}

/** 404 body rendered when `/apps/:id` names an unknown app. */
export function notFoundAppPage(id: string): Html {
  return html`
    <p class="topo-crumb"><a href="/apps">← Apps</a></p>
    ${Empty({ title: `Unknown app: ${id}`, children: html`<p>No cataloged repo matches <code>${id}</code>. ${Link("/apps", "Back to Apps")}</p>` })}
  `;
}

// ── Agent prompts, core slots, and Bino lines ──────────────────────────────

/** A place's findings, for an agent: each with its fix, and the check to run after. */
export const findingsPrompt = (file: string, fs: RepoFinding[]) =>
  `Topo found these in this repo's ${file} (the format: ${SPEC_URL}): ${fs.map((f) => `${f.why} ${f.fix}`).join(" ")} Fix what the file can fix where the repo says enough to, and ask me about the rest (anything on Cloudflare included). Then run \`${CHECK}\`.`;

/** Something on Cloudflare no file claims, whose name looks like this repo's. */
export const claimPrompt = (o: Orphan, file: string) =>
  `The ${CF_NAMES[o.kind][0]} ${o.worker ? `${o.worker}/` : ""}${o.name} is on Cloudflare and no peak.yaml claims it; its name looks like this repo's. If this repo deploys it, add it under runs in ${file} (the format: ${SPEC_URL}), then run \`${CHECK}\`. If it doesn't, say so and stop.`;

const CHECK = "npx github:bergaaberg/peak check";

/** For a checkout without a peak.yaml (#140): the agent drafts one from what the repo says about itself. */
export const draftPrompt = () =>
  `Write a peak.yaml for this repo (the format: ${SPEC_URL}). Draft it from the README, the folder layout, AGENTS.md / CLAUDE.md and any docs: name, a one-line description, tier, its components with the paths each owns (and rules files where they exist), docs, and health (deployed workers and URLs that should answer) only where the repo names them. Leave out what you'd have to guess. Then run \`${CHECK}\` and fix what it reports.`;

/** For a file Dovre can't use, or one with warnings: what's wrong, and the check to run after. */
export const fixPrompt = (p: { file: string; problems: string[]; warnings?: boolean }) =>
  `${p.file} in this repo has ${p.warnings ? "warnings" : "problems"} (the format: ${SPEC_URL}): ${p.problems.join(" ")} Fix them, then run \`${CHECK}\` until it passes${p.warnings ? " with no warnings" : ""}.`;

const focusPrompt = (peak: Peak, c: Peak["components"][number]) =>
  `Focus on component "${c.name}" (${c.owns.join(", ")}) in ${peak.name}${c.rules ? `, following rules in ${c.rules}` : ""}: `;

/** /agents/new's "agents.new" slot: a checkout's components, each a link that sets the prompt. */
export function componentField(repo: string, peak: Peak | undefined): Html | "" {
  if (!peak?.components?.length) return "";
  return html`<div class="field"><span class="label">Component</span><div class="buttons">${peak.components.map(
    (c) => html`<a class="btn sm ghost" href="/agents/new?repo=${encodeURIComponent(repo)}&prompt=${encodeURIComponent(focusPrompt(peak, c))}" title="Owns: ${c.owns.join(", ")}">${c.name}</a>`,
  )}</div><span class="hint">Clicking a component sets boundaries and loads component rules.</span></div>`;
}

/** A PR row's "pr.lead" slot: its repo's tier. */
export function prLead(peak: Peak | undefined): Html | "" {
  return peak ? html` ${Pill({ tone: "neutral", children: peak.tier })}` : "";
}

/** A PR's "pr.facts" slot: its repo's tier, site and docs (into /code, or on the forge). */
export function prFacts(entry: TopoEntry | undefined): [string, Html][] {
  if (!entry) return [];
  const { peak } = entry;
  const docs = Object.entries(peak.docs);
  return [
    [
      "Topo",
      html`${Pill({ tone: "ok", children: `tier: ${peak.tier}` })}${peak.url ? html` ${Link(peak.url, peak.name)}` : html` <strong>${peak.name}</strong>`}${
        docs.length ? html` · docs: ${docs.map(([k, path], i) => html`${i ? ", " : ""}${Link(fileHref(entry, path), k)}`)}` : ""
      }`,
    ],
  ];
}

/** New work's "work.new" slot: the cataloged projects, each with its docs and an agent. */
export function projectsPanel(entries: TopoEntry[], hosted = false): Html | "" {
  if (!entries.length) return "";
  const items = entries.map((e) =>
    Item({
      href: fileHref(e) ? safeUrl(fileHref(e)) : undefined,
      title: html`<strong>${e.peak.name}</strong> ${Pill({ tone: "ok", children: `tier: ${e.peak.tier}` })}`,
      line: e.peak.description ?? "",
      more: html`${e.peak.url ? Link(e.peak.url, "Live site ↗") : ""}${Object.entries(e.peak.docs).map(([k, p]) => html` · ${Link(fileHref(e, p), k)}`)}`,
      trail: agentable(e, hosted) ? html`<a class="btn sm ghost" href="${agentHref(e)}">Start agent</a>` : undefined,
    }),
  );
  return Panel({ title: "Projects", flush: true, children: List(items) });
}

/** What Bino is told: a line per cataloged repo, kept within what a pack may say (APP_CHARS). */
export function binoLines(entries: TopoEntry[], max = 1400): string {
  const out: string[] = [];
  let used = 0;
  for (const [i, e] of entries.entries()) {
    const { repo, peak } = e;
    const dom = domainOf(e);
    const comps = peak.components?.length ? ` Components: ${peak.components.slice(0, 6).map((c) => `${c.name} (${c.owns.join(", ")})`).join("; ")}${peak.components.length > 6 ? ` (and ${peak.components.length - 6} more)` : ""}.` : "";
    const docs = Object.entries(peak.docs ?? {}).slice(0, 6).map(([k, p]) => `${k}: ${p}`).join(", ");
    const tag = [dom, peak.tier].filter(Boolean).join(" · ");
    const l = `- ${repo}${tag ? ` [${tag}]` : ""}: ${(peak.description ?? peak.name).replace(/\s+/g, " ").slice(0, 100)}.${comps}${docs ? ` Docs: ${docs}.` : ""}`.slice(0, 400);
    if (used + l.length > max) {
      out.push(`- (and ${entries.length - i} more cataloged repositories)`);
      break;
    }
    out.push(l);
    used += l.length + 1;
  }
  return out.join("\n");
}

/** What Bino is told about drift: missing names by repo, then orphans by kind, within `max` characters. */
export function driftLines(d: Drift | undefined, max = 600): string {
  if (!d || (!d.missing.length && !d.orphans.length)) return "";
  const named = (kind: Missing["kind"], name: string, worker?: string) => `${CF_NAMES[kind][0]} ${worker ? `${worker}/` : ""}${name}`;
  const lines = [
    "Drift against Cloudflare:",
    ...d.missing.map((m) => `- missing: ${m.repo} declares ${named(m.kind, m.name, m.worker)} (${m.envs.join(", ")}), not on Cloudflare`),
    ...d.orphans.map((o) => `- orphan: ${named(o.kind, o.name, o.worker)} is on Cloudflare, in no peak.yaml`),
  ];
  const out: string[] = [];
  let used = 0;
  for (const [i, l] of lines.entries()) {
    if (used + l.length > max) {
      out.push(`- (and ${lines.length - i} more)`);
      break;
    }
    out.push(l);
    used += l.length + 1;
  }
  return out.join("\n");
}

/** What Bino is told about the rules: a line per finding, within `max` characters. */
export function ruleLines(findings: Finding[], max = 300): string {
  if (!findings.length) return "";
  const lines = ["Against the peak.yaml rules:", ...findings.map((f) => `- ${f.repo} (${f.rule}): ${f.why}`.slice(0, 200))];
  const out: string[] = [];
  let used = 0;
  for (const [i, l] of lines.entries()) {
    if (used + l.length > max) {
      out.push(`- (and ${lines.length - i} more)`);
      break;
    }
    out.push(l);
    used += l.length + 1;
  }
  return out.join("\n");
}
