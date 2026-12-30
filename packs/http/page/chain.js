/**
 * Chains on the HTTP pack's page: one on screen at a time, changed in place and run a step at a time. It's
 * put before page.js, which hands in what the two share. What a step says about where a value comes from
 * is text with `{{…}}` in it, as in the file (../chains.ts).
 */
const LINK = /\{\{\s*([^{}]+?)\s*\}\}/g;
/** What a value is, when it's one link and nothing else. */
const linkOf = (t) => /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/.exec(t ?? "")?.[1];
const ANSWERED = /^(\w+)\.response\.body\.(\$.*)$/;
const askName = (s) => s.replace(/^\$\.?/, "").replace(/\[\d+\]/g, "").split(".").at(-1).replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "value";
/** Every text in a step that can have a link in it, put through `fn`. */
function eachText(step, fn) {
  const all = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fn(v)]));
  if (step.chain !== undefined) return { ...step, with: all(step.with) };
  return { ...step, path: all(step.path), query: all(step.query), headers: fn(step.headers), ...(step.url === undefined ? {} : { url: fn(step.url) }), ...(step.body === undefined ? {} : { body: fn(step.body) }) };
}
function linksIn(step) {
  const out = [];
  eachText(step, (t) => { for (const m of t.matchAll(LINK)) out.push(m[1]); return t; });
  return out;
}
/** Only what's used is asked for, at the start or on the way. */
function tidied(chain) {
  const steps = chain.steps.map((s) => (s.chain !== undefined ? s : { ...s, later: s.later.filter((n) => linksIn(s).includes(n)) }));
  const used = new Set(steps.flatMap((s) => linksIn(s).filter((n) => !ANSWERED.test(n) && !s.later?.includes(n))));
  const had = new Set(chain.asks.map((a) => a.name));
  return { ...chain, steps, asks: [...chain.asks.filter((a) => used.has(a.name)), ...[...used].filter((n) => !had.has(n)).map((name) => ({ name, value: "" }))] };
}
/** Without the step `key`. What it gave the others is typed at the start instead. */
function without(chain, key) {
  const unlink = (t) => t.replace(LINK, (whole, inside) => { const m = ANSWERED.exec(inside); return m?.[1] === key ? `{{${askName(m[2])}}}` : whole; });
  return tidied({ ...chain, steps: chain.steps.filter((s) => s.key !== key).map((s) => eachText(s, unlink)) });
}
/** The value at `path` in some JSON put in: `text` is a link, or what was typed. It's a text or not as what was there, or as `like`. */
function putLeaf(body, path, text, like) {
  const leaf = jsonLeaves(body)?.find((l) => l.path === path);
  if (!leaf) return body;
  const kind = leaf.kind === "ref" ? like ?? "num" : leaf.kind;
  let plain = false;
  try { plain = typeof JSON.parse(text) !== "object" || text.trim() === "null"; } catch { /* Not a value by itself. */ }
  const put = linkOf(text) && kind !== "str" ? text : kind !== "str" && plain ? text.trim() : JSON.stringify(text);
  return body.slice(0, leaf.start) + put + body.slice(leaf.end);
}
/** The last answer that has it, by its name: the same one, or an `id` from a request about that, as a quote's to `quoteId`. */
function giver(name, from) {
  const want = askName(name).toLowerCase(), about = /^(.{2,}?)[_-]?id$/.exec(want)?.[1];
  if (/^(name|status|type)$/.test(want)) return undefined;
  for (const { step, all } of from) {
    const p = all.find((p) => askName(p).toLowerCase() === want) ?? (about && (step.id ?? "").split(" ")[1]?.toLowerCase().includes(about) ? all.find((p) => p === "$.id") : undefined);
    if (p) return `${step.key}.response.body.${p}`;
  }
}
/** What can be filled in in a step: where it is, what it's called, and how to change it. */
function fieldsOf(step, info) {
  if (step.chain !== undefined) return (info?.asks ?? []).map((a) => ({ id: `with ${a.name}`, name: a.name, get: (s) => s.with[a.name] ?? a.value, put: (s, v) => ({ ...s, with: { ...s.with, [a.name]: v } }) }));
  const opened = info?.opened;
  const out = [];
  if (step.id === undefined) out.push({ id: "url", name: "Address", get: (s) => s.url ?? "", put: (s, v) => ({ ...s, url: v }), typed: true });
  for (const [where, list] of [["path", opened?.gaps], ["query", opened?.query]]) {
    const names = [...new Set([...(list ?? []).map((g) => g.name), ...Object.keys(step[where])])];
    for (const name of names) {
      const of = list?.find((g) => g.name === name);
      out.push({ id: `${where} ${name}`, name, about: of?.about, needed: of?.required, get: (s) => s[where][name] ?? "", put: (s, v) => ({ ...s, [where]: { ...s[where], [name]: v } }) });
    }
  }
  const lines = (part, sign, skip) => pairsOf(step[part] ?? "", sign).forEach(([name, value], i) => {
    if (!name || skip?.test(name)) return;
    out.push({ id: `${part} ${i}`, name, get: (s) => pairsOf(s[part], sign)[i]?.[1] ?? value, put: (s, v) => ({ ...s, [part]: pairsOf(s[part], sign).map(([n, was], at) => `${n}${sign === ":" ? ": " : "="}${at === i ? v : was}`).join("\n") }) });
  });
  lines("headers", ":", /^(content-type|accept)$/i);
  if (step.body !== undefined && opened?.body?.kind === "form") lines("body", "=");
  else for (const l of (step.body && jsonLeaves(step.body, 60)) || []) {
    const like = jsonLeaves(opened?.body?.text ?? "")?.find((x) => x.path === l.path)?.kind;
    const read = (s) => { const at = jsonLeaves(s.body)?.find((x) => x.path === l.path); const t = at ? s.body.slice(at.start, at.end) : ""; return at?.kind === "str" ? JSON.parse(t) : t; };
    out.push({ id: `body ${l.path}`, name: l.path.replace(/^\$\.?/, "") || "The body", get: read, put: (s, v) => ({ ...s, body: putLeaf(s.body, l.path, v, like) }) });
  }
  return out;
}

