/**
 * Day-0 Project Launchpad (`new` + `adopt` modes):
 *   - `new`: scaffolds a brand-new app repo (`peak.yaml`, `AGENTS.md`, `CLAUDE.md`, `docs/ARCHITECTURE.md`, `src/ops.ts`)
 *            plus the matching instance pack (`packs/<id>/...`) wired to dual-transport AppOps.
 *   - `adopt`: inspects an existing repo (`wrangler.jsonc`/`wrangler.toml`, `package.json`, existing docs) and
 *              generates only missing files — never overwriting existing files.
 *
 * File writes are explicit and dry-run-safe; never commits to `main`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderAppOpsEntrypoint } from "./appops.ts";

export type LaunchpadMode = "new" | "adopt";

export type RepoInspection = {
  exists: boolean;
  hasPeak: boolean;
  hasAgents: boolean;
  hasClaude: boolean;
  hasArchitecture: boolean;
  hasOps: boolean;
  worker?: string;
  databases: string[];
  buckets: string[];
  url?: string;
  description?: string;
};

export type LaunchpadOptions = {
  mode: LaunchpadMode;
  id: string;
  name?: string;
  description?: string;
  domain?: string;
  owner?: string;
  tier?: "active" | "maintained" | "frozen" | "scratch";
  url?: string;
  repoDir?: string;
  instanceDir?: string;
  worker?: string;
  databases?: string[];
  buckets?: string[];
  existing?: Partial<RepoInspection>;
};

export type LaunchpadPlan = {
  mode: LaunchpadMode;
  id: string;
  name: string;
  branch: string;
  repoFiles: Record<string, string>;
  instanceFiles: Record<string, string>;
  skipped: string[];
  snippets: {
    packsTs: string;
    wranglerBinding: string;
  };
};

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const DOMAIN = /^[a-z][a-z0-9-]*$/;

const camel = (id: string) => id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const title = (id: string) => id.split("-").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
const envKey = (id: string) => id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
const ownerHandle = (raw: string | undefined) => {
  const s = (raw ?? "@owner").trim();
  if (!s) return "@owner";
  return s.startsWith("@") ? s : `@${s}`;
};

function stripJsonComments(text: string): string {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseWrangler(dir: string): Pick<RepoInspection, "worker" | "databases" | "buckets" | "url"> {
  const out: Pick<RepoInspection, "worker" | "databases" | "buckets" | "url"> = { databases: [], buckets: [] };
  const jsonc = join(dir, "wrangler.jsonc");
  const json = join(dir, "wrangler.json");
  const toml = join(dir, "wrangler.toml");

  const jsonPath = existsSync(jsonc) ? jsonc : existsSync(json) ? json : undefined;
  if (jsonPath) {
    try {
      const cfg = JSON.parse(stripJsonComments(readFileSync(jsonPath, "utf8"))) as Record<string, unknown>;
      if (typeof cfg.name === "string" && cfg.name.trim()) out.worker = cfg.name.trim();
      if (Array.isArray(cfg.d1_databases)) {
        out.databases = cfg.d1_databases
          .map((d) => (d as { database_name?: unknown })?.database_name)
          .filter((v): v is string => typeof v === "string" && !!v.trim());
      }
      if (Array.isArray(cfg.r2_buckets)) {
        out.buckets = cfg.r2_buckets
          .map((b) => (b as { bucket_name?: unknown })?.bucket_name)
          .filter((v): v is string => typeof v === "string" && !!v.trim());
      }
      if (Array.isArray(cfg.routes)) {
        const first = cfg.routes.find((r) => typeof r === "string" || typeof (r as { pattern?: unknown })?.pattern === "string");
        const pat = typeof first === "string" ? first : (first as { pattern?: string } | undefined)?.pattern;
        const host = pat?.replace(/\/.*$/, "").trim();
        if (host && !host.includes("*")) out.url = `https://${host}`;
      }
    } catch {
      // Malformed config: adopt still succeeds with manual defaults.
    }
    return out;
  }

  if (existsSync(toml)) {
    const raw = readFileSync(toml, "utf8");
    const nameMatch = raw.match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (nameMatch?.[1]) out.worker = nameMatch[1];
    out.databases = [...raw.matchAll(/^\s*database_name\s*=\s*"([^"]+)"/gm)].map((m) => m[1]!);
    out.buckets = [...raw.matchAll(/^\s*bucket_name\s*=\s*"([^"]+)"/gm)].map((m) => m[1]!);
    const routeMatch = raw.match(/^\s*pattern\s*=\s*"([^"*]+)"/m);
    if (routeMatch?.[1]) out.url = `https://${routeMatch[1].replace(/\/.*$/, "")}`;
  }
  return out;
}

export function inspectRepo(dir: string): RepoInspection {
  if (!existsSync(dir)) {
    return { exists: false, hasPeak: false, hasAgents: false, hasClaude: false, hasArchitecture: false, hasOps: false, databases: [], buckets: [] };
  }
  const wrangler = parseWrangler(dir);
  let description: string | undefined;
  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { description?: unknown };
      if (typeof pkg.description === "string" && pkg.description.trim()) description = pkg.description.trim();
    } catch {
      // ignore invalid package.json
    }
  }
  return {
    exists: true,
    hasPeak: existsSync(join(dir, "peak.yaml")) || existsSync(join(dir, "peak.yml")),
    hasAgents: existsSync(join(dir, "AGENTS.md")),
    hasClaude: existsSync(join(dir, "CLAUDE.md")),
    hasArchitecture: existsSync(join(dir, "docs", "ARCHITECTURE.md")) || existsSync(join(dir, "ARCHITECTURE.md")),
    hasOps: existsSync(join(dir, "src", "ops.ts")) || existsSync(join(dir, "server", "src", "ops.ts")),
    ...wrangler,
    ...(description ? { description } : {}),
  };
}

function renderPeakYaml(o: { name: string; description: string; url?: string; tier: string; domain?: string; owner: string; worker?: string; databases: string[]; buckets: string[] }): string {
  const lines = [
    "# yaml-language-server: $schema=https://raw.githubusercontent.com/bergaaberg/peak/main/peak.schema.json",
    `name: ${o.name}`,
    `description: ${o.description}`,
  ];
  if (o.url) lines.push(`url: ${o.url}`);
  lines.push(`tier: ${o.tier}`);
  if (o.domain) lines.push(`domain: ${o.domain}`);
  lines.push(`owner: ${JSON.stringify(o.owner)}`);
  if (o.worker || o.databases.length || o.buckets.length) {
    lines.push("provider: cloudflare");
  }
  lines.push(
    "components:",
    "  - name: app",
    "    owns: [src/]",
    "    rules: CLAUDE.md",
    "docs:",
    "  architecture: docs/ARCHITECTURE.md",
    "  rules: CLAUDE.md",
  );
  if (o.worker || o.databases.length || o.buckets.length) {
    lines.push("runs:");
    if (o.worker) lines.push(`  workers: [${o.worker}]`);
    if (o.databases.length) lines.push(`  databases: [${o.databases.join(", ")}]`);
    if (o.buckets.length) lines.push(`  buckets: [${o.buckets.join(", ")}]`);
  }
  return `${lines.join("\n")}\n`;
}

function renderInstancePack(id: string, name: string): Record<string, string> {
  const c = camel(id);
  const C = c[0]!.toUpperCase() + c.slice(1);
  const b = envKey(id);
  const n = JSON.stringify(name);
  return {
    [`packs/${id}/index.ts`]: `/**
 * ${name}: generated by Launchpad (dual-transport AppOps: service binding \`${b}\` or \`${b}_URL\`).
 */
