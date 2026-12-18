/**
 * Tasks (`tasks`) views: the lists (/tasks), initiatives (/tasks/initiatives), decisions
 * (/tasks/decisions), audit (/tasks/audit), one record (/tasks/T-42), the weekly review, Today's
 * card and the dock. Every value goes through `html`; links a person typed go through safeUrl.
 * Each one-click button is a Confirm of its write kind: one click unless set to ask twice.
 */
import { html } from "hono/html";
import { Ago, BulkBar, Card, type Child, Confirm, ConfirmSubmit, Empty, Grid2, type Html, Item, KeyValues, List, markdown, Notice, PageHeader, Panel, Pick, Pill, safeUrl, Tabs, type Tone } from "dovre/pack.ts";
import { type Filter, type Lists, overdue, whenOf } from "./lists.ts";
import { KIND_LABEL, KIND_PREFIX, KINDS, PRIORITIES, type RecordKind, SEVERITIES, STATUSES } from "./parse.ts";
import { RUN_LABEL, type RunState } from "./start.ts";
import { type Activity, givenBy, label, META_KEYS, RELATIONS, type RelationKind, shortName, type Task, type TaskLink, type TaskRelation, type TaskRun } from "./store.ts";

export const taskHref = (id: number, kind: RecordKind = "task") => `/tasks/${label(id, kind)}`;

/** Where the task's forms go back to: one of this pack's pages, else the lists. */
export function backOf(v: unknown): string {
  const s = String(v ?? "");
  return /^\/tasks(?:[/?][\w\-./?=&%+:]*)?$/.test(s) && !s.includes("..") && !s.startsWith("//") ? s.slice(0, 300) : "/tasks";
}

const STATUS_WORD: Record<string, string> = { inbox: "Inbox", next: "Next", doing: "Doing", waiting: "Waiting", done: "Done", dropped: "Dropped" };
const REL_WORD: Record<RelationKind, string> = { blocks: "blocks", governs: "governs", supersedes: "supersedes", remediates: "remediates" };
const KIND_TONE: Record<RecordKind, Tone> = { task: "neutral", bug: "bad", pm: "accent", adr: "accent", decision: "neutral", audit: "warn" };

/** Who as a person reads it: "you", or a name. */
const whoText = (who: string, viewer: string) => (who === viewer ? "you" : shortName(who) || "someone");

export type View = { today: string; viewer: string; /** Hosted: a team may share this cockpit, so tasks can be private. */ team: boolean; blocked?: ReadonlySet<number>; /** Agents' runs going or handed back, by task (0.8.0). */ runs?: ReadonlyMap<number, RunState> };

// ── A task's row ──

function dueBit(t: Task, today: string): Child {
  if (!t.due) return "";
  const late = overdue(t, today);
  const tone = late ? "bad" : t.due === today ? "warn" : "neutral";
  return Pill({ tone, children: `${late ? "overdue " : "due "}${whenOf(t.due, today)}`, title: t.due });
}

function reviewBit(t: Task, today: string): Child {
  if (!t.reviewOn) return "";
  const due = t.reviewOn <= today;
  return Pill({ tone: due ? "warn" : "neutral", children: `${due ? "review due " : "review "}${whenOf(t.reviewOn, today)}`, title: t.reviewOn });
}

function metaOf(t: Task, v: View): Child {
  const bits: Child[] = [html`<span class="tasks-id">${label(t.id, t.kind)}</span>`];
  if (t.repo) bits.push(html`<span class="tasks-repo">${t.repo}</span>`);
  if (t.area) bits.push(html`<a class="tasks-area" href="/tasks?area=${encodeURIComponent(t.area)}">#${t.area}</a>`);
  if (t.assignee) bits.push(`@${shortName(t.assignee)}${givenBy(t) ? ` from ${whoText(givenBy(t), v.viewer)}` : ""}`);
  if (t.scheduled && t.status !== "done") bits.push(`do ${whenOf(t.scheduled, v.today)}`);
  if (t.status === "waiting" && t.waitingOn) bits.push(`waiting on ${t.waitingOn}`);
  if (t.private) bits.push("private");
  if (t.notes) bits.push("notes");
  return html`<span class="tasks-meta">${bits.map((b, i) => html`${i ? " · " : ""}${b}`)}</span>`;
}

/** One-click buttons on a row: done, start, snooze. */
function rowActs(t: Task, back: string, o: { compact?: boolean } = {}): Html {
  const go = (op: string, lbl: string, q: string) => Confirm({ action: `${taskHref(t.id, t.kind)}/do`, fields: { op, back }, label: lbl, question: q, kind: "tasks.status" });
  if (t.status === "done" || t.status === "dropped") return html`<span class="tasks-acts">${go("reopen", "Reopen", "Open it again?")}</span>`;
  return html`<span class="tasks-acts">${go("done", "Done", `Mark ${label(t.id, t.kind)} done?`)}${
    o.compact ? "" : html`${t.status === "doing" ? "" : go("start", "Start", `Start ${label(t.id, t.kind)}?`)}${go("snooze", "+1d", "Do it tomorrow?")}${go("week", "Next wk", "Do it next week?")}`
  }</span>`;
}

const BULK = "tasks-bulk";
/** A row's tickbox for the review's bulk buttons. */
const pickOf = (t: Task) => Pick({ form: BULK, value: String(t.id), label: `Pick ${label(t.id, t.kind)}` });

