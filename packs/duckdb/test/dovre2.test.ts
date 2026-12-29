/** DuckDB on Dovre 2.0's contract, in its real app and mostly with the real `duckdb` and SQLite, on made-up files: read, queried, shut in, and its rows kept nowhere. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { defaultRunner, type DuckDbRunner } from "../data.ts";
import { startPacks } from "dovre/canary/sdk-testing.ts";
import { createDuckDbPack2, type Given, type Listing, queryOk } from "../dovre2.ts";
import { cleanName, MAX_BYTES } from "../opened.ts";
import { type SqliteRunner, sqliteRunner } from "../sqlite.ts";

const HOME = "packs duckdb";
const START = Date.parse("2026-12-29T12:00:00Z");
const dir = mkdtempSync(join(tmpdir(), "dovre-duckdb-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const there = (() => {
  try {
    execFileSync("duckdb", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();
const real = { skip: there ? false : "duckdb isn't installed" };
const slash = (p: string) => p.replaceAll("\\", "/");

if (there) {
  mkdirSync(join(dir, "in"));
  mkdirSync(join(dir, "out"));
  execFileSync("duckdb", [join(dir, "shop.duckdb")], {
    input: `CREATE TABLE orders AS SELECT 9007199254740993 + i AS id, 'customer ' || i AS who, (i * 1.10)::DECIMAL(9,2) AS amount FROM range(120) t(i);
      CREATE SCHEMA old; CREATE TABLE old.orders AS SELECT 1 AS id;
      CREATE TABLE wide AS SELECT ${Array.from({ length: 45 }, (_, i) => `${i} AS w${i}`).join(", ")};
      CREATE TABLE rough AS SELECT '<img src=x onerror=alert(1)>' AS "<b>name</b>", NULL AS gone;`,
  });
  execFileSync("duckdb", [":memory:"], { input: `COPY (SELECT i AS n, 'row ' || i AS t FROM range(5) x(i)) TO '${slash(dir)}/in/five.parquet'; COPY (SELECT 'outsider' AS word) TO '${slash(dir)}/out/other.csv';` });
  writeFileSync(join(dir, "in", "small.csv"), "a,b\n1,x\n2,y\n");
  writeFileSync(join(dir, "in", "readme.txt"), "not data");
}

async function start(paths = [join(dir, "shop.duckdb"), join(dir, "in")], run: DuckDbRunner = defaultRunner, sqlite: SqliteRunner = sqliteRunner) {
  const drops = join(mkdtempSync(join(dir, "drops-")), "files");
  const clock = { now: START };
  const ran: string[] = [];
  const t = await startPacks([createDuckDbPack2({ run: (args, o) => { ran.push(o?.input ?? ""); return run(args, o); }, sqlite, dir: drops })], { now: () => clock.now });
  const view = (command = HOME) => t.host.current().get(command)!;
  const says = (command = HOME) => { const v = view(command); return JSON.stringify([v.summary, v.blocks ?? v.sections]); };
  const record = (title: RegExp, group = "") => [...t.host.current().values()].find((v) => v.layout === "detail" && v.pack === "duckdb" && title.test(v.title) && JSON.stringify(v).includes(group))!;
  const page = async (command: string) => (await t.get(command)).text();
  const press = (command: string, id: string, fields: Record<string, string> = {}) => {
    const a = view(command).actions!.find((x) => x.id === id)!;
    return t.act({ command, actionId: id, op: a.op, version: a.version, ...fields });
  };
  /** Runs a query from a source's page, and answers with the page it leads to. */
  const ask = async (source: RegExp, sql: string) => {
    const res = await press(record(source).command, "query", { sql });
    return { ok: res.get("act") === "ok", said: res.get("msg") ?? "", command: res.get("q")!, page: await page(res.get("q")!) };
  };
  const openPath = async (path: string) => {
    const res = await press(HOME, "open", { path });
    return { ok: res.get("act") === "ok", said: res.get("msg") ?? "", command: res.get("q")! };
  };
  for (const p of paths.toReversed()) assert.ok((await openPath(p)).ok, p);
  return { ...t, drops, clock, ran, view, says, record, page, press, ask, openPath };
}

test("nothing open: it says how, needs no setting, and asks DuckDB nothing", async () => {
  const t = await start([]);
  assert.equal(t.view().summary, "Nothing open");
  assert.match(t.says(), /Drop it.*Open a path/);
  assert.match(await t.page(HOME), /<input type="file" multiple accept="\.csv,[^"]*\.duckdb,/);
  assert.equal(t.ran.length, 0);
});

