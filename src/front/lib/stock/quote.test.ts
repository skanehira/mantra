import { expect, it } from "vite-plus/test";
import { makeQuote, type QuoteSource } from "./quote";

it("選んだ文字をUTF-16で保持し、区切りを会話の引用から外す", () => {
  const result = makeQuote(
    { kind: "conversation", positions: [{ seq: 2, line: 0 }, undefined, { seq: 5, line: 1 }] },
    ["A😀BC", "区切り", "後の文"],
    {
      mode: "char",
      ranges: [
        { line: 0, from: 1, to: 4 },
        { line: 1, from: 0, to: 3 },
        { line: 2, from: 0, to: 1 },
      ],
    },
  );
  expect(result).toEqual({
    kind: "conversation",
    mode: "char",
    text: "😀B\n後",
    start: { seq: 2, line: 0, col: 1 },
    end: { seq: 5, line: 1, col: 1 },
  });
});

it("Markdownの行は装飾の記号を含むソースの桁で引用する", () => {
  expect(
    makeQuote(
      { kind: "file", path: "docs/readme.md", positions: [{ line: 1 }] },
      ["# **見出し**"],
      { mode: "char", ranges: [{ line: 0, from: 4, to: 7 }] },
    ),
  ).toEqual({
    kind: "file",
    path: "docs/readme.md",
    mode: "char",
    text: "見出し",
    start: { line: 1, col: 4 },
    end: { line: 1, col: 7 },
  });
});

it("矩形の短い行をまたいでも右端の桁を保持する", () => {
  expect(
    makeQuote(
      { kind: "file", path: "a.txt", positions: [{ line: 1 }, { line: 2 }] },
      ["abcdef", "xy"],
      {
        mode: "block",
        ranges: [
          { line: 0, from: 1, to: 4 },
          { line: 1, from: 1, to: 2 },
        ],
      },
    ),
  ).toEqual({
    kind: "file",
    path: "a.txt",
    mode: "block",
    text: "bcd\ny",
    start: { line: 1, col: 1 },
    end: { line: 2, col: 4 },
  });
});

it("ターミナルの出力は選んだ文だけを保持する", () => {
  expect(
    makeQuote({ kind: "terminal" }, ["$ printf ok"], {
      mode: "char",
      ranges: [{ line: 0, from: 9, to: 11 }],
    }),
  ).toEqual({ kind: "terminal", mode: "char", text: "ok" });
});

it("位置がある選択にだけ引用を作る", () => {
  const source: QuoteSource = { kind: "conversation", positions: [undefined, { seq: 2, line: 0 }] };
  const lines = ["ここから未読", "発言"];
  expect(
    makeQuote(source, lines, { mode: "line", ranges: [{ line: 0, from: 0, to: 6 }] }),
  ).toBeNull();
  expect(makeQuote(source, lines, { mode: "line", ranges: [{ line: 1, from: 0, to: 2 }] })).toEqual(
    {
      kind: "conversation",
      mode: "line",
      text: "発言",
      start: { seq: 2, line: 0, col: 0 },
      end: { seq: 2, line: 0, col: 2 },
    },
  );
});

it("絵文字の右側だけにかかる矩形も別の行では選んだ桁だけを引用する", () => {
  expect(
    makeQuote(
      { kind: "file", path: "a.txt", positions: [{ line: 1 }, { line: 2 }, { line: 3 }] },
      ["ab😀cd", "x", "0123456789"],
      {
        mode: "block",
        block: { from: 2, to: 3 },
        ranges: [
          { line: 0, from: 2, to: 3 },
          { line: 1, from: 1, to: 1 },
          { line: 2, from: 2, to: 3 },
        ],
      },
    ),
  ).toEqual({
    kind: "file",
    path: "a.txt",
    mode: "block",
    text: "😀\n\n2",
    start: { line: 1, col: 2 },
    end: { line: 3, col: 3 },
  });
});

