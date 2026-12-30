/**
 * An HTTP client on Dovre 2.0's pack contract (core's docs/CANARY-SDK.md, on its `dovre-2.0` branch): find a request over every API in the checkouts, fill in
 * what's missing, and send it to this machine or to test. A new one, not the 1.x pack's: it shares only
 * the reading of OpenAPI (openapi.ts) and curl (model.ts).
 *
 * An instance can say where an API gives its own description (`descriptions`), on test or this machine.
 * That one wins over a file in the checkout, which may be old. It's read on the source's schedule, never
 * while a page is drawn, and one that fails says so and keeps what it had.
 *
 * An id in an answer leads to the requests that take it (follow.ts), by its name: the page never says the value.
 *
 * What it knows is in found.ts, and what goes on the wire in wire.ts. The page is a script of its own
 * (page/), through the contract's `app`. The page says which request and what was typed; the address
 * is worked out here, from the description, so a page can't send one anywhere else. A pasted URL is
 * let through only when it's this machine or an address `test` or `testOrigins` has.
 *
 * What's sent and answered goes to that page only, and never to a log, a search or a model. Today's is
 * remembered (sent.ts), in memory. A request is only on disk when it's kept (kept.ts), and then without
 * its answer or anything that signs someone in. So is a chain of them (chains.ts, chain-calls.ts), and
 * what a run of one was answered is in memory too (runs.ts). Dovre's own pages say what's kept by its name and its
 * place in the description, and never what was filled in.
 */
import { join } from "node:path";
import { definePack, source } from "dovre/canary/sdk.ts";
import { pageOf } from "../page/kit.ts";
import { createChains, type SendAs } from "./chain-calls.ts";
import type { Was } from "./chains.ts";
import { fieldsFrom, follow, type Takes } from "./follow.ts";
import { type Api, findApis, type Given, opOf, search, withGiven } from "./found.ts";
import { createKept, type Kept, type KeptFile, type KeptRequest, MAX_NAME, scrub, valuesOf } from "./kept.ts";
import { jsonLeaves } from "./leaves.ts";
import { fromCurl, fullUrl, headerLines, MAX_BODY_IN, MAX_HEADERS, MAX_URL, METHODS, sentBody, sentHeaders } from "./model.ts";
import { specDoc, specOps } from "./openapi.ts";
import { createSent } from "./sent.ts";
import { type Answer, createSend, loopback, pretty, type Request, type Send } from "./wire.ts";

export type HttpOptions = {
  /** The folder with the checkouts. */
  dir: string;
  /** Where each API is on test, by its checkout's folder: `{ "orders-api": "https://orders.test.example.com" }`. */
  test?: Readonly<Record<string, string>>;
  /** More addresses that are test, for a pasted URL: `https://other.test.example.com`. */
  testOrigins?: readonly string[];
  /** Where an API gives its own OpenAPI, by its checkout's folder. On this machine, or an address `test` or `testOrigins` has. */
  descriptions?: Readonly<Record<string, string>>;
  /** A folder of Dovre's own for the requests and chains that are kept. Without one there's no keeping. */
  keep?: string;
  /** Who a chain's step can be sent as, by the API's checkout: `{ "cover-api": [{ name: "A customer", headers: { "X-Customer": "{{customerId}}" } }] }`. */
  as?: Readonly<Record<string, readonly SendAs[]>>;
  /** How long between two tries of a step that waits, for tests. */
  everyMs?: number;
  send?: Send;
};

type Place = "local" | "test";
type Input = { name: string; about: string; required: boolean };
/** A request as the page shows it, before anything's typed. */
export type Opened = {
  id?: string;
  method: string;
  /** Where it goes, by place. A pasted one has its whole address in `path`. */
  at: Partial<Record<Place, string>>;
  path: string;
  api: string;
  about: string;
  gaps: Input[];
  query: Input[];
  headers: string;
  body?: { text: string; kind: "json" | "form" | "text" };
  /** Its description asks for a sign-in, and nothing fills that in. */
  signIn?: boolean;
  /** It can be kept. */
  keeps?: boolean;
  notes: string[];
};
/** What was filled in when it was sent or kept. */
type Filled = { path: Record<string, string>; query: Record<string, string>; headers: string; body?: string };
/** A kept or sent request, back as it was. */
export type Back = { opened: Opened; filled: Filled; where: Place | ""; kept?: { id: string; hash: string; name: string }; sent?: { at: number; outcome: Outcome } };
export type SentRow = { n: number; at: number; method: string; line: string; api: string; where: Place | ""; status?: number; failed?: string };
export type KeptRow = { id: string; name: string; method?: string; line?: string; api?: string; problem?: string };
/** An API as the page lists it before anything's open. */
export type Listed = { name: string; count: number; local: boolean; test: boolean; problem?: string };
export type Outcome = { answer: Omit<Answer, "text"> & { text: string; json: boolean } } | { failed: string; down: boolean; mayHave: boolean } | { no: string };

