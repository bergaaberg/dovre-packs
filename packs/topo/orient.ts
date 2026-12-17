/**
 * Read-only orientation and MCP lookup formatting for Topo (dovre-packs#187, PACK_API 2.11):
 * turns scanned `peak.yaml` entries, coverage, rule findings, and Cloudflare drift into concise
 * text for `Pack.orient` and `Pack.lookups`.
 */
import { KINDS, runsIn } from "@bergaaberg/peak";
import type { ReviewContextRef } from "dovre/pack.ts";
import type { Coverage } from "./catalog.ts";
import { CF_NAMES, type Drift, type Missing } from "./drift.ts";
import type { Finding } from "./rules.ts";
import { domainOf, type TopoEntry, type TopoProblem, type TopoRepo } from "./scan.ts";

const short = (s: string) => s.replace(/^.*\//, "").toLowerCase();
const repoMatches = (r: TopoRepo, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return r.full?.toLowerCase() === q || r.repo.toLowerCase() === q || short(r.full ?? r.repo) === short(q);
};

const TIER_RANK: Record<string, number> = { active: 0, maintained: 1, scratch: 2, deprecated: 3 };
const tierRank = (tier: string | undefined) => TIER_RANK[(tier ?? "active").toLowerCase()] ?? 1;

/** Concise one-line-per-repo catalog entries for `dovre_map` and `topo_map`. */
export function topoMapLines(entries: TopoEntry[], coverage: Coverage[] = []): string[] {
  const sorted = [...entries].sort((a, b) => tierRank(a.peak.tier) - tierRank(b.peak.tier) || a.peak.name.localeCompare(b.peak.name));
  const lines = sorted.map((e) => {
    const p = e.peak;
    const name = e.full ?? e.repo;
    const desc = p.description ? ` — ${p.description.replace(/\s+/g, " ").trim().slice(0, 120)}` : "";
    const prod = runsIn(p);
    const runCount = KINDS.reduce((n, k) => n + (prod[k]?.length ?? 0), 0);
    const domain = domainOf(e);
    const bits = [...(domain ? [domain] : []), p.tier ?? "active"];
    if (p.components.length) bits.push(`${p.components.length} components`);
    if (runCount) bits.push(`${runCount} runs`);
    return `${name} (${bits.join(", ")})${desc}`.slice(0, 380);
  });
  const bare = coverage.filter((c) => c.kind === "uncataloged").length;
  const problems = coverage.filter((c) => c.kind === "problems").length;
  if (bare || problems) {
    const notes: string[] = [];
    if (problems) notes.push(`${problems} invalid peak.yaml`);
    if (bare) notes.push(`${bare} without peak.yaml`);
    lines.push(`Coverage: ${notes.join(", ")}.`);
  }
  return lines;
}

/** Structured repo brief for `dovre_brief` and `topo_brief`. */
export function topoRepoBrief(entry: TopoEntry, findings: Finding[], drift?: Drift): string {
  const p = entry.peak;
  const out: string[] = [];
  const domain = domainOf(entry);
  const head = [
    `**${p.name}** (\`${entry.full ?? entry.repo}\`)`,
    ...(domain ? [`Domain: ${domain}`] : []),
    `Tier: ${p.tier ?? "active"}`,
    ...(p.owner ? [`Owner: ${p.owner}`] : []),
    ...(p.url ? [`URL: ${p.url}`] : []),
  ];
  out.push(head.join(" · "));
  if (p.description) out.push(p.description.trim());

  if (p.components.length) {
    out.push(
      `### Components\n${p.components
        .map((c) => `- **${c.name}**: owns \`${c.owns.join("`, `")}\`${c.rules ? ` · rules: \`${c.rules}\`` : ""}${c.owner ? ` · owner: ${c.owner}` : ""}`)
        .join("\n")}`,
    );
  }

  const docs = Object.entries(p.docs ?? {});
  if (docs.length) {
    out.push(`### Docs\n${docs.map(([k, path]) => `- ${k}: \`${path}\``).join("\n")}`);
  }

  const prod = runsIn(p);
  const runLines: string[] = [];
  for (const kind of KINDS) {
    const list = prod[kind] ?? [];
    if (!list.length) continue;
    runLines.push(
      `- ${kind}: ${list.map((r) => `${r.name}${r.component ? ` (${r.component})` : ""}${r.objects?.length ? ` [DO: ${r.objects.join(", ")}]` : ""}`).join(", ")}`,
    );
  }
  const envs = Object.keys(p.environments ?? {});
  if (envs.length) runLines.push(`- environments: ${envs.join(", ")}`);
  if (runLines.length) out.push(`### Runs\n${runLines.join("\n")}`);

  if (p.uses.length) {
    out.push(
      `### Uses\n${p.uses
        .map((u) => ("repo" in u ? `- repo \`${u.repo}\`${u.what ? ` (${u.what})` : ""}${u.why ? ` — ${u.why}` : ""}` : `- service \`${u.service}\`${u.why ? ` — ${u.why}` : ""}`))
        .join("\n")}`,
    );
  }

  const checks = topoChecksLines({ findings, drift, repo: entry.full ?? entry.repo });
  if (checks.length) out.push(`### Checks\n${checks.map((l) => `- ${l}`).join("\n")}`);
  if (entry.warnings?.length) out.push(`### peak.yaml warnings\n${entry.warnings.map((w) => `- ${w}`).join("\n")}`);

  return out.join("\n\n").slice(0, 4000);
}

