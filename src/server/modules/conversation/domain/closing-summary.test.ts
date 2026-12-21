import { expect, it } from "vite-plus/test";
import { parseClosingCount } from "./closing-summary";

it("未 push の件数に使う rev-list の出力を整数として読む", () => {
  expect(parseClosingCount("0\n")).toBe(0);
  expect(parseClosingCount("12\n")).toBe(12);
  for (const value of ["", "1.5", "-1", "12 lines", "9007199254740992"])
    expect(() => parseClosingCount(value)).toThrow("git rev-list");
});