it("絵文字の左側にかかる矩形でも選択の開始桁は維持する", () => {
  expect(
    makeQuote(
      { kind: "file", path: "a.txt", positions: [{ line: 1 }, { line: 2 }, { line: 3 }] },
      ["abWXYZ", "ab😀cd", "abKLM"],
      {
        mode: "block",
        block: { from: 3, to: 4 },
        ranges: [0, 1, 2].map((line) => ({ line, from: 3, to: 4 })),
      },
    ),
  ).toEqual({
    kind: "file",
    mode: "block",
    path: "a.txt",
    text: "X\n😀\nL",
    start: { line: 1, col: 3 },
    end: { line: 3, col: 4 },
  });
});

it("折りたたみのタグと補った「詳細」は引用の文に含めず、見出しの文字と本文は含める", () => {
  const lines = [
    "前",
    "<details>",
    "<summary>結果</summary>",
    "中身",
    "</details>",
    "<details>",
    "<summary></summary>",
    "詳細の中身",
    "</details>",
    "後",
  ];
  expect(
    makeQuote(
      { kind: "file", path: "a.md", positions: lines.map((_, index) => ({ line: index + 1 })) },
      lines,
      {
        mode: "line",
        ranges: lines.map((line, index) => ({ line: index, from: 0, to: line.length })),
      },
    ),
  ).toEqual({
    kind: "file",
    path: "a.md",
    mode: "line",
    text: "前\n結果\n中身\n\n詳細の中身\n後",
    start: { line: 1, col: 0 },
    end: { line: 10, col: 1 },
  });
});

it("引用の外にある開始タグで折りたたみと判定し、選択に含まれる閉じタグだけを除く", () => {
  const lines = ["前", "<details>", "<summary>結果</summary>", "中身", "</details>", "後"];
  expect(
    makeQuote(
      { kind: "file", path: "a.md", positions: lines.map((_, index) => ({ line: index + 1 })) },
      lines,
      {
        mode: "line",
        ranges: [3, 4, 5].map((line) => ({ line, from: 0, to: lines[line]!.length })),
      },
    ),
  ).toEqual({
    kind: "file",
    path: "a.md",
    mode: "line",
    text: "中身\n後",
    start: { line: 4, col: 0 },
    end: { line: 6, col: 1 },
  });
});

it("選択がコードの囲みの途中から始まっても、コードの中のタグは引用の文に含める", () => {
  const lines = ["```", "<details>", "</details>", "```", "後"];
  expect(
    makeQuote(
      { kind: "file", path: "a.md", positions: lines.map((_, index) => ({ line: index + 1 })) },
      lines,
      { mode: "line", ranges: [1, 2].map((line) => ({ line, from: 0, to: lines[line]!.length })) },
    ),
  ).toEqual({
    kind: "file",
    path: "a.md",
    mode: "line",
    text: "<details>\n</details>",
    start: { line: 2, col: 0 },
    end: { line: 3, col: 10 },
  });
});

it("Markdown 以外のファイルと端末と Markdown でない会話の行の引用には、折りたたみのタグを残す", () => {
  const lines = ["<details>", "中身", "</details>"];
  const selection = {
    mode: "line" as const,
    ranges: lines.map((line, index) => ({ line: index, from: 0, to: line.length })),
  };
  const html = ["<details>", "中身", "</details>"].join("\n");
  expect(
    makeQuote(
      { kind: "file", path: "a.html", positions: lines.map((_, index) => ({ line: index + 1 })) },
      lines,
      selection,
    ),
  ).toMatchObject({ kind: "file", path: "a.html", text: html });
  expect(makeQuote({ kind: "terminal" }, lines, selection)).toEqual({
    kind: "terminal",
    mode: "line",
    text: html,
  });
  expect(
    makeQuote(
      { kind: "conversation", positions: lines.map((_, index) => ({ seq: 1, line: index })) },
      lines,
      selection,
    ),
  ).toMatchObject({ kind: "conversation", text: html });
  expect(
    makeQuote(
      {
        kind: "conversation",
        positions: lines.map((_, index) => ({ seq: 1, line: index, markdown: true })),
      },
      lines,
      selection,
    ),
  ).toEqual({
    kind: "conversation",
    mode: "line",
    text: "中身",
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 2, col: 10 },
  });
});