const missingText = (m: Missing) =>
  `[${m.repo}] missing Cloudflare ${CF_NAMES[m.kind][0]} ${m.worker ? `${m.worker}/` : ""}${m.name} (${m.envs.join(", ")})`;

/** Concise check lines (rule findings, invalid peak.yaml files, and Cloudflare drift) for `orient.next`, `topo_checks`, and `checks` lookup. */
export function topoChecksLines(o: { findings: Finding[]; problems?: TopoProblem[]; drift?: Drift; warnings?: { repo: string; full?: string; warnings?: string[] }[]; repo?: string }): string[] {
  const match = (r: TopoRepo) => !o.repo || repoMatches(r, o.repo);
  const out: string[] = [];
  for (const p of o.problems ?? []) {
    if (match(p)) out.push(`[${p.full ?? p.repo}] invalid ${p.file}: ${p.problems.join("; ")}`);
  }
  for (const m of o.drift?.missing ?? []) {
    if (match(m)) out.push(missingText(m));
  }
  for (const f of o.findings) {
    if (match(f)) out.push(`[${f.full ?? f.repo}] rule ${f.rule}: ${f.why} Fix: ${f.fix}`);
  }
  for (const w of o.warnings ?? []) {
    if (match(w) && w.warnings?.length) {
      for (const msg of w.warnings) out.push(`[${w.full ?? w.repo}] warning: ${msg}`);
    }
  }
  if (!o.repo) {
    for (const orph of o.drift?.orphans ?? []) {
      out.push(`[cloudflare] orphan ${CF_NAMES[orph.kind][0]} ${orph.worker ? `${orph.worker}/` : ""}${orph.name} is in no peak.yaml`);
    }
  }
  return out;
}

/** Matches a repo-relative file path against a component `owns` path or glob pattern. */
export function matchOwns(pattern: string, filePath: string): boolean {
  const pat = pattern.trim().replace(/^\.\//, "");
  const file = filePath.trim().replace(/^\.\//, "");
  if (!pat || !file) return false;
  if (!pat.includes("*") && !pat.includes("?")) {
    if (pat.endsWith("/")) return file.startsWith(pat);
    return file === pat || file.startsWith(`${pat}/`);
  }
  let re = "^";
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i]!;
    if (ch === "*" && pat[i + 1] === "*") {
      if (pat[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  re += "$";
  return new RegExp(re).test(file);
}

/** Returns matched component rules and architecture/design doc paths for PR review prompts (`review.context`). */
export function topoReviewContext(entry: TopoEntry | undefined, files: string[]): ReviewContextRef | undefined {
  if (!entry) return undefined;
  const { peak } = entry;
  const matched = peak.components.filter((c) => c.owns.some((pat) => files.some((f) => matchOwns(pat, f))));
  const paths: string[] = [];
  const push = (p: string | undefined) => {
    const s = p?.trim();
    if (s && !paths.includes(s)) paths.push(s);
  };
  for (const c of matched) push(c.rules);
  push(peak.docs.rules);
  push(peak.docs.architecture);
  push(peak.docs.design);
  const dom = domainOf(entry);
  const notes = [
    `Tier: ${peak.tier}`,
    ...(dom ? [`Domain: ${dom}`] : []),
    ...(matched.length ? [`Matched components: ${matched.map((c) => c.name).join(", ")}`] : []),
  ];
  return paths.length || matched.length || dom || peak.tier !== "active" ? { paths, notes } : { paths, notes };
}
