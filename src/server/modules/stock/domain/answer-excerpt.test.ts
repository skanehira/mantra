import { expect, it } from "vite-plus/test";
import { answerExcerpt } from "./answer-excerpt";

it.each([
  { name: "番号の付いた箇条書き", text: "12. 手順", expected: "手順" },
  {
    name: "強調の記号",
    text: "これは **太字** と __強調__ と ~~消線~~",
    expected: "これは 太字 と 強調 と 消線",
  },
  { name: "表の区切りの行", text: "|---|:---:|\n| a | b |", expected: "| a | b |" },
])("回答の抜粋は、$name を除いた空でない最初の行にする", ({ text, expected }) => {
  expect(answerExcerpt(text)).toBe(expected);
});

it("回答の抜粋は 121 文字の行を 120 文字で切る", () => {
  expect(answerExcerpt("😀".repeat(121))).toBe("😀".repeat(120));
});

it("空でない行が無い回答の抜粋は null にする", () => {
  expect(answerExcerpt("\n```\n\n```")).toBeNull();
});