/** An agent's run on a row: starting, working, handed back (with its PR), done. */
function runPill(r: RunState | undefined): Child {
  if (!r) return "";
  return Pill({ tone: r.status === "handed-off" ? "warn" : r.status === "done" ? "ok" : "accent", children: r.pr ? html`<a href="${safeUrl(r.pr)}" target="_blank" rel="noopener noreferrer">${RUN_LABEL[r.status]} · PR</a>` : RUN_LABEL[r.status], title: r.repo ? `${RUN_LABEL[r.status]} in ${r.repo}` : RUN_LABEL[r.status] });
}

export function taskRow(t: Task, v: View, back: string, o: { compact?: boolean; pick?: boolean } = {}): Html {
  const blocked = v.blocked?.has(t.id);
  const sev = t.meta.severity;
  const pills = html`${t.kind !== "task" ? Pill({ tone: KIND_TONE[t.kind], children: KIND_PREFIX[t.kind] }) : ""}${blocked ? Pill({ tone: "bad", children: "blocked" }) : ""}${sev ? Pill({ tone: sev === "critical" || sev === "high" ? "bad" : "neutral", children: sev }) : ""}${runPill(v.runs?.get(t.id)) || (t.status === "doing" ? Pill({ tone: "accent", children: "doing" }) : "")}${t.priority === "high" ? Pill({ tone: "neutral", children: "!high" }) : ""}${dueBit(t, v.today)}${reviewBit(t, v.today)}`;
  return Item({
    id: `task-${t.id}`,
    ...(o.pick ? { lead: pickOf(t) } : {}),
    quiet: t.priority === "low" || t.status === "done" || t.status === "dropped",
    title: html`<a class="name" href="${taskHref(t.id, t.kind)}">${t.title}</a>`,
    line: metaOf(t, v),
    trail: html`${pills}${rowActs(t, back, o)}`,
  });
}

const rows = (ts: Task[], v: View, back: string) => List(ts.map((t) => taskRow(t, v, back)));

// ── Quick-add ──