import type { LookupKind, Pack, PackContext, PackNeed, PackOrient, PackTool } from "dovre/pack.ts";
import { type Kept, lookupApp, readAppOps } from "./data.ts";
import { ${c}Card, ${c}DossierSlot, ${c}Page } from "./view.ts";

const matchesRepo = (repo: string) => {
  const short = repo.replace(/^.*\\//, "").toLowerCase();
  return short === ${JSON.stringify(id)} || short === ${JSON.stringify(name.toLowerCase())};
};

const statusLines = (k: Kept | undefined): string[] => {
  if (!k) return [${n} + ": not read yet."];
  if (k.state === "not-configured") return [${n} + ": bind ${b} or set ${b}_URL."];
  if (k.state === "error") return [${n} + ": error — " + k.error];
  const out = [${n} + " (" + k.health.tone + "): " + (k.health.summary || "ok")];
  for (const m of k.ops.metrics.slice(0, 6)) out.push("  " + m.label + ": " + m.value);
  for (const a of k.ops.alerts.slice(0, 5)) out.push("  [" + a.tone + "] " + a.title);
  return out;
};

export function create${C}Pack(opts: { fetchFn?: typeof fetch } = {}): Pack {
  let state: Kept | undefined;
  let lastCtx: PackContext | undefined;

  return {
    manifest: {
      api: "2.11",
      version: "0.1.0",
      id: ${JSON.stringify(id)},
      name: ${n},
      description: "Live health, metrics, and alerts for ${name} via AppOps.",
      domain: "personal",
      execution: "any",
      bindings: [${JSON.stringify(b)}],
      uses: ["topo"],
      settings: [
        { key: "${b}_URL", label: "Local AppOps HTTP URL (fallback when ${b} is unbound)" },
        { key: "${b}_TOKEN", label: "Optional Bearer token for ${b}_URL", secret: true },
      ],
      everyMs: 5 * 60_000,
    },
    init(ctx) { lastCtx = ctx; },
    async refresh(ctx) {
      lastCtx = ctx;
      state = await readAppOps(ctx, { fetchFn: opts.fetchFn });
      ctx.publish([${JSON.stringify(id)}]);
    },
    nav: () => [{ href: "/${id}", title: ${n}, icon: "layers", group: "Ops" }],
    pages: () => [{ title: ${n}, href: "/${id}", icon: "▦", about: "Live status and ops for ${name}", also: [] }],
    routes(app, ctx) {
      app.get("/${id}", (c) => ctx.page(c, { title: ${n}, body: ${c}Page(state) }));
    },
    today: () => (state ? [{ id: "now", render: ${c}Card(state) }] : []),
    needs(): PackNeed[] {
      if (!state || state.state !== "ok") return [];
      const out: PackNeed[] = [];
      if (state.health.tone === "bad" || state.health.tone === "warn") {
        out.push({ key: "${id}-health-" + state.health.tone, title: ${n} + ": " + (state.health.summary || "degraded"), href: "/${id}", tone: state.health.tone, rank: state.health.tone === "bad" ? 1 : 2, at: state.at, label: ${n} });
      }
      for (const a of state.ops.alerts.slice(0, 5)) {
        out.push({ key: "${id}-alert-" + a.id, title: (${n} + ": " + a.title).slice(0, 200), href: a.href || "/${id}", tone: a.tone, rank: a.tone === "bad" ? 1 : 2, at: state.at, label: ${n} });
      }
      return out;
    },
    bino: () => (state?.state === "ok" ? ${n} + " (" + state.health.tone + ")" + (state.health.summary ? ": " + state.health.summary : "") : ""),
    orient: (): PackOrient => ({
      brief: (repo) => (matchesRepo(repo) ? statusLines(state).join("\\n") : undefined),
      next: ({ repo }) => (repo && matchesRepo(repo) && state?.state === "ok" ? state.ops.alerts.map((a) => "[" + a.tone + "] " + a.title) : []),
    }),
    lookups: (ctx): LookupKind[] => [
      { kind: "status", when: "Live health and ops summary for ${name}.", fields: [], run: () => statusLines(state).join("\\n") },
      {
        kind: "lookup",
        when: "Look up a record in ${name} via AppOps.lookup(q).",
        fields: [{ name: "q", about: "Search term or id", required: true, max: 120 }],
        run: async (args) => {
          const r = await lookupApp(lastCtx ?? ctx, args.q ?? "", { fetchFn: opts.fetchFn });
          if (r.state === "not-supported") return "${name} does not expose lookup().";
          if (r.state === "error") return "Lookup failed: " + r.error;
          return r.items.length ? r.items.map((i) => i.title).join("\\n") : "No matches.";
        },
      },
    ],
    tools: (): PackTool[] => [
      {
        name: "status",
        readOnly: true,
        description: "Read-only AppOps health, metrics, and alerts for ${name}.",
        input: { type: "object", properties: {} },
        run: () => ({ text: statusLines(state).join("\\n") }),
      },
    ],
    slots: () => ({
      "topo/app-status": (arg) => ${c}DossierSlot(state, arg as { repo?: string; full?: string; name?: string }),
    }),
  };
}

export const ${c}Pack: Pack = create${C}Pack();
`,
    [`packs/${id}/data.ts`]: `/** Dual-transport AppOps reader for ${name} (Cloudflare service binding \`${b}\` or HTTP \`${b}_URL\`). */
import { type PackContext, type Tone, within } from "dovre/pack.ts";

export type AppOpsBinding = {
  health?: () => Promise<unknown>;
  ops?: () => Promise<unknown>;
  lookup?: (q: string) => Promise<unknown>;
};

export type Kept =
  | { state: "ok"; transport: "binding" | "http"; at: number; health: { tone: Tone; summary: string }; ops: { metrics: { label: string; value: string }[]; alerts: { id: string; tone: Tone; title: string; href?: string }[] } }
  | { state: "not-configured"; at: number }
  | { state: "error"; at: number; error: string };

const TONES: readonly Tone[] = ["ok", "neutral", "accent", "warn", "bad"];
const toneOf = (v: unknown): Tone => (typeof v === "string" && (TONES as readonly string[]).includes(v) ? (v as Tone) : "neutral");
const clamp = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : v == null ? "" : String(v).trim().slice(0, max));
const safeLink = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (s.startsWith("/") && !s.startsWith("//")) return s.slice(0, 300);
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? s.slice(0, 300) : undefined;
  } catch {
    return undefined;
  }
};

