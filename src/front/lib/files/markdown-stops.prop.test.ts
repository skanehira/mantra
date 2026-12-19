import "../../../test/fast-check";
import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { Text } from "@codemirror/state";
import { concealedRanges } from "./markdown-decorations";
import { stopAt, visibleStops } from "./markdown-stops";

type Piece = { source: string; stops: number[] };

const clusters = (text: string) => {
  const starts: number[] = [];
  let at = 0;
  for (const char of text) {
    starts.push(at);
    at += char.length;
  }
  return starts;
};
const letters = fc
  .array(fc.constantFrom("a", "ガ", "z"), { minLength: 1, maxLength: 4 })
  .map((chars) => chars.join(""));
const plain = fc
  .array(fc.constantFrom("a", "ガ", "😀"), { minLength: 1, maxLength: 4 })
  .map((chars): Piece => {
    const source = chars.join("");
    return { source, stops: clusters(source) };
  });
const wrapped = (open: string, close: string) =>
  letters.map((word): Piece => ({
    source: `${open}${word}${close}`,
    stops: clusters(word).map((at) => at + open.length),
  }));
const visibleWrapped = (open: string, close: string) =>
  letters.map((word): Piece => {
    const source = `${open}${word}${close}`;
    return { source, stops: clusters(source) };
  });
const rawLink = letters.map((word): Piece => {
  const source = `[${word}](https://example.com/guide)`;
  return { source, stops: clusters(source) };
});
const htmlAnchor = letters.map((word): Piece => {
  const prefix = '<a href="https://example.com/">';
  return {
    source: `${prefix}${word}</a>`,
    stops: clusters(word).map((at) => at + prefix.length),
  };
});
const piece = fc.oneof(
  plain,
  visibleWrapped("**", "**"),
  wrapped("`", "`"),
  visibleWrapped("~~", "~~"),
  rawLink,
  htmlAnchor,
  letters.map((word): Piece => ({ source: `![${word}](a.png)`, stops: [0] })),
);

test.prop([fc.boolean(), fc.array(piece, { minLength: 1, maxLength: 5 })])(
  "（US-024）強調・コード・リンク・画像・リストの記号を混ぜた行で、見えている文字の桁を左から順にすべて返し、隠した記号の桁を返さない",
  (listed, pieces) => {
    const prefix = listed ? "- " : "";
    let line = prefix;
    const expected = listed ? [0] : [];
    for (const [index, { source, stops }] of pieces.entries()) {
      if (index > 0) {
        expected.push(line.length);
        line += " ";
      }
      expected.push(...stops.map((at) => at + line.length));
      line += source;
    }
    const doc = Text.of(["前".repeat(200), line]);

    const concealed =
      concealedRanges(doc, doc.line(2).from, doc.length, undefined, doc.line(2)).get(2) ?? [];

    expect(visibleStops(line, concealed)).toEqual(expected);
  },
);

test.prop([
  fc
    .uniqueArray(fc.nat({ max: 40 }), { maxLength: 8 })
    .map((stops) => stops.toSorted((a, b) => a - b)),
  fc.nat({ max: 45 }),
])(
  "（US-024）行き先の桁が隠した記号の中なら直前の見えている桁に、行の頭までに無ければ直後の見えている桁に、見えている文字が無い行では行の頭に置く",
  (stops, column) => {
    const before = stops.filter((stop) => stop <= column);

    expect(stopAt(stops, column)).toBe(before.at(-1) ?? stops[0] ?? 0);
  },
);
