import { expect, it } from "vite-plus/test";
import type { Quote } from "../../../../shared/stock";
import { formatStockInstructions, formatStockItem, formatThreadQuestion } from "./message-format";

const position = { line: 5, col: 0 };
const commit = "1234567890123456789012345678901234567890";
const notice =
  "(元の会話の AI は、このスレッドを始めた時点で作業を続けています。記録で中断と出ているツールの呼び出しは、元の会話で動いています。やり直さないでください。ファイルは元の会話と共有しています。)";
const quoted = "選んだ行\n\n最後の行";
const selection = { mode: "line", text: quoted } as const;
const quotes: Quote[] = [
  {
    ...selection,
    kind: "conversation",
    start: { ...position, seq: 10 },
    end: { ...position, seq: 12 },
  },
  { ...selection, kind: "file", path: "main.ts", start: position, end: { ...position, line: 7 } },
  { ...selection, kind: "design_diff", path: "design.md", start: position, end: position },
  {
    ...selection,
    kind: "pr_diff",
    path: "main.ts",
    commit,
    start: { ...position, side: "old" },
    end: { ...position, line: 7, side: "new" },
  },
  { ...selection, kind: "terminal" },
];

it("古くないファイルの引用は、位置の行に説明を付けない", () => {
  expect(formatStockItem({ quote: quotes[1], text: "本文" })).toBe(
    "main.ts 5〜7 行目\n> 選んだ行\n> \n> 最後の行\n\n本文",
  );
});

it("5 種類の引用の指示を、前置きと番号を付けずに空行で区切って一通にまとめ、古いファイルの引用に説明を付ける", () => {
  expect(
    formatStockInstructions([
      { quote: quotes[0], text: "会話の指示" },
      { quote: quotes[1], text: "ファイルの指示", stale: true },
      { quote: quotes[2], text: "設計書の指示" },
      { quote: quotes[3], text: "PR の指示" },
      { quote: quotes[4], text: "ターミナルの指示" },
    ]),
  ).toBe(
    "> 選んだ行\n> \n> 最後の行\n\n会話の指示\n\n" +
      "main.ts 5〜7 行目 (引用した時点の内容。いまのファイルとは違います)\n> 選んだ行\n> \n> 最後の行\n\nファイルの指示\n\n" +
      "設計書の差分 design.md 5 行目\n> 選んだ行\n> \n> 最後の行\n\n設計書の指示\n\n" +
      "PR の差分 main.ts 変更前 5 行目〜変更後 7 行目 (1234567)\n> 選んだ行\n> \n> 最後の行\n\nPR の指示\n\n" +
      "ターミナルの出力から\n> 選んだ行\n> \n> 最後の行\n\nターミナルの指示",
  );
});

it("元の会話の作業継続を伝える注記は作業中のスレッドにだけ付け、会話から引用した質問は決まった文の後を引用の行から始める", () => {
  const item = { quote: quotes[0], text: "定期処理の負荷は問題ない?" };
  const question =
    "次の箇所について質問です。\n\n> 選んだ行\n> \n> 最後の行\n\n定期処理の負荷は問題ない?";
  expect(formatThreadQuestion(item, false)).toBe(question);
  expect(formatThreadQuestion(item, true)).toBe(`${notice}\n\n${question}`);
});

it("本文が空で画像だけの質問は、本文の代わりに画像について質問する文を書き、引用は同じ形で付ける", () => {
  const item = { quote: quotes[1], text: "", images: ["01J00000000000000000000001"] };
  expect(formatThreadQuestion(item, false)).toBe(
    "次の箇所について、画像について質問です。\n\nmain.ts 5〜7 行目\n> 選んだ行\n> \n> 最後の行\n\n",
  );
  expect(formatThreadQuestion({ quote: quotes[1], text: "", images: [] }, false)).toBe(
    "次の箇所について質問です。\n\nmain.ts 5〜7 行目\n> 選んだ行\n> \n> 最後の行\n\n",
  );
});

it("PR 差分の同じ側の範囲は側の名前を一度だけ出す", () => {
  const quote = {
    ...selection,
    kind: "pr_diff",
    path: "main.ts",
    commit,
    start: { ...position, side: "old" },
    end: { ...position, line: 6, side: "old" },
  } satisfies Quote;
  expect(formatStockItem({ quote, text: "本文" })).toBe(
    "PR の差分 main.ts 変更前 5〜6 行目 (1234567)\n> 選んだ行\n> \n> 最後の行\n\n本文",
  );
});
