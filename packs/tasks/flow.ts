/**
 * Flow (`/tasks/flow`, 0.8.0): every task on one board, with the agent working on it and the PR it handed back,
 * read left to right as stages: Review (handed back, needs me), Running, Ready, Blocked, Inbox, Done (this week).
 * A row's title opens the task beside the board (core's inspector, `data-peek`); a ready row starts an agent in
 * one click (`/tasks/:id/start`, the `tasks.start` write) when it names its repo.
 */
import { html } from "hono/html";
import { Ago, type Child, ConfirmSubmit, Empty, type Html, PageHeader, Pill, safeUrl, Tabs, type Tone } from "dovre/pack.ts";
import { isOpen } from "./lists.ts";
import { RUN_LABEL, type RunState } from "./start.ts";
import { label, type Task } from "./store.ts";

export const STAGES = ["review", "running", "ready", "blocked", "inbox", "done"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (s: unknown): s is Stage => typeof s === "string" && (STAGES as readonly string[]).includes(s);

const STAGE_LABEL: Record<Stage, string> = { review: "Review", running: "Running", ready: "Ready", blocked: "Blocked", inbox: "Inbox", done: "Done" };
const STAGE_TONE: Record<Stage, Tone> = { review: "warn", running: "accent", ready: "neutral", blocked: "bad", inbox: "neutral", done: "ok" };

/** Where a task stands on the board: its agent's run first, then its own status. */
export function stageOf(t: Task, run: RunState | undefined, blocked: boolean): Stage {
  if (!isOpen(t)) return "done";
  if (run?.status === "handed-off") return "review";
  if (run?.status === "running" || run?.status === "starting" || t.status === "doing") return "running";
  if (blocked || t.status === "waiting") return "blocked";
  if (t.status === "inbox") return "inbox";
  return "ready";
}

export type FlowRow = { task: Task; stage: Stage; run?: RunState };
export type FlowModel = { rows: FlowRow[]; stage?: Stage; canStart: boolean; now: number };

const href = (t: Task) => `/tasks/${label(t.id, t.kind)}`;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** A ready row's one click: an agent on it, in its own repo. Without a repo, its page (beside the board) asks for one. */
function startCell(r: FlowRow, canStart: boolean): Child {
  const t = r.task;
  if (!canStart || t.private || (r.stage !== "ready" && r.stage !== "inbox")) return "";
  if (!REPO.test(t.repo))
    return html`<a class="btn sm ghost" href="${href(t)}" data-peek-link data-cmd="${`Start agent: ${label(t.id, t.kind)} ${t.title}`}" title="Pick its repo on the task">Start agent…</a>`;
  return html`<form method="post" action="${href(t)}/start" class="tasks-flow-start"><input type="hidden" name="repo" value="${t.repo}">${ConfirmSubmit({ label: "Start agent", question: `Start an agent on ${label(t.id, t.kind)} in ${t.repo}? New agent opens with the task's prompt.`, kind: "tasks.start", cmd: `Start agent: ${label(t.id, t.kind)} ${t.title}` })}</form>`;
}

function agentCell(r: FlowRow): Child {
  const run = r.run;
  if (!run) return html`<span class="t3">–</span>`;
  const word = html`${RUN_LABEL[run.status]} <span class="t3">${Ago(run.at)}</span>`;
  return run.href ? html`<a href="${safeUrl(run.href)}">${word}</a>` : word;
}

function prCell(r: FlowRow): Child {
  const pr = r.run?.pr ? safeUrl(r.run.pr) : "";
  if (!pr) return html`<span class="t3">–</span>`;
  const n = /\/pull\/(\d+)/.exec(pr)?.[1];
  return html`<a href="${pr}" target="_blank" rel="noopener noreferrer">${n ? `#${n}` : "PR"} ↗</a>`;
}

function row(r: FlowRow, canStart: boolean): Html {
  const t = r.task;
  const repo = t.repo || r.run?.repo;
  const act = startCell(r, canStart);
  return html`<tr id="flow-${t.id}" class="${`tasks-flow-r is-${r.stage}`}">
<td class="tasks-flow-id">${label(t.id, t.kind)}</td>
<td class="tasks-flow-title"><a class="name" href="${href(t)}">${t.title}</a>${t.area ? html` <span class="t3">#${t.area}</span>` : ""}</td>
<td class="tasks-flow-stage">${Pill({ tone: STAGE_TONE[r.stage], children: STAGE_LABEL[r.stage] })}</td>
<td class="${`tasks-flow-agent${r.run ? "" : " is-empty"}`}">${agentCell(r)}</td>
<td class="${`tasks-flow-pr${r.run?.pr ? "" : " is-empty"}`}">${prCell(r)}</td>
<td class="${`tasks-flow-repo${repo ? "" : " is-empty"}`}">${repo || html`<span class="t3">–</span>`}</td>
<td class="tasks-flow-age">${Ago(t.statusAt || t.updatedAt)}</td>
<td class="${`tasks-flow-act${act ? "" : " is-empty"}`}">${act}</td>
</tr>`;
}

export function flowPage(m: FlowModel, tabs: Html): Html {
  const count = (s: Stage) => m.rows.filter((r) => r.stage === s).length;
  const open = m.rows.filter((r) => r.stage !== "done");
  const shown = (m.stage ? m.rows.filter((r) => r.stage === m.stage) : open).sort(
    (a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || (b.task.statusAt || b.task.updatedAt) - (a.task.statusAt || a.task.updatedAt),
  );
  const chips = Tabs({
    label: "Stage",
    items: [{ href: "/tasks/flow", label: "Open", n: open.length, current: !m.stage }, "sep", ...STAGES.map((s) => ({ href: `/tasks/flow?stage=${s}`, label: STAGE_LABEL[s], n: count(s), current: m.stage === s }))],
  });
  return html`${PageHeader({ title: "Flow", sub: `${count("review")} to review · ${count("running")} running · ${count("ready")} ready · ${count("blocked")} blocked`, tabs })}
<div class="tasks-flow-chips">${chips}</div>
<div data-live id="tasks-flow" data-peek>
${shown.length
  ? html`<div class="tasks-flow"><table class="tasks-flow-t">
<thead><tr><th scope="col">Id</th><th scope="col">Task</th><th scope="col">Stage</th><th scope="col">Agent</th><th scope="col">PR</th><th scope="col">Repo</th><th scope="col">Since</th><th scope="col"><span class="sr-only">Start</span></th></tr></thead>
<tbody>${shown.map((r) => row(r, m.canStart))}</tbody>
</table></div>`
  : Empty({ title: m.stage ? `Nothing in ${STAGE_LABEL[m.stage]}` : "Nothing open", children: html`<p class="t2">Add a task on <a href="/tasks">Focus</a>.</p>` })}
</div>`;
}

export const flowStyles = `
.tasks-flow-chips { margin: 0 0 12px; }
.tasks-flow { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); }
.tasks-flow-t { width: 100%; border-collapse: collapse; font-size: var(--fs-s); }
.tasks-flow-t th { position: sticky; top: 0; text-align: left; font: 600 11px/1.2 var(--sans); letter-spacing: .07em; text-transform: uppercase; color: var(--ink-3); background: var(--surface-2); padding: 9px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.tasks-flow-t td { padding: 7px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; white-space: nowrap; }
.tasks-flow-t tr:last-child td { border-bottom: 0; }
.tasks-flow-t tr:hover td { background: var(--hover); }
.tasks-flow-t tr.peeked td { background: var(--accent-soft); }
.tasks-flow-t tr.peeked td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.tasks-flow-t td.tasks-flow-title { white-space: normal; min-width: 16rem; font-size: var(--fs-m); }
.tasks-flow-t td.tasks-flow-title a { color: var(--ink); text-decoration: none; font-weight: 500; }
.tasks-flow-t td.tasks-flow-title a:hover { text-decoration: underline; }
.tasks-flow-id, .tasks-flow-repo, .tasks-flow-age { font-family: var(--mono); font-size: var(--fs-xs); color: var(--ink-3); }
.tasks-flow-r.is-done td { color: var(--ink-3); }
.tasks-flow-act { text-align: right; }
.tasks-flow-start { display: inline; margin: 0; }
@media (max-width: 720px) {
  .tasks-flow-chips { margin: -4px 0 10px; }
  .tasks-flow { overflow-x: visible; border: 0; background: transparent; border-radius: 0; }
  .tasks-flow-t, .tasks-flow-t tbody { display: block; width: 100%; }
  .tasks-flow-t thead { display: none; }
  .tasks-flow-t tr.tasks-flow-r { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 12px 14px; margin: 0 0 10px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); }
  .tasks-flow-t tr.tasks-flow-r:last-child { margin-bottom: 0; }
  .tasks-flow-t tr.tasks-flow-r:hover td { background: transparent; }
  .tasks-flow-t tr.tasks-flow-r.peeked { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
  .tasks-flow-t tr.tasks-flow-r.peeked td, .tasks-flow-t tr.tasks-flow-r.peeked td:first-child { background: transparent; box-shadow: none; }
  .tasks-flow-t td { display: inline-flex; align-items: center; padding: 0; border: 0; white-space: normal; }
  .tasks-flow-t td.is-empty { display: none; }
  .tasks-flow-t td.tasks-flow-id { order: 1; }
  .tasks-flow-t td.tasks-flow-stage { order: 2; }
  .tasks-flow-t td.tasks-flow-age { order: 3; margin-left: auto; }
  .tasks-flow-t td.tasks-flow-title { order: 4; display: block; flex: 1 0 100%; min-width: 0; font-size: var(--fs-m); line-height: 1.35; margin: 2px 0; }
  .tasks-flow-t td.tasks-flow-agent { order: 5; font-size: var(--fs-xs); color: var(--ink-2); }
  .tasks-flow-t td.tasks-flow-pr { order: 6; font-size: var(--fs-xs); }
  .tasks-flow-t td.tasks-flow-repo { order: 7; font-size: var(--fs-xs); }
  .tasks-flow-t td.tasks-flow-act { order: 8; margin-left: auto; text-align: right; }
}
`;
