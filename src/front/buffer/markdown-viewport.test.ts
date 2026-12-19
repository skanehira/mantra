import { describe, expect, it } from "vite-plus/test";
import {
  chunkAtOffset,
  chunkMarkdown,
  collectReferenceDefinitions,
  estimateChunkHeight,
  splitMarkdownChunks,
  updateMarkdownChunkLayout,
  visibleChunks,
} from "./markdown-viewport";

describe("本文の分割", () => {
  it("長い段落を 32 行前後の範囲に分け、行をまたぐ強調の途中では分けない", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `行 ${index}`);
    lines[9] = "**太字の";
    lines[10] = "続き**";
    const chunks = splitMarkdownChunks(lines.join("\n"), { maxLines: 10 });
    expect(chunks.map((chunk) => [chunk.firstLine, chunk.lastLine, chunk.kind])).toEqual([
      [0, 10, "paragraph"],
      [11, 20, "paragraph"],
      [21, 30, "paragraph"],
      [31, 39, "paragraph"],
    ]);
  });

  it("行をまたぐリンクの途中では分けない", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `行 ${index}`);
    lines[18] = "[リンクの";
    lines[19] = "続き](https://example.com) です";
    const chunks = splitMarkdownChunks(lines.join("\n"), { maxLines: 10 });
    const linkChunk = chunks.find((chunk) => chunk.firstLine <= 18 && 19 <= chunk.lastLine)!;
    expect(linkChunk).toBeDefined();
    expect(chunkMarkdown(linkChunk, lines.join("\n"))).toContain(
      "[リンクの\n続き](https://example.com)",
    );
  });

  it("閉じたコードの囲みは言語を保って分け、未完の囲みはコードとして残す", () => {
    const code = ["```ts", ...Array.from({ length: 7 }, (_, index) => `line ${index}`), "```"].join(
      "\n",
    );
    const chunks = splitMarkdownChunks(code, { maxLines: 3 });
    expect(
      chunks.map((chunk) => ({
        kind: chunk.kind,
        fence: chunk.fence,
        text: chunk.text,
      })),
    ).toEqual([
      { kind: "code", fence: { marker: "```", info: "ts" }, text: "line 0\nline 1\nline 2" },
      { kind: "code", fence: { marker: "```", info: "ts" }, text: "line 3\nline 4\nline 5" },
      { kind: "code", fence: { marker: "```", info: "ts" }, text: "line 6" },
    ]);
    expect(chunkMarkdown(chunks[1], code)).toBe("```ts\nline 3\nline 4\nline 5\n```");
    const unfinished = splitMarkdownChunks("```mermaid\ngraph TD", { maxLines: 1 });
    expect(unfinished.map((chunk) => chunk.kind)).toEqual(["code"]);
  });

  it("長い表は行境界で分け、見出しと列の幅を共有する", () => {
    const table = [
      "| a | b |",
      "| --- | --- |",
      ...Array.from({ length: 20 }, (_, i) => `| ${i} | x${i} |`),
    ].join("\n");
    const chunks = splitMarkdownChunks(table, {
      maxLines: 3,
      tableMeasure: { width: (text) => text.length },
    });
    expect(chunks.every((chunk) => chunk.kind === "table")).toBe(true);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]).toMatchObject({ firstLine: 0, lastLine: 4 });
    expect(chunks[0].prefix).toBeUndefined();
    expect(chunks[1]).toMatchObject({ firstLine: 5, lastLine: 7, hideTableHeader: true });
    expect(chunks[1].prefix).toBe("| a | b |\n| --- | --- |\n");
    expect(chunks.every((chunk) => chunk.tableWidths?.join(",") === "2,3")).toBe(true);
  });

  it("表の列の幅は表全体の行から求め、どの組にも同じ幅を渡す", () => {
    const table = [
      "| a | b |",
      "| --- | --- |",
      ...Array.from({ length: 8 }, (_, i) => `| ${i} | x${i} |`),
      "| 最後にとても長い名 | 99 |",
    ].join("\n");
    const chunks = splitMarkdownChunks(table, {
      maxLines: 2,
      tableMeasure: { width: (text) => text.length },
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.tableWidths?.join(",") === "9,2")).toBe(true);
  });

  it("表のセルの画像は、測った表示の幅で列の幅を決める", () => {
    const table = "| 図 |\n| --- |\n| ![画面](https://e.test/a.png) |";
    const chunks = splitMarkdownChunks(table, {
      maxLines: 4,
      tableMeasure: {
        width: (text) => text.length,
        image: () => ({ em: 12, text: "" }),
      },
    });

    expect(chunks[0]?.tableWidths).toEqual([12]);
  });

  it("長い箇条書きは項目とその子をひとまとまりとして項目の境目で分ける", () => {
    const list = ["- 親", "  - 子", ...Array.from({ length: 12 }, (_, i) => `- 項目 ${i}`)].join(
      "\n",
    );
    const chunks = splitMarkdownChunks(list, { maxLines: 3 });
    expect(chunks.every((chunk) => chunk.kind === "list")).toBe(true);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]).toMatchObject({ firstLine: 0, lastLine: 2 });
    expect(list.split("\n").slice(0, 3)).toEqual(["- 親", "  - 子", "- 項目 0"]);
    expect(chunks.map((chunk) => chunk.firstLine)).toEqual([0, 3, 6, 9, 12]);
  });

  it("長い番号付きリストは項目の境目で分け、それぞれの組が続きの番号から始まる", () => {
    const list = Array.from({ length: 5 }, (_, i) => `${i + 1}. 項目 ${i}`).join("\n");
    const chunks = splitMarkdownChunks(list, { maxLines: 2 });
    expect(chunks.map((chunk) => chunk.orderedStart)).toEqual([1, 3, 5]);
  });

  it("折りたたみは節の境界で 1 つの組にし、前後の本文を別の組にする", () => {
    const source = "前\n<details>\n<summary>結果</summary>\n中身\n</details>\n後";
    const folds = [
      { key: "k", start: 1, heading: 2, end: 4, initial: false, label: "結果", column: 9 },
    ];
    const chunks = splitMarkdownChunks(source, { maxLines: 2, folds });
    expect(chunks.map((chunk) => [chunk.kind, chunk.firstLine, chunk.lastLine])).toEqual([
      ["paragraph", 0, 0],
      ["fold", 1, 4],
      ["paragraph", 5, 5],
    ]);
    expect(chunks[1].folds?.[0]).toMatchObject({ start: 0, heading: 1, end: 3 });
  });
});

