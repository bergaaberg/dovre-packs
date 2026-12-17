/**
 * Topo's catalog model (dovre-packs#72, dovre-packs#189): builds normalized `Place` entries
 * (tiers, findings, dependencies, look-alikes) and off-the-map items (`problems`, `bare`, `orphan`)
 * from scanned peaks, coverage, rules, and Cloudflare drift.
 */
import { KINDS, type Kind, runsIn } from "@bergaaberg/peak";
import type { Coverage } from "./catalog.ts";
import { CF_NAMES, type Drift, type Missing, type Orphan } from "./drift.ts";
import type { Finding } from "./rules.ts";
import type { TopoEntry, TopoRepo } from "./scan.ts";

/** A finding on a place: declared and missing on Cloudflare (bad), or against a rule, or a file warning (warn). */
export type RepoFinding = { sev: "bad" | "warn"; tag: string; why: string; fix: string; /** The used repo it's about (`owner/name`). */ uses?: string };

export type Glyph = { kind: Kind; miss: boolean };

export type Place = {
  /** `owner/name`, or the checkout's name, lowercased: the page's `at`. */
  key: string;
  entry: TopoEntry;
  /** 0 active, 1 maintained, 2 scratch and any other tier. */
  band: 0 | 1 | 2;
  deprecated: boolean;
  /** Bad first. */
  findings: RepoFinding[];
  /** What it runs in production, then what's missing in other environments. */
  glyphs: Glyph[];
  /** What it declares on Cloudflare that isn't there. */
  missing: Missing[];
  /** The places it uses, by key. */
  uses: string[];
  services: string[];
  usedBy: string[];
  /** The orphans whose names look like this repo's, by key. */
  looks: string[];
};

/** Off the map: something on Cloudflare no file claims, or a followed repo without a usable peak.yaml. */
export type Off =
  | { key: string; what: "orphan"; orphan: Orphan; /** The place whose name it looks like. */ like?: string }
  | { key: string; what: "bare" | "problems"; repo: Coverage };

export type TopoModel = { places: Place[]; off: Off[] };

