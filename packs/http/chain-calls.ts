/**
 * What the HTTP page asks about chains on Dovre 2.0: listing, opening, keeping and running them. The
 * pack (dovre2.ts) hands in what it does with requests, so a step goes through the same checks as one
 * that's sent by hand, and nothing here sends in any other way.
 */
import { type Chain, chainFrom, chainOf, chainRead, chainWritten, isChain, jsonOf, type RequestStep, refsIn, scrubChain, type Step, valueAt, asText, type Was, type Written } from "./chains.ts";
import type { Back, Opened, Outcome } from "./dovre2.ts";
import { type Api, opOf } from "./found.ts";
import { createKept, type Kept, type KeptFile, MAX_NAME, valuesOf } from "./kept.ts";
import { jsonLeaves } from "./leaves.ts";
import { headerLines } from "./model.ts";
import { specAnswer } from "./openapi.ts";
import { createRuns, filledStep, itemsOf, type Place, type Run } from "./runs.ts";
import { loopback, type Request } from "./wire.ts";

/** Who a request can be sent as: the headers that say so. `{{name}}` in one is filled in, from an answer say. */
export type SendAs = { name: string; headers: Readonly<Record<string, string>> };
export type ChainRow = { id: string; name: string; steps: { title: string; line: string }[]; /** The chains in it, at any depth. */ holds: string[]; problem?: string };
/** What the page needs to know about a step. `gives` is what its answer has, as `$.a.b`. */
export type Known = { problem?: string; opened?: Opened; gives: string[]; as?: SendAs[]; asks?: Chain["asks"]; inner?: string[] };
export type Shown = { key: string; title: string; method: string; line: string; needs: string[]; ask: boolean };
export type Stepped = { tries: number; said?: string } | { no: string } | { text: string; outcome: Outcome; ok: boolean; why?: string; as?: { name: string; api: string; headers: string } };

const MAX_GIVES = 200;
const EVERY_MS = 1000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const texts = (v: unknown) => Object.fromEntries(isObj(v) ? Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= 2000) : []);
/** For an address, with what's still to be filled in left as it is. */
const encoded = (s: string) => s.split(/(\{\{[^{}]*\}\})/).map((p, i) => (i % 2 ? p : encodeURIComponent(p))).join("");
const eachSide = (l: string, fn: (s: string) => string) => { const at = l.indexOf("="); return at < 0 ? fn(l) : `${fn(l.slice(0, at))}=${fn(l.slice(at + 1))}`; };
const decoded = (s: string) => { try { return decodeURIComponent(s.replaceAll("+", " ")); } catch { return s; } };
const place = (v: unknown): Place => (v === "test" ? "test" : "local");
const pathIn = (id: string) => id.slice(id.indexOf(" ") + 1, id.lastIndexOf(" "));

/** All that these need of what Dovre hands a call. */
type Ctx = { now(): number };
export type Deps = {
  dir?: string;
  as?: Readonly<Record<string, readonly SendAs[]>>;
  known(): Promise<Api[]>;
  open(input: unknown): Promise<Opened | { no: string }>;
  requestOf(input: unknown): Promise<Request | { no: string }>;
  /** Sends what `requestOf` let through. */
  sendIt(r: Request, signal: AbortSignal, now: () => number): Promise<Outcome>;
  /** What was sent today, by its numbers. */
  was(ns: readonly unknown[], now: number): Promise<Was[]>;
  /** How long between two tries of a step that waits. */
  everyMs?: number;
};