function clean(h: unknown, o: unknown, transport: "binding" | "http", at: number): Kept {
  if (!h || typeof h !== "object" || !o || typeof o !== "object") return { state: "error", at, error: "Invalid AppOps response" };
  const hr = h as Record<string, unknown>;
  const or = o as Record<string, unknown>;
  return {
    state: "ok",
    transport,
    at,
    health: { tone: toneOf(hr.tone), summary: clamp(hr.summary, 200) },
    ops: {
      metrics: Array.isArray(or.metrics) ? or.metrics.slice(0, 20).map((m) => ({ label: clamp((m as { label?: unknown })?.label, 60), value: clamp((m as { value?: unknown })?.value, 120) })).filter((m) => m.label) : [],
      alerts: Array.isArray(or.alerts) ? or.alerts.slice(0, 20).map((a, i) => {
        const ao = (a ?? {}) as Record<string, unknown>;
        const href = safeLink(ao.href);
        return { id: clamp(ao.id, 64) || String(i), tone: toneOf(ao.tone), title: clamp(ao.title, 200), ...(href ? { href } : {}) };
      }).filter((a) => a.title) : [],
    },
  };
}

export async function readAppOps(ctx: PackContext, opts: { fetchFn?: typeof fetch; now?: number } = {}): Promise<Kept> {
  const at = opts.now ?? Date.now();
  const binding = ctx.bindings.${b} as AppOpsBinding | undefined;
  if (binding && (typeof binding.health === "function" || typeof binding.ops === "function")) {
    const h = binding.health ? await within(5_000, () => binding.health!()) : { ok: true as const, value: { tone: "ok", summary: "" } };
    const o = binding.ops ? await within(5_000, () => binding.ops!()) : { ok: true as const, value: { metrics: [], alerts: [] } };
    if (!h.ok) return { state: "error", at, error: h.why };
    if (!o.ok) return { state: "error", at, error: o.why };
    return clean(h.value, o.value, "binding", at);
  }
  const base = ctx.env.${b}_URL?.trim().replace(/\\/+$/, "");
  if (!base) return { state: "not-configured", at };
  const fetchFn = opts.fetchFn ?? fetch;
  const headers: Record<string, string> = { accept: "application/json" };
  if (ctx.env.${b}_TOKEN?.trim()) headers.authorization = "Bearer " + ctx.env.${b}_TOKEN.trim();
  const r = await within(5_000, async () => {
    const [hr, or] = await Promise.all([fetchFn(base + "/health", { headers }), fetchFn(base + "/ops", { headers })]);
    if (!hr.ok || !or.ok) throw new Error("HTTP " + (!hr.ok ? hr.status : or.status));
    return { h: await hr.json(), o: await or.json() };
  });
  return r.ok ? clean(r.value.h, r.value.o, "http", at) : { state: "error", at, error: r.why };
}