export function quickAdd(o: { action: string; back: string; team: boolean; value?: string; placeholder?: string; dock?: boolean }): Html {
  return html`<form method="post" action="${o.action}" class="tasks-add" autocomplete="off">
<input type="hidden" name="back" value="${o.back}">
<div class="tasks-add-line"><input type="text" name="q" value="${o.value ?? ""}" maxlength="500" required aria-label="A new task" placeholder="${o.placeholder ?? "fix mail retries tomorrow !high #skribb @maria due fri"}" data-tasks-q${o.dock ? "" : " id=\"tasks-q\""}><button type="submit" class="primary">Add</button></div>
<p class="tasks-preview t3 sm" data-tasks-preview aria-live="polite">${o.dock ? "" : html`bug: · pm: · adr: · dec: · audit: · #area · !high or !low · @person · due fri · review 2027-03-01 · waiting: first`}</p>
${o.team ? html`<label class="check sm"><input type="checkbox" name="private" value="1"> Only I see it</label>` : ""}
</form>`;
}

// ── Tabs & errors ──

export const pageTabs = (at: "flow" | "lists" | "initiatives" | "bugs" | "decisions" | "audit" | "review") =>
  Tabs({
    label: "Tasks",
    items: [
      { href: "/tasks/flow", label: "Flow", current: at === "flow" },
      { href: "/tasks", label: "Focus", current: at === "lists" },
      { href: "/tasks/initiatives", label: "Initiatives", current: at === "initiatives" },
      { href: "/tasks?kind=bug", label: "Bugs", current: at === "bugs" },
      { href: "/tasks/decisions", label: "Decisions", current: at === "decisions" },
      { href: "/tasks/audit", label: "Audit", current: at === "audit" },
      { href: "/tasks/review", label: "Review", current: at === "review" },
    ],
  });

const ERRORS: Record<string, string> = {
  title: "A task needs a title: what's left after the kind prefix, #area, !priority, @person and dates.",
  gone: "That record isn't here (or isn't yours to see).",
  link: "That isn't a link it knows: owner/repo#12, an http(s) URL, signal:id or a path here (/prs).",
  relation: "Pick a valid relation and another visible record id (e.g. T-42, BUG-5, ADR-3).",
  comment: "A comment needs some text.",
  pick: "Tick the tasks first, then press what to do with them.",
  rex: "Could not focus the task's Rex pane right now.",
  "start-repo": "Give the repo the agent works in, as owner/name.",
  "start-private": "A private task stays yours: an agent can't claim it. Share it first (untick Only I see it).",
  "start-closed": "That task is closed: open it again to start an agent on it.",
  "start-going": "An agent is already on it: wait for its handoff, or look at its run.",
  "start-off": "Agents aren't on here, so there's nothing to start.",
};
export const errorOf = (code: unknown) => (typeof code === "string" && code in ERRORS ? ERRORS[code] : undefined);

// ── /tasks ──

export type ListsModel = View & {
  lists: Lists; filter: Filter; areas: string[]; people: string[]; back: string; error?: string;
  /** My list's items not copied here yet. */
  fromTodo?: number;
  /** Hurven rows not copied here yet. */
  fromHurven?: number;
  /** Other packs' proposals for My list (the "todo.proposals" slot), already guarded by core. */
  proposals?: Child[];
  /** Open items currently blocked by another open item. */
  blockedItems?: Task[];
};

function fromTodoNote(n: number): Html | "" {
  if (!n) return "";
  return Notice({
    tone: "neutral",
    children: html`<span class="tasks-import">Tasks takes My list's place, and My list has ${n} item${n === 1 ? "" : "s"} that aren't tasks yet. ${Confirm({ action: "/tasks/import", label: "Copy them here", question: `Copy ${n} item${n === 1 ? "" : "s"} from My list? My list keeps them.`, kind: "tasks.import" })}</span>`,
  });
}

function fromHurvenNote(n: number): Html | "" {
  if (!n) return "";
  return Notice({
    tone: "neutral",
    children: html`<span class="tasks-import">Hurven has ${n} item${n === 1 ? "" : "s"} not imported into Tasks yet. ${Confirm({ action: "/tasks/import-hurven", label: "Import Hurven tasks", question: `Copy ${n} item${n === 1 ? "" : "s"} from Hurven into Tasks?`, kind: "tasks.import" })}</span>`,
  });
}

function filterHref(f: Filter): string {
  const q = new URLSearchParams();
  if (f.kind) q.set("kind", f.kind);
  if (f.area) q.set("area", f.area);
  if (f.who) q.set("who", f.who);
  const s = q.toString();
  return `/tasks${s ? `?${s}` : ""}`;
}

export function listsPage(m: ListsModel): Html {
  const kindTabs = Tabs({
    label: "Kind",
    items: [
      { href: filterHref({ ...m.filter, kind: undefined }), label: "All", current: !m.filter.kind },
      ...KINDS.map((k) => ({ href: filterHref({ ...m.filter, kind: k }), label: KIND_LABEL[k], current: m.filter.kind === k })),
    ],
  });
  const areaTabs = m.areas.length
    ? Tabs({ label: "Area", items: [{ href: filterHref({ ...m.filter, area: undefined }), label: "All areas", current: !m.filter.area }, ...m.areas.map((a) => ({ href: filterHref({ ...m.filter, area: a }), label: `#${a}`, current: m.filter.area === a }))] })
    : "";
  const whoTabs =
    m.people.length > 1
      ? Tabs({
          label: "Person",
          items: [
            { href: filterHref({ ...m.filter, who: undefined }), label: "Everyone", current: !m.filter.who },
            { href: filterHref({ ...m.filter, who: "mine" }), label: "Mine", current: m.filter.who === "mine" },
            ...m.people.filter((p) => p !== m.viewer).map((p) => ({ href: filterHref({ ...m.filter, who: p }), label: shortName(p), current: m.filter.who === p })),
          ],
        })
      : "";
  const l = m.lists;
  const blockedList = m.blockedItems ?? [];
  const section = (title: string, ts: Task[], empty?: string) =>
    ts.length || empty ? Panel({ title, meta: String(ts.length), flush: true, children: ts.length ? rows(ts, m, m.back) : html`<p class="t3 tasks-none">${empty}</p>` }) : "";
  const open = l.now.length + l.next.length + l.waiting.length + l.inbox.length + l.later.length;
  const at = m.filter.kind === "bug" ? "bugs" : "lists";
  return html`${PageHeader({
    title: m.filter.kind === "bug" ? "Bugs" : "Work",
    sub: `${l.now.length} now · ${blockedList.length} blocked · ${l.inbox.length} inbox · ${open} open`,
    tabs: pageTabs(at),
    actions: html`<span class="tasks-export"><a class="btn sm ghost" href="/tasks/export?format=md">Export MD</a><a class="btn sm ghost" href="/tasks/export?format=json">JSON</a></span>`,
  })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
${fromTodoNote(m.fromTodo ?? 0)}
${fromHurvenNote(m.fromHurven ?? 0)}
${quickAdd({ action: "/tasks", back: m.back, team: m.team, placeholder: m.filter.kind === "bug" ? "bug: fix webhook retry panic !high #skribb" : undefined })}
${m.proposals?.length ? html`<details class="tasks-proposals"><summary>Proposed for My list (${m.proposals.length})</summary><p class="t3 sm">Added, they become tasks here.</p>${m.proposals}</details>` : ""}
<div class="tasks-filters">${kindTabs}${areaTabs}${whoTabs}</div>
<div data-live id="tasks" data-peek>
${open ? "" : Empty({ title: "Nothing open", children: html`<p class="t2">Add a task, bug, initiative, ADR, decision, or audit above.</p>` })}
${blockedList.length ? section("Blocked", blockedList) : ""}
${section("Now", l.now, open ? "Nothing for today." : undefined)}
${section("Next", l.next)}
${section("Waiting", l.waiting)}
${section("Inbox", l.inbox)}
${section("Later", l.later)}
${l.done.length ? html`<details class="tasks-done"><summary>Done this week (${l.done.length})</summary>${List(l.done.map((t) => taskRow(t, m, m.back, { compact: true })))}</details>` : ""}
</div>`;
}

// ── /tasks/initiatives, /tasks/decisions, /tasks/audit ──

export type InitiativeRow = { item: Task; total: number; done: number; doing: number; blocked: number };

