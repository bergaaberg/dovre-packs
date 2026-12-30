/**
 * Requests that are kept, on Dovre 2.0: a `.http` file for each, in a folder of Dovre's own on this
 * machine. Any editor that knows such files can send one too.
 *
 * A file is never given a token, a password or a cookie: what's in a field with such a name is left out,
 * and so is what looks like a token wherever it is. An answer is never in one.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { headerLines, METHODS } from "./model.ts";

/** `from`: the id of the request in a description it was filled in from. */
export type KeptRequest = { name: string; from?: string; method: string; url: string; headers: string; body?: string };
export type KeptFile = { id: string; hash: string; at: number } & ({ request: KeptRequest } | { problem: string });
/** `left`: what wasn't written, by name. */
export type Scrubbed = { request: KeptRequest; left: string[] };

const MAX_FILES = 500;
const MAX_FILE = 400_000;
export const MAX_NAME = 120;
const FILE = /^[A-Za-z0-9_][\w .-]{0,99}\.http$/;
/** What Windows has other plans for. */
const TAKEN = /^(con|prn|aux|nul|com\d|lpt\d)$/;

const SECRET = /auth(?!or(?!i[sz]))|cookie|token|secret|pass(w|phrase|code|$)|pwd|api[-_]?key|subscription[-_]?key|session|signature|credential|^(sig|pin|otp|cvc|cvv)$/i;
const TOKEN = /\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]*)?/g;
const isSecret = (name: string, value: string) => value !== "" && (SECRET.test(name) || value.search(TOKEN) >= 0 || /^(bearer|basic)\s+\S/i.test(value));
const line = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const decoded = (s: string) => { try { return decodeURIComponent(s.replaceAll("+", " ")); } catch { return s; } };

/** The request without anything that signs someone in. */
export function scrub(r: KeptRequest): Scrubbed {
  const left = new Set<string>();
  const pair = (sep: string) => (part: string) => {
    const at = part.indexOf(sep);
    if (at < 0) return part;
    const name = decoded(part.slice(0, at)).trim();
    if (!isSecret(name, decoded(part.slice(at + 1)).trim())) return part;
    left.add(name);
    return part.slice(0, at + 1);
  };
  const headers = headerLines(r.headers).map(([k, v]) => {
    if (!isSecret(k, v) && !(v && /key$/i.test(k))) return `${k}: ${v}`.trimEnd();
    left.add(k);
    return `${k}:`;
  }).join("\n");
  const q = r.url.indexOf("?");
  let url = q < 0 ? r.url : r.url.slice(0, q + 1) + r.url.slice(q + 1).split("&").map(pair("=")).join("&");
  let body = r.body;
  if (body !== undefined && /^\s*[[{]/.test(body)) {
    // String by string, so numbers stay as they were written.
    let key = "";
    body = body.replace(/"((?:[^"\\]|\\.)*)"(\s*:)?/g, (whole, text: string, colon?: string) => {
      if (colon) { key = text; return whole; }
      if (!isSecret(key, text)) return whole;
      left.add(key || "a token");
      return '""';
    });
  } else if (body !== undefined && /urlencoded/i.test(headers)) body = body.split(/\n?&/).map(pair("=")).join("\n&");
  const token = () => { left.add("a token"); return ""; };
  url = url.replace(TOKEN, token);
  body = body?.replace(TOKEN, token);
  return { request: { ...r, url, headers, ...(body === undefined ? {} : { body }) }, left: [...left] };
}

export function written(r: KeptRequest): string {
  return [
    `### ${line(r.name).slice(0, MAX_NAME)}`, ...(r.from ? [`# @from ${line(r.from)}`] : []),
    `${r.method} ${line(r.url)}`, ...(r.headers ? [r.headers] : []), ...(r.body ? ["", r.body] : []),
  ].join("\n") + "\n";
}

