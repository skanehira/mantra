import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { columnNames } from "../inbox/schema";
import { isBoardColumns, normalizeBoardColumns } from "./board-columns";

const column = fc.constantFrom(...columnNames);
const stored = fc.array(fc.oneof(column, fc.string({ maxLength: 8 })), { maxLength: 20 });

test.prop([stored])(
  "保存値の正規化は、正しい名前を最初に現れた順で並べ、欠けた名前を既定の順で末尾に足す",
  (value) => {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const item of value) {
      if (!(columnNames as readonly string[]).includes(item) || seen.has(item)) continue;
      seen.add(item);
      kept.push(item);
    }
    const missing = columnNames.filter((name) => !seen.has(name));
    expect(normalizeBoardColumns(value)).toEqual([...kept, ...missing]);
  },
);

test.prop([stored])(
  "保存値の正規化は 8 つの名前を 1 つずつ含む並びに整え、2 回当てても変わらない",
  (value) => {
    const normalized = normalizeBoardColumns(value);
    expect([...normalized].sort()).toEqual([...columnNames].sort());
    expect(normalizeBoardColumns(normalized)).toEqual(normalized);
  },
);

test.prop([fc.shuffledSubarray([...columnNames], { minLength: 8, maxLength: 8 })])(
  "8 つの名前をそれぞれ 1 回ずつ含む並びは、そのままの順で読む",
  (value) => {
    expect(normalizeBoardColumns(value)).toEqual(value);
    expect(isBoardColumns(value)).toBe(true);
  },
);

test.prop([stored])("8 つの名前をそれぞれ 1 回ずつ含まない並びは保存できない", (value) => {
  const valid =
    value.length === columnNames.length &&
    new Set(value).size === columnNames.length &&
    value.every((item) => (columnNames as readonly string[]).includes(item));
  expect(isBoardColumns(value)).toBe(valid);
});
