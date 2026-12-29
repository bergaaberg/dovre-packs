/** An Atlassian in memory: its OAuth and its MCP server. Nothing here reaches the real one. */
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtlassianClient } from "../client.ts";

export const BACK = "http://127.0.0.1:4850/callback/jira";
type Tool = (tool: string, input: Record<string, unknown>) => unknown;

export function fakeAtlassian(answer: Tool, now: () => number = Date.now) {
  const at = {
    requests: [] as { url: string; body: string; auth: string | null; redirect?: string }[],
    /** The calls that reached a tool. */
    called: [] as { tool: string; input: Record<string, unknown> }[],
    metadata: {
      authorization_endpoint: "https://mcp.atlassian.com/v1/authorize", token_endpoint: "https://mcp.atlassian.com/v1/token", registration_endpoint: "https://mcp.atlassian.com/v1/register",
    } as Record<string, unknown>,
    /** A status to refuse with; 0 lets it through. */
    refuse: { register: 0, token: 0, mcp: 0 },
    /** The tool whose answer gets lost after it ran. */
    lose: "",
    sse: false,
    /** The access tokens it takes. */
    good: new Set<string>(),
    sessions: new Set<string>(),
    hold: undefined as Promise<void> | undefined,
  };
  let n = 0;
  let challenge = "";
  const no = (status: number) => Response.json({ error: "invalid_grant" }, { status });
  const fetchFn = (async (to: string | URL, init?: RequestInit) => {
    const url = new URL(String(to));
    const body = String(init?.body ?? "");
    const headers = new Headers(init?.headers);
    at.requests.push({ url: url.href, body, auth: headers.get("authorization"), redirect: init?.redirect });
    if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json(at.metadata);
    if (url.pathname === "/v1/register") return at.refuse.register ? no(at.refuse.register) : Response.json({ client_id: "client-1" }, { status: 201 });
    if (url.pathname === "/v1/token") {
      await at.hold;
      if (at.refuse.token) return no(at.refuse.token);
      const f = new URLSearchParams(body);
      if (f.get("grant_type") === "authorization_code" && challenge && createHash("sha256").update(f.get("code_verifier")!).digest("base64url") !== challenge) return no(400);
      const tok = `tok-${++n}`;
      at.good.add(tok);
      return Response.json({ access_token: tok, refresh_token: `ref-${n}`, expires_in: 3600 });
    }
    if (url.pathname !== "/v1/mcp") return new Response("", { status: 404 });
    if (at.refuse.mcp) return no(at.refuse.mcp);
    if (!at.good.has((headers.get("authorization") ?? "").replace("Bearer ", ""))) return no(401);
    const m = JSON.parse(body) as { id?: number; method: string; params: { name: string; arguments: Record<string, unknown> } };
    if (m.method === "initialize") {
      const id = `sess-${++n}`;
      at.sessions.add(id);
      return Response.json({ jsonrpc: "2.0", id: m.id, result: {} }, { headers: { "mcp-session-id": id } });
    }
    if (!at.sessions.has(headers.get("mcp-session-id") ?? "")) return no(404);
    if (m.id === undefined) return new Response(null, { status: 202 });
    at.called.push({ tool: m.params.name, input: m.params.arguments });
    let result: unknown;
    try {
      result = { content: [{ type: "text", text: JSON.stringify(await answer(m.params.name, m.params.arguments)) }] };
    } catch (e) {
      result = { isError: true, content: [{ type: "text", text: (e as Error).message }] };
    }
    if (at.lose === m.params.name) throw new Error("socket hang up");
    const message = JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
    return at.sse
      ? new Response(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${message}\n\n`, { headers: { "content-type": "text/event-stream" } })
      : new Response(message, { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const file = join(mkdtempSync(join(tmpdir(), "dovre-jira-")), "jira-auth.json");
  const open = () => createAtlassianClient({ file, fetchFn, now });
  const client = open();
  /** Signs in as a browser would, holding Atlassian to the PKCE challenge it was shown. */
  const connect = async (c = client) => {
    const url = new URL(await c.connectUrl(BACK));
    challenge = url.searchParams.get("code_challenge")!;
    return { url, ok: await c.finish(url.searchParams.get("state")!, "the-code") };
  };
  return Object.assign(at, { client, file, open, connect });
}
