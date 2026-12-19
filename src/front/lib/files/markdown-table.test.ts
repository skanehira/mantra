import { afterEach, describe, expect, it } from "vite-plus/test";
import type { Element, ElementContent } from "hast";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownPreview, markdownRanges } from "./markdown-decorations";
import { markdown } from "./markdown-syntax";
import {
  hastTableRows,
  renderedColumnContentWidths,
  resolveTableWidths,
  tableContentWidths,
  type SyntaxNode,
  type TextWidth,
} from "./markdown-table";

function measured(lines: string[]): [string, { bold: boolean; mono: boolean }][] {
  const calls: [string, { bold: boolean; mono: boolean }][] = [];
  const width: TextWidth = (text, font) => {
    calls.push([text, font]);
    return text.length;
  };
  const doc = Text.of(lines);
  markdownRanges(doc, new Set(), 0, doc.length, { width });
  return calls;
}

describe("表のセルの幅の測り方", () => {
  it.each([
    ["~~abc<br>x~~", "~~abc"],
    ["a\\<br>b<br>c", "a<br>b"],
    ["a\\|b<br>c", "a|b"],
    ['[x<br>**abc**](  url  "説明" )', '**abc**](  url  "説明" )'],
  ])("改行を含む %s は、表示した記号も含めた最も広い行の幅で出す", (source, widest) => {
    const doc = Text.of(["| x |", "| --- |", `| ${source} |`]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, { width: (text) => text.length });
    const cell = ranges.find(
      ({ from, value }) =>
        from >= doc.line(3).from && value.spec.class?.includes("cm-file-table-cell"),
    )!;

    expect(cell.value.spec.attributes.style).toBe(`--cell-width:${widest.length + 1.0625}em`);
  });

  it("画面に出る文字を、描くときと同じ太さと書体で測り、強調の記号は本文の書体で測る", () => {
    const calls = measured([
      "| 見出し | b |",
      "| --- | --- |",
      "| `code` と **太字** | [リンク](https://example.test) |",
    ]);

    expect(calls).toEqual(
      expect.arrayContaining([
        ["見出し", { bold: true, mono: false }],
        ["code", { bold: false, mono: true }],
        [" と ", { bold: false, mono: false }],
        ["**", { bold: false, mono: false }],
        ["太字", { bold: true, mono: false }],
        ["[", { bold: false, mono: false }],
        ["リンク", { bold: false, mono: false }],
        ["]", { bold: false, mono: false }],
        ["(", { bold: false, mono: false }],
        ["https://example.test", { bold: false, mono: false }],
        [")", { bold: false, mono: false }],
      ]),
    );
    expect(calls.map(([text]) => text).join("")).not.toContain("`");
  });

  it("使える幅より広い表は、短い列の幅を保ち、長い列だけを縮める", () => {
    const doc = Text.of(["| a | b |", "| --- | --- |", `| 短 | ${"長".repeat(40)} |`]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, {
      width: (text) => text.length,
      available: 20,
    });
    const widths = ranges
      .map((range) => String(range.value.spec.attributes?.style ?? ""))
      .map((style) => Number(/--cell-width:([\d.]+)em/.exec(style)?.[1] ?? Number.NaN))
      .filter((width) => !Number.isNaN(width));

    expect(widths.slice(0, 2)).toEqual([widths[2], widths[3]]);
    expect(widths[2]).toBeLessThan(3);
    expect(widths[2] + widths[3]).toBeCloseTo(20, 6);
  });

  it("URL と自動リンクは URL を、画像は画像の印を測る", () => {
    const calls = measured([
      "| a |",
      "| --- |",
      "| https://example.test/x |",
      "| <https://example.test/y> |",
      "| ![図](a.png) |",
    ]);
    const texts = calls.map(([text]) => text);

    expect(texts).toEqual(
      expect.arrayContaining(["https://example.test/x", "https://example.test/y", "[画像: 図]"]),
    );
    expect(texts.join("")).not.toMatch(/[<>]|a\.png/);
  });
});

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

