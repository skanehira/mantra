import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { excerpt, excerptLines, remainingLines } from "./excerpt";

const noise = fc.constantFrom(
  "",
  "   ",
  "　",
  "# ",
  "## ",
  ">",
  "> ",
  "- ",
  "* ",
  "+ ",
  "1. ",
  "2) ",
  "```",
  "  ```ts",
  "```js",
  "| --- |",
  "|---|:--:|",
  "| :--- | ---: |",
);

const marker = fc.constantFrom("# ", "###### ", "> ", ">", "- ", "* ", "+ ", "12. ", "3) ");
const indent = fc.constantFrom("", " ", "  ", "　");
const word = fc.stringMatching(/^[a-zA-Zあ-ん]{1,8}$/);

const contentLine = fc
  .record({
    indent: indent,
    markers: fc.array(marker, { minLength: 0, maxLength: 3 }),
    word: word,
    trailing: fc.constantFrom("", " ", "　 "),
  })
  .map(({ indent, markers, word, trailing }) => ({
    text: `${indent}${markers.join("")}${word}${trailing}`,
    expected: word,
  }));

const bodyLine = fc.oneof(
  noise.map((text) => ({ noise: true as const, text })),
  contentLine.map((line) => ({ noise: false as const, ...line })),
);

const body = fc.array(bodyLine, { minLength: 0, maxLength: 12 }).map((lines) => ({
  text: lines.map((line) => line.text).join("\n"),
  expected: lines.find((line) => !line.noise)?.expected,
}));

const quoteLines = fc.integer({ min: 0, max: 4 });
const quote = quoteLines.map((count) =>
  Array.from({ length: count }, (_, index) => `引用${index + 1}`).join("\n"),
);

const structuredBody = fc
  .record({
    before: fc.array(
      fc.oneof(
        noise.map((text) => ({ text })),
        contentLine.map((line) => ({ ...line, content: true })),
      ),
      { maxLength: 10 },
    ),
    rest: fc.array(bodyLine, { maxLength: 8 }),
  })
  .map(({ before, rest }) => {
    const lines = [
      ...before.map((line) =>
        "content" in line
          ? { text: line.text, expected: line.expected }
          : { text: line.text, expected: undefined },
      ),
      ...rest.map((line) =>
        line.noise
          ? { text: line.text, expected: undefined }
          : { text: line.text, expected: line.expected },
      ),
    ];
    return {
      text: lines.map((line) => line.text).join("\n"),
      lines,
    };
  });

test.prop([body])(
  "本文の抜粋は、コードブロックの囲みの行と表の区切りの行を飛ばし、行頭の Markdown の記号を除いた最初の空でない行に一致する",
  ({ text, expected: generated }) => {
    const lines = text === "" ? [] : text.split("\n");
    const usable = (line: string) => {
      if (/^\s*```/.test(line)) return false;
      if (line.includes("|") && /^[|\-: \t　]*$/.test(line) && line.includes("-")) return false;
      return true;
    };
    const strip = (line: string) => {
      let rest = line.trimStart();
      for (;;) {
        const next = rest.replace(/^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "");
        if (next === rest) return rest.trim();
        rest = next.trimStart();
      }
    };
    const expected = lines.find((line) => usable(line) && strip(line) !== "");
    if (expected === undefined) {
      expect(excerpt(text)).toBe("");
      expect(excerptLines(text)).toBeNull();
      return;
    }
    expect(excerpt(text)).toBe(strip(expected));
    expect(excerptLines(text)?.text).toBe(strip(expected));
    expect(excerptLines(text)?.index).toBe(lines.indexOf(expected));
    if (generated !== undefined) expect(excerpt(text)).toBe(generated);
  },
);

test.prop([quote, structuredBody])(
  "残りの行の数は、引用の行の数 − 1 と、本文の抜粋に使った行より後ろの行の数の和に一致する",
  (quoteText, { text, lines }) => {
    const quoteCount = quoteText === "" ? 0 : quoteText.split("\n").length;
    const first = lines.findIndex((line) => line.expected !== undefined);
    const bodyCount = text === "" ? 0 : lines.length;
    const expected = Math.max(0, quoteCount - 1) + (first >= 0 ? bodyCount - 1 - first : bodyCount);
    expect(remainingLines(quoteText, text)).toBe(expected);
  },
);

it("表の区切りと見なすのは | と - を含む行だけで、| の無い --- は本文の行として使う", () => {
  expect(excerpt("---")).toBe("---");
  expect(excerpt("| --- |")).toBe("");
  expect(excerpt("| - |\n本文")).toBe("本文");
});
