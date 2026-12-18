/**
 * The tasks' own tables in Dovre's database (SQLite locally, D1 hosted), made by core from the
 * pack's `migrations` (prefixed `tasks_`). Nothing is ever deleted: a task is done or dropped.
 *
 * `parent_id`: the task it's a step of, one level, as My list's initiatives (`ListShare`).
 * `source`: where an imported task came from ("todo:12", My list's item), so each comes in once.
 *
 * Who: hosted, the verified email of whoever asks (lowercased); locally "" (the one person this
 * Dovre is). A private task is seen only by whoever made it.
 */
import type { D1, D1Value, ListItem, ListState } from "dovre/pack.ts";
import { clean, isKind, isPriority, isStatus, KIND_PREFIX, MAX_TITLE, type Priority, type RecordKind, type Status } from "./parse.ts";

export type LinkKind = "issue" | "url" | "signal" | "page";
export type TaskLink = { kind: LinkKind; ref: string; label?: string };

export const RELATIONS = ["blocks", "governs", "supersedes", "remediates"] as const;
export type RelationKind = (typeof RELATIONS)[number];
export const isRelation = (s: unknown): s is RelationKind => typeof s === "string" && (RELATIONS as readonly string[]).includes(s);
export type TaskRelation = { srcId: number; dstId: number; rel: RelationKind; createdAt: number };

export const META_KEYS = ["acceptance", "severity", "repro", "component", "goal", "window", "context", "decision", "consequences", "options", "rationale", "decider", "scope", "evidence", "state"] as const;
export type MetaKey = (typeof META_KEYS)[number];
export type TaskMeta = Partial<Record<MetaKey, string>>;

/** Where an agent's run on a task stands (0.8.0): started from the task, claimed by the agent, handed back, done. */
export const RUN_STATUSES = ["starting", "running", "handed-off", "done"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number] | "";

export type TaskRun = {
  taskId: number;
  /** "" for a run record from before 0.8.0, or one only claimed by hand. */
  status: RunStatus;
  /** Core's run id (the agent turn that claimed it), for its page. */
  runId: string;
  /** The PR it handed back, https only. */
  pr: string;
  startedAt: number | null;
  repo: string;
  issueNumber: number | null;
  checkout: string;
  worktree: string;
  branch: string;
  machine: string;
  agent: string;
  session: string;
  pane: string;
  publishKey: string | null;
  claimedBy: string;
  claimedAt: number | null;
  updatedAt: number;
};

export type Task = {
  id: number;
  kind: RecordKind;
  title: string;
  notes: string;
  status: Status;
  priority: Priority;
  area: string;
  repo: string;
  due: string | null;
  scheduled: string | null;
  reviewOn: string | null;
  waitingOn: string;
  createdBy: string;
  assignee: string;
  /** When it was last given to its assignee, and by whom (null and "": to no one, or before 0.3.0). */
  assignedAt: number | null;
  assignedBy: string;
  private: boolean;
  links: TaskLink[];
  meta: TaskMeta;
  /** The task it's a step of (one level). */
  parent: number | null;
  position: number;
  createdAt: number;
  updatedAt: number;
  /** When its status last changed. */
  statusAt: number;
  doneAt: number | null;
};

export type Activity = { id: number; taskId: number; at: number; who: string; what: string; detail: string; text: string | null };

export const MAX_NOTES = 20_000;
export const MAX_COMMENT = 4000;
export const MAX_LINKS = 20;
/** What memory keeps: every open task, and those done or dropped in the last `DONE_KEPT_MS`. */
export const DONE_KEPT_MS = 14 * 86400_000;
export const MAX_KEPT = 5000;

