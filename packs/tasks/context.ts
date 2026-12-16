/**
 * Vertical context chain and audit/decision export for Tasks (dovre-packs#188).
 *
 * Agents never receive private records. For a shared record, `buildTaskContext` ties its specifics
 * (acceptance criteria, repro, links, run/claim state, handoff notes) directly to its parent
 * initiative, explicit blockers/relations, active sibling claims, and governing ADRs/decisions/audits
 * for the same repo or area.
 */
import type { D1 } from "dovre/pack.ts";
import { isOpen, lineOf } from "./lists.ts";
import { KIND_LABEL } from "./parse.ts";
import {
  type Activity, activityOf, childrenOf, getTask, label, loadKept, META_KEYS, relationsFor, runOf, shortName, type Task,
} from "./store.ts";

const shortRepo = (s: string) => s.split("/").pop()?.toLowerCase() ?? s.toLowerCase();

function matchesRepoOrArea(candidate: Task, target: Task): boolean {
  if (target.repo && candidate.repo && shortRepo(candidate.repo) === shortRepo(target.repo)) return true;
  if (target.area && candidate.area && candidate.area.toLowerCase() === target.area.toLowerCase()) return true;
  if (target.repo && candidate.area && candidate.area.toLowerCase() === shortRepo(target.repo)) return true;
  return false;
}

const META_TITLE: Record<(typeof META_KEYS)[number], string> = {
  acceptance: "Acceptance criteria",
  severity: "Severity",
  repro: "Repro",
  component: "Component",
  goal: "Goal",
  window: "Target window",
  context: "Context",
  decision: "Decision",
  consequences: "Consequences",
  options: "Options considered",
  rationale: "Rationale",
  decider: "Decider",
  scope: "Audit scope",
  evidence: "Evidence / verification",
  state: "Outcome state",
};

/**
 * Full vertical slice for an agent working on a shared task, bug, initiative, ADR, decision, or audit.
 * Returns `undefined` when the task does not exist or is private.
 */
export async function buildTaskContext(db: D1, t: Task, day: string, opts: { kept?: Task[]; now?: number } = {}): Promise<string | undefined> {
  if (t.private) return undefined;
  const at = opts.now ?? Date.now();
  const [acts, rels, run, children, parent, kept] = await Promise.all([
    activityOf(db, t.id, 12),
    relationsFor(db, t.id),
    runOf(db, t.id),
    childrenOf(db, t.id),
    t.parent ? getTask(db, t.parent) : Promise.resolve(undefined),
    opts.kept ? Promise.resolve(opts.kept) : loadKept(db, at),
  ]);

  const sections: string[] = [];
  const head = [
    `# ${label(t.id, t.kind)} (${KIND_LABEL[t.kind]}): ${t.title}`,
    `Status: ${t.status} · Priority: ${t.priority}${t.repo ? ` · Repo: ${t.repo}` : ""}${t.area ? ` · Area: #${t.area}` : ""}${t.due ? ` · Due: ${t.due}` : ""}${t.scheduled ? ` · Do: ${t.scheduled}` : ""}${t.reviewOn ? ` · Review: ${t.reviewOn}` : ""}`,
    `Owner/Assignee: ${t.assignee ? `@${shortName(t.assignee)}` : "unassigned"} · Created by ${shortName(t.createdBy) || "the owner"} (${new Date(t.createdAt).toISOString().slice(0, 10)})`,
  ];
  sections.push(head.join("\n"));

  const metaLines = META_KEYS.flatMap((k) => (t.meta[k] ? [`- **${META_TITLE[k]}:** ${t.meta[k]}`] : []));
  if (metaLines.length) sections.push(`## Structured specifics\n${metaLines.join("\n")}`);
  if (t.notes.trim()) sections.push(`## Notes\n${t.notes.trim().slice(0, 3000)}`);

  if (t.links.length) {
    sections.push(`## Links\n${t.links.map((l) => `- ${l.kind} ${l.ref}${l.label ? ` (${l.label})` : ""}`).join("\n")}`);
  }

  if (run) {
    const bits = [
      run.repo ? `repo: ${run.repo}` : "",
      run.issueNumber ? `issue: #${run.issueNumber}` : "",
      run.branch ? `branch: ${run.branch}` : "",
      run.worktree ? `worktree: ${run.worktree}` : "",
      run.pane ? `rex pane: ${run.pane}` : "",
      run.claimedBy ? `claimed by: ${run.claimedBy}` : "",
    ].filter(Boolean);
    if (bits.length) sections.push(`## Execution state\n${bits.join(" · ")}`);
  }

  // Parent initiative + sibling coordination
  if (parent && !parent.private) {
    const siblings = (await childrenOf(db, parent.id)).filter((s) => !s.private);
    const doneCount = siblings.filter((s) => s.status === "done").length;
    const activeSiblings = siblings.filter((s) => s.id !== t.id && s.status === "doing");
    const parentLines = [
      `Parent: **${label(parent.id, parent.kind)}** (${parent.status}) — ${parent.title}`,
      ...(parent.meta.goal ? [`Goal: ${parent.meta.goal}`] : []),
      ...(parent.meta.window ? [`Window: ${parent.meta.window}`] : []),
      `Progress: ${doneCount}/${siblings.length} child items done.`,
      ...(activeSiblings.length ? [`Active sibling work (avoid collisions): ${activeSiblings.map((s) => `${label(s.id, s.kind)} ${s.title}`).join("; ")}`] : []),
    ];
    sections.push(`## Bigger picture (Initiative)\n${parentLines.join("\n")}`);
  }

  // Children if this is a PM initiative (or parent)
  const visibleChildren = children.filter((c) => !c.private);
  if (visibleChildren.length) {
    const doneCount = visibleChildren.filter((c) => c.status === "done").length;
    sections.push(
      `## Steps (${doneCount}/${visibleChildren.length} done)\n${visibleChildren.slice(0, 30).map((c) => `- ${lineOf(c, day)}`).join("\n")}`,
    );
  }

  // Explicit blockers & relations
  const relIds = new Set<number>();
  const relTasks = new Map<number, Task>();
  for (const r of [...rels.outgoing, ...rels.incoming]) {
    const otherId = r.srcId === t.id ? r.dstId : r.srcId;
    if (!relTasks.has(otherId)) {
      const other = kept.find((x) => x.id === otherId) ?? (await getTask(db, otherId));
      if (other && !other.private) relTasks.set(otherId, other);
    }
  }
  const relLines: string[] = [];
  for (const r of rels.incoming) {
    const other = relTasks.get(r.srcId);
    if (!other) continue;
    relIds.add(other.id);
    const verb = r.rel === "blocks" ? "Blocked by" : r.rel === "governs" ? "Governed by" : r.rel === "supersedes" ? "Superseded by" : "Remediated by";
    relLines.push(`- **${verb}:** ${lineOf(other, day)}`);
  }
  for (const r of rels.outgoing) {
    const other = relTasks.get(r.dstId);
    if (!other) continue;
    relIds.add(other.id);
    const verb = r.rel === "blocks" ? "Blocks" : r.rel === "governs" ? "Governs" : r.rel === "supersedes" ? "Supersedes" : "Remediates";
    relLines.push(`- **${verb}:** ${lineOf(other, day)}`);
  }
  if (relLines.length) sections.push(`## Relations & blockers\n${relLines.join("\n")}`);

  // Governing ADRs, decisions, and open audits for the same repo/area
  if (t.repo || t.area) {
    const gov = kept.filter(
      (c) =>
        !c.private &&
        c.id !== t.id &&
        !relIds.has(c.id) &&
        (c.kind === "adr" || c.kind === "decision" || c.kind === "audit") &&
        c.status !== "dropped" &&
        (c.kind !== "audit" || isOpen(c)) &&
        matchesRepoOrArea(c, t),
    );
    if (gov.length) {
      sections.push(
        `## Governing decisions & active audits (${t.repo || `#${t.area}`})\n${gov.slice(0, 10).map((g) => `- ${lineOf(g, day)}`).join("\n")}`,
      );
    }
  }

  if (acts.length) {
    sections.push(
      `## Recent activity & handoffs\n${acts
        .map((x) => `- ${new Date(x.at).toISOString().slice(0, 10)} ${shortName(x.who) || "owner"} ${x.what}${x.detail ? `: ${x.detail}` : ""}${x.text ? `\n  ${x.text.slice(0, 600)}` : ""}`)
        .join("\n")}`,
    );
  }

  return sections.join("\n\n").slice(0, 12_000);
}

