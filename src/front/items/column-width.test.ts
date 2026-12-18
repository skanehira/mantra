import { describe, expect, it } from "vite-plus/test";
import type { ColumnDef } from "../buffer/line";
import { shownColumnWidth } from "./column-width";

const shown = (def: ColumnDef) => def.widths.map((_, index) => shownColumnWidth(def, index));

describe("部品のウィンドウの列の幅", () => {
  it.each([
    {
      widths: [5, 15],
      expected: [
        "min(5rem, 21.5cqw)",
        "calc(100% + 5rem + 8px - min(5rem, 21.5cqw) - 0.56em - 1px)",
      ],
    },
    {
      widths: [7, 13],
      expected: [
        "min(7rem, 30.1cqw)",
        "calc(100% + 7rem + 8px - min(7rem, 30.1cqw) - 0.56em - 1px)",
      ],
    },
  ])(
    "値の列が折り返す行定義 $widths では、値の列は上限の幅を持たず、項目名の列の後ろから行の右端の 1px 手前まで広がる",
    ({ widths, expected }) => {
      expect(shown({ name: "wrapped", widths, wrap: [false, true] })).toEqual(expected);
    },
  );

  it("折り返す列が最後でなければ、指定の幅と画面の幅の割合の小さいほうの幅のままになる", () => {
    expect(
      shown({ name: "usage-model", widths: [20, 36, 17, 17], wrap: [false, true, false, false] }),
    ).toEqual([
      "min(20rem, 19.1cqw)",
      "min(36rem, 34.4cqw)",
      "min(17rem, 16.2cqw)",
      "min(17rem, 16.2cqw)",
    ]);
  });

  it("折り返さない行定義の列は、指定の幅と画面の幅の割合の小さいほうの幅のままになる", () => {
    expect(shown({ name: "action", widths: [1.4, 16, 0] })).toEqual([
      "min(1.4rem, 4.4cqw)",
      "min(16rem, 50.6cqw)",
      null,
    ]);
  });
});