test("a dropped file opens on its first rows; dropped again it's replaced, and deleting it deletes only the copy", real, async () => {
  const t = await start([]);
  const csv = await t.drop("duckdb", "Sales 2026.csv", "a,b\n1,<b>x</b>\n");
  assert.ok(csv!.ok, csv!.message);
  assert.equal(csv!.to.get("q"), HOME, "back to the page, which starts on it");
  const at = t.record(/^Sales 2026\.csv$/).command;
  const page = await t.page(at);
  assert.ok(page.includes("First 1 row") && page.includes("Kept until") && page.includes("2027-01-05"));
  assert.doesNotMatch(page, /<b>x/);
  const asked = await t.press(at, "query", { sql: "SELECT a + 41 AS n FROM sales_2026" });
  assert.ok((await t.page(asked.get("q")!)).includes("42"));

  assert.ok((await t.drop("duckdb", "Sales 2026.csv", "a\n1\n2\n"))!.ok);
  assert.equal(t.record(/^Sales 2026\.csv$/).command, at);
  assert.ok((await t.page(at)).includes("First 2 rows"));
  assert.equal(t.view().summary, "1 open, 1 table");

  const shop = await t.drop("duckdb", "shop.db", new Uint8Array(readFileSync(join(dir, "shop.duckdb"))));
  assert.ok(shop!.ok, shop!.message);
  const db = t.record(/^shop\.db$/).command;
  assert.match(t.says(db), /orders/);
  assert.equal((await t.press(db, "remove")).get("act"), "ok");
  assert.deepEqual(readdirSync(t.drops), ["Sales 2026.csv"]);
  assert.ok(existsSync(join(dir, "shop.duckdb")));
});

