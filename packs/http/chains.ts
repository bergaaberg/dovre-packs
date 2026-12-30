/**
 * A chain on Dovre 2.0: requests sent one after another, each with what it needs from the answers before
 * it. A step is a request, or another chain. Kept as one `.http` file, in the words REST Client has for
 * it, so another editor can read it:
 *
 *   @plate = EL12345                         typed at the start, and what it starts as
 *   {{plate}}                                where it goes
 *   {{quote.response.body.$.id}}             from the answer to the step named `quote`
 *   # @name quote · # @prompt code · # @note a step's name, what's typed when it gets there, and asking first
 *
 * and in comments for what it has none for: `@from`, as in a kept request, `@wait $.status = Ready, 30`,
 * and `@run other-chain` with `@with name = value` for a chain as a step.
 */
import { isSecret, type KeptRequest, MAX_NAME, readBack, REFS, scrub, written } from "./kept.ts";
import { jsonLeaves } from "./leaves.ts";
import { headerLines, MAX_BODY_IN, MAX_HEADERS, MAX_URL, METHODS } from "./model.ts";

/** Asks again until a field in the answer is `is`, or has anything in it when that's empty. */
export type Wait = { field: string; is: string; seconds: number };
type Common = { key: string; title: string; /** It shows what it will send, and waits for a yes. */ ask?: boolean };
/** `id` when it's in a description, and then its values are by name. Otherwise its whole address is in `url`. */
export type RequestStep = Common & {
  id?: string; method: string; url?: string; path: Record<string, string>; query: Record<string, string>; headers: string; body?: string;
  /** What's typed when the run gets here. */
  later: string[];
  wait?: Wait;
};
export type ChainStep = Common & { chain: string; with: Record<string, string> };
export type Step = RequestStep | ChainStep;
export type Chain = { name: string; asks: { name: string; value: string }[]; steps: Step[] };
export const isChain = (s: Step): s is ChainStep => "chain" in s;

export const MAX_STEPS = 50;
const MAX_ASKS = 40;
const MAX_VALUE = 2000;
export const MAX_WAIT = 120;
const KEY = /^[A-Za-z_]\w{0,40}$/;
const NAME = /^[\p{L}\p{N}_-]{1,64}$/u;
const FILE_ID = /^[A-Za-z0-9_][\w .-]{0,99}$/;
const FIELD = /^\$(\.[\p{L}\p{N}_-]{1,100}|\[\d{1,4}\]){0,30}$/u;
const ANSWER = /^([A-Za-z_]\w{0,40})\.response\.body\.(\$.*)$/;

// ── What a page sent, or a file said ──

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
const oneLine = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/\s+/g, " ").trim().slice(0, max);
const named = (v: unknown) => Object.fromEntries(isObj(v) ? Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= MAX_VALUE && e[0].length <= 200) : []);

function stepFrom(v: unknown): Step | undefined {
  if (!isObj(v) || typeof v.key !== "string" || !KEY.test(v.key)) return undefined;
  const common = { key: v.key, title: oneLine(v.title, MAX_NAME), ...(v.ask === true ? { ask: true } : {}) };
  if (v.chain !== undefined) return typeof v.chain === "string" && FILE_ID.test(v.chain) ? { ...common, chain: v.chain, with: named(v.with) } : undefined;
  const id = text(v.id, 1000), url = text(v.url, MAX_URL), method = text(v.method, 10) ?? "";
  const headers = text(v.headers ?? "", MAX_HEADERS), body = v.body === undefined ? undefined : text(v.body, MAX_BODY_IN);
  if ((id === undefined && url === undefined) || !(METHODS as readonly string[]).includes(method) || headers === undefined || (v.body !== undefined && body === undefined)) return undefined;
  const w = isObj(v.wait) ? v.wait : undefined;
  return {
    ...common, ...(id === undefined ? {} : { id }), method, ...(url === undefined ? {} : { url }), path: named(v.path), query: named(v.query), headers, ...(body === undefined ? {} : { body }),
    later: Array.isArray(v.later) ? [...new Set(v.later.filter((n): n is string => typeof n === "string" && NAME.test(n)))].slice(0, MAX_ASKS) : [],
    ...(w && typeof w.field === "string" && FIELD.test(w.field) ? { wait: { field: w.field, is: oneLine(w.is, 200), seconds: Math.min(MAX_WAIT, Math.max(1, Math.round(Number(w.seconds)) || 30)) } } : {}),
  };
}

