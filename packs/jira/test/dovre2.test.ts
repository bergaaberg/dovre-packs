/** Jira on Dovre 2.0's contract, in its real app, with a made-up Atlassian: signed in, read, filed once, and inert whatever Jira says. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CREATE, FIELDS, SEARCH, TYPES } from "../mcp.ts";
import { startPacks } from "dovre/canary/sdk-testing.ts";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import { createJiraPack2, formOf, jiraHere } from "../dovre2.ts";
import { fakeAtlassian } from "./fake.ts";

const START = Date.parse("2026-12-28T12:00:00Z");
const HOME = "packs jira";
const env = { JIRA_SITE: "acme.atlassian.net", JIRA_VIA: "mcp", JIRA_PROJECTS: "OPS, x;DROP", TICKET_PROJECTS: "DEV" };
const issue = (key: string, summary: string, o: Record<string, unknown> = {}) => ({ key, webUrl: "javascript:alert(1)", fields: { summary, status: { name: "In Progress", statusCategory: { key: "indeterminate" } }, updated: "2026-12-28T10:00:00Z", ...o } });
const option = (id: string, value: string) => ({ id, value });
const STORY = [
  { fieldId: "customfield_1", name: "Area", required: true, schema: { type: "option", custom: "c:select" }, allowedValues: [option("11", "Billing"), option("12", "Sales")] },
  { fieldId: "customfield_2", name: "Size", required: false, schema: { type: "option", custom: "c:select" }, allowedValues: [option("21", "S"), option("22", "XL")] },
  { fieldId: "customfield_3", name: "System", required: false, schema: { type: "option", custom: "c:select" }, allowedValues: Array.from({ length: 40 }, (_, i) => option(String(300 + i), `S${i}`)) },
  { fieldId: "description", name: "Description", required: false, schema: { type: "string", system: "description" } },
  { fieldId: "summary", name: "Summary", required: true, schema: { type: "string", system: "summary" } },
];
const EPIC = [STORY[4], { fieldId: "customfield_9", name: "Team", required: true, schema: { type: "user" } }];

function fakeJira() {
  const jira = {
    now: START, created: [] as Record<string, unknown>[],
    mine: [issue("DEV-1", "Fix the form"), issue("OPS-7", "Disk full")] as unknown[],
    moving: [issue("OPS-7", "Disk full"), issue("OPS-8", "Slow queue")] as unknown[],
    fields: { "1": STORY, "2": EPIC } as Record<string, unknown[]>,
    types: [{ id: "1", name: "Story", description: "Something a user gets" }, { id: "2", name: "Epic", description: "" }] as unknown[],
    fail: undefined as Error | undefined, hold: undefined as Promise<void> | undefined,
  };
  const at = fakeAtlassian(async (tool, input) => {
    if (jira.fail) throw jira.fail;
    if (tool === SEARCH) return { issues: { nodes: /^project in/.test(String(input.jql)) ? jira.moving : jira.mine } };
    if (tool === TYPES) return { issueTypes: jira.types };
    if (tool === FIELDS) return { fields: jira.fields[String(input.issueTypeId)] };
    await jira.hold;
    jira.created.push(input);
    return { key: `DEV-${100 + jira.created.length}` };
  }, () => jira.now);
  return { jira, at };
}

type Shown = { command: string; actions?: { id: string; op: string; version: string }[] };
async function start(o: { connected?: boolean } = {}) {
  const { jira, at } = fakeJira();
  const app = await startPacks([createJiraPack2({ env, client: at.client })], { now: () => jira.now });
  const view = (command = HOME) => app.host.current().get(command)!;
  const says = (command = HOME) => { const v = view(command); return JSON.stringify([v.summary, v.blocks ?? v.sections]); };
  const record = (title: RegExp) => [...app.host.current().values()].find((v) => v.layout === "detail" && v.pack === "jira" && title.test(v.title))!;
  const press = (v: Shown, id: string, fields: Record<string, string> = {}) => {
    const a = v.actions!.find((x) => x.id === id)!;
    return app.act({ command: v.command, actionId: a.id, op: a.op, version: a.version, ...fields });
  };
  const jobs = (tool: string) => at.called.filter((c) => c.tool === tool).length;
  /** Connect on the page, then the redirect back, as a browser would bring it. */
  const connect = async () => {
    const url = new URL((await press(view(), "connect")).get("goTo")!);
    assert.equal(url.origin + url.pathname, "https://mcp.atlassian.com/v1/authorize");
    return { url, back: await app.callback("jira", { state: url.searchParams.get("state")!, code: "the-code" }) };
  };
  if (o.connected !== false) assert.equal((await connect()).back!.ok, true);
  return { ...app, jira, at, view, says, record, press, jobs, connect };
}
/** Story's fields as its page numbers them: summary, description, area, size. */
const story = { field_f0: "Add a thing", field_f1: "First line\n\nSecond part", field_f2: "12", field_f3: "none" };

