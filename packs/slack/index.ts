/**
 * Slack Pack (`slack`): direct mentions in watched channels and saved items, a dock beside
 * Bino's, saved-message proposals for My list, and a Bino act that sends a message.
 */
import { html } from "hono/html";
import { type Pack, type PackNeed } from "dovre/pack.ts";
import { type SlackKept, readSlack } from "./data.ts";
import { slackCard, slackDock, slackPage } from "./view.ts";

export function createSlackPack(opts: { fetchFn?: typeof fetch } = {}): Pack & { kept(): SlackKept | undefined } {
  const fetchFn = opts.fetchFn ?? fetch;
  let kept: SlackKept | undefined;
  const dismissed = new Set<string>(); // saved items I've let go from My list's proposals
  return {
    kept: () => kept,
    manifest: {
      api: "2.0",
      version: "1.2.0",
      id: "slack",
      name: "Slack",
      description: "Direct mentions in watched channels and saved items from Slack, with a dock beside Bino's and proposals for My list.",
      domain: "work",
      answers: ["hear:slack"],
      execution: "any",
      private: true, // chats are not for a model: nothing its pages show goes to Bino
      everyMs: 3 * 60_000,
      // Saved messages it proposes go on My list, while the todo pack is on.
      uses: ["todo"],
      settings: [
        { key: "SLACK_TOKEN", label: "Slack token", secret: true, required: true, help: "A user (xoxp-) or bot (xoxb-) token" },
        { key: "SLACK_CHANNELS", label: "Channels to watch", help: "Channel names or IDs, comma-separated (saved items need a user token)" },
      ],
      rings: [{ kind: "slack", label: "A direct mention", hint: "Someone names you in a watched channel" }],
    },
    async refresh(ctx) {
      kept = await readSlack(ctx, fetchFn);
      ctx.publish(["slack", "snapshot"]);
    },
    nav: () => [{ href: "/slack", title: "Slack", icon: "chat", group: "" }],
    pages: () => [{ title: "Slack", href: "/slack", icon: "💬", about: "Mentions and saved items", also: ["mentions", "chat"] }],
    routes(app, ctx) {
      app.get("/slack", (c) => ctx.page(c, { title: "Slack", body: slackPage(kept) }));
      app.get("/slack/dock", (c) => ctx.dockPage(c, { title: "Slack", body: slackDock(kept) }));
      /** A saved message becomes an ordinary item on My list (or is let go). */
      const proposal = (key: string): SlackKept["saved"][number] | undefined => kept?.saved.find((s) => s.key === key && !dismissed.has(key));
      app.post("/slack/proposal/:key/add", async (c) => {
        const m = proposal(c.req.param("key"));
        const list = ctx.required("todo", "list");
        if (m && list) {
          const item = await list.add({ title: `Follow up in #${m.channel}: ${m.text || "a saved message"}`.slice(0, 200) });
          dismissed.add(m.key);
          ctx.publish(["slack"]);
          if (item) return c.redirect(list.href(item.id));
        }
        return c.redirect("/todo");
      });
      app.post("/slack/proposal/:key/dismiss", (c) => {
        const m = proposal(c.req.param("key"));
        if (m) {
          dismissed.add(m.key);
          ctx.publish(["slack"]);
        }
        return c.redirect("/todo");
      });
    },
    dock: () =>
      kept?.ok
        ? {
            label: "Slack",
            count: kept.mentions.length || undefined,
            hot: kept.mentions.length > 0,
            title: kept.mentions.length ? `${kept.mentions.length} mention${kept.mentions.length === 1 ? "" : "s"} today` : undefined,
          }
        : undefined,
    today: () => (kept?.ok && (kept.mentions.length || kept.saved.length) ? [{ id: "now", render: slackCard(kept) }] : []),
    needs(): PackNeed[] {
      if (!kept?.ok) return [];
      return kept.mentions.slice(0, 20).map((m) => ({
        key: m.key,
        title: `#${m.channel}: ${m.who} named you`,
        line: m.text.slice(0, 120) || undefined,
        href: "/slack",
        tone: "warn" as const,
        rank: 2,
        at: m.at,
        ring: "slack",
        label: "Slack",
      }));
    },
    slots(ctx) {
      return {
        /** Saved Slack messages, proposed for My list (Teams' crawler does the same). */
        "todo.proposals": () => {
          if (!kept?.ok) return "";
          const items = kept.saved.filter((s) => !dismissed.has(s.key)).slice(0, 5);
          if (!items.length) return "";
          return html`<section class="todo-group" aria-labelledby="g-slack"><h2 id="g-slack">From Slack <span class="t3">${items.length}</span></h2>
<p class="notes">Messages you saved. Nothing is on your list until you add it; once added, it's an ordinary item.</p>
<ul class="todo-list">${items.map((m) => html`<li class="todo-item proposal"><div class="todo-main"><p class="todo-title"><span>#${m.channel} · ${m.who}</span> <span class="t3">saved message</span></p><p class="notes">${m.text || "(no text)"}</p></div><form method="post" action="/slack/proposal/${encodeURIComponent(m.key)}/add" class="buttons"><button type="submit" class="sm primary">Add</button><button type="submit" class="sm ghost" formaction="/slack/proposal/${encodeURIComponent(m.key)}/dismiss">Dismiss</button></form></li>`)}</ul></section>`;
        },
      };
    },
    /** Counts and channel names only, for the assistant: never a message body. */
    bino: () => {
      if (!kept) return "";
      if (!kept.ok) return `Slack is not readable: ${kept.error ?? ""}`;
      const chans = kept.channels.map((c) => `#${c.name}`).join(", ");
      return `Slack: ${kept.mentions.length} direct mention${kept.mentions.length === 1 ? "" : "s"} today in ${chans}; ${kept.saved.length} saved item${kept.saved.length === 1 ? "" : "s"}.`;
    },
    pulse: () => (kept?.ok && kept.mentions.length ? { asking: kept.mentions.length } : null),
  };
}

export const slackPack: Pack = createSlackPack();