/** `page` is what page.js shares: `call`, `motion`, `signal`, `verb`, `place()` and `placeName()`, `onclose`, `openAlone(back)`, `actAs(who)` and `answerNode(outcome)`. */
function chainView(page) {
  const { call, motion, signal, verb } = page;
  const node = el("div", { class: "chain", hidden: true });
  const said = el("p", { class: "problem", role: "alert", hidden: true });
  const asksNode = el("div", { class: "asks" });
  const note = el("span", { class: "run-note", role: "status" });
  const runButton = el("button", { type: "submit", class: "primary" });
  const start = el("form", { class: "panel start", onsubmit: (e) => { e.preventDefault(); if (going) stop(); else run(); } }, asksNode, el("div", { class: "start-end" }, note, runButton));
  const list = el("div", { class: "steps" });
  const adding = el("div", { class: "adding" });
  const ready = el("div", { class: "ready" });
  const name = el("input", { type: "text", class: "chain-name", "aria-label": "The chain's name", maxlength: "120", autocomplete: "off", spellcheck: "false", oninput: () => { chain = { ...chain, name: name.value }; mark(); }, onkeydown: (e) => { if (e.key === "Enter") e.preventDefault(); } });
  const keptSaid = el("small", { role: "status" });
  const saveLabel = el("span", {});
  const save = el("button", { type: "button", onclick: () => turn(keep) }, icon("keep"), saveLabel);
  const out = el("button", { type: "button", class: "small", onclick: () => turn(remove) }, "Take out");
  const undo = el("button", { type: "button", class: "small", onclick: () => turn(restore) }, "Undo");
  const canKeep = () => page.keeps();
  node.append(
    el("div", { class: "panel chain-top" }, el("button", { type: "button", class: "bare", "aria-label": "Back", title: "Back", onclick: close }, icon("back")), name, el("div", { class: "chain-keep" }, keptSaid, out, undo, save)),
    said, start, list, ready, adding);

  let chain, kept, gone, info = new Map(), clean = "", openKey, chains = [];
  /** The run on screen: its `id`, its requests, and how each went, by its place in the chain. */
  let last;
  let going; // While it runs or waits for somebody: { at, waits?, stop }.
  let asking = 0;
  /** Chains that were changed and not saved, for as long as the page is open. */
  const drafts = new Map();
  let newOnes = 0, draftKey;

  const dirty = () => JSON.stringify(chain) !== clean;
  const say = (text) => { said.textContent = text ?? ""; said.hidden = !text; if (text) motion.animate(said, [{ opacity: 0 }, { opacity: 1 }], 200); };

  // ── Opening, keeping ──
  function show(got, key, was = {}) {
    chain = got;
    kept = was.kept;
    gone = undefined;
    draftKey = key;
    clean = was.clean ?? (kept ? JSON.stringify(chain) : "");
    info = new Map();
    last = going = undefined;
    openKey = undefined;
    keptSaid.textContent = "";
    name.value = chain.name;
    node.hidden = false;
    adding.replaceChildren();
    adder();
    say();
    mark();
    draw();
    settle(motion, [...node.children, ...list.children]);
    know();
    (asksNode.querySelector("input") ?? (chain.steps.length ? runButton : adding.querySelector("input"))).focus();
  }
  async function open(id) {
    const draft = drafts.get(id);
    if (draft) { show(draft.chain, id, draft); return {}; }
    const got = await call("chain", id);
    if (got.no) return got;
    show(got.chain, id, { kept: got.kept });
    return got;
  }
  function make(got) { show(got ?? { name: "New chain", asks: [], steps: [] }, `new ${++newOnes}`); }
  function close() {
    leave();
    page.onclose();
  }
  /** What was changed is there when it's opened again. */
  function leave() {
    if (node.hidden) return;
    stop();
    asking++;
    if (dirty() && chain.steps.length) drafts.set(draftKey, { chain, kept, clean });
    else drafts.delete(draftKey);
    node.hidden = true;
  }
  function mark() {
    saveLabel.textContent = kept ? "Save" : "Keep";
    save.title = kept ? "Keep it as it is now, in place of what's kept" : "Keep it in Dovre on this machine";
    save.hidden = !canKeep();
    save.disabled = Boolean(kept) && !dirty();
    out.hidden = !kept;
    undo.hidden = Boolean(kept) || !gone;
    if (dirty()) keptSaid.textContent = "";
  }
  let busy = Promise.resolve();
  const turn = (fn) => (busy = busy.then(async () => { const mine = draftKey; try { await fn(mine); } catch (err) { if (mine === draftKey) say(err.message); } }));
  async function keep(mine) {
    const sent = chain;
    const got = await call("keep-chain", { chain: sent, where: page.place(), kept });
    if (mine !== draftKey) return;
    if (got.no) return say(got.no);
    say();
    kept = { id: got.id, hash: got.hash };
    // What's kept has another place in the list than a new one, and this is still the same one.
    drafts.delete(draftKey);
    draftKey = got.id;
    clean = JSON.stringify(sent);
    gone = undefined;
    mark();
    keptSaid.textContent = got.left.length ? `Saved. Left out, as it can sign you in: ${got.left.join(", ")}.` : "Saved.";
  }
  async function remove(mine) {
    const got = await call("remove-chain", kept.id);
    if (mine !== draftKey) return;
    if (got.no) return say(got.no);
    gone = kept;
    kept = undefined;
    clean = JSON.stringify(chain);
    mark();
    keptSaid.textContent = "Taken out.";
    undo.focus();
  }
  async function restore(mine) {
    const got = await call("restore-chain", gone.id);
    if (mine !== draftKey) return;
    if (got.no) return say(got.no);
    kept = got;
    draftKey = got.id;
    gone = undefined;
    mark();
    keptSaid.textContent = "Put back.";
  }

  // ── Changing it ──
  /** Asks what the steps take and give. What's drawn stays until that's known. */
  async function know() {
    const mine = ++asking;
    const { steps } = chain;
    let got;
    try { got = await call("steps", { chain, id: kept?.id }); } catch (err) { got = { no: err.message }; }
    if (mine !== asking || signal.aborted || node.hidden) return;
    if (got.no) return say(got.no);
    info = new Map(steps.map((s, i) => [s.key, got[i]]));
    draw();
  }
  /** Has the chain be `next`. `whole` when steps came, went or have other fields now. */
  function change(next, whole) {
    const focused = document.activeElement?.closest?.("[data-field]")?.dataset.field;
    chain = tidied(next);
    say();
    mark();
    draw();
    if (focused) list.querySelector(`[data-field="${CSS.escape(focused)}"] select`)?.focus();
    if (whole) know();
  }
  /** What's typed, as it's typed: the field it's in is left alone, or it would be another one under a click. */
  function quietly(key, fn, card = cardOf(key)) {
    chain = tidied(put(key, fn));
    say();
    mark();
    drawAsks();
    const step = chain.steps.find((s) => s.key === key);
    card.is = isOf(step);
    return step;
  }
  const cardOf = (key) => [...list.children].find((c) => c.key === key);
  const put = (key, fn) => ({ ...chain, steps: chain.steps.map((s) => (s.key === key ? fn(s) : s)) });

  /** What can come before the step `i`, as groups to pick from. */
  function sources(i, now) {
    const seen = chain.steps.slice(0, i).map((s, n) => {
      const had = (last?.items ?? []).flatMap((x, at) => (x.key.split("/")[0] === s.key ? gives(last.went[at]) : []));
      const all = [...new Set([...had, ...(info.get(s.key)?.gives ?? [])])];
      const m = ANSWERED.exec(now ?? "");
      if (m?.[1] === s.key && !all.includes(m[2])) all.unshift(m[2]);
      return { step: s, n, all: all.slice(0, 200) };
    });
    return seen.filter((x) => x.all.length).reverse();
  }
  const gives = (w) => (w?.outcome?.answer?.json && !w.outcome.answer.cut ? (jsonLeaves(w.outcome.answer.text, 200) ?? []).map((l) => l.path) : []);
  const titleOf = (s) => s.title || s.key;

  function fieldRow(step, i, f) {
    const now = f.get(step), link = linkOf(now);
    const id = `${step.key} ${f.id}`;
    const input = el("input", { type: "text", class: "value", value: now, "aria-label": f.name, placeholder: f.needed ? "needed" : "", autocomplete: "off", spellcheck: "false", title: f.about || undefined,
      oninput: () => { textual?.(quietly(step.key, (s) => f.put(s, input.value))); } });
    const label = el("span", { class: "field-name" }, f.name, f.needed && el("i", { title: "Needed" }, "*"));
    if (f.typed) return el("div", { class: "field", "data-field": id }, label, input);
    const asked = askName(f.name);
    const names = [...new Set([...chain.asks.map((a) => a.name), asked])];
    const later = step.later?.includes(link);
    const value = link === undefined ? "typed" : later ? "later" : ANSWERED.test(link) ? `link ${link}` : `ask ${link}`;
    const option = (v, text) => el("option", { value: v, selected: v === value }, text);
    const pick = el("select", { "aria-label": `Where ${f.name} comes from`, onchange: () => {
      const to = pick.value;
      let next = chain;
      const typed = f.get(chain.steps.find((s) => s.key === step.key));
      if (to === "typed") next = put(step.key, (s) => f.put(s, ""));
      else if (to === "later") next = put(step.key, (s) => f.put({ ...s, later: [...new Set([...s.later, asked])] }, `{{${asked}}}`));
      else {
        const inside = to.slice(to.indexOf(" ") + 1);
        next = put(step.key, (s) => f.put(to.startsWith("ask ") && s.later ? { ...s, later: s.later.filter((n) => n !== inside) } : s, `{{${inside}}}`));
        // What was typed here is what it starts as.
        if (to.startsWith("ask ") && !chain.asks.some((a) => a.name === inside)) next.asks = [...chain.asks, { name: inside, value: link === undefined ? typed : "" }];
      }
      change(next);
      if (to === "typed") list.querySelector(`[data-field="${CSS.escape(id)}"] .value`)?.focus();
    } },
      option("typed", "This value"),
      ...names.map((n) => option(`ask ${n}`, n === asked && !chain.asks.some((a) => a.name === n) ? "Typed at the start" : `Typed at the start: ${n}`)),
      step.later && option("later", "Typed when it gets here"),
      ...sources(i, link).map(({ step: s, n, all }) => el("optgroup", { label: `Step ${n + 1}, ${titleOf(s)}` }, ...all.map((p) => option(`link ${s.key}.response.body.${p}`, `${p.replace(/^\$\.?/, "") || "the answer"}, from step ${n + 1}`)))));
    return el("div", { class: "field", "data-field": id }, label, pick, link === undefined && input);
  }

  function settings(step, i) {
    const k = info.get(step.key);
    const later = step.later?.length > 0;
    const ask = choice({ motion, label: "When the run gets here", value: step.ask || later ? "ask" : "go", options: [{ key: "go", label: "Runs by itself" }, { key: "ask", label: "Asks first" }], onpick: (v) => change(put(step.key, (s) => { const { ask: _, ...rest } = s; return v === "ask" ? { ...rest, ask: true } : rest; })) });
    if (later) for (const b of ask.node.querySelectorAll("button")) { b.disabled = true; b.title = "It has something to be typed when the run gets here"; }
    const parts = [el("div", { class: "field" }, el("span", { class: "field-name plain" }, "When the run gets here"), ask.node)];
    if (k?.as) {
      const every = [...new Set(k.as.flatMap((a) => Object.keys(a.headers).map((h) => h.toLowerCase())))];
      const has = pairsOf(step.headers, ":").map(([n]) => n.toLowerCase()).filter((n) => every.includes(n));
      const who = k.as.findIndex((a) => { const mine = Object.keys(a.headers).map((h) => h.toLowerCase()); return mine.length === has.length && mine.every((h) => has.includes(h)); });
      const pick = el("select", { "aria-label": "Who it's sent as", onchange: () => {
        const to = k.as[Number(pick.value)];
        // The last answer that has something by that name is the likely one.
        const from = (n) => giver(n, sources(i)) ?? n;
        change(put(step.key, (s) => ({ ...s, headers: [...pairsOf(s.headers, ":").filter(([n]) => !every.includes(n.toLowerCase())), ...Object.entries(to?.headers ?? {}).map(([n, v]) => [n, v.replace(LINK, (_, inside) => `{{${from(inside)}}}`)])].map(([n, v]) => `${n}: ${v}`).join("\n") })));
      } }, el("option", { value: "-1", selected: who < 0 }, "You"), ...k.as.map((a, n) => el("option", { value: String(n), selected: n === who }, a.name)));
      parts.push(el("div", { class: "field" }, el("span", { class: "field-name plain" }, "Sent as"), pick));
    }
    parts.push(...fieldsOf(step, k).map((f) => fieldRow(step, i, f)));
    if (step.chain === undefined && SAFE.has(step.method)) {
      const w = step.wait;
      const set = (more) => (s) => ({ ...s, wait: { field: "$", is: "", seconds: 30, ...s.wait, ...more } });
      const all = [...new Set([...(w ? [w.field] : []), ...(last?.items ?? []).flatMap((x, at) => (x.key === step.key ? gives(last.went[at]) : [])), ...(k?.gives ?? [])])];
      const field = el("select", { "aria-label": "Asks again until", onchange: () => (field.value ? change(put(step.key, set({ field: field.value }))) : change(put(step.key, (s) => { const { wait: _, ...rest } = s; return rest; }))) },
        el("option", { value: "" }, "No, once is enough"), ...all.map((p) => el("option", { value: p, selected: p === w?.field }, p.replace(/^\$\.?/, "") || "the answer")));
      const is = w && el("input", { type: "text", class: "value", value: w.is, placeholder: "anything", "aria-label": "What it should be", oninput: () => quietly(step.key, set({ is: is.value.trim() })) });
      const most = w && el("input", { type: "number", class: "value secs", min: "1", max: "120", value: String(w.seconds), "aria-label": "Seconds at most", oninput: () => quietly(step.key, set({ seconds: Math.min(120, Math.max(1, Math.round(Number(most.value)) || 30)) })) });
      parts.push(el("div", { class: "field wait" }, el("span", { class: "field-name plain" }, "Asks again until"), field, w && el("span", { class: "wait-in" }, "is", is, "for", most, "seconds at most")));
    }
    if (step.chain === undefined) parts.push(asText(step, k));
    const bad = k?.problem && el("p", { class: "problem" }, k.problem);
    return el("fieldset", { class: "settings", disabled: Boolean(going) }, el("legend", { class: "unseen" }, `Step ${i + 1}`), bad, ...parts);
  }
  /** The headers and the body as they are, for what has no field of its own. */
  function asText(step, k) {
    const headers = editor({ value: step.headers, label: "Headers", placeholder: "Name: value", lines: 1 });
    const body = (step.body !== undefined || k?.opened?.body) && editor({ value: step.body ?? "", lang: "json", label: "Body", lines: 3 });
    // The fields above are drawn again once a press that ended the typing has been one.
    const set = (part, code) => {
      code.input.addEventListener("input", () => quietly(step.key, (s) => ({ ...s, [part]: code.value })));
      code.input.addEventListener("change", () => setTimeout(() => { const card = cardOf(step.key); if (node.isConnected && card) { card.is = ""; draw(); } }, 250));
    };
    set("headers", headers);
    if (body) set("body", body);
    const node = el("details", { class: "as-text", open: textOpen === step.key }, el("summary", {}, body ? "Headers and body as text" : "Headers as text"), el("div", { class: "part" }, headers.node), body && el("div", { class: "part" }, body.node));
    textual = (s) => { headers.set(s.headers); if (body) body.set(s.body ?? ""); };
    node.addEventListener("toggle", () => { if (node.isConnected) textOpen = node.open ? step.key : undefined; });
    return node;
  }
  let textOpen;
  let textual; // Has the open step's text follow its fields.

  // ── Drawing ──
  const itemsAt = (key) => (last?.items ?? []).map((x, n) => ({ ...x, n })).filter((x) => x.key.split("/")[0] === key);
  const toneOf = (w) => (!w || w.going ? "" : w.ok ? "good" : "bad");
  function wentText(w) {
    if (!w) return "";
    if (w.going) return w.tries ? `${w.said}, try ${w.tries}` : "Sending…";
    if (w.why && w.outcome?.answer) return `${w.outcome.answer.status}, ${w.why}`;
    return w.outcome?.answer ? `${w.outcome.answer.status} ${w.outcome.answer.reason}`.trim() : w.outcome?.failed ?? w.why ?? "";
  }
  /** How a step went, of one request or several. */
  function stateOf(key) {
    const mine = itemsAt(key), went = mine.map((x) => last.went[x.n]);
    const here = going && mine.some((x) => x.n === going.at);
    if (here && going.waits) return { text: "Waiting for you", tone: "warn" };
    const bad = went.find((w) => w && !w.going && !w.ok);
    if (bad) return { text: wentText(bad), tone: "bad" };
    if (mine.length === 1 && mine[0].key === key) return { text: wentText(went[0]), tone: toneOf(went[0]) };
    const done = went.filter((w) => w?.ok).length;
    return !went.some(Boolean) ? { text: "", tone: "" } : done === mine.length ? { text: "Done", tone: "good" } : { text: `${done} of ${mine.length}`, tone: "" };
  }

  function draw() {
    drawAsks();
    keyed(list, chain.steps, (s) => s.key, () => el("div", { class: "step panel" }), (card, step) => {
      const i = chain.steps.indexOf(step);
      const open = openKey === step.key;
      const is = isOf(step);
      if (card.is !== is) { card.is = is; drawStep(card, step, i, open); }
      paintStep(card, step);
    });
    drawRun();
  }
  /** All that a step's drawn from. It's only drawn again when that's another thing. */
  function isOf(step) {
    const i = chain.steps.indexOf(step), open = openKey === step.key;
    return JSON.stringify([step, info.get(step.key), i, open, Boolean(going), chain.asks.map((a) => a.name), open && [chain.steps.slice(0, i), last?.id, last?.went.filter((w) => w?.ok).length]]);
  }
  function drawAsks() {
    keyed(asksNode, chain.asks, (a) => a.name, (a) => {
      const input = el("input", { type: "text", value: a.value, autocomplete: "off", spellcheck: "false", oninput: () => { input.removeAttribute("aria-invalid"); chain = { ...chain, asks: chain.asks.map((x) => (x.name === a.name ? { ...x, value: input.value } : x)) }; mark(); } });
      const row = el("label", { class: "start-ask" }, el("span", {}, a.name), input);
      row.input = input;
      return row;
    }, (row, a) => { if (row.input.value !== a.value) row.input.value = a.value; row.input.disabled = Boolean(going); });
  }
  function drawStep(card, step, i, open) {
    const k = info.get(step.key);
    const line = step.chain !== undefined ? ["A chain", k?.inner && ` of ${plural(k.inner.length, "step", "steps")}`] : [verb(step.method), " ", step.id ? step.id.slice(step.id.indexOf(" ") + 1, step.id.lastIndexOf(" ")) : step.url];
    const badge = step.later?.length ? "Needs you" : step.ask ? "Asks first" : "";
    card.state = el("small", { class: "went" });
    card.more = el("div", { class: "went-in" });
    card.pause = el("div", { class: "pause" });
    const head = el("button", { type: "button", class: "step-head", "aria-expanded": String(open), onclick: () => { openKey = open ? undefined : step.key; draw(); list.querySelector(`[data-head="${step.key}"]`)?.focus(); if (openKey) settle(motion, card.querySelectorAll(".field, .step-end"), { step: 12, from: -4, ms: 180 }); }, "data-head": step.key },
      el("span", { class: "step-no" }, String(i + 1)), el("span", { class: "step-in" }, el("strong", {}, titleOf(step)), el("span", { class: "path" }, ...line)),
      k?.problem && el("small", { class: "badge bad" }, "Can't run"), badge && el("small", { class: "badge" }, badge), card.state);
    const title = open && el("input", { type: "text", class: "value", value: step.title, maxlength: "120", "aria-label": "The step's name", autocomplete: "off", oninput: () => { head.querySelector("strong").textContent = titleOf(quietly(step.key, (s) => ({ ...s, title: title.value.replace(/\s+/g, " ").trim() }))); } });
    card.from = open && el("button", { type: "button", class: "small", onclick: () => run(fromOf(step)) }, "Run on from here");
    const locked = Boolean(going);
    const end = open && el("div", { class: "step-end" }, card.from,
      step.chain === undefined ? el("button", { type: "button", class: "small", disabled: locked, onclick: () => alone(step.key) }, "Open as a request") : el("button", { type: "button", class: "small", disabled: locked, onclick: () => { leave(); page.openChain(step.chain); } }, "Open this chain"),
      i > 0 && el("button", { type: "button", class: "small", disabled: locked, onclick: () => { const steps = [...chain.steps]; steps.splice(i - 1, 2, steps[i], steps[i - 1]); change({ ...chain, steps }, true); list.querySelector(`[data-head="${step.key}"]`)?.focus(); } }, "Move up"),
      el("button", { type: "button", class: "small danger", disabled: locked, onclick: () => { change(without(chain, step.key), true); (list.querySelectorAll(".step-head")[Math.max(0, i - 1)] ?? adding.querySelector("input")).focus(); } }, "Take out this step"));
    card.replaceChildren(head, card.pause, ...(open ? [card.more, el("div", { class: "field step-title" }, el("span", { class: "field-name plain" }, "Name"), title), settings(step, i), end] : []));
    card.shown = undefined;
  }
  /** What a run changes in a step, and nothing else of it. */
  function paintStep(card, step) {
    const { text, tone } = stateOf(step.key);
    if (card.state.textContent !== text) card.state.textContent = text;
    card.state.className = `went ${tone}`;
    card.classList.toggle("failed", tone === "bad");
    card.classList.toggle("waits", tone === "warn");
    if (card.from) card.from.hidden = Boolean(going) || !fromOf(step);
    if (openKey !== step.key) return;
    const mine = itemsAt(step.key);
    const shown = JSON.stringify(mine.map((x) => { const w = last.went[x.n]; return w && !w.going ? w.n : 0; }));
    if (card.shown === shown) return;
    card.shown = shown;
    const several = mine.length > 1 || (mine[0] && mine[0].key !== step.key);
    card.more.replaceChildren(...mine.flatMap((x) => {
      const w = last.went[x.n];
      if (!w || w.going) return several ? [el("div", { class: "inner" }, el("span", {}, x.title))] : [];
      const inside = [w.why && el("p", { class: w.ok ? "quiet" : "problem" }, w.why), w.text && el("details", { class: "as-text" }, el("summary", {}, "What was sent"), el("pre", { class: "sent-text", tabindex: "0", "aria-label": "What was sent" }, w.text)), w.outcome && page.answerNode(w.outcome)];
      return [several ? el("details", { class: "inner", open: !w.ok }, el("summary", {}, el("span", {}, x.title), el("small", { class: `went ${toneOf(w)}` }, wentText(w))), ...inside.filter(Boolean)) : el("div", { class: "part" }, ...inside)];
    }));
  }
  /** Where to run on from for a step: itself, or the request in it that failed. Undefined when not all before it went through. */
  function fromOf(step) {
    const i = chain.steps.indexOf(chain.steps.find((s) => s.key === step.key));
    if (!last || !chain.steps.slice(0, i).every((s) => { const all = itemsAt(s.key); return all.length && all.every((x) => last.went[x.n]?.ok); })) return undefined;
    const mine = itemsAt(step.key), at = mine.findIndex((x) => !last.went[x.n]?.ok);
    return at > 0 ? mine[at].key : i > 0 ? step.key : undefined;
  }
  function drawRun() {
    const bad = chain.steps.some((s) => info.get(s.key)?.problem);
    runButton.replaceChildren(icon(going ? "stop" : "play"), el("span", {}, going ? "Stop" : page.place() === "test" ? "Run on test" : "Run"));
    runButton.classList.toggle("primary", !going);
    runButton.disabled = !going && (bad || !chain.steps.length);
    const n = last?.items.length ?? 0, done = last?.went.filter((w) => w?.ok).length ?? 0;
    const failed = last?.went.findIndex((w) => w && !w.going && !w.ok) ?? -1;
    const at = (n) => chain.steps.findIndex((s) => s.key === last.items[n].key.split("/")[0]) + 1;
    const [text, tone] = !chain.steps.length ? ["Add a step below", ""] : bad ? ["One of its steps can't run", "bad"] : going?.waits ? [`Waiting for you at step ${at(going.at)}`, "warn"] : going ? [n ? `Request ${Math.min(going.at + 1, n)} of ${n}` : "Starting…", ""]
      : failed >= 0 ? [`Stopped at step ${at(failed) || "?"}`, "bad"] : last?.stopped ? ["Stopped", ""] : n && done === n ? [`${n === 1 ? "The request" : `All ${n} requests`} went through`, "good"] : [plural(chain.steps.length, "step", "steps"), ""];
    if (note.textContent !== text) note.textContent = text;
    note.className = `run-note ${tone}`;
    for (const x of adding.querySelectorAll("input")) x.disabled = Boolean(going);
    const who = going || !last ? [] : [...new Map(last.went.filter((w) => w?.ok && w.as).map((w) => [`${w.as.api} ${w.as.headers}`, w.as])).values()];
    const said = JSON.stringify(who);
    if (ready.said !== said) {
      ready.said = said;
      ready.replaceChildren(...who.map((w) => el("div", { class: "panel ready-in" }, el("span", {}, `${w.name} in ${w.api}: `, el("span", { class: "path" }, w.headers.split("\n").map((l) => l.slice(l.indexOf(":") + 2)).join(", "))), el("button", { type: "button", onclick: () => { leave(); page.actAs(w); } }, "Send requests as this one"))));
      settle(motion, ready.children);
    }
  }

  // ── Running ──
  let runs = 0, counted = 0;
  function stop() {
    if (!going) return;
    const was = going;
    going = undefined;
    was.stop.abort();
    // It may have been on its way.
    const w = last?.went[was.at];
    if (w?.going) last.went[was.at] = { n: ++counted, ok: false, outcome: { failed: "Stopped.", down: false, mayHave: !SAFE.has(last.items[was.at].method) } };
    else if (last) last.stopped = true;
    runs++;
    clearPause();
    if (!node.hidden) draw();
  }
  function clearPause() { for (const c of list.children) c.pause?.replaceChildren(); }
  async function run(from) {
    say();
    const empty = chain.asks.filter((a) => !a.value.trim());
    if (empty.length) {
      const rows = [...asksNode.children].filter((r) => empty.some((a) => a.name === r.key));
      for (const r of rows) { r.input.setAttribute("aria-invalid", "true"); nudge(motion, r.input); }
      rows[0]?.input.focus();
      return say(`Fill in ${empty.map((a) => a.name).join(" and ")} first.`);
    }
    const mine = ++runs;
    const before = last;
    going = { at: 0, stop: new AbortController() };
    draw();
    let got;
    try { got = await call("start-run", { chain, id: kept?.id, where: page.place(), ...(from ? { last: before.id, from } : {}) }, { signal: going.stop.signal }); } catch (err) { got = { no: err.message }; }
    if (mine !== runs) return;
    if (got.no) { going = undefined; draw(); return say(got.no); }
    last = { id: got.run, items: got.items, went: got.items.map((x, n) => (n < got.from ? before.went[before.items.findIndex((b) => b.key === x.key)] : undefined)) };
    if (!from) openKey = undefined;
    next(got.from, mine);
  }
  function next(n, mine) {
    const item = last.items[n];
    if (!item) { going = undefined; return draw(); }
    going.at = n;
    if (item.ask || item.needs.length) return pause(n, mine);
    send(n, mine, {});
  }
  /** Shows what the step will send, and goes on when somebody says so. */
  function pause(n, mine) {
    const item = last.items[n];
    going.waits = true;
    draw();
    const card = [...list.children].find((c) => c.key === item.key.split("/")[0]);
    const what = el("div", { class: "preview" });
    const problem = el("p", { class: "problem", role: "alert" });
    const inputs = item.needs.map((name) => el("input", { type: "text", "aria-label": name, autocomplete: "off", spellcheck: "false", oninput: () => { clearTimeout(soon); soon = setTimeout(look, 200); } }));
    const typed = () => Object.fromEntries(item.needs.map((name, i) => [name, inputs[i].value]));
    let soon, asked = 0, shown;
    async function look() {
      const me = ++asked, for_ = JSON.stringify(typed());
      let got;
      try { got = await call("preview", { run: last.id, n, typed: typed() }, { signal: going.stop.signal }); } catch (err) { got = { no: err.message }; }
      if (mine !== runs || me !== asked) return false;
      shown = got.no ? undefined : for_;
      problem.textContent = got.no && inputs.every((x) => x.value.trim()) ? got.no : "";
      what.replaceChildren(...(got.no ? [] : [el("pre", { class: "sent-text", tabindex: "0", "aria-label": "What it will send" }, got.text)]));
      return !got.no;
    }
    const yes = el("button", { type: "submit", class: "primary" }, icon("play"), el("span", {}, page.place() === "test" ? "Send to test and go on" : "Send and go on"));
    const form = el("form", { class: "pause-in", onsubmit: async (e) => {
      e.preventDefault();
      clearTimeout(soon);
      // The button is never off, as Enter does nothing then. What's missing is pointed at instead.
      const empty = inputs.find((x) => !x.value.trim());
      if (empty) { empty.focus(); return nudge(motion, empty); }
      // What's sent is what's shown.
      if (shown !== JSON.stringify(typed()) && !(await look())) return;
      if (mine !== runs || !going?.waits) return;
      const with_ = typed();
      going.waits = false;
      clearPause();
      send(n, mine, { typed: with_, yes: true });
    } }, el("strong", {}, item.needs.length ? item.title : `Send this? ${item.title}`), ...item.needs.map((name, i) => el("label", { class: "start-ask" }, el("span", {}, name), inputs[i])), what, problem, el("div", { class: "step-end" }, yes, el("button", { type: "button", onclick: stop }, "Stop here")));
    card.pause.replaceChildren(form);
    motion.animate(form, [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], 220);
    look().then((ok) => { if (mine === runs && going?.waits) (inputs[0] ?? (ok ? yes : form.querySelector("button[type=button]"))).focus(); });
    if (card.getBoundingClientRect().bottom > innerHeight || card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  async function send(n, mine, more) {
    const reads = SAFE.has(last.items[n].method);
    const { stop: { signal: stopped } } = going;
    last.went[n] = { going: true, tries: 0 };
    draw();
    let got;
    try {
      await call(reads ? "run-get" : "run-send", { run: last.id, n, ...more }, { signal: stopped, onValue: (v) => { got = v; if (mine === runs && v.tries) { last.went[n] = { going: true, ...v }; draw(); } } });
    } catch (err) {
      // One that changes things and didn't go well ends in an error too, after saying why.
      if (!got || got.tries) got = { ok: false, outcome: { failed: err.message, down: false, mayHave: !reads } };
    }
    if (mine !== runs || signal.aborted) return;
    if (got.no) got = { ok: false, why: got.no };
    last.went[n] = { ...got, n: ++counted };
    if (got.ok) return next(n + 1, mine);
    going = undefined;
    openKey = last.items[n].key.split("/")[0];
    draw();
    const card = [...list.children].find((c) => c.key === openKey);
    if (card && (card.getBoundingClientRect().top < 0 || card.getBoundingClientRect().top > innerHeight - 80)) card.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  async function alone(key) {
    let got;
    try { got = await call("alone", { chain, id: kept?.id, key, where: page.place(), run: last?.id }); } catch (err) { got = { no: err.message }; }
    if (got.no) return say(got.no);
    leave();
    page.openAlone(got);
  }

  // ── Adding ──
  function adder() {
    const hits = el("div", { class: "add-hits" });
    let looking = 0;
    const input = el("input", { type: "text", placeholder: "Add a step: find a request or a chain", "aria-label": "Add a step: find a request or a chain", autocomplete: "off", spellcheck: "false", oninput: look, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); hits.querySelector("button")?.click(); } else if (e.key === "Escape" && input.value) { e.stopPropagation(); input.value = ""; look(); } } });
    async function look() {
      const mine = ++looking, q = input.value.trim();
      if (!q) return hits.replaceChildren();
      const words = q.toLowerCase().split(/\s+/);
      let got = { hits: [] };
      try { [got, chains] = await during(adding, Promise.all([call("find", q), call("chains")])); } catch (err) { if (mine === looking) say(err.message); return; }
      if (mine !== looking) return;
      // One that has this one in it would never end.
      const others = chains.filter((c) => !c.problem && c.id !== kept?.id && !c.holds.includes(kept?.id) && words.every((w) => `chain ${c.name}`.toLowerCase().includes(w)));
      hits.replaceChildren(
        ...others.slice(0, 4).map((c) => el("button", { type: "button", class: "row", onclick: () => add({ chain: c.id, title: c.name }) }, el("span", { class: "row-in" }, el("strong", {}, c.name), el("small", {}, `A chain of ${plural(c.steps.length, "step", "steps")}`)))),
        ...got.hits.slice(0, 8).map((h) => el("button", { type: "button", class: "row", onclick: () => add({ hit: h }) }, el("span", { class: "row-in" }, verb(h.method), el("span", { class: "path" }, h.path)), el("small", {}, [h.about, h.api].filter(Boolean).join(" · ")))),
        ...(others.length || got.hits.length ? [] : [el("p", { class: "quiet" }, "Nothing matches.")]));
    }
    async function add({ hit, chain: id, title }) {
      if (going) return;
      const word = (hit?.path ?? id).split("/").filter((p) => p && !p.includes("{") && /[A-Za-z]/.test(p)).at(-1) ?? "step";
      const base = word.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => c?.toUpperCase() ?? "").replace(/^(\d)/, "_$1").slice(0, 30) || "step";
      let key = base;
      for (let n = 2; chain.steps.some((s) => s.key === key); n++) key = base + n;
      let step = hit ? { key, title: hit.about || `${hit.method} ${hit.path}`, id: hit.id, method: hit.method, path: {}, query: {}, headers: "", later: [] } : { key, title, chain: id, with: {} };
      let k;
      try { [k] = await during(adding, call("steps", { chain: { ...chain, steps: [step] } })); } catch (err) { return say(err.message); }
      if (!k) return;
      const asks = [...chain.asks];
      const i = chain.steps.length;
      if (k.opened) step = { ...step, headers: k.opened.headers, ...(k.opened.body ? { body: k.opened.body.text } : {}) };
      // What's needed comes from the last answer that has it by name, or is typed at the start.
      for (const f of fieldsOf(step, k)) {
        const from = giver(f.name, sources(i));
        const must = f.needed || step.chain !== undefined || (f.id.startsWith("path "));
        if (!from && !must) continue;
        const as = askName(f.name);
        if (!from && !asks.some((a) => a.name === as)) asks.push({ name: as, value: k.asks?.find((a) => a.name === f.name)?.value ?? "" });
        step = f.put(step, `{{${from ?? as}}}`);
      }
      input.value = "";
      hits.replaceChildren();
      openKey = key;
      info.set(key, k);
      change({ ...chain, asks, steps: [...chain.steps, step] }, true);
      const card = list.lastElementChild;
      settle(motion, [card]);
      list.querySelector(`[data-head="${key}"]`)?.focus();
    }
    adding.replaceChildren(el("div", { class: "add-in" }, icon("plus"), input), hits);
  }

  return {
    node, open, make, leave,
    get shown() { return !node.hidden; },
    /** The switch for where it's sent: what was answered there isn't what's answered here. */
    placed() { if (node.hidden) return; stop(); last = undefined; draw(); },
    /** Those with changes that aren't kept, by the id of what they're changes to, or a name of their own. */
    get drafts() { return [...drafts].map(([key, d]) => ({ key, name: d.chain.name, steps: d.chain.steps.length })); },
  };
}
