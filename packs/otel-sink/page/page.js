/**
 * The OTel sink's page (../dovre2.ts), run by Dovre in the pack's part of it, after ../../page/kit.js:
 * the services, and their traces and logs as they come in. Everything shown goes in as text, as an app
 * can send anything.
 */
const STATE = { ok: ["OK", "ok"], warn: ["Erroring", "warn"], bad: ["Failing", "bad"], quiet: ["Quiet", ""] };
const LEVELS = { 0: "All", 13: "Warnings", 17: "Errors" };
const two = (n, l = 2) => String(n).padStart(l, "0");
const clock = (at, fine) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}${fine ? `.${two(d.getMilliseconds(), 3)}` : ""}`; };
const amount = (n) => (n === null ? "" : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n * 100) / 100));

function svg(tag, attrs, ...kids) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  node.append(...kids);
  return node;
}
/** A bar an hour for a day, with what failed at the foot of each. */
function bars(hours) {
  const top = Math.max(1, ...hours.map(([n]) => n));
  const h = (n) => (n ? Math.max(1.5, (n / top) * 26) : 0);
  return svg("svg", { class: "bars", viewBox: "0 0 120 28", preserveAspectRatio: "none", role: "img", "aria-label": `Requests by hour for a day, ${plural(hours.reduce((n, [x]) => n + x, 0), "in all", "in all")}, ${hours.reduce((n, [, e]) => n + e, 0)} failed` },
    ...hours.flatMap(([n, e], i) => [
      svg("rect", { class: n ? "bar-n" : "bar-0", x: i * 5 + 0.6, width: 3.8, y: 28 - (h(n) || 1), height: h(n) || 1, rx: 0.8 }),
      ...(e ? [svg("rect", { class: "bar-e", x: i * 5 + 0.6, width: 3.8, y: 28 - h(e), height: h(e), rx: 0.8 })] : []),
    ]));
}
/** A week of hourly means, with a gap where nothing came in. */
function trend(values) {
  const known = values.filter((v) => v !== null);
  const lo = Math.min(...known), hi = Math.max(...known), span = hi - lo || 1;
  let path = "", down = false;
  const dots = [];
  values.forEach((v, i) => {
    if (v === null) { down = false; return; }
    const x = (i / (values.length - 1)) * 238 + 1, y = 38 - ((v - lo) / span) * 34;
    if (!down && (values[i + 1] ?? null) === null) dots.push(svg("circle", { cx: x, cy: y, r: 1.8 }));
    path += `${down ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    down = true;
  });
  return svg("svg", { class: "trend", viewBox: "0 0 240 42", preserveAspectRatio: "none", role: "img", "aria-label": `From ${amount(lo)} to ${amount(hi)} over a week` }, svg("path", { d: path }), ...dots);
}

