/**
 * Atlassian's MCP server, called directly: Dovre is an MCP client of its own, signed in through
 * Atlassian's own OAuth (open registration, PKCE S256, a localhost redirect). No Claude Code, no
 * model and no cost in between. The 2.0 pack (dovre2.ts) reads and files through it.
 *
 * That sign-in can do more than this pack needs, so the client holds a fixed list: three tools that
 * read and one that creates a ticket. Any other name is refused before anything is sent. A read may be
 * tried again after a forgotten session or a turned-down token; the create is sent once, ever.
 *
 * Where to sign in comes from Atlassian's public metadata, and only https on atlassian.com counts. The
 * tokens are Dovre's own, kept in the `file` the instance names (never logged, and not to be committed).
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { CREATE, CREATE_KIND, FIELDS, SEARCH, TYPES } from "./mcp.ts";
import type { PackMcp, PackMcpCall, PackMcpResult } from "dovre/pack.ts";

export const READS: readonly string[] = [SEARCH, TYPES, FIELDS];
const BASE = "https://mcp.atlassian.com";
const PENDING_MS = 10 * 60_000;
const TIMEOUT_MS = 30_000;
const MAX_CALLS = 20;
const MAX_RESULT_CHARS = 200_000;

/** Never connected, or the sign-in ran out. `setup` is how the reading in mcp.ts knows it. */
export class AtlassianAuthError extends Error {
  readonly setup = "sign-in";
}
/** The tool answered, and said no. */
class ToolError extends Error {}

type Auth = {
  clientId: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  accessToken?: string;
  refreshToken?: string;
  /** ms */
  expiresAt?: number;
  /** It was signed in, and Atlassian ended that. */
  lapsed?: boolean;
};
type Rpc = { status: number; result?: unknown; error?: string };

export type AtlassianClient = {
  /** Where to send the browser to connect. */
  connectUrl(redirectUri: string): Promise<string>;
  /** The redirect back: exchanges the code. False when the state isn't one this asked for, or was used. */
  finish(state: string, code: string): Promise<boolean>;
  disconnect(): void;
  state(): "ok" | "connect" | "reconnect";
  /** What the reading in mcp.ts asks through; it costs nothing here. */
  mcp: PackMcp;
};

