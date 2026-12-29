/**
 * DuckDB on Dovre 2.0's pack contract (core's docs/CANARY-SDK.md, on its `dovre-2.0` branch): drop a data file or a database on its page, or open a path, look
 * inside, and run one read-only query at a time. What's open is in opened.ts; reading the files and
 * shutting DuckDB in are the 1.x pack's (files.ts, data.ts).
 *
 * Its page is a script of its own (page/), through the contract's `app`, with the blocks for Terminal.
 *
 * Rows are read when a record is opened, or the page asks, and go to that answer only: never kept, logged, searchable or
 * given to a model. What's kept, in memory, is table and column names and the last queries' text. A
 * query's page asks DuckDB again each time it's drawn, as Dovre does when something else changes.
 *
 * A pack never runs programs, so the instance hands this one its two: `run` is `duckdb` (data.ts's
 * `defaultRunner`), and `sqlite` is Node on sqlite-child.mts, for SQLite files (sqlite.ts's `sqliteRunner`).
 * `dir` is where copies of dropped files go.
 */
import { createHash, randomUUID } from "node:crypto";
import { sqlOk } from "./agent.ts";
import { createDuckDbData, type DuckDbData, type DuckDbRunner, type DuckDbTarget, MAX_SQL, type Row, type Rows } from "./data.ts";
import { fromSql, ident, look, type Look, open, type Opened } from "./files.ts";
import { DUCKDB_SCHEMA_SQL } from "./schema.ts";
import { definePack, details, type LeafBlock, type PackContext, type PackUi, source } from "dovre/canary/sdk.ts";
import { ACCEPT, createOpened, KEEP_DAYS, MAX_BYTES, type Open } from "./opened.ts";
import { createSqlite, type SqliteRunner } from "./sqlite.ts";
import { pageOf } from "../page/kit.ts";

type File = Extract<Opened, { type: "file" }>;
type Table = { id: string; name: string; from: string; cols: [string, string][]; size?: number; file?: string };
type Read = { at: number; tables: Table[]; more: boolean; error?: string };
type Asked = { id: string; t: string; label: string; sql: string; at: number };
type Shown = Pick<Open, "id" | "label" | "path" | "until" | "sqlite"> & { kind: string } & Read;
type Seen = { sources: Shown[]; asked: Asked[] };
type Answer = { rows: Rows; error?: undefined } | { rows?: undefined; error: string; by?: "DuckDB" | "SQLite" };
type Opening = { answer: Answer; look?: Look } | undefined;
/** What its page lists: everything open, by name. `sql` is what a query calls a table. */
export type Listing = {
  sources: { id: string; label: string; kind: string; path?: string; until?: number; engine: string; stale: boolean; error?: string; more: boolean; tables: { id: string; name: string; sql: string; cols: [string, string][]; size?: number }[] }[];
  asked: { source: string; label: string; sql: string; at: number }[];
  accept: readonly string[];
  /** The table to start on: something was dropped or opened just now. */
  landed?: string;
};
/** Rows as its page gets them: every value as text, NULL as null. */
export type Given = { error: string; by?: string } | {
  columns: string[]; rows: (string | null)[][]; more: boolean; ms: number;
  about?: { name: string; type: string; nulls?: string; lo?: string; hi?: string }[]; facts?: [string, string][];
};

const EVERY_MS = 5 * 60_000;
/** Under the ten seconds an opened record may take, so DuckDB is stopped and not left running. */
export const QUERY_MS = 9000;
const ROWS = 200;
const FIRST = 50;
/** A page takes ten columns a table. */
const ACROSS = 10;
const MAX_COLS = 40;
const MAX_TABLES = 200;
const MAX_COLUMN_ROWS = 50_000;
const KEEP = 20;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function ago(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}
const hashed = (kind: string, ...parts: string[]) => `${kind}-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24)}`;
const sourceRecord = (t: string) => hashed("s", t);
const why = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 300);
const bytes = (n: number) => (n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
const kindOf = (t: Open) => (t.isDir ? "Folder" : t.file ? "File" : t.sqlite ? "SQLite database" : "Database");
const engine = (t: Pick<Open, "sqlite">) => (t.sqlite ? "SQLite" : "DuckDB");
/** A file is one table, so that's its page: another for the file around it would say nothing more. */
const single = (x: Shown) => x.kind === "File" && x.tables.length === 1;
/** The name a query knows it by: a folder's and a file's are views, named after the file. */
const inSql = (t: Table) => (t.file === undefined ? t.from : ident(t.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]/g, "_")));
const text = (v: unknown) => (v == null ? undefined : String(v));
const mainRecord = (x: Shown) => (single(x) ? x.tables[0]!.id : sourceRecord(x.id));