const HITS = 12;
const EVERY_MS = 10 * 60_000;
/** How long a description from an address is good for. One that failed is asked for again the next time. */
const DESCRIPTION_MS = 60 * 60_000;
const DESCRIPTION_WAIT_MS = 10_000;
const PLACES: Record<Place, string> = { local: "this machine", test: "test" };
/** What the connection itself decides. */
const OURS = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "expect", "te", "trailer", "keep-alive"]);
const SAFE = new Set(["GET", "HEAD"]);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
/** What was typed, by name. Anything that isn't text is left out. */
const typed = (v: unknown) => new Map(isObj(v) ? Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= 2000) : []);
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const GAP = /\{([^{}/]{1,100})\}/g;

/** Whether what was pasted is a URL or a curl command, and not words to look for. */
export const isPasted = (text: string) => /^\s*(curl\s|https?:\/\/)/i.test(text);

export function createHttpPack2(o: HttpOptions) {
  const send = o.send ?? createSend();
  const test = Object.fromEntries(Object.entries(o.test ?? {}).filter(([, at]) => /^https?:\/\//i.test(at) && URL.canParse(at)));
  const testOrigins = new Set([...Object.values(test), ...(o.testOrigins ?? [])].flatMap((at) => (URL.canParse(at) ? [new URL(at).origin] : [])));
  const given: (Given & { at?: number })[] = Object.entries(o.descriptions ?? {}).map(([repo, url]) => ({ repo, url }));
  const kept: Kept | undefined = o.keep ? createKept(o.keep) : undefined;
  const sent = createSent<Filled & { id?: string }, Outcome>();
  let files: Api[] = [];
  let apis: Api[] | undefined;
  let reading: Promise<Api[]> | undefined;
  /** Someone asked for all of it again. */
  let again = false;

  const put = () => (apis = withGiven(files, given, test));
  const read = () => (reading ??= findApis(o.dir, test).then((found) => { files = found; return put(); }).finally(() => { reading = undefined; }));
  const known = async () => apis ?? read();

  /** Why a request can't go to `url`, whatever asked for it. */
  function refused(url: URL): string | undefined {
    if (!/^https?:$/.test(url.protocol)) return "Only http and https are sent.";
    if (url.username || url.password) return "Take the name and password out of the address, and put them in a header.";
    if (loopback(url.hostname) || testOrigins.has(url.origin)) return undefined;
    return `${url.host} isn't this machine, and isn't known to be test, so nothing is sent there.`;
  }

  /** An API's own description, or why there's none. Never what the answer said, which could be anything. */
  async function describe(at: string, now: () => number): Promise<{ text: string } | { problem: string }> {
    if (!URL.canParse(at)) return { problem: "Its address isn't a whole one." };
    const url = new URL(at);
    const no = refused(url);
    if (no) return { problem: no };
    const late = AbortSignal.timeout(DESCRIPTION_WAIT_MS);
    const got = await send({ method: "GET", url, headers: [["Accept", "application/json, */*"]] }, { signal: late, now });
    if ("failed" in got) return { problem: late.aborted ? `No answer in ${DESCRIPTION_WAIT_MS / 1000} seconds.` : got.failed };
    if (got.status !== 200) return { problem: `${url.host} answered ${got.status}.` };
    if (got.cut) return { problem: "It's too big to read." };
    const text = got.text.replace(/^\ufeff/, "");
    return specOps(text).ok ? { text } : { problem: `What ${url.host} answered isn't an OpenAPI description.` };
  }

  /** Asks for the descriptions that are due, side by side. */
  async function ask(now: () => number) {
    const all = again;
    again = false;
    await Promise.all(given.map(async (g) => {
      if (!all && g.at !== undefined && !g.problem && now() - g.at < DESCRIPTION_MS) return;
      const got = await describe(g.url, now).catch(() => ({ problem: "It can't be asked for." }));
      if ("problem" in got) g.problem = got.problem;
      else Object.assign(g, { text: got.text, at: now(), problem: undefined });
    }));
  }

  /** A request to a whole address, which no description says anything about. */
  function address(r: { method: string; url: string; headers: string; body?: string }, about: string, notes: string[] = []): Opened | { no: string } {
    if (!URL.canParse(r.url)) return { no: "That isn't a whole address." };
    const url = new URL(r.url);
    const no = refused(url);
    if (no) return { no };
    const json = /^content-type:.*[/+]json\b/im.test(r.headers);
    return {
      method: r.method, at: {}, path: url.href, api: "", about, gaps: [], query: [], headers: r.headers,
      ...(r.body !== undefined || !SAFE.has(r.method) ? { body: { text: r.body ?? "", kind: json ? "json" as const : "text" as const } } : {}),
      ...(kept ? { keeps: true } : {}), notes,
    };
  }

  async function open(input: unknown): Promise<Opened | { no: string }> {
    const text = isObj(input) ? str(input.text, MAX_BODY_IN) : undefined;
    if (text !== undefined) {
      const curl = /^\s*curl\s/i.test(text);
      const got = fromCurl(curl ? text : `curl '${text.trim().replaceAll("'", "%27")}'`);
      if (!got.ok) return { no: got.error };
      const headers = sentHeaders(got.req).filter(([k]) => !/^accept-encoding$/i.test(k)).map(([k, v]) => `${k}: ${v}`).join("\n");
      return address({ method: got.req.method, url: fullUrl(got.req), headers, body: sentBody(got.req) }, curl ? "From the curl" : "This address", got.notes);
    }
    const whole = isObj(input) && isObj(input.address) ? input.address : undefined;
    if (whole) return address({ method: str(whole.method, 10) ?? "", url: str(whole.url, MAX_URL) ?? "", headers: str(whole.headers, MAX_HEADERS) ?? "", body: str(whole.body, MAX_BODY_IN) }, "This address");
    const id = isObj(input) ? str(input.id, 1000) : undefined;
    const it = id === undefined ? undefined : opOf(await known(), id);
    const doc = it?.api.text && specDoc(it.api.text, it.op.method, it.op.path);
    if (!it || !doc) return { no: "That request isn't in any description any more." };
    const input_ = (p: { name: string; type: string; about: string; required: boolean }): Input => ({ name: p.name, about: [p.type, p.about].filter(Boolean).join(". "), required: p.required });
    const of = (where: string) => doc.params.filter((p) => p.in === where).map(input_);
    const gaps = [...new Set([...it.op.path.matchAll(GAP)].map((m) => m[1]!))];
    const type = doc.req.headers.find(([k]) => /^content-type$/i.test(k))?.[1] ?? "";
    // A sign-in the description asks for comes as a placeholder, and nothing fills those in here.
    const signIn = doc.req.headers.some(([, v]) => v.includes("{{") && !doc.params.some((p) => p.in === "header" && v === `{{${p.name}}}`));
    const own = doc.params.filter((p) => p.in === "header").map((p) => `${p.name}: `);
    const upload = /^multipart\//i.test(type);
    return {
      id, method: it.op.method, path: it.op.path, api: it.api.name, about: it.op.summary,
      at: { ...(it.api.local ? { local: it.api.local } : {}), ...(it.api.test ? { test: it.api.test } : {}) },
      gaps: gaps.map((name) => of("path").find((p) => p.name === name) ?? { name, about: "", required: true }),
      query: of("query"),
      headers: [...(type && !upload ? [`Content-Type: ${type}`] : []), ...own].join("\n"),
      ...(doc.req.mode === "none" ? {} : {
        body: {
          text: doc.req.mode === "form" ? doc.req.body.replace(/\{\{[^{}]*\}\}/g, "") : doc.req.body,
          kind: doc.req.mode === "raw" ? "text" as const : doc.req.mode,
        },
      }),
      ...(signIn ? { signIn } : {}),
      ...(kept ? { keeps: true } : {}),
      notes: [
        ...(upload ? ["It takes a file, and that can't be sent from here yet."] : []),
      ],
    };
  }

  /** The request that was asked for, or why it isn't sent. Everything the page said is checked again. */
  async function requestOf(input: unknown): Promise<Request | { no: string }> {
    if (!isObj(input)) return { no: "That isn't a request." };
    const headerText = str(input.headers ?? "", MAX_HEADERS);
    const bodyText = input.body === undefined ? undefined : str(input.body, MAX_BODY_IN);
    if (headerText === undefined) return { no: "The headers are too long." };
    if (input.body !== undefined && bodyText === undefined) return { no: "The body is too long." };
    const written = headerText.split(/\r?\n/).filter((l) => l.trim());
    const headers = headerLines(headerText);
    if (headers.length !== written.length) return { no: "A header is a name, a colon and a value, one to a line." };
    // Listed by the description and left empty: not sent.
    const kept = headers.filter(([k, v]) => v !== "" && !/^accept-encoding$/i.test(k));
    const ours = kept.find(([k]) => OURS.has(k.toLowerCase()));
    if (ours) return { no: `${ours[0]} is set by the connection itself. Take it out.` };
    if (kept.some(([, v]) => /[^\t\x20-\x7e\x80-\xff]/.test(v))) return { no: "A header has a sign in it that can't be sent." };
    const has = (name: string) => kept.some(([k]) => k.toLowerCase() === name);

    if (input.id === undefined) {
      const method = str(input.method, 10) ?? "";
      const href = str(input.url, MAX_URL) ?? "";
      if (!(METHODS as readonly string[]).includes(method) || !URL.canParse(href)) return { no: "That isn't a request." };
      const url = new URL(href);
      const no = refused(url);
      if (no) return { no };
      return { method, url, headers: kept, ...(bodyText && !SAFE.has(method) ? { body: bodyText } : {}) };
    }

    const id = str(input.id, 1000);
    const it = id === undefined ? undefined : opOf(await known(), id);
    const doc = it?.api.text && specDoc(it.api.text, it.op.method, it.op.path);
    if (!it || !doc) return { no: "That request isn't in any description any more." };
    const place = input.where === "test" ? "test" : "local";
    const base = it.api[place];
    if (!base) return { no: `Dovre doesn't know where ${it.api.name} is on ${PLACES[place]}.` };
    const path = typed(input.path);
    const missing = [...new Set([...it.op.path.matchAll(GAP)].map((m) => m[1]!))].filter((name) => !path.get(name)?.trim());
    if (missing.length) return { no: `Fill in ${missing.join(" and ")} first.` };
    // A dot or two is a step in a path, encoded or not.
    const step = [...path].find(([, v]) => /^\.{1,2}$/.test(v.trim()));
    if (step) return { no: `${step[0]} can't be ${step[1].trim()}.` };
    const query = typed(input.query);
    const asked = doc.params.filter((p) => p.in === "query" && query.get(p.name));
    const unasked = doc.params.filter((p) => p.in === "query" && p.required && !query.get(p.name)).map((p) => p.name);
    if (unasked.length) return { no: `Fill in ${unasked.join(" and ")} first.` };
    const whole = base + it.op.path.replace(GAP, (_, name: string) => encodeURIComponent(path.get(name)!.trim()));
    if (!URL.canParse(whole)) return { no: "That doesn't make an address." };
    const url = new URL(whole);
    for (const p of asked) url.searchParams.append(p.name, query.get(p.name)!);
    const no = url.origin === new URL(base).origin ? refused(url) : "That doesn't make an address on the API.";
    if (no) return { no };

    let body = SAFE.has(it.op.method) || doc.req.mode === "none" ? undefined : bodyText;
    if (body !== undefined && doc.req.mode === "form") {
      body = body.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
        const at = l.indexOf("=");
        return at < 0 ? encodeURIComponent(l) : `${encodeURIComponent(l.slice(0, at))}=${encodeURIComponent(l.slice(at + 1))}`;
      }).join("&");
    }
    if (body?.trim() === "") body = undefined;
    if (body !== undefined && doc.req.mode === "json") {
      try {
        JSON.parse(body);
      } catch {
        return { no: "The body isn't valid JSON, so it wasn't sent." };
      }
    }
    const type = doc.req.mode === "json" ? "application/json" : doc.req.mode === "form" ? "application/x-www-form-urlencoded" : "";
    if (body !== undefined && type && !has("content-type")) kept.push(["Content-Type", type]);
    if (!has("accept")) kept.push(["Accept", "application/json, */*"]);
    return { method: it.op.method, url, headers: kept, ...(body === undefined ? {} : { body }) };
  }

  /** What was typed, as the page has it. Checked for its kind and size only. */
  function filledIn(input: Record<string, unknown>): Filled {
    const body = str(input.body, MAX_BODY_IN);
    return { path: Object.fromEntries(typed(input.path)), query: Object.fromEntries(typed(input.query)), headers: str(input.headers, MAX_HEADERS) ?? "", ...(body === undefined ? {} : { body }) };
  }
  const formLines = (body: string) => body.split("\n").filter((l) => l.trim()).map((l) => { const at = l.indexOf("="); return at < 0 ? encodeURIComponent(l) : `${encodeURIComponent(l.slice(0, at))}=${encodeURIComponent(l.slice(at + 1))}`; }).join("\n&");
  const formBack = (body: string) => body.split(/\n?&/).map(decoded).join("\n");

  /** What's on the page as a request to keep. It needn't be filled in: an empty gap stays a gap. */
  async function keepable(input: Record<string, unknown>): Promise<KeptRequest | { no: string }> {
    const f = filledIn(input);
    const name = (str(input.name, 1000) ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
    if (headerLines(f.headers).length !== f.headers.split(/\r?\n/).filter((l) => l.trim()).length) return { no: "A header is a name, a colon and a value, one to a line." };
    if (input.id === undefined) {
      const method = str(input.method, 10) ?? "", url = str(input.url, MAX_URL) ?? "";
      if (!(METHODS as readonly string[]).includes(method) || !URL.canParse(url)) return { no: "That isn't a request." };
      const no = refused(new URL(url));
      return no ? { no } : { name: name || `${method} ${new URL(url).host}`, method, url: new URL(url).href, headers: f.headers, ...(f.body ? { body: f.body } : {}) };
    }
    const id = str(input.id, 1000);
    const it = id === undefined ? undefined : opOf(await known(), id);
    const doc = it?.api.text && specDoc(it.api.text, it.op.method, it.op.path);
    if (!it || !doc) return { no: "That request isn't in any description any more." };
    const place: Place = input.where === "test" ? "test" : "local";
    const base = it.api[place] ?? it.api.local ?? it.api.test;
    if (!base) return { no: `Dovre doesn't know where ${it.api.name} is, so there's no address to keep.` };
    const path = typed(input.path), query = typed(input.query);
    const asked = new URLSearchParams(doc.params.filter((p) => p.in === "query" && query.get(p.name)).map((p) => [p.name, query.get(p.name)!]));
    const form = doc.req.mode === "form";
    // Said in the file, for an editor that wouldn't know.
    const type = f.body?.trim() && !/^content-type:/im.test(f.headers) ? { json: "application/json", form: "application/x-www-form-urlencoded" }[doc.req.mode as string] : undefined;
    const headers = type ? `Content-Type: ${type}\n${f.headers}`.trim() : f.headers;
    return {
      name: name || it.op.summary || `${it.op.method} ${it.op.path}`, from: id!, method: it.op.method, headers,
      url: base + it.op.path.replace(GAP, (gap, n: string) => (path.get(n)?.trim() ? encodeURIComponent(path.get(n)!.trim()) : gap)) + (asked.size ? `?${asked}` : ""),
      ...(f.body?.trim() && doc.req.mode !== "none" ? { body: form ? formLines(f.body) : f.body } : {}),
    };
  }

  /** A kept request, filled in as it was. One whose description has gone opens as the address it was. */
  async function openKept(input: unknown): Promise<Back | { no: string }> {
    const id = str(input, 200);
    const k = id === undefined ? undefined : await kept?.read(id);
    if (!k) return { no: "It isn't kept any more." };
    if ("problem" in k) return { no: k.problem };
    const r = k.is;
    const mine = { id: k.id, hash: k.hash, name: r.name };
    const it = r.from === undefined ? undefined : opOf(await known(), r.from);
    const values = it && it.op.method === r.method ? valuesOf(r.url, it.op.path) : undefined;
    const opened = values ? await open({ id: r.from }) : undefined;
    if (it && values && opened && !("no" in opened)) {
      const origin = URL.canParse(r.url) ? new URL(r.url) : undefined;
      const where: Place | "" = !origin ? "" : loopback(origin.hostname) ? "local" : "test";
      const body = r.body === undefined ? undefined : opened.body?.kind === "form" ? formBack(r.body) : r.body;
      return { opened, where, kept: mine, filled: { ...values, headers: r.headers, ...(opened.body ? { body: body ?? "" } : {}) } };
    }
    const body = r.body !== undefined && /^content-type:.*urlencoded/im.test(r.headers) ? r.body.replace(/\n&/g, "&") : r.body;
    const as = address({ ...r, body }, "This address", r.from ? ["It isn't in any description any more, so this is the address it had."] : []);
    return "no" in as ? as : { opened: as, where: "", kept: mine, filled: { path: {}, query: {}, headers: r.headers, ...(as.body ? { body: as.body.text } : {}) } };
  }

  async function openSent(n: unknown, now: number): Promise<Back | { no: string }> {
    const was = sent.get(n, now);
    if (!was) return { no: "Dovre doesn't remember that one any more." };
    const { id, ...filled } = was.input;
    let opened = id === undefined ? undefined : await open({ id });
    if (!opened || "no" in opened) opened = address({ method: was.method, url: was.url, headers: filled.headers, body: filled.body }, "This address", id === undefined ? [] : ["It isn't in any description any more, so this is the address it had."]);
    return "no" in opened ? opened : { opened, where: was.where, filled, sent: { at: was.at, outcome: was.outcome } };
  }

  /** What Dovre's own pages say about one: its place in the description, or its host. Never a value. */
  const keptAs = (k: KeptFile, whole = false): KeptRow => {
    if ("problem" in k) return { id: k.id, name: k.id, problem: k.problem };
    const { name, method, url, from } = k.is;
    const it = from === undefined ? undefined : from.slice(method.length + 1);
    const last = it?.lastIndexOf(" ") ?? -1;
    const host = URL.canParse(url) ? new URL(url).host : "";
    const path = it && last > 0 ? it.slice(0, last) : "";
    return { id: k.id, name: name || k.id, method, line: whole ? url.replace(/^https?:\/\/[^/]*/i, "") || "/" : path || host, api: it && last > 0 ? it.slice(last + 1) : host };
  };

  async function sendIt(r: Request, signal: AbortSignal, now: () => number): Promise<Outcome> {
    const got = await send(r, { signal, now });
    if ("failed" in got) return { ...got, mayHave: !got.down && !SAFE.has(r.method) };
    const json = /[/+]json\b/i.test(got.type) || /^\s*[[{]/.test(got.text);
    return { answer: { ...got, text: json && !got.cut ? pretty(got.text) : got.text, json } };
  }
  /** What a chain is made of: those that went well, the first one first. */
  async function wasSent(ns: readonly unknown[], now: number): Promise<Was[]> {
    const apis = await known();
    return sent.list(now).filter((x) => ns.includes(x.n) && "answer" in x.outcome && x.outcome.answer.status < 400).reverse().map(({ method, url, input: { id, ...f }, outcome }): Was => {
      const it = id === undefined ? undefined : opOf(apis, id);
      const { text = "", json = false, cut = false } = "answer" in outcome ? outcome.answer : {};
      return {
        // One that isn't in a description any more is the address it was.
        ...(it ? { id: id! } : {}), title: it?.op.summary || `${method} ${it?.op.path ?? new URL(url).pathname}`, method, url, ...f, ...(it ? {} : { path: {}, query: {} }),
        ...(f.body !== undefined && jsonLeaves(f.body) === undefined && f.body.includes("=") ? { kind: "form" as const } : {}), ...(json && !cut ? { answer: text } : {}),
      };
    });
  }
  const chains = createChains({ dir: o.keep && join(o.keep, "chains"), as: o.as, everyMs: o.everyMs, known, open, requestOf, sendIt, was: wasSent });

  /** Sends it, when it's one `mine` takes: what changes something has a call of its own, as that's logged. */
  async function go(input: unknown, mine: (method: string) => boolean, signal: AbortSignal, now: () => number): Promise<Outcome> {
    const r = await requestOf(input);
    if ("no" in r) return r;
    if (!mine(r.method)) return { no: `${r.method} isn't sent this way.` };
    const at = now();
    const outcome = await sendIt(r, signal, now);
    const asked = input as Record<string, unknown>;
    const it = typeof asked.id === "string" ? opOf(await known(), asked.id) : undefined;
    const id = typeof asked.id === "string" ? asked.id : undefined;
    sent.add({
      at, method: r.method, url: r.url.href, line: r.url.pathname + r.url.search, outcome,
      api: it?.api.name ?? r.url.host, where: id === undefined ? "" : asked.where === "test" ? "test" : "local",
      input: { ...filledIn(asked), ...(id === undefined ? {} : { id }) },
    });
    return outcome;
  }

  return definePack({
    id: "http",
    name: "HTTP",
    icon: "external",
    about: "Find a request in any of your APIs, fill in what's missing, and send it to this machine or to test.",
    execution: "local-only",

    sources: {
      http: source({
        label: "APIs in the checkouts",
        everyMs: EVERY_MS,
        load: async (ctx) => {
          // The files first, so there's something to find while the addresses are asked.
          await read();
          await ask(ctx.now);
          sent.prune(ctx.now());
          chains.prune(ctx.now());
          return put().map(({ text: _text, ...api }) => api);
        },
      }),
      // By name and by what it's a request for. What's filled in stays in its file.
      kept: source({ label: "Kept requests", everyMs: EVERY_MS, load: async () => (await kept?.list() ?? []).map((k) => keptAs(k)) }),
      chains: source({ label: "Chains", everyMs: EVERY_MS, load: () => chains.list() }),
    },

    actions: {
      read: {
        about: "Look through the checkouts and ask for the descriptions again",
        clicks: "once",
        // Dovre reads the source again after an action, and that's the looking.
        run: async () => {
          again = true;
          return { ok: true, message: "Looked again." };
        },
      },
      forget: {
        about: "Take out a kept request",
        clicks: "twice",
        run: async (_ctx, { target }) => (await kept?.remove(target.id ?? "") ? { ok: true, message: "Taken out.", next: "packs http" } : { ok: false, message: "It isn't kept any more." }),
      },
      "forget-chain": {
        about: "Take out a chain",
        clicks: "twice",
        run: async (_ctx, { target }) => (await chains.remove(target.id ?? "") ? { ok: true, message: "Taken out.", next: "packs http" } : { ok: false, message: "It isn't kept any more." }),
      },
    },

    app: {
      ...pageOf(import.meta.url, { also: ["chain.js"], shared: { jsonLeaves } }),
      covers: "page",
      calls: {
        ...chains.calls,
        keeps: { about: "Say whether there's a folder to keep things in", run: () => kept !== undefined },
        apis: {
          about: "List the APIs",
          run: async (): Promise<Listed[]> => (await known()).filter((a) => a.ops.length || a.problem)
            .map((a) => ({ name: a.name, count: a.ops.length, local: Boolean(a.local), test: Boolean(a.test), ...(a.problem || a.stale ? { problem: a.problem ?? a.stale } : {}) })),
        },
        look: {
          about: "Look through the checkouts and ask for the descriptions again",
          // Dovre reads the source again after a call that writes, and that's the looking.
          writes: true,
          run: () => { again = true; },
        },
        find: {
          about: "Look for a request",
          run: async (_ctx, input) => search(await known(), str(input, 1000) ?? "", HITS),
        },
        open: { about: "Fill in a request from its description, or from a pasted URL or curl", run: (_ctx, input) => open(input) },
        follow: {
          about: "Find the requests that take a value from an answer, by its name",
          run: async (_ctx, input): Promise<Takes[][]> => {
            const fields = isObj(input) ? fieldsFrom(input.fields) : undefined;
            return fields ? follow(await known(), str((input as { id?: unknown }).id, 1000), fields) : [];
          },
        },
        sent: {
          about: "List what was sent today",
          run: (ctx): SentRow[] => sent.list(ctx.now()).map(({ n, at, method, line, api, where, outcome }) => ({
            n, at, method, line, api, where, ...("answer" in outcome ? { status: outcome.answer.status } : "failed" in outcome ? { failed: outcome.failed } : {}),
          })),
        },
        again: { about: "Open a request that was sent today, with its answer", run: (ctx, input) => openSent(input, ctx.now()) },
        kept: { about: "List the kept requests", run: async (): Promise<KeptRow[]> => (await kept?.list() ?? []).map((k) => keptAs(k, true)) },
        reopen: { about: "Open a kept request", run: (_ctx, input) => openKept(input) },
        keep: {
          about: "Keep a request",
          writes: true,
          run: async (_ctx, input) => {
            if (!kept) return { no: "This Dovre has no folder to keep requests in." };
            const r = isObj(input) ? await keepable(input) : { no: "That isn't a request." };
            if ("no" in r) return r;
            const { request, left } = scrub(r);
            const over = isObj(input) && isObj(input.kept) ? { id: str(input.kept.id, 200) ?? "", hash: str(input.kept.hash, 100) ?? "" } : undefined;
            const put = await kept.put(request, over);
            return "no" in put ? put : { ...put, name: request.name, left };
          },
        },
        name: {
          about: "Give a kept request another name",
          writes: true,
          run: async (_ctx, input) => {
            const i = isObj(input) ? input : {};
            const name = (str(i.name, 1000) ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
            if (!name || !kept) return { no: "It needs a name." };
            const put = await kept.name(str(i.id, 200) ?? "", str(i.hash, 100) ?? "", name);
            return "no" in put ? put : { ...put, name };
          },
        },
        // The page can have it back with `restore`, so one press is enough there.
        remove: { about: "Take out a kept request", writes: true, run: async (_ctx, input) => (await kept?.remove(str(input, 200) ?? "") ? {} : { no: "It isn't kept any more." }) },
        restore: { about: "Put back a kept request that was taken out", writes: true, run: async (_ctx, input) => kept?.undo(str(input, 200) ?? "") ?? { no: "It isn't kept any more." } },
        get: {
          about: "Send a GET or HEAD request",
          run: (ctx, input, { signal }) => go(input, (m) => SAFE.has(m), signal, ctx.now),
        },
        send: {
          about: "Send a request that may change something",
          writes: true,
          async *run(ctx, input, { signal }) {
            const got = await go(input, (m) => !SAFE.has(m), signal, ctx.now);
            yield got;
            // The page has why. This is for Dovre's list of writes, which would say it went well otherwise.
            if ("no" in got) throw new Error("It was refused before it was sent.");
            if ("failed" in got) throw new Error(got.down ? "Nobody was there to take it." : "There was no whole answer.");
          },
        },
      },
    },

    show({ sources, ui }) {
      const all = sources.http.data;
      const problem = sources.http.error;
      const keeps = sources.kept.data ?? [];
      const linked = sources.chains.data ?? [];
      if (!all) return { summary: problem ? "Not read" : "Reading…", page: { blocks: [ui.facts("APIs", [{ label: "Now", value: problem ?? "Reading…" }])] } };
      const described = all.filter((a) => a.ops.length);
      const broken = all.filter((a) => a.problem);
      const old = all.filter((a) => a.stale);
      const bare = all.filter((a) => !a.ops.length && !a.problem);
      const count = described.reduce((n, a) => n + a.ops.length, 0);
      const found = `${plural(count, "request", "requests")} in ${plural(described.length, "API", "APIs")}`;
      return {
        summary: count ? found : "No requests found",
        ...(broken.length ? { badge: { text: "Problem", tone: "warn" as const } } : {}),
        entries: [...keeps.map((k) =>
          ui.record({
            id: `kept-${k.id}`, title: k.name, group: "Kept", note: k.problem ?? `${k.method} ${k.line}`,
            facts: [
              k.problem && { label: "Problem", value: { text: k.problem, tone: "bad" } },
              k.method && { label: "Request", value: `${k.method} ${k.line}`, mono: true },
              k.api && { label: "To", value: k.api },
              { label: "File", value: `${k.id}.http`, mono: true },
            ],
            actions: [ui.act("forget", { label: "Take out", question: "Take it out for good?", tone: "bad", target: { id: k.id } })],
          })), ...linked.map((c) =>
          ui.record({
            id: `chain-${c.id}`, title: c.name, group: "Chains", note: c.problem ?? plural(c.steps.length, "step", "steps"),
            facts: [c.problem && { label: "Problem", value: { text: c.problem, tone: "bad" } }, { label: "File", value: `chains/${c.id}.http`, mono: true }],
            blocks: [c.steps.length > 0 && ui.table({
              title: "Steps", items: c.steps.map((s, i) => ({ ...s, n: String(i + 1) })), id: (s) => s.n,
              columns: [{ label: "Step", value: (s) => s.title }, { label: "Request", value: (s) => s.line, minor: true }],
            })],
            actions: [ui.act("forget-chain", { label: "Take out", question: "Take it out for good?", tone: "bad", target: { id: c.id } })],
          })), ...[...described, ...broken, ...bare].map((a) =>
          ui.record({
            id: a.name, title: a.name, group: a.problem ? "Can't be read" : a.ops.length ? "APIs" : "Without a description",
            note: a.problem ?? (a.ops.length ? plural(a.ops.length, "request", "requests") : a.local ?? ""),
            facts: [
              a.problem && { label: "Problem", value: { text: a.problem, tone: "bad" } },
              a.stale && { label: "Not up to date", value: { text: a.stale, tone: "warn" } },
              { label: "On this machine", value: a.local ?? "Not known", mono: Boolean(a.local) },
              { label: "On test", value: a.test ?? "Not known", mono: Boolean(a.test) },
              { label: "Description", value: a.url ?? a.file ?? "No OpenAPI file in the checkout" },
            ],
            blocks: [a.ops.length > 0 && ui.table({
              title: "Requests", items: a.ops, id: (op) => `${op.method} ${op.path}`,
              columns: [{ label: "Request", value: (op) => `${op.method} ${op.path}` }, { label: "About", value: (op) => op.summary, minor: true }],
            })],
          }))],
        page: {
          blocks: ui.blocks([
            ui.facts(undefined, [
              { label: "Sends to", value: testOrigins.size ? "This machine and test, nowhere else" : "This machine only. No test addresses are set up." },
              !count && { label: "No requests", value: "There are no OpenAPI files in the checkouts. A URL or a curl works." },
              broken.length > 0 && { label: "Can't be read", value: { text: broken.map((a) => a.name).join(", "), tone: "warn" } },
              old.length > 0 && { label: "Descriptions not up to date", value: { text: old.map((a) => a.name).join(", "), tone: "warn" } },
              problem && { label: "Not up to date", value: { text: problem, tone: "warn" } },
              sources.chains.error && { label: "Chains", value: { text: sources.chains.error, tone: "warn" } },
              sources.kept.error && { label: "Kept requests", value: { text: sources.kept.error, tone: "warn" } },
            ]),
          ]),
          actions: [ui.act("read", { label: "Look again" })],
        },
      };
    },
  });
}