describe("ファイルのプレビューの表の幅", () => {
  let view: EditorView | null = null;
  afterEach(() => {
    view?.destroy();
    view = null;
  });

  it("表の行の文字の大きさで使える幅を測り、収まる表は使える幅いっぱいに広げる", async () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: `| a | ${"b".repeat(25)} |\n| --- | --- |\n| c | d |`,
        extensions: [
          markdownPreview,
          EditorView.theme({ "&": { fontSize: "20px" }, ".cm-line": { fontSize: "10px" } }),
        ],
      }),
    });
    Object.defineProperty(view.contentDOM, "clientWidth", { value: 300, configurable: true });
    await nextFrame();
    await nextFrame();
    const widths = [...view.dom.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
      Number(/--cell-width: *([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
    );
    const first = 0.6 * 1.05 + 1 + 1 / 10;
    const second = 25 * 0.6 * 1.05 + 1 + 1 / 10;

    const contentStyle = getComputedStyle(view.contentDOM);
    const line = view.contentDOM.querySelector<HTMLElement>(".cm-line")!;
    const lineStyle = getComputedStyle(line);
    const sides = [
      "paddingLeft",
      "paddingRight",
      "marginLeft",
      "marginRight",
      "borderLeftWidth",
      "borderRightWidth",
    ] as const;
    const inner =
      view.contentDOM.clientWidth -
      (Number.parseFloat(contentStyle.paddingLeft) || 0) -
      (Number.parseFloat(contentStyle.paddingRight) || 0) -
      sides.reduce((sum, side) => sum + (Number.parseFloat(lineStyle[side]) || 0), 0);

    expect(widths[0] + widths[1]).toBeCloseTo(inner / 10, 4);
    expect(widths[1] / widths[0]).toBeCloseTo(second / first, 4);
  });
});

describe("表の幅と列の幅", () => {
  it("PC で自然な幅の合計が置き場所の幅を超えるときは、短い列を保ち、残りを等しく分ける", () => {
    expect(resolveTableWidths([10, 100], 100, { padding: 20, border: 1 })).toEqual({
      width: 100,
      columns: [31, 69],
    });
  });
});