test("what isn't data, or goes wrong on the way, is refused and leaves nothing behind", real, async () => {
  const t = await start([]);
  for (const [name, body, why] of [
    ["notes.txt", "x", /It takes \.csv/],
    ["junk.duckdb", "nothing like it", /isn't a DuckDB or SQLite database/],
    [".csv", "a", /can't be used/],
  ] as const) {
    const r = await t.drop("duckdb", name, body);
    assert.equal(r!.ok, false, name);
    assert.match(r!.message, why);
  }
  assert.deepEqual(readdirSync(t.drops), []);
  assert.equal(t.ran.length, 0);
  assert.equal(MAX_BYTES, 2 * 1024 ** 3);

  assert.equal(cleanName("..\\..\\up.csv"), "up.csv");
  assert.equal(cleanName("nul.csv"), "_nul.csv");
  assert.equal(cleanName(`${"x".repeat(300)}.parquet`).length, 120);
  const out = await t.drop("duckdb", "../../out.csv", "a\n1\n");
  assert.ok(out!.ok);
  assert.deepEqual(readdirSync(t.drops), ["out.csv"]);
});

test("a copy goes after a week; a path stays, is read where it is, and is only forgotten", real, async () => {
  const t = await start([join(dir, "in", "small.csv")]);
  await t.drop("duckdb", "small.csv", "a\n1\n");
  assert.ok(t.record(/^small\.csv \(dropped\)$/) && t.record(/^small\.csv \(in\)$/), "told apart");
  t.clock.now += 7 * 24 * 3600_000 + 1000;
  await t.host.refresh();
  assert.deepEqual(readdirSync(t.drops), []);
  assert.equal(t.view().summary, "1 open, 1 table");
  assert.match(t.says(t.record(/^small\.csv$/).command), /Where/);
  assert.equal((await t.press(t.record(/^small\.csv$/).command, "remove")).get("act"), "ok");
  assert.equal(t.view().summary, "Nothing open");
  assert.ok(existsSync(join(dir, "in", "small.csv")));

  const quoted = await t.openPath(`"${join(dir, "in", "small.csv")}"`);
  assert.ok(quoted.ok && (await t.page(quoted.command)).includes("First 2 rows"));
  for (const [path, why] of [["small.csv", /whole path/], ["https://example.com/a.csv", /drop it/], [join(dir, "gone.csv"), /nothing at that path/], [join(dir, "in", "readme.txt"), /isn't a DuckDB/]] as const) {
    const r = await t.openPath(path);
    assert.equal(r.ok, false);
    assert.match(r.said, why);
  }
});

test("a database's tables and a folder's files are listed by name, and opened for their first rows", real, async () => {
  const t = await start();
  assert.equal(t.view().summary, "2 open, 6 tables");
  assert.ok(!JSON.stringify([...t.host.current().values()]).includes("readme"));
  const orders = await t.page(t.record(/^orders$/).command);
  for (const text of ["First 50 rows", "customer 49", "9007199254740993", "53.90", "DECIMAL(9,2)"]) assert.ok(orders.includes(text), text);
  assert.ok(!orders.includes("customer 50"));
  assert.ok((await t.page(t.record(/^old\.orders$/).command)).includes("First 1 row"));
  const file = await t.page(t.record(/^five\.parquet$/).command);
  for (const text of ["row 4", "DuckDB version", "Nulls"]) assert.ok(file.includes(text), text);
  assert.ok((await t.page(t.record(/^small\.csv$/).command)).includes("First 2 rows"));
});

test("a query answers on a page of its own; its rows are nowhere else", real, async () => {
  const t = await start();
  const r = await t.ask(/^shop\.duckdb$/, "SELECT who, id FROM orders WHERE who = 'customer 77' -- mine");
  assert.ok(r.ok, r.said);
  for (const text of ["customer 77", "9007199254741070", "1 row, in"]) assert.ok(r.page.includes(text), text);
  const sum = await t.ask(/^in$/, "SELECT sum(n) + 31400 AS total FROM five;");
  assert.ok(sum.page.includes("31410"));
  await t.host.refresh();
  const kept = JSON.stringify([[...t.host.current().values()], t.host.statuses()]);
  assert.ok(!kept.includes("31410") && !kept.includes("9007199254741070"), "no row in what Dovre holds");
  const log = JSON.stringify((await t.db.prepare("SELECT * FROM actions").all()).results) + t.lines.join();
  assert.match(log, /duckdb\.query/);
  assert.doesNotMatch(log, /customer|31410|SELECT/i);

  assert.equal((await t.press(HOME, "forget")).get("act"), "ok");
  assert.doesNotMatch(t.says(), /customer 77/);
  assert.equal(t.view(r.command), undefined);
});

test("its page: what's open by name, a table's first rows and columns, and a query, with the rows nowhere else", real, async () => {
  const t = await start();
  const call = async <T>(name: string, input: unknown = null) => { const r = await t.call("duckdb", name, input); return { said: r!.values.at(-1) as T, error: r!.error }; };
  const list = async () => (await call<Listing>("list")).said;
  const open = await list();
  assert.deepEqual(open.sources.map((s) => [s.label, s.kind, s.engine, s.tables.length]), [["shop.duckdb", "Database", "DuckDB", 4], ["in", "Folder", "DuckDB", 2]]);
  const table = (name: string) => open.sources.flatMap((s) => s.tables).find((x) => x.name === name)!;
  assert.deepEqual([table("five.parquet").sql, table("old.orders").sql], ['"five"', '"old"."orders"']);

  const orders = (await call<Given>("table", table("orders").id)).said as Exclude<Given, { error: string }>;
  assert.deepEqual([orders.columns, orders.rows.length, orders.more, orders.rows[0]], [["id", "who", "amount"], 50, true, ["9007199254740993", "customer 0", "0.00"]]);
  const five = (await call<Given>("table", table("five.parquet").id)).said as typeof orders;
  assert.deepEqual([five.about!.map((c) => c.name), five.about![0]!.hi, five.facts![0]], [["n", "t"], "4", ["Rows", "5"]]);
  assert.deepEqual(((await call<Given>("table", table("rough").id)).said as typeof orders).rows, [["<img src=x onerror=alert(1)>", null]]);

  const source = open.sources[0]!.id;
  const run = async (sql: unknown, from: unknown = source) => (await call<Given>("run", { source: from, sql })).said as Record<string, any>;
  assert.deepEqual((await run("SELECT id FROM orders WHERE who = 'customer 77'")).rows, [["9007199254741070"]]);
  assert.equal((await run("SELECT a.id FROM orders a, orders b")).rows.length, 200);
  await run("SELECT id FROM orders WHERE who = 'customer 77'");
  assert.deepEqual((await list()).asked.map((q) => q.sql.slice(0, 12)), ["SELECT id FR", "SELECT a.id "], "asked again, it moves to the front");
  assert.match((await run("SELECT nope FROM orders")).error, /nope/);
  const ran = t.ran.length;
  for (const [sql, from, why] of [["DROP TABLE orders", source, /Only one SELECT/], ["SELECT 1", "nope", /isn't open/], [1, source, /too long/], ["x".repeat(1e6), source, /too long/]] as const) assert.match((await run(sql, from)).error, why);
  for (const input of [null, 1, {}, "t-nope"]) assert.ok("error" in (await call<Given>("table", input)).said);
  assert.equal(t.ran.length, ran, "DuckDB never saw those");

  await t.host.refresh();
  const kept = JSON.stringify([[...t.host.current().values()], (await t.db.prepare("SELECT * FROM actions").all()).results, t.lines]);
  assert.ok(!kept.includes("9007199254741070"));

  assert.deepEqual([(await call<{ no?: string }>("open", join(dir, "gone.csv"))).error !== undefined, (await call("open", join(dir, "in", "small.csv"))).error], [true, undefined]);
  const more = await list();
  assert.equal(more.sources.flatMap((s) => s.tables).find((x) => x.id === more.landed)!.name, "small.csv");
  assert.equal((await list()).landed, undefined, "only once");
  await call("remove", more.sources.find((s) => s.label.startsWith("small"))!.id);
  await call("forget");
  assert.deepEqual([(await list()).sources.length, (await list()).asked], [2, []]);
  assert.ok(existsSync(join(dir, "in", "small.csv")));
});

test("a query that's stopped on the page stops DuckDB too", async () => {
  writeFileSync(join(dir, "y.duckdb"), "12345678DUCK and more");
  let stopped = false;
  const t = await start([join(dir, "y.duckdb")], (_args, o) => (/slow/.test(o?.input ?? "")
    ? new Promise((done) => o!.signal!.addEventListener("abort", () => { stopped = true; done({ stdout: "", stderr: "", code: 1 }); }))
    : Promise.resolve({ stdout: "[]", stderr: "", code: 0 })));
  const stop = new AbortController();
  const { sources } = (await t.call("duckdb", "list", null))!.values[0] as Listing;
  // Never answered: the page is gone.
  void t.call("duckdb", "run", { source: sources[0]!.id, sql: "SELECT 'slow'" }, { signal: stop.signal }).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  stop.abort();
  for (let i = 0; i < 100 && !stopped; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(stopped);
});

test("many rows and columns are cut, and it says so", real, async () => {
  const t = await start();
  const many = await t.ask(/^shop\.duckdb$/, "SELECT a.id FROM orders a, orders b");
  assert.ok(many.page.includes("The first 200 rows. There are more."));
  const wide = await t.page(t.record(/^wide$/).command);
  assert.ok(wide.includes("columns 31 to 40") && wide.includes("5 of 45"));
  assert.ok((await t.ask(/^shop\.duckdb$/, "SELECT 1 AS a, 2 AS a WHERE false")).page.includes("No rows."));
});

test("only one query that reads: nothing for DuckDB's own program gets through", real, async () => {
  const wrote = join(dir, "in", "written.txt");
  const hidden = `select 1 as a -- '\n;\n.once ${slash(wrote)}\nselect 2 as b\n-- '`;
  for (const sql of ["DROP TABLE orders", "SELECT 1; SELECT 2", "COPY orders TO 'x.csv'", "PRAGMA version", "select 1\n  .shell echo hi", "select ';'", hidden, hidden.replaceAll("\n", "\r"), ""]) {
    assert.ok("no" in queryOk(sql), sql);
  }
  assert.deepEqual(queryOk("select '.a' ;\n"), { sql: "select '.a'" });
  const t = await start();
  const before = t.ran.length;
  for (const source of [/^shop\.duckdb$/, /^in$/]) {
    const r = await t.ask(source, hidden);
    assert.equal(r.ok, false);
  }
  assert.equal(t.ran.length, before, "DuckDB never saw it");
  assert.ok(!existsSync(wrote));
});

test("a query stays inside its source", real, async () => {
  const t = await start();
  const other = `${slash(dir)}/out/other.csv`;
  for (const source of [/^shop\.duckdb$/, /^in$/]) {
    for (const sql of [`SELECT * FROM read_csv('${other}')`, `SELECT * FROM read_text('${slash(dir)}/in/../out/other.csv')`, "SELECT getenv('PATH') AS p"]) {
      const r = await t.ask(source, sql);
      assert.match(r.page, /DuckDB said/, sql);
      assert.ok(!r.page.includes("outsider"));
    }
  }
});

test("what the data says is inert on the page", real, async () => {
  const t = await start();
  const page = await t.page(t.record(/^rough$/).command);
  assert.ok(page.includes("NULL"));
  assert.doesNotMatch(page, /<img src=x|<b>name/);
});

test("what fails says so: a file that went away, a wrong query, a slow one", real, async () => {
  writeFileSync(join(dir, "in", "gone.csv"), "a\n1\n");
  const t = await start([join(dir, "shop.duckdb"), join(dir, "in", "gone.csv")]);
  rmSync(join(dir, "in", "gone.csv"));
  t.clock.now += 5 * 60_000;
  await t.host.refresh();
  assert.equal(t.view().summary, "1 of 2 open can't be read");
  assert.match(t.says(), /It isn't there/);
  assert.ok((await t.ask(/^shop\.duckdb$/, "SELECT nope FROM orders WHERE who = 'private person'")).page.includes("DuckDB said"));
  assert.ok(!t.lines.join().includes("private person"));

  // What a stopped run looks like: no words, and an exit code.
  const slow = await start(undefined, async (args, o) => (/slow/.test(o?.input ?? "") ? { stdout: "", stderr: "", code: 1 } : defaultRunner(args, o)));
  const r = await slow.ask(/^shop\.duckdb$/, "SELECT 'slow' AS x");
  assert.ok(r.page.includes("DuckDB was stopped") && !r.page.includes("No rows."));
});

test("tables are looked for again after five minutes or when asked, and stay when that fails", async () => {
  writeFileSync(join(dir, "x.duckdb"), "12345678DUCK and more");
  let down = false;
  const t = await start([join(dir, "x.duckdb")], async () => (down ? { stdout: "", stderr: "Error: locked", code: 1 } : { stdout: JSON.stringify([{ s: "main", t: "orders", c: "id", ty: "INTEGER" }]), stderr: "", code: 0 }));
  await t.host.refresh();
  assert.equal(t.ran.length, 1);
  down = true;
  t.clock.now += 5 * 60_000;
  await t.host.refresh();
  assert.equal(t.ran.length, 2);
  assert.equal(t.view().summary, "1 of 1 open can't be read");
  assert.match(t.says(), /locked/);
  assert.ok(t.record(/^orders$/), "what was there stays");
  down = false;
  assert.equal((await t.press(HOME, "read")).get("act"), "ok");
  assert.equal(t.view().summary, "1 open, 1 table");
});

/** A SQLite file as an app leaves it. `wal`: in WAL mode, which most apps use. */
function appDb(name: string, wal = false): string {
  const path = join(mkdtempSync(join(dir, "app-")), name);
  const db = new DatabaseSync(path);
  db.exec(`${wal ? "PRAGMA journal_mode = WAL;" : ""}
    CREATE TABLE people (id INTEGER PRIMARY KEY, who TEXT, score REAL, pic BLOB, gone);
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 119)
      INSERT INTO people SELECT 9007199254740993 + i, 'person ' || i, i * 1.5, x'0aff', NULL FROM n;
    CREATE TABLE "<b>odd</b> ""name" ("<i>x</i>" TEXT); INSERT INTO "<b>odd</b> ""name" VALUES ('<img src=x onerror=alert(1)>');
    CREATE VIEW broken AS SELECT * FROM nowhere;
    CREATE VIRTUAL TABLE notes USING fts5(body); INSERT INTO notes VALUES ('find me');`);
  db.close();
  return path;
}

test("a SQLite file opens dropped or by path, whatever it's called: its tables, first rows and queries, without DuckDB", async () => {
  const path = appDb("app.db");
  const t = await start([path]);
  assert.equal(t.view().summary, "1 open, 4 tables");
  const people = await t.page(t.record(/^people$/).command);
  for (const text of ["First 50 rows", "person 49", "9007199254740993", "73.5", "INTEGER", "0aff", "NULL"]) assert.ok(people.includes(text), text);
  assert.ok(!people.includes("person 50"));
  const odd = await t.page(t.record(/odd/).command);
  assert.ok(odd.includes("First 1 row"));
  assert.doesNotMatch(odd, /<img src=x|<b>odd|<i>x/);
  assert.match(await t.page(t.record(/^broken$/).command), /SQLite said.*nowhere/s);

  const r = await t.ask(/^app\.db$/, "SELECT who, id AS a, id + 1 AS a FROM people WHERE who = 'person 77' -- mine");
  assert.ok(r.ok, r.said);
  for (const text of ["person 77", "9007199254741070", "9007199254741071", "a (2)", "1 row, in"]) assert.ok(r.page.includes(text), text);
  assert.ok((await t.ask(/^app\.db$/, "SELECT body FROM notes WHERE notes MATCH 'find'")).page.includes("find me"));
  assert.ok((await t.ask(/^app\.db$/, "SELECT p.id FROM people p, people q")).page.includes("The first 200 rows. There are more."));
  assert.ok((await t.ask(/^app\.db$/, "SELECT 1 AS one WHERE 0")).page.includes("No rows."));
  await t.host.refresh();
  const log = JSON.stringify((await t.db.prepare("SELECT * FROM actions").all()).results) + t.lines.join();
  assert.ok(!(log + JSON.stringify([...t.host.current().values()])).includes("9007199254741070"), "its rows are kept nowhere");
  assert.doesNotMatch(log, /person 77|SELECT/i);

  for (const name of ["app.db", "app.sqlite", "app.sqlite3"]) {
    const d = await t.drop("duckdb", name, new Uint8Array(readFileSync(path)));
    assert.ok(d!.ok, d!.message);
    assert.match(t.says(t.record(new RegExp(`^${name}( \\(dropped\\))?$`)).command), /SQLite database.*people/);
  }
  assert.equal(t.ran.length, 0, "DuckDB was never asked");
});

test("a SQLite query only reads, and only its own file", async () => {
  const path = appDb("app.db");
  const other = appDb("other.db");
  const before = readFileSync(path);
  const t = await start([path]);
  for (const sql of ["DELETE FROM people", "ATTACH 'x' AS o", "PRAGMA user_version", "WITH a AS (SELECT 1) DELETE FROM people"]) assert.equal((await t.ask(/^app\.db$/, sql).catch(() => ({ ok: false }))).ok, false, sql);
  assert.match((await t.ask(/^app\.db$/, "SELECT load_extension('x') AS l")).page, /SQLite said/);
  // Past the check on the page, SQLite itself says no.
  for (const sql of [`ATTACH '${slash(other)}' AS o`, `VACUUM INTO '${slash(dir)}/stolen.db'`, "DELETE FROM people", "CREATE TEMP TABLE x (a)", "PRAGMA journal_mode = DELETE", "SELECT load_extension('x')"]) {
    assert.match((await sqliteRunner({ path, sql, max: 5 }, 9000))!, /"error":".*(not authorized|prohibited|authorization denied)/, sql);
  }
  assert.ok(!existsSync(join(dir, "stolen.db")));
  assert.ok(before.equals(readFileSync(path)));
  assert.deepEqual(readdirSync(join(path, "..")), ["app.db"]);
});

test("a SQLite file in WAL mode: nothing is left beside it, and a running app's last writes are there", async () => {
  const path = appDb("app.db", true);
  const beside = () => readdirSync(join(path, "..")).sort();
  assert.deepEqual(beside(), ["app.db"]);
  const t = await start([path]);
  assert.ok((await t.ask(/^app\.db$/, "SELECT count(*) AS n FROM people")).page.includes("120"));
  assert.deepEqual(beside(), ["app.db"]);

  const app = new DatabaseSync(path);
  app.exec("INSERT INTO people (who) VALUES ('just now')");
  assert.ok((await t.ask(/^app\.db$/, "SELECT who FROM people WHERE who = 'just now'")).page.includes("1 row, in"));
  const copy = join(dir, "copied.db");
  copyFileSync(path, copy);
  const d = await t.drop("duckdb", "copied.db", new Uint8Array(readFileSync(copy)));
  assert.ok(d!.ok);
  assert.match(t.says(t.record(/^copied\.db$/).command), /May miss the newest/);
  assert.ok(!t.says(t.record(/^app\.db$/).command).includes("May miss"));
  app.close();
});

test("a SQLite query that takes too long is stopped, and says so", async () => {
  const path = appDb("app.db");
  const forever = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n";
  const from = Date.now();
  assert.equal(await sqliteRunner({ path, sql: forever, max: 5 }, 700), undefined);
  assert.ok(Date.now() - from < 5000);
  const t = await start([path], undefined, (ask, ms) => sqliteRunner(ask, ask.sql?.includes("RECURSIVE") ? 700 : ms));
  const r = await t.ask(/^app\.db$/, forever);
  assert.ok(r.page.includes("SQLite was stopped") && !r.page.includes("No rows."));
});