export function initiativesPage(m: View & { initiatives: InitiativeRow[]; error?: string }): Html {
  const active = m.initiatives.filter((r) => r.item.status !== "done" && r.item.status !== "dropped");
  const closed = m.initiatives.filter((r) => r.item.status === "done" || r.item.status === "dropped");
  const itemRow = (r: InitiativeRow) =>
    Item({
      id: `task-${r.item.id}`,
      title: html`<a href="${taskHref(r.item.id, r.item.kind)}">${r.item.title}</a>`,
      line: html`${metaOf(r.item, m)} · ${r.done}/${r.total} steps done${r.doing ? ` · ${r.doing} doing` : ""}${r.blocked ? ` · ${r.blocked} blocked` : ""}${r.item.meta.window ? ` · ${r.item.meta.window}` : ""}`,
      trail: html`${Pill({ tone: "accent", children: STATUS_WORD[r.item.status] ?? r.item.status })}${rowActs(r.item, "/tasks/initiatives", { compact: true })}`,
    });
  return html`${PageHeader({ title: "Initiatives", sub: `${active.length} active bets · ongoing PM work across your apps`, tabs: pageTabs("initiatives") })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
${quickAdd({ action: "/tasks", back: "/tasks/initiatives", team: m.team, placeholder: "pm: Unify tasks & workflows #dovre !high" })}
<div data-live id="tasks">
${Panel({ title: "Active initiatives", meta: String(active.length), flush: true, children: active.length ? List(active.map(itemRow)) : html`<p class="t3 tasks-none">No active initiatives yet. Prefix with <code>pm:</code> to add one.</p>` })}
${closed.length ? html`<details class="tasks-done"><summary>Shipped / closed (${closed.length})</summary>${List(closed.map(itemRow))}</details>` : ""}
</div>`;
}

export function decisionsPage(m: View & { open: Task[]; settled: Task[]; due: Task[]; error?: string }): Html {
  return html`${PageHeader({
    title: "Decisions & ADRs",
    sub: `${m.open.length} open/proposed · ${m.due.length} due for review · ${m.settled.length} settled`,
    tabs: pageTabs("decisions"),
    actions: html`<span class="tasks-export"><a class="btn sm ghost" href="/tasks/export?kind=adr&format=md">ADRs MD</a><a class="btn sm ghost" href="/tasks/export?kind=decision&format=md">Decisions MD</a></span>`,
  })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
${quickAdd({ action: "/tasks", back: "/tasks/decisions", team: m.team, placeholder: "adr: single D1 per tenant #skribb · or dec: pricing tiers review 2027-03-01" })}
<div data-live id="tasks">
${m.due.length ? Panel({ title: "Due for review", meta: String(m.due.length), flush: true, children: rows(m.due, m, "/tasks/decisions") }) : ""}
${Panel({ title: "Open & proposed", meta: String(m.open.length), flush: true, children: m.open.length ? rows(m.open, m, "/tasks/decisions") : html`<p class="t3 tasks-none">No open ADRs or business decisions.</p>` })}
${m.settled.length ? html`<details class="tasks-done" open><summary>Settled / accepted (${m.settled.length})</summary>${List(m.settled.map((t) => taskRow(t, m, "/tasks/decisions", { compact: true })))}</details>` : ""}
</div>`;
}

export function auditPage(m: View & { open: Task[]; closed: Task[]; due: Task[]; error?: string }): Html {
  return html`${PageHeader({
    title: "Audits",
    sub: `${m.open.length} open findings · ${m.due.length} due for re-audit`,
    tabs: pageTabs("audit"),
    actions: html`<span class="tasks-export"><a class="btn sm ghost" href="/tasks/export?kind=audit&format=md">Export MD</a><a class="btn sm ghost" href="/tasks/export?kind=audit&format=json">JSON</a></span>`,
  })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
${quickAdd({ action: "/tasks", back: "/tasks/audit", team: m.team, placeholder: "audit: verify webhook signatures on every tenant !high #skribb" })}
<div data-live id="tasks">
${m.due.length ? Panel({ title: "Due for re-audit", meta: String(m.due.length), flush: true, children: rows(m.due, m, "/tasks/audit") }) : ""}
${Panel({ title: "Open findings", meta: String(m.open.length), flush: true, children: m.open.length ? rows(m.open, m, "/tasks/audit") : html`<p class="t3 tasks-none">No open audit items.</p>` })}
${m.closed.length ? html`<details class="tasks-done"><summary>Verified / accepted risk (${m.closed.length})</summary>${List(m.closed.map((t) => taskRow(t, m, "/tasks/audit", { compact: true })))}</details>` : ""}
</div>`;
}

// ── /tasks/review ──

export type ReviewModel = View & { inbox: Task[]; stale: Task[]; overdue: Task[]; done: Task[]; dueReview?: Task[]; error?: string };

function triageActs(t: Task): Html {
  const back = "/tasks/review";
  const go = (op: string, lbl: string, q: string) => Confirm({ action: `${taskHref(t.id, t.kind)}/do`, fields: { op, back }, label: lbl, question: q, kind: "tasks.status" });
  return html`<span class="tasks-acts">${go("next", "Next", "Put it on Next?")}${go("start", "Start", "Start it?")}${go("week", "Next wk", "Do it next week?")}${go("drop", "Drop", "Drop it?")}</span>`;
}