describe("ファイルのプレビューの表の行", () => {
  let view: EditorView | null = null;
  afterEach(() => {
    view?.destroy();
    view = null;
  });

  function open(lines: string[], selectedLine: number): HTMLElement[] {
    const parent = document.createElement("div");
    document.body.append(parent);
    const doc = Text.of(lines);
    const selected = doc.line(selectedLine);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: selected.from, head: selected.to },
        extensions: [markdownPreview],
      }),
    });
    return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  }

  it("見出しと本文のセルで改行し、選択がかかる表の行も表のまま、表の外では HTML のタグを文字として出さない", () => {
    const source = "| 記録<br/>詳細 |";
    const [outside, , head, , active, body] = open(
      ["前<br>後", "", "| 段<br>手順 |", "| --- |", source, "| **一<br/>二**<BR />三 |"],
      5,
    );

    expect(head.querySelectorAll(".cm-file-table-cell br")).toHaveLength(1);
    const cell = body.querySelector(".cm-file-table-cell")!;
    expect(cell.querySelectorAll("br")).toHaveLength(2);
    expect(cell.querySelector(".cm-file-strong")?.textContent).toBe("一二");
    expect(cell.textContent).toBe("**一二**三");
    expect(active.textContent).toBe("記録詳細");
    expect(active.querySelector(".cm-file-table-cell")?.querySelectorAll("br")).toHaveLength(1);
    expect(outside.textContent).toBe("前後");
  });

  const declarations = (line: HTMLElement, property: string) =>
    [
      ...(line.getAttribute("style") ?? "").matchAll(new RegExp(`${property}:\\s*([^;]+)`, "g")),
    ].map((match) => match[1].trim());

  it("見出しの上と区切りと各行の下に表の幅の線を引き、選択がかかる行にも引く", () => {
    const lines = open(
      ["| 見出し | 説明 |", "| --- | --- |", "| 1 | 長い説明 |", "| 2 | 二 |", "| 3 | 三 |"],
      4,
    );

    expect(
      lines.map((line) =>
        declarations(line, "background-position").map((position) => position.split(" ").at(-1)),
      ),
    ).toEqual([["top"], ["center"], ["bottom"], ["bottom"], ["bottom"]]);
    const tableWidth = [...lines[0].querySelectorAll(".cm-file-table-cell")].reduce(
      (sum, cell) =>
        sum + Number(/--cell-width:\s*([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
      0,
    );
    expect(lines.flatMap((line) => declarations(line, "background-size"))).toEqual(
      Array.from({ length: 5 }, () => `${tableWidth}em 1px`),
    );
  });

  it("引用の中の表の行は、引用の縦の線を残したまま、文の頭から横線を引く", () => {
    const [, head, rule, body] = open(
      ["選んだ行", "> | a | b |", "> | --- | --- |", "> | c | d |"],
      1,
    );
    const bar = "calc(var(--line-pad, 0px) + 0.25em) 0";
    const start = "calc(var(--line-pad, 0px) + 1em)";

    expect(
      [head, rule, body].map((line) => [
        declarations(line, "background-image").map(
          (value) => value.match(/linear-gradient/g)?.length,
        ),
        declarations(line, "background-position"),
      ]),
    ).toEqual([
      [[2], [`${bar},${start} top`]],
      [[2], [`${bar},${start} center`]],
      [[2], [`${bar},${start} bottom`]],
    ]);
  });

  it("中身が空の列にも、余白と 1 文字分の幅を残す", () => {
    const lines = open(["| a | |", "| --- | --- |", "| b | |"], 2);
    const widths = [...lines[2].querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
      Number(/--cell-width: *([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
    );

    expect(widths).toEqual([1.6925, 2.0625]);
  });

  it("見出しの列数を超える余分なセルは表示せず、列の幅に含めない", () => {
    const lines = open(["| a | b |", "| --- | --- |", "| c | d | とても長い余分 |"], 1);
    const body = lines[2];

    expect(body.textContent).toBe("cd");
    const widths = [...body.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
      Number(/--cell-width: *([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
    );
    expect(widths).toHaveLength(2);
    expect(widths[0]).toBeCloseTo(0.63 + 1 + 1 / 16, 6);
    expect(widths[1]).toBeCloseTo(widths[0], 6);
  });
});

describe("引用の中の表", () => {
  it("区切りの行の寄せ方で寄せ、空のセルを足さない", () => {
    const doc = Text.of(["> | a | b |", "> | --- | --: |", "> | c | d |"]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, { width: (text) => text.length });
    const cells = ranges.filter((range) =>
      String(range.value.spec.class ?? "").includes("cm-file-table-cell"),
    );

    expect({
      aligns: cells.map(
        (range) => /text-align:(\w+)/.exec(String(range.value.spec.attributes?.style))?.[1],
      ),
      emptyCells: ranges.filter((range) => range.value.spec.widget !== undefined).length,
    }).toEqual({ aligns: [undefined, "right", undefined, "right"], emptyCells: 0 });
  });
});

describe("HTML の表のセルの幅", () => {
  const textNode = (value: string): ElementContent => ({ type: "text", value });
  const element = (
    tagName: string,
    children: ElementContent[],
    properties: Record<string, string> = {},
  ): Element => ({ type: "element", tagName, properties, children }) as Element;

  it("見出しと太字は太字の書体、インラインコードは等幅の書体で測り、セル内の改行は最も広い行を使う", () => {
    const calls: [string, { bold: boolean; mono: boolean }][] = [];
    const table = element("table", [
      element("thead", [
        element("tr", [
          element("th", [textNode("見出し")]),
          element("th", [textNode("コード")]),
          element("th", [textNode("図")]),
        ]),
      ]),
      element("tbody", [
        element("tr", [
          element("td", [
            textNode("一行目"),
            element("br", []),
            element("strong", [textNode("二行目です")]),
          ]),
          element("td", [element("code", [textNode("abcdef")])]),
          element("td", [element("img", [], { src: "https://e.test/a.png", alt: "画面" })]),
        ]),
        element("tr", [element("td", []), element("td", []), element("td", [])]),
      ]),
    ]);

    const widths = tableContentWidths(
      hastTableRows(table),
      (text, font) => {
        calls.push([text, font]);
        return text.length;
      },
      () => ({ em: 7, text: "[画像: 画面]" }),
    );

    expect(widths).toEqual([5, 6, 7]);
    expect(calls).toEqual(
      expect.arrayContaining([
        ["見出し", { bold: true, mono: false }],
        ["一行目", { bold: false, mono: false }],
        ["二行目です", { bold: true, mono: false }],
        ["abcdef", { bold: false, mono: true }],
      ]),
    );
  });

  it("中身が空の列にも、1 文字分の幅を残す", () => {
    const table = element("table", [
      element("tr", [element("th", [textNode("a")]), element("th", [])]),
      element("tr", [element("td", [textNode("")]), element("td", [])]),
    ]);

    expect(
      tableContentWidths(
        hastTableRows(table),
        (text) => text.length,
        () => ({ em: null, text: "" }),
      ),
    ).toEqual([1, 1]);
  });
});

describe("分けた表へ共有する列の幅", () => {
  it("PC では表示する強調の記号とリンクの原文を含め、隠した記号は含めず、スマホとプレビューでは記号と URL を隠す", () => {
    const lines = ["| 列 |", "| --- |", "| **abc** `x` [x](https://e.test) |"];
    const doc = Text.of(lines);
    const tree = markdown.parse(lines.join("\n"));
    let table: SyntaxNode | null = null;
    tree.iterate({
      enter(ref) {
        if (ref.name !== "Table") return;
        table = ref.node as unknown as SyntaxNode;
        return false;
      },
    });
    const width: TextWidth = (text) => text.length;
    expect(renderedColumnContentWidths(doc, table!, 0, { width, linkMode: "raw" })).toEqual([
      "**abc** x [x](https://e.test)".length,
    ]);
    expect(renderedColumnContentWidths(doc, table!, 0, { width, linkMode: "label" })).toEqual([
      "abc x x".length,
    ]);
  });
});