/**
 * The query as it may run, or why not. On top of agent.ts's own check, which leaves out what's
 * between quotes even in a comment: no `;` and no line that starts with a dot, wherever it is, as
 * DuckDB's program takes `.once file` or `.shell` between two statements for a command of its own.
 */
export function queryOk(raw: string): { sql: string } | { no: string } {
  const text = raw.replace(/\r\n?/g, "\n").trim().replace(/;$/, "").trimEnd();
  if (text.includes(";")) return { no: "A query can't have a ; in it, not even between quotes." };
  if (/^\s*\./m.test(text)) return { no: "No line in a query can start with a dot." };
  const sql = sqlOk(text);
  return sql ? { sql } : { no: "Only one SELECT, or WITH and a SELECT, and nothing that writes or loads." };
}

/** At most `n` rows and one, every value as DuckDB writes it: JSON would round a long number. */
const asText = (sql: string, n: number) => `SELECT CAST(COLUMNS(*) AS VARCHAR) FROM (\n${sql}\n) LIMIT ${n + 1};`;

/** A run that was stopped says nothing, and data.ts would take that for no rows. */
export const saying = (run: DuckDbRunner): DuckDbRunner => async (args, o) => {
  const r = await run(args, { ...o, timeoutMs: QUERY_MS });
  if ((r.code ?? 0) === 0 || r.stderr.trim()) return r;
  return { ...r, stderr: `DuckDB was stopped: it took over ${QUERY_MS / 1000} seconds, or answered too much.` };
};