export function reviewPage(m: ReviewModel): Html {
  const back = "/tasks/review";
  const panel = (title: string, ts: Task[], empty: string, acts?: (t: Task) => Html) =>
    Panel({
      title,
      meta: String(ts.length),
      flush: true,
      children: ts.length
        ? List(ts.map((t) => (acts ? Item({ id: `task-${t.id}`, lead: pickOf(t), title: html`<a href="${taskHref(t.id, t.kind)}">${t.title}</a>`, line: metaOf(t, m), trail: html`${dueBit(t, m.today)}${acts(t)}` }) : taskRow(t, m, back, { pick: true }))))
        : html`<p class="t3 tasks-none">${empty}</p>`,
    });
  const n = m.inbox.length + m.stale.length + m.overdue.length;
  const dueRev = m.dueReview ?? [];
  const press = (value: string, lbl: string, question: string) => ({ name: "op", value, label: lbl, question, kind: "tasks.status" });
  return html`${PageHeader({ title: "Weekly review", sub: "Empty the inbox, chase what's waiting, revisit due decisions/audits, settle what's late.", tabs: pageTabs("review") })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
${n ? BulkBar({ id: BULK, action: "/tasks/bulk", label: "The ticked ones (x ticks a row):", fields: { back }, buttons: [press("next", "Next", "Put the ticked tasks on Next?"), press("week", "Next wk", "Do the ticked tasks next week?"), press("done", "Done", "Mark the ticked tasks done?"), press("drop", "Drop", "Drop the ticked tasks?")] }) : ""}
<div data-live id="tasks">
${dueRev.length ? panel("Decisions & audits due for review", dueRev, "") : ""}
${panel("Inbox to triage", m.inbox, "The inbox is empty.", triageActs)}
${panel("Waiting a week or more", m.stale, "Nothing has waited a week.")}
${panel("Overdue", m.overdue, "Nothing is overdue.")}
${Panel({ title: "Done this week", meta: String(m.done.length), flush: true, children: m.done.length ? List(m.done.map((t) => taskRow(t, m, back, { compact: true }))) : html`<p class="t3 tasks-none">Nothing done yet this week.</p>` })}
</div>`;
}

// ── /tasks/T-42 ──

export type ResolvedRelation = { rel: TaskRelation; dir: "out" | "in"; other: Task };

export type DetailModel = View & {
  task: Task;
  activity: Activity[];
  error?: string;
  /** Where a link of kind "issue" points (the forge's host). */
  forgeHost: string;
  parentTask?: Task;
  children?: Task[];
  relations?: ResolvedRelation[];
  run?: TaskRun;
  detailActions?: Child[];
  canRex?: boolean;
  /** The agent's run on it, as data (0.8.0). */
  runState?: RunState;
  /** The agents pack is on, so Start agent can open New agent. */
  canStart?: boolean;
};

export function linkHref(l: TaskLink, forgeHost: string): string {
  if (l.kind === "issue") {
    const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(l.ref);
    return m ? safeUrl(`https://${forgeHost}/${m[1]}/${m[2]}/issues/${m[3]}`) : "#";
  }
  if (l.kind === "page") return /^\/(?![/\\])/.test(l.ref) ? l.ref : "#";
  if (l.kind === "url") return safeUrl(l.ref);
  return "#";
}

const option = (value: string, text: string, on: boolean) => html`<option value="${value}"${on ? " selected" : ""}>${text}</option>`;

const META_LABELS: Record<(typeof META_KEYS)[number], string> = {
  acceptance: "Acceptance criteria",
  severity: "Severity",
  repro: "Repro steps",
  component: "Component",
  goal: "Goal",
  window: "Target window",
  context: "Context",
  decision: "Decision",
  consequences: "Consequences",
  options: "Options",
  rationale: "Rationale",
  decider: "Decider",
  scope: "Audit scope",
  evidence: "Evidence / verification",
  state: "Outcome state",
};

function metaPanel(t: Task): Html | "" {
  const rowsKv: [Child, Child][] = [];
  for (const k of META_KEYS) {
    if (t.meta[k]) rowsKv.push([META_LABELS[k], t.meta[k]!]);
  }
  if (!rowsKv.length) return "";
  return Panel({ title: "Specifics", children: html`<div class="tasks-struct">${KeyValues(rowsKv)}</div>` });
}