test("it's here only for Jira through the MCP", () => {
  assert.equal(jiraHere(env), true);
  assert.equal(jiraHere({ ...env, JIRA_VIA: "off" }), false);
  assert.equal(jiraHere({ JIRA_SITE: "acme.atlassian.net", JIRA_TOKEN: "t" }), false);
  assert.equal(jiraHere({ ...env, JIRA_SITE: "not a host" }), false);
});

test("Jira is asked nothing before I connect it, and nothing after I disconnect", async () => {
  const t = await start({ connected: false });
  await t.host.refresh();
  assert.deepEqual(t.at.requests, []);
  assert.equal(t.view().summary, "Not connected");
  assert.equal((await t.callback("jira", { state: "made-up", code: "x" }))!.ok, false);
  const { url, back } = await t.connect();
  assert.equal(back!.ok, true);
  assert.match(url.searchParams.get("redirect_uri")!, /\/callback\/jira$/);
  assert.match(t.says(), /2 of yours open · 2 moved in 3 days/);
  assert.match(t.says(), /DEV-1 Fix the form/);
  assert.doesNotMatch(t.says(), /v1\/authorize/, "the address is on no page");
  assert.equal((await t.callback("jira", { state: url.searchParams.get("state")!, code: "the-code" }))!.ok, false, "once only");
  const seen = t.at.requests.length;
  await t.press(t.view(), "disconnect");
  t.jira.now += 24 * 3600_000;
  await t.host.refresh();
  assert.equal(t.at.requests.length, seen);
  assert.match(t.says(), /DEV-1 Fix the form/, "what's read stays");
});

test("a sign-in that can't start or finish says why", async () => {
  const t = await start({ connected: false });
  t.at.refuse.register = 403;
  const said = await t.press(t.view(), "connect");
  assert.deepEqual([said.get("act"), said.get("msg")], ["err", "The sign-in didn't start: Atlassian didn't register Dovre (403)"]);
  t.at.refuse.register = 0;
  t.at.refuse.token = 400;
  const { back } = await t.connect();
  assert.equal(back!.ok, false);
  assert.equal(t.view().summary, "Not connected");
});

test("only project keys reach the search, and links are made here", async () => {
  const t = await start();
  const jql = t.at.called.filter((c) => c.tool === SEARCH).map((c) => String(c.input.jql));
  assert.equal(jql.length, 2);
  assert.match(jql.join(), /project in \(OPS\) AND/);
  assert.doesNotMatch(jql.join(), /DROP/);
  const html = await (await t.get(t.record(/^OPS-7/).command)).text();
  assert.match(html, /href="https:\/\/acme\.atlassian\.net\/browse\/OPS-7" target="_blank" rel="noopener noreferrer"/);
});

test("it reads every ten minutes", async () => {
  const t = await start();
  assert.equal(t.jobs(SEARCH), 2);
  t.jira.now += 9 * 60_000;
  await t.host.refresh();
  assert.equal(t.jobs(SEARCH), 2);
  t.jira.now += 60_000;
  await t.host.refresh();
  assert.equal(t.jobs(SEARCH), 4);
});

test("a failed read says why and keeps what it had; without any, it's never shown as empty", async () => {
  const t = await start();
  t.jira.now += 2 * 3600_000;
  t.at.refuse.token = 400;
  await t.host.refresh();
  assert.match(t.says(), /The Atlassian sign-in ran out/);
  assert.match(t.says(), /DEV-1 Fix the form/);
  assert.match(t.says("now"), /The Atlassian sign-in ran out/);
  t.at.refuse.token = 0;
  assert.equal((await t.connect()).back!.ok, true);
  assert.doesNotMatch(t.says(), /ran out/);

  const never = await start({ connected: false });
  never.jira.fail = new Error("no answer");
  await never.connect();
  assert.equal(never.view().summary, "Not read");
  assert.match(never.says(), /no answer/);
  assert.doesNotMatch(never.says(), /Nothing open|Claude/);
  const tried = never.at.called.length;
  never.jira.now += 60_000;
  await never.host.refresh();
  assert.equal(never.at.called.length, tried, "a failure waits its ten minutes too");
});

