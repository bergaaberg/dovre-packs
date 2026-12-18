import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertApi, assertFragment, assertScoped } from "dovre/pack-testing.ts";
import {
  createLaunchpadPack,
  inspectRepo,
  lookupAppOps,
  planLaunchpad,
  readAppOps,
  renderAppOpsEntrypoint,
  sanitizeHealth,
  sanitizeLookup,
  sanitizeOps,
  writeMissingFiles,
} from "../index.ts";
import { launchpadPage } from "../view.ts";

const H = `<script>alert(1)</script><img src=x onerror=alert(1)>`;

test("launchpad: manifest, api floor, and scoped styles", () => {
  const pack = createLaunchpadPack();
  assert.equal(pack.manifest.id, "launchpad");
  assertApi(pack, join(import.meta.dirname, ".."));
  assertScoped(pack);
});

test("launchpad: AppOps sanitization clamps strings, maps statuses, and rejects javascript: links", () => {
  assert.deepEqual(sanitizeHealth({ status: "degraded", summary: "slow", at: 10 }), { tone: "warn", summary: "slow", at: 10 });
  assert.equal(sanitizeHealth(null), null);
  const ops = sanitizeOps({
    metrics: [{ label: "Users", value: 42 }, { label: "", value: "drop" }],
    alerts: [{ id: "a", tone: "bad", title: "Down", href: "javascript:alert(1)" }, { id: "b", tone: "warn", title: "Slow", href: "https://example.com/ops" }],
    at: 20,
  });
  assert.equal(ops?.metrics.length, 1);
  assert.equal(ops?.metrics[0]?.value, "42");
  assert.equal(ops?.alerts[0]?.href, undefined);
  assert.equal(ops?.alerts[1]?.href, "https://example.com/ops");
  assert.deepEqual(sanitizeLookup([{ title: "Hit", href: "javascript:x" }]), [{ title: "Hit" }]);
});

test("launchpad: readAppOps and lookupAppOps work over service binding and HTTP fallback", async () => {
  const rpc = await readAppOps({
    binding: {
      health: async () => ({ tone: "ok", summary: "all good" }),
      ops: async () => ({ metrics: [{ label: "Req/m", value: "120" }], alerts: [] }),
    },
  });
  assert.equal(rpc.state, "ok");
  if (rpc.state === "ok") {
    assert.equal(rpc.transport, "binding");
    assert.equal(rpc.ops.metrics[0]?.value, "120");
  }

  const rpcLookup = await lookupAppOps("abc", {
    binding: { lookup: async (q) => [{ title: `Row ${q}` }] },
  });
  assert.equal(rpcLookup.state, "ok");
  if (rpcLookup.state === "ok") assert.equal(rpcLookup.items[0]?.title, "Row abc");

  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (url, init) => {
    calls.push(`${url}|${new Headers(init?.headers).get("authorization") ?? ""}`);
    const p = new URL(String(url)).pathname;
    if (p === "/_dovre/health") return Response.json({ status: "ok", summary: "http ok" });
    if (p === "/_dovre/ops") return Response.json({ metrics: [{ label: "Jobs", value: "2" }], alerts: [] });
    if (p === "/_dovre/lookup") return Response.json([{ title: "HTTP Hit" }]);
    return new Response(null, { status: 404 });
  };

  const http = await readAppOps({ url: "https://app.example/_dovre/", token: "tok", fetchFn: fakeFetch });
  assert.equal(http.state, "ok");
  if (http.state === "ok") {
    assert.equal(http.transport, "http");
    assert.equal(http.health.summary, "http ok");
  }
  assert.ok(calls.some((c) => c.endsWith("|Bearer tok")));

  const httpLookup = await lookupAppOps("q1", { url: "https://app.example/_dovre", token: "tok", fetchFn: fakeFetch });
  assert.equal(httpLookup.state, "ok");
  if (httpLookup.state === "ok") assert.equal(httpLookup.items[0]?.title, "HTTP Hit");

  const empty = await readAppOps({});
  assert.equal(empty.state, "not-configured");
  assert.match(renderAppOpsEntrypoint("demo", "Demo"), /handleOpsRequest/);
});

test("launchpad: new mode scaffolds repo + instance pack; adopt mode extracts wrangler.jsonc and skips existing", () => {
  const fresh = planLaunchpad({ mode: "new", id: "quill", domain: "publishing", owner: "bergaaberg", url: "https://quill.example" });
  assert.equal(fresh.branch, "feat/launchpad-quill");
  assert.ok(fresh.repoFiles["peak.yaml"]?.includes("domain: publishing"));
  assert.ok(fresh.repoFiles["peak.yaml"]?.includes('owner: "@bergaaberg"'));
  assert.ok(fresh.repoFiles["src/ops.ts"]);
  assert.ok(fresh.instanceFiles["packs/quill/index.ts"]);
  assert.match(fresh.snippets.wranglerBinding, /"QUILL"/);

  const repoDir = mkdtempSync(join(tmpdir(), "launchpad-adopt-"));
  writeFileSync(
    join(repoDir, "wrangler.jsonc"),
    `// comment\n{ "name": "quill-api", "d1_databases": [{ "database_name": "quill-db" }], "r2_buckets": [{ "bucket_name": "quill-media" }], "routes": [{ "pattern": "quill.example/*", "custom_domain": true }], }`,
  );
  writeFileSync(join(repoDir, "AGENTS.md"), "# Existing agents\n");
  writeFileSync(join(repoDir, "package.json"), JSON.stringify({ description: "Quill publishing API" }));

  const inspected = inspectRepo(repoDir);
  assert.equal(inspected.worker, "quill-api");
  assert.deepEqual(inspected.databases, ["quill-db"]);
  assert.deepEqual(inspected.buckets, ["quill-media"]);
  assert.equal(inspected.url, "https://quill.example");
  assert.equal(inspected.hasAgents, true);

  const adopted = planLaunchpad({ mode: "adopt", id: "quill", repoDir, owner: "@bergaaberg" });
  assert.deepEqual(adopted.skipped, ["AGENTS.md"]);
  assert.equal(adopted.repoFiles["AGENTS.md"], undefined);
  assert.ok(adopted.repoFiles["peak.yaml"]?.includes("workers: [quill-api]"));
  assert.ok(adopted.repoFiles["peak.yaml"]?.includes("databases: [quill-db]"));
  assert.ok(adopted.repoFiles["peak.yaml"]?.includes("buckets: [quill-media]"));

  const wrote = writeMissingFiles(repoDir, { ...adopted.repoFiles, "AGENTS.md": "should skip" });
  assert.ok(wrote.skipped.includes("AGENTS.md"));
  assert.equal(readFileSync(join(repoDir, "AGENTS.md"), "utf8"), "# Existing agents\n");
  assert.throws(() => writeMissingFiles(repoDir, { "../escape.txt": "bad" }), /Refusing path outside/);
  assert.throws(() => planLaunchpad({ mode: "new", id: "BadId" }), /isn't a valid id/);
});

test("launchpad: view escapes hostile input cleanly", () => {
  const plan = planLaunchpad({ mode: "new", id: "safe-app", name: H, owner: "@bergaaberg" });
  const out = String(launchpadPage({ plan, error: H }));
  assert.ok(!out.includes("<script>") && !out.includes("<img"), "markup got through");
  assertFragment("page", out);
});