function editForm(m: DetailModel): Html {
  const t = m.task;
  const field = (name: string, lbl: string, value: string, extra: Child = "") => html`<label class="field"><span class="label">${lbl}</span><input type="text" name="${name}" value="${value}" maxlength="200"${extra}></label>`;
  const dateField = (name: string, lbl: string, value: string | null) => html`<label class="field"><span class="label">${lbl}</span><input type="date" name="${name}" value="${value ?? ""}"></label>`;
  const metaInput = (key: (typeof META_KEYS)[number]) => html`<label class="field"><span class="label">${META_LABELS[key]}</span><textarea name="meta_${key}" rows="2" maxlength="2000">${t.meta[key] ?? ""}</textarea></label>`;
  return html`<form method="post" action="${taskHref(t.id, t.kind)}/edit" class="tasks-edit">
<label class="field"><span class="label">Title</span><input type="text" name="title" value="${t.title}" maxlength="200" required></label>
<div class="fields">
<label class="field"><span class="label">Kind</span><select name="kind">${KINDS.map((k) => option(k, KIND_LABEL[k], k === t.kind))}</select></label>
<label class="field"><span class="label">Status</span><select name="status">${STATUSES.map((s) => option(s, STATUS_WORD[s]!, s === t.status))}</select></label>
<label class="field"><span class="label">Priority</span><select name="priority">${PRIORITIES.map((p) => option(p, p, p === t.priority))}</select></label>
</div>
<div class="fields">
${field("area", "Area", t.area)}
${field("repo", "Repo (owner/name)", t.repo)}
${field("parent", "Parent ID (e.g. PM-1)", t.parent ? String(t.parent) : "")}
</div>
<div class="fields">
${dateField("scheduled", "Do on", t.scheduled)}
${dateField("due", "Due", t.due)}
${dateField("review_on", "Review on", t.reviewOn)}
</div>
<div class="fields">
${field("assignee", "Assignee", t.assignee)}
${field("waiting_on", "Waiting on", t.waitingOn)}
${t.kind === "bug" || t.kind === "audit" ? html`<label class="field"><span class="label">Severity</span><select name="meta_severity">${option("", "–", !t.meta.severity)}${SEVERITIES.map((s) => option(s, s, t.meta.severity === s))}</select></label>` : ""}
</div>
${t.kind === "task" || t.kind === "bug" ? metaInput("acceptance") : ""}
${t.kind === "bug" ? metaInput("repro") : ""}
${t.kind === "pm" ? html`${metaInput("goal")}${field("meta_window", "Target window", t.meta.window ?? "")}` : ""}
${t.kind === "adr" ? html`${metaInput("context")}${metaInput("decision")}${metaInput("consequences")}` : ""}
${t.kind === "decision" ? html`${metaInput("options")}${metaInput("decision")}${metaInput("rationale")}` : ""}
${t.kind === "audit" ? html`${metaInput("scope")}${metaInput("evidence")}` : ""}
<label class="field"><span class="label">Notes (Markdown)</span><textarea name="notes" rows="8" maxlength="20000">\n${t.notes}</textarea></label>
${m.team && t.createdBy === m.viewer ? html`<label class="check sm"><input type="checkbox" name="private" value="1"${t.private ? " checked" : ""}> Only I see it</label>` : ""}
<input type="hidden" name="edit" value="1">
<div class="buttons">${ConfirmSubmit({ label: "Save", question: `Save ${label(t.id, t.kind)}?`, kind: "tasks.edit", primary: true })}</div>
</form>`;
}

function relationsPanel(m: DetailModel): Html {
  const t = m.task;
  const rels = m.relations ?? [];
  const items = rels.map(({ rel, dir, other }) => {
    const verb = dir === "out" ? REL_WORD[rel.rel] : rel.rel === "blocks" ? "blocked by" : rel.rel === "governs" ? "governed by" : rel.rel === "supersedes" ? "superseded by" : "remediated by";
    return Item({
      title: html`<a href="${taskHref(other.id, other.kind)}">${label(other.id, other.kind)} · ${other.title}</a>`,
      line: `${verb} · ${STATUS_WORD[other.status] ?? other.status}`,
      trail: Confirm({
        action: `${taskHref(t.id, t.kind)}/relations`,
        fields: { op: "remove", src: String(rel.srcId), dst: String(rel.dstId), rel: rel.rel },
        label: "Unlink",
        question: "Remove this relation?",
        kind: "tasks.relation",
      }),
    });
  });
  return Panel({
    title: "Relations & blockers",
    meta: String(rels.length),
    children: html`${items.length ? List(items) : ""}<form method="post" action="${taskHref(t.id, t.kind)}/relations" class="tasks-link-add fields">
<input type="hidden" name="op" value="add">
<label class="field"><span class="label">Relation</span><select name="rel">${RELATIONS.map((r) => option(r, REL_WORD[r], r === "blocks"))}</select></label>
<label class="field"><span class="label">Target ID</span><input type="text" name="target" maxlength="24" placeholder="T-42, BUG-3, ADR-1" required></label>
<div class="buttons">${ConfirmSubmit({ label: "Link", question: "Add this relation?", kind: "tasks.relation" })}</div>
</form>`,
  });
}

/**
 * Start agent (0.8.0) as one fragment of kit parts, for this page or any board: a POST to the
 * task's own route, the repo it runs in, and a Confirm of `tasks.start`. Empty when it can't start.
 */
