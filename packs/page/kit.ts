/**
 * What the packs' own pages on Dovre 2.0 share (the contract's `app`): kit.js and kit.css, put before a
 * page's own script and styles. A page's script can import nothing, so they go in as one text.
 */
import { readFileSync } from "node:fs";

const read = (at: string | URL) => readFileSync(at, "utf8").replaceAll("\r\n", "\n");
const kit = (name: string) => read(new URL(name, import.meta.url));

/**
 * The script and styles in the `page/` folder beside `here`, a module's `import.meta.url`. `also` are more
 * scripts there, put before page.js. `shared` are functions of the pack's that the page has too: each is
 * put in as its own text, so it can't use anything from outside itself.
 */
export const pageOf = (here: string, { also = [], shared = {} }: { also?: readonly string[]; shared?: Readonly<Record<string, (...args: never[]) => unknown>> } = {}) => ({
  script: [
    kit("./kit.js"), ...Object.entries(shared).map(([name, fn]) => `const ${name} = ${fn.toString()};`),
    ...[...also, "page.js"].map((name) => read(new URL(`./page/${name}`, here))),
  ].join("\n"),
  styles: `${kit("./kit.css")}\n${read(new URL("./page/page.css", here))}`,
});