describe("末尾への追記の分割", () => {
  const makeParagraph = (count: number) =>
    Array.from({ length: count }, (_, index) => `段落の行 ${index}`).join("\n");
  const makeCode = (count: number, extra = "") =>
    [
      "```ts",
      ...Array.from({ length: count }, (_, index) => `const v${index} = ${index};`),
      ...(extra ? [extra] : []),
      "```",
    ].join("\n");
  const makeList = (count: number) =>
    Array.from({ length: count }, (_, index) => `- 項目 ${index}`).join("\n");
  const makeOrderedList = (count: number) =>
    Array.from({ length: count }, (_, index) => `1. 項目 ${index}`).join("\n");
  const makeTable = (count: number) =>
    [
      "| 名前 | 数 |",
      "| --- | --- |",
      ...Array.from({ length: count }, (_, index) => `| 行 ${index} | ${index} |`),
    ].join("\n");

  it("長い段落に追記すると、末尾の組より前の組を保持し、全体の分割と同じ結果にする", () => {
    const before = makeParagraph(120);
    const after = `${before}\n段落の行 120`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 16 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 16 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 16 }));
  });

  it("長いコードの末尾に追記すると、開始フェンスと言語を引き継ぎ、前の組を保持する", () => {
    const before = makeCode(80);
    const after = makeCode(80, "const added = true;");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 8 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 8 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks[1]).toBe(previous.chunks[1]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 8 }));
  });

  it("未完のコードに閉じフェンスと後続の段落を追記すると、行番号と原文位置を保つ", () => {
    const before = [
      "```ts",
      ...Array.from({ length: 10 }, (_, index) => `const v${index} = ${index};`),
    ].join("\n");
    const after = `${before}\n\`\`\`\n\n次の段落`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("長い箇条書きに追記すると、項目の境界から再分割し、前の組を保持する", () => {
    const before = makeList(40);
    const after = `${before}\n- 追記した項目`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("番号付きリストに追記すると、続きの組も元の番号の並びを引き継ぐ", () => {
    const before = makeOrderedList(20);
    const after = `${before}\n1. 追記した項目`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 3 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 3 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 3 }));
  });

  it("長い表に追記すると、見出しと区切り行を引き継いで行境界から再分割し、前の組を保持する", () => {
    const before = makeTable(20);
    const after = `${before}\n| 行 20 | 20 |`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("コードの最終行を書き換えたときも、前の組を保持し、全体の分割と同じ結果にする", () => {
    const before = makeCode(20);
    const after = before.replace("const v19 = 19;", "const v19 = 999;");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("箇条書きの最終項目を書き換えたときも、前の組を保持し、全体の分割と同じ結果にする", () => {
    const before = makeList(20);
    const after = before.replace("- 項目 19", "- 項目 19 を書き換え");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("番号付きリストの最終項目を書き換えたときも、続きの番号を保つ", () => {
    const before = makeOrderedList(20);
    const after = before.replace("1. 項目 19", "1. 項目 19 を書き換え");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 3 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 3 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 3 }));
  });

  it("表の最終行を書き換えたときも、前の組を保持し、全体の分割と同じ結果にする", () => {
    const before = makeTable(20);
    const after = before.replace("| 行 19 | 19 |", "| 行 99 | 99 |");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("表に広い行を追記すると、同じ表の組の列幅をそろえる", () => {
    const before = makeTable(20);
    const after = `${before}\n| 追記したとても長い行 | 20 |`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("表の列の幅を決める測り方が変わったら、同じ本文でも表の組の列幅を求め直す", () => {
    const table = makeTable(4);
    const previous = updateMarkdownChunkLayout(null, table, {
      maxLines: 2,
      tableMeasure: { width: (text) => text.length },
      tableVersion: "v1",
    });
    const next = updateMarkdownChunkLayout(previous, table, {
      maxLines: 2,
      tableMeasure: { width: (text) => text.length * 2 },
      tableVersion: "v2",
    });
    const widths = (layout: typeof previous) =>
      layout.chunks.map((chunk) => chunk.tableWidths?.join(","));

    expect(widths(next)[0]).not.toBe(widths(previous)[0]);
    expect(new Set(widths(next)).size).toBe(1);
    expect(next.chunks[0]).not.toBe(previous.chunks[0]);
  });

  it("表の後に段落を追記しても、表の組と段落の行番号・原文位置を保つ", () => {
    const before = makeTable(6);
    const after = `${before}\n\n追記した段落`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 4 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 4 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 4 }));
  });

  it("末尾の行を書き換えたときも、変わる組から再分割し、全体の分割と同じ結果にする", () => {
    const before = makeParagraph(60);
    const after = before.replace("段落の行 59", "段落の行 59 書き換え");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 16 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 16 });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 16 }));
  });

  it("参照定義が変わったときは、全体を分割し直す", () => {
    const before = `[a]: https://a.test\n\n${makeParagraph(40)}`;
    const after = `${before}\n[b]: https://b.test`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 8 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 8 });
    expect(next.chunks[0]).not.toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 8 }));
  });

  it("折りたたみの後ろの本文に追記しても、折りたたみの組を保持する", () => {
    const foldHead = ["<details>", "<summary>結果</summary>", "中身", "</details>"].join("\n");
    const folds = [
      { key: "k", start: 0, heading: 1, end: 3, initial: false, label: "結果", column: 9 },
    ];
    const before = `${foldHead}\n\n${makeParagraph(40)}`;
    const after = `${before}\n追記した段落`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 8, folds });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 8, folds });
    expect(next.chunks[0]).toBe(previous.chunks[0]);
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 8, folds }));
  });
});

