import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { inlineDiffRanges, type InlineDiffLine } from "./diff-inline";

const pieces = fc.array(fc.constantFrom("あ", "、", "a", "b", " ", "  ", "😀", "1", "+"), {
  maxLength: 12,
});
const kinds = fc.constantFrom<InlineDiffLine["kind"]>("add", "del", "ctx");

test.prop([fc.array(fc.record({ kind: kinds, text: pieces.map((value) => value.join("")) }))])(
  "返す範囲は本文の内側に収まり、前から順に重ならず、空白だけの範囲を含まない",
  (lines) => {
    const ranges = inlineDiffRanges(lines);

    expect(ranges).toHaveLength(lines.length);
    for (const [index, lineRanges] of ranges.entries()) {
      const { text } = lines[index];
      for (const [rangeIndex, range] of lineRanges.entries()) {
        expect(range.from).toBeGreaterThanOrEqual(0);
        expect(range.to).toBeLessThanOrEqual(text.length);
        expect(range.from).toBeLessThan(range.to);
        expect(text.slice(range.from, range.to).trim()).not.toBe("");
        if (rangeIndex > 0) {
          expect(lineRanges[rangeIndex - 1].to).toBeLessThanOrEqual(range.from);
        }
      }
    }
  },
);

const words = fc.array(fc.constantFrom("alpha", "beta", "gamma", "delta"), {
  minLength: 1,
  maxLength: 6,
});
const replacement = fc.constantFrom("x", "y", "z");

test.prop([words, fc.integer({ min: 0, max: 5 }), replacement])(
  "語を 1 つ置き換えると、削除した行と追加した行の両方で、置き換えた語を含む範囲が返る",
  (list, rawIndex, next) => {
    const index = rawIndex % list.length;
    const before = list.join(" ");
    const removed = list[index];
    const after = [...list.slice(0, index), next, ...list.slice(index + 1)].join(" ");

    const ranges = inlineDiffRanges([
      { kind: "del", text: before },
      { kind: "add", text: after },
    ]);
    const covers = (text: string, word: string) =>
      ranges.some((lineRanges) =>
        lineRanges.some((range) => text.slice(range.from, range.to).includes(word)),
      );

    expect(ranges).toHaveLength(2);
    expect(covers(before, removed)).toBe(true);
    expect(covers(after, next)).toBe(true);
  },
);

const wordList = fc.array(fc.constantFrom("alpha", "beta", "gamma", "delta"), {
  minLength: 2,
  maxLength: 6,
});

test.prop([wordList, fc.integer({ min: 1, max: 3 })])(
  "空白の数だけを変えた組は、濃い範囲を返さない",
  (list, extra) => {
    const before = list.join(" ");
    const after = list.join(" ".repeat(extra + 1));

    expect(after).not.toBe(before);
    expect(
      inlineDiffRanges([
        { kind: "del", text: before },
        { kind: "add", text: after },
      ]),
    ).toEqual([[], []]);
  },
);

test.prop([fc.array(fc.record({ kind: kinds, text: pieces.map((value) => value.join("")) }))])(
  "変わらない行の範囲は常に空で、同じ入力には同じ範囲を返す",
  (lines) => {
    const ranges = inlineDiffRanges(lines);

    for (const [index, line] of lines.entries()) {
      if (line.kind === "ctx") expect(ranges[index]).toEqual([]);
    }
    expect(inlineDiffRanges(lines)).toEqual(ranges);
  },
);
