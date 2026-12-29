/**
 * DuckDB's page (../dovre2.ts), run by Dovre in the pack's part of it, after ../../page/kit.js: what's
 * open on the left, a query and its rows on the right. Everything shown goes in as text. Rows are in this
 * page's memory only, and go with it.
 */
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
const WORDS = [...SQL_WORDS].filter((w) => w.length > 2);
const TYPES = [[/STRUCT|LIST|MAP|JSON|\[\]/i, "{ }"], [/INT|DOUBLE|FLOAT|REAL|DECIMAL|NUMERIC/i, "123"], [/CHAR|TEXT|STRING|UUID/i, "abc"], [/DATE|TIME|INTERVAL/i, "date"], [/BOOL/i, "y/n"], [/BLOB/i, "bin"]];
const short = (type) => TYPES.find(([rule]) => rule.test(type))?.[1] ?? type.toLowerCase().slice(0, 6);
const csv = (columns, rows) => [columns, ...rows].map((r) => r.map((v) => (v === null ? "" : /[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)).join(",")).join("\r\n");
/** Long numbers are told apart past what a number here can hold. */
function compare(a, b) {
  if (a === b) return 0;
  if (NUMBER.test(a) && NUMBER.test(b)) {
    if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;
    return Number(a) - Number(b);
  }
  return a.localeCompare(b);
}

export default function ({ root, call, signal, onChange, motion: given }) {
  const motion = moving(given);
  let all = { sources: [], asked: [], accept: [] };
  let source; // The id of the one a query goes to.
  let table; // The id of the one that's shown.
  let running;
  let starter = ""; // What the editor was filled with. Anything else in it was typed.
  /** Columns found by looking, for files, by table id. */
  const learned = new Map();

  // ── What's open ──
  const tree = el("nav", { class: "open-list", "aria-label": "What's open" });
  const path = el("input", { type: "text", placeholder: "C:\\data\\sales.parquet", "aria-label": "A file or folder to open", autocomplete: "off", spellcheck: "false" });
  const pathSaid = el("p", { class: "problem", role: "alert", hidden: true });
  const opener = el("form", { class: "opener", onsubmit: openPath }, path, el("button", { type: "submit", class: "small" }, "Open"));
  const side = el("div", { class: "side" }, opener, pathSaid, tree);

  async function openPath(e) {
    e.preventDefault();
    if (!path.value.trim()) return path.focus();
    const button = opener.querySelector("button");
    button.disabled = true;
    let no;
    try { await during(opener, call("open", path.value, { onValue: (v) => { no = v?.no; } })); } catch (err) { no ??= err.message; }
    button.disabled = false;
    if (signal.aborted) return;
    pathSaid.hidden = !no;
    pathSaid.textContent = no ?? "";
    if (no) return nudge(motion, path);
    path.value = "";
    await list();
  }

  const find = (id) => { for (const s of all.sources) for (const t of s.tables) if (t.id === id) return { s, t }; };
  const lone = (s) => s.kind === "File" && s.tables.length === 1;
  const folded = new Set();
  let listed = "";

  async function list() {
    let got;
    const off = later(() => {
      if (listed || signal.aborted) return;
      tree.replaceChildren(ghosts("Looking at what's open", "ghost-list", ...shapes(5, "ghost-row", "")));
      result.replaceChildren(rowGhosts());
    });
    try { got = await call("list"); } catch (err) {
      off();
      if (!signal.aborted && !listed) rest();
      if (!signal.aborted && !listed) tree.replaceChildren(el("p", { class: "problem", role: "alert" }, err.message));
      return;
    }
    off();
    const before = new Set(all.sources.map((s) => s.id));
    const first = !listed;
    all = got;
    const said = JSON.stringify([got.sources, table]);
    if (said !== listed) {
      listed = said;
      drawList(first ? () => true : (s) => !before.has(s.id));
    }
    shell.classList.toggle("none", !all.sources.length);
    if (!all.sources.some((s) => s.id === source)) { source = all.sources[0]?.id; }
    drawAsked();
    drawInto();
    const start = got.landed && (find(got.landed) ? got.landed : all.sources.find((s) => s.id === got.landed)?.tables[0]?.id);
    if (start) return show(start);
    if (table && !find(table)) { table = undefined; rest(); }
    // Something to look at, without asking for it.
    if (first && !table && all.sources[0]?.tables.length === 1) return show(all.sources[0].tables[0].id);
    if (first) rest();
  }

  function drawList(isNew) {
    const total = all.sources.reduce((n, s) => n + s.tables.length, 0);
    const q = filter.value.trim().toLowerCase();
    const row = (s, t, more = {}) => el("button", { type: "button", class: "table-row", "aria-current": String(t.id === table), onclick: () => show(t.id), title: t.name, ...more }, icon("table"), el("span", {}, lone(s) ? s.label : t.name), el("small", {}, t.size === undefined ? String(t.cols.length || "") : size(t.size)));
    const nodes = all.sources.map((s) => {
      const tables = q ? s.tables.filter((t) => t.name.toLowerCase().includes(q)) : s.tables;
      if (q && !tables.length) return undefined;
      const off = remover(s);
      const said = s.error ? el("p", { class: "problem" }, s.error) : s.stale && el("p", { class: "quiet" }, "May miss the newest: its app can keep its last writes in a file beside the original. Open its path to have those too.");
      if (lone(s)) return el("div", { class: "source lone", "data-id": s.id }, el("div", { class: "source-head" }, row(s, s.tables[0]), off), said);
      const open = q || !folded.has(s.id);
      return el("div", { class: "source", "data-id": s.id },
        el("div", { class: "source-head" },
          el("button", { type: "button", class: "source-name", "aria-expanded": String(Boolean(open)), title: s.path ?? "A copy of what you dropped", onclick: () => { folded[folded.has(s.id) ? "delete" : "add"](s.id); drawList(() => false); } }, icon("right"), el("span", {}, s.label), el("small", {}, s.kind)), off),
        said,
        open && el("div", { class: "tables" }, ...tables.map((t) => row(s, t)), s.more && el("p", { class: "quiet" }, "There are more. A query reaches them."), !tables.length && !s.error && el("p", { class: "quiet" }, "Nothing in it.")));
    }).filter(Boolean);
    filter.hidden = total < 9;
    tree.replaceChildren(...(all.sources.length ? [el("div", { class: "panel-head" }, el("h3", {}, plural(total, "table", "tables")), el("div", { class: "end" }, again)), filter, ...nodes] : []));
    settle(motion, nodes.filter((n) => isNew(all.sources.find((s) => s.id === n.dataset.id))));
  }
  const filter = el("input", { type: "text", class: "narrow", placeholder: "Find a table", "aria-label": "Find a table", autocomplete: "off", spellcheck: "false", hidden: true, oninput: () => { drawList(() => false); filter.focus(); } });
  const again = el("button", { type: "button", class: "small", onclick: async () => {
    again.disabled = true;
    again.classList.add("turning");
    await call("look").catch(() => {});
    if (signal.aborted) return;
    again.disabled = false;
    again.classList.remove("turning");
    listed = "";
    list();
  } }, icon("again"), "Look again");

  /** Asks on the button itself before it goes. */
  function remover(s) {
    const what = s.until ? "Delete the copy" : "Take off the list";
    const button = el("button", { type: "button", class: "bare off", "aria-label": `${what}: ${s.label}`, title: s.until ? `${what}. The file you dropped stays where it was. Kept until ${new Date(s.until).toISOString().slice(0, 10)}.` : `${what}. The file isn't touched.`,
      onblur: () => { if (button.sure && !button.disabled) { button.sure = false; button.className = "bare off"; button.replaceChildren(icon("x")); } },
      onclick: async () => {
        if (!button.sure) { button.sure = true; button.className = "small danger"; button.replaceChildren(s.until ? "Delete copy?" : "Take off?"); return; }
        button.disabled = true;
        await during(button.closest(".source-head"), call("remove", s.id)).catch(() => {});
        if (!signal.aborted) list();
      } }, icon("x"));
    return button;
  }

  // ── The query ──
  const into = el("span", { class: "into" });
  const run = el("button", { type: "button", class: "primary run", onclick: () => (running ? running.abort() : ask()) });
  const runs = (on) => { run.classList.toggle("primary", !on); run.replaceChildren(icon(on ? "stop" : "play"), el("span", {}, on ? "Stop" : "Run"), ...(on ? [] : [el("kbd", {}, runKeys())])); };
  const code = editor({ lang: "sql", label: "SQL", placeholder: "SELECT …", complete: offers });
  const earlier = el("div", { class: "earlier" });
  const query = el("div", { class: "panel query", onkeydown: (e) => { if (isRun(e)) { e.preventDefault(); if (!running) ask(); } } },
    el("div", { class: "panel-head" }, el("h3", {}, "Query"), into, el("div", { class: "end" }, run)), code.node, earlier);
  const result = el("div", { class: "result" });

  const here = () => all.sources.find((s) => s.id === source);
  const colsOf = (t) => (t.cols.length ? t.cols : learned.get(t.id) ?? []);
  /** Tables and columns first, those of what the query names before the rest, then SQL's own words. */
  function offers(word, before) {
    const s = here();
    if (!s) return [];
    const q = word.toLowerCase();
    const text = code.value.toLowerCase();
    const cols = (list) => list.flatMap((t) => colsOf(t).map(([name, type]) => ({ text: plain(name), note: short(type), low: name.toLowerCase() })));
    const owner = /([\w$]+|"[^"]+")\.[\w$]*$/.exec(before)?.[1].replaceAll('"', "").toLowerCase();
    const named = s.tables.filter((t) => text.includes(t.sql.toLowerCase().replaceAll('"', "").split(".").at(-1)) || text.includes(t.sql.toLowerCase()));
    if (owner) {
      const t = s.tables.find((x) => x.sql.replaceAll('"', "").toLowerCase().split(".").at(-1) === owner)
        ?? s.tables.find((x) => new RegExp(`${x.sql.replaceAll('"', "").split(".").at(-1).replace(/\W/g, "\\$&")}"?\\s+(as\\s+)?${owner.replace(/\W/g, "\\$&")}\\b`, "i").test(code.value));
      return t ? cols([t]).filter((c) => c.low.startsWith(q)) : [];
    }
    const seen = new Set();
    const names = s.tables.map((t) => ({ text: bare(t.sql), note: "table", low: t.name.toLowerCase() }));
    const up = word === word.toUpperCase() && /[A-Z]/.test(word);
    const words = WORDS.map((w) => ({ text: up ? w.toUpperCase() : w, note: "", low: w }));
    const wanted = /\b(from|join)\s+[\w$]*$/i.test(before) ? names : [...cols(named), ...names, ...words];
    return wanted.filter((x) => (x.low.startsWith(q) || (q.length > 2 && x.low.includes(q))) && x.low !== q && !seen.has(x.text) && seen.add(x.text));
  }
  const plain = (name) => (/^[a-z_]\w*$/i.test(name) && !SQL_WORDS.has(name.toLowerCase()) ? name : `"${name.replaceAll('"', '""')}"`);
  /** A quoted name without the quotes it doesn't need. */
  const bare = (sql) => sql.split(".").map((p) => (/^"[a-z_]\w*"$/i.test(p) && !SQL_WORDS.has(p.slice(1, -1).toLowerCase()) ? p.slice(1, -1) : p)).join(".").replace(/^main\./, "");

  function drawInto() {
    if (into.said === JSON.stringify([source, all.sources.map((s) => [s.id, s.label])])) return;
    into.said = JSON.stringify([source, all.sources.map((s) => [s.id, s.label])]);
    into.replaceChildren(...(all.sources.length > 1
      ? [el("select", { "aria-label": "In", onchange: (e) => { source = e.target.value; drawInto(); } }, ...all.sources.map((s) => el("option", { value: s.id, selected: s.id === source }, s.label)))]
      : [all.sources[0]?.label ?? ""]));
  }
  function drawAsked() {
    const list = all.asked.slice(0, 20);
    earlier.replaceChildren(...(list.length ? [
      ...list.map((q) => el("button", { type: "button", class: "small asked", title: `${q.sql}\n\nin ${q.label}`, onclick: () => { source = q.source; drawInto(); code.set(q.sql); ask(); } }, q.sql.replace(/\s+/g, " "))),
      el("button", { type: "button", class: "bare", "aria-label": "Forget these queries", title: "Forget these queries", onclick: async () => { await call("forget").catch(() => {}); if (!signal.aborted) refresh(); } }, icon("x")),
    ] : []));
  }
  const refresh = () => list();

  // ── Rows ──
  const rowGhosts = () => el("div", { class: "panel" }, ghosts("Looking at what's open", "ghost-grid", ...shapes(7, "ghost-line", "", "", "")));
  function rest() {
    result.replaceChildren(el("div", { class: "panel empty" }, icon("table"), el("p", { class: "quiet" }, "Pick a table, or run a query.")));
  }
  /** Asks, with the wait drawn if there is one, and what's there left dimmed until the answer comes. */
  async function asking(title, name, input) {
    running?.abort();
    const mine = (running = new AbortController());
    runs(true);
    result.classList.add("stale");
    const wait = waiting({ motion, signal, title });
    // Most answers come at once, and a wait that flashes by is only noise.
    const slow = setTimeout(() => { result.classList.remove("stale"); result.replaceChildren(el("div", { class: "panel" }, wait.node)); }, 250);
    let got;
    try { got = await call(name, input, { signal: mine.signal }); } catch (err) { got = { error: mine.signal.aborted ? "Stopped." : err.message }; }
    clearTimeout(slow);
    wait.stop();
    if (signal.aborted || running !== mine) return undefined;
    running = undefined;
    runs(false);
    result.classList.remove("stale");
    return got;
  }

  async function show(id) {
    const at = find(id);
    if (!at) return;
    table = id;
    source = at.s.id;
    drawInto();
    for (const b of tree.querySelectorAll(".table-row")) b.setAttribute("aria-current", "false");
    folded.delete(at.s.id);
    drawList(() => false);
    if (!code.value.trim() || code.value === starter) code.set(starter = `SELECT *\nFROM ${bare(at.t.sql)}\nLIMIT 100`);
    const got = await asking(`Reading ${lone(at.s) ? at.s.label : at.t.name}`, "table", id);
    if (!got) return;
    if (got.about) learned.set(id, got.about.map((c) => [c.name, c.type]));
    drawRows(got, { title: lone(at.s) ? at.s.label : at.t.name, about: got.about ?? at.t.cols.map(([name, type]) => ({ name, type })), first: true });
  }
  async function ask() {
    if (!code.value.trim()) { code.input.focus(); return nudge(motion, code.node); }
    if (!source) return;
    const engine = here()?.engine ?? "DuckDB";
    const got = await asking(`Asking ${engine}`, "run", { source, sql: code.value });
    if (!got) return;
    table = undefined;
    for (const b of tree.querySelectorAll(".table-row")) b.setAttribute("aria-current", "false");
    drawRows(got, { title: "Answer" });
    if (result.getBoundingClientRect().top > innerHeight - 160) result.scrollIntoView({ block: "start", behavior: "smooth" });
    await list();
  }

  function drawRows(got, { title, about, first }) {
    if (got.error !== undefined) {
      const said = el("div", { class: "panel", role: "alert" }, el("div", { class: "head" }, el("span", { class: `pill ${got.error === "Stopped." ? "" : "bad"}` }, got.by ? `${got.by} said no` : got.error === "Stopped." ? "Stopped" : "That didn't work")), got.error !== "Stopped." && el("pre", { class: "said" }, got.error));
      result.replaceChildren(said);
      return settle(motion, said.children);
    }
    const facts = [
      first ? `First ${plural(got.rows.length, "row", "rows")}` : got.more ? `The first ${got.rows.length} rows. There are more.` : plural(got.rows.length, "row", "rows"),
      plural(got.columns.length || about?.length || 0, "column", "columns"), ...(got.facts ?? []).map(([k, v]) => `${k}: ${NUMBER.test(v) ? Number(v).toLocaleString("en") : v}`), took(got.ms),
    ];
    const shown = el("div", { class: "shown" });
    const tools = el("div", { class: "tools" });
    const types = new Map(about?.map((c) => [c.name, c.type]));
    const views = {
      rows() {
        if (!got.rows.length) return [el("p", { class: "quiet" }, "No rows.")];
        tools.append(copyButton(() => csv(got.columns, got.rows), "Copy as CSV"));
        return grid(got.columns, got.rows, types);
      },
      columns: () => [el("div", { class: "cols" }, ...about.map((c) => el("button", { type: "button", class: "col", title: "Put it in the query", onclick: () => code.insert(plain(c.name)) },
        el("strong", {}, c.name), el("span", {}, c.type), el("small", {}, [c.nulls !== undefined && `${Number(c.nulls).toLocaleString("en")} nulls`, c.lo !== undefined && `${c.lo} to ${c.hi}`].filter(Boolean).join(" · ")))))],
    };
    const pick = (key) => { tools.replaceChildren(); shown.replaceChildren(...views[key]()); motion.animate(shown, [{ opacity: 0 }, { opacity: 1 }], 180); };
    const tabs = about?.length > 0 && choice({ motion, tabs: true, label: title, value: "rows", options: [{ key: "rows", label: "Rows" }, { key: "columns", label: "Columns", count: about.length }], onpick: pick });
    const panel = el("div", { class: "panel" },
      el("div", { class: "head", role: "status" }, el("h2", {}, title), el("span", { class: "facts" }, ...facts.map((f) => el("span", {}, f)))),
      el("div", { class: "bar" }, tabs && tabs.node, tools), shown);
    result.replaceChildren(panel);
    pick("rows");
    settle(motion, panel.querySelectorAll(".head, .bar, tbody tr:nth-child(-n+14)"), { step: 14, from: 5, ms: 220 });
  }

  /** A table that sorts by its headers. A value that doesn't fit is read under it. */
  function grid(columns, rows, types) {
    const number = columns.map((c, i) => rows.some((r) => r[i] !== null) && rows.every((r) => r[i] === null || NUMBER.test(r[i])));
    let by = -1, down = false;
    const body = el("tbody");
    const whole = el("div", { class: "whole", hidden: true });
    const heads = columns.map((c, i) => el("th", { scope: "col", class: number[i] ? "num" : undefined }, el("button", { type: "button", title: types.get(c), onclick: () => sort(i) }, el("span", {}, c), types.has(c) && el("small", {}, short(types.get(c))), el("i", { "aria-hidden": "true" }))));
    function fill(order) {
      body.replaceChildren(...order.map((r, n) => el("tr", {}, el("th", { scope: "row" }, String(n + 1)), ...r.map((v, i) => el("td", { class: number[i] ? "num" : undefined, tabindex: "-1" }, v === null ? el("i", {}, "NULL") : v.length > 300 ? `${v.slice(0, 300)}…` : v)))));
      body.order = order;
    }
    function sort(i) {
      if (by !== i) { by = i; down = false; } else if (!down) down = true; else by = -1;
      heads.forEach((h, n) => h.setAttribute("aria-sort", n !== by ? "none" : down ? "descending" : "ascending"));
      // NULLs last, whichever way it goes.
      fill(by < 0 ? rows : [...rows].sort((a, b) => (a[by] === null ? 1 : 0) - (b[by] === null ? 1 : 0) || (a[by] === null ? 0 : compare(a[by], b[by]) * (down ? -1 : 1))));
    }
    let at;
    function read(cell) {
      at?.classList.remove("at");
      if (!cell) { whole.hidden = true; return; }
      at = cell;
      cell.classList.add("at");
      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "nearest", inline: "nearest" });
      const i = cell.cellIndex - 1, value = body.order[cell.parentElement.rowIndex - 1][i];
      const json = value !== null && /^\s*[[{]/.test(value) ? jsonNodes(value) : undefined;
      whole.hidden = false;
      whole.replaceChildren(el("div", { class: "panel-head" }, el("h3", {}, columns[i]), types.has(columns[i]) && el("small", { class: "quiet" }, types.get(columns[i])), el("div", { class: "end" }, value !== null && copyButton(value), el("button", { type: "button", class: "bare", "aria-label": "Close", onclick: () => read() }, icon("x")))),
        json && holds(json) ? jsonTree(json, { motion }).node : el("pre", { class: "said" }, value ?? "NULL"));
    }
    fill(rows);
    const node = el("div", { class: "grid", tabindex: "0", role: "region", "aria-label": "Rows",
      onclick: (e) => { if (!String(getSelection())) { const cell = e.target.closest("td"); if (cell) read(cell); } },
      onkeydown: (e) => {
        if (e.key === "Escape" && !whole.hidden) { e.stopPropagation(); return read(); }
        const step = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
        if (!step || e.target.closest("thead") || !at?.isConnected || whole.hidden) return;
        const cell = body.rows[at.parentElement.rowIndex - 1 + step[0]]?.cells[at.cellIndex + step[1]];
        e.preventDefault();
        if (cell?.tagName === "TD") read(cell);
      } }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { "aria-label": "Row" }), ...heads)), body));
    return [node, whole];
  }

  const hello = el("div", { class: "panel hello" }, icon("table"), el("h2", {}, "Open something to look inside"), el("p", { class: "quiet" }, "Drop a CSV, Parquet, JSON, DuckDB or SQLite file anywhere on this page. Dovre keeps a copy on this machine for a week, or until you delete it."), el("p", { class: "quiet" }, "For a folder, a big file or one that changes, open its path. It's read where it is, and never written to."));
  const shell = el("div", { class: "duck" }, side, el("div", { class: "desk" }, hello, query, result));
  root.append(shell);
  runs(false);
  rest();
  list();
  onChange(() => list());
}
