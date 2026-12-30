/**
 * Running a chain on Dovre 2.0, a request at a time: the page asks for each, so stopping, waiting for a
 * person and showing how it goes are the page's. What has been answered is kept here, in memory only: the
 * last runs, gone at midnight and when Dovre stops. "Run on from here" uses those answers again.
 *
 * What a step sends is worked out here, from the chain as it was when the run started. It then goes the
 * way of any other request, and is checked as one.
 */
import { asText, type Chain, fill, fillJson, isChain, refOf, type RequestStep, valueAt } from "./chains.ts";
import { jsonLeaves } from "./leaves.ts";

export type Place = "local" | "test";
type Got = { json: unknown; size: number };
type Answers = { items: readonly Item[]; got: ReadonlyMap<string, Got> };
/** Where a step's names are looked up: in its own chain. */
type Scope = { ask(name: string, from: Answers): unknown; steps: Map<string, { title: string; items: number[] }> };
/** `key` is its place, as `outer/inner`. `as` is all that decides what it is, to tell whether it's still the same. */
export type Item = { key: string; step: RequestStep; ask: boolean; scope: Scope; as: string };
export type Run = Answers & { id: number; at: number; where: Place; items: Item[]; got: Map<string, Got>; busy: boolean };

const MAX_ITEMS = 100;
const MAX_DEEP = 8;
const MAX_RUNS = 10;
/** The most text all of them hold together. */
const MAX_TEXT = 20_000_000;

/** Why a step can't be filled in, said to the person as it is. It has names in it and never a value. */
class Missing extends Error {}

function find(scope: Scope, inside: string, from: Answers): unknown {
  const ref = refOf(inside);
  if ("ask" in ref) {
    const v = scope.ask(ref.ask, from);
    if (v === undefined || v === "") throw new Missing(`Fill in ${ref.ask} first.`);
    return v;
  }
  const step = scope.steps.get(ref.step);
  if (!step) throw new Missing(`There's no step called ${ref.step} before it.`);
  // A chain hands on what all its answers hold, and the last one to say it is right.
  for (const n of [...step.items].reverse()) {
    const v = valueAt(from.got.get(from.items[n]!.key)?.json, ref.field);
    if (v !== undefined) return v;
  }
  throw new Missing(`There's no ${ref.field.replace(/^\$\.?/, "") || "value"} in the answer from ${step.title}.`);
}

/** The chain's requests in order, with those of the chains in it. `load` gives a kept one, and `self` is the id of this one. */
export async function itemsOf(chain: Chain, asks: Readonly<Record<string, string>>, load: (id: string) => Promise<Chain | undefined>, self?: string): Promise<Item[] | { no: string }> {
  const out: Item[] = [];
  async function walk(c: Chain, ask: Scope["ask"], over: string, first: boolean, inside: readonly string[]): Promise<string | undefined> {
    const steps: Scope["steps"] = new Map();
    for (const [i, s] of c.steps.entries()) {
      const at = out.length;
      const stops = Boolean(s.ask) || (first && i === 0);
      // As it is now: a step has only what's before it.
      const scope: Scope = { ask, steps: new Map(steps) };
      if (isChain(s)) {
        if (inside.includes(s.chain)) return "A chain can't have itself in it.";
        if (inside.length >= MAX_DEEP) return "There are too many chains inside each other.";
        const inner = await load(s.chain);
        if (!inner) return `The chain in the step ${s.title || s.key} isn't kept any more.`;
        const given: Scope["ask"] = (name, from) => {
          const t = Object.hasOwn(s.with, name) ? s.with[name]! : inner.asks.find((a) => a.name === name)?.value;
          // One value by itself stays what it is, a number a number.
          const one = /^\{\{([^{}]+)\}\}$/.exec(t ?? "");
          return t === undefined ? undefined : one ? find(scope, one[1]!, from) : fill(t, (x) => find(scope, x, from));
        };
        const no = await walk(inner, given, `${over}${s.key}/`, stops, [...inside, s.chain]);
        if (no) return no;
      } else {
        if (out.length >= MAX_ITEMS) return `That's more than ${MAX_ITEMS} requests.`;
        out.push({ key: over + s.key, step: s, ask: stops, scope, as: JSON.stringify(s) });
      }
      steps.set(s.key, { title: s.title || s.key, items: out.slice(at).map((_, n) => at + n) });
    }
    return undefined;
  }
  const no = await walk(chain, (name) => (Object.hasOwn(asks, name) ? asks[name] : undefined), "", false, self === undefined ? [] : [self]);
  return no ? { no } : out;
}

/** A step with everything filled in, as a page would ask for it. `bare` leaves what isn't known empty. */
export function filledStep(run: Answers & { where: Place }, item: Item, typed: Readonly<Record<string, string>>, bare = false): { input: Record<string, unknown> } | { no: string } {
  const { step, scope } = item;
  const look = (inside: string): unknown => {
    try {
      const name = inside.trim();
      if (step.later.includes(name)) {
        if (!Object.hasOwn(typed, name) || !typed[name]!.trim()) throw new Missing(`Fill in ${name} first.`);
        return typed[name];
      }
      return find(scope, name, run);
    } catch (e) {
      if (bare && e instanceof Missing) return "";
      throw e;
    }
  };
  /** In an address, a header or a form, where another line would be something else. */
  const flat = (inside: string) => {
    const v = look(inside);
    const name = inside.split(".").at(-1)!.trim();
    if (v === null) { if (bare) return ""; throw new Missing(`${name} is null, and that can't go there.`); }
    if (/[\r\n]/.test(asText(v))) throw new Missing(`${name} has more than one line, and that can't go there.`);
    return v;
  };
  const all = (of: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(of).map(([n, v]) => [n, fill(v, flat)]));
  try {
    const { body } = step;
    return {
      input: {
        ...(step.id === undefined ? { method: step.method, url: fill(step.url ?? "", (x) => encodeURIComponent(asText(flat(x)))) } : { id: step.id, where: run.where, path: all(step.path), query: all(step.query) }),
        headers: fill(step.headers, flat),
        ...(body === undefined ? {} : { body: jsonLeaves(body) ? fillJson(body, look) : fill(body, flat) }),
      },
    };
  } catch (e) {
    if (e instanceof Missing) return { no: e.message };
    throw e;
  }
}

export function createRuns() {
  let all: Run[] = [];
  let count = 0;
  const prune = (now: number) => {
    const today = new Date(now).setHours(0, 0, 0, 0);
    let text = 0;
    all = all.filter((r) => r.at >= today).slice(0, MAX_RUNS);
    all = all.filter((r, i) => { for (const g of r.got.values()) text += g.size; return i === 0 || text <= MAX_TEXT; });
  };
  return {
    prune,
    get(id: unknown, now: number): Run | undefined { prune(now); return all.find((r) => r.id === id); },
    /** A new one, with the answers from before `from` out of the run `last`. */
    start(items: Item[], where: Place, now: number, last?: Run, from = 0): Run | { no: string } {
      const got = new Map<string, Got>();
      if (from > 0 && last?.where !== where) return { no: "There are no answers to run on from. Run it from the start." };
      for (const item of items.slice(0, from)) {
        const had = last!.items.some((x) => x.key === item.key && x.as === item.as) ? last!.got.get(item.key) : undefined;
        if (!had) return { no: "A step before it has changed, or hasn't been sent. Run it from the start." };
        got.set(item.key, had);
      }
      const run: Run = { id: ++count, at: now, where, items, got, busy: false };
      all = [run, ...all];
      prune(now);
      return run;
    },
  };
}