export const keyOf = (r: TopoRepo) => (r.full ?? r.repo).toLowerCase();
const short = (s: string) => s.replace(/^.*\//, "").toLowerCase();
export const orphanKey = (o: Orphan) => `cf:${o.kind}:${o.worker ? `${o.worker}/` : ""}${o.name}`;
export const appHref = (r: Pick<TopoRepo, "repo">) => `/apps/${encodeURIComponent(r.repo)}`;
export const appsAt = (key: string) => `/apps?at=${encodeURIComponent(key)}`;
const CHECK = "npx github:bergaaberg/peak check";

function missingFinding(m: Missing): RepoFinding {
  const what = `${CF_NAMES[m.kind][0]} ${m.worker ? `${m.worker}/` : ""}${m.name}`;
  return {
    sev: "bad",
    tag: "missing",
    why: `Declares ${what} for ${m.envs.join(", ")}, but Cloudflare has none.`,
    fix: m.kind === "objects" ? `Deploy the class on ${m.worker}, or drop it from objects.` : "Create it on Cloudflare, or remove it from the file.",
  };
}

function glyphsOf(entry: TopoEntry, missing: Missing[]): Glyph[] {
  const prod = runsIn(entry.peak);
  const out: Glyph[] = [];
  const shown = new Set<Missing>();
  for (const kind of KINDS) {
    for (const r of prod[kind] ?? []) {
      const m = missing.find((x) => x.kind === kind && x.name === r.name && x.envs.includes("production"));
      if (m) shown.add(m);
      out.push({ kind, miss: !!m });
    }
  }
  for (const m of missing) if (!shown.has(m)) out.push({ kind: m.kind === "objects" ? "workers" : m.kind, miss: true });
  return out;
}

const bandOf = (tier: string | undefined): 0 | 1 | 2 => {
  const t = (tier ?? "").toLowerCase();
  return t === "active" ? 0 : t === "maintained" ? 1 : 2;
};

/** The place an orphan's name looks like: the longest repo name it starts with, up to a separator. */
function lookalike(places: Place[], o: Orphan): string | undefined {
  const name = (o.worker ?? o.name).toLowerCase();
  let best: { key: string; n: number } | undefined;
  for (const p of places) {
    for (const n of new Set([short(p.entry.repo), p.entry.peak.name.toLowerCase()])) {
      if (n.length < 2 || !name.startsWith(n) || !(name.length === n.length || /[-_.]/.test(name[n.length]!))) continue;
      if (!best || n.length > best.n) best = { key: p.key, n: n.length };
    }
  }
  return best?.key;
}

export function topoModel(o: { entries: TopoEntry[]; coverage?: Coverage[]; findings?: Finding[]; drift?: Drift }): TopoModel {
  const coverage = o.coverage ?? [];
  const byKey = <T extends TopoRepo>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) m.set(keyOf(x), [...(m.get(keyOf(x)) ?? []), x]);
    return m;
  };
  const missing = byKey(o.drift?.missing ?? []);
  const rules = byKey(o.findings ?? []);
  const warnings = byKey(coverage.filter((c) => c.kind === "warnings"));

  const byFull = new Map<string, string>();
  const byShort = new Map<string, string>();
  for (const e of o.entries) {
    if (e.full) byFull.set(e.full.toLowerCase(), keyOf(e));
    else byShort.set(short(e.repo), keyOf(e));
  }

  const places: Place[] = o.entries.map((entry) => {
    const key = keyOf(entry);
    const miss = missing.get(key) ?? [];
    const findings: RepoFinding[] = [
      ...miss.map(missingFinding),
      ...(rules.get(key) ?? []).map((f): RepoFinding => ({ sev: "warn", tag: `rule: ${f.rule}`, why: f.why, fix: f.fix, ...(f.uses ? { uses: f.uses } : {}) })),
      ...(warnings.get(key) ?? []).map((c): RepoFinding => ({ sev: "warn", tag: "warnings", why: c.lines.join(" "), fix: `Fix them, then run ${CHECK}.` })),
    ];
    const uses: string[] = [];
    const services: string[] = [];
    for (const u of entry.peak.uses ?? []) {
      if ("service" in u) {
        if (!services.includes(u.service)) services.push(u.service);
        continue;
      }
      const to = byFull.get(u.repo.toLowerCase()) ?? byShort.get(short(u.repo));
      if (to && to !== key && !uses.includes(to)) uses.push(to);
    }
    const tier = (entry.peak.tier ?? "").toLowerCase();
    return { key, entry, band: bandOf(tier), deprecated: tier === "deprecated", findings, glyphs: glyphsOf(entry, miss), missing: miss, uses, services, usedBy: [], looks: [] };
  });

  const at = new Map(places.map((p) => [p.key, p]));
  for (const p of places) for (const k of p.uses) at.get(k)?.usedBy.push(p.key);

  const off: Off[] = [
    ...coverage.filter((c) => c.kind === "problems").map((repo): Off => ({ key: keyOf(repo), what: "problems", repo })),
    ...coverage.filter((c) => c.kind === "uncataloged").map((repo): Off => ({ key: keyOf(repo), what: "bare", repo })),
    ...(o.drift?.orphans ?? []).map((orphan): Off => {
      const key = orphanKey(orphan);
      const like = lookalike(places, orphan);
      if (like) at.get(like)!.looks.push(key);
      return { key, what: "orphan", orphan, ...(like ? { like } : {}) };
    }),
  ];
  return { places, off };
}

/** What an off-the-map row says after its name. */
export function offKind(o: Off): string {
  if (o.what !== "orphan") return o.what === "bare" ? "no peak.yaml" : "unreadable";
  return CF_NAMES[o.orphan.kind][0].replace(/^(D1|KV|R2) /, "");
}
export const offName = (o: Off) => (o.what === "orphan" ? `${o.orphan.worker ? `${o.orphan.worker}/` : ""}${o.orphan.name}` : (o.repo.full ?? o.repo.repo));
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
