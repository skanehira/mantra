import { expect, it } from "vite-plus/test";
import type { LineInfo } from "./line";
import { numberedMenu } from "./menu";

const lines: LineInfo[] = [
  { kind: "text", text: "AI" },
  { kind: "menu", text: "30 分" },
  { kind: "menu", text: "1 時間" },
];
const outer = { before: ["元の箇所へ"], after: ["確定事項をまとめて終える", "閉じるだけ"] };

it("元の箇所へのボタンがあるとき、番号 2 は会話の行の最初のメニューの行を指す", () => {
  expect(numberedMenu(lines, 2, outer)).toEqual({ line: lines[1], index: 1 });
});
