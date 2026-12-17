/**
 * The topo pack (PLAN D18, WP-G6, WP-H9b): peak.yaml scanning (range.yaml, the old name, is ignored), its page, and what
 * it puts in core pages through slots (PR cards, New work, /agents/new) and Bino's lines.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTopoPack, matchOwns, TopoScanner, type TopoEntry } from "../index.ts";
import { appsPage, binoLines, dossierPage, draftPrompt, findingsPrompt, fixPrompt, foldNames } from "../view.ts";
import { html, type PrSlotArg, type Slots } from "dovre/pack.ts";
import { HOSTILE as H, assertInert, packApp, testContext } from "dovre/pack-testing.ts";

/** A code folder with these peak.yaml files (folder → text). */
function codeDir(manifests: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "dovre-topo-"));
  for (const [name, yaml] of Object.entries(manifests)) {
    mkdirSync(join(dir, name, ".git"), { recursive: true });
    writeFileSync(join(dir, name, "peak.yaml"), yaml);
  }
  return dir;
}

const QUILL = `name: Quill
description: Newsletter platform for writers
url: https://quill.example
tier: active
docs:
  plan: docs/PLAN.md
  arch: ARCHITECTURE.md
components:
  - name: web
    owns: [apps/web]
  - name: db
    owns: [packages/db]
    rules: .claude/rules/db.md
`;

/** The pack's slots, as core's fill would call them. */
const slotsOf = (dir: string): Slots => createTopoPack().slots!(testContext({ codeDir: dir }));
/** The PR a "pr.*" slot is drawn on. */
const onPr = (repo: string, number = 101): PrSlotArg => ({ repo, number, branch: "feat/x", title: "A PR", url: `https://github.com/${repo}/pull/${number}` });
/** What the PR slots put on a PR: the row's lead, then each fact as "name: value". */
const prShown = (sl: Slots, pr: PrSlotArg) => String(html`${sl["pr.lead"]!(pr)}${sl["pr.facts"]!(pr).map(([k, v]) => html`${k}: ${v}`)}`);

