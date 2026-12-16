/**
 * Tasks (`tasks`): a task manager of Dovre's own, for one person (a local Dovre) or a team sharing a
 * hosted cockpit. Kept in its own `tasks_*` tables in Dovre's database; no service, no settings.
 *
 * Lists (/tasks: Now, Next, Waiting, Inbox, Later), a task's page (/tasks/T-42: fields, Markdown
 * notes, links, activity and comments), a weekly review with tickboxes for several at once, j and k
 * down and up any list, a quick-add line read as I type, a Today card, a dock, needs for what's
 * overdue, due today or tomorrow, or newly handed to someone (hosted), and Bino: lines about the shared tasks, lookups (list,
 * search, one task) and acts (create, status, schedule, edit, comment) behind the confirm card.
 *
 * It takes My list's place (`replaces: ["todo"]`): while it's on, My list is held off, and what
 * reads My list (Bino, search, New work's "Also put it on My list", Slack's saved messages) reads
 * and adds to Tasks through its `list` share. My list's items come over in one click, once; other
 * packs' proposals for My list (`todo.proposals`) show on /tasks.
 *
 * Who: hosted, each request's verified email (`ctx.viewer()`); locally "" (the one person). A
 * private task is its maker's alone: never in Bino's lines, lookups, needs, the feed, the actions
 * log's detail, or anyone else's lists and search. Lookups don't know who's asking (hosted, they
 * come from Bino's Durable Object), so they never show a private task.
 */
import type { Context } from "hono";
import { type ActKind, type AppEnv, commentAct, Empty, type ListShare, type LookupKind, type Pack, type PackContext, type PackNeed, type PackOrient, type PackTool, type RefRule, safeUrl, statusAct, strictOrigin, within, writeAct } from "dovre/pack.ts";
import { buildTaskContext, exportRecords } from "./context.ts";
import { areasOf, auditsOf, blockedIds, bucketOf, decisionsOf, filtered, initiativesOf, isOpen, late, lineOf, listsOf, nextWeek, peopleOf, reviewDue, reviewOf, whenOf, type Filter } from "./lists.ts";
import { addDays, clean, dateFrom, dayOf, isoDate, isKind, isPriority, isStatus, KIND_LABEL, parseQuick, type RecordKind, STATUSES, type Parsed, type Status } from "./parse.ts";
import { SCRIPT } from "./script.ts";
import {
  type Activity, activityOf, addActivity, addComment, addRelation, allRelations, childrenOf, cleanMeta, createTask, getTask, givenBy, hurvenPendingCount, idOf, importHurven, importTodos, isRelation, label, linkOf, listItemOf, loadKept, MAX_COMMENT, MAX_LINKS, MAX_NOTES, META_KEYS, MIGRATIONS, type NewTask, notImported, type Patch, relationsFor, removeRelation, runOf, searchTasks, shortName, type Task, type TaskMeta, type TaskRelation, updateTask, upsertRun, viewerOf, visibleTo,
} from "./store.ts";
import { auditPage, backOf, decisionsPage, detailPage, dockView, errorOf, initiativesPage, listsPage, type ResolvedRelation, reviewPage, styles, taskHref, todayCard, type View } from "./view.ts";

const ID = "tasks";
/** How long a page waits for the database before drawing what memory has. */
const PAGE_MS = 1000;

/** How long a handover stays among what needs me. */
const GIVEN_MS = 3 * 86400_000;
/** What the review's bulk buttons may do, and to how many at once. */
const BULK_OPS = ["next", "week", "done", "drop"];
const MAX_BULK = 100;

/** The quick-add's reading, as the preview shows it. */
export function previewOf(p: Parsed, today: string): { title: string; bits: string[] } {
  const bits: string[] = [];
  if (p.kind) bits.push(KIND_LABEL[p.kind]);
  if (p.status !== "inbox") bits.push(p.status);
  if (p.priority !== "normal") bits.push(`!${p.priority}`);
  if (p.area) bits.push(`#${p.area}`);
  if (p.assignee) bits.push(`@${p.assignee}`);
  if (p.scheduled) bits.push(`do ${whenOf(p.scheduled, today)}`);
  if (p.due) bits.push(`due ${whenOf(p.due, today)}`);
  if (p.reviewOn) bits.push(`review ${whenOf(p.reviewOn, today)}`);
  if (p.waitingOn) bits.push(`waiting on ${p.waitingOn}`);
  return { title: p.title, bits };
}

/** "me" is whoever's asking: hosted their email, locally nobody in particular (the one person). */
const assigneeOf = (s: string | undefined, viewer: string) => (s === undefined ? undefined : s.toLowerCase() === "me" || s.toLowerCase() === "@me" ? viewer : s);

/** A quick-add line as a new task. */
export function newTaskOf(p: Parsed, viewer: string, o: { private?: boolean } = {}): NewTask {
  return {
    ...(p.kind ? { kind: p.kind } : {}),
    title: p.title,
    status: p.status,
    priority: p.priority,
    area: p.area,
    ...(p.repo ? { repo: p.repo } : {}),
    due: p.due ?? null,
    scheduled: p.scheduled ?? null,
    ...(p.reviewOn ? { reviewOn: p.reviewOn } : {}),
    waitingOn: p.waitingOn,
    assignee: assigneeOf(p.assignee, viewer),
    private: !!o.private,
  };
}

/** What a one-click button does to a task. */
export function opPatch(op: string, t: Task, today: string): Patch | undefined {
  const later = t.status === "doing" || t.status === "inbox" ? { status: "next" as Status } : {};
  switch (op) {
    case "done": return { status: "done" };
    case "start": return { status: "doing" };
    case "next": return { status: "next" };
    case "drop": return { status: "dropped" };
    case "reopen": return { status: "next" };
    case "snooze": return { scheduled: addDays(today, 1), ...later };
    case "week": return { scheduled: nextWeek(today), ...later };
    default: return undefined;
  }
}

async function formOf(c: Context<AppEnv>): Promise<Record<string, string>> {
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v.slice(0, MAX_NOTES + 100);
  return out;
}

const withError = (back: string, code: string) => `${back}${back.includes("?") ? "&" : "?"}e=${code}`;