export default function ({ root, call, signal, onChange, motion: given }) {
  const motion = moving(given);
  let service, failed = false, level = 0, tab = "traces", words = "";
  let now; // What was said last.
  let opened; // The trace that's open.
  let watching;
  let held = false;

  // ── Listening ──
  const light = el("button", { type: "button", class: "small light", "aria-pressed": "true", onclick: () => { held = !held; held ? watching?.abort() : watch(); state(held ? "held" : "wait"); } }, el("i", { "aria-hidden": "true" }), el("span", {}, "Connecting"));
  function state(is) {
    light.dataset.is = is;
    light.setAttribute("aria-pressed", String(is !== "held"));
    light.title = is === "held" ? "Go on" : "Hold still";
    light.lastChild.textContent = { live: "Live", held: "Held still", wait: "Connecting", lost: "Trying again" }[is];
  }
  /** Listens until the page is left, hidden or held still, or something else is asked for. */
  async function watch(once) {
    watching?.abort();
    // Held still, something else that's asked for is read once.
    if ((held && !once) || document.hidden || signal.aborted) return;
    const mine = (watching = new AbortController());
    let heard;
    during(bar, new Promise((r) => { heard = r; mine.signal.addEventListener("abort", r); }));
    let wait = 1000;
    while (!mine.signal.aborted && !signal.aborted) {
      try {
        await call("watch", { service, failed, level }, { signal: mine.signal, onValue: (v) => { if (mine.signal.aborted) return; wait = 1000; heard(); state(held ? "held" : "live"); draw(v); if (held) mine.abort(); } });
      } catch (err) {
        if (mine.signal.aborted || signal.aborted) return;
        heard();
        if (!held) state("lost");
        starting.remove();
        if (!now) wide.replaceChildren(el("p", { class: "problem", role: "alert" }, err.message));
      }
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 30_000);
    }
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? watching?.abort() : watch()), { signal });

  // ── Services ──
  const cards = el("div", { class: "services", role: "group", "aria-label": "Services" });
  function card(s) {
    const pill = el("small", { class: "state" });
    const num = (label) => { const value = el("b", {}, ""); return [value, el("span", { class: "num" }, value, el("small", {}, label))]; };
    const [rpm, rpmBox] = num("a minute"), [err, errBox] = num("failed"), [p95, p95Box] = num("p95");
    const chart = el("div", { class: "chart" });
    const node = el("button", { type: "button", class: "service", onclick: () => { service = service === s.name ? undefined : s.name; if (!service && tab === "metrics") tab = "traces"; ask(); } },
      el("span", { class: "service-top" }, el("strong", {}, s.name), pill), chart, el("span", { class: "nums" }, rpmBox, errBox, p95Box));
    node.show = (x) => {
      const [word, tone] = STATE[x.status];
      pill.textContent = word;
      pill.className = `state ${tone}`;
      node.title = [x.version && `Version ${x.version}`, x.environment, `Last heard ${clock(x.lastAt)}`].filter(Boolean).join(" · ");
      motion.count(rpm, amount(x.rpm));
      motion.count(err, `${x.errPct}%`);
      motion.count(p95, x.n ? took(x.p95) : "–");
      err.className = x.errPct >= 5 ? "bad" : x.errPct >= 1 ? "warn" : "";
      const said = JSON.stringify(x.hours);
      if (chart.said !== said) { chart.said = said; chart.replaceChildren(bars(x.hours)); }
      node.setAttribute("aria-pressed", String(service === x.name));
    };
    return node;
  }

  // ── Traces, logs and metrics ──
  const list = el("div", { class: "rows" });
  const nothing = el("p", { class: "quiet nothing" });
  const detail = el("div", { class: "detail", hidden: true });
  const find = el("input", { type: "text", class: "filter", autocomplete: "off", spellcheck: "false", oninput: () => { words = find.value.trim().toLowerCase(); tab === "metrics" ? drawMetrics?.() : drawList(); } });
  let drawMetrics;
  const tools = el("div", { class: "tools" });
  let tabs;
  const bar = el("div", { class: "bar" });
  const body = el("div", { class: "split" }, el("div", { class: "panel listing" }, bar, list, nothing), detail);
  const wide = el("div", { class: "setup" });

  function drawBar() {
    tabs = choice({ motion, tabs: true, label: "What came in", value: tab, options: [{ key: "traces", label: "Traces" }, { key: "logs", label: "Logs" }, ...(service ? [{ key: "metrics", label: "Metrics" }] : [])], onpick: (k) => { tab = k; list.replaceChildren(); drawTools(); k === "metrics" ? metrics() : drawList(); settle(motion, list.children, { step: 10 }); } });
    bar.replaceChildren(tabs.node, tools);
    drawTools();
  }
  function drawTools() {
    find.placeholder = tab === "logs" ? "Find in the logs" : tab === "metrics" ? "Find a metric" : "Find a trace";
    find.setAttribute("aria-label", find.placeholder);
    tools.replaceChildren(...[
      service && el("button", { type: "button", class: "small only", title: "Show every service", onclick: () => { service = undefined; if (tab === "metrics") tab = "traces"; ask(); } }, el("span", {}, service), icon("x")),
      tab === "traces" && choice({ motion, label: "Which traces", value: failed ? "failed" : "all", options: [{ key: "all", label: "All" }, { key: "failed", label: "Failed" }], onpick: (k) => { failed = k === "failed"; watch(true); } }).node,
      tab === "logs" && choice({ motion, label: "Which logs", value: String(level), options: Object.entries(LEVELS).map(([key, label]) => ({ key, label })), onpick: (k) => { level = Number(k); watch(true); } }).node,
      find,
    ].filter(Boolean));
  }
  /** Something else is looked at: what's there stays until the answer comes. */
  function ask() {
    for (const c of cards.children) c.setAttribute("aria-pressed", String(c.key === service));
    list.replaceChildren();
    drawBar();
    if (tab === "metrics") metrics();
    else {
      nothing.textContent = "";
      later(() => { if (tab !== "metrics" && !list.children.length && !nothing.textContent) list.replaceChildren(rowGhosts()); });
    }
    watch(true);
  }

  const rowGhosts = () => ghosts("Reading what came in", "", ...shapes(8, "ghost-row", "", "bar-ghost"));
  /** The page as it will be, for when the first answer takes a while. */
  const starting = el("div", { class: "starting" });
  const traceRow = (t) => {
    const time = el("span", { class: "time" }, clock(t.start_us / 1000)), name = el("strong", {}), about = el("small", {}), length = el("i", { "aria-hidden": "true" }), took_ = el("span", { class: "took" }), went = el("span", { class: "went" });
    const node = el("button", { type: "button", class: "trace", onclick: () => open(t.trace_id) }, time, el("span", { class: "what" }, name, about), el("span", { class: "length" }, length), took_, went);
    node.show = (x, longest) => {
      time.textContent = clock(x.start_us / 1000);
      name.textContent = x.name;
      about.textContent = [x.service, x.spans > 1 && `${x.spans} spans`].filter(Boolean).join(" · ");
      length.style.width = `${Math.max(2, (x.dur_us / longest) * 100)}%`;
      took_.textContent = took(x.dur_us / 1000);
      went.className = `went ${x.errors ? "bad" : ""}`;
      went.textContent = x.errors ? x.err_type || (x.http_status >= 400 ? `HTTP ${x.http_status}` : "Failed") : x.http_status ? String(x.http_status) : "";
      node.setAttribute("aria-current", String(opened === x.trace_id));
    };
    return node;
  };
  const logRow = (l) => el("div", { class: `log ${l.severity >= 17 ? "bad" : l.severity >= 13 ? "warn" : ""}` },
    el("span", { class: "time" }, clock(l.at, true)), el("span", { class: "level" }, l.level),
    el("span", { class: "what" }, el("span", { class: "text" }, l.text), el("small", {}, l.service, l.trace && el("button", { type: "button", class: "link", onclick: () => open(l.trace) }, "Its trace"))));

  function drawList(first) {
    if (!now || tab === "metrics") return;
    const has = (...parts) => !words || parts.some((p) => p && String(p).toLowerCase().includes(words));
    let fresh;
    list.querySelector(":scope > .ghosts")?.remove();
    const empty = !list.children.length;
    if (tab === "traces") {
      const items = now.traces.filter((t) => has(t.name, t.service, t.err_type, t.http_status, t.trace_id));
      const longest = Math.max(1, ...items.map((t) => t.dur_us));
      fresh = keyed(list, items, (t) => t.trace_id, traceRow, (node, t) => node.show(t, longest));
    } else fresh = keyed(list, now.logs.filter((l) => has(l.text, l.service, l.level)), (l) => l.id, logRow);
    nothing.textContent = list.children.length ? "" : words ? "Nothing here matches." : tab === "logs" ? (level ? "Nothing that bad. Good." : "No logs in the last day.") : failed ? "Nothing has failed in the last day." : "No traces in the last day.";
    if (first || empty) settle(motion, fresh, { step: 12, from: 5, ms: 220 });
    else for (const node of fresh.slice(0, 20)) motion.animate(node, [{ backgroundColor: "var(--cx-accent-wash)", opacity: 0.2, transform: "translateY(-6px)" }, { backgroundColor: "var(--cx-accent-wash)", opacity: 1, transform: "none", offset: 0.3 }, { backgroundColor: "transparent" }], 1100);
  }
  async function metrics() {
    const mine = service;
    const gone = () => signal.aborted || tab !== "metrics" || service !== mine;
    nothing.textContent = "";
    // Another service's, until this one's are here.
    drawMetrics = undefined;
    let got;
    const off = later(() => { if (!gone()) list.replaceChildren(ghosts("Reading the metrics", "metrics", ...shapes(6, "metric", "", "tall"))); });
    try { got = await call("metrics", mine); } catch (err) {
      off();
      if (!gone()) { list.replaceChildren(); nothing.textContent = err.message; }
      return;
    }
    off();
    if (gone()) return;
    drawMetrics = () => {
      const items = got.filter((m) => m.name.toLowerCase().includes(words));
      list.replaceChildren(el("div", { class: "metrics" }, ...items.map((m) => el("div", { class: "metric" }, el("strong", {}, m.name), el("b", {}, amount(m.values.findLast((v) => v !== null)), m.unit && el("small", {}, ` ${m.unit}`)), trend(m.values)))));
      nothing.textContent = items.length ? "" : got.length ? "Nothing here matches." : "It has sent no metrics in a week.";
    };
    drawMetrics();
    settle(motion, list.querySelectorAll(".metric"));
  }

  // ── A trace ──
  async function open(id) {
    if (opened === id && !detail.hidden) return close();
    opened = id;
    for (const n of list.children) if (n.key) n.setAttribute("aria-current", String(n.key === id));
    let got;
    const off = later(() => {
      if (signal.aborted || opened !== id) return;
      detail.hidden = false;
      body.classList.add("two");
      detail.replaceChildren(el("div", { class: "panel" }, el("div", { class: "panel-head" }, el("h3", {}, "Trace"), el("div", { class: "end" }, el("button", { type: "button", class: "bare", "aria-label": "Close the trace", onclick: close }, icon("x")))), ghosts("Reading the trace", "fall", ...shapes(7, "ghost-span", "", "bar-ghost"))));
    });
    try { got = await call("trace", id); } catch (err) { got = { problem: err.message }; }
    off();
    if (signal.aborted || opened !== id) return;
    detail.hidden = false;
    body.classList.add("two");
    const shut = el("button", { type: "button", class: "bare", "aria-label": "Close the trace", onclick: close }, icon("x"));
    if (got.problem || !got.spans.length) {
      detail.replaceChildren(el("div", { class: "panel" }, el("div", { class: "panel-head" }, el("h3", {}, "Trace"), el("div", { class: "end" }, shut)), el("p", { class: got.problem ? "problem" : "quiet" }, got.problem ?? "Its spans are gone. They're kept a day.")));
      return;
    }
    const start = Math.min(...got.spans.map((s) => s.start)), total = Math.max(1, ...got.spans.map((s) => s.start + s.took - start));
    const bad = got.spans.filter((s) => s.failed).length;
    const rows = got.spans.map((s) => {
      const more = el("div", { class: "span-more", hidden: true });
      const fill = el("i", { "aria-hidden": "true" });
      const from = ((s.start - start) / total) * 100;
      fill.style.left = `${Math.min(99.4, from)}%`;
      fill.style.width = `${Math.max(0.6, Math.min(100 - from, (s.took / total) * 100))}%`;
      const name = el("span", { class: "span-name" }, el("strong", {}, s.name), el("small", {}, [s.service, s.kind].filter(Boolean).join(" · ")));
      name.style.paddingLeft = `${Math.min(s.depth, 10) * 12}px`;
      const head = el("button", { type: "button", class: "span-row", "aria-expanded": "false", onclick: () => {
        const show = more.hidden;
        head.setAttribute("aria-expanded", String(show));
        more.hidden = !show;
        if (show && !more.children.length) more.append(about(s, start));
        if (show) motion.animate(more, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], 180);
      } }, name, el("span", { class: "track" }, fill), el("span", { class: "took" }, took(s.took / 1000)));
      return el("div", { class: `span${s.failed ? " bad" : ""}` }, head, more);
    });
    const ticks = el("div", { class: "ticks", "aria-hidden": "true" }, ...[0, 0.25, 0.5, 0.75, 1].map((x) => el("span", {}, took((total * x) / 1000))));
    const services = new Set(got.spans.map((s) => s.service)).size;
    const panel = el("div", { class: "panel" },
      el("div", { class: "panel-head" }, el("h2", {}, got.spans[0].name), el("div", { class: "end" }, copyButton(id, "Copy id"), shut)),
      el("div", { class: "facts" }, el("span", {}, clock(start / 1000, true)), el("span", {}, took(total / 1000)), el("span", {}, plural(got.spans.length, "span", "spans")), services > 1 && el("span", {}, `${services} services`), bad > 0 && el("span", { class: "bad" }, `${bad} failed`)),
      el("div", { class: "fall" }, ticks, ...rows),
      got.logs.length > 0 && el("div", { class: "trace-logs" }, el("h3", {}, "Logs"), ...got.logs.map((l) => logRow({ ...l, trace: undefined }))));
    detail.replaceChildren(panel);
    settle(motion, [panel.children[0], panel.children[1]]);
    // The bars run out from where each one starts, in the order it happened.
    rows.slice(0, 80).forEach((r) => {
      const fill = r.querySelector(".track > i");
      motion.animate(fill, [{ transform: "scaleX(0)" }, { transform: "none" }], 420, (parseFloat(fill.style.left) / 100) * 380);
    });
    // What failed deepest is most often why.
    const why = got.spans.findLastIndex((s) => s.failed);
    if (why >= 0) rows[why].querySelector(".span-row").click();
    if (detail.getBoundingClientRect().top > innerHeight - 160) detail.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function about(s, start) {
    let attrs = [];
    try { attrs = Object.entries(JSON.parse(s.attrs ?? "{}")); } catch { attrs = [["Attributes", s.attrs]]; }
    return el("dl", {}, ...[["Started", `+${took((s.start - start) / 1000)}`], s.http && ["Request", s.http], s.status && ["Status", String(s.status)], s.wrong && ["Failed with", s.wrong], s.said && ["Said", s.said], ...attrs.map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]), ["Span", s.id]].filter(Boolean).flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
  }
  function close() {
    opened = undefined;
    detail.hidden = true;
    detail.replaceChildren();
    body.classList.remove("two");
    for (const n of list.children) if (n.key) n.setAttribute("aria-current", "false");
  }

  // ── Sending here ──
  let hope; // The wait for the first of it.
  function setup(v) {
    // New and not used yet, it's what the page is about. After that it's a footnote.
    const up = !v.services.length || Boolean(v.fresh && !v.token?.usedAt);
    if (up) shell.prepend(wide); else shell.append(wide);
    const said = JSON.stringify([v.url, v.token?.madeAt, Boolean(v.token?.usedAt), v.fresh, up]);
    if (wide.said === said) return;
    wide.said = said;
    hope?.stop();
    hope = undefined;
    const value = (k, x) => el("div", { class: "env" }, el("code", {}, k), el("code", { class: "env-value" }, x), copyButton(`${k}=${x}`));
    const lines = [["OTEL_EXPORTER_OTLP_ENDPOINT", v.url], ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"], ...(v.fresh ? [["OTEL_EXPORTER_OTLP_HEADERS", `Authorization=Bearer%20${v.fresh}`]] : [])];
    const head = !v.token ? "Make a token, and point an app here" : v.fresh ? "Your new token, shown for ten minutes" : "Sending here";
    const how = el("div", { class: "envs" }, ...lines.map(([k, x]) => value(k, x)), lines.length > 1 && el("div", {}, copyButton(lines.map(([k, x]) => `${k}=${x}`).join("\n"), "Copy them all")));
    const told = !v.token ? "Nothing gets in until there's a token. The button is under this." : v.fresh ? "" : `The token was made ${new Date(v.token.madeAt).toLocaleDateString()}, ${v.token.usedAt ? `and last used ${new Date(v.token.usedAt).toLocaleString()}` : "and hasn't been used"}. It isn't shown again: replace it if it's lost.`;
    if (v.token && !v.services.length) hope = waiting({ motion, signal, title: "Listening for the first app" });
    const parts = [hope && hope.node, told && el("p", { class: "quiet" }, told), how];
    wide.replaceChildren(!up ? el("details", {}, el("summary", {}, icon("right"), "Sending here"), ...parts.filter(Boolean)) : el("div", { class: "panel" }, el("h2", {}, head), ...parts.filter(Boolean)));
  }

  function draw(v) {
    const first = !now;
    now = v;
    starting.remove();
    const some = v.services.length > 0;
    shell.classList.toggle("none", !some);
    setup(v);
    const order = { bad: 0, warn: 1, ok: 2, quiet: 3 };
    const sorted = [...v.services].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
    settle(motion, keyed(cards, sorted, (s) => s.name, card, (node, s) => node.show(s)));
    motion.count(total, plural(v.counts.spans, "span", "spans"));
    drawList(first);
  }
  const total = el("span", { class: "quiet" });
  const shell = el("div", { class: "otel none" }, el("div", { class: "top" }, light, total), cards, body, wide);
  root.append(shell);
  drawBar();
  state("wait");
  later(() => {
    if (now || signal.aborted || wide.children.length) return;
    starting.replaceChildren(ghosts("Reading what came in", "services", ...shapes(4, "service", "", "tall", "")), el("div", { class: "panel listing" }, rowGhosts()));
    shell.prepend(starting);
  });
  watch();
  // Something was pressed around this, such as a new token.
  onChange(() => { if (!held) watch(); });
}