/** Append-only (core runs each once, in order): never edit one that has shipped, add another. */
export const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS tasks_items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'inbox', priority TEXT NOT NULL DEFAULT 'normal', area TEXT NOT NULL DEFAULT '', due TEXT, scheduled TEXT, waiting_on TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', assignee TEXT NOT NULL DEFAULT '', private INTEGER NOT NULL DEFAULT 0, links TEXT NOT NULL DEFAULT '[]', position REAL NOT NULL DEFAULT 0, parent_id INTEGER, source TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, status_at INTEGER NOT NULL, done_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS tasks_items_status ON tasks_items (status, done_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tasks_items_source ON tasks_items (source) WHERE source IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS tasks_items_parent ON tasks_items (parent_id)`,
  `CREATE TABLE IF NOT EXISTS tasks_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, at INTEGER NOT NULL, who TEXT NOT NULL DEFAULT '', what TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', text TEXT)`,
  `CREATE INDEX IF NOT EXISTS tasks_activity_task ON tasks_activity (task_id, at)`,
  `ALTER TABLE tasks_items ADD COLUMN assigned_at INTEGER`,
  `ALTER TABLE tasks_items ADD COLUMN assigned_by TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tasks_items ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'`,
  `ALTER TABLE tasks_items ADD COLUMN repo TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tasks_items ADD COLUMN review_on TEXT`,
  `ALTER TABLE tasks_items ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'`,
  `CREATE INDEX IF NOT EXISTS tasks_items_kind ON tasks_items (kind, status)`,
  `CREATE TABLE IF NOT EXISTS tasks_relations (src_id INTEGER NOT NULL, dst_id INTEGER NOT NULL, rel TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (src_id, dst_id, rel))`,
  `CREATE INDEX IF NOT EXISTS tasks_relations_dst ON tasks_relations (dst_id, rel)`,
  `CREATE TABLE IF NOT EXISTS tasks_runs (task_id INTEGER PRIMARY KEY, repo TEXT NOT NULL DEFAULT '', issue_number INTEGER, checkout TEXT NOT NULL DEFAULT '', worktree TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT '', session TEXT NOT NULL DEFAULT '', pane TEXT NOT NULL DEFAULT '', publish_key TEXT, claimed_by TEXT NOT NULL DEFAULT '', claimed_at INTEGER, updated_at INTEGER NOT NULL)`,
  `ALTER TABLE tasks_runs ADD COLUMN status TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tasks_runs ADD COLUMN run_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tasks_runs ADD COLUMN pr TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tasks_runs ADD COLUMN started_at INTEGER`,
];

// ── Ids: T-42, BUG-42, PM-42, ADR-42, DEC-42, AUD-42 ──