export function createTasksPack(opts: { now?: () => number } = {}): Pack & { kept(): Task[] } {
  const now = opts.now ?? Date.now;
  let kept: Task[] = [];
  let rels: TaskRelation[] = [];
  const today = (ctx: PackContext) => dayOf(now(), ctx.env.TZ_NAME);
  const reload = async (ctx: PackContext) => {
    const [items, relations] = await Promise.all([loadKept(ctx.db, now()), allRelations(ctx.db).catch(() => [] as TaskRelation[])]);
    kept = items;
    rels = relations;
    return kept;
  };
  /** Fresh from the database within the page's budget, else what memory has. */
  const fresh = async (ctx: PackContext) => {
    const r = await within(PAGE_MS, () => reload(ctx).catch(() => kept));
    return r.ok ? r.value : kept;
  };
  /** Whom this request is for: hosted their email, locally "". */
  const viewer = (ctx: PackContext) => viewerOf(ctx.viewer());
  /** My list, while Tasks takes its place: read only to bring its items over. */
  const myList = (ctx: PackContext): ListShare | undefined => ctx.required("todo", "list");
  const shared = () => kept.filter((t) => !t.private);
  const nowOf = (ts: Task[], day: string) => listsOf(ts, day, now()).now;

  /** After a write: memory again, open pages told. */
  const wrote = async (ctx: PackContext) => {
    await reload(ctx).catch(() => {});
    ctx.publish([ID]);
  };
  /** The action log's line: the title only when everyone may see it. */
  const log = (ctx: PackContext, kind: string, t: Task | undefined, ok: boolean, error?: string) =>
    ctx.logged({ kind, target: t ? label(t.id, t.kind) : "task", ...(t && !t.private ? { detail: t.title.slice(0, 200) } : {}), ok, ...(error ? { error } : {}) });

  /** The task, read again, if this viewer may see it. */
  const findFor = async (ctx: PackContext, raw: unknown, viewer: string) => {
    const id = idOf(raw);
    const t = id ? await getTask(ctx.db, id) : undefined;
    return t && visibleTo(t, viewer) ? t : undefined;
  };

  const viewOf = (ctx: PackContext, viewer: string): View => ({ today: today(ctx), viewer, team: ctx.hosted, blocked: blockedIds(kept, rels) });

  const repoShort = (s: string) => s.split("/").pop()?.toLowerCase() ?? s.toLowerCase();
  const matchesScope = (t: Task, filter: { repo?: string; area?: string; kind?: RecordKind }): boolean => {
    if (filter.kind && t.kind !== filter.kind) return false;
    if (filter.area) {
      const a = filter.area.trim().toLowerCase().replace(/^#/, "");
      if (a && t.area.toLowerCase() !== a) return false;
    }
    if (filter.repo) {
      const full = filter.repo.trim().toLowerCase();
      const short = repoShort(full);
      if (short) {
        if (t.repo.toLowerCase() === full || repoShort(t.repo) === short) return true;
        const hay = `${t.area} ${t.title} ${t.notes} ${t.links.map((l) => `${l.ref} ${l.label ?? ""}`).join(" ")}`.toLowerCase();
        if (t.area.toLowerCase() !== short && !hay.includes(full) && !hay.includes(short)) return false;
      }
    }
    return true;
  };

  const rankedOpen = async (ctx: PackContext, filter: { repo?: string; area?: string; kind?: RecordKind }): Promise<{ day: string; tasks: Task[] }> => {
    await reload(ctx).catch(() => {});
    const day = today(ctx);
    const lists = listsOf(shared(), day, now());
    const ordered = [...lists.now, ...lists.next, ...lists.waiting, ...lists.inbox];
    return { day, tasks: ordered.filter((t) => matchesScope(t, filter)) };
  };

  // ── Bino ──

  const lookups = (ctx: PackContext): LookupKind[] => [
    {
      kind: "list",
      when: "The shared tasks in Dovre's task list, filtered: by status (open, now, inbox, next, doing, waiting, later, done, dropped), area, person, and due (overdue, today, week, or a date). One line each: id, status, area, dates, title.",
      fields: [
        { name: "status", about: "open (default), now, inbox, next, doing, waiting, later, done or dropped", max: 20 },
        { name: "area", about: "an area word, e.g. skribb", max: 40 },
        { name: "person", about: "who it's assigned to or made by: a name or an email", max: 120 },
        { name: "due", about: "overdue, today, week, or a date (due on or before it)", max: 30 },
      ],
      async run(a) {
        await reload(ctx).catch(() => {});
        const day = today(ctx);
        const status = clean(a.status, 20).toLowerCase() || "open";
        const lists = listsOf(shared(), day, now());
        let ts = shared();
        if (status === "open") ts = ts.filter(isOpen);
        else if (status === "now" || status === "later") ts = lists[status];
        else if (isStatus(status)) ts = ts.filter((t) => t.status === status);
        else return `There's no status "${status}": use open, now, inbox, next, doing, waiting, later, done or dropped.`;
        const area = clean(a.area, 40).toLowerCase().replace(/^#/, "");
        const person = clean(a.person, 120).toLowerCase().replace(/^@/, "");
        ts = filtered(ts, "", { area: area || undefined, who: person || undefined });
        const due = clean(a.due, 30).toLowerCase();
        if (due) {
          const until = due === "overdue" ? addDays(day, -1) : due === "today" ? day : due === "week" ? addDays(day, 7) : dateFrom(due, day);
          if (!until) return `"${due}" isn't a due window: use overdue, today, week or a date.`;
          ts = ts.filter((t) => t.due && t.due <= until);
        }
        if (!ts.length) return "No shared tasks match.";
        const lines = ts.slice(0, 60).map((t) => lineOf(t, day));
        return `${ts.length} shared task${ts.length === 1 ? "" : "s"} (today is ${day}):\n${lines.join("\n")}${ts.length > 60 ? `\n… and ${ts.length - 60} more` : ""}`;
      },
    },
    {
      kind: "search",
      when: "Shared tasks whose title or notes have all these words, open ones first (20 at most).",
      fields: [{ name: "q", about: "words to look for", required: true, max: 100 }],
      async run(a) {
        const found = (await searchTasks(ctx.db, a.q ?? "", 40)).filter((t) => !t.private).slice(0, 20);
        const day = today(ctx);
        return found.length ? found.map((t) => lineOf(t, day)).join("\n") : "No shared task has those words.";
      },
    },
    {
      kind: "task",
      when: "One shared work item in full by its id (T-42, BUG-7, PM-3, ADR-2, DEC-5, AUD-1): specifics, parent initiative, child steps, blockers, governing ADRs/decisions/audits, activity, and active run.",
      fields: [{ name: "id", about: "the item's id, e.g. T-42 or BUG-7", required: true, max: 20 }],
      async run(a) {
        const id = idOf(a.id);
        const t = id ? await getTask(ctx.db, id) : undefined;
        if (!t || t.private) return `No shared task ${clean(a.id, 20)}.`;
        await reload(ctx).catch(() => {});
        return (await buildTaskContext(ctx.db, t, today(ctx), { kept: shared(), now: now() })) ?? lineOf(t, today(ctx));
      },
    },
  ];

  const acts = (ctx: PackContext): ActKind[] => {
    // Core offers acts locally only, for the one person there; still, a private task stays its maker's.
    const me = () => viewer(ctx);
    const ref = {
      name: "task",
      about: "the item's id, e.g. T-42, BUG-7, PM-3, ADR-2, DEC-5, AUD-1",
      pattern: /(?:T|BUG|PM|ADR|DEC|AUD)-\d{1,9}/i,
      max: 20,
      normalize: (s: string) => {
        const m = /(?:T|BUG|PM|ADR|DEC|AUD)-\d{1,9}/i.exec(s);
        return m ? m[0].toUpperCase() : idOf(s) ? label(idOf(s)!) : s.trim();
      },
    };
    const found = async (key: string) => {
      const t = await findFor(ctx, key, me());
      return t ? { task: t, label: label(t.id, t.kind), href: taskHref(t.id, t.kind), state: t.status, open: isOpen(t), states: [...STATUSES] } : null;
    };
    const dateField = (v: string | undefined, day: string): string | null | undefined | false => {
      const s = clean(v, 30).toLowerCase();
      if (!s) return undefined;
      if (s === "none" || s === "clear" || s === "-") return null;
      return isoDate(s) ?? dateFrom(s, day) ?? false;
    };
    const blank = (v: string | undefined, max = 200) => {
      const s = clean(v, max);
      return !s ? undefined : s.toLowerCase() === "none" ? "" : s;
    };
    return [
      writeAct<NewTask>({
        pack: ID,
        kind: "create",
        title: "A new task",
        when: "I want a task added to my task list. The title may use quick-add words: #area, !high or !low, @person, a date to do it on (today, fri, in 3d, 2026-12-01), due <date>.",
        fields: [
          { name: "title", about: "what to do; quick-add words allowed", required: true, max: 300 },
          { name: "area", about: "an area word, e.g. skribb", max: 40 },
          { name: "priority", about: "high, normal or low", max: 10 },
          { name: "scheduled", about: "the day to do it: a date or today, tomorrow, fri, in 3d", max: 30 },
          { name: "due", about: "the day it must be done by", max: 30 },
          { name: "assignee", about: "who does it: a name, an email or me", max: 120 },
          { name: "waiting_on", about: "who or what it waits on (makes it waiting)", max: 120 },
          { name: "notes", about: "more about it, Markdown", max: 4000, text: true },
        ],
        button: "Add",
        hint: "Adds it to Tasks.",
        question: "Add this task?",
        read(form) {
          const day = today(ctx);
          const p = parseQuick(form.title ?? "", day);
          if (!p.title) return "Give the task a title.";
          const area = clean(form.area, 40);
          if (area) p.area = area.replace(/^#/, "").toLowerCase();
          const prio = clean(form.priority, 10).toLowerCase();
          if (prio) {
            if (!isPriority(prio)) return "Priority is high, normal or low.";
            p.priority = prio;
          }
          for (const k of ["scheduled", "due"] as const) {
            const d = dateField(form[k], day);
            if (d === false) return `"${clean(form[k], 30)}" isn't a date.`;
            if (d !== undefined) p[k] = d ?? undefined;
          }
          const who = clean(form.assignee, 120);
          if (who) p.assignee = who.replace(/^@/, "");
          const waiting = clean(form.waiting_on, 120);
          if (waiting) (p.waitingOn = waiting), (p.status = "waiting");
          const t = newTaskOf(p, me());
          t.notes = (form.notes ?? "").trim().slice(0, 4000);
          return { target: "new task", value: t };
        },
        async write(t) {
          const made = await createTask(ctx.db, t, me(), now());
          await wrote(ctx);
          return { done: `Added ${label(made.id)}`, href: taskHref(made.id), detail: made.title };
        },
      }),
      statusAct({
        pack: ID,
        app: "Tasks",
        thing: "task",
        ref,
        when: "I want a task (T-42) moved to another status: inbox, next, doing, waiting, done (to complete it) or dropped.",
        find: found,
        async setStatus(f, status) {
          if (!isStatus(status)) return { refuse: `There's no status "${status}".` };
          await updateTask(ctx.db, f.task, { status }, me(), now());
          await wrote(ctx);
          return true;
        },
      }),
      writeAct<{ id: number; scheduled?: string | null; due?: string | null }, Task>({
        pack: ID,
        kind: "schedule",
        title: "A task's dates",
        when: "I want a task (T-42) rescheduled or snoozed: the day to do it on, the day it's due, or either cleared (none).",
        fields: [
          { name: "task", about: "the task's id, e.g. T-42", required: true, max: 20 },
          { name: "scheduled", about: "the day to do it: a date, today, tomorrow, fri, next week, in 3d, or none", max: 30 },
          { name: "due", about: "the day it's due: a date or a phrase as above, or none", max: 30 },
        ],
        button: "Reschedule",
        question: "Change this task's dates?",
        read(form) {
          const id = idOf(form.task);
          if (!id) return "Give the task's id, e.g. T-42.";
          const day = today(ctx);
          const scheduled = dateField(form.scheduled, day);
          const due = dateField(form.due, day);
          if (scheduled === false || due === false) return "A date is a day (2026-12-01) or today, tomorrow, fri, next week, in 3d, or none.";
          if (scheduled === undefined && due === undefined) return "Give a day to do it on or a due day.";
          return { target: label(id), value: { id, scheduled, due } };
        },
        async check(v) {
          const t = await findFor(ctx, v.id, me());
          if (!t) return { refuse: `There's no task ${label(v.id)}.`, log: "no such task" };
          if (!isOpen(t)) return { refuse: `${label(t.id)} is ${t.status}; let it be.`, log: t.status };
          return t;
        },
        async write(v, t) {
          const r = await updateTask(ctx.db, t, { ...(v.scheduled !== undefined ? { scheduled: v.scheduled } : {}), ...(v.due !== undefined ? { due: v.due } : {}) }, me(), now());
          if (!r.changed.length) return { refuse: `${label(t.id)} already has those dates.`, log: "unchanged" };
          await wrote(ctx);
          const day = today(ctx);
          const said = [r.task.scheduled ? `do ${whenOf(r.task.scheduled, day)}` : "", r.task.due ? `due ${whenOf(r.task.due, day)}` : ""].filter(Boolean).join(", ");
          return { done: `${label(t.id)}: ${said || "no dates"}`, href: taskHref(t.id) };
        },
      }),
      writeAct<{ id: number; patch: Patch }, Task>({
        pack: ID,
        kind: "edit",
        title: "A task changed",
        when: "I want a task (T-42) changed: its title, priority, area, notes, who it waits on, or assigned to someone (assignee). Leave a field empty to keep it; none clears it.",
        fields: [
          { name: "task", about: "the task's id, e.g. T-42", required: true, max: 20 },
          { name: "title", about: "a new title", max: 200 },
          { name: "priority", about: "high, normal or low", max: 10 },
          { name: "area", about: "an area word, or none", max: 40 },
          { name: "assignee", about: "who does it: a name, an email, me, or none", max: 120 },
          { name: "waiting_on", about: "who or what it waits on, or none", max: 120 },
          { name: "notes", about: "the notes in full (they replace what's there), Markdown", max: 4000, text: true },
        ],
        button: "Save",
        question: "Change this task?",
        read(form) {
          const id = idOf(form.task);
          if (!id) return "Give the task's id, e.g. T-42.";
          const patch: Patch = {};
          const title = clean(form.title, 200);
          if (title) patch.title = title;
          const prio = clean(form.priority, 10).toLowerCase();
          if (prio) {
            if (!isPriority(prio)) return "Priority is high, normal or low.";
            patch.priority = prio;
          }
          const area = blank(form.area, 40);
          if (area !== undefined) patch.area = area;
          const who = blank(form.assignee, 120);
          if (who !== undefined) patch.assignee = assigneeOf(who.replace(/^@/, ""), me());
          const waiting = blank(form.waiting_on, 120);
          if (waiting !== undefined) patch.waitingOn = waiting;
          const notes = (form.notes ?? "").trim();
          if (notes) patch.notes = notes.toLowerCase() === "none" ? "" : notes.slice(0, 4000);
          if (!Object.keys(patch).length) return "Say what to change.";
          return { target: label(id), value: { id, patch } };
        },
        async check(v) {
          const t = await findFor(ctx, v.id, me());
          return t ?? { refuse: `There's no task ${label(v.id)}.`, log: "no such task" };
        },
        async write(v, t) {
          const r = await updateTask(ctx.db, t, v.patch, me(), now());
          if (!r.changed.length) return { refuse: `${label(t.id, t.kind)} is already like that.`, log: "unchanged" };
          await wrote(ctx);
          return { done: `Changed ${label(t.id, t.kind)}: ${r.changed.join("; ").slice(0, 150)}`, href: taskHref(t.id, t.kind) };
        },
      }),
      commentAct({
        pack: ID,
        app: "Tasks",
        thing: "task",
        ref,
        when: "I want a comment added to a task (T-42).",
        find: found,
        async comment(f, text) {
          await addComment(ctx.db, f.task, me(), text, now());
          await wrote(ctx);
          return true;
        },
      }),
    ];
  };

  const orient = (ctx: PackContext): PackOrient => ({
    async brief(repo) {
      await reload(ctx).catch(() => {});
      const day = today(ctx);
      const scoped = shared().filter((t) => matchesScope(t, { repo }));
      const open = scoped.filter(isOpen);
      if (!open.length) return undefined;
      const blocked = blockedIds(scoped, rels);
      const lists = listsOf(scoped, day, now());
      const sections: string[] = [];
      const addSec = (title: string, items: Task[], max: number) => {
        if (!items.length) return;
        sections.push(`${title}:\n${items.slice(0, max).map((t) => `- ${lineOf(t, day)}${blocked.has(t.id) ? " [blocked]" : ""}`).join("\n")}`);
      };
      const inits = open.filter((t) => t.kind === "pm");
      const decs = scoped.filter((t) => (t.kind === "adr" || t.kind === "decision") && t.status !== "dropped");
      const audits = open.filter((t) => t.kind === "audit");
      const bugs = open.filter((t) => t.kind === "bug");
      const dueRev = reviewDue(scoped, day);
      const blockedOpen = open.filter((t) => blocked.has(t.id));
      const tasks = [...lists.now, ...lists.next, ...lists.waiting, ...lists.inbox].filter((t) => t.kind === "task");
      addSec("Active initiatives", inits, 6);
      addSec("Governing ADRs & decisions", decs, 6);
      addSec("Open audits", audits, 6);
      addSec("Review due", dueRev, 5);
      addSec("Open bugs", bugs, 6);
      addSec("Blocked", blockedOpen, 5);
      addSec("Prioritized tasks", tasks, 12);
      return sections.length ? sections.join("\n\n") : undefined;
    },
    async next(filter) {
      const { day, tasks } = await rankedOpen(ctx, filter);
      return tasks.slice(0, 30).map((t) => lineOf(t, day));
    },
  });

  const tools = (ctx: PackContext): PackTool[] => [
    {
      name: "next",
      readOnly: true,
      description: "Prioritized open shared work items (Now first, then Next and Waiting), optionally filtered by area, repo, or kind (task, bug, pm, adr, decision, audit). Read-only.",
      input: {
        type: "object",
        properties: {
          area: { type: "string", description: "Area filter, e.g. skribb", maxLength: 40 },
          repo: { type: "string", description: "Repo filter, e.g. owner/repo or repo", maxLength: 120 },
          kind: { type: "string", enum: ["task", "bug", "pm", "adr", "decision", "audit"], description: "Optional record kind filter" },
          limit: { type: "number", description: "Max items to return (1-50, default 20)", minimum: 1, maximum: 50 },
        },
      },
      async run(args) {
        const area = clean(args.area, 40);
        const repo = clean(args.repo, 120);
        const kind = isKind(args.kind) ? args.kind : undefined;
        const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.round(args.limit) : 20;
        const limit = Math.max(1, Math.min(50, rawLimit));
        const { day, tasks } = await rankedOpen(ctx, { ...(area ? { area } : {}), ...(repo ? { repo } : {}), ...(kind ? { kind } : {}) });
        if (!tasks.length) return { text: "No open shared tasks match." };
        const shown = tasks.slice(0, limit).map((t) => lineOf(t, day));
        return { text: `${tasks.length} open shared item${tasks.length === 1 ? "" : "s"} (today is ${day}):\n${shown.join("\n")}${tasks.length > limit ? `\n… and ${tasks.length - limit} more` : ""}` };
      },
    },
    {
      name: "context",
      readOnly: true,
      description: "Full vertical context for one shared work item (T-42, BUG-7, PM-3, ADR-2, DEC-5, AUD-1): specifics, parent initiative & sibling tasks, child steps, blockers/relations, governing repo/area ADRs/decisions/audits, activity, and active execution run. Read-only; refuses private items.",
      input: {
        type: "object",
        properties: {
          id: { type: "string", description: "Item id, e.g. T-42, BUG-7, ADR-2", maxLength: 20 },
        },
        required: ["id"],
      },
      async run(args) {
        const id = idOf(args.id);
        if (!id) return { text: "Give a valid item id, e.g. T-42 or BUG-7.", error: true };
        const t = await getTask(ctx.db, id);
        if (!t || t.private) return { text: `No shared task ${clean(args.id, 20)}.`, error: true };
        await reload(ctx).catch(() => {});
        const text = await buildTaskContext(ctx.db, t, today(ctx), { kept: shared(), now: now() });
        return { text: text ?? lineOf(t, today(ctx)) };
      },
    },
    {
      name: "create",
      description: "Create a new shared work record (task, bug, pm, adr, decision, audit) with optional parent initiative, repo, area, priority, severity/meta, dates, and notes.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "Record title", maxLength: 200 },
          kind: { type: "string", enum: ["task", "bug", "pm", "adr", "decision", "audit"], description: "Record kind (default task)" },
          status: { type: "string", enum: ["inbox", "next", "doing", "waiting"], description: "Initial status (default next)" },
          priority: { type: "string", enum: ["high", "normal", "low"], description: "Priority (default normal)" },
          area: { type: "string", description: "Area tag, e.g. skribb", maxLength: 40 },
          repo: { type: "string", description: "Repository slug, e.g. bergaaberg/dovre", maxLength: 120 },
          parent: { type: "string", description: "Optional parent initiative/task id (e.g. PM-3)", maxLength: 20 },
          scheduled: { type: "string", description: "Scheduled day YYYY-MM-DD", maxLength: 20 },
          due: { type: "string", description: "Due day YYYY-MM-DD", maxLength: 20 },
          review_on: { type: "string", description: "Review date YYYY-MM-DD (for decisions/audits)", maxLength: 20 },
          notes: { type: "string", description: "Markdown body/details", maxLength: 4000 },
          meta: { type: "object", description: "Optional typed metadata (severity, repro, hypothesis, success_metric, context, decision, alternatives, options, owner, impact, scope, findings)", additionalProperties: { type: "string" } },
          agent: { type: "string", description: "Agent or harness creating the item", maxLength: 60 },
        },
        required: ["title"],
      },
      async run(args, _c, call) {
        const title = clean(args.title, 200);
        if (!title) return { text: "Give a title.", error: true };
        const kind = args.kind === undefined ? "task" : isKind(args.kind) ? args.kind : null;
        if (!kind) return { text: "Kind must be task, bug, pm, adr, decision, or audit.", error: true };
        const stRaw = typeof args.status === "string" ? clean(args.status, 20).toLowerCase() : "next";
        if (!isStatus(stRaw) || stRaw === "done" || stRaw === "dropped") return { text: "Status must be inbox, next, doing, or waiting.", error: true };
        const prioRaw = typeof args.priority === "string" ? clean(args.priority, 10).toLowerCase() : "normal";
        if (!isPriority(prioRaw)) return { text: "Priority must be high, normal, or low.", error: true };
        let parentId: number | null = null;
        if (args.parent !== undefined && clean(args.parent, 20)) {
          const pid = idOf(args.parent);
          const parentTask = pid ? await getTask(ctx.db, pid) : undefined;
          if (!parentTask || parentTask.private) return { text: `No shared parent item ${clean(args.parent, 20)}.`, error: true };
          parentId = parentTask.id;
        }
        const day = today(ctx);
        const scheduled = args.scheduled ? (isoDate(args.scheduled) ?? dateFrom(clean(args.scheduled, 30), day) ?? null) : null;
        const due = args.due ? (isoDate(args.due) ?? dateFrom(clean(args.due, 30), day) ?? null) : null;
        const reviewOn = args.review_on ? (isoDate(args.review_on) ?? dateFrom(clean(args.review_on, 30), day) ?? null) : null;
        const meta = args.meta && typeof args.meta === "object" && !Array.isArray(args.meta) ? cleanMeta(args.meta as Record<string, unknown>) : {};
        const who = clean(args.agent, 60) || clean(call.repo, 60) || "agent";
        const repo = clean(args.repo, 120) || clean(call.repo, 120);
        const t = await createTask(ctx.db, {
          kind,
          title,
          status: stRaw,
          priority: prioRaw,
          area: clean(args.area, 40).replace(/^#/, ""),
          repo,
          parent: parentId,
          scheduled,
          due,
          reviewOn,
          notes: typeof args.notes === "string" ? args.notes.slice(0, MAX_NOTES) : "",
          meta,
        }, who, now());
        await log(ctx, "create", t, true);
        await wrote(ctx);
        return { text: `Created ${label(t.id, t.kind)} (${t.status}): ${t.title} — ${taskHref(t.id, t.kind)}` };
      },
    },
    {
      name: "claim",
      description: "Claim an open shared work item (e.g. T-42, BUG-7): sets status to doing, updates its active run record, records a claim note in activity, and returns full vertical context. Refuses private or closed items.",
      input: {
        type: "object",
        properties: {
          id: { type: "string", description: "Item id, e.g. T-42 or BUG-7", maxLength: 20 },
          agent: { type: "string", description: "Agent or harness name claiming the item", maxLength: 60 },
          note: { type: "string", description: "Optional short plan or worktree note", maxLength: 500 },
          machine: { type: "string", description: "Optional host/machine name for Rex resume", maxLength: 80 },
          repo: { type: "string", description: "Optional repo/worktree path or slug", maxLength: 160 },
          pane: { type: "string", description: "Optional Rex pane id", maxLength: 120 },
        },
        required: ["id"],
      },
      async run(args, _c, call) {
        const id = idOf(args.id);
        if (!id) return { text: "Give a valid item id, e.g. T-42 or BUG-7.", error: true };
        const t = await getTask(ctx.db, id);
        if (!t || t.private) return { text: `No shared task ${label(id)}.`, error: true };
        if (!isOpen(t)) return { text: `${label(t.id, t.kind)} is already ${t.status}.`, error: true };
        const who = clean(args.agent, 60) || clean(call.repo, 60) || "agent";
        const note = clean(args.note, 500);
        const at = now();
        let current = t;
        if (t.status !== "doing") {
          current = (await updateTask(ctx.db, t, { status: "doing" }, who, at)).task;
        }
        const runRepo = clean(args.repo, 160) || t.repo || clean(call.repo, 160);
        const machine = clean(args.machine, 80);
        const pane = clean(args.pane, 120);
        if (machine || runRepo || pane || who) {
          await upsertRun(ctx.db, current.id, { machine, repo: runRepo, pane, agent: who, claimedBy: who, claimedAt: at }, at);
        }
        await addActivity(ctx.db, current.id, who, "claimed", call.repo ? `in ${call.repo}` : "", note || null, at);
        await ctx.logged({ kind: "status", target: label(current.id, current.kind), detail: `claimed by ${who}`.slice(0, 200), ok: true });
        await wrote(ctx);
        const contextText = await buildTaskContext(ctx.db, current, today(ctx), { kept: shared(), now: now() });
        return { text: contextText ?? lineOf(current, today(ctx)) };
      },
    },
    {
      name: "handoff",
      description: "Record a structured handoff note on a shared work item (e.g. T-42, BUG-7) and optionally update status (next, waiting, done), waiting_on, or attach a PR URL.",
      input: {
        type: "object",
        properties: {
          id: { type: "string", description: "Item id, e.g. T-42 or BUG-7", maxLength: 20 },
          summary: { type: "string", description: "What was done, what remains, and any open questions", maxLength: 3500 },
          status: { type: "string", enum: ["next", "waiting", "done"], description: "Optional new status" },
          waiting_on: { type: "string", description: "Who or what it waits on", maxLength: 120 },
          pr: { type: "string", description: "Optional https:// pull request URL", maxLength: 300 },
          agent: { type: "string", description: "Agent or harness name leaving the handoff", maxLength: 60 },
        },
        required: ["id", "summary"],
      },
      async run(args, _c, call) {
        const id = idOf(args.id);
        if (!id) return { text: "Give a valid item id, e.g. T-42 or BUG-7.", error: true };
        const t = await getTask(ctx.db, id);
        if (!t || t.private) return { text: `No shared task ${label(id)}.`, error: true };
        const summary = typeof args.summary === "string" ? args.summary.replace(/\r\n?/g, "\n").trim().slice(0, 3500) : "";
        if (!summary) return { text: "Give a handoff summary.", error: true };
        const patch: Patch = {};
        if (args.status !== undefined) {
          const st = clean(args.status, 20).toLowerCase();
          if (st !== "next" && st !== "waiting" && st !== "done") return { text: "Status must be next, waiting, or done.", error: true };
          patch.status = st;
        }
        if (args.waiting_on !== undefined) {
          const w = clean(args.waiting_on, 120);
          if (w) patch.waitingOn = w;
        }
        if (args.pr !== undefined) {
          const rawPr = clean(args.pr, 300);
          const prUrl = rawPr ? safeUrl(rawPr) : "";
          if (!prUrl || !prUrl.startsWith("https://")) return { text: "PR link must be an https:// URL.", error: true };
          if (!t.links.some((l) => l.ref === prUrl) && t.links.length < MAX_LINKS) {
            patch.links = [...t.links, { kind: "url", ref: prUrl, label: "PR" }];
          }
        }
        const who = clean(args.agent, 60) || clean(call.repo, 60) || "agent";
        const at = now();
        let current = t;
        let changed: string[] = [];
        if (Object.keys(patch).length) {
          const r = await updateTask(ctx.db, t, patch, who, at);
          current = r.task;
          changed = r.changed;
        } else {
          await ctx.db.prepare("UPDATE tasks_items SET updated_at = ? WHERE id = ?").bind(at, current.id).run();
        }
        if (patch.status && patch.status !== "doing") {
          const existingRun = await runOf(ctx.db, current.id).catch(() => undefined);
          if (existingRun) {
            await upsertRun(ctx.db, current.id, { claimedBy: "", claimedAt: null }, at);
          }
        }
        await addActivity(ctx.db, current.id, who, "handoff", changed.join("; ").slice(0, 500), summary, at);
        await ctx.logged({ kind: "comment", target: label(current.id, current.kind), detail: `handoff by ${who}`.slice(0, 200), ok: true });
        await wrote(ctx);
        return { text: `Handoff recorded on ${label(current.id, current.kind)} (${current.status})${changed.length ? `: ${changed.join("; ")}` : ""}.` };
      },
    },
  ];

  return {
    kept: () => kept,
    manifest: {
      api: "2.11",
      version: "0.6.0",
      id: ID,
      name: "Tasks",
      description: "Work & decision tracker of Dovre's own: tasks, bugs, initiatives (PM), architecture/business decisions (ADR/DEC), audits, links, execution runs, and Bino/MCP tools.",
      domain: "work",
      answers: ["tasks:head"],
      execution: "any",
      hosts: [{ name: "detail-actions", about: "Action links or buttons shown on a work item's detail page" }],
      rex: true,
      // In My list's place: what reads My list reads Tasks, and Tasks still reads it to bring its items over.
      replaces: ["todo"],
      uses: ["todo"],
      everyMs: 60_000,
      rings: [
        { kind: "tasks-overdue", label: "A task is overdue", hint: "Once per task, the first time it's past its due day", off: true },
        { kind: "tasks-due", label: "A task is due tomorrow", hint: "Once per task, the day before its due day (or on it, when it was set that late)", off: true },
        { kind: "tasks-assigned", label: "A task was given to someone", hint: "Once per handover, on a cockpit a team shares; one given to an email address is told only to that person", off: true },
        { kind: "tasks-review", label: "A decision or audit is due for review", hint: "Once per item, when its review date arrives", off: true },
      ],
    },
    writes: [
      { kind: "create", label: "Add a task or record" },
      { kind: "status", label: "Change a task's status or dates (done, start, snooze)" },
      { kind: "edit", label: "Edit a task, metadata, or links" },
      { kind: "comment", label: "Comment on a task" },
      { kind: "relation", label: "Link related work items, blockers, or decisions" },
      { kind: "rex", label: "Resume an attached Rex session from a task" },
      { kind: "import", label: "Copy My list's or Hurven's items into Tasks" },
    ],
    migrations: MIGRATIONS,
    styles,
    script: SCRIPT,
    async init(ctx) {
      await reload(ctx).catch((e) => ctx.log(`init: ${(e as Error)?.message ?? e}`));
    },
    async refresh(ctx) {
      const before = JSON.stringify(kept.map((t) => [t.id, t.updatedAt]));
      await reload(ctx);
      // The day turns over too: what's overdue and what's for today change without a write.
      ctx.publish(before === JSON.stringify(kept.map((t) => [t.id, t.updatedAt])) ? [ID] : [ID, "snapshot"]);
    },
    nav: () => [{ href: "/tasks", title: "Tasks", icon: "tasks", group: "Plan" }],
    pages: () => [
      { title: "Tasks", href: "/tasks", icon: "☑", about: "Your work queue: tasks, bugs, blockers, now, next, waiting, inbox", also: ["todo", "to do", "tasks", "inbox", "bugs"] },
      { title: "Initiatives", href: "/tasks/initiatives", icon: "⚑", about: "Product initiatives and child execution progress", also: ["initiatives", "pm", "roadmap"] },
      { title: "Decisions & ADRs", href: "/tasks/decisions", icon: "⚖", about: "Architecture and business decision log (ADR, DEC)", also: ["decisions", "adr", "dec", "architecture"] },
      { title: "Audit & Review", href: "/tasks/audit", icon: "⌕", about: "Open findings, audit backlog, and records due for review", also: ["audit", "findings", "aud"] },
      { title: "Tasks: weekly review", href: "/tasks/review", icon: "☑", about: "Triage the inbox, chase what's waiting, settle what's late, review decisions", also: ["review", "weekly"] },
    ],
    // Search is asked per request: a private task shows to its maker only.
    finds: (ctx) =>
      kept
        .filter((t) => isOpen(t) && visibleTo(t, viewer(ctx)))
        .slice(0, 300)
        .map((t) => ({
          title: t.title,
          sub: `${label(t.id, t.kind)} · ${t.status}${t.repo ? ` · ${t.repo}` : ""}${t.area ? ` · #${t.area}` : ""}`,
          href: taskHref(t.id, t.kind),
          also: [label(t.id, t.kind), ...(t.area ? [t.area] : []), ...(t.repo ? [t.repo] : [])],
        })),
    refs: (): RefRule[] => [{ pattern: /\b(?:T|BUG|PM|ADR|DEC|AUD)-\d{1,7}\b/g, href: (m) => `/tasks/${m}` }],
    glance(ctx) {
      const n = nowOf(shared(), today(ctx)).length;
      return n ? [{ label: "Tasks now", value: n }] : [];
    },
    brief(ctx) {
      const n = shared().filter((t) => late(t, today(ctx))).length;
      return n ? [{ text: `${n} ${n === 1 ? "task is" : "tasks are"} overdue.`, href: "/tasks", tone: "warn" }] : [];
    },
    needs(ctx): PackNeed[] {
      const day = today(ctx);
      const open = shared().filter(isOpen);
      const overdue: PackNeed[] = open
        .filter((t) => late(t, day))
        .sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""))
        .slice(0, 5)
        .map((t) => ({
          key: `tasks-overdue-${t.id}-${t.due}`,
          title: `${label(t.id, t.kind)} is overdue: ${t.title}`.slice(0, 200),
          line: `Was due ${whenOf(t.due!, day)}`,
          href: taskHref(t.id, t.kind),
          tone: "warn",
          rank: t.priority === "high" ? 1 : 2,
          at: Date.parse(`${t.due}T00:00:00Z`),
          ring: "tasks-overdue",
          label: "Tasks",
        }));
      // The reminder: the same key the day before and on the day, so it rings once.
      const due: PackNeed[] = open
        .filter((t) => t.due === day || t.due === addDays(day, 1))
        .sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.id - b.id)
        .slice(0, 5)
        .map((t) => ({
          key: `tasks-due-${t.id}-${t.due}`,
          title: `${label(t.id, t.kind)} is due ${whenOf(t.due!, day)}: ${t.title}`.slice(0, 200),
          ...(t.assignee ? { line: `@${shortName(t.assignee)}` } : {}),
          href: taskHref(t.id, t.kind),
          tone: t.due === day ? "warn" : "neutral",
          rank: t.priority === "high" ? 2 : 3,
          at: Date.parse(`${t.due}T00:00:00Z`),
          ring: "tasks-due",
          label: "Tasks",
        }));
      const revDue: PackNeed[] = reviewDue(open, day)
        .slice(0, 5)
        .map((t) => ({
          key: `tasks-review-${t.id}-${t.reviewOn}`,
          title: `${label(t.id, t.kind)} is due for review: ${t.title}`.slice(0, 200),
          line: `Review ${whenOf(t.reviewOn!, day)}`,
          href: taskHref(t.id, t.kind),
          tone: "neutral",
          rank: 3,
          at: Date.parse(`${t.reviewOn}T00:00:00Z`),
          ring: "tasks-review",
          label: "Tasks",
        }));
      // A handover, for three days, where there's a team to hand to. One given to an address is that
      // person's alone (PackNeed.person, API 2.7): core tells only them. A name isn't a sign-in, so
      // that one stays everyone's and says whose it is.
      // The five newest for each person named, and five for everyone.
      const told = new Map<string, number>();
      const given: PackNeed[] = ctx.hosted
        ? open
            .filter((t) => givenBy(t) && now() - t.assignedAt! < GIVEN_MS)
            .sort((a, b) => b.assignedAt! - a.assignedAt!)
            .flatMap((t): PackNeed[] => {
              const to = t.assignee.trim().toLowerCase();
              const person = to.includes("@") ? to : "";
              const had = told.get(person) ?? 0;
              if (had >= 5) return [];
              told.set(person, had + 1);
              return [
                {
                  key: `tasks-assigned-${t.id}-${t.assignedAt}`,
                  title: (person ? `${label(t.id, t.kind)} is yours: ${t.title}` : `${label(t.id, t.kind)} is ${shortName(t.assignee)}'s: ${t.title}`).slice(0, 200),
                  line: `From ${shortName(givenBy(t))}`,
                  href: taskHref(t.id, t.kind),
                  tone: "neutral",
                  rank: 3,
                  at: t.assignedAt!,
                  ring: "tasks-assigned",
                  label: "Tasks",
                  ...(person ? { person } : {}),
                },
              ];
            })
        : [];
      return [...overdue, ...due, ...revDue, ...given];
    },
    pulse(ctx) {
      const day = today(ctx);
      const asking = shared().filter((t) => isOpen(t) && t.due && t.due <= day && bucketOf(t, day) === "now").length;
      return asking ? { asking } : null;
    },
    bino(ctx) {
      const day = today(ctx);
      const l = listsOf(shared(), day, now());
      const open = l.now.length + l.next.length + l.waiting.length + l.inbox.length + l.later.length;
      if (!open && !l.done.length) return "";
      const lateNow = l.now.filter((t) => late(t, day));
      const lines = [`Tasks (shared; today is ${day}): ${l.now.length} now (${lateNow.length} overdue), ${l.next.length} next, ${l.waiting.length} waiting, ${l.inbox.length} in the inbox, ${l.later.length} later; ${l.done.length} done this week.`];
      for (const t of l.now.slice(0, 15)) lines.push(lineOf(t, day));
      if (l.now.length > 15) lines.push(`… ${l.now.length - 15} more for now.`);
      return lines.join("\n");
    },
    about(ctx, path) {
      if (path === "/tasks/review") return "Tasks: the weekly review (inbox, waiting a week, overdue, decisions due for review, done this week).";
      if (path === "/tasks/initiatives") return "Tasks: active product initiatives (PM) and their child steps.";
      if (path === "/tasks/decisions") return "Tasks: architecture and business decision log (ADR, DEC).";
      if (path === "/tasks/audit") return "Tasks: audit findings and items due for review.";
      if (path === "/tasks" || path.startsWith("/tasks?")) return "Tasks: the work queue (now, next, waiting, inbox, later).";
      const id = idOf(path.replace(/^\/tasks\//, "").split(/[/?#]/)[0]);
      if (!path.startsWith("/tasks/") || !id) return undefined;
      const t = kept.find((x) => x.id === id);
      return t && !t.private
        ? `A ${t.kind === "task" ? "task" : KIND_LABEL[t.kind].toLowerCase()}: ${lineOf(t, today(ctx))}`
        : "A task (private, or not loaded).";
    },
    dock(ctx) {
      const n = nowOf(shared(), today(ctx)).length;
      return { label: "Tasks", count: n, title: `${n} for now`, key: "T" };
    },
    async today(ctx) {
      // Fresh when it can be (hosted, another isolate may have written), else memory.
      const all = ctx.db ? await fresh(ctx) : kept;
      const who = viewer(ctx);
      const day = today(ctx);
      const mine = all.filter((t) => visibleTo(t, who));
      const blocked = blockedIds(mine, rels);
      return [{
        id: "now",
        render: todayCard({
          today: day,
          viewer: who,
          team: ctx.hosted,
          blocked,
          now: nowOf(mine, day),
          inbox: mine.filter((t) => t.status === "inbox").length,
          overdue: mine.filter((t) => late(t, day)).length,
          blockedCount: mine.filter((t) => isOpen(t) && blocked.has(t.id)).length,
          dueReview: reviewDue(mine, day).length,
        }),
      }];
    },
    lookups,
    orient,
    tools,
    acts,
    // My list as Bino, search, New work and other packs read and add to it, for whoever's asking.
    shares: (ctx): { list: ListShare } => ({
      list: {
        items: async () => {
          const who = viewer(ctx);
          return (await fresh(ctx)).filter((t) => visibleTo(t, who)).sort((a, b) => a.position - b.position || a.id - b.id).flatMap((t) => listItemOf(t) ?? []);
        },
        get: async (id) => {
          const t = await findFor(ctx, id, viewer(ctx));
          return t ? listItemOf(t) : undefined;
        },
        add: async (n) => {
          const title = clean(n?.title, 200);
          if (!title) return undefined;
          const status = n.state && isStatus(n.state) ? n.state : "next";
          const t = await createTask(ctx.db, { title, notes: String(n.notes ?? "").slice(0, MAX_NOTES), status, due: isoDate(n.due) ?? null, parent: typeof n.parent === "number" ? n.parent : null }, viewer(ctx), now());
          await log(ctx, "create", t, true);
          await wrote(ctx);
          return listItemOf(t);
        },
        href: (id) => taskHref(id),
      },
    }),
    routes(app, ctx) {
      const page = (c: Context<AppEnv>, title: string, body: Parameters<typeof ctx.page>[1]["body"]) => ctx.page(c, { title, body, current: "/tasks" });
      const who = (c: Context<AppEnv>) => viewerOf(c.get("who"));

      app.get("/tasks", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const areas = areasOf(all);
        const people = peopleOf(all, viewer);
        const area = c.req.query("area");
        const w = c.req.query("who");
        const kindQ = c.req.query("kind");
        const filter: Filter = {
          ...(isKind(kindQ) ? { kind: kindQ } : {}),
          area: area && areas.includes(area) ? area : undefined,
          who: w === "mine" || (w && people.includes(w)) ? w : undefined,
        };
        const v = viewOf(ctx, viewer);
        const q = new URLSearchParams();
        if (filter.kind) q.set("kind", filter.kind);
        if (filter.area) q.set("area", filter.area);
        if (filter.who) q.set("who", filter.who);
        const back = `/tasks${q.size ? `?${q}` : ""}`;
        // What other packs propose for My list (Slack's saved messages): added, they land here, through the share.
        const proposals = ctx.fill("todo.proposals", {}).filter((x) => x !== "");
        const old = myList(ctx);
        const fromTodo = old ? (await notImported(ctx.db, await old.items().catch(() => []))).length : 0;
        const fromHurven = await hurvenPendingCount(ctx.db).catch(() => 0);
        const shown = filtered(all, viewer, filter);
        const blockedItems = shown.filter((t) => isOpen(t) && (v.blocked?.has(t.id) ?? false));
        return page(c, "Tasks", listsPage({ ...v, lists: listsOf(shown, v.today, now()), filter, areas, people, back, error: errorOf(c.req.query("e")), fromTodo, fromHurven, blockedItems, proposals }));
      });

      app.post("/tasks/import", strictOrigin, async (c) => {
        const old = myList(ctx);
        if (!old) return c.redirect("/tasks", 303);
        const made = await importTodos(ctx.db, await old.items(), who(c), now());
        await ctx.logged({ kind: "import", target: "My list", detail: `${made.length} item${made.length === 1 ? "" : "s"}`, ok: true });
        if (made.length) await wrote(ctx);
        return c.redirect("/tasks", 303);
      });

      app.post("/tasks/import-hurven", strictOrigin, async (c) => {
        const made = await importHurven(ctx.db, who(c), now());
        await ctx.logged({ kind: "import", target: "Hurven", detail: `${made.length} item${made.length === 1 ? "" : "s"}`, ok: true });
        if (made.length) await wrote(ctx);
        return c.redirect("/tasks", 303);
      });

      app.get("/tasks/initiatives", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const v = viewOf(ctx, viewer);
        return page(c, "Initiatives", initiativesPage({ ...v, initiatives: initiativesOf(all, v.blocked ? new Set(v.blocked) : new Set()), error: errorOf(c.req.query("e")) }));
      });

      app.get("/tasks/decisions", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const v = viewOf(ctx, viewer);
        return page(c, "Decisions & ADRs", decisionsPage({ ...v, ...decisionsOf(all, v.today), error: errorOf(c.req.query("e")) }));
      });

      app.get("/tasks/audit", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const v = viewOf(ctx, viewer);
        return page(c, "Audit & Review", auditPage({ ...v, ...auditsOf(all, v.today), error: errorOf(c.req.query("e")) }));
      });

      app.get("/tasks/export", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const kindQ = c.req.query("kind");
        const area = clean(c.req.query("area"), 40);
        const repo = clean(c.req.query("repo"), 120);
        const format = c.req.query("format") === "json" ? "json" : "md";
        const rows = filtered(all, viewer, {
          ...(isKind(kindQ) ? { kind: kindQ } : {}),
          ...(area ? { area } : {}),
        }).filter((t) => !repo || matchesScope(t, { repo })).slice(0, 200);
        const activities = new Map<number, Activity[]>();
        for (const t of rows.slice(0, 100)) {
          activities.set(t.id, await activityOf(ctx.db, t.id));
        }
        const out = exportRecords(rows, activities, format);
        c.header("Cache-Control", "no-store");
        c.header("Content-Type", format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8");
        return c.text(out);
      });

      app.get("/tasks/parse", (c) => {
        const day = today(ctx);
        const p = parseQuick(c.req.query("q") ?? "", day);
        c.header("Cache-Control", "no-store");
        return c.json(p.title ? previewOf(p, day) : { title: "", bits: [], error: "No title yet: what's left after the #area, !priority, @person and dates." });
      });

      /** A quick-add from a form: made, logged, pages told. Undefined when it had no title. */
      const quickAdd = async (c: Context<AppEnv>) => {
        const f = await formOf(c);
        const viewer = who(c);
        const p = parseQuick(f.q ?? "", today(ctx));
        if (!p.title) return { f, made: undefined };
        const t = await createTask(ctx.db, newTaskOf(p, viewer, { private: ctx.hosted && f.private === "1" }), viewer, now());
        await log(ctx, "create", t, true);
        await wrote(ctx);
        return { f, made: t };
      };

      app.post("/tasks", strictOrigin, async (c) => {
        const { f, made } = await quickAdd(c);
        const back = backOf(f.back);
        return c.redirect(made ? back : withError(back, "title"), 303);
      });

      app.get("/tasks/review", async (c) => {
        const viewer = who(c);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        const v = viewOf(ctx, viewer);
        return page(c, "Weekly review", reviewPage({ ...v, ...reviewOf(all, v.today, now()), dueReview: reviewDue(all, v.today), error: errorOf(c.req.query("e")) }));
      });

      app.get("/tasks/dock", async (c) => {
        const viewer = who(c);
        const v = viewOf(ctx, viewer);
        const all = (await fresh(ctx)).filter((t) => visibleTo(t, viewer));
        return ctx.dockPage(c, { title: "Tasks", body: dockView({ ...v, now: nowOf(all, v.today), error: errorOf(c.req.query("e")) }) });
      });
      app.post("/tasks/dock", strictOrigin, async (c) => {
        const { made } = await quickAdd(c);
        return c.redirect(made ? "/tasks/dock" : "/tasks/dock?e=title", 303);
      });

      // The review's ticked rows: each read again, changed and logged on its own.
      app.post("/tasks/bulk", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = (await c.req.parseBody({ all: true }).catch(() => ({}))) as Record<string, unknown>;
        const back = backOf(f.back);
        const op = typeof f.op === "string" && BULK_OPS.includes(f.op) ? f.op : "";
        const ids = [...new Set(([] as unknown[]).concat(f.pick ?? []).flatMap((v) => {
          const n = idOf(v);
          return n ? [n] : [];
        }))].slice(0, MAX_BULK);
        if (!op || !ids.length) return c.redirect(withError(back, "pick"), 303);
        let any = false;
        for (const id of ids) {
          const t = await findFor(ctx, id, viewer);
          const patch = t && isOpen(t) ? opPatch(op, t, today(ctx)) : undefined;
          if (!t || !patch) continue;
          const r = await updateTask(ctx.db, t, patch, viewer, now());
          if (!r.changed.length) continue;
          await log(ctx, "status", r.task, true);
          any = true;
        }
        if (any) await wrote(ctx);
        return c.redirect(back, 303);
      });

      app.get("/tasks/:id", async (c) => {
        const viewer = who(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) {
          c.status(404);
          return page(c, "No such task", Empty({ title: "There's no such task here." }));
        }
        const canonical = label(t.id, t.kind);
        if (c.req.param("id") !== canonical) return c.redirect(taskHref(t.id, t.kind), 301);
        const v = viewOf(ctx, viewer);
        const [activity, parentTask, rawChildren, rawRels, run] = await Promise.all([
          activityOf(ctx.db, t.id),
          t.parent ? findFor(ctx, t.parent, viewer) : Promise.resolve(undefined),
          childrenOf(ctx.db, t.id),
          relationsFor(ctx.db, t.id),
          runOf(ctx.db, t.id),
        ]);
        const children = rawChildren.filter((x) => visibleTo(x, viewer));
        const relations: ResolvedRelation[] = [];
        for (const r of rawRels.outgoing) {
          const peer = await findFor(ctx, r.dstId, viewer);
          if (peer) relations.push({ rel: r, dir: "out", other: peer });
        }
        for (const r of rawRels.incoming) {
          const peer = await findFor(ctx, r.srcId, viewer);
          if (peer) relations.push({ rel: r, dir: "in", other: peer });
        }
        const detailActions = ctx.fillOwn("detail-actions", { id: canonical, repo: t.repo, area: t.area, kind: t.kind, href: taskHref(t.id, t.kind) }).filter((x): x is Exclude<typeof x, ""> => x !== "");
        return page(
          c,
          `${canonical} ${t.title}`,
          detailPage({
            ...v,
            task: t,
            activity,
            parentTask,
            children,
            relations,
            run,
            detailActions,
            canRex: !!ctx.rex,
            error: errorOf(c.req.query("e")),
            forgeHost: ctx.forge()?.host || "github.com",
          }),
        );
      });

      app.post("/tasks/:id/do", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = await formOf(c);
        const back = backOf(f.back);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect(withError(back, "gone"), 303);
        const patch = opPatch(f.op ?? "", t, today(ctx));
        if (!patch) return c.redirect(back, 303);
        const r = await updateTask(ctx.db, t, patch, viewer, now());
        if (r.changed.length) {
          await log(ctx, "status", r.task, true);
          await wrote(ctx);
        }
        return c.redirect(back, 303);
      });

      app.post("/tasks/:id/edit", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = await formOf(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect("/tasks?e=gone", 303);
        const patch: Patch = {};
        if (f.title !== undefined) {
          if (!clean(f.title, 200)) return c.redirect(withError(taskHref(t.id, t.kind), "title"), 303);
          patch.title = f.title;
        }
        if (isKind(f.kind)) patch.kind = f.kind;
        if (isStatus(f.status)) patch.status = f.status;
        if (isPriority(f.priority)) patch.priority = f.priority;
        if (f.area !== undefined) patch.area = f.area;
        if (f.repo !== undefined) patch.repo = clean(f.repo, 120);
        if (f.parent !== undefined) {
          const pRaw = clean(f.parent, 20);
          if (!pRaw) {
            patch.parent = null;
          } else {
            const p = await findFor(ctx, pRaw, viewer);
            if (!p || p.id === t.id) return c.redirect(withError(taskHref(t.id, t.kind), "parent"), 303);
            patch.parent = p.id;
          }
        }
        for (const k of ["due", "scheduled"] as const) if (f[k] !== undefined) patch[k] = f[k] ? (isoDate(f[k]) ?? t[k]) : null;
        if (f.review_on !== undefined) patch.reviewOn = f.review_on ? (isoDate(f.review_on) ?? t.reviewOn) : null;
        if (f.assignee !== undefined) patch.assignee = assigneeOf(clean(f.assignee, 120), viewer);
        if (f.waiting_on !== undefined) patch.waitingOn = f.waiting_on;
        if (f.notes !== undefined) patch.notes = f.notes;
        const metaDraft: Record<string, unknown> = { ...t.meta };
        let touchedMeta = false;
        for (const k of META_KEYS) {
          const raw = f[`meta_${k}`];
          if (raw !== undefined) {
            metaDraft[k] = raw;
            touchedMeta = true;
          }
        }
        if (touchedMeta) patch.meta = cleanMeta(metaDraft);
        // Only its maker may make it private or share it, and only where there's a team.
        if (f.edit === "1" && ctx.hosted && t.createdBy === viewer) patch.private = f.private === "1";
        const r = await updateTask(ctx.db, t, patch, viewer, now());
        if (r.changed.length) {
          await log(ctx, "edit", r.task, true);
          await wrote(ctx);
        }
        return c.redirect(taskHref(r.task.id, r.task.kind), 303);
      });

      app.post("/tasks/:id/relations", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = await formOf(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect("/tasks?e=gone", 303);
        const at = now();
        if (f.op === "remove") {
          const src = idOf(f.src);
          const dst = idOf(f.dst);
          const rel = clean(f.rel, 20);
          if (src && dst && (src === t.id || dst === t.id) && isRelation(rel)) {
            await removeRelation(ctx.db, src, dst, rel, viewer, at);
            await log(ctx, "relation", t, true);
            await wrote(ctx);
          }
          return c.redirect(taskHref(t.id, t.kind), 303);
        }
        const rel = clean(f.rel, 20);
        const target = await findFor(ctx, f.target, viewer);
        if (!target || target.id === t.id || !isRelation(rel)) {
          return c.redirect(withError(taskHref(t.id, t.kind), "relation"), 303);
        }
        const added = await addRelation(ctx.db, t.id, target.id, rel, viewer, at);
        if (added) {
          await log(ctx, "relation", t, true);
          await wrote(ctx);
        }
        return c.redirect(taskHref(t.id, t.kind), 303);
      });

      app.post("/tasks/:id/rex/resume", strictOrigin, async (c) => {
        const viewer = who(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect("/tasks?e=gone", 303);
        const run = await runOf(ctx.db, t.id);
        if (!ctx.rex || !run?.machine || !run.repo || !run.pane) {
          return c.redirect(withError(taskHref(t.id, t.kind), "rex"), 303);
        }
        const at = now();
        await ctx.rex(run.machine, { op: "rex.resume", repo: run.repo, pane: run.pane });
        await upsertRun(ctx.db, t.id, { claimedBy: viewer, claimedAt: at }, at);
        await log(ctx, "rex", t, true);
        await wrote(ctx);
        return c.redirect(taskHref(t.id, t.kind), 303);
      });

      app.post("/tasks/:id/links", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = await formOf(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect("/tasks?e=gone", 303);
        let links = t.links;
        if (f.op === "remove") {
          const i = Number(f.i);
          if (!Number.isInteger(i) || i < 0 || i >= links.length) return c.redirect(taskHref(t.id, t.kind), 303);
          links = links.filter((_, j) => j !== i);
        } else {
          const l = linkOf(f.ref, f.label);
          if (!l || links.length >= MAX_LINKS) return c.redirect(withError(taskHref(t.id, t.kind), "link"), 303);
          links = [...links, l];
        }
        const r = await updateTask(ctx.db, t, { links }, viewer, now());
        if (r.changed.length) {
          await log(ctx, "edit", r.task, true);
          await wrote(ctx);
        }
        return c.redirect(taskHref(t.id, t.kind), 303);
      });

      app.post("/tasks/:id/comment", strictOrigin, async (c) => {
        const viewer = who(c);
        const f = await formOf(c);
        const t = await findFor(ctx, c.req.param("id"), viewer);
        if (!t) return c.redirect("/tasks?e=gone", 303);
        const text = (f.text ?? "").trim().slice(0, MAX_COMMENT);
        if (!text) return c.redirect(withError(taskHref(t.id, t.kind), "comment"), 303);
        await addComment(ctx.db, t, viewer, text, now());
        await log(ctx, "comment", t, true);
        await wrote(ctx);
        return c.redirect(`${taskHref(t.id, t.kind)}#tasks`, 303);
      });
    },
  };
}

export const tasksPack: Pack = createTasksPack();
