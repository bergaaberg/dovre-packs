/** Launchpad preview UI (/launchpad): dry-run plans for `new` and `adopt` modes. */
import { type Html, html, KeyValues, List, Item, Notice, PageHeader, Panel } from "dovre/pack.ts";
import type { LaunchpadPlan } from "./scaffold.ts";

export function launchpadPage(opts: { plan?: LaunchpadPlan; error?: string } = {}): Html {
  const { plan, error } = opts;
  return html`${PageHeader({
    title: "Launchpad",
    sub: "Plan a Day-0 repo scaffold (peak.yaml, docs, AppOps entrypoint) and matching Dovre pack.",
  })}
  ${error ? Notice({ tone: "warn", children: error }) : ""}
  ${Panel({
    title: "Generate plan",
    children: html`<form method="post" action="/launchpad">
      <div class="field-row">
        <label>Mode <select name="mode"><option value="new"${plan?.mode === "new" ? " selected" : ""}>new</option><option value="adopt"${plan?.mode === "adopt" ? " selected" : ""}>adopt</option></select></label>
        <label>ID <input name="id" required placeholder="my-app" value="${plan?.id ?? ""}"></label>
        <label>Name <input name="name" placeholder="My App" value="${plan?.name ?? ""}"></label>
      </div>
      <div class="field-row">
        <label>Domain <input name="domain" placeholder="platform"></label>
        <label>Owner <input name="owner" placeholder="@bergaaberg"></label>
        <label>Worker <input name="worker" placeholder="my-app"></label>
      </div>
      <div class="buttons"><button type="submit">Preview plan</button></div>
    </form>`,
  })}
  ${plan
    ? html`${Panel({
        title: `Plan: ${plan.name}`,
        children: KeyValues([
          ["Mode", plan.mode],
          ["Branch", plan.branch],
          ["Repo files", String(Object.keys(plan.repoFiles).length)],
          ["Instance files", String(Object.keys(plan.instanceFiles).length)],
        ]),
      })}
      ${Panel({
        title: "Target repo files",
        flush: true,
        children: List(Object.keys(plan.repoFiles).map((f) => Item({ title: f }))),
      })}
      ${Panel({
        title: "Instance pack files",
        flush: true,
        children: List(Object.keys(plan.instanceFiles).map((f) => Item({ title: f }))),
      })}
      ${Panel({
        title: "Wiring snippets",
        children: html`<p class="t2">packs.ts</p><pre><code>${plan.snippets.packsTs}</code></pre>
          <p class="t2">wrangler.jsonc service binding</p><pre><code>${plan.snippets.wranglerBinding}</code></pre>`,
      })}`
    : ""}`;
}