test("a ticket is checked with Jira, created once as the form says, and logged without its words", async () => {
  const t = await start();
  assert.equal(t.host.current().defaultClicks.get("jira.file"), "twice");
  const form = t.record(/^New Story in DEV/);
  assert.match(JSON.stringify(form), /Left to Jira.*System/, "a list too long for a page is left to Jira, and said");
  assert.equal((await t.press(form, "file", { ...story, field_f2: "none" })).get("act"), "err", "Area is required");
  assert.deepEqual(t.jira.created, []);

  const res = await t.press(form, "file", { ...story, project: "HR", type: "2" });
  assert.equal(res.get("act"), "ok");
  assert.equal(t.jira.created.length, 1);
  const { description, ...sent } = t.jira.created[0] as Record<string, unknown>;
  assert.deepEqual(sent, { cloudId: "acme.atlassian.net", projectKey: "DEV", issueTypeName: "Story", summary: "Add a thing", contentFormat: "adf", additional_fields: { customfield_1: { id: "12" } } });
  assert.match(JSON.stringify(description), /First line.*Second part/);
  assert.equal(t.at.called.at(-1)!.tool, CREATE);
  assert.match(t.says(), /Filed from here.*DEV-101/);

  assert.equal((await t.press(form, "file", story)).get("act"), "err", "the same form again");
  assert.equal(t.jira.created.length, 1);
  const log = JSON.stringify((await t.db.prepare("SELECT * FROM actions").all()).results);
  assert.match(log, /jira\.file/);
  assert.doesNotMatch(log, /Add a thing|First line/);
});

test("pressing twice at once files once", async () => {
  const t = await start();
  let go = () => {};
  t.jira.hold = new Promise((done) => { go = done; });
  const form = t.record(/^New Story in DEV/);
  const one = t.press(form, "file", story);
  const two = await t.press(form, "file", story);
  assert.equal(two.get("act"), "err");
  go();
  assert.equal((await one).get("act"), "ok");
  assert.equal(t.jira.created.length, 1);
});

test("a form Jira has changed files nothing, and an unclear create isn't tried again", async () => {
  const t = await start();
  t.jira.fields["1"] = [...STORY.slice(1), { ...STORY[0], allowedValues: [option("11", "Billing")] }];
  assert.equal((await t.press(t.record(/^New Story in DEV/), "file", story)).get("act"), "err");
  assert.deepEqual(t.jira.created, []);

  t.at.lose = CREATE;
  const form = t.record(/^New Story in DEV/);
  assert.equal((await t.press(form, "file", { ...story, field_f2: "21", field_f3: "11" })).get("act"), "err");
  assert.equal((await t.press(form, "file", { ...story, field_f2: "21", field_f3: "11" })).get("act"), "err");
  assert.equal(t.jobs(CREATE), 1);
  assert.equal(t.jira.created.length, 1, "it was made; only the answer was lost");
  const { results } = await t.db.prepare("SELECT error FROM actions WHERE kind = 'jira.file' ORDER BY id").all<{ error: string }>();
  assert.match(results[0]!.error, /changed in Jira.*Nothing was created/);
  assert.match(results[1]!.error, /Look there before you try again/);
});

test("a type that needs what a form can't take says so, and offers nothing to press", async () => {
  const t = await start();
  const epic = t.record(/^New Epic in DEV/);
  assert.match(JSON.stringify(epic), /requires Team/);
  assert.ok(!epic.actions?.length);
  assert.deepEqual(formOf([{ ...STORY[2], required: true }] as never).blocked, ["System"]);
});

test("whatever Jira says is text", async () => {
  const t = await start({ connected: false });
  const odd = { status: { name: H }, issuetype: { name: H }, assignee: { displayName: H } };
  t.jira.mine = [issue("DEV-1", H, odd), issue(H, H), issue("DEV-1", H, odd)];
  t.jira.moving = [issue("OPS-1", H, odd)];
  t.jira.types = [{ id: "1", name: H, description: H }, { id: H, name: H }, { id: "1", name: H }];
  t.jira.fields["1"] = [...STORY, { fieldId: "customfield_4", name: H, required: false, schema: { type: "option", custom: "c" }, allowedValues: [option('1"><b', H)] }, { fieldId: "customfield_5", name: H, required: false, schema: { type: "option", custom: "c" }, allowedValues: [option("51", H)] }];
  await t.connect();
  assert.notEqual(t.view().summary, "Can't be shown", t.lines.join());
  const views = [...t.host.current().values()].filter((x) => x.pack === "jira");
  assert.ok(views.length >= 4);
  for (const v of views) {
    const html = await (await t.get(v.command)).text();
    assert.ok(!html.includes(H), v.command);
    assert.doesNotMatch(html, /<img|<script>|href="javascript:|onerror="?=/i, v.command);
  }
  assert.deepEqual(t.lines, []);
});
