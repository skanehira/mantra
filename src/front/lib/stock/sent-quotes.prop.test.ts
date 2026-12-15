import { expect } from "vite-plus/test";
import { fc, test } from "@fast-check/vitest";
import type { Quote } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { sentQuoteRanges, type SentQuoteItem } from "./sent-quotes";

const line = fc.string({ maxLength: 6 }).filter((text) => !text.includes("\n"));
const quoteText = fc.array(line, { minLength: 1, maxLength: 4 }).map((lines) => lines.join("\n"));
const bodyText = fc
  .array(
    line.filter((text) => !text.startsWith(">")),
    { minLength: 1, maxLength: 3 },
  )
  .map((lines) => lines.join("\n"));
const position = { line: 1, col: 0 };
const quoteOf = (kind: Quote["kind"], text: string): Quote => {
  switch (kind) {
    case "conversation":
      return {
        kind,
        mode: "line",
        text,
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 0 },
      };
    case "file":
      return { kind, mode: "line", text, path: "a.ts", start: position, end: position };
    case "design_diff":
      return { kind, mode: "line", text, path: "a.md", start: position, end: position };
    case "pr_diff":
      return {
        kind,
        mode: "line",
        text,
        path: "a.ts",
        commit: "0".repeat(40),
        start: { ...position, side: "new" },
        end: { ...position, side: "new" },
      };
    case "terminal":
      return { kind, mode: "line", text };
  }
};
const kind = fc.constantFrom<Quote["kind"]>(
  "conversation",
  "file",
  "design_diff",
  "pr_diff",
  "terminal",
);
const permutation = (length: number) =>
  fc.shuffledSubarray(
    Array.from({ length }, (_, index) => index),
    { minLength: length },
  );
const sent = fc
  .record({
    entries: fc.array(fc.record({ kind, text: quoteText, body: bodyText, stale: fc.boolean() }), {
      minLength: 1,
      maxLength: 5,
    }),
    partOf: fc.array(fc.nat(), { maxLength: 2 }),
  })
  .map(({ entries, partOf }) => [
    ...entries,
    ...partOf.map((index) => {
      const source = entries[index % entries.length];
      return { ...source, text: source.text.split("\n")[0] };
    }),
  ])
  .chain((all) =>
    fc.record({
      all: fc.constant(all),
      ids: permutation(all.length),
      arrival: permutation(all.length),
    }),
  )
  .map(({ all, ids, arrival }) => {
    const items = all.map((entry, index): SentQuoteItem & { text: string } => ({
      id: String(ids[index]).padStart(2, "0"),
      quote: quoteOf(entry.kind, entry.text),
      stale: entry.stale,
      text: entry.body,
    }));
    return { items, arrival };
  });

test.prop([sent])(
  "指示の文の形で組み立てた発言から全件の範囲が見つかり、範囲の行から「> 」を外して連ねると件の引用の文に一致する",
  ({ items, arrival }) => {
    const body = formatStockInstructions(arrival.map((index) => items[index])).split("\n");

    const ranges = sentQuoteRanges(body, items);

    expect(ranges.map(({ item }) => item.id).sort()).toEqual(items.map(({ id }) => id).sort());
    for (const { item, first, count } of ranges)
      expect(
        body
          .slice(first, first + count)
          .map((text) => text.slice(2))
          .join("\n"),
      ).toBe(item.quote.text);
  },
);

test.prop([sent])("囲みの範囲どうしは重ならない", ({ items, arrival }) => {
  const body = formatStockInstructions(arrival.map((index) => items[index])).split("\n");

  const ranges = sentQuoteRanges(body, items);

  const covered = ranges.flatMap(({ head, first, count }) => [
    ...(head === null ? [] : [head]),
    ...Array.from({ length: count }, (_, offset) => first + offset),
  ]);
  expect(new Set(covered).size).toBe(covered.length);
});