test("TopoScanner: peak.yaml is read and range.yaml (the old name) is not; broken files are listed with every problem", () => {
  const dir = mkdtempSync(join(tmpdir(), "dovre-topo-peak-"));
  try {
    for (const [repo, file, text] of [
      ["both", "peak.yaml", "name: New\n"],
      ["both", "range.yaml", "name: Old\n"],
      ["old", "range.yaml", "name: Old\ntier: maintained\n"],
      ["broken", "peak.yaml", "tier: active\nurl: nope\n"],
      ["notyaml", "peak.yaml", "name: [x\n"],
    ] as const) {
      mkdirSync(join(dir, repo), { recursive: true });
      writeFileSync(join(dir, repo, file), text);
    }
    const scanner = new TopoScanner(dir);
    assert.deepEqual(scanner.list().map((e) => [e.repo, e.peak.name, e.file]), [["both", "New", "peak.yaml"]]);
    assert.equal(scanner.get("old"), undefined, "range.yaml is no longer read (#138)");
    const problems = scanner.problems();
    assert.deepEqual(problems.map((p) => [p.repo, p.file]), [["broken", "peak.yaml"], ["notyaml", "peak.yaml"]]);
    assert.equal(problems[0]!.problems.length, 2, "every problem, not just the first");
    assert.match(problems[1]!.problems[0]!, /Not valid YAML/);
    assert.equal(scanner.get("broken"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TopoScanner: scans directory and resolves checkouts with peak.yaml / peak.yml", () => {
  const testDir = join(tmpdir(), `dovre-topo-test-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });

  try {
    // Repo 1: Quill (has peak.yaml)
    const quillDir = join(testDir, "quill");
    mkdirSync(quillDir, { recursive: true });
    writeFileSync(
      join(quillDir, "peak.yaml"),
      `name: Quill
description: Newsletter platform
tier: active
docs:
  plan: docs/PLAN.md
health:
  workers: [quill-web]
`,
    );

    // Repo 2: Harbor (has peak.yml)
    const harborDir = join(testDir, "harbor");
    mkdirSync(harborDir, { recursive: true });
    writeFileSync(
      join(harborDir, "peak.yml"),
      `name: Harbor
tier: active
url: https://creaharbor.com
docs:
  plan: docs/PLAN.md
`,
    );

    // Repo 3: plain repo (no peak.yaml)
    const plainDir = join(testDir, "plain-repo");
    mkdirSync(plainDir, { recursive: true });

    const scanner = new TopoScanner(testDir);
    assert.deepEqual(scanner.list().map((e) => e.repo).sort(), ["harbor", "quill"]);

    const quill = scanner.get("bergaaberg/quill");
    assert.ok(quill);
    assert.equal(quill.name, "Quill");
    assert.equal(quill.tier, "active");

    const list = scanner.list();
    assert.equal(list.length, 2);
    assert.equal(list[0].repo, "harbor"); // sorted by name
    assert.equal(list[1].repo, "quill");
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test("TopoScanner: a folder with capitals keeps its name in links; lookups ignore case", () => {
  const testDir = join(tmpdir(), `dovre-topo-case-${Date.now()}`);
  mkdirSync(join(testDir, "Arena"), { recursive: true });
  try {
    writeFileSync(join(testDir, "Arena", "peak.yaml"), "name: Arena\ntier: active\n");
    const scanner = new TopoScanner(testDir);
    const [entry] = scanner.list();
    assert.equal(entry!.repo, "Arena", "/code/Arena and /agents/new need the folder's own name");
    assert.equal(entry!.dir, join(testDir, "Arena"));
    assert.equal(scanner.get("bergaaberg/arena")?.name, "Arena");
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test("TopoScanner: an empty folder is cached too — no rescan inside the TTL, a reread after it", () => {
  const testDir = join(tmpdir(), `dovre-topo-ttl-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  try {
    let clock = 1_000_000;
    const scanner = new TopoScanner(testDir, { ttlMs: 30_000, now: () => clock });
    // A folder with no manifests: the (empty) scan is still cached — this used to rescan on
    // every call, synchronously, because the TTL only applied to a non-empty cache.
    assert.equal(scanner.list().length, 0);
    mkdirSync(join(testDir, "late"), { recursive: true });
    writeFileSync(join(testDir, "late", "peak.yaml"), "name: Late\ntier: active\n");
    assert.equal(scanner.list().length, 0, "inside the TTL the empty result stands");
    clock += 30_001;
    assert.equal(scanner.list().length, 1, "after the TTL the folder is read again");
    assert.equal(scanner.get("late")?.name, "Late");
    rmSync(join(testDir, "late"), { recursive: true, force: true });
    clock += 30_001;
    assert.equal(scanner.list().length, 0, "a manifest gone is gone after the TTL");
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test("PR slots: a cataloged repo's PR shows its tier, site and docs; others show nothing", () => {
  const sl = slotsOf(codeDir({ quill: QUILL }));
  const shown = prShown(sl, onPr("bergaaberg/quill", 42));
  assert.match(shown, /active/, "the row's lead: its tier");
  assert.match(shown, /Topo: /);
  assert.match(shown, /tier: active/);
  assert.match(shown, /Quill/);
  assert.match(shown, /docs%2FPLAN\.md/);
  assert.match(shown, /ARCHITECTURE\.md/);
  assert.equal(prShown(sl, onPr("bergaaberg/plain", 7)), "");
});

test("work.new slot: New work lists the cataloged projects", () => {
  const sl = slotsOf(codeDir({ quill: QUILL, harbor: "name: Harbor\ndescription: Laid-back Roman city builder\ntier: active\ndocs:\n  design: docs/DESIGN.md\n" }));
  // What the slot puts on New work, above "What is it?" (the issues pack draws the page around it).
  const out = String(sl["work.new"]!({}));
  assert.match(out, /Projects/);
  assert.match(out, /Quill/);
  assert.match(out, /Harbor/);
  assert.match(out, /Start agent/);
  const empty = String(slotsOf(codeDir({}))["work.new"]!({}));
  assert.equal(empty, "");
});

test("agents.new slot: a checkout's components set the prompt", () => {
  const sl = slotsOf(codeDir({ quill: QUILL }));
  // What the slot puts under "Runs in" on /agents/new (the agents pack draws the page around it).
  const out = String(sl["agents.new"]!({ repo: "quill" }));
  assert.match(out, /Component/);
  assert.match(out, />web<\/a>/);
  assert.match(out, />db<\/a>/);
  assert.match(out, /Focus%20on%20component%20%22web%22/);
  assert.match(out, /\.claude%2Frules%2Fdb\.md/);
});

test("TopoScanner & orient: optional domain is kept cleanly without unknown-key warnings", async () => {
  const dir = codeDir({
    quill: `domain: publishing\n${QUILL}`,
  });
  try {
    const scanner = new TopoScanner(dir);
    const [entry] = scanner.list();
    assert.equal(entry?.domain, "publishing");
    assert.deepEqual(entry?.warnings ?? [], [], "domain emits no unknown-key warning");
    const pack = createTopoPack({ scanner });
    const ctx = testContext({ codeDir: dir });
    const mapLines = await pack.orient!(ctx).map!();
    assert.ok(mapLines.some((l) => l.includes("publishing, active")), mapLines.join("\n"));
    const brief = await pack.orient!(ctx).brief!("quill");
    assert.match(brief ?? "", /Domain: publishing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appsPage & dossierPage: catalog table, app dossier (components, docs, focus links), and needs-attention items", () => {
  const entries: TopoEntry[] = [
    {
      repo: "quill",
      domain: "publishing",
      dir: "/x/quill",
      file: "peak.yaml",
      peak: {
        version: 1,
        name: "Quill",
        description: "Newsletter platform for writers",
        url: "https://quill.example",
        tier: "active",
        components: [
          { name: "web", owns: ["apps/web/src"] },
          { name: "db", owns: ["packages/db/src"], rules: ".claude/rules/db.md" },
        ],
        docs: { plan: "docs/PLAN.md", rules: "CLAUDE.md" },
        health: { workers: ["quill-web"], links: ["https://quill.example/health"] },
        uses: [],
        environments: {},
      },
    },
    { repo: "harbor", dir: "/x/harbor", file: "peak.yaml", peak: { version: 1, name: "Harbor", description: "Laid-back Roman city builder", tier: "utility", components: [], docs: { design: "docs/DESIGN.md" }, uses: [], environments: {} } },
  ];
  const plain = { repo: "plain-repo", dir: "/x/plain-repo", kind: "uncataloged" as const, lines: [] };
  const catalog = String(appsPage({ entries, coverage: [plain] }));
  assert.doesNotMatch(catalog, /topo-svg/, "SVG contour map removed");
  assert.doesNotMatch(catalog, /\/ops#/, "dead /ops# link removed");
  assert.match(catalog, /<a class="topo-appname" href="\/apps\/quill">Quill<\/a>/);
  assert.match(catalog, /<a class="topo-appname" href="\/apps\/harbor">Harbor<\/a>/);
  assert.match(catalog, /<a href="\/apps\?at=plain-repo">plain-repo<\/a>/, "repo without peak.yaml is under Needs attention");
  assert.match(catalog, /2 cataloged apps · 1 domain · 1 to look at/);

  const harborModel = { places: [{ key: "harbor", entry: entries[1]!, band: 2 as const, deprecated: false, findings: [], glyphs: [], missing: [], uses: [], services: [], usedBy: [], looks: [] }], off: [] };
  const harborDossier = String(dossierPage({
    entry: entries[1]!,
    place: harborModel.places[0]!,
    model: harborModel,
    hosted: false,
    slots: { status: [], work: [], activity: [], checks: [] },
  }));
  assert.match(harborDossier, /Laid-back Roman city builder/);
  assert.match(harborDossier, /docs%2FDESIGN\.md/);

  // #140: a repo without a file offers an agent session that drafts its peak.yaml.
  assert.match(String(appsPage({ entries, coverage: [plain], at: "plain-repo" })), /href="\/agents\/new\?repo=plain-repo&(amp;)?prompt=Write%20a%20peak\.yaml[^"]*peak%20check[^"]*"[^>]*>Write peak\.yaml<\/a>/);

  const broken = String(appsPage({ entries, coverage: [{ repo: "bad", dir: "/x/bad", kind: "problems", file: "peak.yaml", lines: ["name is required.", "url must be an http(s) URL."] }], at: "bad" }));
  assert.match(broken, /unreadable/);
  assert.match(broken, /name is required\. url must be an http\(s\) URL\./);
  assert.match(broken, /href="\/code\/bad\?path=peak\.yaml"/);
  assert.match(broken, /href="\/agents\/new\?repo=bad&(amp;)?prompt=peak\.yaml%20in%20this%20repo%20has%20problems/);

  const hostile = { entries: [{ ...entries[1]!, repo: H }], coverage: [{ repo: H, dir: "/x", kind: "problems" as const, file: "peak.yaml", lines: [H] }, { repo: H, full: `o/${H}`, web: `https://github.com/o/${H}`, blob: `https://github.com/o/${H}/blob/HEAD/`, kind: "warnings" as const, file: "peak.yaml", lines: [H] }, { repo: H, kind: "uncataloged" as const, lines: [] }] };
  for (const at of [undefined, H, H.toLowerCase()]) assertInert(`apps at ${at}`, String(appsPage({ ...hostile, at })));
});

test("the topo pack: in the menu's Apps group and in search; /apps served, /topo and /atlas redirect; off when PACK_TOPO=off", async () => {
  const pack = createTopoPack();
  const nav = pack.nav!(testContext());
  assert.deepEqual(nav.map((n) => [n.href, n.title, n.icon, n.group]), [["/apps", "Apps", "contours", "Apps"]]);
  assert.ok(pack.pages!(testContext()).some((p) => p.href === "/apps"));
  assert.equal(pack.manifest.execution, "any", "hosted it reads the forge");

  const { get } = packApp([pack], { codeDir: codeDir({ quill: QUILL }) });
  const res = await get("/apps");
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Apps/);
  assert.match(text, /Rescan/);
  assert.match(text, /Quill/);
  assert.match(text, /href="\/apps"/, "the menu links it");
  assert.equal((await get("/apps?refresh=1")).status, 200);
  const dRes = await get("/apps/quill");
  assert.equal(dRes.status, 200);
  const dText = await dRes.text();
  assert.match(dText, /Focus%20on%20component/);
  assert.match(dText, /\.claude%2Frules%2Fdb\.md/);
  assert.doesNotMatch(dText, /\/ops#/);

  const topoRedir = await get("/topo?at=quill");
  assert.deepEqual([topoRedir.status, topoRedir.headers.get("location")], [301, "/apps/quill"]);
  const old = await get("/atlas?tier=active");
  assert.deepEqual([old.status, old.headers.get("location")], [301, "/apps?tier=active"], "Atlas's old links still land on /apps");

  const off = packApp([createTopoPack()], { codeDir: codeDir({ quill: QUILL }), env: { PACK_TOPO: "off" } });
  assert.equal((await off.get("/apps")).status, 404);
  assert.equal((await off.get("/topo")).status, 404);
  assert.equal((await off.get("/atlas")).status, 404);
  await createTopoPack().init!(testContext({ hosted: true }));
});

test("a hostile manifest stays inert on /apps, /apps/:id, and in every slot", async () => {
  // Markup in every text field (the parser rejects non-http urls, so the url stays valid).
  const dir = codeDir({
    "shop-api": `name: ${JSON.stringify(H)}
description: ${JSON.stringify(H)}
url: https://example.com/app
tier: ${JSON.stringify(H)}
docs:
  ${JSON.stringify(H)}: README.md
components:
  - name: ${JSON.stringify(H)}
    owns: [${JSON.stringify(`src/${H}`)}]
    rules: ${JSON.stringify(H)}
`,
  });
  const scanner = new TopoScanner(dir);
  assert.equal(scanner.list().length, 1, "the hostile manifest parses");
  const { get } = packApp([createTopoPack({ scanner })], { codeDir: dir });
  const res = await get("/apps");
  assert.equal(res.status, 200);
  assertInert("/apps", await res.text());
  const dres = await get("/apps/shop-api");
  assert.equal(dres.status, 200);
  assertInert("/apps/shop-api", await dres.text());
  const sl = slotsOf(dir);
  assertInert("agents.new", String(sl["agents.new"]!({ repo: "shop-api" })));
  assertInert("pr.lead", String(sl["pr.lead"]!({ repo: "shop-api", number: 7, branch: "feat/x", title: "x", url: "https://ghe/shop-api/pull/7" })));
  assertInert("pr.facts", sl["pr.facts"]!({ repo: "shop-api", number: 7, branch: "feat/x", title: "x", url: "https://ghe/shop-api/pull/7" }).map(([k, v]) => `${k}${v}`).join(""));
  assertInert("work.new", String(sl["work.new"]!({})));
});

test("Bino: a line per cataloged repo with its components and docs, capped", () => {
  const dir = codeDir({ quill: QUILL });
  const text = createTopoPack().bino!(testContext({ codeDir: dir }));
  assert.match(text, /quill \[active\]: Newsletter platform for writers/);
  assert.match(text, /web \(apps\/web\)/);
  assert.match(text, /plan: docs\/PLAN\.md/);

  const many: TopoEntry[] = Array.from({ length: 40 }, (_, i) => ({ repo: `r${i}`, dir: "", file: "peak.yaml", peak: { version: 1, name: `R${i}`, tier: "active", description: "x".repeat(90), components: [], docs: {}, uses: [], environments: {} } }));
  const capped = binoLines(many);
  assert.ok(capped.length <= 1500, `capped at what a pack may say (${capped.length})`);
  assert.match(capped, /and \d+ more cataloged repositories/);
});

test("the peak.yaml prompts: draft one from the repo, fix one with every problem and the check", () => {
  assert.match(draftPrompt(), /README.*AGENTS\.md \/ CLAUDE\.md.*`npx github:bergaaberg\/peak check`/s);
  const fix = fixPrompt({ file: "peak.yaml", problems: ["name is required.", "tier must be a word."] });
  assert.match(fix, /^peak\.yaml in this repo has problems .*name is required\. tier must be a word\. Fix them, then run `npx github:bergaaberg\/peak check`/);
  assert.doesNotMatch(fix, /rename/);
  assert.match(fixPrompt({ file: "peak.yml", problems: ['Unknown key "x" (ignored).'], warnings: true }), /^peak\.yml in this repo has warnings .* until it passes with no warnings\.$/);
});

test("topo detail panel: run and component rows wrap inside the card", async () => {
  const { CSS } = await import("../style.ts");
  const rule = (sel: string) => {
    const m = CSS.match(new RegExp("^" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}", "m"));
    assert.ok(m, `${sel} is styled`);
    return m[1];
  };
  assert.match(rule(".topo-runs li"), /display: flex/);
  assert.match(rule(".topo-runs li"), /flex-wrap: wrap/);
  assert.match(rule(".topo-rn"), /min-width: 12ch/);
  assert.match(rule(".topo-envs"), /flex-wrap: wrap/);
  assert.match(rule(".topo-envs"), /max-width: 100%/);
  assert.match(rule(".topo-runs li .topo-envs, .topo-comps li .topo-envs"), /margin-left: auto/);
  assert.match(rule(".topo-env"), /overflow-wrap: anywhere/);
  assert.match(rule(".topo-comps li"), /flex-wrap: wrap/);
  assert.match(rule(".topo-owns"), /min-width: 0/);
  assert.match(rule(".topo-owns"), /overflow-wrap: anywhere/);
  // Not changed by this PR, but the icon is now a flex item of the row and must not shrink.
  assert.match(rule(".topo-gi"), /flex: none/);
});

test("topo detail panel: the dossier's markup carries the wrapping classes", () => {
  const e: TopoEntry = { repo: "quill", dir: "/x/quill", file: "peak.yaml", peak: { version: 1, name: "Quill", tier: "active", components: [{ name: "web", owns: ["apps/web"] }], docs: {}, health: { workers: ["quill-web"] }, uses: [], environments: {} } };
  const place = { key: "quill", entry: e, band: 0 as const, deprecated: false, findings: [], glyphs: [{ kind: "workers" as const, miss: false }], missing: [], uses: [], services: [], usedBy: [], looks: [] };
  const out = String(dossierPage({ entry: e, place, model: { places: [place], off: [] }, hosted: true, slots: { status: [], work: [], activity: [], checks: [] } }));
  assert.match(out, /<li><strong>web<\/strong> <span class="topo-owns[^"]*">owns apps\/web<\/span><span class="topo-envs"><a href="[^"]*">Focus agent<\/a><\/span><\/li>/);
  assert.match(out, /<ul class="topo-runs">[\s\S]*?<span class="topo-rn">[\s\S]*?<span class="topo-envs">/);
});

test("topo detail panel: an unclaimed run's Claim or delete link sits in a wrapping .topo-envs", () => {
  const e: TopoEntry = { repo: "quill", dir: "/x/quill", file: "peak.yaml", peak: { version: 1, name: "Quill", tier: "active", components: [], docs: {}, health: { workers: [] }, uses: [], environments: {} } };
  const drift = { configured: true, declares: true, drift: { missing: [], orphans: [{ kind: "workers" as const, name: "quill-stray" }] } };
  const place = { key: "quill", entry: e, band: 0 as const, deprecated: false, findings: [], glyphs: [], missing: [], uses: [], services: [], usedBy: [], looks: ["cf:workers:quill-stray"] };
  const off = [{ key: "cf:workers:quill-stray", what: "orphan" as const, orphan: { kind: "workers" as const, name: "quill-stray" }, like: "quill" }];
  const out = String(dossierPage({ entry: e, place, model: { places: [place], off }, hosted: false, slots: { status: [], work: [], activity: [], checks: [] }, drift }));
  assert.match(out, /Unclaimed, looks like this repo/);
  assert.match(out, /<ul class="topo-runs">(?:(?!<\/ul>)[\s\S])*<span class="topo-envs"><a [^>]*>Claim or delete<\/a>/);
});

test("topo: Needs attention folds unclaimed and uncataloged rows by kind and name prefix", () => {
  const orphan = (kind: "workers" | "databases" | "queues", name: string) => ({ kind, name });
  const orphans = [
    ...["a", "b", "c"].map((n) => orphan("databases", `skribb-cms-${n}`)),
    orphan("databases", "two-a"), orphan("databases", "two-b"), orphan("databases", "plain"),
    orphan("workers", "api-one"), orphan("workers", "api-two"),
    orphan("queues", "jobs"),
  ];
  const out = String(appsPage({ entries: [], coverage: [{ repo: "plain-repo", dir: "/x/plain-repo", kind: "uncataloged" as const, lines: [] }], drift: { configured: true, declares: true, drift: { missing: [], orphans } } }));
  assert.equal(out.match(/no file claims it/g)?.length, 6, "a row each for the 6 unfolded names, none for the 3 folded");
  assert.match(out, /<details class="topo-quiet"><summary>D1 databases: 6 unclaimed<\/summary>/, "closed group with a count");
  assert.match(out, /<summary>Workers: 2 unclaimed<\/summary>/);
  assert.match(out, /<summary>Queues: 1 unclaimed<\/summary>/);
  assert.match(out, /<summary><code>skribb-cms-\*<\/code> · 3 D1 databases<\/summary>/, "3 share a prefix: one row");
  assert.doesNotMatch(out, /two-\*|api-\*/, "2 sharing a prefix stay separate");
  for (const n of ["two-a", "two-b", "api-one", "api-two", "plain", "jobs"]) assert.match(out, new RegExp(`>${n}</a>`));
  assert.match(out, /<summary>Uncataloged: 1 repo<\/summary>/, "uncataloged rows are their own group");
});

test("foldNames: a prefix folds only the names that land on it; stragglers stay single", () => {
  const shape = (names: string[]) => foldNames(names, (n) => n).map((r) => (r.prefix ? `${r.prefix}*${r.items.length}` : r.items[0]));
  const cms = Array.from({ length: 34 }, (_, i) => `skribb-cms-${i}`);
  assert.deepEqual(shape([...cms, "skribb-web", "skribb-api"]), ["skribb-cms-*34", "skribb-web", "skribb-api"]);
  assert.deepEqual(shape(["a-b-1", "a-b-2", "a-b-3", "a-c"]), ["a-b-*3", "a-c"]);
  assert.deepEqual(shape(["x-1", "x-2"]), ["x-1", "x-2"]);
  assert.deepEqual(shape(["x-1", "x-2", "x-3", "solo"]), ["x-*3", "solo"]);
});

test("topo: a folded row opens when the picked name is inside it", () => {
  const orphans = [...["a", "b", "c"].map((n) => ({ kind: "databases" as const, name: `cms-${n}` })), { kind: "workers" as const, name: "solo" }];
  const page = (at?: string) => String(appsPage({ entries: [], coverage: [], drift: { configured: true, declares: true, drift: { missing: [], orphans } }, at }));
  assert.match(page("cf:databases:cms-b"), /<details class="topo-quiet" open><summary><code>cms-\*<\/code>/);
  assert.match(page("cf:workers:solo"), /<details class="topo-quiet"><summary><code>cms-\*<\/code>/);
});

test("topo: folded and unfolded rows keep hostile names inert", () => {
  const names = ["<script>alert(1)</script>", "javascript:alert(1)"];
  const orphans = [
    ...names.flatMap((n) => [1, 2, 3].map((i) => ({ kind: "databases" as const, name: `${n}-${i}` }))),
    ...names.map((n) => ({ kind: "workers" as const, name: n })),
  ];
  const out = String(appsPage({ entries: [], coverage: [], drift: { configured: true, declares: true, drift: { missing: [], orphans } }, at: names[0] }));
  assert.match(out, /<code>[^<]*-\*<\/code> · 3 D1 databases/);
  assertInert("topo folded", out);
  assert.doesNotMatch(out, /<script>alert/, "the raw tag never lands");
  assert.doesNotMatch(out, /href="javascript:/, "no name becomes a link target");
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/a>/, "the unfolded worker row shows the name as text");
});

test("topo: a refused Cloudflare read says which token to edit, what to add, and where it lives here (#79)", () => {
  const read = { at: 1, account: "a", have: { workers: [] }, failed: [
    { what: "stores" as const, why: "HTTP 401 (does the token have Workers KV Storage Read?)", scope: "Workers KV Storage Read" },
    { what: "buckets" as const, why: "HTTP 403 (does the token have Workers R2 Storage Read?)", scope: "Workers R2 Storage Read" },
    { what: "queues" as const, why: "HTTP 500" },
  ] };
  const drift = { configured: true, read, declares: true };
  const local = String(appsPage({ entries: [], drift }));
  assert.match(local, /edit the token in <code>CF_API_TOKEN<\/code> at <a [^>]*href="https:\/\/dash\.cloudflare\.com\/profile\/api-tokens"/);
  assert.match(local, /add <strong>Workers KV Storage Read<\/strong> and <strong>Workers R2 Storage Read<\/strong> \(Account, Read\)/);
  assert.match(local, /Settings → Topo/);
  assert.doesNotMatch(local, /wrangler secret put/);
  const hosted = String(appsPage({ entries: [], drift, hosted: true }));
  assert.match(hosted, /<code>wrangler secret put CF_API_TOKEN<\/code>/);
  // A failure that isn't a refusal names no permission to add.
  const down = String(appsPage({ entries: [], drift: { ...drift, read: { ...read, failed: [read.failed[2]!] } } }));
  assert.match(down, /Couldn(&#39;|')t read from Cloudflare/);
  assert.doesNotMatch(down, /CF_API_TOKEN/);
});

test("topo orient and lookups: map, brief, and checks read peak.yaml and rule findings", async () => {
  const dir = codeDir({ quill: QUILL });
  try {
    const pack = createTopoPack();
    const ctx = testContext({ codeDir: dir });
    const orient = pack.orient!(ctx);
    const mapLines = await orient.map!();
    assert.ok(mapLines.some((l) => l.includes("quill") && l.includes("active") && l.includes("2 components")));

    const brief = await orient.brief!("quill");
    assert.match(brief ?? "", /\*\*Quill\*\*/);
    assert.match(brief ?? "", /### Components[\s\S]*\*\*db\*\*.*rules: `\.claude\/rules\/db\.md`/);
    assert.match(brief ?? "", /### Docs[\s\S]*arch: `ARCHITECTURE\.md`/);
    assert.match(brief ?? "", /### Checks[\s\S]*rule owner/);
    assert.equal(await orient.brief!("missing-repo"), undefined);

    const nextChecks = await orient.next!({ repo: "quill" });
    assert.ok(nextChecks.some((l) => l.includes("rule owner")));

    const lookups = Object.fromEntries(pack.lookups!(ctx).map((l) => [l.kind, l]));
    assert.match(String(await lookups.map!.run({}, ctx)), /quill/);
    assert.match(String(await lookups.brief!.run({ repo: "quill" }, ctx)), /\*\*Quill\*\*/);
    assert.match(String(await lookups.brief!.run({ repo: "nope" }, ctx)), /No peak\.yaml found/);
    assert.match(String(await lookups.checks!.run({ repo: "quill" }, ctx)), /rule owner/);
    assert.match(String(await lookups.checks!.run({ repo: "nope" }, ctx)), /No Topo findings/);

    // topo_checks MCP tool (#190)
    const tools = pack.tools!(ctx);
    const checksTool = tools.find((t) => t.name === "checks")!;
    assert.equal(checksTool.readOnly, true);
    const allRes = await checksTool.run({}, ctx, { run: "r", repo: "quill", cwd: dir });
    assert.match(allRes.text, /\[quill\] rule owner/);
    assert.match(allRes.text, /\[quill\] rule architecture-doc/);
    const cleanRes = await checksTool.run({ repo: "nope" }, ctx, { run: "r", repo: "quill", cwd: dir });
    assert.equal(cleanRes.text, "All Topo checks clear for nope.");

    // review.context slot + matchOwns (#190, dovre#598)
    const cleanDir = codeDir({
      app: `name: App\ndomain: publishing\ntier: active\nowner: '@o'\ndocs:\n  architecture: docs/ARCH.md\n  design: docs/DESIGN.md\n  rules: AGENTS.md\ncomponents:\n  - name: web\n    owns: [apps/web/]\n    rules: apps/web/RULES.md\n  - name: db\n    owns: [packages/db/**]\n    rules: packages/db/RULES.md\n`,
    });
    try {
      assert.equal(matchOwns("apps/web/", "apps/web/src/a.ts"), true);
      assert.equal(matchOwns("apps/web/", "packages/db/a.ts"), false);
      assert.equal(matchOwns("packages/db/**", "packages/db/migrations/01.sql"), true);
      const ctx2 = testContext({ codeDir: cleanDir });
      const reviewCtx = createTopoPack().slots!(ctx2)["review.context"]!({ repo: "app", files: ["apps/web/page.ts", "README.md"] });
      assert.deepEqual(reviewCtx, {
        paths: ["apps/web/RULES.md", "AGENTS.md", "docs/ARCH.md", "docs/DESIGN.md"],
        notes: ["Tier: active", "Domain: publishing", "Matched components: web"],
      });
      assert.equal(createTopoPack().slots!(ctx2)["review.context"]!({ repo: "missing", files: ["a.ts"] }), undefined);
    } finally {
      rmSync(cleanDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
