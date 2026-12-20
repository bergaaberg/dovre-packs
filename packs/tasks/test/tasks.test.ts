/** Tasks (`tasks`): the quick-add parser, the store on a real SQLite, the lists, escaping, privacy, the acts' re-checks and My list's place. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { type AppEnv, type D1, html, type ListItem, type ListShare, type Pack, type PackContext } from "dovre/pack.ts";
import { assertFragment, assertInert, HOSTILE, openDb, packApp, testAgentLinks, testContext, testList } from "dovre/pack-testing.ts";
import { createTasksPack, newTaskOf, opPatch, previewOf } from "../index.ts";
import { blockedIds, bucketOf, filtered, listsOf, peopleOf, reviewOf } from "../lists.ts";
import { addDays, dateFrom, dayOf, isoDate, parseQuick, readDate } from "../parse.ts";
import { activityOf, addComment, addRelation, allRelations, createTask, getTask, hurvenPendingCount, idOf, importHurven, importTodos, label, linkOf, loadKept, MIGRATIONS, notImported, relationsFor, runOf, searchTasks, type Task, updateTask, upsertRun } from "../store.ts";
import { SCRIPT } from "../script.ts";
import { detailPage, dockView, listsPage, reviewPage, todayCard } from "../view.ts";

// Friday 2026-11-06.
const TODAY = "2026-11-06";
const NOW = Date.parse("2026-11-06T09:00:00Z");
const JS = "javascript:alert(1)";

// ── The quick-add line ──

test("parse: the example line", () => {
  const p = parseQuick("fix skribb mail retries tomorrow !high #skribb @maria due fri", TODAY);
  assert.deepEqual(p, { title: "fix skribb mail retries", status: "next", priority: "high", area: "skribb", assignee: "maria", scheduled: "2026-11-07", due: TODAY });
});

test("parse: a bare title goes to the inbox", () => {
  assert.deepEqual(parseQuick("  call the dentist  ", TODAY), { title: "call the dentist", status: "inbox", priority: "normal" });
});

test("parse: dates", () => {
  const s = (line: string) => parseQuick(`x ${line}`, TODAY).scheduled;
  assert.equal(s("today"), TODAY);
  assert.equal(s("tomorrow"), "2026-11-07");
  assert.equal(s("tmr"), "2026-11-07");
  assert.equal(s("fri"), TODAY, "a weekday is the next one, today counts (as My list reads it)");
  assert.equal(s("next fri"), "2026-11-13");
  assert.equal(s("fre"), TODAY);
  assert.equal(s("i dag"), TODAY);
  assert.equal(s("i morgen"), "2026-11-07");
  assert.equal(s("imorgen"), "2026-11-07");
  assert.equal(s("!"), TODAY);
  assert.equal(s("6.11"), TODAY);
  assert.equal(s("30.10."), "2027-10-30", "the next 30 October");
  assert.equal(s("31.2"), undefined, "no such day");
  assert.equal(s("monday"), "2026-11-09");
  assert.equal(s("Sat"), "2026-11-07");
  assert.equal(s("next week"), "2026-11-09");
  assert.equal(s("next tue"), "2026-11-10");
  assert.equal(s("in 3d"), "2026-11-09");
  assert.equal(s("in 2w"), "2026-11-20");
  assert.equal(s("in 3 days"), "2026-11-09");
  assert.equal(s("in 1m"), "2026-12-06");
  assert.equal(s("2026-12-24"), "2026-12-24");
  assert.equal(parseQuick("x in 1m", "2026-01-31").scheduled, "2026-02-28", "a month on keeps to the month's end");
  assert.equal(s("2026-02-30"), undefined, "not a real day");
  assert.equal(parseQuick("x 2026-02-30", TODAY).title, "x 2026-02-30");
  assert.equal(s("in 3 boxes"), undefined);
  assert.equal(parseQuick("put it in 3 boxes", TODAY).title, "put it in 3 boxes");
  assert.equal(s("in 999d"), undefined, "too far is text");
});

test("parse: due vs do-on, and the first of each counts", () => {
  const p = parseQuick("ship it due tomorrow mon #a #b !low !high @x @y", TODAY);
  assert.equal(p.due, "2026-11-07");
  assert.equal(p.scheduled, "2026-11-09");
  assert.equal(p.area, "a");
  assert.equal(p.priority, "low");
  assert.equal(p.assignee, "x");
  assert.equal(p.title, "ship it #b !high @y");
  assert.equal(parseQuick("pay due bills", TODAY).title, "pay due bills", "due without a date is text");
  assert.deepEqual(parseQuick("a today b tomorrow", TODAY), { title: "a today b", status: "next", priority: "normal", scheduled: "2026-11-07" }, "a date alone counts only at the end");
  assert.deepEqual(parseQuick("fix man page", TODAY), { title: "fix man page", status: "inbox", priority: "normal" });
  assert.equal(parseQuick("fix man page man", TODAY).scheduled, "2026-11-09");
  assert.equal(parseQuick("review the 2026-12-01 plan due mon", TODAY).title, "review the 2026-12-01 plan", "due counts anywhere");
  assert.equal(parseQuick("x constructor", TODAY).title, "x constructor");
  assert.equal(parseQuick("x !constructor !__proto__", TODAY).priority, "normal");
  assert.equal(parseQuick("x __proto__", TODAY).scheduled, undefined);
});

test("parse: priorities, people and waiting", () => {
  assert.equal(parseQuick("x !h", TODAY).priority, "high");
  assert.equal(parseQuick("x !3", TODAY).priority, "low");
  assert.equal(parseQuick("x !urgent", TODAY).title, "x !urgent");
  assert.equal(parseQuick("x @me", TODAY).assignee, "me");
  assert.equal(parseQuick("x @maria@acme.no", TODAY).assignee, "maria@acme.no");
  assert.equal(parseQuick("x #Skribb", TODAY).area, "skribb");
  assert.equal(parseQuick("x #", TODAY).title, "x #");
  const w = parseQuick("waiting:maria the contract #legal", TODAY);
  assert.equal(w.status, "waiting");
  assert.equal(w.waitingOn, "maria");
  assert.equal(w.title, "the contract");
  assert.equal(parseQuick("Waiting: invoice from bank", TODAY).status, "waiting");
  assert.equal(parseQuick("Waiting: invoice from bank", TODAY).waitingOn, undefined);
  assert.equal(parseQuick("not waiting: here", TODAY).status, "inbox");
});

test("parse: hostile and odd input stays text, cut to size", () => {
  const p = parseQuick(`${HOSTILE} #<b> @<img !high`, TODAY);
  assert.ok(p.title.includes("<script>"), "markup is text here: the views escape it");
  assert.equal(p.area, undefined, "#<b> is no area");
  assert.equal(p.assignee, undefined);
  assert.equal(parseQuick("a\u0000b‮c\nd\te", TODAY).title, "a b c d e");
  assert.equal(parseQuick("x".repeat(5000), TODAY).title.length, 200);
  assert.equal(parseQuick("", TODAY).title, "");
  assert.equal(parseQuick("#only !high tomorrow", TODAY).title, "");
  assert.equal(parseQuick(undefined, TODAY).title, "");
  assert.equal(parseQuick({ toString: () => "obj" }, TODAY).title, "obj");
  assert.equal(parseQuick("in", TODAY).title, "in");
  assert.equal(parseQuick("next", TODAY).title, "next");
  assert.equal(parseQuick("due", TODAY).title, "due");
  assert.equal(readDate([], TODAY), undefined);
  assert.equal(parseQuick("__proto__ constructor #__proto__", TODAY).area, undefined, "an area starts with a letter or digit");
});

test("dates: helpers", () => {
  assert.equal(isoDate("2026-11-06"), "2026-11-06");
  assert.equal(isoDate("1999-01-01"), undefined);
  assert.equal(isoDate("2026-13-01"), undefined);
  assert.equal(isoDate(42), undefined);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(dateFrom("next week", TODAY), "2026-11-09");
  assert.equal(dateFrom("fri soon", TODAY), undefined);
  assert.equal(dayOf(Date.parse("2026-11-06T23:30:00Z"), "Europe/Oslo"), "2026-11-07");
  assert.equal(dayOf(Date.parse("2026-11-06T23:30:00Z"), "Not/AZone"), "2026-11-06");
});

// ── The store ──

/** A fresh database with core's tables and this pack's, as core makes them from `migrations`. */
async function db(): Promise<D1> {
  const d = openDb().DB;
  for (const m of MIGRATIONS) await d.prepare(m).run();
  return d;
}