/** Audit/decision/work export as Markdown or JSON (shared or viewer-visible records only). */
export function exportRecords(tasks: Task[], activitiesByTask: Map<number, Activity[]>, format: "md" | "json"): string {
  if (format === "json") {
    return JSON.stringify(
      tasks.map((t) => ({
        id: label(t.id, t.kind),
        kind: t.kind,
        title: t.title,
        status: t.status,
        priority: t.priority,
        repo: t.repo || undefined,
        area: t.area || undefined,
        due: t.due,
        scheduled: t.scheduled,
        reviewOn: t.reviewOn,
        assignee: t.assignee || undefined,
        parent: t.parent,
        meta: t.meta,
        links: t.links,
        notes: t.notes,
        createdAt: new Date(t.createdAt).toISOString(),
        updatedAt: new Date(t.updatedAt).toISOString(),
        activity: (activitiesByTask.get(t.id) ?? []).map((a) => ({
          at: new Date(a.at).toISOString(),
          who: shortName(a.who) || "owner",
          what: a.what,
          detail: a.detail,
          text: a.text,
        })),
      })),
      null,
      2,
    );
  }
  const blocks = tasks.map((t) => {
    const acts = activitiesByTask.get(t.id) ?? [];
    const lines = [
      `## ${label(t.id, t.kind)} — ${t.title}`,
      `- Kind: ${KIND_LABEL[t.kind]} · Status: ${t.status} · Priority: ${t.priority}${t.repo ? ` · Repo: ${t.repo}` : ""}${t.area ? ` · Area: #${t.area}` : ""}${t.reviewOn ? ` · Review: ${t.reviewOn}` : ""}`,
    ];
    for (const k of META_KEYS) if (t.meta[k]) lines.push(`- ${META_TITLE[k]}: ${t.meta[k]}`);
    if (t.notes.trim()) lines.push("", t.notes.trim());
    if (acts.length) {
      lines.push("", "### Audit trail");
      for (const a of acts.slice(0, 20)) {
        lines.push(`- ${new Date(a.at).toISOString().slice(0, 10)} ${shortName(a.who) || "owner"} ${a.what}${a.detail ? `: ${a.detail}` : ""}${a.text ? ` — ${a.text.replace(/\s+/g, " ").slice(0, 240)}` : ""}`);
      }
    }
    return lines.join("\n");
  });
  return `# Dovre Work & Decision Log\n\n${blocks.length ? blocks.join("\n\n---\n\n") : "_No matching records._"}\n`;
}
