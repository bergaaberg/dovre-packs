/**
 * CLI for the Day-0 Project Launchpad:
 *   node packs/launchpad/cli.ts new|adopt <id> --repo <dir> [--instance <dir>] [--domain <slug>] [--owner @handle] [--apply]
 */
import { resolve } from "node:path";
import { type LaunchpadMode, planLaunchpad, writeMissingFiles } from "./scaffold.ts";

const args = process.argv.slice(2);
const flag = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const apply = args.includes("--apply");
const rest = args.filter((a, i) => !a.startsWith("--") && !["--repo", "--instance", "--domain", "--owner", "--name", "--url"].includes(args[i - 1] ?? ""));

const mode = rest[0] as LaunchpadMode | undefined;
const id = rest[1];
if ((mode !== "new" && mode !== "adopt") || !id) {
  console.error("usage: node packs/launchpad/cli.ts new|adopt <id> [--repo <dir>] [--instance <dir>] [--domain <slug>] [--owner @handle] [--url <https://...>] [--apply]");
  process.exit(2);
}

const repoDir = flag("--repo") ? resolve(flag("--repo")!) : undefined;
const instanceDir = flag("--instance") ? resolve(flag("--instance")!) : undefined;
const plan = planLaunchpad({
  mode,
  id,
  name: flag("--name"),
  domain: flag("--domain"),
  owner: flag("--owner"),
  url: flag("--url"),
  repoDir,
  instanceDir,
});

console.log(`Launchpad (${plan.mode}) for ${plan.name} (${plan.id}) — branch ${plan.branch}`);
console.log(`Repo files (${Object.keys(plan.repoFiles).length}): ${Object.keys(plan.repoFiles).join(", ") || "(none)"}`);
if (plan.skipped.length) console.log(`Skipped existing: ${plan.skipped.join(", ")}`);
console.log(`Instance pack files (${Object.keys(plan.instanceFiles).length}): ${Object.keys(plan.instanceFiles).join(", ")}`);

if (apply) {
  if (repoDir) {
    const r = writeMissingFiles(repoDir, plan.repoFiles);
    console.log(`Repo wrote: ${r.wrote.join(", ") || "(none)"}${r.skipped.length ? ` (skipped: ${r.skipped.join(", ")})` : ""}`);
  }
  if (instanceDir) {
    const r = writeMissingFiles(instanceDir, plan.instanceFiles);
    console.log(`Instance wrote: ${r.wrote.join(", ") || "(none)"}${r.skipped.length ? ` (skipped: ${r.skipped.join(", ")})` : ""}`);
  }
} else {
  console.log("\nDry run. Re-run with --apply to write missing files (never commits to main).");
}

console.log(`\npacks.ts:\n${plan.snippets.packsTs}\n\nwrangler.jsonc services entry:\n${plan.snippets.wranglerBinding}`);
