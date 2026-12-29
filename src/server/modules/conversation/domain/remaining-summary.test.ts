import { expect, it } from "vite-plus/test";
import { parseRemainingCount } from "./remaining-summary";

it("未 push の件数に使う rev-list の出力を整数として読む", () => {
  expect(parseRemainingCount("0\n")).toBe(0);
  expect(parseRemainingCount("12\n")).toBe(12);
  for (const value of ["", "1.5", "-1", "12 lines", "9007199254740992"])
    expect(() => parseRemainingCount(value)).toThrow("git rev-list");
});
