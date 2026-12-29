/**
 * What the packs' own pages on Dovre 2.0 share (the contract's `app`): kit.js and kit.css, put before a
 * page's own script and styles. A page's script can import nothing, so they go in as one text.
 */
import { readFileSync } from "node:fs";

const read = (at: string | URL) => readFileSync(at, "utf8").replaceAll("\r\n", "\n");
const kit = (name: string) => read(new URL(name, import.meta.url));

/** The script and styles in the `page/` folder beside `here`, a module's `import.meta.url`. */
export const pageOf = (here: string) => ({
  script: `${kit("./kit.js")}\n${read(new URL("./page/page.js", here))}`,
  styles: `${kit("./kit.css")}\n${read(new URL("./page/page.css", here))}`,
});
