/**
 * What's open in DuckDB on Dovre 2.0: files dropped on its page, and paths opened where they are.
 * A browser never says where a dropped file was, so that one is a copy, in a folder of Dovre's own, and
 * goes after a week. A path is only remembered.
 */
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type DuckDbTarget, kindOf } from "./data.ts";
import { headOf, isSqlite, isWal } from "./sqlite.ts";

const DATABASES = [".duckdb", ".ddb", ".db", ".sqlite", ".sqlite3"];
export const ACCEPT = [".csv", ".tsv", ".parquet", ".json", ".jsonl", ".ndjson", ...DATABASES];
export const MAX_BYTES = 2 * 1024 ** 3;
export const KEEP_DAYS = 7;
const KEEP_MS = KEEP_DAYS * 24 * 3600_000;
const MAX_PATHS = 50;
const PATHS = "paths";

/** `until`: when a dropped copy goes. A path has none. `sqlite`: SQLite reads it, not DuckDB; "wal" when its newest writes may be in a file beside it. */
export type Open = DuckDbTarget & { until?: number; sqlite?: "wal" | "plain" };
/** The part of `ctx.kv` this uses. */
type KvStore = { get(key: string): Promise<string | null | undefined>; put(key: string, value: string): Promise<unknown> };
type Said = { id: string } | { no: string };

const idOf = (kind: "d" | "p", what: string) => `${kind}-${createHash("sha256").update(what).digest("hex").slice(0, 16)}`;

/** A dropped file's name as it may be saved: no path, nothing hidden, and no name Windows keeps for itself. */
export function cleanName(raw: string): string {
  const name = raw.replace(/[^\p{L}\p{N}._ -]+/gu, "_").replace(/^[._ ]+/, "").slice(-120).trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;
}

/** Told by what's in the file, as both kinds are called .db. Nothing when it can't be read: whoever opens it says why. */
function sqliteAt(path: string): Pick<Open, "sqlite"> {
  try {
    const head = headOf(path);
    return isSqlite(head) ? { sqlite: isWal(head) ? "wal" : "plain" } : {};
  } catch {
    return {};
  }
}

/** Why this can't be opened, by what it is and not only what it's called. */
export function wrongWith(path: string, name = path): string | undefined {
  if (kindOf(name)) return undefined;
  const head = headOf(path);
  if (head.toString("latin1", 8, 12) === "DUCK" || isSqlite(head)) return undefined;
  return "That isn't a DuckDB or SQLite database, or a CSV, Parquet or JSON file.";
}

export function createOpened(o: { dir: string }) {
  const dropped = (now: number): Open[] => {
    let names: string[];
    try {
      names = readdirSync(o.dir);
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      if (name.startsWith(".")) return [];
      const path = join(o.dir, name);
      try {
        const until = statSync(path).mtimeMs + KEEP_MS;
        if (until <= now) {
          rmSync(path, { force: true });
          return [];
        }
        const file = kindOf(name);
        return [{ id: idOf("d", name), label: name, path, isDir: false, ...(file ? { file } : sqliteAt(path)), until }];
      } catch {
        return [];
      }
    });
  };
  const paths = async (kv: KvStore): Promise<string[]> => {
    const raw = await kv.get(PATHS);
    return raw ? JSON.parse(raw) : [];
  };
  const isDir = (path: string) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  return {
    /** Newest path first, then the copies. Looked at each time, as files come and go. */
    async list(kv: KvStore, now: number): Promise<Open[]> {
      const all: Open[] = [
        ...(await paths(kv)).map((path) => {
          const dir = isDir(path);
          const file = dir ? undefined : kindOf(path);
          return { id: idOf("p", path), label: basename(path) || path, path, isDir: dir, ...(file ? { file } : dir ? {} : sqliteAt(path)) };
        }),
        ...dropped(now),
      ];
      const count = Map.groupBy(all, (x) => x.label);
      return all.map((x) => (count.get(x.label)!.length > 1 ? { ...x, label: `${x.label} (${x.until ? "dropped" : basename(dirname(x.path)) || dirname(x.path)})` } : x));
    },

    /** Saves it beside its place first, so half a file is never open. One of the same name is replaced. */
    async take(raw: string, body: ReadableStream<Uint8Array>, now: number): Promise<Said> {
      const name = cleanName(raw);
      if (!ACCEPT.some((e) => name.toLowerCase().endsWith(e) && name.length > e.length)) return { no: "That file's name can't be used." };
      mkdirSync(o.dir, { recursive: true });
      const part = join(o.dir, `.${randomUUID()}.part`);
      try {
        await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(part, { flags: "wx", mode: 0o600 }));
        const no = wrongWith(part, name);
        if (no) return { no };
        utimesSync(part, now / 1000, now / 1000);
        try {
          renameSync(part, join(o.dir, name));
        } catch {
          return { no: "The one with that name is being read just now. Try again in a moment." };
        }
        return { id: idOf("d", name) };
      } finally {
        rmSync(part, { force: true });
      }
    },

    /** Remembers a file or a folder where it is. Quotes around it are what Explorer's "Copy as path" adds. */
    async open(kv: KvStore, raw: string): Promise<Said> {
      const typed = raw.trim().replace(/^"(.*)"$/, "$1").trim();
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed)) return { no: "Files on the web don't open here. Download it, then drop it." };
      if (!isAbsolute(typed)) return { no: "Give the whole path, such as C:\\data\\sales.parquet." };
      const path = normalize(typed);
      try {
        const no = statSync(path).isDirectory() ? undefined : wrongWith(path);
        if (no) return { no };
      } catch {
        return { no: "There's nothing at that path, or it can't be read." };
      }
      await kv.put(PATHS, JSON.stringify([path, ...(await paths(kv)).filter((p) => p !== path)].slice(0, MAX_PATHS)));
      return { id: idOf("p", path) };
    },

    /** Deletes a dropped copy, or forgets a path. The file at a path is never touched. */
    async remove(kv: KvStore, it: Open): Promise<void> {
      if (it.until !== undefined) return rmSync(it.path, { force: true });
      await kv.put(PATHS, JSON.stringify((await paths(kv)).filter((p) => idOf("p", p) !== it.id)));
    },
  };
}
