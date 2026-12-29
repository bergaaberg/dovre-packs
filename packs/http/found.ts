/**
 * The HTTP pack on Dovre 2.0: which APIs there are, from the checkouts in one folder. An API is a repo
 * with an OpenAPI file in it, or with a launchSettings.json that gives it a local address.
 *
 * Only files with those names are opened, and of launchSettings.json only `applicationUrl` is taken,
 * as what's around it can be passwords. Links aren't followed, and worktrees are left out: they'd be
 * the same API again. What the files say is somebody else's text.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { MAX_SPEC, type SpecOp, specOps } from "./openapi.ts";
import { loopback } from "./wire.ts";

export type Api = {
  /** The checkout's folder, and the file too when there's more than one description in it. */
  name: string;
  /** Where it answers on this machine, and on test: an origin, and a path when the description has one. */
  local?: string;
  test?: string;
  /** The description, as the repo names it. */
  file?: string;
  /** Its text: what a request is filled in from. */
  text?: string;
  ops: SpecOp[];
  problem?: string;
};

const SPEC = /^(openapi|swagger)([._-][\w.-]*)?\.(json|ya?ml)$/i;
const SETTINGS = /^launchsettings\.json$/i;
const SKIP = new Set(["node_modules", "bin", "obj", "dist", "build", "out", "target", "vendor", "packages", "coverage", "test", "tests"]);
const DEPTH = 5;
const MAX_REPOS = 300;
/** Folders looked in, in one repo. */
const MAX_FOLDERS = 2000;
const MAX_SPECS = 5;

const why = (e: unknown) => String((e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? e).slice(0, 200);

/** The addresses in a launchSettings.json that are on this machine, https first. */
export function addressesOf(text: string): string[] {
  const all = [...text.matchAll(/"applicationUrl"\s*:\s*"([^"\\]{1,500})"/gi)].flatMap((m) => m[1]!.split(";"));
  const ours = all.flatMap((raw) => {
    // `*` and `+` are how .NET writes "every address of this machine".
    const text = raw.trim().replace(/^(https?:\/\/)(\*|\+|0\.0\.0\.0|\[::\])(?=[:/]|$)/i, "$1localhost");
    const u = URL.canParse(text) ? new URL(text) : undefined;
    return u && /^https?:$/.test(u.protocol) && loopback(u.hostname) ? [u.origin] : [];
  });
  return [...new Set(ours)].sort((a, b) => Number(b.startsWith("https:")) - Number(a.startsWith("https:")));
}

/** The path a description puts before all of its own: `/v2` from `https://x.example/v2`. */
export function prefixOf(server: string): string {
  if (!server || /[{}]/.test(server)) return "";
  const u = URL.canParse(server, "http://x.invalid") ? new URL(server, "http://x.invalid") : undefined;
  return u ? u.pathname.replace(/\/+$/, "") : "";
}

async function filesIn(root: string): Promise<{ specs: string[]; settings: string[] }> {
  const specs: string[] = [];
  const settings: string[] = [];
  let level = [root];
  let looked = 0;
  for (let depth = 0; depth <= DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (looked++ >= MAX_FOLDERS) break;
      // One that can't be opened hides itself only.
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name.toLowerCase())) next.push(join(dir, e.name));
        else if (e.isFile() && SPEC.test(e.name)) specs.push(join(dir, e.name));
        else if (e.isFile() && SETTINGS.test(e.name)) settings.push(join(dir, e.name));
      }
    }
    level = next.sort();
  }
  return { specs, settings };
}

async function apisIn(root: string, repo: string, test: Readonly<Record<string, string>>): Promise<Api[]> {
  const { specs, settings } = await filesIn(root);
  // The project that serves the API, when there are several with a local address.
  settings.sort((a, b) => Number(/api|host|web/i.test(relative(root, b))) - Number(/api|host|web/i.test(relative(root, a))));
  let local: string | undefined;
  for (const file of settings) {
    local ??= addressesOf(await readFile(file, "utf8").catch(() => ""))[0];
  }
  const at = Object.entries(test).find(([name]) => name.toLowerCase() === repo.toLowerCase())?.[1];
  if (!specs.length) return local ? [{ name: repo, local, ...(at ? { test: at } : {}), ops: [] }] : [];

  return Promise.all(specs.slice(0, MAX_SPECS).map(async (path, i): Promise<Api> => {
    const file = relative(root, path).replaceAll("\\", "/");
    const api: Api = { name: i ? `${repo} (${file})` : repo, file, ops: [], ...(local ? { local } : {}), ...(at ? { test: at } : {}) };
    try {
      if ((await stat(path)).size > MAX_SPEC * 4) return { ...api, problem: "It's too big to read." };
      const text = (await readFile(path, "utf8")).replace(/^\ufeff/, "");
      const got = specOps(text);
      if (!got.ok) return { ...api, problem: got.error };
      const prefix = prefixOf(got.server);
      const under = (base: string | undefined) => base && base.replace(/\/+$/, "") + prefix;
      return { ...api, ...(local ? { local: under(local) } : {}), ...(at ? { test: under(at) } : {}), ops: got.ops, text };
    } catch (e) {
      return { ...api, problem: `It can't be read (${why(e)}).` };
    }
  }));
}

/** Every API in the checkouts right under `dir`. `test` has their addresses on test, by the checkout's folder. */
export async function findApis(dir: string, test: Readonly<Record<string, string>>): Promise<Api[]> {
  const repos = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).slice(0, MAX_REPOS);
  const found = await Promise.all(repos.map(async (e) => {
    const root = join(dir, e.name);
    // A worktree has a file there.
    const git = await stat(join(root, ".git")).catch(() => undefined);
    return git?.isDirectory() ? apisIn(root, e.name, test) : [];
  }));
  return found.flat().sort((a, b) => a.name.localeCompare(b.name));
}

export type Hit = { id: string; method: string; path: string; api: string; about: string };
export const opId = (api: Api, op: SpecOp) => `${op.method} ${op.path} ${api.name}`;

export function opOf(apis: readonly Api[], id: string): { api: Api; op: SpecOp } | undefined {
  for (const api of apis) for (const op of api.ops) if (opId(api, op) === id) return { api, op };
  return undefined;
}

/** The requests that have every word, those with it in their path first. */
export function search(apis: readonly Api[], q: string, max: number): { hits: Hit[]; more: number } {
  const text = q.trim().toLowerCase().slice(0, 200);
  const words = text.split(/[\s/]+/).filter(Boolean);
  if (!words.length) return { hits: [], more: 0 };
  const all: { hit: Hit; rank: number }[] = [];
  for (const api of apis) {
    for (const op of api.ops) {
      const path = op.path.toLowerCase();
      const line = `${op.method} ${path} ${api.name} ${op.summary} ${op.tag}`.toLowerCase();
      if (!words.every((w) => line.includes(w))) continue;
      const rank = path === text ? 0 : path.includes(text) ? 1 : words.every((w) => `${op.method} ${path}`.toLowerCase().includes(w)) ? 2 : 3;
      all.push({ rank, hit: { id: opId(api, op), method: op.method, path: op.path, api: api.name, about: op.summary } });
    }
  }
  all.sort((a, b) => a.rank - b.rank || a.hit.path.length - b.hit.path.length || (a.hit.id < b.hit.id ? -1 : 1));
  return { hits: all.slice(0, max).map((x) => x.hit), more: Math.max(0, all.length - max) };
}
