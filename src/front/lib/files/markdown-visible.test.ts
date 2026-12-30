import { expect, it } from "vite-plus/test";
import { linesWithVisibleText } from "./markdown-visible";

it.each([
  { name: "空行と > だけの行", lines: ["", "> ", ">"], visible: [false, false, false] },
  {
    name: "3 連バッククォートの囲みの記号の行",
    lines: ["> ```", "> const a = 1;", "> ```"],
    visible: [false, true, false],
  },
  {
    name: "チルダの囲みの記号の行",
    lines: ["> ~~~", "> code", "> ~~~"],
    visible: [false, true, false],
  },
  { name: "4 文字字下げのコードの行", lines: [">     ```", ">     code"], visible: [true, true] },
  {
    name: "バッククォートの囲みの中のチルダの行",
    lines: ["> ```", "> ~~~", "> ```"],
    visible: [false, true, false],
  },
  {
    name: "入れ子の囲みの閉じの行",
    lines: ["> ````", "> ```", "> ````"],
    visible: [false, true, false],
  },
  {
    name: "リスト記号と同じ行に始まる囲みの記号の行",
    lines: ["> - ```js", ">   code", ">   ```"],
    visible: [false, true, false],
  },
  { name: "横線の行", lines: ["> ---", "> 本文"], visible: [false, true] },
  {
    name: "記号を並べた横線の行",
    lines: ["> - - -", "> ***", "> ___", "> 本文"],
    visible: [false, false, false, true],
  },
  { name: "hr のタグだけの行", lines: ["> <hr>", "> 本文"], visible: [false, true] },
  {
    name: "コードの囲みの中の hr のタグの行",
    lines: ["> ```", "> <hr>", "> ```"],
    visible: [false, true, false],
  },
  {
    name: "4 文字字下げのコードの中の hr のタグの行",
    lines: [">     <hr>", ">     next"],
    visible: [true, true],
  },
  { name: "リスト記号付きの hr のタグの行", lines: ["> - <hr>", "> 本文"], visible: [false, true] },
  {
    name: "番号付きリストの hr のタグの行",
    lines: ["> 1. <hr>", "> 本文"],
    visible: [false, true],
  },
  {
    name: "hr のタグと本文が同じ行にある行",
    lines: ["> <hr> 本文", "> 次"],
    visible: [false, true],
  },
  { name: "本文の中の hr のタグの行", lines: ["> 本文 <hr>", "> 次"], visible: [false, true] },
  {
    name: "表のセルの中の hr のタグの行",
    lines: ["> | a |", "> | --- |", "> | <hr> |"],
    visible: [true, false, false],
  },
  {
    name: "表の区切りの行",
    lines: ["> | a | b |", "> | --- | --- |", "> | 1 | 2 |"],
    visible: [true, false, true],
  },
  {
    name: "Setext 見出しの下線の行",
    lines: ["> 見出し", "> ===", "> 本文"],
    visible: [true, false, true],
  },
  { name: "横線の記号を含む本文の行", lines: ["> --- 本文"], visible: [true] },
])("$name の表示文字の有無を返す", ({ lines, visible }) => {
  expect(linesWithVisibleText(lines)).toEqual(visible);
});