test("store: create, edit, status, comment, activity", async () => {
  const d = await db();
  const t = await createTask(d, newTaskOf(parseQuick("fix retries tomorrow #skribb !high due fri", TODAY), ""), "", NOW);
  assert.equal(t.id, 1);
  assert.equal(idOf("T-1"), 1);
  assert.equal(idOf("t1"), 1);
  assert.equal(idOf("#1"), 1);
  assert.equal(idOf("T-0"), undefined);
  assert.equal(idOf("1; DROP TABLE"), undefined);
  assert.equal(t.status, "next");
  assert.equal(t.scheduled, "2026-11-07");
  const r = await updateTask(d, t, { status: "doing", notes: "a\r\nb" }, "", NOW + 1000);
  assert.deepEqual(r.changed, ["edited the notes", "status next → doing"]);
  assert.equal(r.task.notes, "a\nb");
  assert.equal((await updateTask(d, r.task, { status: "doing" }, "", NOW + 2000)).changed.length, 0, "nothing changed, nothing written");
  const done = (await updateTask(d, r.task, { status: "done" }, "", NOW + 3000)).task;
  assert.equal(done.doneAt, NOW + 3000);
  const back = (await updateTask(d, done, { status: "next" }, "", NOW + 4000)).task;
  assert.equal(back.doneAt, null);
  await addComment(d, back, "", "looks good", NOW + 5000);
  await assert.rejects(() => addComment(d, back, "", "   ", NOW));
  const acts = await activityOf(d, t.id);
  assert.deepEqual(acts.map((a) => a.what), ["comment", "status", "status", "edited", "created"]);
  assert.equal(acts[0]!.text, "looks good");
  await assert.rejects(() => createTask(d, { title: "  " }, "", NOW));
});

test("store: search escapes LIKE and SQL; links are checked", async () => {
  const d = await db();
  await createTask(d, { title: "100% done_ish" }, "", NOW);
  await createTask(d, { title: "something else", notes: "mentions retries" }, "", NOW);
  assert.equal((await searchTasks(d, "%")).length, 1);
  assert.equal((await searchTasks(d, "_")).length, 1);
  assert.equal((await searchTasks(d, "retries")).length, 1, "notes count");
  assert.equal((await searchTasks(d, "' OR 1=1 --")).length, 0);
  assert.equal((await searchTasks(d, "")).length, 0);
  assert.deepEqual(linkOf("acme/shop#12"), { kind: "issue", ref: "acme/shop#12", label: undefined });
  assert.equal(linkOf("https://x.test/a?b=1")?.kind, "url");
  assert.equal(linkOf("signal:abc-1")?.ref, "abc-1");
  assert.equal(linkOf("/prs/acme/shop/3")?.kind, "page");
  assert.equal(linkOf(JS), undefined);
  assert.equal(linkOf("//evil.test/x"), undefined);
  assert.equal(linkOf("/\\evil.test"), undefined);
  assert.equal(linkOf("/a/../../etc"), undefined);
  assert.equal(linkOf("data:text/html,x"), undefined);
});

test("store: memory keeps open tasks and those closed lately", async () => {
  const d = await db();
  const a = await createTask(d, { title: "open" }, "", NOW);
  const b = await createTask(d, { title: "old done", status: "done" }, "", NOW - 30 * 86400_000);
  await createTask(d, { title: "new done", status: "done" }, "", NOW - 86400_000);
  const kept = await loadKept(d, NOW);
  assert.deepEqual(kept.map((t) => t.title).sort(), ["new done", "open"]);
  assert.ok(await getTask(d, b.id), "never deleted");
  assert.ok(a);
});

test("store: My list's items come over once, steps keep their initiative", async () => {
  const d = await db();
  const item = (id: number, parent: number | null, title: string, state: ListItem["state"], due: string | null): ListItem => ({ id, parent, title, notes: "", state, due, doneAt: state === "done" ? NOW : null });
  const items = [item(2, 1, `step ${HOSTILE}`, "next", null), item(1, null, "Launch", "doing", "2026-11-20"), item(3, null, "old", "done", null), item(9, null, "  ", "next", "not-a-date")];
  assert.equal((await notImported(d, items)).length, 4);
  const made = await importTodos(d, items, "", NOW);
  assert.deepEqual(made.map((t) => [t.title, t.status, t.due, t.parent]), [["Launch", "doing", "2026-11-20", null], ["old", "done", null, null], [`step ${HOSTILE}`, "next", null, 1]]);
  assert.equal(made[1]!.doneAt, NOW);
  assert.equal((await notImported(d, items)).length, 1, "only the one with no title is left");
  assert.equal((await importTodos(d, items, "", NOW)).length, 0, "never twice");
  const more = await importTodos(d, [...items, item(4, 1, "later step", "next", null)], "", NOW);
  assert.equal(more[0]!.parent, 1, "a step added later finds its imported initiative");
});

test("store: a step's step goes under its initiative (one level)", async () => {
  const d = await db();
  const top = await createTask(d, { title: "initiative" }, "", NOW);
  const step = await createTask(d, { title: "step", parent: top.id }, "", NOW);
  const deeper = await createTask(d, { title: "deeper", parent: step.id }, "", NOW);
  assert.equal(step.parent, top.id);
  assert.equal(deeper.parent, top.id);
  assert.equal((await createTask(d, { title: "orphan", parent: 999 }, "", NOW)).parent, null, "no such task: no parent");
});

// ── The lists ──

const T = (o: Partial<Task>): Task => ({
  id: 1, kind: "task", title: "t", notes: "", status: "next", priority: "normal", area: "", repo: "", due: null, scheduled: null, reviewOn: null, waitingOn: "", meta: {}, createdBy: "", assignee: "", assignedAt: null, assignedBy: "",
  private: false, links: [], parent: null, position: 0, createdAt: NOW, updatedAt: NOW, statusAt: NOW, doneAt: null, ...o,
});

test("lists: which list a task is on", () => {
  assert.equal(bucketOf(T({ status: "doing" }), TODAY), "now");
  assert.equal(bucketOf(T({ due: "2026-11-01" }), TODAY), "now");
  assert.equal(bucketOf(T({ scheduled: TODAY }), TODAY), "now");
  assert.equal(bucketOf(T({ status: "waiting", scheduled: TODAY }), TODAY), "waiting");
  assert.equal(bucketOf(T({ status: "waiting", due: TODAY }), TODAY), "now");
  assert.equal(bucketOf(T({ status: "inbox" }), TODAY), "inbox");
  assert.equal(bucketOf(T({ scheduled: "2026-12-01" }), TODAY), "later");
  assert.equal(bucketOf(T({ due: "2026-11-01", scheduled: "2026-11-07" }), TODAY), "later", "snoozed while overdue: it waits for that day");
  assert.equal(bucketOf(T({ due: TODAY, scheduled: "2026-11-09" }), TODAY), "later", "snoozed on its due day too");
  assert.equal(bucketOf(T({ status: "doing", scheduled: "2026-11-09" }), TODAY), "now", "what I'm doing stays now");
  assert.equal(bucketOf(T({ status: "done" }), TODAY), "closed");
  const l = listsOf([T({ id: 1, priority: "low", due: TODAY }), T({ id: 2, priority: "high", due: TODAY }), T({ id: 3, status: "doing" })], TODAY, NOW);
  assert.deepEqual(l.now.map((t) => t.id), [3, 2, 1]);
  const r = reviewOf([T({ id: 1, status: "waiting", statusAt: NOW - 8 * 86400_000 }), T({ id: 2, status: "waiting" }), T({ id: 3, status: "done", doneAt: NOW - 1000 })], TODAY, NOW);
  assert.deepEqual(r.stale.map((t) => t.id), [1]);
  assert.deepEqual(r.done.map((t) => t.id), [3]);
});

test("lists: snooze and the one-click buttons", () => {
  assert.deepEqual(opPatch("snooze", T({ status: "doing" }), TODAY), { scheduled: "2026-11-07", status: "next" });
  for (const op of ["snooze", "week"]) {
    const t = T({ due: "2026-11-01" });
    assert.equal(bucketOf({ ...t, ...opPatch(op, t, TODAY) }, TODAY), "later", `${op} on an overdue task moves it off Now`);
  }
  assert.deepEqual(opPatch("week", T({ status: "waiting" }), TODAY), { scheduled: "2026-11-09" });
  assert.deepEqual(opPatch("done", T({}), TODAY), { status: "done" });
  assert.equal(opPatch("rm -rf", T({}), TODAY), undefined);
});

