/**
 * One read of one SQLite file, in a Node of its own (sqlite.ts starts it): the question comes in on stdin
 * and the answer goes out as JSON. SQLite never lets go while it works, so this has to be a process that
 * can be stopped. Its authorizer allows reads only: ATTACH would open any other file, Node's --permission or not.
 */
import { constants as c, DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import type { SqliteAnswer, SqliteAsk } from "./sqlite.ts";

const READS = new Set<number>([c.SQLITE_SELECT, c.SQLITE_READ, c.SQLITE_RECURSIVE]);
/** What listing tables needs, and what full-text tables ask for themselves. */
const PRAGMAS = new Set(["table_list", "table_info", "table_xinfo", "index_list", "index_info", "foreign_key_list", "data_version"]);
const BLOB_BYTES = 32;

const shown = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (!(v instanceof Uint8Array)) return String(v);
  return `x'${Buffer.from(v.subarray(0, BLOB_BYTES)).toString("hex")}'${v.length > BLOB_BYTES ? `… (${v.length} bytes)` : ""}`;
};

/** Rows are objects by column name, so a second `a` is `a (2)`. */
function named(raw: string[]): string[] {
  const seen = new Set<string>();
  return raw.map((name) => {
    let as = name;
    for (let n = 2; seen.has(as); n++) as = `${name} (${n})`;
    seen.add(as);
    return as;
  });
}

/** Named here, as the release check takes the option written out for a tool's of the same name (Pack API 2.11). */
const readOnly = true;

function answer(ask: SqliteAsk): SqliteAnswer {
  const db = new DatabaseSync(ask.immutable ? new URL(ask.immutable) : ask.path, { readOnly, timeout: 2000 });
  db.exec("PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY;");
  db.setAuthorizer((code, a, b) => {
    if (READS.has(code)) return c.SQLITE_OK;
    if (code === c.SQLITE_FUNCTION) return b?.toLowerCase() === "load_extension" ? c.SQLITE_DENY : c.SQLITE_OK;
    return code === c.SQLITE_PRAGMA && PRAGMAS.has(a?.toLowerCase() ?? "") ? c.SQLITE_OK : c.SQLITE_DENY;
  });

  if (ask.sql === undefined) {
    const all = db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name LIMIT ?").all(ask.max + 1) as { name: string }[];
    return {
      tables: all.slice(0, ask.max).map(({ name }) => {
        try {
          return { name, cols: (db.prepare("SELECT name, type FROM pragma_table_info(?)").all(name) as { name: string; type: string }[]).map((x): [string, string] => [x.name, x.type]) };
        } catch {
          // A view of something that's gone. Opening it says what's wrong.
          return { name, cols: [] };
        }
      }),
      more: all.length > ask.max,
    };
  }

  const q = db.prepare(ask.sql);
  q.setReadBigInts(true);
  q.setReturnArrays(true);
  const columns = named(q.columns().map((x) => x.name));
  const rows: Record<string, string | null>[] = [];
  for (const row of q.iterate() as unknown as Iterable<unknown[]>) {
    rows.push(Object.fromEntries(columns.map((name, i) => [name, shown(row[i])])));
    if (rows.length >= ask.max) break;
  }
  return { columns, rows };
}

let out: SqliteAnswer;
try {
  out = answer(JSON.parse(await text(process.stdin)));
} catch (e) {
  out = { error: String((e as Error)?.message ?? e) };
}
process.stdout.write(JSON.stringify(out));
