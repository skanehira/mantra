import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { highlightParts, matchRanges, searchTerms } from "./search-picker";

const word = fc
  .string({ minLength: 1, maxLength: 4 })
  .filter((value) => value.trim() !== "" && !/\s/.test(value));
const asciiLower = (value: string) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

it("検索語を空白で分け、空の語と前後の空白を除く", () => {
  expect(searchTerms("  Foo\tBAR  baz ")).toEqual(["Foo", "BAR", "baz"]);
  fc.assert(
    fc.property(
      fc.array(word, { minLength: 1, maxLength: 5 }),
      fc.array(fc.constantFrom(" ", "\t", "\n", "  "), { minLength: 1, maxLength: 6 }),
      (words, separators) => {
        const query =
          separators[0]! +
          words
            .map((value, index) => value + separators[(index + 1) % separators.length]!)
            .join("");
        expect(searchTerms(query)).toEqual(words);
      },
    ),
  );
});

it("一致した範囲は重ならずに並び、語の出現をすべて覆う", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.array(word, { maxLength: 3 }), (text, terms) => {
      const ranges = matchRanges(text, terms);
      const lowered = asciiLower(text);
      for (const [index, range] of ranges.entries()) {
        expect(range.from).toBeGreaterThanOrEqual(0);
        expect(range.to).toBeGreaterThan(range.from);
        expect(range.to).toBeLessThanOrEqual(text.length);
        if (index > 0) expect(range.from).toBeGreaterThan(ranges[index - 1]!.to);
      }
      for (const term of terms) {
        const needle = asciiLower(term);
        let at = lowered.indexOf(needle);
        while (at >= 0) {
          expect(ranges.some((range) => range.from <= at && at + needle.length <= range.to)).toBe(
            true,
          );
          at = lowered.indexOf(needle, at + 1);
        }
      }
      if (terms[0] && asciiLower(text).includes(asciiLower(terms[0]))) {
        expect(ranges.length).toBeGreaterThan(0);
      }
    }),
  );
});

it("英字の大文字と小文字を区別せず、% と _ を文字として探す", () => {
  expect(matchRanges("100%_match", ["%_"])).toEqual([{ from: 3, to: 5 }]);
  expect(matchRanges("100abcx", ["%_x"])).toEqual([]);
  fc.assert(
    fc.property(
      fc.string({ maxLength: 10 }),
      fc.string({ minLength: 1, maxLength: 4 }).filter((value) => /^[A-Za-z]+$/.test(value)),
      fc.string({ maxLength: 10 }),
      (before, value, after) => {
        const text = `${before}${value}${after}`;
        const lowered = asciiLower(text);
        const at = lowered.indexOf(value.toLowerCase());
        const ranges = matchRanges(text, [value.toLowerCase()]);
        expect(ranges.length).toBeGreaterThan(0);
        expect(ranges.some((range) => range.from <= at && at + value.length <= range.to)).toBe(
          true,
        );
      },
    ),
  );
});

it("ハイライトの部品は元の文字列をつなぎ直すと元に戻り、一致があれば一致の部品を持つ", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.array(word, { maxLength: 3 }), (text, terms) => {
      const parts = highlightParts(text, terms);
      expect(parts.map(({ text: part }) => part).join("")).toBe(text);
      const matched = parts.filter(({ match }) => match);
      expect(matched.map(({ text: part }) => part).join("")).toBe(
        matchRanges(text, terms)
          .map((range) => text.slice(range.from, range.to))
          .join(""),
      );
      if (matchRanges(text, terms).length > 0) expect(matched.length).toBeGreaterThan(0);
    }),
  );
});
