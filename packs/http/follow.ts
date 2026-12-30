/**
 * Which requests take a value from an answer, by what it's called and where it was: `customerId`, or `id`
 * in `customer`, goes in `/customers/{id}`. Names only, never a value: the page asks with the names, and
 * fills in the value itself.
 */
import { type Api, type Hit, opId } from "./found.ts";

/** A field: its name, and the name of what it's in. In a list, that's the list's. */
export type Field = readonly [name: string, under?: string];
/** A request that takes it, and in which gap. */
export type Takes = Hit & { gap: string };

const MAX_FIELDS = 300;
const MAX_NAME = 100;
const MAX_TAKES = 8;
/** What a value is, when the word says nothing about whose it is. Ids go by several names. */
const KINDS = new Map(Object.entries({ id: "id", ids: "id", uuid: "id", guid: "id", key: "key", code: "code", number: "number", no: "number", nr: "number", ref: "ref", reference: "ref", name: "name", slug: "slug", type: "type", status: "status", state: "status", version: "version", date: "date", year: "year" }));
/** What only wraps an answer: whose ids are in it is in the path. */
const WRAPS = new Set(["data", "items", "item", "results", "result", "value", "values", "content", "records", "entries", "list"]);
/** Last in a path, and still about what's before it. */
const ASKS = new Set(["search", "find", "list", "query", "all", "latest"]);

const wordsOf = (s: string) => s.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const one = (w: string) => (/[^aeiou]ies$/.test(w) ? `${w.slice(0, -3)}y` : /(ss|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w);
const GAP = /^\{([^{}/]{1,100})\}$/;

/** Whose it is, as words with the last in the singular, and what kind of value it is. */
type Is = { whose: string[]; kind: string; all: string };
function isOf(name: string, whose: string[]): Is | undefined {
  const words = wordsOf(name);
  const last = words.at(-1) ?? "";
  const kind = KINDS.get(last);
  const own = kind ? words.slice(0, -1) : words;
  const by = own.length ? own : whose;
  // A bare `id` with nothing around it could be anything's.
  if (!by.length) return undefined;
  const of = [...by.slice(0, -1), one(by.at(-1)!)];
  return { whose: of, kind: kind ?? "", all: of.join("") + (kind ? last : "") };
}

/** Undefined when it doesn't go there; 0 for the very thing, 1 for one of several words, as `parentOrderId` to an order. */
function fits(field: Is, gap: Is): number | undefined {
  // `regnr` and `regNr` are written alike, and `orderUuid` and `orderId` say the same.
  if (field.all === gap.all || (field.kind && field.kind === gap.kind && field.whose.join(" ") === gap.whose.join(" "))) return 0;
  if (!field.kind || field.kind !== gap.kind) return undefined;
  const from = field.whose.length - gap.whose.length;
  return from > 0 && gap.whose.every((w, i) => field.whose[from + i] === w) ? 1 : undefined;
}

/** What a path's answer is about: its last word that isn't a gap. */
function about(path: string): string[] {
  const named = path.split("/").filter((s) => s && !GAP.test(s) && !s.includes("{"));
  while (named.length > 1 && ASKS.has(named.at(-1)!.toLowerCase())) named.pop();
  return wordsOf(named.at(-1) ?? "");
}

function gapsOf(path: string): { gap: string; is: Is }[] {
  const parts = path.split("/").filter(Boolean);
  return parts.flatMap((part, i) => {
    const gap = GAP.exec(part)?.[1];
    const before = parts.slice(0, i).findLast((s) => !s.includes("{"));
    const is = gap === undefined ? undefined : isOf(gap, wordsOf(before ?? ""));
    return is ? [{ gap: gap!, is }] : [];
  });
}

/** The names a page asked about, or undefined when that isn't what it is. */
export function fieldsFrom(v: unknown): Field[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const ok = (s: unknown): s is string => typeof s === "string" && s.length <= MAX_NAME;
  return v.slice(0, MAX_FIELDS).map((f): Field => (Array.isArray(f) && ok(f[0]) ? (ok(f[1]) ? [f[0], f[1]] : [f[0]]) : [""]));
}

/** For each field, the requests that take it: the same API's first, then what only reads. `from` is the id of the request that was answered. */
export function follow(apis: readonly Api[], from: string | undefined, fields: readonly Field[]): Takes[][] {
  const all = apis.flatMap((api) => api.ops.flatMap((op) => {
    const gaps = gapsOf(op.path);
    return gaps.length ? [{ api, op, id: opId(api, op), gaps }] : [];
  }));
  const asked = from === undefined ? undefined : apis.flatMap((api) => api.ops.map((op) => ({ api, op }))).find((x) => opId(x.api, x.op) === from);
  const top = asked ? about(asked.op.path) : [];
  return fields.map(([name, under]) => {
    const is = isOf(name, under === undefined || WRAPS.has(under.toLowerCase()) ? top : wordsOf(under));
    if (!is) return [];
    const found = all.flatMap(({ api, op, id, gaps }) => {
      // To itself with the same value is nowhere.
      if (id === from) return [];
      const at = gaps.flatMap((g) => { const n = fits(is, g.is); return n === undefined ? [] : [{ gap: g.gap, n }]; }).sort((a, b) => a.n - b.n)[0];
      return at ? [{ rank: [at.n, Number(api.name !== asked?.api.name), Number(op.method !== "GET"), gaps.length, op.path.length], hit: { id, method: op.method, path: op.path, api: api.name, about: op.summary, gap: at.gap } }] : [];
    });
    return found.sort((a, b) => { const i = a.rank.findIndex((r, n) => r !== b.rank[n]); return i < 0 ? (a.hit.id < b.hit.id ? -1 : 1) : a.rank[i]! - b.rank[i]!; }).slice(0, MAX_TAKES).map((x) => x.hit);
  });
}
