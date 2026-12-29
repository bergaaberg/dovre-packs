/**
 * The HTTP pack's page (../dovre2.ts), run by Dovre in the pack's part of it. Everything shown goes in
 * as text. What's typed and answered is in this page's memory only, and goes with it.
 */
const PLACES = { local: "This machine", test: "Test" };
const SAFE = new Set(["GET", "HEAD"]);

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids.filter((x) => x !== undefined && x !== false && x !== ""));
  return node;
}

const size = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} bytes`);

export default function ({ root, call, signal, onChange }) {
  let where = "local";
  let req; // What's open, as the pack gave it.
  let form; // The fields it's typed in.
  let hits = [];
  let at = -1;
  let finding, looking, opening, sending;

  // ── Find ──
  const list = el("div", { class: "hits", id: "http-hits", role: "listbox", "aria-label": "Requests", hidden: true });
  const find = el("input", {
    type: "text", class: "find", placeholder: "Find a request, or paste a URL or a curl", "aria-label": "Find a request, or paste a URL or a curl",
    role: "combobox", "aria-expanded": "false", "aria-controls": "http-hits", "aria-autocomplete": "list", autocomplete: "off", spellcheck: "false",
    oninput: () => { looking = look(); },
    onfocus: () => hits.length && show(true),
    onkeydown: (e) => {
      if (e.key === "Escape" && !list.hidden) { e.preventDefault(); e.stopPropagation(); show(false); }
      else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hits.length) {
        e.preventDefault();
        show(true);
        mark((at + (e.key === "ArrowDown" ? 1 : hits.length - 1) + hits.length) % hits.length);
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        if (pasted(find.value)) open({ text: find.value });
        else pickFirst();
      }
    },
    // One line is all the field holds, and a curl is often several.
    onpaste: (e) => {
      const text = e.clipboardData?.getData("text") ?? "";
      if (!pasted(text)) return;
      e.preventDefault();
      find.value = text.replace(/\s*[\\^]?\r?\n\s*/g, " ").trim();
      open({ text });
    },
  });
  const pasted = (text) => /^\s*(curl\s|https?:\/\/)/i.test(text);
  const box = el("div", { class: "finder", onfocusout: (e) => { if (!box.contains(e.relatedTarget)) show(false); } }, find, list);

  function show(on) {
    list.hidden = !on;
    find.setAttribute("aria-expanded", String(on));
    if (!on) find.removeAttribute("aria-activedescendant");
  }
  function mark(i) {
    at = i;
    [...list.querySelectorAll("[role=option]")].forEach((o, n) => {
      o.setAttribute("aria-selected", String(n === i));
      if (n === i) { find.setAttribute("aria-activedescendant", o.id); o.scrollIntoView({ block: "nearest" }); }
    });
  }
  /** Enter can come before the answer to what was typed: it waits, so it never opens a hit for something else. */
  async function pickFirst() {
    const q = find.value;
    await looking;
    if (find.value === q && hits.length) open({ id: hits[Math.max(at, 0)].id });
  }
  async function look() {
    finding?.abort();
    const mine = (finding = new AbortController());
    const q = find.value;
    if (!q.trim() || pasted(q)) {
      hits = [];
      list.replaceChildren(...(q.trim() ? [el("p", { class: "quiet" }, "Press Enter to open it.")] : []));
      return show(Boolean(q.trim()));
    }
    let got;
    try {
      got = await call("find", q, { signal: mine.signal });
    } catch (err) {
      if (mine.signal.aborted) return;
      hits = [];
      list.replaceChildren(el("p", { class: "quiet" }, err.message));
      return show(true);
    }
    if (mine.signal.aborted) return;
    hits = got.hits;
    at = -1;
    list.replaceChildren(
      ...hits.map((h, i) => el("div", { class: "hit", role: "option", id: `http-hit-${i}`, "aria-selected": "false", onmousedown: (e) => e.preventDefault(), onclick: () => open({ id: h.id }) },
        verb(h.method), el("span", { class: "path" }, h.path), el("span", { class: "about" }, h.about), el("span", { class: "api" }, h.api))),
      ...(hits.length ? [] : [el("p", { class: "quiet" }, "No request matches. A whole URL works too.")]),
      ...(got.more ? [el("p", { class: "quiet" }, `${got.more} more. Another word narrows it down.`)] : []),
    );
    if (document.activeElement === find) show(true);
  }
  const verb = (m) => el("span", { class: `verb ${SAFE.has(m) ? "reads" : m === "DELETE" ? "removes" : "writes"}` }, m);

  // ── Where ──
  const places = el("div", { class: "places", role: "group", "aria-label": "Where it's sent" },
    ...Object.entries(PLACES).map(([key, label]) => el("button", { type: "button", "data-place": key, onclick: () => go(key) }, label)));
  function go(key) {
    where = key;
    for (const b of places.children) b.setAttribute("aria-pressed", String(b.dataset.place === where));
    if (form) form.base.textContent = baseText();
  }
  const baseText = () => (req.id === undefined ? "" : req.at[where] ?? `${req.api}, not known on ${PLACES[where].toLowerCase()}`);

  // ── Fill in ──
  const editor = el("div", { class: "editor" });
  const result = el("div", { class: "result" });

  async function open(what) {
    opening?.abort();
    const mine = (opening = new AbortController());
    show(false);
    let got;
    try {
      got = await call("open", what, { signal: mine.signal });
    } catch (err) {
      if (!mine.signal.aborted) say(err.message);
      return;
    }
    if (mine.signal.aborted) return;
    sending?.abort();
    if (got.no) return say(got.no);
    req = got;
    if (what.id) find.value = "";
    hits = [];
    list.replaceChildren();
    result.replaceChildren();
    draw();
    (form.gaps.find((x) => !x.input.value)?.input ?? form.button).focus();
  }
  /** Said where the answer would be, with whatever was open left as it was. */
  const say = (text) => result.replaceChildren(el("p", { class: "problem", role: "alert" }, text));

  function draw() {
    // Typed for the last request, and asked for by this one too.
    const before = new Map([...(form?.gaps ?? []), ...(form?.query ?? [])].map((x) => [x.name, x.input.value]));
    const input = (i, more) => ({ name: i.name, required: i.required, input: el("input", { type: "text", value: before.get(i.name) ?? "", title: i.about || i.name, autocomplete: "off", spellcheck: "false", ...more }) });
    const gaps = req.gaps.map((g) => input(g, { class: "gap", placeholder: g.name, "aria-label": g.name }));
    const fit = (x) => { x.input.style.width = `${Math.min(Math.max(x.input.value.length, x.name.length) + 4, 44)}ch`; };
    for (const g of gaps) { fit(g); g.input.addEventListener("input", () => fit(g)); }
    const query = req.query.map((q) => input(q, { placeholder: q.required ? "needed" : "any" }));
    const drawn = new Set();
    const path = req.path.split(/(\{[^{}/]{1,100}\})/).map((part) => {
      const g = gaps.find((x) => `{${x.name}}` === part);
      if (!g || req.id === undefined) return part;
      // The same gap twice is typed once.
      if (drawn.has(g)) return part;
      drawn.add(g);
      return g.input;
    });
    const base = el("span", { class: "base" });
    const headers = el("textarea", { rows: String(Math.min(Math.max(req.headers.split("\n").length, 2), 8)), spellcheck: "false", "aria-label": "Headers, one to a line", placeholder: "Authorization: Bearer …", value: req.headers });
    const body = req.body && el("textarea", { rows: String(Math.min(Math.max(req.body.text.split("\n").length, 3), 18)), spellcheck: "false", value: req.body.text });
    const button = el("button", { type: "submit", class: "primary" }, "Send");
    form = { gaps, query, headers, body, base, button };
    editor.replaceChildren(el("form", { onsubmit: (e) => { e.preventDefault(); sending ? sending.abort() : submit(); } },
      el("div", { class: "line" }, verb(req.method), el("span", { class: "address" }, base, ...path), button),
      req.about && el("p", { class: "quiet" }, req.about),
      query.length > 0 && el("div", { class: "query" }, ...query.map((q) => el("label", {}, q.name, q.input))),
      body && el("label", { class: "body" }, req.id === undefined ? "Body" : req.body.kind === "form" ? "Body, one name=value to a line" : req.body.text ? "Body, filled in from the API's description" : "Body", body),
      el("details", { open: /: *$/m.test(req.headers) || req.notes.some((n) => n.includes("Headers")) }, el("summary", {}, "Headers"), headers),
      ...req.notes.map((n) => el("p", { class: "quiet" }, n)),
    ));
    go(where);
  }

  // ── Send ──
  function missing() {
    const empty = [...form.gaps, ...form.query.filter((q) => q.required)].filter((x) => !x.input.value.trim());
    if (empty.length) {
      empty[0].input.focus();
      return `Fill in ${empty.map((x) => x.name).join(" and ")} first.`;
    }
    if (req.id !== undefined && !req.at[where]) return `Dovre doesn't know where ${req.api} is on ${PLACES[where].toLowerCase()}.`;
    if (req.body?.kind === "json" && form.body.value.trim()) {
      try { JSON.parse(form.body.value); } catch (err) { form.body.focus(); return `The body isn't valid JSON, so it wasn't sent. ${err.message}`; }
    }
  }
  const values = (list) => Object.fromEntries(list.map((x) => [x.name, x.input.value]));

  async function submit() {
    const wrong = missing();
    if (wrong) return say(wrong);
    const mine = (sending = new AbortController());
    const { button } = form;
    const reads = SAFE.has(req.method);
    const sent = { req, where };
    button.textContent = "Stop";
    result.replaceChildren(el("p", { class: "quiet", role: "status" }, "Waiting for an answer…"));
    let got;
    try {
      await call(reads ? "get" : "send", {
        headers: form.headers.value, ...(form.body ? { body: form.body.value } : {}),
        ...(req.id === undefined ? { method: req.method, url: req.path } : { id: req.id, where, path: values(form.gaps), query: values(form.query) }),
      }, { signal: mine.signal, onValue: (v) => { got = v; } });
    } catch (err) {
      // Something that changes things and didn't go well ends in an error too, after saying why.
      if (!got) got = mine.signal.aborted ? { failed: "Stopped.", mayHave: !reads } : { failed: err.message, mayHave: !reads };
    }
    if (sending === mine) sending = undefined;
    button.textContent = "Send";
    // Another request was opened meanwhile, or the page was left.
    if (signal.aborted || req !== sent.req) return;
    answer(got, sent);
  }

  function answer(got, sent) {
    if (got.no) return say(got.no);
    if (got.failed) {
      const toTest = got.down && sent.where === "local" && sent.req.at.test;
      return result.replaceChildren(el("div", { class: "answer", role: "alert" },
        el("h2", {}, got.failed),
        got.down && sent.where === "local" && sent.req.api && el("p", {}, `${sent.req.api} isn't running on this machine, at ${sent.req.at.local}.`),
        got.mayHave && el("p", {}, "It may have gone through."),
        toTest && el("button", { type: "button", onclick: () => { go("test"); submit(); } }, "Send it to test instead")));
    }
    const a = got.answer;
    const words = [`${a.ms} ms`, size(a.size), sent.req.id === undefined ? "" : PLACES[sent.where]].filter(Boolean).join(" · ");
    result.replaceChildren(el("div", { class: "answer" },
      el("div", { class: "head", role: "status" }, el("h2", { class: a.status < 300 ? "good" : a.status < 400 ? "" : "bad" }, `${a.status} ${a.reason}`.trim()), el("span", { class: "quiet" }, words)),
      a.binary ? el("p", { class: "quiet" }, `Not text${a.type ? ` (${a.type})` : ""}, so it isn't shown.`) : a.text ? el("pre", { tabindex: "0", "aria-label": "Answer" }, a.text) : el("p", { class: "quiet" }, "No body."),
      a.cut && el("p", { class: "quiet" }, `Only the first ${size(a.size)} are shown.`),
      el("details", {}, el("summary", {}, `${a.headers.length} headers`), el("pre", {}, a.headers.map(([k, v]) => `${k}: ${v}`).join("\n")))));
  }

  root.append(el("div", { class: "top" }, box, places), editor, result);
  go(where);
  // The blocks around this were read again. What's typed and answered stays, and an open list may be old.
  onChange(() => { if (!list.hidden) look(); });
}
