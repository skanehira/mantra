import { describe, expect, it } from "vite-plus/test";
import type { StatsRow } from "../../../shared/api/stats";
import { percentileDiffs } from "./percentile-bar";
import { formatDuration } from "./stats-format";

const minute = 60_000;
const quartiles = (p50: number, p90: number) => ({ p25: p50 / 2, p50, p75: p50, p90 });
function row(count: number, p50: number, p90: number, previous: StatsRow["previous"]): StatsRow {
  return {
    key: "review",
    name: "レビュー",
    count,
    durationMs: 1,
    tokens: 0,
    percentiles: quartiles(p50, p90),
    previous,
    maxMs: p90,
    parts: { think: 1, tool: 0 },
    calls: [],
    items: [],
  };
}

describe("左の表の差と前の期間の棒", () => {
  it.each([
    {
      name: "前の期間に 3 件あり p50 が短くなった",
      row: row(5, 10 * minute, 20 * minute, {
        count: 3,
        percentiles: quartiles(17 * minute, 30 * minute),
      }),
      expected: { p50: { text: "↓7分00秒", tone: "done" }, p90: null, previousBar: true },
    },
    {
      name: "前の期間に 2 件しかない",
      row: row(5, 10 * minute, 20 * minute, { count: 2, percentiles: null }),
      expected: { p50: null, p90: null, previousBar: false },
    },
    {
      name: "両方に 10 件あり p90 が長くなった",
      row: row(10, 10 * minute, 25 * minute, {
        count: 10,
        percentiles: quartiles(12 * minute, 20 * minute),
      }),
      expected: {
        p50: { text: "↓2分00秒", tone: "done" },
        p90: { text: "↑5分00秒", tone: "wait" },
        previousBar: true,
      },
    },
    {
      name: "選んだ期間が 9 件",
      row: row(9, 10 * minute, 25 * minute, {
        count: 10,
        percentiles: quartiles(12 * minute, 20 * minute),
      }),
      expected: { p50: { text: "↓2分00秒", tone: "done" }, p90: null, previousBar: true },
    },
    {
      name: "前の期間が 9 件",
      row: row(10, 10 * minute, 25 * minute, {
        count: 9,
        percentiles: quartiles(12 * minute, 20 * minute),
      }),
      expected: { p50: { text: "↓2分00秒", tone: "done" }, p90: null, previousBar: true },
    },
    {
      name: "差が 0",
      row: row(10, 10 * minute, 20 * minute, {
        count: 10,
        percentiles: quartiles(10 * minute, 20 * minute),
      }),
      expected: { p50: null, p90: null, previousBar: true },
    },
  ])("$name とき、差と前の期間の棒を出し分ける", ({ row: value, expected }) => {
    expect(percentileDiffs(value)).toEqual(expected);
  });
});

describe("時間の書き方", () => {
  it.each([
    [59_999, "59秒"],
    [60_000, "1分00秒"],
    [599_999, "9分59秒"],
    [600_000, "10分"],
    [3_599_999, "59分"],
    [3_600_000, "1時間00分"],
  ])("%i ミリ秒を %s と書く", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});