export async function lookupApp(ctx: PackContext, query: string, opts: { fetchFn?: typeof fetch } = {}): Promise<{ state: "ok"; items: { title: string }[] } | { state: "not-supported" } | { state: "error"; error: string }> {
  const q = clamp(query, 120);
  if (!q) return { state: "ok", items: [] };
  const binding = ctx.bindings.${b} as AppOpsBinding | undefined;
  if (binding) {
    if (typeof binding.lookup !== "function") return { state: "not-supported" };
    const r = await within(5_000, () => binding.lookup!(q));
    if (!r.ok) return { state: "error", error: r.why };
    return { state: "ok", items: Array.isArray(r.value) ? r.value.slice(0, 20).map((i) => ({ title: clamp((i as { title?: unknown })?.title, 200) })).filter((i) => i.title) : [] };
  }
  const base = ctx.env.${b}_URL?.trim().replace(/\\/+$/, "");
  if (!base) return { state: "not-supported" };
  const fetchFn = opts.fetchFn ?? fetch;
  const r = await within(5_000, async () => {
    const res = await fetchFn(base + "/lookup?q=" + encodeURIComponent(q));
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  });
  if (!r.ok) return { state: "error", error: r.why };
  return { state: "ok", items: Array.isArray(r.value) ? r.value.slice(0, 20).map((i) => ({ title: clamp((i as { title?: unknown })?.title, 200) })).filter((i) => i.title) : [] };
}
`,
    [`packs/${id}/view.ts`]: `/** ${name}'s page, Today card, and App Dossier slot. */