test("privacy: a private task is its maker's alone in every list", () => {
  const ann = "ann@acme.no", bob = "bob@acme.no";
  const ts = [T({ id: 1, title: "shared", createdBy: ann }), T({ id: 2, title: "ann's secret", createdBy: ann, private: true, assignee: "bob" })];
  assert.deepEqual(filtered(ts, bob, {}).map((t) => t.id), [1]);
  assert.deepEqual(filtered(ts, bob, { who: "mine" }).map((t) => t.id), [], "assigned to bob, still ann's alone");
  assert.deepEqual(filtered(ts, ann, {}).map((t) => t.id), [1, 2]);
  assert.deepEqual(filtered(ts, "", {}).map((t) => t.id), [1], "nobody (a background read) sees none");
  assert.deepEqual(peopleOf(ts, bob), [ann], "nor does its assignee show up through it");
  assert.deepEqual(filtered(ts, ann, { who: "mine" }).map((t) => t.id), [1]);
});

// ── Views escape everything ──

const EVIL = (o: Partial<Task> = {}): Task =>
  T({ id: 7, title: HOSTILE, notes: `${HOSTILE}\n\n[x](${JS})`, area: HOSTILE, assignee: HOSTILE, waitingOn: HOSTILE, status: "waiting", due: "2026-11-01", createdBy: HOSTILE, links: [{ kind: "url", ref: JS, label: HOSTILE }, { kind: "page", ref: "//evil.test", label: "p" }, { kind: "issue", ref: "a/b#1" }], ...o });