const b64url = (b: Buffer) => b.toString("base64url");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** An address from the metadata, when it's Atlassian's own. */
function theirs(v: unknown): string | undefined {
  try {
    const u = new URL(String(v));
    return u.protocol === "https:" && !u.username && !u.port && /(^|\.)atlassian\.com$/.test(u.hostname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** The message answering `id`, from JSON or Server-Sent Events. */
function answerTo(id: number, raw: string, sse: boolean): Omit<Rpc, "status"> {
  const messages = sse
    ? raw.split(/\r?\n\r?\n/).map((e) => e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n"))
    : [raw];
  for (const m of messages) {
    try {
      const j = obj(JSON.parse(m));
      if (j.id === id) return { result: j.result, ...(j.error ? { error: String(obj(j.error).message ?? "an error").slice(0, 200) } : {}) };
    } catch {}
  }
  return { error: "nothing readable came back" };
}

export function createAtlassianClient(o: { file: string; fetchFn?: typeof fetch; now?: () => number }): AtlassianClient {
  const now = o.now ?? Date.now;
  /** A redirect is never followed: it could carry the token elsewhere. */
  const send = (url: string, init: RequestInit = {}) => (o.fetchFn ?? fetch)(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });

  let auth: Auth | undefined = (() => {
    try {
      const j = JSON.parse(readFileSync(o.file, "utf8"));
      return typeof j?.clientId === "string" && theirs(j.authorizeUrl) && theirs(j.tokenUrl) ? (j as Auth) : undefined;
    } catch {
      return undefined;
    }
  })();
  const save = () => {
    try {
      writeFileSync(`${o.file}.tmp`, JSON.stringify(auth ?? {}), { mode: 0o600 });
      renameSync(`${o.file}.tmp`, o.file);
    } catch (e) {
      console.error("jira: couldn't keep the sign-in:", (e as Error).message);
    }
  };
  /** Sign-ins under way: state → what finishing them needs. */
  const pending = new Map<string, { verifier: string; at: number; auth: Auth }>();
  /** Goes up at each sign-in and sign-out, so an answer that was on its way can't undo one. */
  let era = 0;
  let session: string | undefined;
  let nextId = 1;

  /** Forgets the tokens and keeps the registration. */
  const forget = (lapsed: boolean) => {
    if (auth) auth = { clientId: auth.clientId, redirectUri: auth.redirectUri, authorizeUrl: auth.authorizeUrl, tokenUrl: auth.tokenUrl, ...(lapsed ? { lapsed } : {}) };
    session = undefined;
    era++;
    save();
  };
  const lapse = () => {
    forget(true);
    return new AtlassianAuthError("The Atlassian sign-in ran out. Connect again.");
  };

  async function register(redirectUri: string): Promise<Auth> {
    const res = await send(`${BASE}/.well-known/oauth-authorization-server`, { headers: { accept: "application/json" } });
    const m = obj(await res.json().catch(() => null));
    const [authorizeUrl, tokenUrl, registerUrl] = [theirs(m.authorization_endpoint), theirs(m.token_endpoint), theirs(m.registration_endpoint)];
    if (!res.ok || !authorizeUrl || !tokenUrl || !registerUrl) throw new Error(`Atlassian didn't say where to sign in (${res.status})`);
    const reg = await send(registerUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Dovre", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    });
    const { client_id: clientId } = obj(await reg.json().catch(() => null));
    if (!reg.ok || typeof clientId !== "string") throw new Error(`Atlassian didn't register Dovre (${reg.status})`);
    return { clientId, redirectUri, authorizeUrl, tokenUrl };
  }

  async function token(at: Auth, params: Record<string, string>) {
    const res = await send(at.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ ...params, client_id: at.clientId }).toString() });
    const j = obj(await res.json().catch(() => null));
    if (!res.ok || typeof j.access_token !== "string") return { status: res.status };
    const seconds = Number(j.expires_in);
    return {
      status: res.status,
      tokens: {
        accessToken: j.access_token,
        refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : params.refresh_token,
        expiresAt: now() + (seconds > 0 ? seconds : 3600) * 1000,
      },
    };
  }

  let refreshing: Promise<void> | undefined;
  async function refresh(): Promise<void> {
    const at = auth!;
    const was = era;
    if (!at.refreshToken) throw lapse();
    const r = await token(at, { grant_type: "refresh_token", refresh_token: at.refreshToken });
    if (was !== era) throw new AtlassianAuthError("The Atlassian sign-in changed meanwhile.");
    if (r.tokens) {
      auth = { ...at, ...r.tokens };
      return save();
    }
    // Only a refusal ends the sign-in; a server that's down doesn't.
    if (r.status === 400 || r.status === 401) throw lapse();
    throw new Error(`Atlassian didn't renew the sign-in (${r.status})`);
  }
  async function accessToken(): Promise<string> {
    if (!auth?.accessToken) throw new AtlassianAuthError(auth?.lapsed ? "The Atlassian sign-in ran out. Connect again." : "Jira isn't connected yet.");
    if ((auth.expiresAt ?? 0) - now() <= 60_000) await (refreshing ??= refresh().finally(() => { refreshing = undefined; }));
    if (!auth?.accessToken) throw new AtlassianAuthError("Jira isn't connected.");
    return auth.accessToken;
  }

  async function post(body: Record<string, unknown>, id?: number): Promise<Rpc & { session?: string }> {
    const res = await send(`${BASE}/v1/mcp`, {
      method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
    });
    const its = res.headers.get("mcp-session-id") ?? undefined;
    if (id === undefined || !res.ok) {
      await res.body?.cancel();
      return { status: res.status, session: its };
    }
    return { status: res.status, session: its, ...answerTo(id, await res.text(), (res.headers.get("content-type") ?? "").includes("text/event-stream")) };
  }

  let opening: Promise<number> | undefined;
  let opened = -1;
  /** Starts a session when this sign-in has none. The status, for a 401. */
  const open = () => (opening ??= (async () => {
    const was = era;
    session = undefined;
    const id = nextId++;
    const r = await post({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Dovre", version: "2.0" } } }, id);
    if (r.status === 401) return 401;
    if (r.status >= 400 || r.error) throw new Error(`Atlassian's MCP didn't start: ${r.error ?? r.status}`);
    if (was !== era) throw new AtlassianAuthError("The Atlassian sign-in changed meanwhile.");
    session = r.session;
    opened = was;
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    return r.status;
  })().finally(() => { opening = undefined; }));

  /** One tool call. Only a read (`again`) is ever sent a second time. */
  async function call({ tool, input }: PackMcpCall, again: boolean): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const last = attempt > 0 || !again;
      // Renewed first when it is due, so this is the token the call goes out with.
      const used = await accessToken();
      let status = opened === era ? 200 : await open();
      let r: Rpc | undefined;
      if (status !== 401) {
        const id = nextId++;
        r = await post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: input } }, id);
        status = r.status;
      }
      if (status === 401) {
        if (last) {
          // Another call may have renewed it since; only the token that was turned down is given up.
          if (again && used === auth?.accessToken) throw lapse();
          if (auth && used === auth.accessToken) auth.expiresAt = 0;
          throw new AtlassianAuthError("Atlassian turned the sign-in down. Try again.");
        }
        if (auth && auth.accessToken === used) auth.expiresAt = 0;
        continue;
      }
      // A session Atlassian forgot: a new one, once.
      if ((status === 404 || status === 400) && !last) {
        opened = -1;
        continue;
      }
      if (status === 404 || status === 400) opened = -1;
      if (status === 403) throw new Error(`Atlassian won't let Dovre use ${tool}. Your organisation's Atlassian admins may have to allow it.`);
      if (status >= 400 || !r || r.error) throw new Error(`${tool}: ${r?.error ?? `Atlassian answered ${status}`}`);
      const res = obj(r.result);
      const text = (Array.isArray(res.content) ? res.content : []).map(obj).filter((c) => c.type === "text").map((c) => String(c.text ?? "")).join("");
      if (res.isError) throw new ToolError(`${tool}: ${text.split("\n")[0]!.slice(0, 200) || "failed"}`);
      return text || (res.structuredContent === undefined ? "" : JSON.stringify(res.structuredContent));
    }
  }
  /** A tool's no is that call's answer; anything else stops the job. */
  const resultOf = async (c: PackMcpCall, again: boolean): Promise<PackMcpResult> => {
    try {
      const text = await call(c, again);
      return text.length > MAX_RESULT_CHARS ? { ok: false, why: `${c.tool}'s result is too long` } : { ok: true, text };
    } catch (e) {
      if (e instanceof ToolError) return { ok: false, why: e.message };
      throw e;
    }
  };

  return {
    async connectUrl(redirectUri) {
      const at = auth?.redirectUri === redirectUri ? auth : await register(redirectUri);
      if (!auth) {
        auth = at;
        save();
      }
      for (const [k, p] of pending) if (now() - p.at > PENDING_MS) pending.delete(k);
      const state = b64url(randomBytes(24));
      const verifier = b64url(randomBytes(48));
      pending.set(state, { verifier, at: now(), auth: at });
      const url = new URL(at.authorizeUrl);
      for (const [k, v] of Object.entries({ response_type: "code", client_id: at.clientId, redirect_uri: redirectUri, state, code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" })) url.searchParams.set(k, v);
      return url.href;
    },
    async finish(state, code) {
      const p = pending.get(state);
      pending.delete(state);
      if (!p || now() - p.at > PENDING_MS) return false;
      const was = era;
      const { status, tokens } = await token(p.auth, { grant_type: "authorization_code", code, redirect_uri: p.auth.redirectUri, code_verifier: p.verifier });
      if (!tokens) throw new Error(`Atlassian didn't hand out a sign-in (${status})`);
      if (was !== era) return false;
      const { clientId, redirectUri, authorizeUrl, tokenUrl } = p.auth;
      auth = { clientId, redirectUri, authorizeUrl, tokenUrl, ...tokens };
      session = undefined;
      era++;
      save();
      return true;
    },
    disconnect() {
      pending.clear();
      forget(false);
    },
    state: () => (auth?.accessToken ? "ok" : auth?.lapsed ? "reconnect" : "connect"),
    mcp: {
      // Not signed in comes out of the call itself, with what to do about it.
      can: () => ({ ok: true, reads: [...READS], writes: [CREATE] }),
      async call(calls) {
        if (!calls.length || calls.length > MAX_CALLS) throw new Error(`1 to ${MAX_CALLS} calls at a time`);
        const odd = calls.find((c) => !READS.includes(c.tool));
        if (odd) throw new Error(`${String(odd.tool).slice(0, 80)} isn't one of the tools Dovre reads Jira with`);
        const results: PackMcpResult[] = [];
        for (let i = 0; i < calls.length; i += 5) results.push(...(await Promise.all(calls.slice(i, i + 5).map((c) => resultOf(c, true)))));
        return { results, cost: 0 };
      },
      async write(kind, c) {
        if (kind !== CREATE_KIND || c.tool !== CREATE) throw new Error(`${String(c.tool).slice(0, 80)} isn't a write Dovre makes in Jira`);
        return { result: await resultOf(c, false), cost: 0, times: 1 };
      },
    },
  };
}