export const label = (id: number, kind: RecordKind = "task") => `${KIND_PREFIX[kind]}-${id}`;
/** "T-42", "BUG-42", "PM-42", "ADR-42", "DEC-42", "AUD-42", "t42", "42", "#42" → 42; anything else undefined. */
export function idOf(s: unknown): number | undefined {
  const m = /^\s*(?:(?:t|bug|pm|adr|dec|aud)-?|#)?(\d{1,9})\s*$/i.exec(String(s ?? ""));
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// ── Who sees what ──

/** Who a request is for: an email, lowercased; "" locally. */
export const viewerOf = (who: string | undefined | null): string => (who ?? "").trim().toLowerCase();

/** A private task only for whoever made it; the rest for everyone. */
export const visibleTo = (t: Pick<Task, "private" | "createdBy">, viewer: string): boolean => !t.private || t.createdBy === viewer;

/** The person, for lists and for Bino: an email's name part ("maria@acme.no" → "maria"). */
export const shortName = (who: string): string => (who.includes("@") ? who.split("@")[0]! : who);

/** Assigned to the viewer: by email, by its name part, or nobody's and theirs. */
export function isMine(t: Pick<Task, "assignee" | "createdBy">, viewer: string): boolean {
  const a = t.assignee.trim().toLowerCase();
  if (!a) return t.createdBy === viewer;
  return a === viewer || (!!viewer && a === shortName(viewer)) || a === "me";
}

/** Given to its assignee by someone else: who, else "". Taking a task yourself isn't that. */
export function givenBy(t: Pick<Task, "assignee" | "assignedAt" | "assignedBy">): string {
  if (!t.assignee || !t.assignedAt || !t.assignedBy) return "";
  return isMine({ assignee: t.assignee, createdBy: "" }, t.assignedBy) ? "" : t.assignedBy;
}

// ── Links ──

const ISSUE = /^[\w.-]{1,100}\/[\w.-]{1,100}#\d{1,9}$/;
const SIGNAL = /^signal:[\w.:-]{1,120}$/i;

/** What someone typed as a link, checked: a repo's issue or PR, an http(s) URL, a signal, a page here. */
export function linkOf(ref: unknown, labelText?: unknown): TaskLink | undefined {
  const r = clean(ref, 500);
  const l = clean(labelText, 120) || undefined;
  if (!r) return undefined;
  if (ISSUE.test(r)) return { kind: "issue", ref: r, label: l };
  if (SIGNAL.test(r)) return { kind: "signal", ref: r.slice(7), label: l };
  if (/^\/(?![/\\])[\w\-./?=&%~+:#]*$/.test(r) && !r.includes("..")) return { kind: "page", ref: r, label: l };
  try {
    const u = new URL(r);
    if (u.protocol === "https:" || u.protocol === "http:") return { kind: "url", ref: u.href, label: l };
  } catch {}
  return undefined;
}

function linksFrom(json: string): TaskLink[] {
  try {
    const v = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.flatMap((x) => {
      const kind = x?.kind;
      if (kind !== "issue" && kind !== "url" && kind !== "signal" && kind !== "page") return [];
      const ref = typeof x.ref === "string" ? x.ref.slice(0, 500) : "";
      return ref ? [{ kind, ref, ...(typeof x.label === "string" && x.label ? { label: x.label.slice(0, 120) } : {}) }] : [];
    }).slice(0, MAX_LINKS);
  } catch {
    return [];
  }
}

// ── Rows ──

export function cleanMeta(raw: unknown): TaskMeta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: TaskMeta = {};
  for (const k of META_KEYS) {
    if (typeof obj[k] !== "string") continue;
    const v = obj[k]!.replace(/\r\n?/g, "\n").trim().slice(0, 2000);
    if (v) out[k] = v;
  }
  return out;
}

function metaFrom(json: string): TaskMeta {
  try {
    return cleanMeta(JSON.parse(json));
  } catch {
    return {};
  }
}

type Row = {
  id: number; kind?: string; title: string; notes: string; status: string; priority: string; area: string; repo?: string;
  due: string | null; scheduled: string | null; review_on?: string | null;
  waiting_on: string; created_by: string; assignee: string; assigned_at?: number | null; assigned_by?: string | null; private: number; links: string; meta?: string; parent_id: number | null; position: number;
  created_at: number; updated_at: number; status_at: number; done_at: number | null;
};

const taskOf = (r: Row): Task => ({
  id: Number(r.id),
  kind: isKind(r.kind) ? r.kind : "task",
  title: r.title,
  notes: r.notes ?? "",
  status: isStatus(r.status) ? r.status : "inbox",
  priority: isPriority(r.priority) ? r.priority : "normal",
  area: r.area ?? "",
  repo: r.repo ?? "",
  due: r.due || null,
  scheduled: r.scheduled || null,
  reviewOn: r.review_on || null,
  waitingOn: r.waiting_on ?? "",
  createdBy: r.created_by ?? "",
  assignee: r.assignee ?? "",
  assignedAt: r.assigned_at == null ? null : Number(r.assigned_at),
  assignedBy: r.assigned_by ?? "",
  private: !!r.private,
  links: linksFrom(r.links ?? "[]"),
  meta: metaFrom(r.meta ?? "{}"),
  parent: r.parent_id == null ? null : Number(r.parent_id),
  position: Number(r.position) || 0,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  statusAt: Number(r.status_at),
  doneAt: r.done_at == null ? null : Number(r.done_at),
});

/** Every open task and the ones closed lately, for memory. */
export async function loadKept(db: D1, now: number): Promise<Task[]> {
  const { results } = await db
    .prepare("SELECT * FROM tasks_items WHERE status NOT IN ('done', 'dropped') OR done_at >= ? OR status_at >= ? ORDER BY id DESC LIMIT ?")
    .bind(now - DONE_KEPT_MS, now - DONE_KEPT_MS, MAX_KEPT)
    .all<Row>();
  return results.map(taskOf);
}

export async function getTask(db: D1, id: number): Promise<Task | undefined> {
  const r = await db.prepare("SELECT * FROM tasks_items WHERE id = ?").bind(id).first<Row>();
  return r ? taskOf(r) : undefined;
}

/** Tasks whose title or notes have every word, newest first, `limit` at most (open and closed). */
export async function searchTasks(db: D1, q: string, limit = 20): Promise<Task[]> {
  const words = clean(q, 200).toLowerCase().split(" ").filter(Boolean).slice(0, 6);
  if (!words.length) return [];
  const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const where = words.map(() => "(lower(title) LIKE ? ESCAPE '\\' OR lower(notes) LIKE ? ESCAPE '\\')").join(" AND ");
  const { results } = await db
    .prepare(`SELECT * FROM tasks_items WHERE ${where} ORDER BY (status IN ('done', 'dropped')), updated_at DESC LIMIT ?`)
    .bind(...words.flatMap((w) => [like(w), like(w)]), limit)
    .all<Row>();
  return results.map(taskOf);
}

export async function activityOf(db: D1, id: number, limit = 100): Promise<Activity[]> {
  const { results } = await db.prepare("SELECT * FROM tasks_activity WHERE task_id = ? ORDER BY at DESC, id DESC LIMIT ?").bind(id, limit).all<{ id: number; task_id: number; at: number; who: string; what: string; detail: string; text: string | null }>();
  return results.map((r) => ({ id: Number(r.id), taskId: Number(r.task_id), at: Number(r.at), who: r.who ?? "", what: r.what, detail: r.detail ?? "", text: r.text ?? null }));
}

// ── Writes ──

export type NewTask = {
  kind?: RecordKind;
  title: string;
  notes?: string;
  status?: Status;
  priority?: Priority;
  area?: string;
  repo?: string;
  due?: string | null;
  scheduled?: string | null;
  reviewOn?: string | null;
  waitingOn?: string;
  assignee?: string;
  private?: boolean;
  links?: TaskLink[];
  meta?: TaskMeta;
  /** The task it's a step of: one level, so a step's own steps go under its parent. */
  parent?: number | null;
};

const areaOf = (s: unknown) => clean(s, 40).toLowerCase().replace(/^#/, "").replace(/[^\p{L}\p{N}_-]/gu, "");
const repoOf = (s: unknown) => {
  const c = clean(s, 140).toLowerCase();
  return /^[\w.-]+(?:\/[\w.-]+)?$/.test(c) && !c.includes("..") ? c : "";
};
const personOf = (s: unknown) => clean(s, 120).replace(/^@/, "");

export async function createTask(db: D1, t: NewTask, who: string, now: number): Promise<Task> {
  const title = clean(t.title, MAX_TITLE);
  if (!title) throw new Error("A task needs a title.");
  const kind = isKind(t.kind) ? t.kind : "task";
  const status = t.status ?? "inbox";
  const done = status === "done" || status === "dropped" ? now : null;
  const top = await db.prepare("SELECT MAX(position) AS p FROM tasks_items").first<{ p: number | null }>();
  const parent = t.parent ? await db.prepare("SELECT id, parent_id FROM tasks_items WHERE id = ?").bind(t.parent).first<{ id: number; parent_id: number | null }>() : null;
  const r = await db
    .prepare(
      "INSERT INTO tasks_items (kind, title, notes, status, priority, area, repo, due, scheduled, review_on, waiting_on, created_by, assignee, private, links, meta, position, parent_id, created_at, updated_at, status_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(
      kind,
      title,
      String(t.notes ?? "").slice(0, MAX_NOTES),
      status,
      t.priority ?? "normal",
      areaOf(t.area),
      repoOf(t.repo),
      t.due ?? null,
      t.scheduled ?? null,
      t.reviewOn ?? null,
      clean(t.waitingOn, 120),
      who,
      personOf(t.assignee),
      t.private ? 1 : 0,
      JSON.stringify((t.links ?? []).slice(0, MAX_LINKS)),
      JSON.stringify(cleanMeta(t.meta)),
      (Number(top?.p) || 0) + 1,
      parent ? Number(parent.parent_id ?? parent.id) : null,
      now,
      now,
      now,
      done,
    )
    .first<{ id: number }>();
  const id = Number(r!.id);
  if (personOf(t.assignee)) await db.prepare("UPDATE tasks_items SET assigned_at = ?, assigned_by = ? WHERE id = ?").bind(now, who, id).run();
  await addActivity(db, id, who, "created", title, null, now);
  return (await getTask(db, id))!;
}

/** What may change on a task, each optional; null clears a date or parent. */
export type Patch = Partial<{
  kind: RecordKind;
  title: string;
  notes: string;
  status: Status;
  priority: Priority;
  area: string;
  repo: string;
  due: string | null;
  scheduled: string | null;
  reviewOn: string | null;
  waitingOn: string;
  assignee: string;
  private: boolean;
  links: TaskLink[];
  meta: TaskMeta;
  parent: number | null;
}>;

const COLUMN: Record<keyof Patch, string> = {
  kind: "kind", title: "title", notes: "notes", status: "status", priority: "priority", area: "area", repo: "repo",
  due: "due", scheduled: "scheduled", reviewOn: "review_on", waitingOn: "waiting_on", assignee: "assignee",
  private: "private", links: "links", meta: "meta", parent: "parent_id",
};

/** The patch, cleaned, keeping only what differs from the task as it is. */
export function changesOf(t: Task, p: Patch): Patch {
  const out: Patch = {};
  const put = <K extends keyof Patch>(k: K, v: Patch[K]) => {
    if (v === undefined) return;
    const was = t[k as keyof Task];
    if (JSON.stringify(was) !== JSON.stringify(v)) out[k] = v;
  };
  if (p.kind !== undefined && isKind(p.kind)) put("kind", p.kind);
  if (p.title !== undefined) {
    const title = clean(p.title, MAX_TITLE);
    if (title) put("title", title);
  }
  if (p.notes !== undefined) put("notes", String(p.notes).replace(/\r\n?/g, "\n").slice(0, MAX_NOTES));
  if (p.status !== undefined && isStatus(p.status)) put("status", p.status);
  if (p.priority !== undefined && isPriority(p.priority)) put("priority", p.priority);
  if (p.area !== undefined) put("area", areaOf(p.area));
  if (p.repo !== undefined) put("repo", repoOf(p.repo));
  if (p.due !== undefined) put("due", p.due);
  if (p.scheduled !== undefined) put("scheduled", p.scheduled);
  if (p.reviewOn !== undefined) put("reviewOn", p.reviewOn);
  if (p.waitingOn !== undefined) put("waitingOn", clean(p.waitingOn, 120));
  if (p.assignee !== undefined) put("assignee", personOf(p.assignee));
  if (p.private !== undefined) put("private", !!p.private);
  if (p.links !== undefined) put("links", p.links.slice(0, MAX_LINKS));
  if (p.meta !== undefined) put("meta", cleanMeta(p.meta));
  if (p.parent !== undefined && p.parent !== t.id) put("parent", p.parent);
  return out;
}

/** A line per change for the activity: "status next → doing", "due 2026-11-07". Never the notes' text. */
export function describe(t: Task, c: Patch): string[] {
  const out: string[] = [];
  for (const k of Object.keys(c) as (keyof Patch)[]) {
    if (k === "notes") out.push("edited the notes");
    else if (k === "links") out.push("changed the links");
    else if (k === "meta") out.push("updated details");
    else if (k === "private") out.push(c.private ? "made it private" : "shared it");
    else if (k === "title") out.push(`renamed it`);
    else {
      const was = t[k as keyof Task];
      const now = c[k];
      const name = k === "waitingOn" ? "waiting on" : k === "scheduled" ? "do on" : k === "reviewOn" ? "review on" : k;
      out.push(`${name} ${was || "–"} → ${now || "–"}`);
    }
  }
  return out;
}

/**
 * Changes a task (only what differs), with its activity. Returns the task after, and what changed
 * (empty: nothing did). The caller has checked the task exists and the viewer may see it.
 */
export async function updateTask(db: D1, t: Task, p: Patch, who: string, now: number): Promise<{ task: Task; changed: string[] }> {
  const c = changesOf(t, p);
  const keys = Object.keys(c) as (keyof Patch)[];
  if (!keys.length) return { task: t, changed: [] };
  const sets: string[] = [];
  const binds: D1Value[] = [];
  for (const k of keys) {
    sets.push(`${COLUMN[k]} = ?`);
    const v = c[k];
    binds.push(k === "links" || k === "meta" ? JSON.stringify(v) : k === "private" ? (v ? 1 : 0) : ((v ?? null) as D1Value));
  }
  if (c.status) {
    sets.push("status_at = ?", "done_at = ?");
    binds.push(now, c.status === "done" || c.status === "dropped" ? now : null);
  }
  if (c.assignee !== undefined) {
    sets.push("assigned_at = ?", "assigned_by = ?");
    binds.push(c.assignee ? now : null, c.assignee ? who : "");
  }
  sets.push("updated_at = ?");
  binds.push(now);
  await db.prepare(`UPDATE tasks_items SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, t.id).run();
  const changed = describe(t, c);
  const what = keys.length === 1 && keys[0] === "status" ? "status" : "edited";
  await addActivity(db, t.id, who, what, changed.join("; ").slice(0, 500), null, now);
  return { task: (await getTask(db, t.id))!, changed };
}

export async function addActivity(db: D1, taskId: number, who: string, what: string, detail: string, text: string | null, now: number): Promise<void> {
  await db.prepare("INSERT INTO tasks_activity (task_id, at, who, what, detail, text) VALUES (?, ?, ?, ?, ?, ?)").bind(taskId, now, who, what, detail.slice(0, 500), text).run();
}

// ── My list (core's `todo` pack), which Tasks takes the place of ──

/** My list's items that aren't tasks yet, parents first. */
export async function notImported(db: D1, items: ListItem[]): Promise<ListItem[]> {
  const { results } = await db.prepare("SELECT source FROM tasks_items WHERE source LIKE 'todo:%'").all<{ source: string }>();
  const had = new Set(results.map((r) => r.source));
  return items.filter((i) => Number.isSafeInteger(i?.id) && !had.has(`todo:${i.id}`)).sort((a, b) => Number(a.parent != null) - Number(b.parent != null));
}

/**
 * Copies My list's items (read through its share) that aren't tasks yet; My list keeps them. Its
 * states are the same words, its date a due date, and a step keeps its initiative as its parent.
 * Returns the tasks made.
 */
export async function importTodos(db: D1, items: ListItem[], who: string, now: number): Promise<Task[]> {
  const made: Task[] = [];
  for (const i of await notImported(db, items)) {
    const title = clean(i.title, MAX_TITLE);
    if (!title) continue;
    const status: Status = isStatus(i.state) ? i.state : "next";
    const parent = i.parent == null ? null : await db.prepare("SELECT id FROM tasks_items WHERE source = ?").bind(`todo:${i.parent}`).first<{ id: number }>();
    const res = await db
      .prepare(
        "INSERT OR IGNORE INTO tasks_items (title, notes, status, priority, area, due, scheduled, waiting_on, created_by, assignee, private, links, position, parent_id, source, created_at, updated_at, status_at, done_at) VALUES (?, ?, ?, 'normal', '', ?, NULL, '', ?, '', 0, '[]', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
      )
      .bind(title, String(i.notes ?? "").slice(0, MAX_NOTES), status, isoDateOf(i.due), who, made.length + 1, parent ? Number(parent.id) : null, `todo:${i.id}`, now, now, now, status === "done" ? Number(i.doneAt) || now : null)
      .first<{ id: number }>();
    if (!res) continue;
    const id = Number(res.id);
    await addActivity(db, id, who, "created", `from My list (item ${i.id})`, null, now);
    made.push((await getTask(db, id))!);
  }
  return made;
}

/** A task as My list's readers see it (Bino, search, New work): the inbox reads as next, dropped isn't there. */
export function listItemOf(t: Task): ListItem | undefined {
  if (t.status === "dropped") return undefined;
  const state: ListState = t.status === "inbox" ? "next" : t.status;
  return { id: t.id, parent: t.parent, title: t.title, notes: t.notes, state, due: t.due, doneAt: t.doneAt };
}

const isoDateOf = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

export async function addComment(db: D1, t: Task, who: string, text: string, now: number): Promise<void> {
  const body = String(text).replace(/\r\n?/g, "\n").trim().slice(0, MAX_COMMENT);
  if (!body) throw new Error("A comment needs some text.");
  await addActivity(db, t.id, who, "comment", "", body, now);
  await db.prepare("UPDATE tasks_items SET updated_at = ? WHERE id = ?").bind(now, t.id).run();
}

// ── Relations (blockers, governance, superseding, remediation) ──

type RelRow = { src_id: number; dst_id: number; rel: string; created_at: number };
const relOf = (r: RelRow): TaskRelation => ({
  srcId: Number(r.src_id),
  dstId: Number(r.dst_id),
  rel: isRelation(r.rel) ? r.rel : "blocks",
  createdAt: Number(r.created_at),
});

export async function allRelations(db: D1): Promise<TaskRelation[]> {
  const { results } = await db.prepare("SELECT src_id, dst_id, rel, created_at FROM tasks_relations ORDER BY created_at, src_id, dst_id").all<RelRow>();
  return results.map(relOf);
}

export async function relationsFor(db: D1, id: number): Promise<{ outgoing: TaskRelation[]; incoming: TaskRelation[] }> {
  const [outRes, inRes] = await Promise.all([
    db.prepare("SELECT src_id, dst_id, rel, created_at FROM tasks_relations WHERE src_id = ? ORDER BY created_at").bind(id).all<RelRow>(),
    db.prepare("SELECT src_id, dst_id, rel, created_at FROM tasks_relations WHERE dst_id = ? ORDER BY created_at").bind(id).all<RelRow>(),
  ]);
  return { outgoing: outRes.results.map(relOf), incoming: inRes.results.map(relOf) };
}

export async function addRelation(db: D1, srcId: number, dstId: number, rel: RelationKind, who: string, now: number): Promise<boolean> {
  if (srcId === dstId || !isRelation(rel)) return false;
  const r = await db.prepare("INSERT OR IGNORE INTO tasks_relations (src_id, dst_id, rel, created_at) VALUES (?, ?, ?, ?)").bind(srcId, dstId, rel, now).run();
  if (r.meta.changes > 0) {
    await addActivity(db, srcId, who, "linked", `${rel} #${dstId}`, null, now);
    return true;
  }
  return false;
}

export async function removeRelation(db: D1, srcId: number, dstId: number, rel: RelationKind, who: string, now: number): Promise<boolean> {
  const r = await db.prepare("DELETE FROM tasks_relations WHERE src_id = ? AND dst_id = ? AND rel = ?").bind(srcId, dstId, rel).run();
  if (r.meta.changes > 0) {
    await addActivity(db, srcId, who, "unlinked", `${rel} #${dstId}`, null, now);
    return true;
  }
  return false;
}

export async function childrenOf(db: D1, parentId: number): Promise<Task[]> {
  const { results } = await db.prepare("SELECT * FROM tasks_items WHERE parent_id = ? ORDER BY position, id").bind(parentId).all<Row>();
  return results.map(taskOf);
}

// ── Execution / Rex runs & Hurven migration ──

type RunRow = {
  task_id: number; repo: string; issue_number: number | null; checkout: string; worktree: string; branch: string;
  machine: string; agent: string; session: string; pane: string; publish_key: string | null;
  claimed_by: string; claimed_at: number | null; updated_at: number;
  status?: string | null; run_id?: string | null; pr?: string | null; started_at?: number | null;
};

const statusOf = (s: unknown): RunStatus => ((RUN_STATUSES as readonly string[]).includes(String(s)) ? (s as RunStatus) : "");
/** A PR link as kept: https only, else nothing. */
const prOf = (s: unknown) => (typeof s === "string" && /^https:\/\/[^\s"'<>]{1,290}$/.test(s.trim()) ? s.trim() : "");
const runIdOf = (s: unknown) => (typeof s === "string" && /^[\w-]{1,80}$/.test(s) ? s : "");

const runRowOf = (r: RunRow): TaskRun => ({
  taskId: Number(r.task_id),
  status: statusOf(r.status),
  runId: runIdOf(r.run_id),
  pr: prOf(r.pr),
  startedAt: r.started_at == null ? null : Number(r.started_at),
  repo: r.repo ?? "",
  issueNumber: r.issue_number == null ? null : Number(r.issue_number),
  checkout: r.checkout ?? "",
  worktree: r.worktree ?? "",
  branch: r.branch ?? "",
  machine: r.machine ?? "",
  agent: r.agent ?? "",
  session: r.session ?? "",
  pane: r.pane ?? "",
  publishKey: r.publish_key ?? null,
  claimedBy: r.claimed_by ?? "",
  claimedAt: r.claimed_at == null ? null : Number(r.claimed_at),
  updatedAt: Number(r.updated_at),
});

export async function runOf(db: D1, taskId: number): Promise<TaskRun | undefined> {
  const r = await db.prepare("SELECT * FROM tasks_runs WHERE task_id = ?").bind(taskId).first<RunRow>();
  return r ? runRowOf(r) : undefined;
}

export async function upsertRun(db: D1, taskId: number, patch: Partial<Omit<TaskRun, "taskId" | "updatedAt">>, now: number): Promise<TaskRun> {
  const cur = await runOf(db, taskId);
  const next: TaskRun = {
    taskId,
    status: patch.status !== undefined ? statusOf(patch.status) : (cur?.status ?? ""),
    runId: patch.runId !== undefined ? runIdOf(patch.runId) : (cur?.runId ?? ""),
    pr: patch.pr !== undefined ? prOf(patch.pr) : (cur?.pr ?? ""),
    startedAt: patch.startedAt !== undefined ? patch.startedAt : (cur?.startedAt ?? null),
    repo: patch.repo !== undefined ? repoOf(patch.repo) : (cur?.repo ?? ""),
    issueNumber: patch.issueNumber !== undefined ? patch.issueNumber : (cur?.issueNumber ?? null),
    checkout: patch.checkout !== undefined ? clean(patch.checkout, 140) : (cur?.checkout ?? ""),
    worktree: patch.worktree !== undefined ? clean(patch.worktree, 300) : (cur?.worktree ?? ""),
    branch: patch.branch !== undefined ? clean(patch.branch, 160) : (cur?.branch ?? ""),
    machine: patch.machine !== undefined ? clean(patch.machine, 120) : (cur?.machine ?? ""),
    agent: patch.agent !== undefined ? clean(patch.agent, 60) : (cur?.agent ?? ""),
    session: patch.session !== undefined ? clean(patch.session, 160) : (cur?.session ?? ""),
    pane: patch.pane !== undefined ? clean(patch.pane, 120) : (cur?.pane ?? ""),
    publishKey: patch.publishKey !== undefined ? patch.publishKey : (cur?.publishKey ?? null),
    claimedBy: patch.claimedBy !== undefined ? clean(patch.claimedBy, 80) : (cur?.claimedBy ?? ""),
    claimedAt: patch.claimedAt !== undefined ? patch.claimedAt : (cur?.claimedAt ?? null),
    updatedAt: now,
  };
  await db
    .prepare(
      `INSERT INTO tasks_runs (task_id, repo, issue_number, checkout, worktree, branch, machine, agent, session, pane, publish_key, claimed_by, claimed_at, updated_at, status, run_id, pr, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         repo = excluded.repo, issue_number = excluded.issue_number, checkout = excluded.checkout,
         worktree = excluded.worktree, branch = excluded.branch, machine = excluded.machine,
         agent = excluded.agent, session = excluded.session, pane = excluded.pane,
         publish_key = excluded.publish_key, claimed_by = excluded.claimed_by, claimed_at = excluded.claimed_at,
         updated_at = excluded.updated_at, status = excluded.status, run_id = excluded.run_id,
         pr = excluded.pr, started_at = excluded.started_at`,
    )
    .bind(next.taskId, next.repo, next.issueNumber, next.checkout, next.worktree, next.branch, next.machine, next.agent, next.session, next.pane, next.publishKey, next.claimedBy, next.claimedAt, next.updatedAt, next.status, next.runId, next.pr, next.startedAt)
    .run();
  return next;
}

/** The runs that are going or handed back (not done, not plain claims), for rows and Today: a month at most. */
export async function liveRuns(db: D1, now: number): Promise<TaskRun[]> {
  const { results } = await db
    .prepare("SELECT * FROM tasks_runs WHERE status IN ('starting', 'running', 'handed-off') AND updated_at > ? ORDER BY updated_at DESC LIMIT 200")
    .bind(now - 30 * 86_400_000)
    .all<RunRow>();
  return (results ?? []).map(runRowOf);
}

type HurvenRow = {
  id: number; title: string; notes: string; status: string; priority: string;
  repo: string | null; number: number | null; checkout: string | null; worktree: string | null; branch: string | null;
  machine: string | null; agent: string | null; session: string | null; pane: string | null; updated_at: number;
};

const HURVEN_STATUS: Record<string, Status> = { inbox: "inbox", ready: "next", working: "doing", review: "waiting", parked: "inbox", done: "done" };

async function hasHurvenTable(db: D1): Promise<boolean> {
  const r = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hurven_tasks'").first<{ name: string }>().catch(() => null);
  return !!r;
}

export async function hurvenPendingCount(db: D1): Promise<number> {
  if (!(await hasHurvenTable(db))) return 0;
  const { results: src } = await db.prepare("SELECT source FROM tasks_items WHERE source LIKE 'hurven:%'").all<{ source: string }>();
  const had = new Set(src.map((r) => r.source));
  const { results } = await db.prepare("SELECT id FROM hurven_tasks").all<{ id: number }>();
  return results.filter((r) => !had.has(`hurven:${r.id}`)).length;
}

/** One-time idempotent import of rows from `hurven_tasks` (using `source = 'hurven:<id>'`). */
export async function importHurven(db: D1, who: string, now: number): Promise<Task[]> {
  if (!(await hasHurvenTable(db))) return [];
  const { results: src } = await db.prepare("SELECT source FROM tasks_items WHERE source LIKE 'hurven:%'").all<{ source: string }>();
  const had = new Set(src.map((r) => r.source));
  const { results } = await db.prepare("SELECT * FROM hurven_tasks ORDER BY id").all<HurvenRow>();
  const made: Task[] = [];
  for (const h of results) {
    const source = `hurven:${h.id}`;
    if (had.has(source)) continue;
    const title = clean(h.title, MAX_TITLE);
    if (!title) continue;
    const status = HURVEN_STATUS[h.status] ?? "inbox";
    const priority = isPriority(h.priority) ? h.priority : "normal";
    const repo = repoOf(h.repo ?? "");
    const links: TaskLink[] = repo && h.number ? [{ kind: "issue", ref: `${repo}#${h.number}`, label: `Issue #${h.number}` }] : [];
    const createdAt = Number(h.updated_at) || now;
    const res = await db
      .prepare(
        "INSERT OR IGNORE INTO tasks_items (kind, title, notes, status, priority, area, repo, due, scheduled, review_on, waiting_on, created_by, assignee, private, links, meta, position, parent_id, source, created_at, updated_at, status_at, done_at) VALUES ('task', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '', ?, '', 0, ?, '{}', ?, NULL, ?, ?, ?, ?, ?) RETURNING id",
      )
      .bind(title, String(h.notes ?? "").slice(0, MAX_NOTES), status, priority, repo ? repo.split("/").pop()! : "", repo, who, JSON.stringify(links), made.length + 1, source, createdAt, createdAt, createdAt, status === "done" ? createdAt : null)
      .first<{ id: number }>();
    if (!res) continue;
    const id = Number(res.id);
    if (repo || h.number || h.checkout || h.worktree || h.branch || h.pane || h.session) {
      await upsertRun(db, id, {
        repo,
        issueNumber: h.number ?? null,
        checkout: h.checkout ?? "",
        worktree: h.worktree ?? "",
        branch: h.branch ?? "",
        machine: h.machine ?? "",
        agent: h.agent ?? "",
        session: h.session ?? "",
        pane: h.pane ?? "",
      }, now);
    }
    await addActivity(db, id, who, "created", `from Hurven (#${h.id})`, null, now);
    made.push((await getTask(db, id))!);
  }
  return made;
}