test("views: hostile text stays text, javascript: links don't get through", async () => {
  const v = { today: TODAY, viewer: "", team: true };
  const t = EVIL();
  const outs: [string, string][] = [
    ["lists", String(await listsPage({ ...v, lists: listsOf([t, EVIL({ id: 8, status: "doing" }), EVIL({ id: 9, status: "done", doneAt: NOW })], TODAY, NOW), filter: { area: HOSTILE, who: HOSTILE }, areas: [HOSTILE], people: [HOSTILE, "x"], back: "/tasks", error: HOSTILE }))],
    ["review", String(await reviewPage({ ...v, inbox: [t], stale: [t], overdue: [t], done: [t] }))],
    ["detail", String(await detailPage({ ...v, task: t, activity: [{ id: 1, taskId: 7, at: NOW, who: HOSTILE, what: HOSTILE, detail: HOSTILE, text: HOSTILE }], error: HOSTILE, forgeHost: "github.com" }))],
    ["card", String(await todayCard({ ...v, now: [t], inbox: 1, overdue: 1 }))],
    ["dock", String(await dockView({ ...v, now: [t], error: HOSTILE }))],
  ];
  for (const [name, out] of outs) {
    assertInert(name, out);
    assertFragment(name, out);
    assert.ok(!/href="javascript:/i.test(out), `${name}: a javascript: link got through`);
    assert.ok(!out.includes('href="//evil.test'), `${name}: a protocol-relative link got through`);
  }
  assert.match(outs[2]![1], /href="https:\/\/github\.com\/a\/b\/issues\/1"/);
});

// ── The pack ──

function ctxFor(d: D1, over: Partial<PackContext> = {}) {
  const published: string[] = [];
  return { ctx: testContext({ db: d, env: { TZ_NAME: "UTC" }, publish: (t: string[]) => void published.push(...t), ...over }, { id: "tasks" }), published };
}

async function seeded() {
  const d = await db();
  const pack = createTasksPack({ now: () => NOW });
  const { ctx, published } = ctxFor(d);
  await createTask(d, { title: "shared overdue", due: "2026-11-01", notes: "shared notes", status: "next" }, "", NOW);
  await createTask(d, { title: "SECRET overdue thing", due: "2026-11-01", notes: "SECRET notes", private: true, status: "doing" }, "ann@acme.no", NOW);
  await createTask(d, { title: "doing now", status: "doing", area: "skribb" }, "", NOW);
  await pack.refresh!(ctx);
  return { d, pack, ctx, published };
}

test("pack: bino, needs, pulse, finds and lookups never show a private task", async () => {
  const { pack, ctx, published } = await seeded();
  assert.ok(published.includes("tasks"));
  const bino = pack.bino!(ctx);
  assert.match(bino, /T-1 \[next, due 2026-11-01 \(overdue\)\]: shared overdue/);
  assert.match(bino, /doing now/);
  assert.ok(!bino.includes("SECRET"));
  assert.ok(!bino.includes("notes"), "never the notes");
  const needs = pack.needs!(ctx);
  assert.deepEqual(needs.map((n) => n.key), ["tasks-overdue-1-2026-11-01"]);
  assert.deepEqual(pack.pulse!(ctx), { asking: 1 });
  assert.ok(!JSON.stringify(pack.finds!(ctx)).includes("SECRET"));
  assert.ok(JSON.stringify(pack.finds!({ ...ctx, viewer: () => "ann@acme.no" })).includes("SECRET"), "its maker finds it");
  assert.ok(!JSON.stringify(pack.finds!({ ...ctx, viewer: () => "bob@acme.no" })).includes("SECRET"));
  assert.ok(!JSON.stringify(pack.brief!(ctx)).includes("SECRET"));
  const look = Object.fromEntries(pack.lookups!(ctx).map((l) => [l.kind, l]));
  for (const [kind, args] of [["list", {}], ["list", { status: "doing" }], ["list", { due: "overdue" }], ["search", { q: "SECRET" }], ["search", { q: "overdue" }], ["task", { id: "T-2" }]] as const) {
    const out = await look[kind]!.run({ ...args }, ctx);
    assert.ok(!out.includes("SECRET"), `${kind} ${JSON.stringify(args)}: ${out}`);
  }
  assert.match(await look.task!.run({ id: "T-1" }, ctx), /## Notes\nshared notes/);
  assert.match(await look.list!.run({ area: "skribb" }, ctx), /T-3/);
  assert.match(await look.list!.run({ status: "bogus" }, ctx), /no status/);
  assert.match(await look.list!.run({ due: "<script>" }, ctx), /isn't a due window/);
});

test("needs: a task due today or tomorrow reminds once; a handover shows where there's a team, never a private one", async () => {
  const d = await db();
  const pack = createTasksPack({ now: () => NOW });
  await createTask(d, { title: "due tomorrow", due: "2026-11-07", assignee: "kari@acme.no" }, "ola@acme.no", NOW - 3600_000);
  await createTask(d, { title: "due today", due: TODAY, priority: "high" }, "ola@acme.no", NOW);
  await createTask(d, { title: "due next week", due: "2026-11-13" }, "ola@acme.no", NOW);
  await createTask(d, { title: "SECRET due tomorrow", due: "2026-11-07", assignee: "kari@acme.no", private: true }, "ola@acme.no", NOW);
  await createTask(d, { title: "took it myself", assignee: "ola" }, "ola@acme.no", NOW);
  await createTask(d, { title: "given long ago", assignee: "kari" }, "ola@acme.no", NOW - 4 * 86400_000);
  const closed = await createTask(d, { title: "done already", due: TODAY, assignee: "kari" }, "ola@acme.no", NOW);
  await updateTask(d, closed, { status: "done" }, "kari@acme.no", NOW);
  const local = ctxFor(d).ctx;
  await pack.refresh!(local);
  assert.deepEqual(pack.needs!(local).map((n) => n.key), ["tasks-due-2-2026-11-06", "tasks-due-1-2026-11-07"], "alone, nobody is handed anything");
  const team = ctxFor(d, { hosted: true }).ctx;
  const needs = pack.needs!(team);
  assert.deepEqual(needs.map((n) => `${n.key} ${n.ring}`), ["tasks-due-2-2026-11-06 tasks-due", "tasks-due-1-2026-11-07 tasks-due", `tasks-assigned-1-${NOW - 3600_000} tasks-assigned`]);
  assert.equal(needs[0]!.title, "T-2 is due today: due today");
  assert.equal(needs[0]!.tone, "warn");
  assert.equal(needs[1]!.title, "T-1 is due tomorrow: due tomorrow");
  assert.equal(needs[1]!.tone, "neutral");
  assert.equal(needs[2]!.title, "T-1 is yours: due tomorrow");
  assert.equal(needs[2]!.line, "From ola");
  assert.equal(needs[2]!.person, "kari@acme.no", "given to an address: hers alone");
  assert.ok(needs.slice(0, 2).every((n) => n.person === undefined), "a due reminder is everyone's");
  assert.ok(!JSON.stringify(needs).includes("SECRET"));
  for (const n of needs) assert.ok(pack.manifest.rings!.some((r) => r.kind === n.ring && r.off), `${n.ring} is a ring of its own, off until switched on`);

  // Given to a name, not an address: nobody's sign-in, so everyone's, saying whose. Five for each person at most.
  const byName = await createTask(d, { title: "by name", assignee: "Per" }, "ola@acme.no", NOW);
  for (let i = 0; i < 6; i++) await createTask(d, { title: `more ${i}`, assignee: "Kari@acme.no" }, "ola@acme.no", NOW + i);
  await pack.refresh!(team);
  const handed = pack.needs!(team).filter((n) => n.ring === "tasks-assigned");
  assert.deepEqual(handed.filter((n) => !n.person).map((n) => n.title), [`T-${byName.id} is Per's: by name`]);
  assert.equal(handed.filter((n) => n.person === "kari@acme.no").length, 5, "her five newest");
  assert.ok(handed.every((n) => !n.person || n.title.includes("is yours")));

  // Handed on: a new handover, by whoever did it. Handed to no one: none.
  const t1 = (await getTask(d, 1))!;
  assert.equal(t1.assignedBy, "ola@acme.no");
  const on = await updateTask(d, t1, { assignee: "per@acme.no" }, "kari@acme.no", NOW + 1000);
  assert.deepEqual([on.task.assignedAt, on.task.assignedBy], [NOW + 1000, "kari@acme.no"]);
  const off = await updateTask(d, on.task, { assignee: "" }, "per@acme.no", NOW + 2000);
  assert.deepEqual([off.task.assignedAt, off.task.assignedBy], [null, ""]);
  const same = await updateTask(d, off.task, { title: "renamed" }, "per@acme.no", NOW + 3000);
  assert.equal(same.task.assignedAt, null, "another edit isn't a handover");
});

test("review: ticked rows are changed together, each checked and logged on its own", async () => {
  const pack = createTasksPack();
  const app = packApp([pack]);
  for (const q of ["one", "two", "three", `${HOSTILE} four`]) await app.post("/tasks", { q });
  const page = await (await app.get("/tasks/review")).text();
  assertInert("review with tickboxes", page);
  assert.match(page, /<form id="tasks-bulk" method="post" action="\/tasks\/bulk">/);
  assert.equal(page.match(/class="pick" form="tasks-bulk" name="pick"/g)?.length, 4);
  assert.match(page, /name="pick" value="2" aria-label="Pick T-2"/);

  assert.equal((await app.post("/tasks/bulk", "pick=1&pick=2&op=next", { origin: "https://evil.test" })).status, 403);
  assert.equal((await app.post("/tasks/bulk", "op=next&back=/tasks/review")).headers.get("location"), "/tasks/review?e=pick", "nothing ticked");
  assert.equal((await app.post("/tasks/bulk", "pick=1&op=reopen&back=/tasks/review")).headers.get("location"), "/tasks/review?e=pick", "not a bulk button's op");
  assert.match(await (await app.get("/tasks/review?e=pick")).text(), /Tick the tasks first/);

  const done = await app.post("/tasks/bulk", "pick=1&pick=2&pick=2&pick=99&pick=%3Cscript%3E&pick=1%3B+DROP&op=next&back=https%3A%2F%2Fevil.test");
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), "/tasks");
  const status = () => Object.fromEntries(pack.kept().map((t) => [t.id, t.status]));
  assert.deepEqual(status(), { 1: "next", 2: "next", 3: "inbox", 4: "inbox" });
  await app.post("/tasks/bulk", "pick=3&pick=1&op=drop&back=/tasks/review");
  await app.post("/tasks/bulk", "pick=3&op=next&back=/tasks/review");
  assert.deepEqual(status(), { 1: "dropped", 2: "next", 3: "dropped", 4: "inbox" }, "a closed task isn't picked up again from an old page");
  const acts = (await app.db.DB.prepare("SELECT kind, target FROM actions WHERE kind = 'tasks.status' ORDER BY id").all<{ kind: string; target: string }>()).results.map((r: { target: string }) => r.target);
  assert.deepEqual(acts, ["T-1", "T-2", "T-3", "T-1"]);
});

test("keys: the script moves by j and k and ticks by x, never while typing", () => {
  assert.match(SCRIPT, /e\.key === "j" \? 1 : e\.key === "k" \? -1 : 0/);
  assert.ok(SCRIPT.includes('closest("input:not([type=checkbox]), textarea, select, [contenteditable]'), "a ticked box still moves on");
  assert.match(SCRIPT, /e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/);
  assert.doesNotThrow(() => new Function(SCRIPT), "it parses");
});

test("pack: Today's card is for whoever's looking", async () => {
  const { pack, ctx } = await seeded();
  const card = async (who: string | undefined) => String((await pack.today!({ ...ctx, viewer: () => who }))[0]!.render);
  assert.ok((await card("ann@acme.no")).includes("SECRET"), "its maker sees it");
  assert.ok(!(await card("bob@acme.no")).includes("SECRET"));
  assert.ok(!(await card(undefined)).includes("SECRET"));
  assertFragment("card", await card("ann@acme.no"));
});


test("routes: quick-add, a task's page, the buttons, the Origin guard, hostile titles", async () => {
  const pack = createTasksPack();
  const app = packApp([pack]);
  const list = await app.get("/tasks");
  assert.equal(list.status, 200);
  assert.match(await list.text(), /data-tasks-q/);

  const parsed = await (await app.get(`/tasks/parse?q=${encodeURIComponent("ship it tomorrow #skribb !high")}`)).json();
  assert.equal(parsed.title, "ship it");
  assert.ok(parsed.bits.includes("#skribb"));
  assert.deepEqual(previewOf(parseQuick("x", TODAY), TODAY), { title: "x", bits: [] });

  const cross = await app.post("/tasks", { q: "from elsewhere" }, { origin: "https://evil.test" });
  assert.equal(cross.status, 403);
  const noOrigin = await app.post("/tasks", { q: "no origin" }, { origin: "" });
  assert.notEqual(noOrigin.status, 303, "a write must say it comes from this app");

  const add = await app.post("/tasks", { q: `${HOSTILE} #home`, back: "https://evil.test/" });
  assert.equal(add.status, 303);
  assert.equal(add.headers.get("location"), "/tasks", "back goes only to the pack's own pages");
  const empty = await app.post("/tasks", { q: "#home !high", back: "/tasks?area=home" });
  assert.equal(empty.headers.get("location"), "/tasks?area=home&e=title");

  const page = await (await app.get("/tasks")).text();
  assertInert("lists page", page);
  assert.match(page, /T-1/);
  const detail = await app.get("/tasks/1");
  assert.equal(detail.status, 301, "the id's own spelling");
  const t1 = await app.get("/tasks/T-1");
  assert.equal(t1.status, 200);
  assertInert("detail page", await t1.text());
  assert.equal((await app.get("/tasks/T-99")).status, 404);
  assert.equal((await app.get("/tasks/%3Cscript%3E")).status, 404);

  assert.equal((await app.post("/tasks/T-1/do", { op: "start", back: "/tasks" })).status, 303);
  assert.equal(pack.kept().find((t) => t.id === 1)?.status, "doing");
  await app.post("/tasks/T-1/edit", { title: "renamed", notes: `# hi\n\n${HOSTILE}`, due: "2026-12-01", scheduled: "not-a-date", edit: "1" });
  assert.equal(pack.kept()[0]?.title, "renamed");
  assert.equal(pack.kept()[0]?.due, "2026-12-01");
  assert.equal((await app.post("/tasks/T-1/links", { op: "add", ref: JS })).headers.get("location"), "/tasks/T-1?e=link");
  await app.post("/tasks/T-1/links", { op: "add", ref: "acme/shop#3", label: HOSTILE });
  await app.post("/tasks/T-1/comment", { text: HOSTILE });
  const full = await (await app.get("/tasks/T-1")).text();
  assertInert("detail page, filled in", full);
  assert.match(full, /acme\/shop\/issues\/3/);
  assert.equal((await app.get("/tasks/review")).status, 200);
  assertInert("review", await (await app.get("/tasks/review")).text());
  assert.equal((await app.get("/tasks/dock")).status, 200);
  const acts = (await app.db.DB.prepare("SELECT kind FROM actions WHERE kind LIKE 'tasks.%' ORDER BY id").all<{ kind: string }>()).results.map((r: { kind: string }) => r.kind);
  assert.deepEqual(acts, ["tasks.create", "tasks.status", "tasks.edit", "tasks.edit", "tasks.comment"]);
});

/** A stand-in for core's My list: a pack `todo` sharing a list, as core's does. */
function myListPack(list: ListShare): Pack {
  return { manifest: { api: "2.3", id: "todo", name: "My list", description: "x", domain: "personal" }, shares: () => ({ list }), routes: (app) => void app.get("/todo", (c) => c.text("my list")) };
}

test("My list's place: held off, its readers read Tasks, its items come over in one click, logged; other packs' proposals show", async () => {
  const old = testList();
  await old.add({ title: "from my list" });
  await old.add({ title: `step ${HOSTILE}`, parent: 1 });
  const proposer = { manifest: { api: "2.0", id: "proposer", name: "Proposer", description: "x", domain: "work" as const }, slots: () => ({ "todo.proposals": () => html`<p class="t3">proposed ${HOSTILE}</p>` }) };
  const pack = createTasksPack();
  const app = packApp([myListPack(old), pack, proposer]);
  await app.ready;
  assert.equal((await app.get("/todo")).status, 404, "My list is held off");
  const page = await (await app.get("/tasks")).text();
  assert.match(page, /My list has 2 items/);
  assert.match(page, /proposed /);
  assertInert("lists with proposals", page);
  assert.equal((await app.post("/tasks/import", {})).status, 303);
  const after = await (await app.get("/tasks")).text();
  assert.doesNotMatch(after, /My list has/);
  assert.match(after, /from my list/);
  assert.equal(pack.kept().find((t) => t.title.startsWith("step"))?.parent, pack.kept().find((t) => t.title === "from my list")?.id);
  assert.equal((await old.items()).length, 2, "My list keeps its items");
  const log = (await app.db.DB.prepare("SELECT kind, detail FROM actions WHERE kind = 'tasks.import'").all<{ kind: string; detail: string }>()).results;
  assert.deepEqual(log.map((l: { kind: string; detail: string }) => ({ ...l })), [{ kind: "tasks.import", detail: "2 items" }]);
  assert.equal((await app.post("/tasks/import", {})).status, 303);
  assert.equal(pack.kept().length, 2, "never twice");
});

test("My list's place: the list share reads and adds tasks, for whoever's asking", async () => {
  const { d, pack, ctx } = await seeded();
  const share = (who?: string) => pack.shares!({ ...ctx, viewer: () => who }).list!;
  const mine = await share().items();
  assert.deepEqual(mine.map((i) => [i.id, i.state]), [[1, "next"], [3, "doing"]], "a private task isn't anyone else's");
  assert.ok((await share("ann@acme.no").items()).some((i) => i.title.includes("SECRET")), "its maker reads it");
  assert.equal(await share().get(2), undefined);
  assert.equal((await share().get(1))?.title, "shared overdue");
  const added = await share().add({ title: `put on my list ${HOSTILE}`, due: "2026-11-20", state: "waiting", parent: 1 });
  assert.deepEqual([added?.state, added?.due, added?.parent], ["waiting", "2026-11-20", 1]);
  assert.equal(await share().add({ title: "   " }), undefined);
  assert.equal((await share().add({ title: "x", due: "soon", state: "bogus" as ListItem["state"] }))?.state, "next");
  assert.equal(share().href(4), "/tasks/T-4");
  const log = (await d.prepare("SELECT kind FROM actions WHERE kind = 'tasks.create'").all<{ kind: string }>()).results;
  assert.equal(log.length, 2);
  const t = await getTask(d, 1);
  await updateTask(d, t!, { status: "dropped" }, "", NOW);
  await pack.refresh!(ctx);
  assert.ok(!(await share().items()).some((i) => i.id === 1), "dropped isn't on the list");
  const inbox = await createTask(d, { title: "inbox thing" }, "", NOW);
  assert.equal((await share().get(inbox.id))?.state, "next", "the inbox reads as next");
});

test("orient and MCP tools: next, claim, and handoff respect privacy, status transitions, and PR links", async () => {
  const { d, pack, ctx } = await seeded();
  const orient = pack.orient!(ctx);
  const briefSkribb = await orient.brief!("owner/skribb");
  assert.match(briefSkribb ?? "", /T-3.*doing now/);
  assert.ok(!briefSkribb?.includes("SECRET"));
  assert.equal(await orient.brief!("unknown-repo"), undefined);
  const orientNext = await orient.next!({ area: "skribb" });
  assert.equal(orientNext.length, 1);
  assert.match(orientNext[0]!, /T-3/);

  const tools = Object.fromEntries(pack.tools!(ctx).map((t) => [t.name, t]));
  assert.equal(tools.next!.readOnly, true);
  assert.notEqual(tools.claim!.readOnly, true);
  assert.notEqual(tools.handoff!.readOnly, true);

  const call = { run: "r1", repo: "skribb", cwd: "/code/skribb" };
  const nextRes = await tools.next!.run({ area: "skribb" }, ctx, call);
  assert.match(nextRes.text, /T-3.*doing now/);
  assert.ok(!nextRes.text.includes("SECRET"));

  const privClaim = await tools.claim!.run({ id: "T-2", agent: "claude" }, ctx, call);
  assert.equal(privClaim.error, true);

  const claimed = await tools.claim!.run({ id: "T-1", agent: "claude", note: "working in wt-1" }, ctx, call);
  assert.ok(!claimed.error);
  assert.match(claimed.text, /# T-1 \(Task\): shared overdue\nStatus: doing/);
  assert.match(claimed.text, /claimed[\s\S]*working in wt-1/);
  assert.equal((await getTask(d, 1))?.status, "doing");

  const badPr = await tools.handoff!.run({ id: "T-1", summary: "done", pr: "javascript:alert(1)" }, ctx, call);
  assert.equal(badPr.error, true);
  const privHandoff = await tools.handoff!.run({ id: "T-2", summary: "nope" }, ctx, call);
  assert.equal(privHandoff.error, true);

  const handed = await tools.handoff!.run({
    id: "T-1",
    summary: "Fixed retry loop; needs review.",
    status: "waiting",
    waiting_on: "review",
    pr: "https://github.com/acme/skribb/pull/42",
    agent: "claude",
  }, ctx, call);
  assert.ok(!handed.error);
  assert.match(handed.text, /T-1 \(waiting\)/);
  const after = await getTask(d, 1);
  assert.equal(after?.status, "waiting");
  assert.equal(after?.waitingOn, "review");
  assert.ok(after?.links.some((l) => l.kind === "url" && l.ref === "https://github.com/acme/skribb/pull/42" && l.label === "PR"));
  const acts = await activityOf(d, 1, 10);
  assert.ok(acts.some((a) => a.what === "handoff" && a.text === "Fixed retry loop; needs review."));

  const closedClaim = await tools.claim!.run({ id: "T-1", agent: "codex" }, ctx, call);
  assert.ok(!closedClaim.error, "waiting task is still open and claimable");
  await tools.handoff!.run({ id: "T-1", summary: "shipped", status: "done" }, ctx, call);
  const doneClaim = await tools.claim!.run({ id: "T-1", agent: "codex" }, ctx, call);
  assert.equal(doneClaim.error, true, "done task cannot be claimed");
});

// ── Bespoke Work & Decision tracker (#188) ──

async function seedRecords(d: D1) {
  const pm = await createTask(d, { kind: "pm", title: "Ship v2 billing", repo: "acme/web", area: "billing", status: "doing", notes: "Umbrella initiative" }, "owner", NOW);
  const adr = await createTask(d, {
    kind: "adr",
    title: "Use SQLite WAL",
    repo: "acme/web",
    area: "billing",
    status: "done",
    reviewOn: TODAY,
    meta: { context: "Need single-node writes", decision: "Enable WAL", consequences: "Single writer" },
  }, "owner", NOW);
  const dec = await createTask(d, { kind: "decision", title: "Charge yearly upfront", area: "billing", status: "waiting", reviewOn: TODAY, meta: { options: "Monthly vs Annual", decider: "andreas", rationale: "Predictable ARR" } }, "owner", NOW);
  const aud = await createTask(d, { kind: "audit", title: "Audit webhook auth", repo: "acme/web", status: "next", reviewOn: "2026-11-01", meta: { scope: "POST /hooks", evidence: "Missing replay guard" } }, "owner", NOW);
  const bug = await createTask(d, { kind: "bug", title: "Retry storms on 502", repo: "acme/web", area: "billing", status: "next", priority: "high", parent: pm.id, meta: { severity: "sev1", repro: "Trigger 502", component: "retry" } }, "owner", NOW);
  const task = await createTask(d, { kind: "task", title: "Add exponential jitter", repo: "acme/web", area: "billing", status: "next", scheduled: TODAY, parent: pm.id }, "owner", NOW);
  const priv = await createTask(d, { kind: "decision", title: "SECRET salary memo", repo: "acme/web", status: "next", reviewOn: TODAY, private: true }, "ann@acme.no", NOW);
  return { pm, adr, dec, aud, bug, task, priv };
}

test("parse: typed record prefixes and review date preserve plain-task defaults", () => {
  const plain = parseQuick("buy milk", TODAY);
  assert.equal(plain.kind, undefined);
  assert.equal(newTaskOf(plain, "").kind, undefined);

  for (const [input, expectedKind, expectedTitle] of [
    ["bug: login crashes on safari #web", "bug", "login crashes on safari"],
    ["pm: Q1 onboarding overhaul review 2026-12-01", "pm", "Q1 onboarding overhaul"],
    ["init: unify auth flows", "pm", "unify auth flows"],
    ["initiative: unify auth flows", "pm", "unify auth flows"],
    ["adr: move queues to D1 review 2026-11-13", "adr", "move queues to D1"],
    ["dec: raise pro tier pricing", "decision", "raise pro tier pricing"],
    ["decision: raise pro tier pricing", "decision", "raise pro tier pricing"],
    ["audit: verify CSRF headers", "audit", "verify CSRF headers"],
  ] as const) {
    const p = parseQuick(input, TODAY);
    assert.equal(p.kind, expectedKind, input);
    assert.equal(p.title, expectedTitle, input);
  }
  const rev = parseQuick("adr: pick runtime review tomorrow", TODAY);
  assert.equal(rev.reviewOn, "2026-11-07");
  assert.ok(previewOf(rev, TODAY).bits.includes("ADR"));
  assert.ok(previewOf(rev, TODAY).bits.some((b) => b.startsWith("review ")));
});

test("routes: typed prefixes, 301 canonical redirects, edit metadata, relations, and privacy", async () => {
  const pack = createTasksPack({ now: () => NOW });
  const app = packApp([pack], { hosted: true });
  await app.ready;
  const d = app.db.DB;
  const { pm, adr, bug, task, priv } = await seedRecords(d);
  const ctx = testContext({ db: d, viewer: () => "bob@acme.no", hosted: true, env: { TZ_NAME: "UTC" } });
  await pack.init!(ctx);

  // Refs across all 6 prefixes.
  const refs = pack.refs!(ctx);
  assert.equal(refs[0]!.href("BUG-5"), "/tasks/BUG-5");
  assert.equal("see T-1 BUG-2 PM-3 ADR-4 DEC-5 AUD-6".match(refs[0]!.pattern)?.length, 6);

  // Canonical 301 redirect: /tasks/T-<bug.id> -> /tasks/BUG-<bug.id>.
  const redir = await app.get(`/tasks/T-${bug.id}`);
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get("location"), `/tasks/BUG-${bug.id}`);

  // Edit metadata, repo, parent, kind, review_on.
  const postEdit = await app.post(`/tasks/BUG-${bug.id}/edit`, {
    edit: "1",
    title: "Retry storms on 502/503",
    kind: "bug",
    status: "doing",
    priority: "high",
    repo: "acme/core",
    parent: label(pm.id, pm.kind),
    review_on: "2026-11-20",
    meta_severity: "sev0",
  });
  assert.equal(postEdit.status, 303);
  const updatedBug = await getTask(d, bug.id);
  assert.equal(updatedBug?.repo, "acme/core");
  assert.equal(updatedBug?.reviewOn, "2026-11-20");
  assert.equal(updatedBug?.meta.severity, "sev0");

  // Add relation: bug blocks task.
  const addRel = await app.post(`/tasks/BUG-${bug.id}/relations`, { rel: "blocks", target: label(task.id, task.kind) });
  assert.equal(addRel.status, 303);

  // Refusing relation to another user's private record.
  const privRel = await app.post(`/tasks/BUG-${bug.id}/relations`, { rel: "governs", target: label(priv.id, priv.kind) });
  assert.equal(privRel.status, 303);
  assert.match(privRel.headers.get("location") ?? "", /\?e=relation/);

  const all = await loadKept(d, NOW);
  const relList = await allRelations(d);
  assert.ok(blockedIds(all, relList).has(task.id), "open blocker marks target task blocked");

  // Today card surfaces blocked & review due counts, excluding other user's private decision.
  const cards = await pack.today!(ctx);
  assert.match(String(cards[0]!.render), /1 blocked/);
  assert.match(String(cards[0]!.render), /3 review due/, "ADR + DEC + AUD are reviewDue for bob; private DEC stays hidden");

  // Remove relation.
  const rmRel = await app.post(`/tasks/BUG-${bug.id}/relations`, { op: "remove", src: String(bug.id), dst: String(task.id), rel: "blocks" });
  assert.equal(rmRel.status, 303);
  const afterRm = await relationsFor(d, task.id);
  assert.equal(afterRm.incoming.length, 0);
  void adr;
});

test("MCP tools & orient: tasks_create, tasks_context, tasks_claim (with tasks_runs), tasks_handoff, and brief", async () => {
  const d = await db();
  const { pm, adr, bug, task, priv } = await seedRecords(d);
  await addRelation(d, bug.id, task.id, "blocks", "owner", NOW);
  await addRelation(d, priv.id, task.id, "governs", "ann@acme.no", NOW);

  const pack = createTasksPack({ now: () => NOW });
  const ctx = testContext({ db: d, hosted: true, env: { TZ_NAME: "UTC" } });
  await pack.init!(ctx);
  const tools = Object.fromEntries(pack.tools!(ctx).map((t) => [t.name, t]));
  const call = { run: "r2", repo: "acme/web", cwd: "/code/web" };

  // orient.brief includes sections & never leaks private items.
  const brief = await pack.orient!(ctx).brief!("acme/web");
  assert.ok(brief);
  assert.match(brief, /Active initiatives:/);
  assert.match(brief, /PM-1/);
  assert.match(brief, /Governing ADRs & decisions:/);
  assert.match(brief, /ADR-2/);
  assert.match(brief, /Open audits:/);
  assert.match(brief, /AUD-4/);
  assert.match(brief, /Open bugs:/);
  assert.match(brief, /BUG-5/);
  assert.match(brief, /Blocked:/);
  assert.ok(!brief.includes("SECRET"));

  // tasks_create creates typed item with parent, repo, and meta; refuses private parent.
  const badCreate = await tools.create!.run({ title: "leak", parent: label(priv.id, priv.kind) }, ctx, call);
  assert.equal(badCreate.error, true);

  const created = await tools.create!.run({
    title: "Capture flaky backoff metric",
    kind: "task",
    area: "billing",
    repo: "acme/web",
    parent: label(pm.id, pm.kind),
    priority: "high",
    meta: { acceptance: "Metric increments on retry" },
    agent: "claude",
  }, ctx, call);
  assert.ok(!created.error);
  assert.match(created.text, /^Created T-\d+/);

  // tasks_context returns full vertical slice without leaking private sibling/relation.
  const ctxRes = await tools.context!.run({ id: label(task.id, task.kind) }, ctx, call);
  assert.ok(!ctxRes.error);
  assert.match(ctxRes.text, /## Bigger picture \(Initiative\)/);
  assert.match(ctxRes.text, /Parent: \*\*PM-1\*\* \(doing\) — Ship v2 billing/);
  assert.match(ctxRes.text, /## Relations & blockers/);
  assert.match(ctxRes.text, /Blocked by:\*\* BUG-5/);
  assert.match(ctxRes.text, /## Governing decisions & active audits/);
  assert.match(ctxRes.text, /ADR-2/);
  assert.ok(!ctxRes.text.includes("SECRET"));

  const privCtx = await tools.context!.run({ id: label(priv.id, priv.kind) }, ctx, call);
  assert.equal(privCtx.error, true);

  // tasks_claim writes tasks_runs, tasks_handoff clears claimedBy when leaving doing.
  const claimed = await tools.claim!.run({
    id: label(bug.id, bug.kind),
    agent: "codex",
    machine: "mbp",
    repo: "acme/web",
    pane: "%42",
    note: "reproducing 502",
  }, ctx, call);
  assert.ok(!claimed.error);
  assert.match(claimed.text, /## Execution state/);
  assert.match(claimed.text, /rex pane: %42/);
  const runBefore = await runOf(d, bug.id);
  assert.equal(runBefore?.machine, "mbp");
  assert.equal(runBefore?.claimedBy, "codex");
  assert.equal(runBefore?.pane, "%42");

  const handed = await tools.handoff!.run({
    id: label(bug.id, bug.kind),
    summary: "Waiting on upstream sandbox fix",
    status: "waiting",
    waiting_on: "upstream",
    agent: "codex",
  }, ctx, call);
  assert.ok(!handed.error);
  const runAfter = await runOf(d, bug.id);
  assert.equal(runAfter?.claimedBy, "");
  void adr;
});

test("hurven import is idempotent and rex resume triggers ctx.rex", async () => {
  const d = await db();
  await d.prepare(`CREATE TABLE IF NOT EXISTS hurven_tasks (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, notes TEXT DEFAULT '', status TEXT NOT NULL, priority TEXT NOT NULL,
    repo TEXT, number INTEGER, checkout TEXT, worktree TEXT, branch TEXT, machine TEXT, agent TEXT, session TEXT, pane TEXT, updated_at INTEGER NOT NULL
  )`).run();
  await d.prepare(
    "INSERT INTO hurven_tasks (id, title, notes, status, priority, repo, number, checkout, worktree, branch, machine, agent, session, pane, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(7, "Fix OAuth callback", "Check state nonce", "working", "high", "bergaaberg/dovre", 123, "/code/dovre", "/code/dovre-wt", "fix/oauth", "studio", "claude", "s1", "%9", NOW).run();

  assert.equal(await hurvenPendingCount(d), 1);

  const rexCalls: { machine?: string; call: unknown }[] = [];
  const pack = createTasksPack({ now: () => NOW });
  const ctx = testContext({
    db: d,
    rex: async (machine, call) => {
      rexCalls.push({ machine, call });
      return { machine: machine ?? "studio", reply: null };
    },
  });
  await pack.init!(ctx);
  const app = new Hono<AppEnv>();
  pack.routes!(app, ctx);

  // Import via HTTP route.
  const impRes = await app.request("http://localhost/tasks/import-hurven", {
    method: "POST",
    headers: { origin: "http://localhost", host: "localhost" },
  });
  assert.equal(impRes.status, 303);
  assert.equal(await hurvenPendingCount(d), 0);

  // Idempotent second run produces zero duplicates.
  assert.equal((await importHurven(d, "", NOW)).length, 0);

  const all = await loadKept(d, NOW);
  assert.equal(all.length, 1);
  const imported = all[0]!;
  assert.equal(imported.title, "Fix OAuth callback");
  assert.equal(imported.status, "doing");
  assert.equal(imported.repo, "bergaaberg/dovre");
  assert.ok(imported.links.some((l) => l.kind === "issue" && l.ref === "bergaaberg/dovre#123"));
  const run = await runOf(d, imported.id);
  assert.equal(run?.machine, "studio");
  assert.equal(run?.pane, "%9");

  // Resume Rex session from detail route.
  const rexRes = await app.request(`http://localhost/tasks/T-${imported.id}/rex/resume`, {
    method: "POST",
    headers: { origin: "http://localhost", host: "localhost" },
  });
  assert.equal(rexRes.status, 303);
  assert.equal(rexCalls.length, 1);
  assert.deepEqual(rexCalls[0], { machine: "studio", call: { op: "rex.resume", repo: "bergaaberg/dovre", pane: "%9" } });

  // Without ctx.rex, resumes redirect cleanly with error.
  const noRexPack = createTasksPack({ now: () => NOW });
  const noRexCtx = testContext({ db: d });
  await noRexPack.init!(noRexCtx);
  const noRexApp = new Hono<AppEnv>();
  noRexPack.routes!(noRexApp, noRexCtx);
  const errRes = await noRexApp.request(`http://localhost/tasks/T-${imported.id}/rex/resume`, {
    method: "POST",
    headers: { origin: "http://localhost", host: "localhost" },
  });
  assert.equal(errRes.status, 303);
  assert.match(errRes.headers.get("location") ?? "", /\?e=rex/);
});

test("export & hostile inputs stay inert across new Work & Decision views", async () => {
  const pack = createTasksPack({ now: () => NOW });
  const app = packApp([pack], { hosted: true });
  await app.ready;
  const d = app.db.DB;

  const init = await createTask(d, {
    kind: "pm",
    title: `PM ${HOSTILE}`,
    notes: `notes ${HOSTILE}`,
    repo: `org/${HOSTILE}`,
    area: "sec",
    status: "doing",
  }, "owner", NOW);
  const dec = await createTask(d, {
    kind: "adr",
    title: `ADR ${HOSTILE}`,
    repo: `org/${HOSTILE}`,
    status: "done",
    reviewOn: TODAY,
    meta: { context: HOSTILE, decision: HOSTILE, consequences: HOSTILE },
  }, "owner", NOW);
  const aud = await createTask(d, {
    kind: "audit",
    title: `AUD ${HOSTILE}`,
    status: "next",
    reviewOn: TODAY,
    meta: { scope: HOSTILE, evidence: HOSTILE },
  }, "owner", NOW);
  const bug = await createTask(d, {
    kind: "bug",
    title: `BUG ${HOSTILE}`,
    parent: init.id,
    status: "next",
    meta: { severity: "sev1", repro: HOSTILE },
  }, "owner", NOW);
  await createTask(d, { kind: "decision", title: "SECRET private export test", status: "next", private: true }, "ann@acme.no", NOW);
  await addRelation(d, bug.id, init.id, "blocks", "owner", NOW);
  await addComment(d, bug, "owner", `comment ${HOSTILE}`, NOW);
  await upsertRun(d, bug.id, { machine: HOSTILE, repo: HOSTILE, branch: HOSTILE, pane: HOSTILE, claimedBy: HOSTILE }, NOW);

  for (const path of ["/tasks", "/tasks/initiatives", "/tasks/decisions", "/tasks/audit", "/tasks/review", `/tasks/BUG-${bug.id}`, `/tasks/ADR-${dec.id}`, `/tasks/AUD-${aud.id}`]) {
    const res = await app.get(path);
    assert.equal(res.status, 200, path);
    const body = await res.text();
    assertInert(path, body);
    assertFragment(path, body);
    assert.ok(!body.includes("SECRET"), `${path} must never include ann's private record`);
  }

  // Export Markdown & JSON.
  const mdRes = await app.get("/tasks/export?format=md");
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("cache-control"), "no-store");
  const mdText = await mdRes.text();
  assert.ok(mdText.includes(`BUG-${bug.id}`));
  assert.ok(!mdText.includes("SECRET"));

  const jsonRes = await app.get("/tasks/export?format=json&kind=adr");
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.headers.get("cache-control"), "no-store");
  const jsonRows = JSON.parse(await jsonRes.text()) as { id: string; kind: string }[];
  assert.equal(jsonRows.length, 1);
  assert.equal(jsonRows[0]!.id, `ADR-${dec.id}`);
});

/** The agents pack as far as Start agent reads it: its pages' links. */
const agentsStub: Pack = { manifest: { api: "2.11", id: "agents", name: "Agents", description: "stub", domain: "work" }, shares: () => ({ agent: testAgentLinks }) };

test("Start agent (0.8.0): re-checked, recorded as starting and logged, then New agent with the task's prompt; the run's state shows as data, on the row, on Today and on its page", async () => {
  const pack = createTasksPack();
  const app = packApp([agentsStub, pack]);
  await app.post("/tasks", { q: `${HOSTILE} fix retries` });
  await app.post("/tasks", { q: "no repo yet" });
  const page0 = await (await app.get("/tasks/T-1")).text();
  assertInert("a task with Start agent", page0);
  assert.match(page0, /<form method="post" action="\/tasks\/T-1\/start" class="tasks-start">/);

  // The Origin guard, a repo that isn't owner/name, and a closed task.
  assert.equal((await app.post("/tasks/T-1/start", { repo: "acme/web" }, { origin: "https://evil.test" })).status, 403);
  assert.equal((await app.post("/tasks/T-2/start", { repo: "../../etc" })).headers.get("location"), "/tasks/T-2?e=start-repo");
  assert.equal((await app.post("/tasks/T-9/start", { repo: "acme/web" })).headers.get("location"), "/tasks?e=gone");

  const started = await app.post("/tasks/T-1/start", { repo: "acme/web" });
  assert.equal(started.status, 303);
  const to = new URL(started.headers.get("location")!, "http://localhost");
  assert.equal(to.pathname, "/agents/new");
  assert.equal(to.searchParams.get("repo"), "acme/web");
  const prompt = to.searchParams.get("prompt") ?? "";
  assert.match(prompt, /tasks_claim with id "T-1"/);
  assert.match(prompt, /tasks_handoff with id "T-1"/);
  assert.match(prompt, /--- task ---\n.*fix retries\n--- task ---/s, "the task is data between fences");

  const run = await runOf(app.db.DB, 1);
  assert.deepEqual([run?.status, run?.repo, run?.runId, run?.pr], ["starting", "acme/web", "", ""]);
  assert.equal(pack.kept().find((t) => t.id === 1)?.status, "doing");
  assert.equal((await app.post("/tasks/T-1/start", { repo: "acme/web" })).headers.get("location"), "/tasks/T-1?e=start-going", "one at a time");
  const logged = (await app.db.DB.prepare("SELECT kind, target FROM actions WHERE kind = 'tasks.start'").all<{ kind: string; target: string }>()).results;
  assert.deepEqual(logged.map((r: { target: string }) => r.target), ["T-1"]);

  // The agent claims it (its run id) and hands back with a PR: the state follows, as data.
  const ctx = testContext({ db: app.db.DB, env: { TZ_NAME: "UTC" } });
  const tools = Object.fromEntries(pack.tools!(ctx).map((t) => [t.name, t]));
  const call = { run: "run-7", repo: "web", cwd: "/code/web" };
  assert.ok(!(await tools.claim!.run({ id: "T-1", agent: "claude" }, ctx, call)).error);
  assert.deepEqual([(await runOf(app.db.DB, 1))?.status, (await runOf(app.db.DB, 1))?.runId], ["running", "run-7"]);
  assert.ok(!(await tools.handoff!.run({ id: "T-1", summary: "done the retries", pr: "https://github.com/acme/web/pull/12", status: "next" }, ctx, call)).error);
  const back = await runOf(app.db.DB, 1);
  assert.deepEqual([back?.status, back?.pr], ["handed-off", "https://github.com/acme/web/pull/12"]);

  const page = await (await app.get("/tasks/T-1")).text();
  assertInert("a task handed back", page);
  assert.match(page, /handed back/);
  assert.match(page, /href="\/agents\/r\/run-7"/, "its run's page");
  assert.match(page, /href="https:\/\/github\.com\/acme\/web\/pull\/12"/);
  assert.match(page, /Start another agent/);
  assert.match(await (await app.get("/tasks")).text(), /handed back · PR/);
  const today = String((await pack.today!(ctx))[0]!.render);
  assert.match(today, /1 handed back/);
  assertFragment("Today with a run", today);
});

test("Start agent: a private task stays its maker's; a PR that isn't https is never kept", async () => {
  const d = await db();
  const t = await createTask(d, { title: "mine", private: true }, "ann@acme.no", NOW);
  const { upsertRun } = await import("../store.ts");
  const r = await upsertRun(d, t.id, { status: "handed-off", pr: "javascript:alert(1)", runId: "../x" }, NOW);
  assert.deepEqual([r.pr, r.runId], ["", ""]);
  const pack = createTasksPack({ now: () => NOW });
  const ctx = testContext({ db: d, hosted: true, env: { TZ_NAME: "UTC" } });
  await pack.init!(ctx);
  const tools = Object.fromEntries(pack.tools!(ctx).map((x) => [x.name, x]));
  assert.equal((await tools.claim!.run({ id: label(t.id, t.kind) }, ctx, { run: "r", repo: "web", cwd: "/x" })).error, true);
});

test("Flow (0.8.0): every task by stage with its agent and PR, rows open beside the board, a ready row with a repo starts an agent in one form; hostile titles stay text", async () => {
  const pack = createTasksPack();
  const app = packApp([agentsStub, pack]);
  await app.post("/tasks", { q: `${HOSTILE} handed back one` });
  await app.post("/tasks", { q: "ready with a repo tomorrow" });
  await app.post("/tasks", { q: "no repo yet tomorrow" });
  await app.post("/tasks", { q: "an inbox thought" });
  // T-1 runs and hands back; T-2 gets a repo.
  assert.equal((await app.post("/tasks/T-1/start", { repo: "acme/web" })).status, 303);
  const ctx = testContext({ db: app.db.DB, env: { TZ_NAME: "UTC" } });
  const tools = Object.fromEntries(pack.tools!(ctx).map((t) => [t.name, t]));
  const call = { run: "run-7", repo: "web", cwd: "/code/web" };
  assert.ok(!(await tools.claim!.run({ id: "T-1", agent: "claude" }, ctx, call)).error);
  assert.ok(!(await tools.handoff!.run({ id: "T-1", summary: "done", pr: "https://github.com/acme/web/pull/12", status: "next" }, ctx, call)).error);
  const t2 = pack.kept().find((t) => t.id === 2)!;
  await updateTask(app.db.DB, t2, { repo: "acme/api" }, "", Date.now());
  await app.get("/tasks"); // memory again

  const res = await app.get("/tasks/flow");
  assert.equal(res.status, 200);
  const page = await res.text();
  assertInert("Flow", page);
  assert.doesNotMatch(page, /<script>alert/);
  assert.match(page, /<div data-live id="tasks-flow" data-peek>/);
  const rowOf = (id: number) => page.slice(page.indexOf(`<tr id="flow-${id}"`), page.indexOf("</tr>", page.indexOf(`<tr id="flow-${id}"`)));
  assert.match(rowOf(1), /is-review/);
  assert.match(rowOf(1), /<a class="name" href="\/tasks\/T-1">/);
  assert.match(rowOf(1), /href="https:\/\/github\.com\/acme\/web\/pull\/12" target="_blank" rel="noopener noreferrer">#12 ↗/);
  assert.match(rowOf(1), /href="\/agents\/r\/run-7"/);
  assert.match(rowOf(2), /is-ready/);
  assert.match(rowOf(2), /<form method="post" action="\/tasks\/T-2\/start" class="tasks-flow-start"><input type="hidden" name="repo" value="acme\/api">/);
  assert.match(rowOf(3), /<a class="btn sm ghost" href="\/tasks\/T-3" data-peek-link/, "no repo: its page asks for one");
  // Ctrl K offers each Start by the task's name (0.8.1).
  assert.match(rowOf(2), /data-cmd="Start agent: T-2 ready with a repo">Start agent<\/button>/);
  assert.match(rowOf(3), /data-cmd="Start agent: T-3 no repo yet"/);
  assert.match(rowOf(4), /is-inbox/);
  assert.ok(page.indexOf('id="flow-1"') < page.indexOf('id="flow-2"'), "review before ready");

  // One stage; an unknown one is all open.
  const review = await (await app.get("/tasks/flow?stage=review")).text();
  assert.match(review, /id="flow-1"/);
  assert.doesNotMatch(review, /id="flow-2"/);
  assert.match(await (await app.get("/tasks/flow?stage=<x>")).text(), /id="flow-2"/);
  // The nav: Flow first in its place.
  assert.equal(pack.nav!(ctx)[0]!.href, "/tasks/flow");

  // Phone layout classes and rules (0.8.2).
  assert.match(rowOf(1), /class="tasks-flow-stage"/);
  assert.match(rowOf(1), /class="tasks-flow-agent"/);
  assert.match(rowOf(1), /class="tasks-flow-pr"/);
  assert.match(rowOf(1), /class="tasks-flow-act is-empty"/);
  assert.match(rowOf(4), /class="tasks-flow-agent is-empty"/);
  assert.match(rowOf(4), /class="tasks-flow-pr is-empty"/);
  assert.match(rowOf(4), /class="tasks-flow-repo is-empty"/);
  const { flowStyles } = await import("../flow.ts");
  assert.match(flowStyles, /@media \(max-width: 720px\) \{/);
  assert.match(flowStyles, /\.tasks-flow-t thead \{ display: none; \}/);
  assert.match(flowStyles, /\.tasks-flow-t td\.is-empty \{ display: none; \}/);
});
