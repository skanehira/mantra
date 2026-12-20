import { describe, expect, it } from "vite-plus/test";
import { placeModeLabel } from "./mode-label";

const frame = { left: 10, top: 20, right: 110, bottom: 120 };
const label = { width: 20, height: 10 };

describe("入力モードの札の置き場所", () => {
  it.each([
    {
      name: "カーソルの右端 + 4px + 札の幅が枠の右端 - 4px にちょうど収まるときは右に置く",
      cursor: { left: 62, right: 82, top: 60, bottom: 70 },
      expected: { left: 86, top: 46 },
    },
    {
      name: "右に収まらずカーソルの左端 - 4px - 札の幅が枠の左端 + 4px 以上になるときは左に置く",
      cursor: { left: 40, right: 83, top: 60, bottom: 70 },
      expected: { left: 16, top: 46 },
    },
    {
      name: "右にも左にも収まらないときは左端を枠の左端 + 4px に置く",
      cursor: { left: 37, right: 83, top: 60, bottom: 70 },
      expected: { left: 14, top: 46 },
    },
  ])("$name", ({ cursor, expected }) => {
    expect(placeModeLabel(cursor, frame, label)).toEqual(expected);
  });

  it.each([
    {
      name: "カーソルの上端 - 4px - 札の高さが枠の上端 + 4px にちょうど収まるときは上に置く",
      cursor: { left: 20, right: 30, top: 38, bottom: 48 },
      expected: { left: 34, top: 24 },
    },
    {
      name: "上に収まらずカーソルの下端 + 4px + 札の高さが枠の下端 - 4px にちょうど収まるときは下に置く",
      cursor: { left: 20, right: 30, top: 37, bottom: 102 },
      expected: { left: 34, top: 106 },
    },
    {
      name: "上にも下にも収まらないときは上端を枠の上端 + 4px に置く",
      cursor: { left: 20, right: 30, top: 37, bottom: 105 },
      expected: { left: 34, top: 24 },
    },
  ])("$name", ({ cursor, expected }) => {
    expect(placeModeLabel(cursor, frame, label)).toEqual(expected);
  });
});
