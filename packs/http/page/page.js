/**
 * The HTTP pack's page (../dovre2.ts), run by Dovre in the pack's part of it, after ../../page/kit.js.
 * Everything shown goes in as text. What's typed is in this page's memory only, until it's sent or kept.
 * The one thing the browser keeps is whether it was this machine or test.
 */
const PLACES = { local: "This machine", test: "Test" };
const SAFE = new Set(["GET", "HEAD"]);
const HEADERS = ["Accept", "Accept-Language", "Authorization", "Cache-Control", "Content-Type", "Cookie", "If-None-Match", "Prefer", "X-Correlation-Id", "X-Requested-With"];
const KEPT_PLACE = "dovre.http.place";

/** `Name: value` lines as pairs, and back. */
const pairsOf = (text, sign) => text.split(/\r?\n/).filter((l) => l.trim()).map((l) => { const at = l.indexOf(sign); return at < 0 ? [l.trim(), ""] : [l.slice(0, at).trim(), sign === ":" ? l.slice(at + 1).trim() : l.slice(at + 1)]; });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/**
 * Rows of a name and a value, with an empty one at the end to go on in. Lines pasted into a name become
 * rows of their own.
 */
function rows({ motion, sign, what, known = [], signal }) {
  const names = known.length > 0 && el("datalist", { id: `http-names-${what}` }, ...known.map((n) => el("option", { value: n })));
  const body = el("div", { class: "pairs-in" });
  const node = el("div", { class: "pairs" }, names, body);
  let all = [];

  function add([name, value], { kept, quiet } = {}) {
    const row = {};
    const typed = () => { if (row === all.at(-1) && (row.name.value || row.value.value)) add(["", ""]); row.node.classList.toggle("off", Boolean(row.name.value) && !row.value.value); };
    row.name = el("input", { type: "text", class: "name", value: name, placeholder: "Name", "aria-label": `${what} name`, list: names ? names.id : undefined, autocomplete: "off", spellcheck: "false", oninput: typed,
      onpaste: (e) => {
        const text = e.clipboardData?.getData("text") ?? "";
        if (!text.includes("\n") && !(sign === ":" ? /^[\w-]+:\s/ : /^[\w.[\]-]+=/).test(text)) return;
        e.preventDefault();
        const got = pairsOf(text, sign);
        const at = all.indexOf(row);
        const last = all.at(-1) === row;
        if (!row.name.value && !row.value.value && !last) drop(row);
        const made = got.map((p) => add(p, { quiet: true }));
        // The empty one stays last.
        const empty = all.filter((r) => !r.name.value && !r.value.value && !made.includes(r));
        for (const r of empty) drop(r);
        add(["", ""], { quiet: true });
        settle(motion, made.map((r) => r.node));
        (made.at(-1) ?? all[at]).value.focus();
      } });
    row.value = el("input", { type: "text", class: "value", value, placeholder: "Value", "aria-label": `${what} value`, autocomplete: "off", spellcheck: "false", oninput: typed });
    row.node = el("div", { class: "pair" }, row.name, row.value,
      kept ? el("small", { title: "Typed for the last request to this API" }, "kept") : "",
      el("button", { type: "button", class: "bare", "aria-label": `Take out ${name || "this row"}`, onclick: () => { const next = all[all.indexOf(row) + 1] ?? all[0]; drop(row); if (!all.length) add(["", ""]); (next === row ? all[0] : next).name.focus(); } }, icon("x")));
    all.push(row);
    body.append(row.node);
    if (name && !value) row.node.classList.add("off");
    if (!quiet && !name) motion.animate(row.node, [{ opacity: 0 }, { opacity: 1 }], 200);
    return row;
  }
  function drop(row) {
    all = all.filter((r) => r !== row);
    row.node.remove();
  }
  return {
    node, add,
    fill(list) { for (const r of [...all]) drop(r); for (const { pair, kept } of list) add(pair, { kept, quiet: true }); add(["", ""], { quiet: true }); },
    /** Puts one before the empty row, or finds the one that's there. */
    want(name, value) {
      let row = all.find((r) => same(r.name.value, name));
      if (!row) {
        const last = all.at(-1);
        row = add([name, value], { quiet: true });
        if (!last.name.value && !last.value.value) { drop(last); add(["", ""], { quiet: true }); }
        settle(motion, [row.node]);
      } else if (!row.value.value) row.value.value = value;
      row.node.classList.remove("off");
      row.value.focus();
      row.value.setSelectionRange(row.value.value.length, row.value.value.length);
    },
    get pairs() { return all.map((r) => [r.name.value.trim(), r.value.value]).filter(([n, v]) => n || v); },
    get nameless() { return all.find((r) => !r.name.value.trim() && r.value.value)?.name; },
  };
}