export function startAgentForm(t: Task, o: { canStart?: boolean; run?: RunState }): Html | "" {
  if (!o.canStart || t.private || t.status === "done" || t.status === "dropped") return "";
  if (o.run && (o.run.status === "running" || o.run.status === "starting")) return "";
  return html`<form method="post" action="${taskHref(t.id, t.kind)}/start" class="tasks-start">
<label class="field"><span class="label">Repo</span><input type="text" name="repo" value="${t.repo}" maxlength="160" placeholder="owner/name" required></label>
<div class="buttons">${ConfirmSubmit({ label: o.run ? "Start another agent" : "Start agent", question: `Start an agent on ${label(t.id, t.kind)}? It opens New agent with the task's prompt, where you pick the harness and where it runs.`, kind: "tasks.start", primary: true, cmd: `${o.run ? "Start another agent" : "Start agent"}: ${label(t.id, t.kind)}` })}</div>
<p class="hint t3">The agent claims the task, works in a checkout of the repo, and hands back with its PR.</p>
</form>`;
}

/** The run's state as rows: where it stands, its run page, its PR. */
function runRows(r: RunState): [Child, Child][] {
  const kv: [Child, Child][] = [["Agent", html`${Pill({ tone: r.status === "handed-off" ? "warn" : r.status === "done" ? "ok" : "accent", children: RUN_LABEL[r.status] })} ${Ago(r.at)}`]];
  if (r.href) kv.push(["Run", html`<a href="${safeUrl(r.href)}">Open the session</a>`]);
  if (r.pr) kv.push(["Pull request", html`<a href="${safeUrl(r.pr)}" target="_blank" rel="noopener noreferrer">${r.pr.replace(/^https:\/\/[^/]+\//, "")}</a>`]);
  return kv;
}

function executionPanel(m: DetailModel): Html | "" {
  const run = m.run;
  const slots = m.detailActions ?? [];
  const start = startAgentForm(m.task, { canStart: m.canStart, run: m.runState });
  if (!run && !slots.length && !start) return "";
  const kv: [Child, Child][] = m.runState ? runRows(m.runState) : [];
  if (run?.repo) kv.push(["Repo", run.repo]);
  if (run?.issueNumber) kv.push(["Issue", `#${run.issueNumber}`]);
  if (run?.branch) kv.push(["Branch", run.branch]);
  if (run?.worktree) kv.push(["Worktree", run.worktree]);
  if (run?.agent) kv.push(["Harness", run.agent]);
  if (run?.pane) kv.push(["Rex pane", run.pane]);
  if (run?.claimedBy) kv.push(["Claimed by", run.claimedBy]);
  const rexBtn = run?.pane && run.repo && m.canRex
    ? Confirm({ action: `${taskHref(m.task.id, m.task.kind)}/rex/resume`, label: "Resume in Rex", question: "Focus this task's pane in Rex?", kind: "tasks.rex" })
    : "";
  return Panel({
    title: "Agent",
    children: html`${kv.length ? KeyValues(kv) : ""}${rexBtn ? html`<div class="buttons">${rexBtn}</div>` : ""}${start}${slots}`,
  });
}

function linksPanel(m: DetailModel): Html {
  const t = m.task;
  const items = t.links.map((l, i) => {
    const href = linkHref(l, m.forgeHost);
    const text = l.label || (l.kind === "signal" ? `signal ${l.ref}` : l.ref);
    return Item({
      title: href === "#" ? text : html`<a href="${href}"${/^https?:/i.test(href) ? html` target="_blank" rel="noopener noreferrer"` : ""}>${text}</a>`,
      line: l.label ? `${l.kind} · ${l.ref}` : l.kind,
      trail: Confirm({ action: `${taskHref(t.id, t.kind)}/links`, fields: { op: "remove", i: String(i) }, label: "Remove", question: "Remove this link?", kind: "tasks.edit" }),
    });
  });
  return Panel({
    title: "Links",
    meta: String(t.links.length),
    children: html`${items.length ? List(items) : ""}<form method="post" action="${taskHref(t.id, t.kind)}/links" class="tasks-link-add fields">
<input type="hidden" name="op" value="add">
<label class="field"><span class="label">Link</span><input type="text" name="ref" maxlength="500" placeholder="owner/repo#12, https://…, signal:id or /prs" required></label>
<label class="field"><span class="label">Label</span><input type="text" name="label" maxlength="120" placeholder="optional"></label>
<div class="buttons">${ConfirmSubmit({ label: "Add link", question: "Add this link?", kind: "tasks.edit" })}</div>
</form>`,
  });
}

function activityPanel(m: DetailModel): Html {
  const items = m.activity.map((a) =>
    Item({
      title: html`<strong>${whoText(a.who, m.viewer)}</strong> ${a.what === "comment" ? "commented" : a.what === "status" ? "changed the status" : a.what}`,
      line: html`${Ago(a.at)}${a.detail ? html` · ${a.detail}` : ""}`,
      more: a.text ? html`<span class="tasks-comment">${a.text}</span>` : "",
    }),
  );
  return Panel({
    title: "Activity",
    meta: String(m.activity.length),
    children: html`<form method="post" action="${taskHref(m.task.id, m.task.kind)}/comment" class="tasks-comment-add" data-ctrl-enter>
<label class="field"><span class="label">Comment</span><textarea name="text" rows="3" maxlength="4000" required></textarea></label>
<div class="buttons">${ConfirmSubmit({ label: "Comment", question: "Add this comment?", kind: "tasks.comment" })}</div>
</form>${items.length ? List(items) : ""}`,
  });
}

export function detailPage(m: DetailModel): Html {
  const t = m.task;
  const facts: [Child, Child][] = [
    ["Kind", KIND_LABEL[t.kind]],
    ["Status", STATUS_WORD[t.status] ?? t.status],
    ["Made by", whoText(t.createdBy, m.viewer)],
    ["Made", Ago(t.createdAt)],
  ];
  if (t.repo) facts.push(["Repo", t.repo]);
  if (t.reviewOn) facts.push(["Review on", t.reviewOn]);
  if (t.doneAt) facts.push([t.status === "dropped" ? "Dropped" : "Done", Ago(t.doneAt)]);
  const crumbs: { href?: string; label: string }[] = [{ href: "/tasks", label: "Tasks" }];
  if (m.parentTask) crumbs.push({ href: taskHref(m.parentTask.id, m.parentTask.kind), label: `${label(m.parentTask.id, m.parentTask.kind)} ${m.parentTask.title}` });
  crumbs.push({ label: label(t.id, t.kind) });
  const kids = m.children ?? [];
  return html`${PageHeader({
    title: t.title,
    sub: html`${label(t.id, t.kind)}${t.repo ? ` · ${t.repo}` : ""}${t.area ? ` · #${t.area}` : ""}${t.private ? " · private" : ""}`,
    crumbs,
    actions: html`${m.blocked?.has(t.id) ? Pill({ tone: "bad", children: "blocked" }) : ""}${dueBit(t, m.today)}${reviewBit(t, m.today)}${rowActs(t, taskHref(t.id, t.kind))}`,
  })}
${m.error ? Notice({ tone: "warn", children: m.error }) : ""}
<div data-live id="tasks">
${Grid2(html`<div>
${executionPanel(m)}
${metaPanel(t)}
${t.notes.trim() ? Panel({ title: "Notes", children: html`<div class="tasks-notes md">${markdown(t.notes)}</div>` }) : ""}
${kids.length ? Panel({ title: "Steps", meta: `${kids.filter((k) => k.status === "done").length}/${kids.length}`, flush: true, children: rows(kids, m, taskHref(t.id, t.kind)) }) : ""}
<details class="tasks-edit-fold"${m.error ? " open" : ""}><summary>Edit ${label(t.id, t.kind)}</summary>${editForm(m)}</details>
</div>
<div>
${Panel({ title: "About", children: KeyValues(facts) })}
${relationsPanel(m)}
${linksPanel(m)}
${activityPanel(m)}
</div>`)}
</div>`;
}

// ── Today and the dock ──

export function todayCard(o: View & { now: Task[]; inbox: number; overdue: number; blockedCount?: number; dueReview?: number }): Html {
  const top = o.now.slice(0, 7);
  const bits: Child[] = [];
  if (o.overdue) bits.push(html`<span class="tasks-late">${o.overdue} overdue</span>`);
  if (o.blockedCount) bits.push(html`<span class="tasks-late">${o.blockedCount} blocked</span>`);
  if (o.dueReview) bits.push(html`<a href="/tasks/decisions">${o.dueReview} review due</a>`);
  const runs = [...(o.runs?.values() ?? [])];
  const working = runs.filter((r) => r.status === "starting" || r.status === "running").length;
  const back = runs.filter((r) => r.status === "handed-off").length;
  if (working) bits.push(html`<span>${working} with agents</span>`);
  if (back) bits.push(html`<span>${back} handed back</span>`);
  bits.push(html`<a href="/tasks">${o.inbox} in the inbox</a>`);
  return Card({
    id: "tasks-now",
    title: "Tasks",
    meta: html`${bits.map((b, i) => html`${i ? " · " : ""}${b}`)}`,
    children: top.length ? List(top.map((t) => taskRow(t, o, "/tasks", { compact: true }))) : html`<p class="t2">Nothing due, late or doing.</p>`,
    foot: o.now.length > top.length ? html`<a href="/tasks">${o.now.length - top.length} more for now</a>` : "",
  });
}

export function dockView(o: View & { now: Task[]; error?: string }): Html {
  return html`<div class="tasks-dock">${quickAdd({ action: "/tasks/dock", back: "/tasks/dock", team: o.team, dock: true })}
${o.error ? Notice({ tone: "warn", children: o.error }) : ""}
<div data-live id="tasks">${o.now.length ? List(o.now.slice(0, 20).map((t) => taskRow(t, o, "/tasks/dock", { compact: true }))) : html`<p class="t3">Nothing for now.</p>`}</div>
<p class="t3 sm"><a href="/tasks" target="_top">All tasks</a></p></div>`;
}

export const styles = `
.tasks-add { margin: 0 0 14px; }
.tasks-add-line { display: flex; gap: 8px; }
.tasks-add-line input { flex: 1 1 auto; min-width: 0; }
.tasks-preview { margin: 6px 0 0; min-height: 1.4em; }
.tasks-preview .tasks-chip { display: inline-block; margin: 0 6px 0 0; padding: 0 6px; border: 1px solid var(--line); border-radius: var(--r-s); color: var(--ink-2); font-size: var(--fs-xs); }
.tasks-preview .tasks-chip.tasks-chip-title { color: var(--ink); border-color: transparent; padding-left: 0; }
.tasks-filters { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0 0 12px; }
.tasks-meta { color: var(--ink-3); font-size: var(--fs-xs); }
.tasks-id { font-family: var(--mono); }
.tasks-area, .tasks-repo { color: inherit; }
.tasks-acts { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 8px; vertical-align: middle; }
.tasks-acts button, .tasks-acts summary { font-size: var(--fs-xs); padding: 2px 7px; }
.tasks-none { margin: 10px 14px; }
.tasks-start { margin-top: 10px; }
.tasks-done { margin: 8px 0 0; }
.tasks-done > summary { cursor: pointer; color: var(--ink-2); font-size: var(--fs-s); padding: 6px 0; }
.tasks-comment { display: block; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); margin-top: 4px; }
.tasks-notes { overflow-wrap: anywhere; }
.tasks-struct { overflow-wrap: anywhere; }
.tasks-edit textarea, .tasks-comment-add textarea { width: 100%; resize: vertical; }
.tasks-link-add { margin-top: 10px; }
.tasks-late { color: var(--bad); }
.tasks-export { display: inline-flex; gap: 6px; align-items: center; }
.tasks-import form.post, .tasks-import details { margin-left: 8px; }
.tasks-proposals { margin: 0 0 12px; }
.tasks-proposals > summary { cursor: pointer; color: var(--ink-2); font-size: var(--fs-s); }
.tasks-dock .tasks-add { margin-bottom: 8px; }
.tasks-dock .tasks-acts { margin-left: 4px; }
.tasks-edit-fold { margin: 0 0 16px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); padding: 0 18px; }
.tasks-edit-fold > summary { padding: 12px 0; font-weight: 600; color: var(--ink-2); }
.tasks-edit-fold[open] > summary { color: var(--ink); }
.tasks-edit-fold > form { padding: 0 0 12px; }
`;
