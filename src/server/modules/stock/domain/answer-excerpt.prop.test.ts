import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { answerExcerpt } from "./answer-excerpt";

const plain = fc
  .array(fc.constantFrom("あ", "😀", "x", "1", "。"), { minLength: 1, maxLength: 200 })
  .map((chars) => chars.join(""));
const marker = fc.constantFrom("# ", "### ", "> ", "- ", "* ", "+ ", "3. ", "> - ");
const skipped = fc.constantFrom("", "   ", "```", "```ts", "|---|---|", "> ");

test.prop([fc.array(skipped, { maxLength: 4 }), fc.array(marker, { maxLength: 2 }), plain, plain])(
  "飛ばす行と行頭の記号の後の文は、120 文字までの抜粋になる",
  (before, markers, line, rest) => {
    const text = [...before, markers.join("") + line, rest].join("\n");
    expect(answerExcerpt(text)).toBe(Array.from(line).slice(0, 120).join(""));
  },
);
