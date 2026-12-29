/**
 * Jira on Dovre 2.0's pack contract (core's docs/CANARY-SDK.md, on its `dovre-2.0` branch), through Atlassian's own MCP server (JIRA_VIA=mcp): what's mine and
 * not done, what moved in JIRA_PROJECTS, and filing a ticket in TICKET_PROJECTS. Dovre signs in to
 * Atlassian itself (client.ts), which holds it to three reads and one create. The searches, the strict
 * reading and the create payload are the 1.x pack's (mcp.ts, tickets.ts).
 *
 * It asks nothing until I connect it, and then every ten minutes. Create screens are read once a day.
 * The sign-in comes back to /callback/jira, where the one-time state is the credential.
 *
 * Filing asks twice, reads the create screen again and makes one call. An attempt that got as far as
 * the create uses up its form, so pressing twice never files twice.
 */
import { randomUUID } from "node:crypto";
import { type JiraIssue, projectsOf, siteOf, siteOk, viaOf } from "./data.ts";
import { createInput, createViaMcp, loadScreenViaMcp, loadViaMcp } from "./mcp.ts";
import {
  first, MAX_SUMMARY, nameOf, type RawCreateField, readTicket, type Screen, summaryOf, type TicketField, ticketFields, ticketPayload, ticketProjectsOf, ticketValid, validateTicket,
} from "./tickets.ts";
import { definePack, type PackContext, source } from "dovre/canary/sdk.ts";
import type { AtlassianClient } from "./client.ts";

type Env = Record<string, string | undefined>;
type Kept = { site: string; at: number; mine: JiraIssue[]; moving: JiraIssue[] };
type KeptScreen = { at: number; screen: Screen };
type Filed = { key: string; url: string; summary: string; at: number };
type Seen = {
  state: ReturnType<AtlassianClient["state"]>;
  kept?: Kept;
  screens: Record<string, KeptScreen>;
  filed: Filed[];
  /** What failed last time, by what was being read. */
  problems: Record<string, string>;
  /** Changes when a form is used up. */
  form: string;
};

const EVERY_MS = 10 * 60_000;
const SCREEN_MS = 24 * 3600_000;
const TICKETS = "My tickets";
/** A pick left alone. */
const NONE = "none";
const MAX_DESCRIPTION = 20_000;

/** Whether these settings ask for Jira this way: `mcp` is Dovre's own sign-in here, and Claude Code's in the 1.x pack. With a token, or off, only the 1.x pack has it. */
export const jiraHere = (env: Env) => viaOf(env) === "mcp" && siteOk(siteOf(env));