import { Card, Dot, Empty, type Html, html, Item, KeyValues, List, Notice, PageHeader, Panel, Pill, safeUrl } from "dovre/pack.ts";
import type { Kept } from "./data.ts";

const norm = (s: string) => s.replace(/^.*\\//, "").trim().toLowerCase();

export function ${c}Page(k: Kept | undefined): Html {
  const body = !k
    ? Empty({ title: "Not read yet" })
    : k.state === "not-configured"
      ? Notice({ tone: "neutral", children: "Bind ${b} or set ${b}_URL." })
      : k.state === "error"
        ? Notice({ tone: "warn", children: "AppOps unavailable: " + k.error })
        : html\`\${Panel({ title: "Health", children: html\`<p>\${Dot({ tone: k.health.tone })} \${k.health.summary || k.health.tone}</p>\` })}
          \${k.ops.metrics.length ? Panel({ title: "Metrics", children: KeyValues(k.ops.metrics.map((m): [string, string] => [m.label, m.value])) }) : ""}
          \${k.ops.alerts.length ? Panel({ title: "Alerts", flush: true, children: List(k.ops.alerts.map((a) => Item({ lead: Pill({ tone: a.tone, children: a.tone }), title: a.title, href: a.href ? safeUrl(a.href) : undefined }))) }) : ""}\`;
  return html\`\${PageHeader({ title: ${n} })}<div data-live id="${id}">\${body}</div>\`;
}

export const ${c}Card = (k: Kept): Html =>
  Card({ id: "${id}-now", title: ${n}, children: k.state === "ok" ? html\`<p>\${Dot({ tone: k.health.tone })} \${k.health.summary || k.health.tone}</p>\` : html\`<p class="t2">AppOps unavailable</p>\` });

export function ${c}DossierSlot(k: Kept | undefined, arg: { repo?: string; full?: string; name?: string }): Html | "" {
  if (!k || k.state !== "ok") return "";
  const keys = [arg.repo, arg.full, arg.name].filter((v): v is string => !!v).map(norm);
  if (!keys.includes(${JSON.stringify(id)}) && !keys.includes(${JSON.stringify(name.toLowerCase())})) return "";
  return html\`<div class="item"><div class="lead">\${Dot({ tone: k.health.tone })}</div><div class="main"><div class="title"><a href="/${id}">${name}: \${k.health.tone}</a></div></div></div>\`;
}
`,
    [`packs/${id}/test/${id}.test.ts`]: `import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { assertApi, assertFragment, assertScoped, testContext } from "${"dovre"}/${"pack-testing.ts"}";
import { create${C}Pack } from "../index.ts";
import { ${c}Card, ${c}DossierSlot, ${c}Page } from "../view.ts";

const H = \`<script>alert(1)</script><img src=x onerror=alert(1)>\`;

test("${id}: contract and hostile-input escaping", () => {
  const pack = create${C}Pack();
  assertApi(pack, join(import.meta.dirname, ".."));
  assertScoped(pack);
  const k = { state: "ok" as const, transport: "binding" as const, at: 0, health: { tone: "warn" as const, summary: H }, ops: { metrics: [{ label: H, value: H }], alerts: [{ id: "1", tone: "bad" as const, title: H, href: "javascript:alert(1)" }] } };
  for (const s of [String(${c}Page(k)), String(${c}Card(k)), String(${c}DossierSlot(k, { repo: ${JSON.stringify(id)} }))]) {
    assert.ok(!s.includes("<script>") && !s.includes("<img") && !s.includes('href="javascript:'));
  }
  assertFragment("page", String(${c}Page(k)));
});

test("${id}: refresh populates needs, orient, and dossier slot", async () => {
  const pack = create${C}Pack();
  const ctx = testContext({ bindings: { ${b}: { health: async () => ({ tone: "warn", summary: "slow" }), ops: async () => ({ metrics: [{ label: "Users", value: "7" }], alerts: [] }) } } });
  await pack.refresh!(ctx);
  assert.ok((pack.needs?.(ctx) ?? []).length >= 1);
  assert.match(pack.orient?.(ctx).brief?.(${JSON.stringify(id)}) ?? "", /Users: 7/);
});
`,
  };
}

