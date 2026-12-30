/**
 * The single values in some JSON, each with where it is: what a chain's step fills in, and what an answer
 * has to give. The page runs this very function too (`shared` in ../page/kit.ts), so it uses nothing from
 * outside itself.
 */

/** `path` is as `$.lines[0].sku`. `ref` is a `{{…}}` outside of quotes, which stands where a value will be. */
export type Leaf = { path: string; start: number; end: number; kind: "str" | "num" | "word" | "ref" };

/** Undefined when it isn't JSON, apart from its `{{…}}`. A value under a name with odd signs in it has no path, and isn't there. */
export function jsonLeaves(text: string, max = 300): Leaf[] | undefined {
  const out: Leaf[] = [];
  let i = 0;
  const space = () => { while (/\s/.test(text[i] ?? "")) i++; };
  const string = () => { const from = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; return text.slice(from, ++i); };
  const value = (path: string | undefined, depth: number): void => {
    space();
    const start = i, c = text[i];
    const leaf = (kind: Leaf["kind"]) => { if (path !== undefined && out.length < max) out.push({ path, start, end: i, kind }); };
    if (depth > 200) throw new Error("deep");
    if (c === '"') { string(); return leaf("str"); }
    if (text.startsWith("{{", i)) { i = text.indexOf("}}", i) + 2; return leaf("ref"); }
    if (c !== "{" && c !== "[") {
      while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
      return leaf(/^[tfn]/.test(c ?? "") ? "word" : "num");
    }
    const close = c === "{" ? "}" : "]";
    i++;
    let n = 0;
    for (space(); text[i] !== close; space()) {
      if (text[i] === ",") { i++; continue; }
      let at = path === undefined ? undefined : `${path}[${n++}]`;
      if (c === "{") {
        const name = JSON.parse(string()) as string;
        at = path === undefined || !/^[\p{L}\p{N}_-]{1,100}$/u.test(name) ? undefined : `${path}.${name}`;
        space();
        i++;
      }
      value(at, depth + 1);
    }
    i++;
  };
  try {
    JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|\{\{[^{}]*\}\}/g, (m) => (m[0] === '"' ? m : "0")));
    value("$", 0);
    return out;
  } catch {
    return undefined;
  }
}