function ago(at: string | number, now: number): string {
  const min = Math.max(0, Math.round((now - (typeof at === "number" ? at : Date.parse(at))) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}
/** One of each: a page takes no row twice. */
const once = <T,>(items: T[], id: (item: T) => string) => [...new Map(items.map((i) => [id(i), i])).values()];
const tone = (i: JiraIssue) => (i.category === "done" ? "ok" as const : i.category === "indeterminate" ? "accent" as const : "neutral" as const);

/** What went wrong. The reading in mcp.ts was written for Claude Code and names it; there's none here. */
const why = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Jira via Claude Code: /, "").slice(0, 250);

/** A work type's form: the fields shown, those left to Jira, and those that stop it. A page takes 20 options a list. */
export function formOf(raw: RawCreateField[]): { fields: TicketField[]; left: string[]; blocked: string[] } {
  const f = ticketFields(raw);
  const blocked = [...f.blocked];
  const left: string[] = [];
  const fields = f.fields.filter((x) => {
    if (x.kind !== "select" || (x.options.length < 20 && x.options.every((o) => /^[\w-]{1,64}$/.test(o.id)))) return true;
    (x.required && !x.default ? blocked : left).push(x.name);
    return false;
  });
  return { fields: fields.slice(0, 24), left: [...left, ...fields.slice(24).map((x) => x.name)], blocked };
}

export function createJiraPack2(o: { env: Env; client: AtlassianClient }) {
  const { client } = o;
  const site = siteOf(o.env);
  const watched = projectsOf(o.env);
  const targets = ticketProjectsOf(o.env);
  const jql = o.env.JIRA_JQL?.trim() || undefined;

  let started: Promise<void> | undefined;
  let reading: Promise<void> | undefined;
  let filing = false;
  const tried = new Map<string, number>();
  const seen: Omit<Seen, "state"> = { screens: {}, filed: [], problems: {}, form: randomUUID() };

  const keep = (ctx: PackContext, key: string, value: unknown) =>
    ctx.kv.put(key, JSON.stringify(value)).catch((e: Error) => ctx.log(`${key} wasn't kept: ${e.message}`));
  /** What an earlier run kept, so a restart has something to show and asks nothing. */
  const start = (ctx: PackContext) => (started ??= (async () => {
    const got = async <T,>(key: string): Promise<T | undefined> => {
      try {
        return JSON.parse((await ctx.kv.get(key)) ?? "null") ?? undefined;
      } catch {
        return undefined;
      }
    };
    const last = await got<Kept>("last");
    if (last?.site === site) seen.kept = last;
    const screens = await got<{ site: string; by: Record<string, KeptScreen> }>("screens");
    if (screens?.site === site) seen.screens = Object.fromEntries(Object.entries(screens.by).filter(([p]) => targets.includes(p)));
    seen.filed = (await got<Filed[]>("filed")) ?? [];
  })());

  /** Runs one read when it's due. Attempts count, so a failure isn't tried again every minute. */
  async function part(ctx: PackContext, name: string, due: boolean, read: () => Promise<void>) {
    if (!due) return;
    tried.set(name, ctx.now());
    try {
      await read();
      delete seen.problems[name];
    } catch (e) {
      seen.problems[name] = why(e);
    }
  }
  const waited = (ctx: PackContext, name: string, at: number | undefined, ms: number) =>
    ctx.now() - (at ?? -Infinity) >= ms && ctx.now() - (tried.get(name) ?? -Infinity) >= EVERY_MS;

  const keepScreen = async (ctx: PackContext, project: string, screen: Screen) => {
    seen.screens = { ...seen.screens, [project]: { at: ctx.now(), screen: { ...screen, types: once(screen.types, (t) => t.id) } } };
    await keep(ctx, "screens", { site, by: seen.screens });
  };

  const read = (ctx: PackContext, force = false): Promise<void> =>
    (reading ??= Promise.all([
      part(ctx, TICKETS, force || waited(ctx, TICKETS, seen.kept?.at, EVERY_MS), async () => {
        const r = await loadViaMcp(client.mcp, site, watched, jql);
        seen.kept = { site, at: ctx.now(), mine: once(r.mine, (i) => i.key), moving: once(r.moving, (i) => i.key) };
        await keep(ctx, "last", seen.kept);
      }),
      ...targets.map((p) => part(ctx, `${p}'s form`, waited(ctx, `${p}'s form`, seen.screens[p]?.at, SCREEN_MS) || (force && !seen.screens[p]), async () => {
        const { types, fields } = await loadScreenViaMcp(client.mcp, site, p);
        await keepScreen(ctx, p, { types, fields });
      })),
    ]).then(() => {}).finally(() => { reading = undefined; }));

  const versionOf = (s: Pick<Seen, "form">, k: KeptScreen) => `${s.form} ${k.at}`;

  async function file(ctx: PackContext, project: string, typeId: string, version: string, posted: Readonly<Record<string, string>>) {
    const no = (message: string) => ({ ok: false, message: `${message} Nothing was created.` });
    const kept = seen.screens[project];
    const type = kept?.screen.types.find((t) => t.id === typeId);
    const raw = kept?.screen.fields[typeId];
    if (client.state() !== "ok") return no("Jira isn't connected.");
    if (!targets.includes(project) || !kept || !type || !raw || version !== versionOf(seen, kept)) return no("This form is out of date. Open it again.");

    // The fields as the page numbered them.
    const { fields } = formOf(raw);
    const ticket = readTicket(project, type, fields, Object.fromEntries(fields.map((f, i) => [nameOf(f), posted[`f${i}`] === NONE ? "" : first(posted[`f${i}`])])));
    const wrong = (errors: Record<string, string | undefined>, of: TicketField[]) =>
      of.filter((f) => errors[f.id]).map((f) => `${f.name}: ${errors[f.id]}`).join(" ");
    const errors = validateTicket(ticket, fields);
    if (!ticketValid(errors)) return no(wrong(errors, fields));

    let fresh: Screen;
    try {
      const { types, fields: byType } = await loadScreenViaMcp(client.mcp, site, project);
      fresh = { types, fields: byType };
    } catch (e) {
      return no(`Couldn't check ${project} in Jira first. ${why(e)}`);
    }
    const now = fresh.fields[typeId] && fresh.types.some((t) => t.id === typeId) ? formOf(fresh.fields[typeId]) : undefined;
    const stands = now && !now.blocked.length && ticketValid(validateTicket(ticket, now.fields)) && fields.every((f) => {
      const value = ticket.values[f.id];
      const same = now.fields.find((x) => x.id === f.id && x.kind === f.kind);
      return !value || (same && (f.kind !== "select" || same.options.some((x) => x.id === value)));
    });
    if (!stands) {
      await keepScreen(ctx, project, fresh);
      return no(`${project}'s form for ${type.name} has changed in Jira. Open it again.`);
    }

    // From here on something may exist in Jira, so this form is done with whatever happens.
    seen.form = randomUUID();
    try {
      const r = await createViaMcp(client.mcp, site, createInput(site, ticketPayload(ticket, fields), type.name));
      seen.filed = [{ key: r.key, url: r.url, summary: summaryOf(ticket, fields), at: ctx.now() }, ...seen.filed].slice(0, 10);
      await keep(ctx, "filed", seen.filed);
      return { ok: true, message: `Created ${r.key}.${r.warning ? ` ${r.warning}` : ""}`, next: "packs jira" };
    } catch (e) {
      return { ok: false, message: `Jira didn't confirm the ticket. Look there before you try again. ${why(e)}` };
    }
  }

  return definePack({
    id: "jira",
    name: "Jira (MCP)",
    icon: "ticket",
    about: "Your Jira tickets, what moved in the projects you follow, and filing new ones, through Atlassian's MCP server.",
    execution: "local-only",

    sources: {
      jira: source({
        label: "Tickets",
        everyMs: 60_000,
        load: async (ctx): Promise<Seen> => {
          await start(ctx);
          if (client.state() === "ok") await read(ctx);
          return { ...seen, problems: { ...seen.problems }, state: client.state() };
        },
      }),
    },

    signIn: {
      async finish(ctx, { state = "", code = "", error }) {
        if (error) ctx.log(`Atlassian said ${error.slice(0, 60)}`);
        try {
          if (!state || !code || !(await client.finish(state, code))) {
            return { ok: false, message: "That isn't a sign-in Dovre started in the last ten minutes. Start it again from Jira in Dovre." };
          }
        } catch (e) {
          return { ok: false, message: `The sign-in didn't finish: ${why(e)}` };
        }
        tried.clear();
        seen.problems = {};
        return { ok: true, message: "Jira is connected." };
      },
    },

    actions: {
      connect: {
        about: "Start a sign-in to Atlassian",
        clicks: "once",
        run: async (ctx) => {
          try {
            return { ok: true, message: "You sign in on Atlassian's own page, and come back here.", goTo: await client.connectUrl(ctx.callbackUrl) };
          } catch (e) {
            return { ok: false, message: `The sign-in didn't start: ${why(e)}` };
          }
        },
      },
      disconnect: {
        about: "Forget the sign-in to Atlassian",
        run: async () => {
          client.disconnect();
          seen.problems = {};
          return { ok: true, message: "Disconnected. Dovre forgot its Atlassian sign-in; what's read stays." };
        },
      },
      read: {
        about: "Ask Jira now",
        clicks: "once",
        run: async (ctx) => {
          await start(ctx);
          if (client.state() !== "ok") return { ok: false, message: "Jira isn't connected." };
          await reading;
          await read(ctx, true);
          const problem = seen.problems[TICKETS];
          return problem ? { ok: false, message: problem } : { ok: true, message: "Read from Jira." };
        },
      },
      file: {
        about: "Create a ticket in Jira",
        clicks: "twice",
        run: async (ctx, { target, fields, version }) => {
          await start(ctx);
          if (filing) return { ok: false, message: "A ticket is being filed already. Nothing more was created." };
          filing = true;
          try {
            return await file(ctx, target.project ?? "", target.type ?? "", version, fields);
          } finally {
            filing = false;
          }
        },
      },
    },

    show({ sources, now, ui }) {
      const s = sources.jira.data;
      if (!s) return { summary: sources.jira.error ? "Not read" : "Reading…", page: { blocks: [ui.facts("Jira", [{ label: "Now", value: sources.jira.error ?? "Reading…" }])] } };
      const on = s.state === "ok";
      const mine = s.kept?.mine ?? [];
      const moving = s.kept?.moving ?? [];
      const problems = Object.entries(s.problems);
      const byProject = Map.groupBy(moving, (i) => i.project);
      const tickets = once([...moving, ...mine], (i) => i.key);
      const isMine = new Set(mine.map((i) => i.key));

      const table = (title: string, items: JiraIssue[], empty: string) =>
        ui.table({
          title, items, id: (i) => i.key, opens: (i) => i.key, empty,
          columns: [
            { label: "Ticket", value: (i) => `${i.key} ${i.summary}` },
            { label: "Status", value: (i) => ({ text: i.status, tone: tone(i) }) },
            { label: "Updated", value: (i) => (i.updated ? ago(i.updated, now) : ""), minor: true },
          ],
        });

      const forms = Object.entries(s.screens).flatMap(([project, k]) =>
        k.screen.types.slice(0, 20).map((type) => {
          const raw = k.screen.fields[type.id];
          const form = raw ? formOf(raw) : undefined;
          const stop = !form ? "Its fields didn't come back from Jira." : form.blocked.length ? `Jira requires ${form.blocked.join(", ")}, which can't be filled in here.` : "";
          return { id: `new ${project} ${type.id}`, project, type, form, stop, version: versionOf(s, k) };
        }));

      return {
        summary: s.kept ? `${mine.length} of yours open${moving.length ? ` · ${moving.length} moved in 3 days` : ""}` : on ? (problems.length ? "Not read" : "Not read yet") : "Not connected",
        ...(!on ? { badge: { text: s.state === "reconnect" ? "Connect again" : "Connect", tone: "warn" as const } } : problems.length ? { badge: { text: "Problem", tone: "warn" as const } } : {}),
        entries: [
          ...tickets.sort((a, b) => Number(isMine.has(b.key)) - Number(isMine.has(a.key))).map((i) =>
            ui.record({
              id: i.key, title: `${i.key} ${i.summary}`, group: isMine.has(i.key) ? "Mine, not done" : `Moving in ${i.project}`,
              note: [i.status, i.updated && ago(i.updated, now)].filter(Boolean).join(" · "),
              facts: [
                { label: "Summary", value: i.summary },
                { label: "Status", value: { text: i.status, tone: tone(i) } },
                i.type && { label: "Type", value: i.type },
                i.assignee && { label: "Assignee", value: i.assignee },
                i.updated && { label: "Updated", value: ago(i.updated, now) },
                { label: "In Jira", value: i.key, url: i.url },
              ],
            })),
          ...forms.map(({ id, project, type, form, stop, version }) =>
            ui.record({
              id, title: `New ${type.name} in ${project}`, group: "New ticket", note: stop || type.description,
              facts: [
                { label: "Project", value: project },
                { label: "Type", value: type.name },
                stop ? { label: "Can't be filed here", value: { text: stop, tone: "warn" } } : { label: "How long", value: "About a minute. Dovre checks the form with Jira first." },
                form && form.left.length > 0 && { label: "Left to Jira", value: form.left.join(", ") },
              ],
              actions: [
                on && form && !stop && ui.act("file", {
                  label: "Create in Jira", question: `Create this ${type.name} in ${project}?`, version, target: { project, type: type.id },
                  fields: form.fields.map((f, i) => {
                    const name = `f${i}`;
                    if (f.kind === "line") return ui.field.text(name, { label: f.name, required: true, max: MAX_SUMMARY });
                    if (f.kind === "paragraph") return ui.field.area(name, { label: f.name, required: f.required, max: MAX_DESCRIPTION });
                    const options = Object.fromEntries(f.options.map((x) => [x.id, x.label]));
                    // Numeric keys come first in an object, so the empty pick is the default by name, not by place.
                    return ui.field.pick(name, f.default ? options : { [NONE]: f.required ? "Pick one" : "Leave to Jira", ...options }, { label: f.name, value: f.default ?? NONE });
                  }),
                }),
              ],
            })),
        ],
        page: {
          blocks: ui.blocks([
            !on && ui.facts("Sign-in", [
              { label: "Jira", value: { text: s.state === "reconnect" ? "The Atlassian sign-in ran out." : "Not connected. It asks nothing until you connect it.", tone: "warn" } },
            ]),
            problems.length > 0 && ui.facts("Not up to date", problems.map(([label, text]) => ({ label, value: { text, tone: "bad" as const } }))),
            s.filed.length > 0 && ui.facts("Filed from here", s.filed.map((f) => ({ label: f.key, value: `${f.summary} · ${ago(f.at, now)}`, url: f.url }))),
            s.kept && table("Mine, not done", mine, "Nothing open is assigned to you."),
            ...[...byProject].slice(0, 10).map(([project, items]) => table(`Moving in ${project}`, items, "")),
            forms.length > 0 && ui.table({
              title: "New ticket", items: forms, id: (f) => f.id, opens: (f) => f.id,
              columns: [{ label: "Type", value: (f) => `${f.type.name} in ${f.project}` }, { label: "About", value: (f) => f.stop || f.type.description, minor: true }],
            }),
            on && ui.facts("Asking Jira", [
              { label: "Read", value: s.kept ? `${ago(s.kept.at, now)}, and every ${EVERY_MS / 60_000} minutes` : "Not yet" },
              { label: "Following", value: watched.join(", ") || "No projects" },
              { label: "Jira", value: site, url: `https://${site}/` },
            ]),
          ]),
          actions: [
            ...(on ? [ui.act("read", { label: "Read now" })] : []),
            ui.act("connect", { label: on || s.state === "reconnect" ? "Connect again" : "Connect Jira", question: "Start a sign-in to Atlassian? You approve it on Atlassian's own page." }),
            ...(on ? [ui.act("disconnect", { label: "Disconnect", question: "Forget Dovre's Atlassian sign-in? What's read stays." })] : []),
          ],
        },
        ...(s.state === "reconnect" ? { home: { attention: [{ id: "jira-sign-in", kind: "pending_decision" as const, label: "Sign-in", title: "The Atlassian sign-in ran out", timestamp: now, command: ui.page }] } } : {}),
      };
    },
  });
}
