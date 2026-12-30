/**
 * What was sent today, on Dovre 2.0, with its answers: in memory only, as an answer from test can hold
 * somebody's data. It's gone at midnight and when Dovre stops, and it's nowhere but on the pack's own page.
 */
/** `line` is its path as it was sent, and `input` what the page asked for. */
export type SentItem<Input, Outcome> = { n: number; at: number; method: string; url: string; line: string; api: string; where: "local" | "test" | ""; input: Input; outcome: Outcome };

const MAX_SENT = 50;
/** The most text all of it holds together. */
const MAX_TEXT = 20_000_000;

export function createSent<Input, Outcome>(max = { items: MAX_SENT, text: MAX_TEXT }) {
  let all: (SentItem<Input, Outcome> & { size: number })[] = [];
  let count = 0;
  const today = (now: number) => new Date(now).setHours(0, 0, 0, 0);
  const prune = (now: number) => { all = all.filter((x) => x.at >= today(now)); return all; };
  return {
    add(item: Omit<SentItem<Input, Outcome>, "n">) {
      all = [{ ...item, n: ++count, size: JSON.stringify([item.input, item.outcome]).length }, ...prune(item.at)].slice(0, max.items);
      let text = 0;
      all = all.filter((x, i) => (text += x.size) <= max.text || i === 0);
    },
    /** The newest first. */
    list: (now: number): readonly SentItem<Input, Outcome>[] => prune(now),
    get: (n: unknown, now: number): SentItem<Input, Outcome> | undefined => prune(now).find((x) => x.n === n),
    prune,
  };
}
