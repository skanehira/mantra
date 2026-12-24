import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { RIGHT_WIDTH, shownRightWidth, stepRightWidth } from "./right-width";

const rem = (max: number) => fc.integer({ min: 0, max: max * 16 }).map((px) => px / 16);
const tree = fc.constantFrom(0, 15);

test.prop([tree, rem(200), rem(200)])(
  "下限と上限のあいだの覚えた幅は、そのまま出す幅になる",
  (treeWidth, above, room) => {
    const width = RIGHT_WIDTH.min + above;
    const row = treeWidth + RIGHT_WIDTH.mainMin + width + room;
    expect(shownRightWidth(width, row, treeWidth)).toBe(width);
  },
);

test.prop([tree, rem(200), rem(200)])(
  "範囲の外の覚えた幅は、近い方の端 (16rem か、主のウィンドウに 30rem を残す幅) になる",
  (treeWidth, room, offset) => {
    const upper = RIGHT_WIDTH.min + room;
    const row = treeWidth + RIGHT_WIDTH.mainMin + upper;
    expect([
      shownRightWidth(upper + offset + 1 / 16, row, treeWidth),
      shownRightWidth(RIGHT_WIDTH.min - offset - 1 / 16, row, treeWidth),
    ]).toEqual([upper, RIGHT_WIDTH.min]);
  },
);

test.prop([tree, rem(400), rem(RIGHT_WIDTH.min)])(
  "上限が 16rem より小さい段では、覚えた幅によらず 16rem を出す",
  (treeWidth, width, upper) => {
    fc.pre(upper < RIGHT_WIDTH.min);
    const row = treeWidth + RIGHT_WIDTH.mainMin + upper;
    expect(shownRightWidth(width, row, treeWidth)).toBe(RIGHT_WIDTH.min);
  },
);

test.prop([tree, rem(200), rem(200)])(
  "会話の横のファイルを出しているあいだは、上限が主のウィンドウに 40rem を残す幅になる",
  (treeWidth, room, offset) => {
    const upper = RIGHT_WIDTH.min + room;
    const row = treeWidth + RIGHT_WIDTH.sideMainMin + upper;
    expect(shownRightWidth(upper + offset + 1 / 16, row, treeWidth, true)).toBe(upper);
  },
);

test.prop([tree, rem(200)])(
  "段の幅を測れていないときは、キーで変えても幅は変わらない",
  (treeWidth, remembered) => {
    expect(stepRightWidth(remembered, 1, null, treeWidth)).toBeNull();
    expect(stepRightWidth(remembered, -1, null, treeWidth)).toBeNull();
  },
);

test.prop([tree, fc.integer({ min: 0, max: 100 })])(
  "キーで変える幅は、今出ている幅から段の幅からツリーの幅を引いた幅の 5% ずつ変わる",
  (treeWidth, offset) => {
    const row = treeWidth + RIGHT_WIDTH.mainMin + 100;
    const step = (row - treeWidth) * 0.05;
    const shown = RIGHT_WIDTH.min + step + (offset / 100) * 10;
    const widened = stepRightWidth(shown, 1, row, treeWidth);
    const narrowed = stepRightWidth(shown, -1, row, treeWidth);
    expect(widened).toBeCloseTo(shown + step, 9);
    expect(narrowed).toBeCloseTo(shown - step, 9);
  },
);

test.prop([tree, rem(200), rem(200), fc.boolean()])(
  "キーで変えた幅は下限と上限のあいだに収まり、上限か下限で変わらないときは null を返す",
  (treeWidth, remembered, row, sideShown) => {
    const shown = shownRightWidth(remembered, row, treeWidth, sideShown);
    const upper = Math.max(
      RIGHT_WIDTH.min,
      row - treeWidth - (sideShown ? RIGHT_WIDTH.sideMainMin : RIGHT_WIDTH.mainMin),
    );
    for (const direction of [1, -1] as const) {
      const next = stepRightWidth(remembered, direction, row, treeWidth, sideShown);
      if (next === null) continue;
      expect(next).toBeGreaterThanOrEqual(RIGHT_WIDTH.min - 1e-9);
      expect(next).toBeLessThanOrEqual(upper + 1e-9);
      if (direction > 0) expect(next).toBeGreaterThan(shown);
      else expect(next).toBeLessThan(shown);
    }
  },
);

test("上限に達しているときは広げても変わらず、下限に達しているときは狭めても変わらない", () => {
  expect(stepRightWidth(100, 1, 90, 15)).toBeNull();
  expect(stepRightWidth(RIGHT_WIDTH.min, -1, 90, 15)).toBeNull();
  expect(stepRightWidth(RIGHT_WIDTH.min - 5, -1, 90, 15)).toBeNull();
  expect(stepRightWidth(100, 1, 60, 15, true)).toBeNull();
  expect(stepRightWidth(44, -1, 90, 15)).toBeCloseTo(44 - (90 - 15) * 0.05, 9);
  expect(stepRightWidth(16, 1, 90, 15)).toBeCloseTo(16 + (90 - 15) * 0.05, 9);
});
