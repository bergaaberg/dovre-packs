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
export type KeptFile<T = KeptRequest> = { id: string; hash: string; at: number } & ({ is: T } | { problem: string });
/** How something's kept: as text, and back. Undefined when that isn't what the text is. */
export type Kind<T> = { what: string; written(it: T): string; read(text: string): T | undefined };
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
/** `{{…}}`: filled in when it's sent, so it's never the secret itself. */
export const REFS = /\{\{\s*([^{}]+?)\s*\}\}/g;
const own = (value: string) => value.replace(REFS, "").replace(/^\s*(bearer|basic)\s*$/i, "").trim() !== "";
export const isSecret = (name: string, value: string) => own(value) && (SECRET.test(name) || value.search(TOKEN) >= 0 || /^(bearer|basic)\s+\S/i.test(value));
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
    if (!isSecret(k, v) && !(own(v) && /key$/i.test(k))) return `${k}: ${v}`.trimEnd();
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

const REQUESTS: Kind<KeptRequest> = { what: "request", written, read: readBack };

export function createKept(dir: string): Kept;
export function createKept<T extends { name: string }>(dir: string, kind: Kind<T>): Kept<T>;
export function createKept(dir: string, kind: Kind<KeptRequest> = REQUESTS): Kept {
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
      const is = kind.read(text);
      return is ? { id, hash: hashOf(text), at: s.mtimeMs, is } : no(`There's no ${kind.what} in the file.`);
    } catch (e) { if (missing(e)) return undefined; throw e; }
  }
  async function create(name: string, text: string): Promise<Put> {
    await mkdir(dir, { recursive: true });
    if ((await readdir(dir)).filter((f) => FILE.test(f)).length >= MAX_FILES) return { no: `${MAX_FILES} are kept already. Take one out first.` };
    const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "") || kind.what;
    const base = TAKEN.test(slug) ? `${slug}-${kind.what}` : slug;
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
    async list(): Promise<KeptFile[]> {
      let names: string[];
      try { names = await readdir(dir); } catch (e) { if (missing(e)) return []; throw e; }
      const all = await Promise.all(names.filter((f) => FILE.test(f)).slice(0, MAX_FILES).map((f) => read(f.slice(0, -5))));
      return all.filter((k) => k !== undefined).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    },
    put: (r: KeptRequest, over?: { id: string; hash: string }) => inTurn(() => (over ? replace(over.id, over.hash, () => kind.written(r)) : create(r.name, kind.written(r)))),
    name: (id: string, hash: string, name: string) => inTurn(() => replace(id, hash, (was) => { const r = kind.read(was); return r && kind.written({ ...r, name }); })),
    remove: (id: string) => inTurn(async () => {
      const was = await textOf(id);
      if (was === undefined) return false;
      await rm(fileOf(id)!);
      removed.set(id, was);
      return true;
    }),
    undo: (id: string) => inTurn(async (): Promise<Put> => {
      const was = removed.get(id);
      if (was === undefined) return { no: GONE };
      const put = await create(kind.read(was)?.name || id, was);
      if (!("no" in put)) removed.delete(id);
      return put;
    }),
  };
}
export type Kept<T = KeptRequest> = {
  read(id: string): Promise<KeptFile<T> | undefined>;
  /** The last one changed first. */
  list(): Promise<KeptFile<T>[]>;
  /** A new one, or in place of one that's still as it was when it was opened. */
  put(it: T, over?: { id: string; hash: string }): Promise<Put>;
  name(id: string, hash: string, name: string): Promise<Put>;
  remove(id: string): Promise<boolean>;
  /** Puts back what was taken out, as it was. */
  undo(id: string): Promise<Put>;
};

const GAP = /^\{([^{}/]{1,100})\}$/;
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** What a kept address has in the gaps of the path it came from, whatever it starts with. Undefined when it's another path now. */
export function valuesOf(url: string, path: string): { path: Record<string, string>; query: Record<string, string> } | undefined {
  const at = url.indexOf("?");
  const names: string[] = [];
  const like = path.split(/(\{[^{}/]{1,100}\})/).map((part) => {
    const gap = GAP.exec(part)?.[1];
    if (gap === undefined) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(gap);
    return "([^/]*)";
  }).join("");
  const m = new RegExp(`${like}$`).exec(at < 0 ? url : url.slice(0, at));
  if (!m) return undefined;
  return {
    path: Object.fromEntries(names.map((n, i) => [n, m[i + 1] === `{${n}}` ? "" : decode(m[i + 1]!)])),
    query: Object.fromEntries(at < 0 ? [] : new URLSearchParams(url.slice(at + 1))),
  };
}
