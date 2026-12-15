import { expect, test } from "vite-plus/test";
import { clampSideRatio } from "./SideFile";

test.each([
  ["会話の側が 20rem を下回る位置は、会話を 20rem にする", 0.1, 80, 0.25],
  ["横のファイルの側が 20rem を下回る位置は、横のファイルを 20rem にする", 0.9, 80, 0.75],
  ["両側が 20rem 以上の位置は、そのままの比にする", 0.4, 80, 0.4],
  ["両側に 20rem を残せない幅では、半分ずつにする", 0.3, 39, 0.5],
])("境目のドラッグで、%s", (_name, ratio, width, expected) => {
  expect(clampSideRatio(ratio, width)).toBe(expected);
});
