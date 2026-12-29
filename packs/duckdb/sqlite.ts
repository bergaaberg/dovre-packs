/**
 * SQLite files in the DuckDB pack: read-only, by Node's own SQLite in a process that's stopped when it
 * takes too long (sqlite-child.mts). Queries are in SQLite's SQL, not DuckDB's.
 */
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Rows } from "./data.ts";

/** Without `sql` it lists the tables. `immutable` is the file as a URL SQLite opens without a file beside it. */
export type SqliteAsk = { path: string; immutable?: string; sql?: string; max: number };
type Tables = { tables: { name: string; cols: [string, string][] }[]; more: boolean };
export type SqliteAnswer = Tables | { columns: string[]; rows: Record<string, string | null>[] } | { error: string };
/** What the process wrote, or undefined when it was stopped or fell over. */
export type SqliteRunner = (ask: SqliteAsk, timeoutMs: number, signal?: AbortSignal) => Promise<string | undefined>;

const CHILD = fileURLToPath(new URL("./sqlite-child.mts", import.meta.url));

/** The first bytes of a file. */
export function headOf(path: string): Buffer {
  const head = Buffer.alloc(20);
  const file = openSync(path, "r");
  try {
    readSync(file, head, 0, head.length, 0);
  } finally {
    closeSync(file);
  }
  return head;
}
export const isSqlite = (head: Buffer) => head.toString("latin1", 0, 16) === "SQLite format 3\0";
/** Its newest writes may be in a `-wal` file beside it. */
export const isWal = (head: Buffer) => head[18] === 2 || head[19] === 2;

export const sqliteRunner: SqliteRunner = (ask, timeoutMs, signal) =>
  new Promise((done) => {
    const may = [CHILD, ask.path, `${ask.path}-wal`, `${ask.path}-shm`, `${ask.path}-journal`].map((p) => `--allow-fs-read=${p}`);
    // An empty environment: nothing in it is the query's business.
    const child = execFile(process.execPath, ["--no-warnings", "--permission", ...may, CHILD], { timeout: timeoutMs, signal, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, env: {}, windowsHide: true },
      (e, stdout) => done(e ? undefined : stdout));
    child.stdin!.on("error", () => {});
    child.stdin!.end(JSON.stringify(ask));
  });

export function createSqlite(o: { run: SqliteRunner; timeoutMs: number; now: () => number }) {
  const ask = async <T extends SqliteAnswer>(path: string, rest: Pick<SqliteAsk, "sql" | "max">): Promise<Exclude<T, { error: string }>> => {
    const real = realpathSync(path);
    // Opened the usual way, a database in WAL mode gets two new files beside it, even to be read. When it has
    // none, no program has it open, and it can be read as it lies.
    const alone = isWal(headOf(real)) && !existsSync(`${real}-wal`);
    const url = pathToFileURL(real);
    url.searchParams.set("immutable", "1");
    const said = await o.run({ path: real, ...(alone ? { immutable: url.href } : {}), ...rest }, o.timeoutMs);
    if (said === undefined) throw new Error(`SQLite was stopped: it took over ${o.timeoutMs / 1000} seconds, or answered too much.`);
    const r: SqliteAnswer = JSON.parse(said);
    if ("error" in r) throw new Error(r.error);
    return r as Exclude<T, { error: string }>;
  };
  return {
    tables: (path: string, max: number) => ask<Tables>(path, { max }),
    /** At most `max` rows, every value as text: a long number would be rounded. */
    async query(path: string, sql: string, max: number): Promise<Rows> {
      const t0 = o.now();
      const r = await ask<{ columns: string[]; rows: Record<string, string | null>[] }>(path, { sql, max });
      return { ...r, capped: false, ms: o.now() - t0 };
    },
  };
}
