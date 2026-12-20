import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { placeTreeTip } from "./tree-tip";

const MARGIN = 8;
const placement = fc.record({
  rem: fc.integer({ min: 8, max: 24 }),
  screenWidth: fc.integer({ min: 240, max: 4000 }),
  screenHeight: fc.integer({ min: 200, max: 2000 }),
  treeRight: fc.integer({ min: 0, max: 800 }),
  buttonTop: fc.integer({ min: 0, max: 2200 }),
  buttonHeight: fc.integer({ min: 1, max: 120 }),
  cardHeight: fc.integer({ min: 24, max: 2200 }),
});

const roomOf = (input: Parameters<typeof placeTreeTip>[0]) =>
  input.screenWidth - MARGIN - (input.treeRight + 12);

test.prop([placement])(
  "カードの左端はツリーの右端から 12px 空き、カードの幅は 8rem 以上 18rem 以下である",
  (input) => {
    const spot = placeTreeTip(input);

    expect(spot.left).toBe(input.treeRight + 12);
    expect(spot.width).toBeGreaterThanOrEqual(8 * input.rem);
    expect(spot.width).toBeLessThanOrEqual(18 * input.rem);
  },
);

test.prop([placement])(
  "画面の幅がカードの左端から 8rem と 8px の余白を取れるときは、カードの右端は画面の右端から 8px 以上内側に収まる",
  (input) => {
    fc.pre(roomOf(input) >= 8 * input.rem);
    const spot = placeTreeTip(input);

    expect(spot.left + spot.width).toBeLessThanOrEqual(input.screenWidth - MARGIN);
  },
);

test.prop([placement])(
  "画面の幅がカードの左端から 18rem と 8px の余白を取れないときは、カードの幅は 8rem から 18rem のうち画面に収まる幅になる",
  (input) => {
    fc.pre(roomOf(input) < 18 * input.rem);
    const spot = placeTreeTip(input);

    expect(spot.width).toBe(Math.max(8 * input.rem, roomOf(input)));
  },
);

test.prop([placement])(
  "カードの高さが画面の高さから 16px を引いた値以下のときは、カードの上端は画面の上端から 8px 以上、下端は画面の下端から 8px 以上内側に収まり、三角の中心がカードの上端と下端から 12px 以上内側に収まる",
  (input) => {
    fc.pre(input.cardHeight <= input.screenHeight - 2 * MARGIN);
    const spot = placeTreeTip(input);

    expect(spot.top).toBeGreaterThanOrEqual(MARGIN);
    expect(spot.top + input.cardHeight).toBeLessThanOrEqual(input.screenHeight - MARGIN);
    expect(spot.arrow).toBeGreaterThanOrEqual(12);
    expect(spot.arrow).toBeLessThanOrEqual(input.cardHeight - 12);
  },
);

test.prop([placement])(
  "カードの高さが画面の高さから 16px を引いた値を超えるときは、カードの上端は画面の上端から 8px にある",
  (input) => {
    fc.pre(input.cardHeight > input.screenHeight - 2 * MARGIN);
    const spot = placeTreeTip(input);

    expect(spot.top).toBe(MARGIN);
  },
);

test.prop([placement])(
  "三角の中心は、元のボタンの中央の高さがカードの上端と下端から 12px 以上内側なら元のボタンの中央の高さにあり、上端から 12px 未満なら上端から 12px、下端から 12px 未満なら下端から 12px の位置にある",
  (input) => {
    const spot = placeTreeTip(input);
    const offset = input.buttonTop + input.buttonHeight / 2 - spot.top;
    const expected =
      offset < 12 ? 12 : offset > input.cardHeight - 12 ? input.cardHeight - 12 : offset;

    expect(spot.arrow).toBe(expected);
  },
);