/** A chain as it can be used, or why it can't. */
export function chainFrom(v: unknown): Chain | { no: string } {
  if (!isObj(v) || !Array.isArray(v.steps)) return { no: "That isn't a chain." };
  if (v.steps.length > MAX_STEPS) return { no: `A chain has ${MAX_STEPS} steps at most.` };
  const steps = v.steps.map(stepFrom);
  if (steps.some((s) => !s)) return { no: "One of its steps can't be read." };
  if (new Set(steps.map((s) => s!.key)).size !== steps.length) return { no: "Two of its steps have the same name." };
  const asks = (Array.isArray(v.asks) ? v.asks : []).filter(isObj).flatMap((a) => (typeof a.name === "string" && NAME.test(a.name) ? [{ name: a.name, value: (text(a.value, MAX_VALUE) ?? "").replace(/[\r\n]+/g, " ") }] : []));
  return { name: oneLine(v.name, MAX_NAME) || "Chain", asks: asks.filter((a, i) => asks.findIndex((b) => b.name === a.name) === i).slice(0, MAX_ASKS), steps: steps as Step[] };
}

// ── As a file ──

/** A chain with each request as it's written: its address, and where it's from. */
export type Written = { name: string; asks: Chain["asks"]; steps: (ChainStep | (Common & Pick<RequestStep, "later" | "wait"> & { request: KeptRequest }))[] };

/** Nothing in it signs anyone in. `left` has what was left out, by name. */
export function scrubChain(c: Written): { chain: Written; left: string[] } {
  const left = new Set<string>();
  const clean = (name: string, value: string) => { if (!isSecret(name, value)) return value; left.add(name); return ""; };
  return {
    chain: {
      name: c.name,
      asks: c.asks.map((a) => ({ name: a.name, value: clean(a.name, a.value) })),
      steps: c.steps.map((s) => {
        if ("chain" in s) return { ...s, with: Object.fromEntries(Object.entries(s.with).map(([n, v]) => [n, clean(n, v)])) };
        const got = scrub(s.request);
        for (const n of got.left) left.add(n);
        return { ...s, request: got.request };
      }),
    },
    left: [...left],
  };
}

const flat = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
export function chainWritten(c: Written): string {
  const parts = c.steps.map((s) => {
    const notes = [`# @name ${s.key}`, ...(s.ask ? ["# @note"] : [])];
    if ("chain" in s) return `${[`### ${flat(s.title)}`, ...notes, `# @run ${s.chain}`, ...Object.entries(s.with).map(([n, v]) => `# @with ${flat(n)} = ${flat(v)}`)].join("\n")}\n`;
    notes.push(...s.later.map((n) => `# @prompt ${n}`), ...(s.wait ? [`# @wait ${s.wait.field} = ${flat(s.wait.is)}, ${s.wait.seconds}`] : []));
    const [first, ...rest] = written({ ...s.request, name: s.title }).split("\n");
    return [first, ...notes, ...rest].join("\n");
  });
  return [`# Chain: ${flat(c.name)}\n${c.asks.map((a) => `@${a.name} = ${flat(a.value)}\n`).join("")}`, ...parts].join("\n");
}