export function planLaunchpad(opts: LaunchpadOptions): LaunchpadPlan {
  if (!ID.test(opts.id)) throw new Error(`"${opts.id}" isn't a valid id (lowercase letters, digits, dashes, starting with a letter).`);
  if (opts.domain && !DOMAIN.test(opts.domain)) throw new Error(`"${opts.domain}" isn't a valid domain slug.`);

  const found = opts.repoDir ? inspectRepo(opts.repoDir) : undefined;
  const info: Partial<RepoInspection> = { ...found, ...opts.existing };

  const name = opts.name?.trim() || title(opts.id);
  const description = opts.description?.trim() || info.description || `${name} service.`;
  const owner = ownerHandle(opts.owner);
  const tier = opts.tier ?? "active";
  const worker = opts.worker ?? info.worker ?? (opts.mode === "new" ? opts.id : undefined);
  const databases = opts.databases ?? info.databases ?? [];
  const buckets = opts.buckets ?? info.buckets ?? [];
  const url = opts.url ?? info.url;
  const b = envKey(opts.id);
  const c = camel(opts.id);

  const candidates: Record<string, string> = {
    "peak.yaml": renderPeakYaml({ name, description, url, tier, domain: opts.domain, owner, worker, databases, buckets }),
    "AGENTS.md": `# Agent instructions\n\n1. Read \`peak.yaml\` and \`docs/ARCHITECTURE.md\` before your first edit.\n2. Follow rules in \`CLAUDE.md\`. Never commit to \`main\` or deploy without explicit approval.\n`,
    "CLAUDE.md": `# ${name}\n\n${description}\n\n- Start from \`peak.yaml\` for components, docs, and runtime resources.\n- Keep \`src/ops.ts\` read-only and free of PII/secrets.\n`,
    "docs/ARCHITECTURE.md": `# ${name} Architecture\n\n${description}\n\n## Runtime\n${worker ? `- Worker: \`${worker}\`\n` : "- Runtime: TBD\n"}${databases.length ? `- Databases: ${databases.map((d) => `\`${d}\``).join(", ")}\n` : ""}${buckets.length ? `- Buckets: ${buckets.map((k) => `\`${k}\``).join(", ")}\n` : ""}\n## Observability\n- Exposes the Dovre AppOps contract (\`src/ops.ts\`: \`health()\`, \`ops()\`, optional \`lookup()\`).\n`,
    "src/ops.ts": renderAppOpsEntrypoint(opts.id, name),
  };

  const repoFiles: Record<string, string> = {};
  const skipped: string[] = [];
  const skipCheck: Record<string, boolean | undefined> = {
    "peak.yaml": info.hasPeak,
    "AGENTS.md": info.hasAgents,
    "CLAUDE.md": info.hasClaude,
    "docs/ARCHITECTURE.md": info.hasArchitecture,
    "src/ops.ts": info.hasOps,
  };

  for (const [path, content] of Object.entries(candidates)) {
    if (opts.mode === "adopt" && skipCheck[path]) skipped.push(path);
    else repoFiles[path] = content;
  }

  return {
    mode: opts.mode,
    id: opts.id,
    name,
    branch: opts.mode === "new" ? `feat/launchpad-${opts.id}` : `chore/adopt-${opts.id}-dovre`,
    repoFiles,
    instanceFiles: renderInstancePack(opts.id, name),
    skipped,
    snippets: {
      packsTs: `import { ${c}Pack } from "./packs/${opts.id}/index.ts";\n// Add ${c}Pack to the exported packs array.`,
      wranglerBinding: JSON.stringify({ binding: b, service: worker ?? opts.id, entrypoint: "Ops" }),
    },
  };
}

/** Write only non-existing files under `baseDir`; refuses overwriting or escaping `baseDir`. */
export function writeMissingFiles(baseDir: string, files: Record<string, string>): { wrote: string[]; skipped: string[] } {
  const root = resolve(baseDir);
  const wrote: string[] = [];
  const skipped: string[] = [];
  for (const [rel, body] of Object.entries(files)) {
    const target = resolve(root, rel);
    if (!target.startsWith(`${root}/`)) throw new Error(`Refusing path outside ${root}: ${rel}`);
    if (existsSync(target)) {
      skipped.push(rel);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body, { flag: "wx" });
    wrote.push(rel);
  }
  return { wrote, skipped };
}
