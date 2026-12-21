import { EMOJI } from "./emoji-data";

export type EmojiMatch = { from: number; to: number; emoji: string };
export type SkipRange = { from: number; to: number };

const SHORTCODE = /:([a-z0-9_+-]+):/g;

export function findEmoji(text: string, skip: readonly SkipRange[] = []): EmojiMatch[] {
  const matches: EmojiMatch[] = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    const lineStart = offset;
    let converted = false;
    const pattern = new RegExp(SHORTCODE.source, "g");
    for (let found; (found = pattern.exec(line));) {
      const from = lineStart + found.index;
      const to = from + found[0].length;
      const emoji = EMOJI[found[1]];
      if (emoji === undefined) continue;
      if (skip.some((range) => range.from < to && from < range.to)) continue;
      const before = found.index === 0 ? undefined : line[found.index - 1];
      if (!converted && before !== undefined && before !== " " && before !== "\t") continue;
      matches.push({ from, to, emoji });
      converted = true;
    }
    offset = lineStart + line.length + 1;
  }
  return matches;
}
