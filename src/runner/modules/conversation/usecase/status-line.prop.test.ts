import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { contextPercent } from "./status-line";

test.prop([fc.integer({ min: 1, max: 10000000 }), fc.nat(), fc.nat()])(
  "上限が同じなら入力が増えても使用率は下がらず、上限で 100% になる",
  (limit, a, b) => {
    const x = a % (limit + 1);
    const y = b % (limit + 1);
    expect(contextPercent(Math.min(x, y), limit)).toBeLessThanOrEqual(
      contextPercent(Math.max(x, y), limit)!,
    );
    expect([
      contextPercent(0, limit),
      contextPercent(limit, limit),
      contextPercent(limit + 1, limit),
    ]).toEqual([0, 100, null]);
  },
);
test.prop([fc.constantFrom(-1, 0.5, NaN, Infinity)])("不正な入力数と上限は不明にする", (n) => {
  expect([contextPercent(n, 5), contextPercent(0, n)]).toEqual([null, null]);
});