export default function ({ root, call, signal, onChange, motion: given }) {
  const motion = moving(given);
  let where = "local";
  try { where = localStorage.getItem(KEPT_PLACE) === "test" ? "test" : "local"; } catch { /* A browser that keeps nothing. */ }
  let req; // What's open, as the pack gave it.
  let form; // The fields it's typed in.
  let hits = [];
  let at = -1;
  let finding, looking, opening, sending;
  /** Headers typed, by API: the next request to the same one starts with them, and no other API does. */
  const typedFor = new Map();
  /** What was followed to get here, each as it was left: its form, and its answer. For as long as the page is open. */
  let trail = [];
  let drawnFor; // The request the form is for.
  /** How each request went last, for as long as the page is open: how long it took, and its JSON. */
  const last = new Map();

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
  const box = el("div", { class: "finder", onfocusout: (e) => { if (!box.contains(e.relatedTarget)) show(false); } }, icon("search"), find, list);

  function show(on) {
    if (on && list.hidden) motion.animate(list, [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], 160);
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
  /** The words looked for, marked where they are. */
  function found(text, words) {
    const out = [];
    let rest = text;
    while (rest) {
      const low = rest.toLowerCase();
      const next = words.map((w) => [low.indexOf(w), w]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0] || b[1].length - a[1].length)[0];
      if (!next) break;
      out.push(rest.slice(0, next[0]), el("b", {}, rest.slice(next[0], next[0] + next[1].length)));
      rest = rest.slice(next[0] + next[1].length);
    }
    return [...out, rest];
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
      got = await during(box, call("find", q, { signal: mine.signal }));
    } catch (err) {
      if (mine.signal.aborted) return;
      hits = [];
      list.replaceChildren(el("p", { class: "quiet" }, err.message));
      return show(true);
    }
    if (mine.signal.aborted) return;
    hits = got.hits;
    at = -1;
    const words = q.toLowerCase().split(/[\s/]+/).filter(Boolean);
    list.replaceChildren(
      ...hits.map((h, i) => el("div", { class: "hit", role: "option", id: `http-hit-${i}`, "aria-selected": "false", onmousedown: (e) => e.preventDefault(), onclick: () => open({ id: h.id }) },
        verb(h.method), el("span", { class: "hit-in" }, el("span", { class: "path" }, ...found(h.path, words)), h.about && el("span", { class: "about" }, ...found(h.about, words))), el("span", { class: "api" }, ...found(h.api, words)))),
      ...(hits.length ? [] : [el("p", { class: "quiet" }, "No request matches. A whole URL works too.")]),
      ...(got.more ? [el("p", { class: "quiet" }, `${got.more} more. Another word narrows it down.`)] : []),
    );
    if (document.activeElement === find) show(true);
  }
  const verb = (m) => el("span", { class: `verb ${SAFE.has(m) ? "reads" : m === "DELETE" ? "removes" : "writes"}` }, m);

  // ── Where ──
  const places = choice({ motion, extra: "places", label: "Where it's sent", value: where, options: Object.entries(PLACES).map(([key, label]) => ({ key, label })), onpick: go });
  function go(key) {
    where = key;
    try { localStorage.setItem(KEPT_PLACE, key); } catch { /* A browser that keeps nothing. */ }
    places.set(key);
    chain.placed();
    if (!form) return;
    const text = baseText();
    if (form.base.textContent !== text) {
      form.base.textContent = text;
      motion.animate(form.base, [{ opacity: 0.2 }, { opacity: 1 }], 260);
    }
    form.base.classList.toggle("unknown", req.id !== undefined && !req.at[where]);
  }
  const baseText = () => (req.id === undefined ? "" : req.at[where] ?? `${req.api}, not known on ${PLACES[where].toLowerCase()} `);

  // ── Before anything's open ──
  const home = el("div", { class: "home" });
  let homeSaid = "";
  let drawing = 0;
  const ROWS = 6;
  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  /** Requests to open again, the first few of them until the rest are asked for. */
  function rowsOf(title, list, row, ...end) {
    const body = el("div", { class: "rows" }, ...list.slice(0, ROWS).map(row));
    const more = list.length > ROWS && el("button", { type: "button", class: "small", onclick: () => {
      const rest = list.slice(ROWS).map(row);
      more.remove();
      body.append(...rest);
      settle(motion, rest, { step: 12 });
      rest[0].focus();
    } }, `Show all ${list.length}`);
    return el("section", { class: "had", "aria-label": title }, el("div", { class: "panel-head" }, el("h3", {}, title), end.length > 0 && el("div", { class: "end" }, ...end)), body, more);
  }
  const keptRow = (k) => el("button", { type: "button", class: "row", disabled: Boolean(k.problem), onclick: () => reopen("reopen", k.id) },
    el("span", { class: "row-top" }, el("strong", {}, k.name), k.api && el("small", {}, k.api)),
    k.problem ? el("small", { class: "warn" }, k.problem) : el("span", { class: "row-in" }, verb(k.method), el("span", { class: "path" }, k.line)));
  const sentRow = (x) => el("button", { type: "button", class: "row", onclick: () => reopen("again", x.n) },
    el("span", { class: "row-in" }, verb(x.method), el("span", { class: "path" }, x.line)),
    el("span", { class: "row-top" }, el("small", { class: x.failed || x.status >= 400 ? "bad" : x.status < 300 ? "good" : "" }, x.failed ?? String(x.status)), el("small", {}, [clock(x.at), x.api, x.where && PLACES[x.where]].filter(Boolean).join(" · "))));

  const chainRow = (c) => el("button", { type: "button", class: "row", disabled: Boolean(c.problem), onclick: () => openChain(c.id) },
    el("span", { class: "row-top" }, el("strong", {}, c.name), c.draft && el("small", { class: "warn" }, "Not saved")), el("small", { class: c.problem ? "warn" : "" }, c.problem ?? plural(c.steps, "step", "steps")));
  const chainsPart = (all) => rowsOf("Chains", all, chainRow, el("button", { type: "button", class: "small", onclick: () => showChain() }, icon("plus"), "New chain"));
  /** Today's, to open one, or to pick the ones a chain is made of. */
  function sentPart(sent) {
    const node = el("div", { class: "had-in" });
    const well = sent.filter((x) => !x.failed && x.status < 400);
    const open = () => node.replaceChildren(rowsOf("Sent today", sent, sentRow, well.length > 1 && el("button", { type: "button", class: "small", onclick: pick }, "Make a chain of these")));
    function pick() {
      // A few are likely all of it, and of many it's for the person to say.
      const picked = new Set(well.length <= 8 ? well.map((x) => x.n) : []);
      const make = el("button", { type: "button", class: "small primary", onclick: async () => {
        make.disabled = true;
        let got;
        try { got = await call("chain-of", [...picked]); } catch (err) { got = { no: err.message }; }
        if (got.no) return say(got.no);
        showChain(got.chain);
      } });
      const count = () => { make.textContent = `Make a chain of ${picked.size}`; make.disabled = !picked.size; };
      const row = (x) => {
        const button = el("button", { type: "button", class: "row pick", "aria-pressed": String(picked.has(x.n)), onclick: () => { picked.has(x.n) ? picked.delete(x.n) : picked.add(x.n); button.setAttribute("aria-pressed", String(picked.has(x.n))); count(); } }, icon("check"), el("span", { class: "row-in" }, verb(x.method), el("span", { class: "path" }, x.line)));
        return button;
      };
      count();
      node.replaceChildren(rowsOf("Sent today, the ones to use", well, row, el("button", { type: "button", class: "small", onclick: () => { open(); node.querySelector("button").focus(); } }, "Cancel"), make));
      settle(motion, node.querySelectorAll(".row"), { step: 10, from: 4 });
      node.querySelector(".row").focus();
    }
    open();
    return node;
  }

  async function drawHome(settled) {
    const mine = ++drawing;
    let apis, kept, sent, chains, bad;
    const off = later(() => { if (!homeSaid && !signal.aborted) home.replaceChildren(el("div", { class: "panel-head" }, el("h3", {}, "Your APIs")), ghosts("Looking for your APIs", "apis", ...shapes(6, "api-card", "", "thin", "thin"))); });
    try {
      const kept_ = (name) => call(name).catch((err) => { bad = err.message; return []; });
      [apis, kept, sent, chains] = await Promise.all([call("apis"), kept_("kept"), call("sent"), kept_("chains")]);
    } catch (err) {
      off();
      if (!signal.aborted && !homeSaid) home.replaceChildren(el("p", { class: "problem", role: "alert" }, err.message));
      return;
    }
    off();
    if (mine !== drawing || signal.aborted) return;
    // Changed and not saved: in the place of what it's a change to.
    const drafts = new Map(chain.drafts.map((d) => [d.key, { id: d.key, name: d.name, steps: d.steps, draft: true }]));
    const linked = [...[...drafts.values()].filter((d) => !chains.some((c) => c.id === d.id)), ...chains.map((c) => drafts.get(c.id) ?? { ...c, steps: c.steps.length })];
    const said = JSON.stringify([apis, kept, sent, linked, bad]);
    if (said === homeSaid) return;
    homeSaid = said;
    const again = el("button", { type: "button", class: "small", onclick: lookAgain }, icon("again"), "Look again");
    home.replaceChildren(
      ...(bad ? [el("p", { class: "problem", role: "alert" }, `What's kept can't be read. ${bad}`)] : []),
      ...(kept.length || sent.length || linked.length ? [el("div", { class: "hads" }, linked.length > 0 && chainsPart(linked), kept.length > 0 && rowsOf("Kept", kept, keptRow), sent.length > 0 && sentPart(sent))] : []),
      el("div", { class: "panel-head" }, el("h3", {}, apis.length ? "Your APIs" : "No APIs found"), el("div", { class: "end" }, !linked.length && apis.length > 0 && el("button", { type: "button", class: "small", title: "Requests sent one after another, each with what it needs from the answers before it", onclick: () => showChain() }, icon("plus"), "New chain"), again)),
      apis.length ? el("div", { class: "apis" }, ...apis.map((a) => el("button", { type: "button", class: "api-card", disabled: !a.count, title: a.problem, onclick: () => { find.value = `${a.name} `; find.focus(); looking = look(); } },
        el("strong", {}, a.name),
        el("span", {}, a.count ? plural(a.count, "request", "requests") : "Can't be read"),
        a.problem ? el("small", { class: "warn" }, a.count ? "Description not up to date" : a.problem) : el("small", {}, [a.local && "This machine", a.test && "Test"].filter(Boolean).join(" · ") || "No known address"))))
        : el("p", { class: "quiet" }, "There are no OpenAPI files in the checkouts. A URL or a curl in the field above works all the same."),
    );
    if (settled) settle(motion, home.querySelectorAll(".row, .api-card"), { step: 18 });
  }
  async function lookAgain(e) {
    const button = e.currentTarget;
    button.disabled = true;
    button.classList.add("turning");
    let bad;
    try { await call("look"); } catch (err) { bad = err.message; }
    if (signal.aborted) return;
    homeSaid = "";
    await drawHome();
    if (bad) home.append(el("p", { class: "problem", role: "alert" }, bad));
  }

  // ── Chains ──
  const chain = chainView({
    call, motion, signal, verb, place: () => where, keeps: () => keeps, onclose: () => { home.hidden = false; drawHome(); settle(motion, home.querySelectorAll(".row, .api-card"), { step: 12 }); find.focus(); },
    openChain, answerNode: plainAnswer,
    openAlone(got) { trail = []; asItWas(got); },
    /** The next requests to that API start with who it was, as they do with headers that were typed. */
    actAs(who) {
      const lines = pairsOf(who.headers, ":");
      typedFor.set(who.api, [...(typedFor.get(who.api) ?? []).filter(([n]) => !lines.some(([m]) => same(m, n))), ...lines]);
      home.hidden = false;
      drawHome();
      lone.replaceChildren(el("p", { class: "quiet", role: "status" }, `Requests to ${who.api} now start with ${lines.map(([n]) => n).join(" and ")} from the chain. Take it out of a request's headers to be yourself again.`));
      find.value = `${who.api} `;
      find.focus();
      looking = look();
    },
  });
  let keeps = false;
  call("keeps").then((got) => { keeps = got; }, () => {});
  function showChain(got) {
    lone.replaceChildren();
    if (req) close();
    home.hidden = true;
    chain.make(got);
  }
  async function openChain(id) {
    lone.replaceChildren();
    let got;
    try { got = await during(box, chain.open(id)); } catch (err) { got = { no: err.message }; }
    if (signal.aborted) return;
    if (got.no) { home.hidden = false; homeSaid = ""; drawHome(); return say(got.no); }
    home.hidden = true;
    if (got.where) go(got.where);
  }
  /** What a step was answered: the same tree, without what's for one request. */
  function plainAnswer(got) {
    if (got.failed) return el("div", {}, el("p", { class: "problem" }, got.failed), got.mayHave && el("p", { class: "quiet" }, "It may have gone through."));
    const a = got.answer;
    const tree = a.json && !a.cut ? jsonNodes(a.text) : undefined;
    return el("div", { class: "part" }, el("div", { class: "panel-head" }, el("span", { class: "facts" }, el("span", {}, took(a.ms)), el("span", {}, size(a.size))), a.text && el("div", { class: "end" }, copyButton(a.text))),
      a.binary ? el("p", { class: "quiet" }, "Not text, so it isn't shown.") : !a.text ? el("p", { class: "quiet" }, "No body.") : el("div", { class: "shown" }, holds(tree) ? jsonTree(tree, { motion }).node : el("pre", { tabindex: "0", "aria-label": "Answer" }, a.text)));
  }

  // ── Fill in ──
  const ask = el("div", { class: "ask" });
  const result = el("div", { class: "result" });
  const work = el("div", { class: "work", hidden: true }, ask, result);
  const lone = el("div", { class: "lone" });

  async function open(what) {
    opening?.abort();
    const mine = (opening = new AbortController());
    show(false);
    let got;
    try {
      got = await during(box, call("open", what, { signal: mine.signal }));
    } catch (err) {
      if (!mine.signal.aborted) say(err.message);
      return;
    }
    if (mine.signal.aborted) return;
    if (got.no) return say(got.no);
    trail = [];
    become(got, what);
  }
  /** One that was kept, or sent today with its answer: as it was then, to the last header. */
  async function reopen(name, which) {
    opening?.abort();
    const mine = (opening = new AbortController());
    let got;
    try { got = await during(box, call(name, which, { signal: mine.signal })); } catch (err) { got = { no: err.message }; }
    if (mine.signal.aborted || signal.aborted) return;
    if (got.no) { homeSaid = ""; drawHome(); return say(got.no); }
    trail = [];
    asItWas(got);
    if (got.sent) answer(got.sent.outcome, sentNow(), undefined, got.sent.at);
  }
  function asItWas(got) {
    if (got.where) where = got.where;
    const map = (o) => new Map(Object.entries(o));
    become(got.opened, { id: true }, { ...got.filled, path: map(got.filled.path), query: map(got.filled.query), kept: got.kept });
  }
  /** Has the page be about `got`. `fill` is what's known for it: its gaps, or all of it when it was kept or sent. */
  function become(got, what, fill) {
    sending?.abort();
    chain.leave();
    keepHeaders();
    req = got;
    if (what.id) find.value = "";
    hits = [];
    list.replaceChildren();
    lone.replaceChildren();
    draw(fill);
    home.hidden = true;
    work.hidden = false;
    rest();
    settle(motion, ask.querySelectorAll(".line, .part"));
    motion.animate(result, [{ opacity: 0 }, { opacity: 1 }], 300, 120);
    (form.gaps.find((x) => !x.input.value)?.input ?? form.query.find((x) => x.required && !x.input.value)?.input ?? form.button).focus();
  }
  /** An id in an answer, in the request that takes it. One that only reads is sent right away. */
  async function followTo(to, value, from) {
    opening?.abort();
    const mine = (opening = new AbortController());
    let got;
    try { got = await during(result, call("open", { id: to.id }, { signal: mine.signal })); } catch (err) { got = { no: err.message }; }
    if (mine.signal.aborted || signal.aborted || req !== from.req) return;
    if (got.no) return say(got.no);
    trail = [...trail.slice(-19), { req, form, where, ask: [...ask.childNodes], result: [...result.childNodes] }];
    // An id from test is test's.
    if (from.place) where = from.where;
    become(got, { id: to.id }, { path: new Map([[to.gap, value]]) });
    if (SAFE.has(req.method) && ![...form.gaps, ...form.query.filter((q) => q.required)].some((x) => !x.input.value.trim())) submit();
  }
  /** One step back along what was followed, to the answer that was there. */
  function back() {
    const was = trail.pop();
    if (!was) return close();
    sending?.abort();
    sending = undefined;
    keepHeaders();
    ({ req, form } = was);
    drawnFor = req;
    ask.replaceChildren(...was.ask);
    result.replaceChildren(...was.result);
    go(was.where);
    motion.animate(work, [{ opacity: 0, transform: "translateX(-10px)" }, { opacity: 1, transform: "none" }], 220);
    result.querySelector('[role=treeitem][tabindex="0"]')?.focus();
  }
  function close() {
    sending?.abort();
    keepHeaders();
    trail = [];
    req = form = undefined;
    work.hidden = true;
    home.hidden = false;
    drawHome();
    settle(motion, home.querySelectorAll(".row, .api-card"), { step: 12 });
    find.focus();
  }
  /** Said beside what was open, which is left as it was. */
  function say(text) {
    const said = el("p", { class: "problem", role: "alert" }, text);
    if (work.hidden) lone.replaceChildren(said);
    else result.replaceChildren(el("div", { class: "panel" }, said));
    motion.animate(said, [{ opacity: 0 }, { opacity: 1 }], 200);
  }
  /** Where the answer will be, while there's none. */
  function rest() {
    result.replaceChildren(el("div", { class: "panel empty" }, icon("play"), el("p", { class: "quiet" }, "The answer comes here."), el("p", { class: "quiet" }, el("kbd", {}, runKeys()), " sends from anywhere in the request")));
  }
  const apiOf = () => (req.id === undefined ? (URL.canParse(req.path) ? new URL(req.path).origin : "") : req.api);
  function keepHeaders() {
    if (form) typedFor.set(apiOf(), form.headers.pairs.filter(([n, v]) => n && v && !same(n, "Content-Type")));
  }

  /** A gap that's only called `id` is whatever the path before it is about, so it isn't the same one in another path. */
  const gapKey = (r, name) => (/^(id|uuid|guid|key|code|number|no|nr|ref)$/i.test(name) ? r.path.slice(0, r.path.indexOf(`{${name}}`)) + name : name);
  function draw(fill) {
    // Typed for the last request, and asked for by this one too.
    const before = new Map([...(form?.gaps ?? []).map((x) => [gapKey(drawnFor, x.name), x.input.value]), ...(form?.query ?? []).map((x) => [x.name, x.input.value])]);
    drawnFor = req;
    // One that comes back has its own headers, and nothing from what was open.
    const whole = fill?.headers !== undefined;
    const known = (name, gap) => (gap ? fill?.path : fill?.query)?.get(name) ?? (whole ? "" : undefined) ?? before.get(gap ? gapKey(req, name) : name) ?? "";
    const input = (i, more, gap) => ({ name: i.name, about: i.about, required: i.required, input: el("input", { type: "text", value: known(i.name, gap), title: i.about || i.name, autocomplete: "off", spellcheck: "false", oninput: (e) => e.target.removeAttribute("aria-invalid"), ...more }) });
    const gaps = req.gaps.map((g) => input(g, { class: "gap", placeholder: g.name, "aria-label": g.name }, true));
    const fit = (x) => { x.input.style.width = `${Math.min(Math.max(x.input.value.length, x.name.length) + 4, 44)}ch`; };
    for (const g of gaps) { fit(g); g.input.addEventListener("input", () => fit(g)); }
    const query = req.query.map((q) => input(q, { placeholder: q.required ? "needed" : "any", "aria-label": q.name }));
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

    const given = pairsOf(whole ? fill.headers : req.headers, ":");
    const kept = typedFor.get(apiOf()) ?? [];
    const headers = rows({ motion, sign: ":", what: "Header", known: [...new Set([...given.map(([n]) => n), ...kept.map(([n]) => n), ...HEADERS])] });
    headers.fill([
      ...given.map((pair) => { const k = !pair[1] && kept.find(([n]) => same(n, pair[0])); return k ? { pair: k, kept: true } : { pair }; }),
      ...(whole ? [] : kept).filter(([n]) => !given.some(([g]) => same(g, n))).map((pair) => ({ pair, kept: true })),
    ]);
    const signIn = req.signIn && ![...kept, ...given.filter(([, v]) => v)].some(([n]) => /auth|cookie|key|token|impostor/i.test(n))
      && el("div", { class: "ask-in" }, icon("key"), el("span", {}, "Its description asks for a sign-in."), el("button", { type: "button", class: "small", onclick: () => { signIn.remove(); headers.want("Authorization", "Bearer "); } }, "Add one"));

    const backTo = trail.length ? `Back to ${trail.at(-1).req.method} ${trail.at(-1).req.path}` : "Back to the APIs";
    const button = el("button", { type: "submit", class: "primary send" }, icon("play"), el("span", {}, "Send"), el("kbd", {}, runKeys()));
    form = { gaps, query, headers, base, button, body: undefined };
    const keeping = req.keeps && keeper(form, fill?.kept);
    ask.replaceChildren(el("form", { class: "panel", onsubmit: (e) => { e.preventDefault(); sending ? sending.abort() : submit(); }, onkeydown: (e) => { if (isRun(e)) { e.preventDefault(); if (!sending) submit(); } } },
      el("div", { class: "line" },
        el("div", { class: "line-top" }, el("button", { type: "button", class: "bare", "aria-label": backTo, title: backTo, onclick: back }, icon("back")), verb(req.method), el("span", { class: "quiet" }, [req.api, req.about].filter(Boolean).join(" · ")), keeping && keeping.button, button),
        el("div", { class: "address" }, base, ...path), keeping && keeping.line),
      query.length > 0 && el("div", { class: "part" }, el("div", { class: "panel-head" }, el("h3", {}, "Query")),
        ...query.map((q) => el("label", { class: "asked" }, el("span", { class: "asked-name" }, q.name, q.required && el("i", { title: "Needed" }, "*")), q.input, q.about && el("small", {}, q.about)))),
      bodyPart(fill?.body),
      el("div", { class: "part" }, el("div", { class: "panel-head" }, el("h3", {}, "Headers"), el("small", { class: "quiet" }, "One without a value isn't sent")), signIn, headers.node),
      ...req.notes.map((n) => el("p", { class: "quiet part" }, n)),
    ));
    go(where);
  }

  /** The button that keeps what's in `mine`, and the line that says it's kept, with its name to change. */
  function keeper(mine, kept) {
    const label = el("span", {});
    const button = el("button", { type: "button", class: "keep", onclick: keep }, icon("keep"), label);
    const name = el("input", { type: "text", class: "kept-name", "aria-label": "Its name", autocomplete: "off", spellcheck: "false", maxlength: "120", onchange: rename,
      // Enter is for the name, and doesn't send.
      onkeydown: (e) => { if (e.key === "Enter" && !isRun(e)) { e.preventDefault(); rename(); } } });
    const said = el("small", { role: "status" });
    const out = el("button", { type: "button", class: "small", onclick: remove }, "Take out");
    const undo = el("button", { type: "button", class: "small", onclick: restore }, "Undo");
    const line = el("div", { class: "kept-line", hidden: true });
    let gone;
    let busy = Promise.resolve();

    function show(text = "", problem = false) {
      label.textContent = kept ? "Save" : "Keep";
      button.title = kept ? "Keep it as it is now, in place of what's kept" : "Keep it in Dovre on this machine";
      said.textContent = text;
      said.className = problem ? "bad" : "";
      line.hidden = !kept && !gone && !text;
      if (kept && document.activeElement !== name) name.value = kept.name;
      const parts = [kept && name, said, kept && out, !kept && gone && undo].filter(Boolean);
      if (parts.length !== line.children.length || parts.some((p, i) => p !== line.children[i])) { line.replaceChildren(...parts); motion.animate(line, [{ opacity: 0 }, { opacity: 1 }], 200); }
    }
    /** One at a time: each needs what the one before it left. */
    const turn = (fn) => (busy = busy.then(async () => {
      button.disabled = true;
      try { await fn(); } catch (err) { show(err.message, true); }
      button.disabled = false;
    }));
    function keep() {
      return turn(async () => {
        if (form !== mine) return;
        const nameless = mine.headers.nameless ?? mine.body?.nameless;
        if (nameless) { nameless.focus(); nudge(motion, nameless); return show("One of the values has no name.", true); }
        const was = kept;
        const got = await during(line.parentElement, call("keep", { ...asked(mine), where, name: was ? name.value : "", ...(was ? { kept: { id: was.id, hash: was.hash } } : {}) }));
        if (got.no) return show(got.no, true);
        kept = got;
        gone = undefined;
        show([was ? "Saved." : "Kept in Dovre on this machine.", got.left.length && `Left out, as it can sign you in: ${got.left.join(", ")}.`].filter(Boolean).join(" "));
      });
    }
    function rename() {
      return turn(async () => {
        if (!kept || name.value.trim() === kept.name) return;
        if (!name.value.trim()) { name.value = kept.name; return; }
        const got = await call("name", { id: kept.id, hash: kept.hash, name: name.value });
        if (got.no) return show(got.no, true);
        kept = got;
        name.value = got.name;
        show("Renamed.");
      });
    }
    function remove() {
      return turn(async () => {
        const got = await call("remove", kept.id);
        if (got.no) return show(got.no, true);
        gone = kept;
        kept = undefined;
        show("Taken out.");
        undo.focus();
      });
    }
    function restore() {
      return turn(async () => {
        const got = await call("restore", gone.id);
        if (got.no) return show(got.no, true);
        kept = { ...gone, ...got };
        gone = undefined;
        show("Put back.");
        name.focus();
      });
    }
    show();
    return { button, line };
  }

  function bodyPart(filled) {
    if (!req.body) return "";
    if (req.body.kind === "form") {
      const fields = rows({ motion, sign: "=", what: "Field" });
      fields.fill(pairsOf(filled ?? req.body.text, "=").map((pair) => ({ pair })));
      form.body = { get value() { return fields.pairs.map(([n, v]) => `${n}=${v}`).join("\n"); }, focus: () => fields.node.querySelector("input").focus(), get nameless() { return fields.nameless; } };
      return el("div", { class: "part" }, el("div", { class: "panel-head" }, el("h3", {}, "Form")), fields.node);
    }
    const json = req.body.kind === "json";
    const state = el("small", { class: "state", role: "status" });
    const tidy = el("button", { type: "button", class: "small", onclick: () => { const tree = jsonNodes(code.value); if (tree) { code.set(written(tree)); check(); } } }, "Tidy");
    const reset = el("button", { type: "button", class: "small", hidden: true, onclick: () => { code.set(req.body.text); check(); code.input.focus(); } }, icon("again"), "Start over");
    let soon;
    const code = editor({ value: filled ?? req.body.text, lang: json ? "json" : undefined, label: "Body", placeholder: json ? "{ }" : "", oninput: () => { clearTimeout(soon); soon = setTimeout(check, 350); } });
    const from = req;
    function check() {
      reset.hidden = code.value === from.body.text;
      if (!json) return;
      const why = code.value.trim() ? wrongJson(code.value) : undefined;
      state.textContent = why ?? "";
      tidy.disabled = Boolean(why) || !code.value.trim();
    }
    form.body = { get value() { return code.value; }, focus: () => code.input.focus(), node: code.node };
    check();
    return el("div", { class: "part" }, el("div", { class: "panel-head" }, el("h3", {}, "Body"), state, el("div", { class: "end" }, reset, json && tidy)), code.node);
  }
  /** What's wrong with it and on which line, without quoting it. */
  function wrongJson(text) {
    try { JSON.parse(text); return undefined; } catch (err) {
      const spot = /position (\d+)/.exec(err.message)?.[1];
      const line = /line (\d+)/.exec(err.message)?.[1] ?? (spot && text.slice(0, Number(spot)).split("\n").length);
      return line ? `Not valid JSON, line ${line}` : "Not valid JSON yet";
    }
  }
  /** JSON a value to a line, with the values as they were written. */
  function written(n, deep = "") {
    if (!holds(n) || !n.kids.length) return holds(n) ? (n.kind === "obj" ? "{}" : "[]") : n.s;
    const inner = `${deep}  `;
    const lines = n.kids.map(([name, k]) => `${inner}${n.kind === "obj" ? `${JSON.stringify(name)}: ` : ""}${written(k, inner)}`);
    return `${n.kind === "obj" ? "{" : "["}\n${lines.join(",\n")}\n${deep}${n.kind === "obj" ? "}" : "]"}`;
  }

  // ── Send ──
  function missing() {
    const empty = [...form.gaps, ...form.query.filter((q) => q.required)].filter((x) => !x.input.value.trim());
    for (const x of empty) { x.input.setAttribute("aria-invalid", "true"); nudge(motion, x.input); }
    if (empty.length) {
      empty[0].input.focus();
      return `Fill in ${empty.map((x) => x.name).join(" and ")} first.`;
    }
    const nameless = form.headers.nameless ?? form.body?.nameless;
    if (nameless) { nameless.focus(); nudge(motion, nameless); return "One of the values has no name."; }
    if (req.id !== undefined && !req.at[where]) return `Dovre doesn't know where ${req.api} is on ${PLACES[where].toLowerCase()}.`;
    const wrong = req.body?.kind === "json" && form.body.value.trim() && wrongJson(form.body.value);
    if (wrong) { form.body.focus(); nudge(motion, form.body.node); return `${wrong}, so it wasn't sent.`; }
  }
  const values = (list) => Object.fromEntries(list.map((x) => [x.name, x.input.value]));

  /** What's in a form, as the pack takes it. */
  const asked = (f) => ({
    headers: f.headers.pairs.map(([n, v]) => `${n}: ${v}`).join("\n"), ...(f.body ? { body: f.body.value } : {}),
    ...(req.id === undefined ? { method: req.method, url: req.path } : { id: req.id, where, path: values(f.gaps), query: values(f.query) }),
  });
  const sentNow = () => ({ req, where, place: req.id === undefined ? "" : PLACES[where], key: JSON.stringify([req.method, req.id ?? req.path, where]) });

  async function submit() {
    const wrong = missing();
    if (wrong) return say(wrong);
    const mine = (sending = new AbortController());
    const { button } = form;
    const reads = SAFE.has(req.method);
    const sent = sentNow();
    const { place } = sent;
    const had = last.get(sent.key);
    const label = (name, text, stop) => { button.replaceChildren(icon(name), el("span", {}, text), ...(stop ? [] : [el("kbd", {}, runKeys())])); button.classList.toggle("primary", !stop); };
    label("stop", "Stop", true);
    const wait = waiting({ motion, signal, title: place ? `Waiting for ${sent.where === "test" ? "test" : "this machine"}` : "Waiting for an answer", note: had ? `It took ${took(had.ms)} last time.` : "" });
    const late = setTimeout(() => wait.say("Dovre gives up after 30 seconds."), 12_000);
    result.replaceChildren(el("div", { class: "panel" }, wait.node));
    // On a phone the answer is under the request, out of sight.
    if (result.getBoundingClientRect().top > innerHeight - 120) result.scrollIntoView({ block: "center", behavior: "smooth" });
    let got;
    try {
      await call(reads ? "get" : "send", asked(form), { signal: mine.signal, onValue: (v) => { got = v; } });
    } catch (err) {
      // Something that changes things and didn't go well ends in an error too, after saying why.
      if (!got) got = mine.signal.aborted ? { failed: "Stopped.", mayHave: !reads } : { failed: err.message, mayHave: !reads };
    }
    clearTimeout(late);
    wait.stop();
    if (sending === mine) sending = undefined;
    // Another request was opened meanwhile, or the page was left.
    if (signal.aborted || req !== sent.req) return;
    label("play", "Send");
    answer(got, sent, had);
  }

  function failed(got, sent, at) {
    const toTest = got.down && sent.where === "local" && sent.req.at.test;
    return el("div", { class: "panel answer", role: "alert" },
      el("div", { class: "head" }, el("span", { class: `pill ${got.failed === "Stopped." ? "" : "bad"}` }, got.failed), at && el("span", { class: "facts" }, `Sent ${clock(at)}`)),
      got.down && sent.where === "local" && sent.req.api && el("p", {}, `${sent.req.api} isn't running on this machine, at ${sent.req.at.local}.`),
      got.mayHave && el("p", {}, "It may have gone through."),
      toTest && el("div", {}, el("button", { type: "button", onclick: () => { go("test"); submit(); } }, "Send it to test instead")));
  }

  const leadKey = (name, under) => JSON.stringify([name, under]);
  /** The button beside a value that some request takes. With several, it lists them under the value. */
  function lead(to, n, item, sent) {
    if (!to || n.kind === "word") return undefined;
    const value = n.kind === "str" ? JSON.parse(n.s) : n.s;
    if (!value.trim() || value.length > 200 || /[\r\n]/.test(value) || /^\.{1,2}$/.test(value.trim())) return undefined;
    const said = (t) => `${t.method} ${t.path}${t.api === sent.req.api ? "" : ` in ${t.api}`}`;
    const start = (t) => (e) => { e.stopPropagation(); followTo(t, value, sent); };
    if (to.length === 1) return el("button", { type: "button", class: "leads", tabindex: "-1", title: said(to[0]), "aria-label": `Follow to ${said(to[0])}`, onclick: start(to[0]) }, icon("go"));
    let list;
    const button = el("button", { type: "button", class: "leads", tabindex: "-1", "aria-expanded": "false", title: "What takes it", "aria-label": `${to.length} requests take it`, onclick: (e) => {
      e.stopPropagation();
      button.setAttribute("aria-expanded", String(!list));
      if (list) { list.remove(); list = undefined; return; }
      list = el("div", { class: "lead-list" }, ...to.map((t) => el("button", { type: "button", onclick: start(t) }, verb(t.method), el("span", { class: "path" }, t.path), t.api !== sent.req.api && el("span", { class: "quiet" }, t.api))));
      item.append(list);
      settle(motion, list.children, { step: 20, from: -4, ms: 160 });
      list.firstChild.focus();
    } }, icon("go"), String(to.length));
    return button;
  }

  /** `at` is for one from before: when it was sent. */
  function answer(got, sent, had, at) {
    if (got.no) return say(got.no);
    if (got.failed) {
      const node = failed(got, sent, at);
      result.replaceChildren(node);
      return settle(motion, node.children);
    }
    const a = got.answer;
    const tree = a.json && !a.cut ? jsonNodes(a.text) : undefined;
    last.set(sent.key, { ms: a.ms, tree });
    const tone = a.status < 300 ? "good" : a.status < 400 ? "" : "bad";
    const changed = tree && had?.tree ? changes(tree, had.tree) : undefined;
    const pill = el("span", { class: `pill ${tone}` }, `${a.status} ${a.reason}`.trim());
    const facts = [at && `Sent ${clock(at)}`, took(a.ms), size(a.size), sent.place].filter(Boolean).map((t) => el("span", {}, t));

    const names = tree && holds(tree) ? namesIn(tree) : [];
    // By name only. Without it the answer is still the answer.
    const led = names.length ? call("follow", { id: sent.req.id, fields: names }).then((got) => new Map(names.map((f, i) => [leadKey(...f), got[i]]).filter(([, to]) => to?.length)), () => new Map()) : Promise.resolve(new Map());
    const shown = el("div", { class: "shown" });
    const tools = el("div", { class: "tools" });
    const views = {
      answer() {
        if (a.binary) return [el("p", { class: "quiet" }, `Not text${a.type ? ` (${a.type})` : ""}, so it isn't shown.`)];
        if (!a.text) return [el("p", { class: "quiet" }, "No body.")];
        const plain = () => el("pre", { tabindex: "0", "aria-label": "Answer" }, a.text);
        if (!tree || !holds(tree)) { tools.append(copyButton(a.text)); return [plain()]; }
        const looked = jsonTree(tree, { old: had?.tree, motion });
        led.then((leads) => { if (leads.size) looked.link((name, under, n, item) => lead(leads.get(leadKey(name, under)), n, item, sent)); });
        let soon;
        const filter = el("input", { type: "text", class: "filter", placeholder: "Find in the answer", "aria-label": "Find in the answer", autocomplete: "off", spellcheck: "false", oninput: () => { clearTimeout(soon); soon = setTimeout(() => looked.look(filter.value), 140); } });
        const as = choice({ motion, label: "Shown as", value: "tree", options: [{ key: "tree", label: "Tree" }, { key: "text", label: "Text" }], onpick: (k) => { filter.disabled = k === "text"; body.replaceChildren(k === "text" ? plain() : looked.node); } });
        const body = el("div", {}, looked.node);
        tools.append(filter, as.node, copyButton(a.text));
        return [body];
      },
      headers() {
        tools.append(copyButton(a.headers.map(([k, v]) => `${k}: ${v}`).join("\n")));
        return [el("dl", { class: "got-headers" }, ...a.headers.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]))];
      },
    };
    const pick = (key) => { tools.replaceChildren(); shown.replaceChildren(...views[key]()); motion.animate(shown, [{ opacity: 0 }, { opacity: 1 }], 180); };
    const tabs = choice({ motion, tabs: true, label: "What came back", value: "answer", options: [{ key: "answer", label: "Answer" }, { key: "headers", label: "Headers", count: a.headers.length }], onpick: pick });
    const node = el("div", { class: "panel answer" },
      el("div", { class: "head", role: "status" }, pill, el("span", { class: "facts" }, ...facts),
        changed !== undefined && el("span", { class: `changed${changed ? " some" : ""}` }, changed ? `${plural(changed, "value", "values")} changed since last time` : "Same as last time")),
      el("div", { class: "bar" }, tabs.node, tools),
      a.cut && el("p", { class: "quiet" }, `Only the first ${size(a.size)} are shown.`),
      shown);
    result.replaceChildren(node);
    pick("answer");
    settle(motion, node.children, { step: 40 });
    motion.animate(pill, [{ boxShadow: "0 0 0 0 currentColor" }, { boxShadow: "0 0 0 9px transparent" }], 700, 120);
  }

  root.append(el("div", { class: "http" }, el("div", { class: "top" }, box, places.node), lone, home, work, chain.node));
  drawHome(true);
  // The blocks around this were read again. What's typed and answered stays, and an open list may be old.
  onChange(() => { if (!list.hidden) look(); if (!home.hidden) drawHome(); });
}