export function chainRead(file: string): Written | undefined {
  const all = file.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const parts = all.split(/^(?=###)/m);
  // Somebody's own may have nothing before its first request.
  const top = parts[0]!.startsWith("###") ? "" : parts.shift()!;
  if (!parts.length || parts.length > MAX_STEPS) return undefined;
  const steps = parts.map((part, i): Written["steps"][number] | undefined => {
    const lines = part.split("\n");
    const notes: [string, string][] = [];
    for (const l of lines.slice(1)) {
      if (l.trim() && !/^\s*(#|\/\/)/.test(l)) break;
      const m = /^\s*(?:#|\/\/)\s*@(\w+)\s*(.*)$/.exec(l);
      if (m) notes.push([m[1]!, m[2]!.trim()]);
    }
    const of = (name: string) => notes.filter(([n]) => n === name).map(([, v]) => v);
    const pair = (s: string): [string, string] => { const at = s.indexOf("="); return at < 0 ? [s.trim(), ""] : [s.slice(0, at).trim(), s.slice(at + 1).trim()]; };
    const key = KEY.test(of("name")[0] ?? "") ? of("name")[0]! : `step${i + 1}`;
    const title = lines[0]!.replace(/^#+/, "").trim().slice(0, MAX_NAME);
    const common = { key, title, ...(of("note").length ? { ask: true } : {}) };
    const run = of("run")[0];
    if (run !== undefined) return FILE_ID.test(run) ? { ...common, chain: run, with: Object.fromEntries(of("with").map(pair)) } : undefined;
    // The empty line between two steps isn't the body's.
    const request = readBack(i < parts.length - 1 ? part.replace(/\n$/, "") : part);
    if (!request) return undefined;
    const w = /^(\$\S*)\s*=\s*(.*),\s*(\d+)$/.exec(of("wait")[0] ?? "");
    return { ...common, request, later: of("prompt").map((p) => p.split(/\s/)[0]!).filter((n) => NAME.test(n)), ...(w && FIELD.test(w[1]!) ? { wait: { field: w[1]!, is: w[2]!, seconds: Math.min(MAX_WAIT, Math.max(1, Number(w[3]))) } } : {}) };
  });
  if (steps.some((s) => !s) || new Set(steps.map((s) => s!.key)).size !== steps.length) return undefined;
  const asks = [...top.matchAll(/^@([\p{L}\p{N}_-]{1,64})[ \t]*=[ \t]*(.*)$/gmu)].map((m) => ({ name: m[1]!, value: m[2]!.trim() }));
  return { name: (/^#\s*Chain:\s*(.+)$/m.exec(top)?.[1] ?? "").trim().slice(0, MAX_NAME), asks: asks.slice(0, MAX_ASKS), steps: steps as Written["steps"] };
}

// ── Values ──

const rawJson = (JSON as unknown as { rawJSON(s: string): { rawJSON: string } }).rawJSON;
/** JSON with every number as it was written, as parsing would round a long one. Undefined when it isn't JSON. */
export function jsonOf(s: string): unknown {
  try {
    return JSON.parse(s, function (this: unknown, _k: string, v: unknown, c?: { source?: string }) { return typeof v === "number" && c?.source !== undefined && String(v) !== c.source ? rawJson(c.source) : v; } as (k: string, v: unknown) => unknown);
  } catch {
    return undefined;
  }
}
/** What's at `$.a[0].b`, or undefined. */
export function valueAt(json: unknown, field: string): unknown {
  if (!FIELD.test(field)) return undefined;
  let at = json;
  for (const m of field.matchAll(/\.([\p{L}\p{N}_-]+)|\[(\d+)\]/gu)) {
    if (m[2] !== undefined) at = Array.isArray(at) ? at[Number(m[2])] : undefined;
    else at = isObj(at) && Object.hasOwn(at, m[1]!) ? at[m[1]!] : undefined;
  }
  return at;
}
/** As it goes in an address or a header: a text without its quotes, anything else as JSON. */
export const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export type Ref = { step: string; field: string } | { ask: string };
export function refOf(inside: string): Ref {
  const m = ANSWER.exec(inside.trim());
  return m ? { step: m[1]!, field: m[2]! } : { ask: inside.trim() };
}
/** All of what's referred to in a step. */
export const refsIn = (s: Step): Ref[] => [...JSON.stringify(isChain(s) ? s.with : [s.url, s.path, s.query, s.headers, s.body]).matchAll(REFS)].map((m) => refOf(m[1]!));

/** `look` gives a value or throws. In quotes in JSON it's text, and outside of them the value as it is. */
export const fill = (t: string, look: (inside: string) => unknown) => t.replace(REFS, (_, inside: string) => asText(look(inside)));
export function fillJson(t: string, look: (inside: string) => unknown): string {
  return t.replace(/"(?:[^"\\]|\\.)*"|\{\{([^{}]*)\}\}/g, (m, bare?: string) => (m[0] === '"' ? m.replace(REFS, (_, inside: string) => JSON.stringify(asText(look(inside))).slice(1, -1)) : JSON.stringify(look(bare!))));
}

// ── Made from what was sent ──

export type Was = { id?: string; title: string; method: string; url: string; path: Record<string, string>; query: Record<string, string>; headers: string; body?: string; kind?: "json" | "form" | "text"; answer?: string };

export const nameFor = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 64) || "value";
/** A step's name: a word from its path, and a number when that's taken. */
export function keyFor(path: string, taken: ReadonlySet<string>): string {
  const word = path.split(/[?#]/)[0]!.split("/").filter((p) => p && !p.includes("{") && /[A-Za-z]/.test(p)).at(-1) ?? "step";
  const base = word.replace(/[^A-Za-z0-9]+(.)?/g, (_, c?: string) => c?.toUpperCase() ?? "").replace(/^(\d)/, "_$1").slice(0, 30) || "step";
  for (let n = 1; ; n++) { const key = n === 1 ? base : `${base}${n}`; if (!taken.has(key)) return key; }
}

type Has = { key: string; field: string; name: string; text: string };
const lastName = (field: string) => field.replace(/\[\d+\]/g, "").split(".").at(-1)!.toLowerCase();
/**
 * What was sent, in order, as a chain: a value that was in an earlier answer is linked to it, whatever it
 * was called there. What's left in a path, and what signs someone in, is typed at the start.
 */
export function chainOf(sent: readonly Was[], name: string): Chain {
  const asks: Chain["asks"] = [];
  const steps: RequestStep[] = [];
  const had: Has[] = [];
  // Sent again and again until it was ready is one step.
  const once = sent.filter((s, i) => { const next = sent[i + 1]; return !(next && /^(GET|HEAD)$/.test(s.method) && next.method === s.method && next.url === s.url); });
  const ask = (want: string, value: string) => {
    for (let n = 1; ; n++) {
      const as = nameFor(want) + (n === 1 ? "" : String(n));
      const is = asks.find((a) => a.name === as);
      if (is && is.value !== value) continue;
      if (!is) asks.push({ name: as, value });
      return `{{${as}}}`;
    }
  };
  const link = (value: string, as: string): string | undefined => {
    if (!value.trim()) return undefined;
    const low = as.toLowerCase();
    // A short value is in many answers by chance, so then the names have to say the same.
    const alike = (h: Has) => h.name === low || (h.name === "id" && /id$/.test(low)) || (low === "id" && /id$/.test(h.name));
    const hits = had.filter((h) => h.text === value && (value.length >= 4 || alike(h))).reverse();
    const hit = hits.find(alike) ?? hits[0];
    return hit && `{{${hit.key}.response.body.${hit.field}}}`;
  };
  const pair = (sep: string) => (l: string) => {
    const at = l.indexOf(sep);
    if (at < 0) return l;
    const n = l.slice(0, at).trim(), v = l.slice(at + 1).trim();
    const [, scheme = "", rest = v] = /^(bearer\s+|basic\s+)(.*)$/i.exec(v) ?? [];
    const to = link(rest, n) ?? (isSecret(n, v) ? ask(n, rest) : undefined);
    return to ? `${n}${sep}${sep === ":" ? " " : ""}${scheme}${to}` : l;
  };
  for (const s of once.slice(-MAX_STEPS)) {
    const key = keyFor(s.id === undefined ? (URL.canParse(s.url) ? new URL(s.url).pathname : "") : s.id.split(" ")[1] ?? "", new Set(steps.map((x) => x.key)));
    let body = s.body;
    if (body !== undefined && s.kind === "form") body = body.split("\n").map(pair("=")).join("\n");
    else if (body !== undefined) {
      for (const l of (jsonLeaves(body) ?? []).reverse()) {
        const is: string = body.slice(l.start, l.end), n = lastName(l.path);
        if (l.kind === "word" || l.kind === "ref") continue;
        const v = l.kind === "str" ? JSON.parse(is) as string : is;
        const to = link(v, n) ?? (l.kind === "str" && isSecret(n, v) ? ask(n, v) : undefined);
        if (to) body = body.slice(0, l.start) + (l.kind === "str" ? `"${to}"` : to) + body.slice(l.end);
      }
    }
    steps.push({
      key, title: s.title, ...(s.id === undefined ? { url: s.url } : { id: s.id }), method: s.method, later: [],
      path: Object.fromEntries(Object.entries(s.path).map(([n, v]) => [n, link(v, n) ?? ask(n, v)])),
      query: Object.fromEntries(Object.entries(s.query).filter(([, v]) => v).map(([n, v]) => [n, link(v, n) ?? (isSecret(n, v) ? ask(n, v) : v)])),
      headers: headerLines(s.headers).filter(([, v]) => v).map(([n, v]) => pair(":")(`${n}: ${v}`)).join("\n"), ...(body === undefined ? {} : { body }),
    });
    for (const l of (s.answer && jsonLeaves(s.answer)) || []) {
      if (l.kind === "word") continue;
      const is = s.answer!.slice(l.start, l.end);
      had.push({ key, field: l.path, name: lastName(l.path), text: l.kind === "str" ? JSON.parse(is) as string : is });
    }
  }
  return { name, asks, steps };
}
