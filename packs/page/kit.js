/**
 * What the packs' own pages share. No imports and no exports: kit.ts puts it before a page's own script.
 * Everything shown goes in as text. The text is in place before anything moves, so nothing waits for motion.
 */

// ── Elements ──

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids.flat().filter((x) => x !== undefined && x !== null && x !== false && x !== ""));
  return node;
}

const ICONS = {
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.6 10.6 14 14",
  copy: "M6 6V3.5A1.5 1.5 0 0 1 7.5 2h5A1.5 1.5 0 0 1 14 3.5v5A1.5 1.5 0 0 1 12.5 10H10M3.5 6h5A1.5 1.5 0 0 1 10 7.5v5A1.5 1.5 0 0 1 8.5 14h-5A1.5 1.5 0 0 1 2 12.5v-5A1.5 1.5 0 0 1 3.5 6Z",
  check: "M3 8.5 6.5 12 13 4.5", x: "M4 4l8 8M12 4l-8 8", plus: "M8 3v10M3 8h10", right: "M6 3.5 10.5 8 6 12.5", stop: "M4.5 4.5h7v7h-7z",
  go: "M3 8h9.5M8.5 4l4 4-4 4", again: "M13.5 8A5.5 5.5 0 1 1 11.8 4M13.5 2v3h-3", back: "M10 3.5 5.5 8 10 12.5",
  keep: "M4.5 2.5h7v11L8 10.8 4.5 13.5z",
  table: "M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6", play: "M5 3.5v9l7-4.5z", key: "M8.500 10.500a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM7.700 8.300 13.500 2.500M10.500 5.500l2 2",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

const size = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} bytes`);
const took = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms * 10) / 10} ms`);
const plural = (n, one, many) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const mac = () => /Mac|iP(hone|ad)/.test(navigator.platform);
const runKeys = () => (mac() ? "⌘↵" : "Ctrl ↵");
const isRun = (e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing;

// ── Motion ──

/** Dovre's motion, or none of it on a Dovre that doesn't hand it out yet. */
const moving = (motion) => motion ?? { animate() {}, paint() {}, count(node, text) { if (node.textContent !== text) node.textContent = text; } };

/** Lets things settle in place, one just after the other. */
function settle(motion, nodes, { step = 28, from = 8, ms = 300 } = {}) {
  [...nodes].slice(0, 24).forEach((node, i) => motion.animate(node, [{ opacity: 0, transform: `translateY(${from}px)` }, { opacity: 1, transform: "none" }], ms, i * step));
}
/** Points at what's missing. */
const nudge = (motion, node) => motion.animate(node, [{ transform: "none" }, { transform: "translateX(-5px)" }, { transform: "translateX(4px)" }, { transform: "translateX(-2px)" }, { transform: "none" }], 300);

/** A walk along a ridge that goes on for as long as it takes, so it promises no share of the way. */
function walk({ w, h, t, line, dot, accent, muted }) {
  const s = t / 1000;
  const height = (x, far) => {
    const u = (x + s * 46 / far) / 74 * far;
    return h * (0.6 - 0.2 / far) + (Math.sin(u * 0.62) * 0.2 + Math.sin(u * 1.37 + far) * 0.1 + Math.sin(u * 2.9) * 0.03) * h;
  };
  const steps = Math.min(160, Math.max(40, Math.round(w / 7)));
  for (const far of [2.6, 1.8]) line((x) => [x, height(x, far)], 0, w, muted, 1, far > 2 ? 0.16 : 0.26, steps);
  const at = w * 0.42 * (1 - Math.exp(-s * 1.4));
  line((x) => [x, height(x, 1)], 0, w, accent, 1.2, 0.2, steps);
  line((x) => [x, height(x, 1)], 0, at, accent, 1.8, 0.95, steps);
  dot(at, height(at, 1), 7 + Math.sin(s * 3.2) * 2.5, accent, 0.16);
  dot(at, height(at, 1), 3.2, accent);
}

/** Says that something is on its way and for how long it has been. `stop` when it isn't any more. */
function waiting({ motion, signal, title, note }) {
  const range = el("div", { class: "walk", "aria-hidden": "true" });
  const clock = el("span", { class: "clock", "aria-hidden": "true" }, "0.0 s");
  const more = el("p", { class: "quiet" }, note ?? "");
  const node = el("div", { class: "waiting" }, range, el("div", { class: "waiting-text" }, el("strong", { role: "status" }, title), clock), more);
  const began = performance.now();
  let drawn;
  const draw = () => {
    drawn?.cancel();
    if (!document.hidden && node.isConnected) drawn = motion.paint(range, "walk", Infinity, walk);
  };
  const tick = setInterval(() => { clock.textContent = `${((performance.now() - began) / 1000).toFixed(1)} s`; }, 100);
  requestAnimationFrame(draw);
  // Hiding the page ends every effect.
  document.addEventListener("visibilitychange", draw);
  const stop = () => {
    clearInterval(tick);
    document.removeEventListener("visibilitychange", draw);
    drawn?.cancel();
  };
  signal.addEventListener("abort", stop, { once: true });
  return { node, stop, say: (text) => { more.textContent = text; } };
}

/** Most answers come at once, and something that flashes by is only noise. */
const SOON = 250;
/** Calls `show` if it takes a while. What comes back calls it off. */
function later(show) {
  const timer = setTimeout(show, SOON);
  return () => clearTimeout(timer);
}
/** A moving line along `node` until `asked` has its answer, and no longer than the last one asked. Gives `asked` back. */
function during(node, asked) {
  node.asked = asked;
  const off = later(() => node.classList.add("busy"));
  const done = () => { off(); if (node.asked === asked) { node.asked = undefined; node.classList.remove("busy"); } };
  asked.then(done, done);
  return asked;
}
/** Faint shapes where things will be, so nothing jumps when they come. `said` is for who can't see them. */
const ghosts = (said, kind, ...shapes) => el("div", { class: "ghosts", role: "status" }, el("span", { class: "unseen" }, said), el("div", { class: kind, "aria-hidden": "true" }, ...shapes));
/** `n` shapes, each as wide as a word or two and no two beside each other alike. */
const shapes = (n, kind, ...inside) => Array.from({ length: n }, (_, i) => {
  const node = el("div", { class: `ghost ${kind}` }, ...inside.map((k) => el("i", { class: k })));
  node.style.setProperty("--wide", `${[62, 84, 48, 73, 56, 90, 67][i % 7]}%`);
  node.style.setProperty("--turn", `${i * 70}ms`);
  return node;
});

// ── Lists that change while they're looked at ──

/**
 * Has `into` show `items` in order, keeping the node of each one that was there, so focus and what's open
 * stay. `make(item)` gives a node, and `update(node, item)` what changed. The new ones come back.
 */
function keyed(into, items, key, make, update) {
  const had = new Map([...into.children].filter((n) => n.key !== undefined).map((n) => [n.key, n]));
  const fresh = [];
  let at = into.firstElementChild;
  for (const item of items) {
    const k = key(item);
    let node = had.get(k);
    if (node) had.delete(k);
    else { node = make(item); node.key = k; fresh.push(node); }
    update?.(node, item);
    if (node === at) at = at.nextElementSibling;
    else into.insertBefore(node, at);
  }
  for (const node of had.values()) node.remove();
  return fresh;
}

// ── Controls ──

/** A few choices side by side, with the picked one's ground sliding between them. */
function choice({ motion, label, options, value, onpick, tabs, extra }) {
  const role = tabs ? { role: "tab" } : { type: "button" };
  const buttons = new Map(options.map((o) => [o.key, el("button", { type: "button", ...role, title: o.title, onclick: () => { set(o.key); onpick(o.key); } }, o.label, o.count !== undefined && el("small", {}, String(o.count)))]));
  const node = el("div", { class: tabs ? "choice" : `choice${extra ? ` ${extra}` : ""}`, role: tabs ? "tablist" : "group", "aria-label": label,
    onkeydown: tabs && ((e) => {
      const keys = [...buttons.keys()], step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = keys[(keys.indexOf(now) + step + keys.length) % keys.length];
      set(next); onpick(next); buttons.get(next).focus();
    }) }, ...buttons.values());
  let now;
  function set(key) {
    const old = buttons.get(now), next = buttons.get(key);
    if (!next || now === key) return;
    now = key;
    for (const [k, b] of buttons) {
      b.setAttribute(tabs ? "aria-selected" : "aria-pressed", String(k === key));
      if (tabs) b.tabIndex = k === key ? 0 : -1;
    }
    if (!old?.isConnected) return;
    const a = old.getBoundingClientRect(), b = next.getBoundingClientRect();
    const ground = el("span", { class: "choice-ground", "aria-hidden": "true" });
    next.prepend(ground);
    const slid = motion.animate(ground, [{ transform: `translateX(${a.left - b.left}px) scaleX(${a.width / b.width})` }, { transform: "none" }], 260);
    if (!slid) ground.remove();
    else slid.finished.catch(() => {}).then(() => ground.remove());
  }
  set(value);
  return { node, set, get value() { return now; } };
}

function copyButton(text, label = "Copy") {
  const said = el("span", {}, label);
  const button = el("button", { type: "button", class: "small", onclick: async () => {
    const ok = await copy(typeof text === "function" ? text() : text);
    button.firstChild.replaceWith(icon(ok ? "check" : "x"));
    said.textContent = ok ? "Copied" : "Not copied";
    clearTimeout(button.back);
    button.back = setTimeout(() => { button.firstChild.replaceWith(icon("copy")); said.textContent = label; }, 1400);
  } }, icon("copy"), said);
  return button;
}
const copy = (text) => navigator.clipboard.writeText(text).then(() => true, () => false);

// ── Colouring: what something is, never how it went ──

const SQL_WORDS = new Set("select from where and or not in is null as on join left right inner outer full cross using group by order having limit offset with recursive union all intersect except distinct case when then else end between like ilike exists cast asc desc nulls first last over partition qualify sample unnest lateral values true false filter window rows range preceding following current row".split(" "));

/** `[kind, text]` for all of `text`, in order. Whatever isn't known is there as it is. */
function tokens(text, lang) {
  const out = [];
  const rule = lang === "sql"
    ? /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|(\s+)|([^\s\w])/g
    : /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\b\d[\d.eE+-]*)|\b(true|false|null)\b|(\s+)|([^\s"])/g;
  let end = 0;
  for (const m of text.matchAll(rule)) {
    if (m.index > end) out.push(["", text.slice(end, m.index)]);
    end = m.index + m[0].length;
    if (lang === "sql") out.push([m[1] ? "note" : m[2] ? "str" : m[3] ? "key" : m[4] ? "num" : m[5] ? (SQL_WORDS.has(m[5].toLowerCase()) ? "word" : "") : m[7] ? "mark" : "", m[0]]);
    else if (m[1] !== undefined) { out.push([m[2] ? "key" : "str", m[1]]); if (m[2]) out.push(["mark", m[2]]); }
    else out.push([m[3] ? "num" : m[4] ? "word" : m[6] ? "mark" : "", m[0]]);
  }
  if (end < text.length) out.push(["", text.slice(end)]);
  return out;
}
const coloured = (text, lang) => tokens(text, lang).map(([kind, t]) => (kind ? el("span", { class: `t-${kind}` }, t) : document.createTextNode(t)));

// ── Editor ──

const MAX_COLOURED = 40_000;

/**
 * A field for code: it grows with what's in it and is coloured while you type. `complete(word, before)`
 * gives what could come next, as `{ text, note }`; Tab takes one.
 */
function editor({ value = "", lang, label, placeholder, complete, oninput, lines = 4 }) {
  const under = el("pre", { "aria-hidden": "true" });
  const input = el("textarea", { "aria-label": label, placeholder, spellcheck: "false", autocomplete: "off", autocapitalize: "off", wrap: "soft" });
  const list = el("div", { class: "offers", role: "listbox", hidden: true });
  const node = el("div", { class: "editor" }, el("div", { class: "editor-in" }, under, input), list);
  node.style.setProperty("--lines", String(lines));
  let offers = [], at = 0, moved = false;

  function draw() {
    const text = input.value;
    const plain = text.length > MAX_COLOURED;
    node.classList.toggle("plain", plain);
    // The last line has to have its height, also while it's empty.
    under.replaceChildren(...(plain || !lang ? [text] : coloured(text, lang)), "\n");
  }
  const close = () => { offers = []; list.hidden = true; input.removeAttribute("aria-activedescendant"); };
  function offer() {
    const before = input.value.slice(0, input.selectionStart);
    const word = /[\w$]+$/.exec(before)?.[0] ?? "";
    const after = /\w/.test(input.value[input.selectionStart] ?? "");
    offers = complete && !after && (word || /\w\.$/.test(before)) ? complete(word, before).slice(0, 8) : [];
    if (!offers.length) return close();
    at = 0;
    moved = false;
    list.replaceChildren(...offers.map((o, i) => el("div", { role: "option", id: `offer-${i}`, class: "offer", onmousedown: (e) => { e.preventDefault(); take(i); } }, el("span", {}, o.text), o.note && el("small", {}, o.note))), el("p", { class: "quiet" }, "Tab takes it"));
    list.hidden = false;
    pick(0);
    place(before.length - word.length);
  }
  function pick(i) {
    at = i;
    [...list.querySelectorAll(".offer")].forEach((o, n) => o.setAttribute("aria-selected", String(n === i)));
    input.setAttribute("aria-activedescendant", `offer-${i}`);
  }
  /** Under the word, which the coloured text below the field has in the same spot. */
  function place(offset) {
    const range = document.createRange();
    const texts = document.createTreeWalker(under, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let t = texts.nextNode(); t; t = texts.nextNode()) {
      if (left <= t.length) { range.setStart(t, left); break; }
      left -= t.length;
    }
    const word = range.getBoundingClientRect(), box = node.getBoundingClientRect();
    list.style.left = `${Math.max(0, Math.min(word.left - box.left, box.width - 260))}px`;
    list.style.top = `${word.bottom - box.top + 4}px`;
  }
  function take(i) {
    const before = input.value.slice(0, input.selectionStart);
    const word = /[\w$]*$/.exec(before)[0];
    input.focus();
    input.setSelectionRange(before.length - word.length, before.length);
    insert(offers[i].text);
    close();
  }
  /** As if it was typed, so it can be undone. */
  function insert(text) {
    input.focus();
    if (!document.execCommand("insertText", false, text)) {
      input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  input.addEventListener("input", () => { draw(); offer(); oninput?.(); });
  input.addEventListener("blur", close);
  input.addEventListener("click", close);
  input.addEventListener("keydown", (e) => {
    if (list.hidden || e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moved = true;
      pick((at + (e.key === "ArrowDown" ? 1 : offers.length - 1)) % offers.length);
    } else if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && moved && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); take(at); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key.startsWith("Arrow") || isRun(e)) close();
  });
  const set = (text) => { input.value = text; draw(); close(); };
  set(value);
  return { node, input, insert, set, get value() { return input.value; } };
}

// ── JSON as a tree ──

const MAX_DEPTH = 200;

/**
 * JSON as nodes that keep every value as it was written, since parsing would round a long number:
 * `{ kind, s, kids: [[name, node]] }`, `s` being its text. Undefined when it isn't JSON.
 */
function jsonNodes(text) {
  try { JSON.parse(text); } catch { return undefined; }
  let i = 0;
  const space = () => { while (/\s/.test(text[i] ?? "")) i++; };
  const string = () => { const from = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; return text.slice(from, ++i); };
  function value(depth) {
    space();
    const from = i, c = text[i];
    if (c === '"') return { kind: "str", s: string() };
    if (c !== "{" && c !== "[") {
      while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
      const s = text.slice(from, i);
      return { kind: /^[tfn]/.test(s) ? "word" : "num", s };
    }
    if (depth > MAX_DEPTH) throw new Error("deep");
    const kids = [];
    const close = c === "{" ? "}" : "]";
    i++;
    for (space(); text[i] !== close; space()) {
      if (text[i] === ",") { i++; continue; }
      let name = kids.length;
      if (c === "{") { name = JSON.parse(string()); space(); i++; }
      kids.push([name, value(depth + 1)]);
    }
    i++;
    return { kind: c === "{" ? "obj" : "arr", kids, s: text.slice(from, i) };
  }
  try { return value(0); } catch { return undefined; }
}
/** The names in an answer, each once with the name of what it's in. No values. */
function namesIn(root, max = 300) {
  const seen = new Map();
  (function walk(n, name, under, inList) {
    if (seen.size >= max) return;
    if (holds(n)) for (const [k, kid] of n.kids) walk(kid, k, inList ? under : name, n.kind === "arr");
    else if (typeof (inList ? under : name) === "string") { const f = inList ? [under] : under === undefined ? [name] : [name, under]; seen.set(JSON.stringify(f), f); }
  })(root);
  return [...seen.values()];
}
const holds = (n) => n?.kind === "obj" || n?.kind === "arr";
/** What a child was last time: by name, by its own id in a list where all have one, or by place. */
function before(old, node) {
  if (!old || old.kind !== node.kind || !holds(old)) return () => undefined;
  const id = ([, k]) => (k.kind === "obj" ? k.kids.find(([n]) => n === "id")?.[1].s : undefined);
  const byId = node.kind === "arr" && node.kids.length && [...node.kids, ...old.kids].every((k) => id(k) !== undefined);
  const had = new Map(old.kids.map((k) => [byId ? id(k) : k[0], k[1]]));
  return (kid) => had.get(byId ? id(kid) : kid[0]);
}
/** How many values are new, gone or not what they were. */
function changes(node, old) {
  if (!old) return 1;
  if (node.s === old.s) return 0;
  if (!holds(node) || node.kind !== old.kind) return 1;
  const was = before(old, node);
  const seen = new Set();
  let n = 0;
  for (const kid of node.kids) { const o = was(kid); if (o) seen.add(o); n += changes(kid[1], o); }
  return n + old.kids.filter(([, o]) => !seen.has(o)).length;
}

const PAGE = 100;
/** Rows opened from the start, so a long answer doesn't take the page with it. */
const OPENED = 400;

/** JSON to look around in: branches fold, a value is copied with a click or Enter, and `old` marks what's new. */
function jsonTree(root, { old, motion }) {
  const node = el("div", { class: "tree", role: "tree", "aria-label": "Answer", tabindex: "0" });
  const note = el("p", { class: "tree-said", role: "status" });
  let left = OPENED;
  let looking = "";
  let linked; // What a value leads to, as an element, once that's known.

  const has = (n, name, q) => String(name).toLowerCase().includes(q) || n.s.toLowerCase().includes(q);
  const marked = (text, kind) => {
    const at = looking ? text.toLowerCase().indexOf(looking) : -1;
    return el("span", { class: `t-${kind}` }, ...(at < 0 ? [text] : [text.slice(0, at), el("mark", {}, text.slice(at, at + looking.length)), text.slice(at + looking.length)]));
  };
  const sum = (n) => (n.kids.length ? `${n.kind === "obj" ? "{" : "["} ${n.kids.length} ${n.kind === "obj" ? "}" : "]"}` : n.kind === "obj" ? "{}" : "[]");

  // `under` is the name of what it's in; in a list, the list's.
  function row(name, n, prev, depth, inList, under) {
    const branch = holds(n) && n.kids.length > 0;
    const differs = old && n.s !== prev?.s;
    const label = name === undefined ? undefined : inList ? el("span", { class: "t-at" }, String(name)) : marked(String(name), "key");
    const line = el("div", { class: `node${differs && !branch ? " fresh" : ""}` },
      branch ? icon("right") : el("span", { class: "icon" }),
      label, label && el("span", { class: "t-mark" }, inList ? "" : ":"),
      branch ? el("span", { class: "t-sum" }, sum(n)) : holds(n) ? el("span", { class: "t-sum" }, sum(n)) : marked(n.s, n.kind),
      differs && !branch && el("small", { class: "was" }, prev ? `was ${prev.s.length > 60 ? `${prev.s.slice(0, 60)}…` : prev.s}` : "new"),
      differs && branch && prev && el("small", { class: "was dot", title: "Something in here changed" }));
    const item = el("div", { role: "treeitem", tabindex: "-1", "aria-level": String(depth + 1) }, line);
    line.addEventListener("click", () => {
      // Marking text isn't pressing.
      if (String(getSelection())) return;
      focus(item);
      if (branch) fold(item, item.getAttribute("aria-expanded") !== "true", true);
      else take(item);
    });
    item.value = n;
    item.link = () => { const to = !branch && !holds(n) && linked?.(inList ? under : name, inList ? undefined : under, n, item); if (to) line.append(to); };
    item.link();
    if (branch) {
      item.fill = () => kids(n, prev, depth + 1, inList ? under : name);
      const wants = depth === 0 || looking || (left >= n.kids.length && n.kids.length <= PAGE && depth < 6);
      item.setAttribute("aria-expanded", "false");
      if (wants && left > 0) fold(item, true);
    }
    return item;
  }
  function kids(n, prev, depth, under) {
    const group = el("div", { role: "group" });
    const was = before(prev, n);
    const shown = looking ? n.kids.filter(([name, k]) => has(k, name, looking)) : n.kids;
    // A branch whose own name matches is shown whole.
    const list = shown.length ? shown : n.kids;
    let from = 0;
    const more = () => {
      const part = list.slice(from, (from += PAGE));
      left -= part.length;
      const rows = part.map((k) => row(k[0], k[1], was(k), depth, n.kind === "arr", under));
      group.append(...rows);
      if (from < list.length) {
        const button = el("button", { type: "button", class: "small", onclick: () => { button.remove(); settle(motion, more()); } }, `Show ${Math.min(PAGE, list.length - from)} more of ${list.length - from}`);
        group.append(button);
      }
      return rows;
    };
    more();
    if (old && prev && prev.kind === n.kind && !looking) {
      const kept = new Set(n.kids.map(was));
      group.append(...prev.kids.filter(([, o]) => !kept.has(o)).slice(0, PAGE).map(([name, o]) => el("div", { class: "node gone" }, el("span", { class: "icon" }), el("span", {}, `${name}: ${holds(o) ? sum(o) : o.s}`), el("small", { class: "was" }, "gone"))));
    }
    return group;
  }
  function fold(item, open, seen) {
    if (open === (item.getAttribute("aria-expanded") === "true")) return;
    item.setAttribute("aria-expanded", String(open));
    if (!open) return item.lastChild.remove();
    const group = item.fill();
    item.append(group);
    if (seen) settle(motion, group.children, { step: 10, from: -4, ms: 180 });
  }
  function focus(item) {
    node.querySelector('[role=treeitem][tabindex="0"]')?.setAttribute("tabindex", "-1");
    node.tabIndex = -1;
    item.tabIndex = 0;
    item.focus({ preventScroll: true });
    item.firstChild.scrollIntoView({ block: "nearest" });
  }
  async function take(item) {
    const n = item.value;
    // A string without its quotes: it's going into another field.
    const ok = await copy(n.kind === "str" ? JSON.parse(n.s) : n.s);
    note.textContent = ok ? "Copied." : "The browser wouldn't copy it.";
    motion.animate(item.firstChild, [{ backgroundColor: "var(--cx-accent-wash)" }, { backgroundColor: "transparent" }], 700);
    clearTimeout(note.back);
    note.back = setTimeout(() => { note.textContent = ""; }, 1500);
  }
  node.addEventListener("focus", () => { const first = node.querySelector("[role=treeitem]"); if (first) focus(first); });
  node.addEventListener("keydown", (e) => {
    const item = e.target.closest?.("[role=treeitem]");
    if (!item || e.ctrlKey || e.metaKey || e.altKey) return;
    // A button in it takes its own keys. The way back to its row is the way in, turned around.
    if (e.target.closest("button")) {
      if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); focus(item); }
      return;
    }
    const all = [...node.querySelectorAll("[role=treeitem]")], i = all.indexOf(item);
    const open = item.getAttribute("aria-expanded");
    const to = { ArrowDown: all[i + 1], ArrowUp: all[i - 1], Home: all[0], End: all.at(-1) };
    if (e.key in to) { if (to[e.key]) focus(to[e.key]); }
    else if (e.key === "ArrowRight") { if (open === "false") fold(item, true, true); else if (open) focus(all[i + 1]); else item.querySelector(".leads")?.focus(); }
    else if (e.key === "ArrowLeft") { if (open === "true") fold(item, false); else { const up = item.parentElement.closest("[role=treeitem]"); if (up) focus(up); } }
    else if (e.key === "Enter" || e.key === " ") { if (open) fold(item, open === "false", true); else take(item); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  function draw() {
    left = OPENED;
    node.tabIndex = 0;
    if (looking && !has(root, "", looking)) return node.replaceChildren(el("p", { class: "quiet" }, "Nothing in it matches."));
    node.replaceChildren(row(undefined, root, old, 0));
  }
  draw();
  return {
    node: el("div", { class: "tree-box" }, node, note),
    /** `to(name, under, node, item)` gives what a value leads to, for what's shown and what will be. */
    link(to) { linked = to; for (const item of node.querySelectorAll("[role=treeitem]")) item.link(); },
    look(q) { looking = q.trim().toLowerCase(); draw(); },
    all(open) {
      if (!open) for (const x of node.querySelectorAll('[role=treeitem] [aria-expanded="true"]')) fold(x, false);
      else for (let n = 0, x; n < 200 && (x = node.querySelector('[aria-expanded="false"]')); n++) fold(x, true);
    },
  };
}