describe("表示する範囲", () => {
  it("見えている範囲と前後の余白に入る範囲だけを選び、上下の場所を高さで保つ", () => {
    const source = Array.from({ length: 8 }, (_, index) => `段落 ${index}`).join("\n\n");
    const chunks = splitMarkdownChunks(source);
    const heights = chunks.map((chunk) => estimateChunkHeight(chunk, { lineHeight: 10 }));
    const found = visibleChunks(chunks, heights, 100, 50, 0);
    expect(found.start).toBeLessThan(found.end);
    expect(found.top).toBeGreaterThan(0);
    expect(found.bottom).toBeGreaterThanOrEqual(0);
    expect(found.top + found.bottom).toBeLessThan(heights.reduce((sum, value) => sum + value, 0));
  });

  it("原文の位置からその範囲を含む組を返す", () => {
    const source = "前の段落\n\n次の段落\n\n三つ目の段落";
    const chunks = splitMarkdownChunks(source);
    expect(chunks.length).toBe(3);
    expect(chunks.map((chunk) => chunkAtOffset(chunks, chunk.from))).toEqual([0, 1, 2]);
    expect(chunkAtOffset(chunks, source.indexOf("三つ目"))).toBe(2);
    expect(chunkAtOffset(chunks, -1)).toBe(-1);
  });

  it("参照定義を本文から集める", () => {
    const source = "[a]: https://a.test\n本文\n  [b]: ./b.png";
    expect(collectReferenceDefinitions(source)).toBe("[a]: https://a.test\n  [b]: ./b.png");
  });
});

