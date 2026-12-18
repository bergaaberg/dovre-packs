/**
 * Launchpad (`launchpad`): standardized dual-transport AppOps contract (`health()`, `ops()`,
 * optional `lookup()`) and Day-0 project launchpad (`new` + `adopt` modes) producing repo
 * scaffolding (`peak.yaml`, `AGENTS.md`, `CLAUDE.md`, `docs/ARCHITECTURE.md`, `src/ops.ts`)
 * and the matching AppOps-connected instance pack.
 */
import { type Pack, strictOrigin } from "dovre/pack.ts";
import { type LaunchpadMode, planLaunchpad } from "./scaffold.ts";
import { launchpadPage } from "./view.ts";

export {
  type AppAlert,
  type AppHealth,
  type AppLookupItem,
  type AppMetric,
  type AppOpsBinding,
  type AppOpsClientOptions,
  type AppOpsLookupResult,
  type AppOpsResult,
  type AppOpsSnapshot,
  lookupAppOps,
  readAppOps,
  renderAppOpsEntrypoint,
  safeAppLink,
  sanitizeHealth,
  sanitizeLookup,
  sanitizeOps,
} from "./appops.ts";

export {
  inspectRepo,
  type LaunchpadMode,
  type LaunchpadOptions,
  type LaunchpadPlan,
  planLaunchpad,
  type RepoInspection,
  writeMissingFiles,
} from "./scaffold.ts";

export function createLaunchpadPack(): Pack {
  return {
    manifest: {
      api: "2.11",
      version: "0.1.0",
      id: "launchpad",
      name: "Launchpad",
      description: "Dual-transport AppOps contract and Day-0 project launchpad (new + adopt modes).",
      domain: "general",
      execution: "local-only",
      settings: [],
    },
    nav: () => [{ href: "/launchpad", title: "Launchpad", icon: "plus", group: "Apps" }],
    pages: () => [{ title: "Launchpad", href: "/launchpad", icon: "✦", about: "Plan Day-0 repo and instance pack scaffolds", also: ["scaffold", "appops", "new", "adopt"] }],
    routes(app, ctx) {
      app.get("/launchpad", (c) => ctx.page(c, { title: "Launchpad", body: launchpadPage() }));
      app.post("/launchpad", strictOrigin, async (c) => {
        const b = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
        const mode: LaunchpadMode = b.mode === "adopt" ? "adopt" : "new";
        const str = (k: string) => (typeof b[k] === "string" && b[k].trim() ? b[k].trim() : undefined);
        try {
          const plan = planLaunchpad({
            mode,
            id: str("id") ?? "",
            name: str("name"),
            domain: str("domain"),
            owner: str("owner"),
            worker: str("worker"),
          });
          return ctx.page(c, { title: "Launchpad", body: launchpadPage({ plan }) });
        } catch (e) {
          return ctx.page(c, { title: "Launchpad", body: launchpadPage({ error: String((e as Error)?.message ?? e) }) });
        }
      });
    },
  };
}

export const launchpadPack: Pack = createLaunchpadPack();