export function createDuckDbPack2(o: { run: DuckDbRunner; sqlite: SqliteRunner; dir: string }) {
  const run = saying(o.run);
  const isId = (v: unknown): v is string => typeof v === "string" && v.length <= 100;
  const opened = createOpened({ dir: o.dir });
  const kept = new Map<string, Read>();
  const sqlite = (ctx: PackContext, signal?: AbortSignal) => createSqlite({ run: (ask, ms) => o.sqlite(ask, ms, signal), timeoutMs: QUERY_MS, now: ctx.now });
  /** One query in the source's own SQL: `n` rows and one, to tell that there are more. */
  const query = (ctx: PackContext, data: DuckDbData, t: Open, sql: string, n: number, signal?: AbortSignal) =>
    answer(t, t.sqlite ? sqlite(ctx, signal).query(t.path, sql, n + 1) : data.query(t.id, asText(sql, n), n + 1), n);
  let asked: Asked[] = [];
  let landed: string | undefined;

  const here = async (ctx: PackContext, signal?: AbortSignal): Promise<{ sources: Open[]; data: DuckDbData }> => {
    const sources = await opened.list(ctx.kv, ctx.now());
    for (const id of kept.keys()) if (!sources.some((s) => s.id === id)) kept.delete(id);
    return { sources, data: createDuckDbData({ sources, run: signal ? (args, how) => run(args, { ...how, signal }) : run, now: ctx.now }) };
  };
  /** Where to go once something is open: a file's first rows, or what's in a folder or database. */
  const openedNow = async (ctx: PackContext, id: string) => {
    kept.delete(id);
    const t = (await here(ctx)).sources.find((s) => s.id === id);
    const file = t?.file && open(t, "");
    landed = t && file && file.type === "file" ? fileTable(t, file, nameOf(t)).id : id;
    return { ok: true, message: "Opened.", next: `packs duckdb show ${t && file && file.type === "file" ? fileTable(t, file, nameOf(t)).id : sourceRecord(id)}` };
  };
  const nameOf = (t: DuckDbTarget) => t.path.split(/[\\/]/).pop()!;
  const fileTable = (t: DuckDbTarget, f: File, name: string): Table =>
    ({ id: hashed("t", t.id, name), name, from: fromSql(f.kind, f.files), cols: [], size: f.size, file: f.rel });

  /** What's in a source, by name. A folder's and a file's are listed without DuckDB. */
  async function tablesIn(ctx: PackContext, data: DuckDbData, t: Open): Promise<Pick<Read, "tables" | "more">> {
    if (t.isDir || t.file) {
      const got = open(t, "");
      if (!got) throw new Error("It isn't there, or can't be read.");
      if (got.type === "file") return { tables: [fileTable(t, got, nameOf(t))], more: false };
      const files = got.entries.filter((e) => !e.isDir);
      return {
        tables: files.slice(0, MAX_TABLES).flatMap((e) => {
          const f = open(t, e.rel);
          return f?.type === "file" ? [fileTable(t, f, e.name)] : [];
        }),
        more: got.capped || files.length > MAX_TABLES,
      };
    }
    if (t.sqlite) {
      const { tables, more } = await sqlite(ctx).tables(t.path, MAX_TABLES);
      return { tables: tables.map(({ name, cols }) => ({ id: hashed("t", t.id, name), name, from: ident(name), cols })), more };
    }
    const { rows, capped } = await data.query(t.id, DUCKDB_SCHEMA_SQL, MAX_COLUMN_ROWS);
    const by = Map.groupBy(rows, (r) => JSON.stringify([r.s, r.t]));
    return {
      tables: [...by.values()].slice(0, MAX_TABLES).map((cols) => {
        const [s, name] = [String(cols[0]!.s), String(cols[0]!.t)];
        return {
          id: hashed("t", t.id, s, name), name: s === "main" ? name : `${s}.${name}`, from: `${ident(s)}.${ident(name)}`,
          cols: cols.map((c): [string, string] => [String(c.c), String(c.ty)]),
        };
      }),
      more: capped || by.size > MAX_TABLES,
    };
  }

  const read = async (ctx: PackContext): Promise<Seen> => {
    const { sources, data } = await here(ctx);
    return {
      sources: await Promise.all(sources.map(async (t) => {
        let r = kept.get(t.id);
        if (!r || ctx.now() - r.at >= EVERY_MS) {
          try {
            r = { at: ctx.now(), ...(await tablesIn(ctx, data, t)) };
          } catch (e) {
            // What was there last time stays, and the source says it isn't up to date.
            r = { at: ctx.now(), tables: r?.tables ?? [], more: r?.more ?? false, error: why(e) };
          }
          kept.set(t.id, r);
        }
        return { id: t.id, label: t.label, path: t.path, ...(t.until ? { until: t.until } : {}), ...(t.sqlite ? { sqlite: t.sqlite } : {}), kind: kindOf(t), ...r };
      })),
      asked,
    };
  };

  const answer = async (t: Open, work: Promise<Rows>, n: number): Promise<Answer> => {
    try {
      const r = await work;
      return { rows: { ...r, rows: r.rows.slice(0, n), capped: r.capped || r.rows.length > n } };
    } catch (e) {
      // Shown on the page and never thrown: Dovre logs what's thrown, and what it says can quote the query and its values.
      return { error: why(e), by: engine(t) };
    }
  };

  /** What a table's page has: its first rows, and what a file says about itself. */
  async function opening(ctx: PackContext, id: string, signal?: AbortSignal): Promise<Opening> {
    const { sources, data } = await here(ctx, signal);
    for (const t of sources) {
      const table = kept.get(t.id)?.tables.find((x) => x.id === id);
      if (!table) continue;
      const first = `SELECT * FROM ${table.from}`;
      if (table.file === undefined) return { answer: await query(ctx, data, t, first, FIRST, signal) };
      // Opened again, so a file that was swapped for a link out of its folder is refused.
      const file = open(t, table.file);
      if (file?.type !== "file") return { answer: { error: "The file isn't there any more." } };
      const [seen, got] = await Promise.all([look(data, t.id, file, { size: 1, page: 0 }), answer(t, data.scan(t.id, asText(first, FIRST), FIRST + 1), FIRST)]);
      return { answer: got, look: seen };
    }
    return undefined;
  }
  const given = (a: Answer): Given => (a.error !== undefined
    ? { error: a.error, ...(a.by ? { by: a.by } : {}) }
    : { columns: a.rows.columns, rows: a.rows.rows.map((r) => a.rows.columns.map((c) => text(r[c]) ?? null)), more: a.rows.capped, ms: a.rows.ms });

  /** Rows as tables of ten columns, side by side being more than a page takes. */
  const rowTables = (ui: PackUi, title: string, r: Rows): (LeafBlock | false)[] => {
    const cols = r.columns.slice(0, MAX_COLS);
    const numeric = new Set(cols.filter((c) => r.rows.every((x) => x[c] == null || /^-?\d+(\.\d+)?$/.test(String(x[c])))));
    const items = r.rows.map((row: Row, i) => ({ row, i }));
    const parts = Array.from({ length: Math.ceil(cols.length / ACROSS) }, (_, i) => cols.slice(i * ACROSS, (i + 1) * ACROSS));
    return [
      ...parts.map((part, p) => ui.table<{ row: Row; i: number }>({
        title: parts.length > 1 ? `${title}, columns ${p * ACROSS + 1} to ${p * ACROSS + part.length}` : title,
        items, id: ({ i }) => i,
        columns: part.map((c) => ({ label: c, value: ({ row }) => (row[c] == null ? { text: "NULL", tone: "neutral" as const } : String(row[c])), num: numeric.has(c) })),
      })),
      r.columns.length > MAX_COLS && ui.facts("More columns", [{ label: "Not shown", value: `${r.columns.length - MAX_COLS} of ${r.columns.length}. Name the ones you want in a query.` }]),
    ];
  };

  return definePack({
    id: "duckdb",
    name: "DuckDB",
    icon: "db",
    about: "Look inside your DuckDB and SQLite databases, Parquet, CSV and JSON files, and query them, read-only.",
    execution: "local-only",

    sources: {
      duckdb: source({ label: "Tables and files", everyMs: 60_000, load: read }),
    },

    details: details({
      load: async (ctx, { id }): Promise<Opening> => {
        const q = asked.find((x) => x.id === id);
        if (!q) return opening(ctx, id);
        const { sources, data } = await here(ctx);
        const t = sources.find((s) => s.id === q.t);
        return { answer: t ? await query(ctx, data, t, q.sql, ROWS) : { error: "What it asked isn't open any more." } };
      },
      show({ data, id, ui }) {
        if (!data) return {};
        const { answer: a, look: l } = data;
        if (a.error !== undefined) return { facts: [{ label: a.by ? `${a.by} said` : "Problem", value: { text: a.error, tone: "bad" } }] };
        const isQuery = id.startsWith("q-");
        const n = a.rows.rows.length;
        const leaves = new Map(l?.leaves?.map((x) => [x.col, x]));
        return {
          facts: [
            isQuery && { label: "Answer", value: a.rows.capped ? { text: `The first ${n} rows. There are more.`, tone: "warn" } : `${plural(n, "row", "rows")}, in ${a.rows.ms} ms` },
            l?.facts?.rows !== undefined && { label: "Rows", value: l.facts.rows },
            l?.facts?.createdBy && { label: "Written by", value: l.facts.createdBy },
          ],
          blocks: [
            l && l.columns.length > 0 && ui.table({
              title: "Columns", items: l.columns, id: (c) => c.name,
              columns: [
                { label: "Column", value: (c) => c.name },
                { label: "Type", value: (c) => c.type },
                ...(leaves.size ? [
                  { label: "Nulls", value: (c: Look["columns"][number]) => leaves.get(c.name)?.nulls, num: true, minor: true },
                  { label: "Lowest", value: (c: Look["columns"][number]) => leaves.get(c.name)?.lo, minor: true },
                  { label: "Highest", value: (c: Look["columns"][number]) => leaves.get(c.name)?.hi, minor: true },
                ] : []),
              ],
            }),
            ...(n > 0 ? rowTables(ui, isQuery ? "Rows" : `First ${plural(n, "row", "rows")}`, a.rows) : [ui.facts("Rows", [{ label: "Answer", value: "No rows." }])]),
          ],
        };
      },
    }),

    files: {
      label: "Drop a CSV, Parquet, JSON, DuckDB or SQLite file anywhere here",
      accept: ACCEPT,
      maxBytes: MAX_BYTES,
      take: async (ctx, { name, body }) => {
        const r = await opened.take(name, body, ctx.now());
        if ("no" in r) return { ok: false, message: r.no };
        // Back to the page it was dropped on, which starts on it.
        return { ...(await openedNow(ctx, r.id)), next: "packs duckdb" };
      },
    },

    app: {
      ...pageOf(import.meta.url),
      covers: "page",
      calls: {
        list: {
          about: "List what's open, by name",
          run: async (ctx): Promise<Listing> => {
            const s = await read(ctx);
            const start = landed;
            landed = undefined;
            return {
              sources: s.sources.map((x) => ({
                id: x.id, label: x.label, kind: x.kind, engine: engine(x), more: x.more, stale: x.until !== undefined && x.sqlite === "wal",
                ...(x.until ? { until: x.until } : { path: x.path }), ...(x.error ? { error: x.error } : {}),
                tables: x.tables.map((t) => ({ id: t.id, name: t.name, sql: inSql(t), cols: t.cols, ...(t.size === undefined ? {} : { size: t.size }) })),
              })),
              asked: s.asked.map((q) => ({ source: q.t, label: q.label, sql: q.sql, at: q.at })),
              accept: ACCEPT,
              ...(start ? { landed: start } : {}),
            };
          },
        },
        table: {
          about: "Read a table's first rows and columns",
          run: async (ctx, input, { signal }): Promise<Given> => {
            const got = isId(input) ? await opening(ctx, input, signal) : undefined;
            if (!got) return { error: "That isn't open any more." };
            const rows = given(got.answer);
            if ("error" in rows || !got.look) return rows;
            const leaves = new Map(got.look.leaves?.map((x) => [x.col, x]));
            const f = got.look.facts;
            return {
              ...rows,
              about: got.look.columns.map((c) => { const l = leaves.get(c.name); return { name: c.name, type: c.type, nulls: text(l?.nulls), lo: text(l?.lo), hi: text(l?.hi) }; }),
              facts: [...(f?.rows === undefined ? [] : [["Rows", String(f.rows)] as [string, string]]), ...(f?.createdBy ? [["Written by", String(f.createdBy)] as [string, string]] : [])],
            };
          },
        },
        run: {
          about: "Run one read-only query",
          run: async (ctx, input, { signal }): Promise<Given> => {
            const { source: from, sql } = (input ?? {}) as { source?: unknown; sql?: unknown };
            const { sources, data } = await here(ctx, signal);
            const t = sources.find((s) => s.id === from);
            if (!t) return { error: "That isn't open any more." };
            if (typeof sql !== "string" || sql.length > MAX_SQL) return { error: "The query is too long." };
            const q = queryOk(sql);
            if ("no" in q) return { error: q.no };
            // Run again unchanged, it moves to the front.
            asked = [{ id: `q-${randomUUID().slice(0, 13)}`, t: t.id, label: t.label, sql: q.sql, at: ctx.now() }, ...asked.filter((x) => x.t !== t.id || x.sql !== q.sql)].slice(0, KEEP);
            return given(await query(ctx, data, t, q.sql, ROWS, signal));
          },
        },
        open: {
          about: "Open a file or folder where it is",
          writes: true,
          async *run(ctx, input) {
            const r = await opened.open(ctx.kv, typeof input === "string" ? input.slice(0, 4000) : "");
            if ("no" in r) {
              yield { no: r.no };
              // For Dovre's list of writes, which would say it was opened.
              throw new Error("It wasn't opened.");
            }
            await openedNow(ctx, r.id);
            yield {};
          },
        },
        remove: {
          about: "Delete a dropped copy, or forget a path",
          writes: true,
          run: async (ctx, input) => {
            const t = (await here(ctx)).sources.find((s) => s.id === input);
            if (t) await opened.remove(ctx.kv, t);
            asked = asked.filter((q) => q.t !== input);
          },
        },
        look: { about: "Look for tables and files again", writes: true, run: () => { kept.clear(); } },
        forget: { about: "Forget the queries asked since Dovre started", writes: true, run: () => { asked = []; } },
      },
    },

    actions: {
      open: {
        about: "Open a file or folder where it is",
        clicks: "once",
        run: async (ctx, { fields }) => {
          const r = await opened.open(ctx.kv, fields.path ?? "");
          return "no" in r ? { ok: false, message: r.no } : openedNow(ctx, r.id);
        },
      },
      remove: {
        about: "Delete a dropped copy, or forget a path",
        clicks: "once",
        run: async (ctx, { target }) => {
          const t = (await here(ctx)).sources.find((s) => s.id === target.source);
          if (!t) return { ok: true, message: "It was gone already.", next: "packs duckdb" };
          await opened.remove(ctx.kv, t);
          asked = asked.filter((q) => q.t !== t.id);
          return { ok: true, message: t.until ? "The copy is deleted." : "Taken off the list. The file is where it was.", next: "packs duckdb" };
        },
      },
      query: {
        about: "Run one read-only query",
        clicks: "once",
        run: async (ctx, { target, fields }) => {
          const t = (await here(ctx)).sources.find((s) => s.id === target.source);
          if (!t) return { ok: false, message: "That isn't open any more." };
          const q = queryOk(fields.sql ?? "");
          // The message is logged, so it never has the query in it.
          if ("no" in q) return { ok: false, message: q.no };
          const made = { id: `q-${randomUUID().slice(0, 13)}`, t: t.id, label: t.label, sql: q.sql, at: ctx.now() };
          asked = [made, ...asked].slice(0, KEEP);
          return { ok: true, message: `Asked ${engine(t)}.`, next: `packs duckdb show ${made.id}` };
        },
      },
      forget: {
        about: "Forget the queries asked since Dovre started",
        clicks: "once",
        run: async () => {
          asked = [];
          return { ok: true, message: "Forgotten.", next: "packs duckdb" };
        },
      },
      read: {
        about: "Look for tables and files again",
        clicks: "once",
        run: async () => {
          kept.clear();
          return { ok: true, message: "Looked again." };
        },
      },
    },

    show({ sources, now, ui }) {
      const s = sources.duckdb.data;
      if (!s) return { summary: sources.duckdb.error ? "Not read" : "Reading…", page: { blocks: [ui.facts("DuckDB", [{ label: "Now", value: sources.duckdb.error ?? "Reading…" }])] } };
      const failed = s.sources.filter((x) => x.error);
      const count = s.sources.reduce((n, x) => n + x.tables.length, 0);
      const byId = new Map(s.sources.map((x) => [x.id, x]));
      const ask = (x: Shown, sql: string, label = "Run a query") =>
        ui.act("query", { label, question: `Run this in ${x.label}? It can only read.`, target: { source: x.id }, fields: [ui.field.area("sql", { label: x.sqlite ? "SQL, as SQLite writes it" : "SQL", required: true, max: MAX_SQL, value: sql })] });
      const remove = (x: Shown) =>
        ui.act("remove", { label: x.until ? "Delete this copy" : "Take off the list", question: x.until ? "Delete Dovre's copy? The file you dropped stays where it was." : "Take it off the list? What's there isn't touched.", target: { source: x.id } });
      const where = (x: Shown) => (x.until ? { label: "Kept until", value: `${new Date(x.until).toISOString().slice(0, 10)}, a copy of what you dropped` } : { label: "Where", value: x.path, mono: true });
      const starter = (t: Table | undefined) => (t ? `SELECT *\nFROM ${inSql(t)}\nLIMIT 100` : "SELECT 1 AS one");

      return {
        summary: !s.sources.length ? "Nothing open" : failed.length ? `${failed.length} of ${s.sources.length} open can't be read` : `${s.sources.length} open, ${plural(count, "table", "tables")}`,
        ...(failed.length ? { badge: { text: "Problem", tone: "warn" as const } } : {}),
        entries: [
          ...s.asked.map((q) => {
            const x = byId.get(q.t);
            // Its words are on its own page only: a title is in search.
            return ui.record({
              id: q.id, title: `Query in ${q.label}, ${new Date(q.at).toISOString().slice(11, 19)} UTC`, group: "Asked", note: ago(q.at, now),
              facts: [{ label: "In", value: q.label, ...(x ? { opens: mainRecord(x) } : {}) }],
              blocks: [ui.stream({ id: "sql", title: "SQL", items: [{ id: "sql", text: q.sql }] })],
              actions: [x && ask(x, q.sql, "Change and run")],
            });
          }),
          ...s.sources.filter((x) => !single(x)).map((x) =>
            ui.record({
              id: sourceRecord(x.id), title: x.label, group: "Open", note: x.error ? "Can't be read" : `${x.kind} · ${plural(x.tables.length, "table", "tables")}`,
              facts: [
                { label: "Kind", value: x.kind },
                where(x),
                x.until !== undefined && x.sqlite === "wal" && { label: "May miss the newest", value: "Its app can keep its last writes in a -wal file beside the original. Open its path to have those too." },
                x.error && { label: "Problem", value: { text: x.error, tone: "bad" } },
                { label: "Looked at", value: ago(x.at, now) },
                x.more && { label: "Not listed", value: `Only the first ${x.tables.length} are here. A query reaches the rest.` },
              ],
              blocks: [x.tables.length > 0 && tableList(ui, "Tables", x.tables)],
              actions: [ask(x, starter(x.tables[0])), remove(x)],
            })),
          ...s.sources.flatMap((x) => x.tables.map((t) =>
            ui.record({
              id: t.id, title: single(x) ? x.label : t.name, group: single(x) ? "Open" : `In ${x.label}`, note: t.size === undefined ? plural(t.cols.length, "column", "columns") : bytes(t.size),
              facts: [
                single(x) ? where(x) : { label: "In", value: x.label, opens: sourceRecord(x.id) },
                t.size !== undefined && { label: "Size", value: bytes(t.size) },
              ],
              blocks: [t.cols.length > 0 && ui.table({ title: "Columns", items: t.cols, id: ([c]) => c, columns: [{ label: "Column", value: ([c]) => c }, { label: "Type", value: ([, ty]) => ty }] })],
              actions: [ask(x, starter(t)), single(x) && remove(x)],
            }))),
        ],
        page: {
          blocks: ui.blocks([
            !s.sources.length && ui.facts("Two ways to open something", [
              { label: "Drop it", value: `Dovre keeps a copy on this machine for ${KEEP_DAYS} days, or until you delete it.` },
              { label: "Open a path", value: "For a folder, a big file, or one that changes. It's read where it is, and stays on the list." },
            ]),
            failed.length > 0 && ui.facts("Can't be read", failed.map((x) => ({ label: x.label, value: { text: x.error, tone: "bad" as const }, opens: mainRecord(x) }))),
            s.sources.length > 0 && ui.table({
              title: "Open", items: s.sources, id: (x) => x.id, opens: mainRecord,
              columns: [{ label: "Name", value: (x) => x.label }, { label: "Kind", value: (x) => x.kind }, { label: "Tables", value: (x) => (x.error && !x.tables.length ? "" : x.tables.length), num: true }],
            }),
            s.asked.length > 0 && ui.table({
              title: "Asked since Dovre started", items: s.asked, id: (q) => q.id, opens: (q) => q.id,
              columns: [{ label: "Query", value: (q) => q.sql }, { label: "In", value: (q) => q.label, minor: true }, { label: "When", value: (q) => ago(q.at, now), minor: true }],
            }),
          ]),
          actions: [
            ui.act("open", { label: "Open a path", fields: [ui.field.text("path", { label: "File or folder", required: true, placeholder: "C:\\data\\sales.parquet" })] }),
            ...(s.sources.length ? [ui.act("read", { label: "Look again" })] : []),
            ...(s.asked.length ? [ui.act("forget", { label: "Forget the queries", question: "Forget these queries? Nothing you've opened changes." })] : []),
          ],
        },
      };
    },
  });
}

function tableList(ui: PackUi, title: string, tables: Table[]) {
  return ui.table({
    title, items: tables, id: (t) => t.id, opens: (t) => t.id,
    columns: [{ label: "Table", value: (t) => t.name }, { label: "Holds", value: (t) => (t.size === undefined ? plural(t.cols.length, "column", "columns") : bytes(t.size)), num: true }],
  });
}