describe("境目や先頭行が変わる書き換えの分割", () => {
  const expectSameAsFullSplit = (before: string, after: string, maxLines = 32) => {
    const previous = updateMarkdownChunkLayout(null, before, { maxLines });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines }));
    return next.chunks;
  };

  it.each([
    ["番号付きリストの後の見出しを番号付き項目に変えた", "1. 一\n# 見出し", "1. 一\n3. 二"],
    ["箇条書きの後の引用を続きの行に変えた", "- 項目\n> 引用", "- 項目\n続き"],
    ["段落の後の引用を続きの行に変えた", "前の行\n> 引用", "前の行\n次の行"],
    [
      "段落の後のコードの開きフェンスを本文に変えた",
      "段落\n```ts\ncode\n```",
      "段落\n続きの行\ncode\n```",
    ],
    [
      "リストの後の表の区切りを段落の行に変えた",
      "  - 子項目\n| c | d |\n| --- | --- |",
      "  - 子項目\n| c | d |\n段落の行 2",
    ],
    ["段落の後の引用を字下げした続きに変えた", "段落\n> 引用", "段落\n    字下げした続き"],
    ["段落の後の見出しを 2. の行に変えた", "前の段落\n# 見出し", "前の段落\n2. 番号付き"],
    [
      "箇条書きの後のコードの開きフェンスを本文に変えた",
      "- 項目\n```ts\ncode\n```",
      "- 項目\n続き\ncode\n```",
    ],
    ["段落の後の見出しを setext の下線に変えた", "段落\n# 見出し", "段落\n==="],
    ["段落の後の引用を 2. の行に変えた", "段落\n> 引用", "段落\n2. 項目"],
    ["段落の後の引用を 1. の行に変えた", "段落\n> 引用", "段落\n1."],
    ["段落の後の引用を - の行に変えた", "段落\n> 引用", "段落\n-"],
  ])("%sときも、全体の分割と同じ組にする", (_, before, after) => {
    expectSameAsFullSplit(before, after);
  });

  it.each([
    ["強調", "**太字の始まり", "続き**"],
    ["取り消し線", "~~取り消しの始まり", "続き~~"],
    ["インラインコード", "`コードの始まり", "続き`"],
    ["リンク", "[リンクの", "続き](https://a.test)"],
    ["画像", "![代替の", "続き](https://a.test/a.png)"],
    ["下線の強い強調", "__太字の始まり", "続き__"],
  ])(
    "32 行を超える段落の境界をまたぐ%sを閉じる書き換えでも、全体の分割と同じ組にする",
    (_, opener, closer) => {
      const lines = Array.from({ length: 40 }, (_, index) => `段落の行 ${index}`);
      lines[31] = opener;
      lines[32] = "途中の文";
      const before = lines.join("\n");
      lines[32] = closer;
      expectSameAsFullSplit(before, lines.join("\n"));
    },
  );

  it("32 行を超える段落の前の組で開いた強調を後ろの追記で閉じても、全体の分割と同じ組にする", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `段落の行 ${index}`);
    lines[31] = "**太字の始まり";
    const before = lines.join("\n");
    expectSameAsFullSplit(before, `${before}\n続き**`);
  });

  it.each([
    ["番号付きリストの区切りを空行 2 行を挟んでそろえた", "1. a\n\n\n1) b", "1. a\n\n\n1. b"],
    ["番号付きリストの区切りを空行 3 行を挟んでそろえた", "1. a\n\n\n\n1) b", "1. a\n\n\n\n1. b"],
    ["箇条書きの印を空行 3 行を挟んでそろえた", "- a\n\n\n\n* b", "- a\n\n\n\n- b"],
  ])("%sときも、全体の分割と同じ 1 つのリストにする", (_, before, after) => {
    const chunks = expectSameAsFullSplit(before, after);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.kind).toBe("list");
  });

  it.each([
    ["内容のない番号付き項目 (1.)", "段落\n1. 項目", "段落\n1."],
    ["内容のない番号付き項目 (1))", "段落\n1) 項目", "段落\n1)"],
    ["内容のない箇条書き (*)", "段落\n* 項目", "段落\n*"],
    ["内容のない箇条書き (+)", "段落\n+ 項目", "段落\n+"],
    ["setext 見出しの下線 (-)", "段落\n- 項目", "段落\n-"],
    ["末尾に空白のある setext 見出しの下線 (- )", "段落\n- 項目", "段落\n- "],
  ])("段落の直後の行が%sになっても、全体の分割と同じ組にする", (_, before, after) => {
    expectSameAsFullSplit(before, after);
  });

  it("先頭の空行を 1 行削除したときも、32 行を超えるコードの囲みをコードのまま全体の分割と同じ組にする", () => {
    const body = Array.from({ length: 40 }, (_, index) => `const x${index} = ${index};`).join("\n");
    const before = `\n\n\`\`\`ts\n${body}\n\`\`\``;
    const after = `\n\`\`\`ts\n${body}\n\`\`\``;
    const chunks = expectSameAsFullSplit(before, after);
    expect(chunks.every((chunk) => chunk.kind === "code")).toBe(true);
  });

  it("番号付きリストの先頭の項目が消えたときも、続く別の番号付きリストを含めて全体の分割と同じ番号にする", () => {
    const before = [
      "前の段落です",
      "",
      ...Array.from({ length: 40 }, (_, index) => `${index + 1}. 項目 ${index}`),
      "",
      ...Array.from({ length: 10 }, (_, index) => `${index + 1}) 別 ${index}`),
    ].join("\n");
    const after = [
      "前の段落です",
      "",
      ...Array.from({ length: 39 }, (_, index) => `${index + 2}. 項目 ${index + 1}`),
      "",
      ...Array.from({ length: 10 }, (_, index) => `${index + 1}) 別 ${index}`),
    ].join("\n");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 32 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 32 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 32 }));
    expect(
      next.chunks.filter((chunk) => chunk.kind === "list").map((chunk) => chunk.orderedStart),
    ).toEqual([2, 34, 1]);
  });

  it.each([
    ["番号付きリスト", "2. 番号付きの文"],
    ["字下げしたコード", "    インデントした文"],
  ])("32 行を超える段落の境目の行が%sでも、追記後は全体の分割と同じ段落にする", (_, boundary) => {
    const lines = Array.from({ length: 40 }, (_, index) => `段落の行 ${index}`);
    lines[32] = boundary;
    const before = lines.join("\n");
    const after = `${before} 追記`;
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 32 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 32 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 32 }));
  });

  it("番号付きリストに追記しても、空行で区切られた別の番号付きリストの番号はずれない", () => {
    const before = [
      ...Array.from({ length: 20 }, (_, index) => `1. 項目 ${index}`),
      "",
      ...Array.from({ length: 10 }, (_, index) => `${index + 1}) 別 ${index}`),
    ].join("\n");
    const lines = before.split("\n");
    lines.splice(20, 0, "1. 追記した項目");
    const after = lines.join("\n");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 3 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 3 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 3 }));
    expect(
      next.chunks
        .filter((chunk) => chunk.kind === "list" && chunk.firstLine >= 21)
        .map((chunk) => chunk.orderedStart),
    ).toEqual([1, 4, 7, 10]);
  });

  it("段落の直後の番号付きリストの先頭行が 2. に変わっても、段落の続きとして全体の分割と同じにする", () => {
    const paragraph = Array.from({ length: 32 }, (_, index) => `段落の行 ${index}`);
    const before = [...paragraph, "1. 項目"].join("\n");
    const after = [...paragraph, "2. 項目"].join("\n");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 32 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 32 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 32 }));
    expect(next.chunks.every((chunk) => chunk.kind === "paragraph")).toBe(true);
  });

  it("箇条書きの項目の境目に番号付きリストの行を挿入しても、全体の分割と同じ組にする", () => {
    const before = [
      "前の段落です",
      "",
      ...Array.from({ length: 40 }, (_, index) => `- 項目 ${index}`),
    ].join("\n");
    const lines = before.split("\n");
    lines.splice(2 + 32, 0, "2. 挿入した項目");
    const after = lines.join("\n");
    const previous = updateMarkdownChunkLayout(null, before, { maxLines: 32 });
    const next = updateMarkdownChunkLayout(previous, after, { maxLines: 32 });
    expect(next.chunks).toEqual(splitMarkdownChunks(after, { maxLines: 32 }));
  });
});
