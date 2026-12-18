/**
 * Standardized dual-transport AppOps contract for Dovre-connected apps:
 *   1. Hosted: Cloudflare Workers service binding RPC (`health()`, `ops()`, optional `lookup(q)`).
 *   2. Local:  HTTP fallback (`GET /health`, `GET /ops`, optional `GET /lookup?q=...`) with Bearer auth.
 *
 * Every answer is sanitized, length-capped, and time-boxed. Nothing throws into callers.
 */
import { type Tone, within } from "dovre/pack.ts";

export type AppHealth = { tone: Tone; summary: string; at: number };
export type AppMetric = { label: string; value: string };
export type AppAlert = { id: string; tone: Tone; title: string; href?: string };
export type AppOpsSnapshot = { metrics: AppMetric[]; alerts: AppAlert[]; at: number };
export type AppLookupItem = { title: string; detail?: string; href?: string };

export type AppOpsBinding = {
  health?: () => Promise<unknown>;
  ops?: () => Promise<unknown>;
  lookup?: (q: string) => Promise<unknown>;
};

export type AppOpsResult =
  | { state: "ok"; transport: "binding" | "http"; at: number; health: AppHealth; ops: AppOpsSnapshot }
  | { state: "not-configured"; at: number }
  | { state: "error"; at: number; error: string };

export type AppOpsLookupResult =
  | { state: "ok"; transport: "binding" | "http"; items: AppLookupItem[] }
  | { state: "not-supported" }
  | { state: "error"; error: string };

export type AppOpsClientOptions = {
  binding?: AppOpsBinding;
  url?: string;
  token?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
};

const DEFAULT_TIMEOUT_MS = 5_000;
const TONES: readonly Tone[] = ["ok", "neutral", "accent", "warn", "bad"];

const clamp = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : v == null ? "" : String(v).trim().slice(0, max);

const toneOf = (v: unknown): Tone =>
  typeof v === "string" && (TONES as readonly string[]).includes(v) ? (v as Tone) : "neutral";

export function safeAppLink(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (s.startsWith("/") && !s.startsWith("//")) return s.slice(0, 300);
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? s.slice(0, 300) : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeHealth(raw: unknown, now = Date.now()): AppHealth | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const rawTone =
    r.tone ??
    (r.status === "ok" ? "ok" : r.status === "degraded" ? "warn" : r.status === "down" ? "bad" : r.status);
  return {
    tone: toneOf(rawTone),
    summary: clamp(r.summary ?? r.message ?? "", 200),
    at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : now,
  };
}

export function sanitizeOps(raw: unknown, now = Date.now()): AppOpsSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const metrics = Array.isArray(r.metrics)
    ? r.metrics
        .slice(0, 20)
        .map((m) => {
          const o = (m ?? {}) as Record<string, unknown>;
          return { label: clamp(o.label, 60), value: clamp(o.value, 120) };
        })
        .filter((m) => m.label)
    : [];
  const alerts = Array.isArray(r.alerts)
    ? r.alerts
        .slice(0, 20)
        .map((a, i) => {
          const o = (a ?? {}) as Record<string, unknown>;
          const href = safeAppLink(o.href);
          return {
            id: clamp(o.id, 64) || String(i),
            tone: toneOf(o.tone),
            title: clamp(o.title, 200),
            ...(href ? { href } : {}),
          };
        })
        .filter((a) => a.title)
    : [];
  return { metrics, alerts, at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : now };
}

export function sanitizeLookup(raw: unknown): AppLookupItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [];
  return list
    .slice(0, 20)
    .map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      const detail = clamp(o.detail, 200);
      const href = safeAppLink(o.href);
      return { title: clamp(o.title, 200), ...(detail ? { detail } : {}), ...(href ? { href } : {}) };
    })
    .filter((i) => i.title);
}

function cleanBaseUrl(raw: string | undefined): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return s.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