export function readBack(text: string): KeptRequest | undefined {
  const all = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n");
  let name = "", from: string | undefined, i = 0;
  for (; i < all.length; i++) {
    const l = all[i]!.trim();
    if (l.startsWith("###")) name = l.slice(3).trim();
    else if (/^(#|\/\/)\s*@from\s/.test(l)) from = l.replace(/^(#|\/\/)\s*@from\s+/, "");
    else if (l && !/^(#|\/\/)/.test(l)) break;
  }
  const m = /^([A-Z]+)\s+(\S.*?)(\s+HTTP\/[\d.]+)?$/.exec(all[i]?.trim() ?? "");
  if (!m || !(METHODS as readonly string[]).includes(m[1]!)) return undefined;
  const headers: string[] = [];
  for (i++; i < all.length && all[i]!.trim(); i++) if (!/^\s*(#|\/\/)/.test(all[i]!)) headers.push(all[i]!.trim());
  const body = all.slice(i + 1).join("\n").replace(/\n$/, "");
  return { name: name.slice(0, MAX_NAME), ...(from ? { from } : {}), method: m[1]!, url: m[2]!, headers: headers.join("\n"), ...(body ? { body } : {}) };
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 20);
const CHANGED = "It was changed somewhere else since you opened it. Open it again first.";
const GONE = "It isn't kept any more.";
export type Put = { id: string; hash: string } | { no: string };

export function createKept(dir: string) {
  /** What was taken out, until Dovre stops: enough for changing your mind. */
  const removed = new Map<string, string>();
  const fileOf = (id: string) => (FILE.test(`${id}.http`) ? join(dir, `${id}.http`) : undefined);
  /** One at a time, so that nothing's written between a look and a write. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const mine = turn.then(fn); turn = mine.catch(() => {}); return mine; };
  const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

  async function textOf(id: string): Promise<string | undefined> {
    const file = fileOf(id);
    if (!file) return undefined;
    try { return await readFile(file, "utf8"); } catch (e) { if (missing(e)) return undefined; throw e; }
  }
  async function read(id: string): Promise<KeptFile | undefined> {
    const file = fileOf(id);
    try {
      const s = file && await stat(file);
      if (!s || !s.isFile()) return undefined;
      const no = (problem: string) => ({ id, hash: "", at: s.mtimeMs, problem });
      if (s.size > MAX_FILE) return no("The file is too big.");
      const text = await readFile(file, "utf8");
      const request = readBack(text);
      return request ? { id, hash: hashOf(text), at: s.mtimeMs, request } : no("There's no request in the file.");
    } catch (e) { if (missing(e)) return undefined; throw e; }
  }
  async function create(name: string, text: string): Promise<Put> {
    await mkdir(dir, { recursive: true });
    if ((await readdir(dir)).filter((f) => FILE.test(f)).length >= MAX_FILES) return { no: `${MAX_FILES} are kept already. Take one out first.` };
    const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "") || "request";
    const base = TAKEN.test(slug) ? `${slug}-request` : slug;
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      try {
        await writeFile(fileOf(id)!, text, { flag: "wx" });
        return { id, hash: hashOf(text) };
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n > MAX_FILES) throw e; }
    }
  }
  async function replace(id: string, hash: string, make: (was: string) => string | undefined): Promise<Put> {
    const was = await textOf(id);
    if (was === undefined) return { no: GONE };
    if (hashOf(was) !== hash) return { no: CHANGED };
    const text = make(was);
    if (text === undefined) return { no: CHANGED };
    const tmp = join(dir, `.${id}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(tmp, text, { flag: "wx" });
      await rename(tmp, fileOf(id)!);
    } catch (e) { await rm(tmp, { force: true }); throw e; }
    return { id, hash: hashOf(text) };
  }

  return {
    read,
    /** The last one changed first. */
    async list(): Promise<KeptFile[]> {
      let names: string[];
      try { names = await readdir(dir); } catch (e) { if (missing(e)) return []; throw e; }
      const all = await Promise.all(names.filter((f) => FILE.test(f)).slice(0, MAX_FILES).map((f) => read(f.slice(0, -5))));
      return all.filter((k) => k !== undefined).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    },
    /** A new one, or in place of one that's still as it was when it was opened. */
    put: (r: KeptRequest, over?: { id: string; hash: string }) => inTurn(() => (over ? replace(over.id, over.hash, () => written(r)) : create(r.name, written(r)))),
    name: (id: string, hash: string, name: string) => inTurn(() => replace(id, hash, (was) => { const r = readBack(was); return r && written({ ...r, name }); })),
    remove: (id: string) => inTurn(async () => {
      const was = await textOf(id);
      if (was === undefined) return false;
      await rm(fileOf(id)!);
      removed.set(id, was);
      return true;
    }),
    /** Puts back what was taken out, as it was. */
    undo: (id: string) => inTurn(async (): Promise<Put> => {
      const was = removed.get(id);
      if (was === undefined) return { no: GONE };
      const put = await create(readBack(was)?.name || id, was);
      if (!("no" in put)) removed.delete(id);
      return put;
    }),
  };
}
export type Kept = ReturnType<typeof createKept>;
