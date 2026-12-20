# tasks

## 0.8.2 — 2026-12-20

- Dedicated phone card layout for **Flow** (`@media (max-width: 720px)`): rows stack as rounded cards with full-width titles, unclipped stage pills, hidden empty dash metadata cells, and neat action alignment.

## 0.8.1 — 2026-12-18

- Start agent, on Flow's rows and on a task, is offered in Ctrl K under "On this page" (`Start agent: T-41 …`, core's `data-cmd`, pack API 2.15; an older core ignores it). Choosing it presses the button, so a kind set to ask twice still asks.

## 0.8.0 — 2026-12-18

- **Flow** (`/tasks/flow`, first in the menu's Flow place): every task you can see on one board, with the agent on it and the PR it handed back, by stage: Review (handed back), Running, Ready, Blocked, Inbox, and Done this week. Stage tabs filter it (`?stage=`). A ready row with a repo starts an agent from the row (`tasks.start`, as on the task); one without opens the task to pick it.
- Rows on Flow and on Focus open the task beside the list on a wide screen (core's inspector, `data-peek`).
- A task's page leads with its agent (Start agent, the run, its PR); Edit folds away under the page.
## 0.7.0 — 2026-12-18

- **Start agent**: an open, shared task has a Start agent button (on its page, as `startAgentForm`, a fragment of kit parts any board can use). It posts to `/tasks/:id/start` (`tasks.start` on Settings → Writes), which re-checks the task, marks it doing, records the run as starting and opens core's New agent page with the task's prompt, where you pick the harness and where it runs (this Mac, a sandbox, a paired Mac). The prompt has the agent claim the task (`tasks_claim`: the run is then running, with its run id) and hand it back (`tasks_handoff`: its PR, and done or not).
- The run's state is data on the task (`tasks_runs`: status, run id, PR, started), read by `runStateOf`: rows show "agent working" or "handed back · PR", the task's Agent panel links the session and the PR, and Today's card counts tasks with agents and handed back. Needs the agents pack (`uses: ["agents"]`).
- Drops the Bino cards (create, status, schedule, edit, comment) and the page descriptions Bino read (Bino is gone from Dovre, pack API 2.14). The pages, MCP tools and lookups do all of it.

## 0.6.0 — 2026-12-16

- Bespoke Work & Decision tracker (`task` `T-`, `bug` `BUG-`, `pm` `PM-`, `adr` `ADR-`, `decision` `DEC-`, `audit` `AUD-`) with quick-add prefixes (`bug:`, `pm:`, `init:`, `adr:`, `dec:`, `audit:`) and `review <date>`
- Added typed relations (`blocks`, `governs`, `remediates`, `supersedes`), review-due tracking, blocked indicators, `/tasks/initiatives`, `/tasks/decisions`, `/tasks/audit`, `/tasks/export` (Markdown/JSON), and `detail-actions` host slot
- Added vertical agent context builder (`tasks_context`), `tasks_create`, execution run state (`tasks_runs`) in `tasks_claim`/`tasks_handoff`, structured `orient.brief`, idempotent `hurven_tasks` migration (`/tasks/import-hurven`), and Rex resume bridge (`/tasks/:id/rex/resume`)

## 0.5.0 — 2026-12-16

- Exposes `Pack.orient` (`brief`, `next`) and MCP tools (`next` read-only, `claim`, and `handoff` recording structured activity notes and optional PR links, never exposing private tasks).
- Needs Dovre with pack API 2.11.

## 0.4.0 — 2026-11-15

- A handover to an email address is that person's alone (pack API 2.7, `PackNeed.person`): it reads "T-4 is yours" and only they are told of it. One given to a name ("kari") isn't a sign-in, so it stays everyone's and says whose it is, as before. Each person gets their five newest handovers.
- Needs Dovre with pack API 2.7.

## 0.3.0 — 2026-11-14

- Keys on every list of tasks: j and k move down and up the rows (Enter opens the one in focus), x ticks it in the weekly review. Never while typing.
- The weekly review changes several at once: tick rows in the inbox, waiting and overdue lists, then Next, Next wk, Done or Drop. Each task is read again, changed and logged on its own; a task closed in the meantime is left alone.
- A reminder before a due date: a task due today or tomorrow shows in what needs me, and rings once as "A task is due tomorrow" (off until switched on in Settings → Notifications).
- A handover shows: a task remembers when it was given to its assignee and by whom (two new columns), its row says "@kari from ola", and on a hosted cockpit it's in what needs me for three days, ringing once as "A task was given to someone" (off until switched on). What needs me is the same for everyone on a cockpit, so the line names whose task it is. Tasks assigned before this version have no handover.

## 0.2.1 — 2026-11-14

- First run suggests it to whoever keeps tasks in their head. Nothing changes in what it does.

## 0.2.0 — 2026-11-14

- Takes My list's place (pack API 2.3, `replaces: ["todo"]`): while Tasks is on, core's My list is held off, and what reads My list (Bino, search, New work's "Also put it on My list", Slack's saved messages) reads and adds to Tasks through its `list` share, for whoever's asking. My list's items come over in one click, read through My list's share (not its table), steps under their initiative; My list keeps them, so switching Tasks off brings it back as it was. Other packs' proposals for My list show on `/tasks`, hosted too.
- On the pack SDK (`dovre/pack.ts`, `dovre/pack-testing.ts`) only: its tables are `migrations` now, its writes logged with `ctx.logged`, and whom a hook is for read with `ctx.viewer()`.
- A step's parent (`parent_id`) is used: My list's initiatives, one level. The unused `repeat` column is gone from new databases.
- Fixed: snooze and next week on an overdue or due-today task now move it to Later (it was left on Now), and a snoozed task doesn't ring or count as overdue until its day.
- Fixed: search finds my own private tasks again (still only mine).

## 0.1.0 — 2026-11-06

- First release, a prototype: tasks in Dovre's own database (`tasks_items`, `tasks_activity`, made on first use), for one person or a team on a hosted cockpit (private tasks are their maker's alone).
- `/tasks` (Now, Next, Waiting, Inbox, Later; area and person filters; done, start, +1d, next week in one click), `/tasks/T-42` (fields, Markdown notes, links, activity and comments) and `/tasks/review` (the weekly review).
- A quick-add line read as you type: `#area`, `!high`/`!low`, `@person`, a date at the end (do on) or `due <date>` anywhere, `waiting:` first. Dates as core's My list reads them, Norwegian too.
- A Today card, a dock (T), needs for overdue tasks (ring `tasks-overdue`, off until switched on), Bino's lines, lookups (`list`, `search`, `task`) and acts (`create`, `status`, `schedule`, `edit`, `comment`), shared tasks only.
- Copies My list's items in one click (they stay on My list), and shows other packs' My list proposals.