async function fetchJson(base: string, path: string, token: string | undefined, timeoutMs: number, fetchFn: typeof fetch): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetchFn(`${base}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function readAppOps(opts: AppOpsClientOptions): Promise<AppOpsResult> {
  const now = opts.now?.() ?? Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const b = opts.binding;
  if (b && (typeof b.health === "function" || typeof b.ops === "function")) {
    const h = b.health ? await within(timeoutMs, () => b.health!()) : { ok: true as const, value: { tone: "ok", summary: "" } };
    const o = b.ops ? await within(timeoutMs, () => b.ops!()) : { ok: true as const, value: { metrics: [], alerts: [] } };
    if (!h.ok) return { state: "error", at: now, error: h.why };
    if (!o.ok) return { state: "error", at: now, error: o.why };
    const health = sanitizeHealth(h.value, now);
    const ops = sanitizeOps(o.value, now);
    if (!health || !ops) return { state: "error", at: now, error: "Invalid AppOps response" };
    return { state: "ok", transport: "binding", at: now, health, ops };
  }
  const base = cleanBaseUrl(opts.url);
  if (!base) return { state: "not-configured", at: now };
  const fetchFn = opts.fetchFn ?? fetch;
  const token = opts.token?.trim() || undefined;
  const r = await within(timeoutMs, async () => {
    const [h, o] = await Promise.all([
      fetchJson(base, "/health", token, timeoutMs, fetchFn),
      fetchJson(base, "/ops", token, timeoutMs, fetchFn),
    ]);
    return { h, o };
  });
  if (!r.ok) return { state: "error", at: now, error: r.why };
  const health = sanitizeHealth(r.value.h, now);
  const ops = sanitizeOps(r.value.o, now);
  if (!health || !ops) return { state: "error", at: now, error: "Invalid AppOps response" };
  return { state: "ok", transport: "http", at: now, health, ops };
}

export async function lookupAppOps(query: string, opts: AppOpsClientOptions): Promise<AppOpsLookupResult> {
  const q = clamp(query, 120);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!q) return { state: "ok", transport: opts.binding ? "binding" : "http", items: [] };
  const b = opts.binding;
  if (b) {
    if (typeof b.lookup !== "function") return { state: "not-supported" };
    const r = await within(timeoutMs, () => b.lookup!(q));
    if (!r.ok) return { state: "error", error: r.why };
    return { state: "ok", transport: "binding", items: sanitizeLookup(r.value) };
  }
  const base = cleanBaseUrl(opts.url);
  if (!base) return { state: "not-supported" };
  const fetchFn = opts.fetchFn ?? fetch;
  const token = opts.token?.trim() || undefined;
  const r = await within(timeoutMs, () => fetchJson(base, `/lookup?q=${encodeURIComponent(q)}`, token, timeoutMs, fetchFn));
  if (!r.ok) return { state: "error", error: r.why };
  return { state: "ok", transport: "http", items: sanitizeLookup(r.value) };
}

/** Starter Cloudflare Worker `Ops` RPC entrypoint + local HTTP handler for a target app repo. */
export function renderAppOpsEntrypoint(id: string, name: string): string {
  return `/**
 * ${name} AppOps entrypoint for Dovre (dual transport):
 *   - Hosted: export \`Ops\` from your Worker main module and bind it as a service binding.
 *   - Local:  mount \`handleOpsRequest\` on \`/_dovre/*\` behind a local token if not using bindings.
 *
 * Contract: health(), ops(), and optional lookup(query). Keep reads cheap and free of PII/secrets.
 */
export type AppHealth = { tone: "ok" | "warn" | "bad" | "neutral"; summary: string; at: number };
export type AppOpsSnapshot = {
  metrics: { label: string; value: string }[];
  alerts: { id: string; tone: "ok" | "warn" | "bad" | "neutral"; title: string; href?: string }[];
  at: number;
};

export function health(): AppHealth {
  return { tone: "ok", summary: "${name} ready", at: Date.now() };
}

export function ops(): AppOpsSnapshot {
  return { metrics: [], alerts: [], at: Date.now() };
}

/** Optional lookup hook for agents/search. Return only non-sensitive summaries. */
export function lookup(_query: string): { title: string; detail?: string; href?: string }[] {
  return [];
}

/** Optional HTTP handler for local fallback (GET /_dovre/health, /_dovre/ops, /_dovre/lookup?q=...). */
export function handleOpsRequest(req: Request, expectedToken?: string): Response | null {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/_dovre/")) return null;
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (expectedToken && req.headers.get("authorization") !== \`Bearer \${expectedToken}\`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const sub = url.pathname.slice("/_dovre".length);
  if (sub === "/health") return Response.json(health());
  if (sub === "/ops") return Response.json(ops());
  if (sub === "/lookup") return Response.json(lookup(url.searchParams.get("q") ?? ""));
  return new Response("Not found", { status: 404 });
}

/**
 * Cloudflare Workers RPC entrypoint (uncomment when \`cloudflare:workers\` is available):
 *
 * import { WorkerEntrypoint } from "cloudflare:workers";
 * export class Ops extends WorkerEntrypoint {
 *   async health() { return health(); }
 *   async ops() { return ops(); }
 *   async lookup(query: string) { return lookup(query); }
 * }
 */
export const APP_ID = ${JSON.stringify(id)};
`;
}
