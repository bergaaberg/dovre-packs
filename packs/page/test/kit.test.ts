/** The parts of the shared page script (../kit.js) that need no browser: JSON kept as written, what changed in it, and colouring that loses nothing. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import { pageOf } from "../kit.ts";

type Node = { kind: string; s: string; kids?: [string | number, Node][] };
type Kit = { jsonNodes(text: string): Node | undefined; changes(node: Node, old?: Node): number; tokens(text: string, lang: string): [string, string][]; namesIn(node: Node, max?: number): string[][]; during<T>(node: object, asked: Promise<T>): Promise<T> };
const { script, styles } = pageOf(new URL("../../http/dovre2.ts", import.meta.url).href);
// The page's own script has one export, and nothing in either may touch the page before it's called.
const kit = await import(`data:text/javascript,${encodeURIComponent(`${script}\nexport { jsonNodes, changes, tokens, during, namesIn };`)}`) as Kit & { default: unknown };
const nodes = (v: unknown) => kit.jsonNodes(typeof v === "string" ? v : JSON.stringify(v))!;

test("a page is the kit and its own script and styles, as one text each", () => {
  assert.equal(typeof kit.default, "function");
  assert.ok(script.indexOf("function jsonTree") < script.indexOf("export default"));
  assert.ok(styles.includes(".tree") && styles.includes(".http"));
  assert.ok(!script.includes("\r") && !/^\s*import\s/m.test(script), "it can import nothing");
});

test("JSON keeps its values as they were written", () => {
  const n = nodes('{ "id": 9007199254740993, "sum": 1.50, "e": -1E+2, "ok": true, "none": null, "s": "a\\"b\\u00e5", "list": [ 1, {} , [] ] }');
  assert.deepEqual(n.kids!.map(([k, v]) => [k, v.kind, v.s]), [
    ["id", "num", "9007199254740993"], ["sum", "num", "1.50"], ["e", "num", "-1E+2"], ["ok", "word", "true"], ["none", "word", "null"], ["s", "str", '"a\\"b\\u00e5"'], ["list", "arr", "[ 1, {} , [] ]"],
  ]);
  assert.deepEqual([nodes("[]").kids, nodes(" 1 ").s, nodes('"x"').kind], [[], "1", "str"]);
  for (const bad of ["", "{", "{'a':1}", "[1,]", "undefined", "<html>"]) assert.equal(kit.jsonNodes(bad), undefined, bad);
  assert.equal(kit.jsonNodes("[".repeat(5000) + "]".repeat(5000)), undefined, "too deep is no tree, and no crash");
});

test("names and values from outside stay text", () => {
  const n = nodes({ [H]: H, __proto__x: 1 });
  assert.deepEqual(n.kids![0]![0], H);
  assert.equal(JSON.parse(n.kids![0]![1].s), H);
  const own = nodes('{"__proto__": {"polluted": 1}, "constructor": 2}');
  assert.deepEqual(own.kids!.map(([k]) => k), ["__proto__", "constructor"]);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(kit.changes(own, own), 0);
});

test("what changed is counted by name, and by id in a list where all have one", () => {
  const n = (a: unknown, b: unknown) => kit.changes(nodes(b), nodes(a));
  assert.equal(n({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }), 0);
  assert.equal(n({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 }), 2);
  assert.equal(n({ a: 1, b: 2 }, { a: 1 }), 1, "gone");
  assert.equal(n([{ id: 1, s: "x" }, { id: 2, s: "y" }], [{ id: 2, s: "y" }, { id: 1, s: "z" }]), 1, "moved isn't changed");
  assert.equal(n([1, 2], [0, 1, 2]), 3, "by place without ids");
  assert.equal(n({ a: 1 }, [1]), 1);
  assert.equal(kit.changes(nodes({ a: 1 })), 1, "nothing to compare with");
});

test("an answer's names come once each with what they're in, and never a value", () => {
  assert.deepEqual(kit.namesIn(nodes({ id: 1, customer: { id: 2, name: "Private" }, lines: [{ id: 3 }, { id: 4 }], tagIds: [5, 6], none: {}, [H]: H })), [["id"], ["id", "customer"], ["name", "customer"], ["id", "lines"], ["tagIds"], [H]]);
  assert.deepEqual(kit.namesIn(nodes([{ id: 1 }, { id: 2 }])), [["id"]]);
  assert.equal(kit.namesIn(nodes(Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`n${i}`, i]))), 300).length, 300);
});

test("a wait shows only when it's long, and until the last one asked has its answer, however it goes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const on = new Set<string>(), node = { classList: { add: (c: string) => on.add(c), remove: (c: string) => on.delete(c) } };
  const ask = () => { const p = Promise.withResolvers<number>(); return { ...p, given: kit.during(node, p.promise) }; };
  const settled = () => new Promise<void>((r) => setImmediate(r));
  const quick = ask();
  t.mock.timers.tick(200);
  quick.resolve(1);
  assert.equal(await quick.given, 1);
  await settled();
  t.mock.timers.tick(5000);
  assert.equal(on.size, 0, "a quick answer shows nothing");
  const old = ask(), late = ask();
  t.mock.timers.tick(300);
  assert.ok(on.has("busy"));
  old.reject(new Error("Stopped"));
  await assert.rejects(old.given);
  await settled();
  assert.ok(on.has("busy"), "the newer one is still out");
  late.reject(new Error("No"));
  await assert.rejects(late.given);
  await settled();
  assert.equal(on.size, 0);
});

test("colouring gives back all of the text, whatever it is", () => {
  const texts = [H, "", "SELECT \"a\"\"b\", 'it''s' -- note\nFROM t /* open", '{"a": [1, true, "\\"x"], "b', "'never closed", "\u202e\u0000æøå 💥", "{".repeat(3000)];
  for (const lang of ["sql", "json"]) for (const t of texts) assert.equal(kit.tokens(t, lang).map(([, s]) => s).join(""), t, `${lang}: ${t.slice(0, 40)}`);
  const kinds = (t: string, lang: string) => kit.tokens(t, lang).filter(([k]) => k && k !== "mark").map(([k, s]) => `${k}:${s}`);
  assert.deepEqual(kinds("select who from \"t\" where n = 1 and s = 'from'", "sql"), ["word:select", "word:from", 'key:"t"', "word:where", "num:1", "word:and", "str:'from'"]);
  assert.deepEqual(kinds('{"a": "b", "n": -1, "t": null}', "json"), ['key:"a"', 'str:"b"', 'key:"n"', "num:-1", 'key:"t"', "word:null"]);
});