export function createChains(d: Deps) {
  const files: Kept<Written> | undefined = d.dir === undefined ? undefined : createKept<Written>(d.dir, { what: "chain", written: chainWritten, read: chainRead });
  const runs = createRuns();
  const none = { no: "This Dovre has no folder to keep chains in." };

  /** A step as a request to write down. It needn't be filled in. */
  async function written(s: RequestStep, where: Place): Promise<{ url: string; headers: string; body?: string; from?: string } | { no: string }> {
    const it = s.id === undefined ? undefined : opOf(await d.known(), s.id);
    if (s.id === undefined) return { url: s.url ?? "", headers: s.headers, ...(s.body ? { body: s.body } : {}) };
    const base = it && (it.api[where] ?? it.api.local ?? it.api.test);
    if (!it || !base) return { no: `Dovre doesn't know where ${s.id.slice(s.id.lastIndexOf(" ") + 1)} is, so there's no address to keep for ${s.title || s.key}.` };
    const opened = await d.open({ id: s.id });
    const kind = "no" in opened ? undefined : opened.body?.kind;
    // Said in the file, for an editor that wouldn't know.
    const type = s.body?.trim() && !/^content-type:/im.test(s.headers) ? { json: "application/json", form: "application/x-www-form-urlencoded", text: undefined }[kind ?? "text"] : undefined;
    const query = Object.entries(s.query).filter(([, v]) => v).map(([n, v]) => `${encodeURIComponent(n)}=${encoded(v)}`).join("&");
    return {
      from: s.id, headers: type ? `Content-Type: ${type}\n${s.headers}`.trim() : s.headers,
      ...(s.body?.trim() ? { body: kind === "form" ? s.body.split("\n").filter((l) => l.trim()).map((l) => eachSide(l, encoded)).join("\n&") : s.body } : {}),
      url: base + it.op.path.replace(/\{([^{}/]{1,100})\}/g, (gap, n: string) => (s.path[n]?.trim() ? encoded(s.path[n]!.trim()) : gap)) + (query && `?${query}`),
    };
  }
  async function toWrite(c: Chain, where: Place): Promise<Written | { no: string }> {
    const steps: Written["steps"] = [];
    for (const s of c.steps) {
      if (isChain(s)) { steps.push(s); continue; }
      const r = await written(s, where);
      if ("no" in r) return r;
      if (r.body && /^###/m.test(r.body)) return { no: `The body of ${s.title || s.key} has a line that starts with ###, and that starts another step in the file.` };
      steps.push({ key: s.key, title: s.title, ...(s.ask ? { ask: true } : {}), later: s.later, ...(s.wait ? { wait: s.wait } : {}), request: { name: s.title, method: s.method, ...r } });
    }
    return { name: c.name, asks: c.asks, steps };
  }
  /** A kept one with its requests by their description, for those that are still in one. */
  async function fromWritten(w: Written, id: string): Promise<{ chain: Chain; where?: Place }> {
    const apis = await d.known();
    let where: Place | undefined;
    const steps = w.steps.map((s): Step => {
      if ("chain" in s) return s;
      const { request: r, ...rest } = s;
      const it = r.from === undefined ? undefined : opOf(apis, r.from);
      const values = it && it.op.method === r.method ? valuesOf(r.url, it.op.path) : undefined;
      const common = { ...rest, method: r.method, headers: r.headers, ...(r.body === undefined ? {} : { body: r.body }) };
      if (!values) return { ...common, url: r.url, path: {}, query: {} };
      if (URL.canParse(r.url)) where ??= loopback(new URL(r.url).hostname) ? "local" : "test";
      const form = r.body !== undefined && /^content-type:.*urlencoded/im.test(r.headers);
      return { ...common, ...(form ? { body: r.body!.split(/\n?&/).map((l) => eachSide(l, decoded)).join("\n") } : {}), id: r.from!, ...values };
    });
    return { chain: { name: w.name || id, asks: w.asks, steps }, ...(where ? { where } : {}) };
  }
  async function load(id: string): Promise<Chain | undefined> {
    const k = await files?.read(id);
    return k && "is" in k ? (await fromWritten(k.is, id)).chain : undefined;
  }

  const lineOf = (s: Written["steps"][number]) => {
    if ("chain" in s) return "A chain";
    const { from, method, url } = s.request;
    return `${method} ${from ? pathIn(from) : URL.canParse(url) ? new URL(url).host : ""}`.trim();
  };
  /** By name, and what its steps are requests for. Never what's filled in. */
  async function list(): Promise<ChainRow[]> {
    const all = (await files?.list() ?? []) as KeptFile<Written>[];
    const inside = new Map(all.map((k) => [k.id, "is" in k ? k.is.steps.flatMap((s) => ("chain" in s ? [s.chain] : [])) : []]));
    const holds = (id: string, seen = new Set<string>()): Set<string> => { for (const x of inside.get(id) ?? []) if (!seen.has(x)) { seen.add(x); holds(x, seen); } return seen; };
    return all.map((k) => ("is" in k ? { id: k.id, name: k.is.name || k.id, steps: k.is.steps.map((s) => ({ title: s.title || s.key, line: lineOf(s) })), holds: [...holds(k.id)] } : { id: k.id, name: k.id, steps: [], holds: [], problem: k.problem }));
  }

  const asFor = (repo: string) => Object.entries(d.as ?? {}).find(([name]) => name.toLowerCase() === repo.toLowerCase())?.[1] ?? [];
  async function about(s: Step, seen: readonly string[]): Promise<Known> {
    if (isChain(s)) {
      if (seen.includes(s.chain) || seen.length > 8) return { gives: [], problem: "A chain can't have itself in it." };
      const inner = await load(s.chain);
      if (!inner) return { gives: [], problem: "This chain isn't kept any more." };
      const all = await Promise.all(inner.steps.map((x) => about(x, [...seen, s.chain])));
      const bad = all.find((x) => x.problem)?.problem;
      return { gives: [...new Set(all.flatMap((x) => x.gives))].slice(0, MAX_GIVES), asks: inner.asks, inner: inner.steps.map((x) => x.title || x.key), ...(bad ? { problem: bad } : {}) };
    }
    if (s.id === undefined) return { gives: [] };
    const opened = await d.open({ id: s.id });
    if ("no" in opened) return { gives: [], problem: opened.no };
    const it = opOf(await d.known(), s.id)!;
    const answer = specAnswer(it.api.text!, it.op.method, it.op.path);
    const who = asFor(it.api.repo);
    return { opened, gives: (answer === undefined ? [] : jsonLeaves(JSON.stringify(answer)) ?? []).map((l) => l.path).slice(0, MAX_GIVES), ...(who.length ? { as: [...who] } : {}) };
  }

  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  /** Which of the ways to send it as a step has, by its headers. Only one with something filled in is somebody. */
  function asOf(s: RequestStep, api: Api, r: Request): { name: string; api: string; headers: string } | undefined {
    const names = headerLines(s.headers).map(([k]) => k.toLowerCase());
    const every = [...new Set(asFor(api.repo).flatMap((a) => Object.keys(a.headers).map((h) => h.toLowerCase())))];
    const who = asFor(api.repo).find((a) => same(Object.keys(a.headers).map((h) => h.toLowerCase()), names.filter((n) => every.includes(n))));
    if (!who || !Object.values(who.headers).some((v) => v.includes("{{"))) return undefined;
    const mine = Object.keys(who.headers).map((h) => h.toLowerCase());
    return { name: who.name, api: api.name, headers: r.headers.filter(([k]) => mine.includes(k.toLowerCase())).map(([k, v]) => `${k}: ${v}`).join("\n") };
  }

  const said = (r: Request) => [`${r.method} ${r.url.href}`, ...r.headers.map(([k, v]) => `${k}: ${v}`), ...(r.body === undefined ? [] : ["", r.body])].join("\n");
  /** The request a run has next, or why there's none. */
  async function next(input: unknown, now: number): Promise<{ run: Run; n: number; r: Request } | { no: string }> {
    const i = isObj(input) ? input : {};
    const run = runs.get(i.run, now);
    if (!run) return { no: "Dovre doesn't remember that run any more. Run it from the start." };
    const n = typeof i.n === "number" ? i.n : -1;
    const item = run.items[n];
    if (!item) return { no: "The chain has no such step." };
    if (run.items.slice(0, n).some((x) => !run.got.has(x.key))) return { no: "The steps before it haven't been sent." };
    const f = filledStep(run, item, texts(i.typed));
    if ("no" in f) return f;
    const r = await d.requestOf(f.input);
    return "no" in r ? r : { run, n, r };
  }

  async function* step(input: unknown, mine: (method: string) => boolean, signal: AbortSignal, now: () => number): AsyncGenerator<Stepped> {
    const got = await next(input, now());
    if ("no" in got) { yield got; return; }
    const { run, n, r } = got;
    const { step: s, ask, key } = run.items[n]!;
    if (!mine(r.method)) { yield { no: `${r.method} isn't sent this way.` }; return; }
    if ((ask || s.later.length) && (input as { yes?: unknown }).yes !== true) { yield { no: "This step asks first." }; return; }
    if (run.busy) { yield { no: "It's being sent already." }; return; }
    run.busy = true;
    try {
      // What came after it came from another answer.
      for (const x of run.items.slice(n)) run.got.delete(x.key);
      const wait = mine("GET") ? s.wait : undefined;
      const until = now() + (wait?.seconds ?? 0) * 1000;
      for (let tries = 1; ; tries++) {
        const outcome = await d.sendIt(r, signal, now);
        const a = "answer" in outcome ? outcome.answer : undefined;
        const json = a?.json && !a.cut ? jsonOf(a.text) : undefined;
        const is = wait && valueAt(json, wait.field);
        const there = !wait || (is !== undefined && is !== null && (wait.is ? asText(is) === wait.is : is !== ""));
        // Not there yet is what it's waiting for.
        const fine = a !== undefined && (a.status < 400 || (wait !== undefined && a.status === 404));
        if (fine && !there && now() < until && !signal.aborted) {
          yield { tries, said: a.status === 404 ? "Not there yet" : "Not ready yet" };
          await new Promise<void>((ok) => { const t = setTimeout(done, d.everyMs ?? EVERY_MS); function done() { clearTimeout(t); signal.removeEventListener("abort", done); ok(); } signal.addEventListener("abort", done, { once: true }); });
          if (!signal.aborted) continue;
        }
        const ok = fine && there && a!.status < 400;
        if (ok) run.got.set(key, { json, size: a!.text.length });
        runs.prune(now());
        const it = s.id === undefined ? undefined : opOf(await d.known(), s.id);
        const who = ok && it ? asOf(s, it.api, r) : undefined;
        yield { text: said(r), outcome, ok, ...(fine && !there ? { why: `${wait!.field.replace(/^\$\.?/, "") || "It"} ${wait!.is ? `wasn't ${wait!.is}` : "had nothing in it"} after ${wait!.seconds} s.` } : {}), ...(who ? { as: who } : {}) };
        return;
      }
    } finally {
      run.busy = false;
    }
  }

  type Asked = { signal: AbortSignal };
  const SAFE = (m: string) => m === "GET" || m === "HEAD";
  const calls = {
    chains: { about: "List the chains", run: () => list() },
    chain: {
      about: "Open a chain",
      run: async (_ctx: Ctx, input: unknown): Promise<{ chain: Chain; where?: Place; kept: { id: string; hash: string } } | { no: string }> => {
        const k = typeof input === "string" && input.length <= 200 ? await files?.read(input) : undefined;
        if (!k) return { no: "It isn't kept any more." };
        return "problem" in k ? { no: k.problem } : { ...await fromWritten(k.is, k.id), kept: { id: k.id, hash: k.hash } };
      },
    },
    "chain-of": {
      about: "Make a chain of what was sent",
      run: async (ctx: Ctx, input: unknown): Promise<{ chain: Chain } | { no: string }> => {
        const was = await d.was(Array.isArray(input) ? input.slice(0, 50) : [], ctx.now());
        return was.length ? { chain: chainOf(was, "New chain") } : { no: "Dovre doesn't remember those any more." };
      },
    },
    steps: {
      about: "Say what a chain's steps take and give",
      run: async (_ctx: Ctx, input: unknown): Promise<Known[] | { no: string }> => {
        const c = chainFrom(isObj(input) ? input.chain : undefined);
        if ("no" in c) return c;
        const self = isObj(input) && typeof input.id === "string" ? [input.id] : [];
        const all = await Promise.all(c.steps.map((s) => about(s, self)));
        return all.map((k, i) => {
          const before = c.steps.slice(0, i).map((x) => x.key);
          const lost = refsIn(c.steps[i]!).find((r) => "step" in r && !before.includes(r.step)) as { step: string } | undefined;
          return lost && !k.problem ? { ...k, problem: `It uses the answer from ${c.steps.find((x) => x.key === lost.step)?.title || lost.step}, which isn't before it.` } : k;
        });
      },
    },
    "keep-chain": {
      about: "Keep a chain",
      writes: true,
      run: async (_ctx: Ctx, input: unknown) => {
        if (!files) return none;
        const i = isObj(input) ? input : {};
        const c = chainFrom(i.chain);
        if ("no" in c) return c;
        if (!c.steps.length) return { no: "It has no steps yet." };
        const w = await toWrite(c, place(i.where));
        if ("no" in w) return w;
        const { chain, left } = scrubChain(w);
        const over = isObj(i.kept) ? { id: String(i.kept.id).slice(0, 200), hash: String(i.kept.hash).slice(0, 100) } : undefined;
        const put = await files.put(chain, over);
        return "no" in put ? put : { ...put, left };
      },
    },
    "remove-chain": { about: "Take out a chain", writes: true, run: async (_ctx: Ctx, input: unknown) => (await files?.remove(String(input).slice(0, 200)) ? {} : { no: "It isn't kept any more." }) },
    "restore-chain": { about: "Put back a chain that was taken out", writes: true, run: async (_ctx: Ctx, input: unknown) => await files?.undo(String(input).slice(0, 200)) ?? { no: "It isn't kept any more." } },
    "start-run": {
      about: "Get a chain ready to run",
      run: async (ctx: Ctx, input: unknown): Promise<{ run: number; from: number; items: Shown[] } | { no: string }> => {
        const i = isObj(input) ? input : {};
        const c = chainFrom(i.chain);
        if ("no" in c) return c;
        const items = await itemsOf(c, Object.fromEntries(c.asks.map((a) => [a.name, a.value])), load, typeof i.id === "string" ? i.id : undefined);
        if ("no" in items) return items;
        if (!items.length) return { no: "It has no steps yet." };
        // The step's own key, or a request in a chain that's a step.
        const from = i.from === undefined ? 0 : items.findIndex((x) => x.key === i.from || x.key.startsWith(`${i.from}/`));
        if (from < 0) return { no: "The chain has no such step." };
        const run = runs.start(items, place(i.where), ctx.now(), runs.get(i.last, ctx.now()), from);
        if ("no" in run) return run;
        return { run: run.id, from, items: items.map(({ key, step: s, ask }) => ({ key, title: s.title || s.key, method: s.method, line: s.id ? pathIn(s.id) : s.url ?? "", needs: s.later, ask })) };
      },
    },
    /** Exactly what a step that asks first will send. */
    preview: {
      about: "Show what a step will send",
      run: async (ctx: Ctx, input: unknown) => { const got = await next(input, ctx.now()); return "no" in got ? got : { text: said(got.r) }; },
    },
    /** A step on the page for one request, with what the run has for it filled in. */
    alone: {
      about: "Open a step as a request",
      run: async (ctx: Ctx, input: unknown): Promise<Back | { no: string }> => {
        const i = isObj(input) ? input : {};
        const c = chainFrom(i.chain);
        if ("no" in c) return c;
        const items = await itemsOf(c, Object.fromEntries(c.asks.map((a) => [a.name, a.value])), load, typeof i.id === "string" ? i.id : undefined);
        if ("no" in items) return items;
        const item = items.find((x) => x.key === i.key);
        if (!item) return { no: "The chain has no such step." };
        const where = place(i.where), run = runs.get(i.run, ctx.now());
        const f = filledStep({ items, got: run?.where === where ? run.got : new Map(), where }, item, {}, true);
        if ("no" in f) return f;
        const v = f.input as { id?: string; method?: string; url?: string; path?: Record<string, string>; query?: Record<string, string>; headers: string; body?: string };
        const opened = await d.open(v.id === undefined ? { address: v } : { id: v.id });
        if ("no" in opened) return opened;
        return { opened, where: v.id === undefined ? "" : where, filled: { path: v.path ?? {}, query: v.query ?? {}, headers: v.headers, ...(v.body === undefined ? {} : { body: v.body }) } };
      },
    },
    "run-get": { about: "Send a step that only reads", run: (ctx: Ctx, input: unknown, { signal }: Asked) => step(input, SAFE, signal, ctx.now) },
    "run-send": {
      about: "Send a step that may change something",
      writes: true,
      async *run(ctx: Ctx, input: unknown, { signal }: Asked) {
        let last: Stepped | undefined;
        for await (const got of step(input, (m) => !SAFE(m), signal, ctx.now)) yield (last = got);
        // The page has why. This is for Dovre's list of writes, which would say it went well otherwise.
        if (last && "no" in last) throw new Error("It was refused before it was sent.");
        if (last && "outcome" in last && "failed" in last.outcome) throw new Error(last.outcome.down ? "Nobody was there to take it." : "There was no whole answer.");
      },
    },
  };
  return { calls, list, remove: async (id: string) => await files?.remove(id) ?? false, prune: runs.prune };
}
