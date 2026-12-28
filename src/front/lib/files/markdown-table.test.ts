import { afterEach, describe, expect, it } from "vite-plus/test";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownPreview, markdownRanges } from "./markdown-decorations";
import type { TextWidth } from "./markdown-table";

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
    ["~~abc<br>x~~", "abc"],
    ["a\\<br>b<br>c", "a<br>b"],
    ["a\\|b<br>c", "a|b"],
    ['[x<br>**abc**](  url  "説明" )', "abc"],
  ])("改行を含む %s は、隠す記号を除いた最も広い行の幅で出す", (source, widest) => {
    const doc = Text.of(["| x |", "| --- |", `| ${source} |`]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, { width: (text) => text.length });
    const cell = ranges.find(
      ({ from, value }) =>
        from >= doc.line(3).from && value.spec.class?.includes("cm-file-table-cell"),
    )!;

    expect(cell.value.spec.attributes.style).toBe(
      `--cell-width:${widest.length + 28 / 16 + 0.1}em`,
    );
  });

  it("画面に出る文字を、描くときと同じ太さと書体で測る", () => {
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
        ["太字", { bold: true, mono: false }],
        ["リンク", { bold: false, mono: false }],
      ]),
    );
    expect(calls.map(([text]) => text).join("")).not.toMatch(/[`*[\]()]|example\.test/);
  });

  it("HTML の装飾タグの中を描画と同じ書体で測り、対応しないタグと属性付き br は文字として測る", () => {
    const calls = measured([
      "| 列 |",
      "| --- |",
      "| <b>太</b> <code>x</code> |",
      "| <h2>題</h2> |",
      "| <q>引</q> |",
      "| <table>素</table> |",
      "| <b>素 |",
      '| <br class="x">x |',
    ]);
    const texts = calls.map(([text]) => text);

    expect(calls).toEqual(
      expect.arrayContaining([
        ["太", { bold: true, mono: false }],
        ["x", { bold: false, mono: true }],
        ["題", { bold: true, mono: false }],
        ["引", { bold: false, mono: false }],
        ["<table>", { bold: false, mono: false }],
        ["</table>", { bold: false, mono: false }],
        ["<b>", { bold: false, mono: false }],
        ['<br class="x">', { bold: false, mono: false }],
      ]),
    );
    expect(texts.filter((text) => text === "<b>")).toHaveLength(1);
    expect(texts.filter((text) => text === '"')).toHaveLength(2);
    for (const hidden of ["</b>", "<code>", "</code>", "<h2>", "</h2>", "<q>", "</q>"])
      expect(texts).not.toContain(hidden);
  });

  it.each([
    { source: "<h2>ab</h2>", width: 3 },
    { source: "<code>ab</code>", width: 2 * 0.85 + 2 * 0.4 * 0.85 },
    { source: "<kbd>ab</kbd>", width: 2 * (11 / 16) },
    { source: "<sub>ab</sub>", width: 2 * 0.75 },
    { source: "<rt>ab</rt>", width: 2 * 0.5 },
    { source: "<q>ab</q>", width: 4 },
    { source: "<table>x</table>", width: "<table>x</table>".length },
    { source: "<b>x", width: "<b>x".length },
    { source: '<br class="x">x', width: '<br class="x">x'.length },
  ])("HTML の $source を描画と同じ大きさと引用符で測る", ({ source, width }) => {
    const doc = Text.of(["| a |", "| --- |", `| ${source} |`]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, { width: (text) => text.length });
    const cell = ranges.find(
      ({ from, value }) =>
        from >= doc.line(3).from && value.spec.class?.includes("cm-file-table-cell"),
    )!;
    const measuredWidth = Number(
      /--cell-width:([\d.]+)em/.exec(cell.value.spec.attributes.style)?.[1],
    );

    expect(measuredWidth).toBeCloseTo(width + 28 / 16 + 0.1, 6);
  });

  it("Markdown のインラインコードも左右の余白を含めて列の幅を測る", () => {
    const doc = Text.of(["| `code` | b |", "| --- | --- |", "| x | y |"]);
    const ranges = markdownRanges(doc, new Set(), 0, doc.length, { width: (text) => text.length });
    const widths = ranges
      .filter(({ value }) => value.spec.class?.includes("cm-file-table-cell"))
      .map(({ value }) => Number(/--cell-width:([\d.]+)em/.exec(value.spec.attributes.style)?.[1]));

    expect(widths[0]).toBeCloseTo(4 * 0.85 + 2 * 0.4 * 0.85 + 28 / 16 + 0.1, 6);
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

  it("URL と自動リンクは URL を、画像は代わりの文を測る", () => {
    const calls = measured([
      "| a |",
      "| --- |",
      "| https://example.test/x |",
      "| <https://example.test/y> |",
      "| ![図](a.png) |",
    ]);
    const texts = calls.map(([text]) => text);

    expect(texts).toEqual(
      expect.arrayContaining(["https://example.test/x", "https://example.test/y", "図"]),
    );
    expect(texts.join("")).not.toMatch(/[<>]|a\.png/);
  });
});

describe("リストの項目の直後の表の幅", () => {
  const long = "長".repeat(40);
  const cellWidths = (
    doc: Text,
    ranges: ReturnType<typeof markdownRanges>,
    lineNumber: number,
  ): number[] => {
    const line = doc.line(lineNumber);
    return ranges
      .filter(
        ({ from, value }) =>
          from >= line.from &&
          from <= line.to &&
          String(value.spec.class ?? "").includes("cm-file-table-cell"),
      )
      .map(({ value }) =>
        Number(/--cell-width:([\d.]+)em/.exec(String(value.spec.attributes?.style ?? ""))?.[1]),
      );
  };
  const measure = (lines: string[], available: number) => {
    const doc = Text.of(lines);
    return {
      doc,
      ranges: markdownRanges(doc, new Set(), 0, doc.length, {
        width: (text) => text.length,
        available,
      }),
    };
  };

  it("引用やリストの中の表も表ごとにその表の字下げを引いた幅に収め、ほかの表の字下げには左右されない", () => {
    const { doc, ranges } = measure(
      [
        "> | a | b |",
        "> | --- | --- |",
        `> | 短 | ${long} |`,
        "",
        "| a | b |",
        "| --- | --- |",
        `| 短 | ${long} |`,
      ],
      20,
    );

    expect(cellWidths(doc, ranges, 1).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 1.25,
      6,
    );
    expect(cellWidths(doc, ranges, 5).reduce((sum, width) => sum + width, 0)).toBeCloseTo(20, 6);
  });

  it("リストの後ろの表は、そのリストの段の字下げを引いた幅に収める", () => {
    const { doc, ranges } = measure(
      [
        "- 一",
        "",
        "| a | b |",
        "| --- | --- |",
        `| 短 | ${long} |`,
        "",
        "- 親",
        "  - 子",
        "",
        "| a | b |",
        "| --- | --- |",
        `| 短 | ${long} |`,
      ],
      20,
    );

    expect(cellWidths(doc, ranges, 3).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 2,
      6,
    );
    expect(cellWidths(doc, ranges, 10).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 4,
      6,
    );
  });

  it("引用の中のリストの後ろの表と項目の中の表と段落の直後の表は、それぞれの字下げを引いた幅に収める", () => {
    const { doc, ranges } = measure(
      [
        "> - 項目",
        ">",
        "> | a | b |",
        "> | --- | --- |",
        `> | 短 | ${long} |`,
        "",
        "> | a | b |",
        "> | --- | --- |",
        `> | 短 | ${long} |`,
        "",
        "- 手順",
        "",
        "  | a | b |",
        "  | --- | --- |",
        `  | 短 | ${long} |`,
        "",
        "段落",
        "",
        "| a | b |",
        "| --- | --- |",
        `| 短 | ${long} |`,
      ],
      20,
    );

    expect(cellWidths(doc, ranges, 3).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 3.25,
      6,
    );
    expect(cellWidths(doc, ranges, 7).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 1.25,
      6,
    );
    expect(cellWidths(doc, ranges, 13).reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      20 - 2,
      6,
    );
    expect(cellWidths(doc, ranges, 19).reduce((sum, width) => sum + width, 0)).toBeCloseTo(20, 6);
  });

  it("字下げがウィンドウの幅を超える表は、表に使える幅を 0 にして列の幅を負にしない", () => {
    const { doc, ranges } = measure(
      ["- 一", "  - 二", "    - 三", "", "| a | b |", "| --- | --- |", `| 短 | ${long} |`],
      4,
    );

    expect(cellWidths(doc, ranges, 5)).toEqual([0, 0]);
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

  it("表の行の文字の大きさで使える幅を測り、収まる表は縮めない", async () => {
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

    expect(widths[1]).toBeCloseTo(25 * 0.6 * 1.05 + 28 / 10 + 0.1, 6);
  });

  it("表ごとに、その表の行の文字の大きさと余白で使える幅を測る", async () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const long = "長".repeat(40);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: [
          "> | a | b |",
          "> | --- | --- |",
          `> | 短 | ${long} |`,
          "",
          "| a | b |",
          "| --- | --- |",
          `| 短 | ${long} |`,
        ].join("\n"),
        extensions: [
          markdownPreview,
          EditorView.theme({
            "&": { fontSize: "16px" },
            ".cm-line": { fontSize: "15px", paddingRight: "16px" },
            ".cm-line.cm-file-quote": { fontSize: "13px", paddingRight: "24px" },
          }),
        ],
      }),
    });
    Object.defineProperty(view.contentDOM, "clientWidth", { value: 400, configurable: true });
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const widthsOf = (lineNumber: number) => {
      const line = view!.contentDOM.querySelectorAll<HTMLElement>(".cm-line")[lineNumber - 1];
      return [...line.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
        Number(/--cell-width: *([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
      );
    };
    const quote = widthsOf(3);
    const body = widthsOf(7);

    expect(quote.reduce((sum, width) => sum + width, 0)).toBeCloseTo(
      (400 - 24) / 13 - 0.5 - 1.25,
      6,
    );
    expect(body.reduce((sum, width) => sum + width, 0)).toBeCloseTo((400 - 16) / 15 - 0.5, 6);
  });

  it("表の見出しの行が選択でソースに変わっても、残りの行の大きさと余白で幅を測る", async () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const long = "長".repeat(40);
    const doc = [
      "> | a | b |",
      "> | --- | --- |",
      `> | 短 | ${long} |`,
      "",
      "| a | b |",
      "| --- | --- |",
      `| 短 | ${long} |`,
    ].join("\n");
    const lines = Text.of(doc.split("\n"));
    const header = lines.line(5);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: header.from, head: header.to },
        extensions: [
          markdownPreview,
          EditorView.theme({
            "&": { fontSize: "16px" },
            ".cm-line": { fontSize: "15px", paddingRight: "16px" },
            ".cm-line.cm-file-quote": { fontSize: "13px", paddingRight: "24px" },
          }),
        ],
      }),
    });
    Object.defineProperty(view.contentDOM, "clientWidth", { value: 400, configurable: true });
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const line = view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")[6];
    const widths = [...line.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
      Number(/--cell-width: *([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
    );

    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo((400 - 16) / 15 - 0.5, 6);
  });

  it("見出しだけの表の見出しの行が選択されていても、区切りの行の幅をその表の行の値で測る", async () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const long = "長".repeat(40);
    const doc = [
      "> | a | b |",
      "> | --- | --- |",
      `> | 短 | ${long} |`,
      "",
      `| ${long} | ${long} |`,
      "| --- | --- |",
    ].join("\n");
    const lines = Text.of(doc.split("\n"));
    const header = lines.line(5);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: header.from, head: header.to },
        extensions: [
          markdownPreview,
          EditorView.theme({
            "&": { fontSize: "16px" },
            ".cm-line": { fontSize: "15px", paddingRight: "16px" },
            ".cm-line.cm-file-quote": { fontSize: "13px", paddingRight: "24px" },
          }),
        ],
      }),
    });
    Object.defineProperty(view.contentDOM, "clientWidth", { value: 400, configurable: true });
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const rule = view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")[5];
    const size = /background-size:([^;]+)/
      .exec(rule.getAttribute("style") ?? "")?.[1]
      ?.split(",")[0];

    expect(Number.parseFloat(size ?? "")).toBeCloseTo((400 - 16) / 15 - 0.5, 6);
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

  it("見出しと本文のセルで改行し、選択がかかる行と表の外ではタグをそのまま出す", () => {
    const source = "| 記録<br/>詳細 |";
    const [outside, , head, , active, body] = open(
      ["前<br>後", "", "| 段<br>手順 |", "| --- |", source, "| **一<br/>二**<BR />三 |"],
      5,
    );

    expect(head.querySelectorAll(".cm-file-table-cell br")).toHaveLength(1);
    const cell = body.querySelector(".cm-file-table-cell")!;
    expect(cell.querySelectorAll("br")).toHaveLength(2);
    expect(cell.querySelector(".cm-file-strong")?.textContent).toBe("一二");
    expect(cell.textContent).toBe("一二三");
    expect(active.textContent).toBe(source);
    expect(outside.textContent).toBe("前後");
    expect(outside.querySelectorAll("br")).toHaveLength(1);
  });

  const declarations = (line: HTMLElement, property: string) =>
    [
      ...(line.getAttribute("style") ?? "").matchAll(new RegExp(`${property}:\\s*([^;]+)`, "g")),
    ].map((match) => match[1].trim());

  it("見出しの上と区切りと各行の下に表の幅の線を引き、選択がかかる行には引かない", () => {
    const lines = open(
      ["| 見出し | 説明 |", "| --- | --- |", "| 1 | 長い説明 |", "| 2 | 二 |", "| 3 | 三 |"],
      4,
    );

    expect(
      lines.map((line) =>
        declarations(line, "background-position").map((position) =>
          position.split(",")[0].split(" ").at(-1),
        ),
      ),
    ).toEqual([["top"], ["center"], ["bottom"], [], ["bottom"]]);
    const tableWidth = [...lines[0].querySelectorAll(".cm-file-table-cell")].reduce(
      (sum, cell) =>
        sum + Number(/--cell-width:\s*([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
      0,
    );
    expect(
      lines.map((line) =>
        declarations(line, "background-size").map((size) => size.split(",")[0].trim()),
      ),
    ).toEqual([
      [`${tableWidth}em 1px`],
      [`${tableWidth}em 1px`],
      [`${tableWidth}em 1px`],
      [],
      [`${tableWidth}em 1px`],
    ]);
  });

  it("引用の中の表の行は、引用の縦の線を残したまま、文の頭から横線を引く", () => {
    const [, head, rule, body] = open(
      ["選んだ行", "> | a | b |", "> | --- | --- |", "> | c | d |"],
      1,
    );
    const bar = "calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0";
    const start = "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))";
    const widths = [...head.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
      Number(/--cell-width:\s*([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
    );
    const total = widths.reduce((sum, width) => sum + width, 0);
    const verticals = [
      `${start} 0`,
      ...widths.slice(0, -1).map((_, index) => {
        const x = widths.slice(0, index + 1).reduce((sum, width) => sum + width, 0);
        return `calc(${start} + ${x}em) 0`;
      }),
      `calc(${start} + ${total}em - 1px) 0`,
    ];

    expect(
      [head, rule, body].map((line) => {
        const positions = declarations(line, "background-position")[0];
        return {
          images: declarations(line, "background-image").map(
            (value) => value.match(/linear-gradient/g)?.length,
          ),
          positions,
        };
      }),
    ).toEqual([
      { images: [5], positions: [bar, `${start} top`, ...verticals].join(",") },
      { images: [5], positions: [bar, `${start} center`, ...verticals].join(",") },
      { images: [5], positions: [bar, `${start} bottom`, ...verticals].join(",") },
    ]);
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

describe("表の見た目", () => {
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

  const cells = (line: HTMLElement) => [
    ...line.querySelectorAll<HTMLElement>(".cm-file-table-cell"),
  ];
  const styleOf = (line: HTMLElement, property: string) =>
    [
      ...(line.getAttribute("style") ?? "").matchAll(new RegExp(`${property}:\\s*([^;]+)`, "g")),
    ].map((match) =>
      match[1]
        .trim()
        .replace(/\b0px\b/g, "0")
        .replace(/\s*,\s*/g, ","),
    );

  it("（US-077）すべてのセルに左右の線と 6px・13px の余白を付け、見出しは上下中央の中央揃え、本文は左揃えにする", () => {
    const [, , head, , body] = open(
      ["カーソル", "", "| 見出し | 値 |", "| --- | --- |", "| 一 | 二 |"],
      1,
    );
    const [headCell, headLast] = cells(head);
    const [bodyCell, bodyLast] = cells(body);
    const computed = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return {
        borderLeft: style.borderLeftWidth,
        borderRight: style.borderRightWidth,
        paddingTop: style.paddingTop,
        paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        verticalAlign: style.verticalAlign,
        textAlign: style.textAlign,
        fontWeight: style.fontWeight,
        fontVariantNumeric: style.fontVariantNumeric,
      };
    };

    expect({
      head: computed(headCell),
      headLast: computed(headLast),
      body: computed(bodyCell),
      bodyLast: computed(bodyLast),
      classes: [headCell.className, headLast.className, bodyCell.className, bodyLast.className],
    }).toEqual({
      head: {
        borderLeft: "1px",
        borderRight: "0px",
        paddingTop: "6px",
        paddingBottom: "2px",
        paddingLeft: "13px",
        paddingRight: "13px",
        verticalAlign: "middle",
        textAlign: "center",
        fontWeight: "600",
        fontVariantNumeric: "tabular-nums",
      },
      headLast: {
        borderLeft: "1px",
        borderRight: "1px",
        paddingTop: "6px",
        paddingBottom: "2px",
        paddingLeft: "13px",
        paddingRight: "13px",
        verticalAlign: "middle",
        textAlign: "center",
        fontWeight: "600",
        fontVariantNumeric: "tabular-nums",
      },
      body: {
        borderLeft: "1px",
        borderRight: "0px",
        paddingTop: "2px",
        paddingBottom: "6px",
        paddingLeft: "13px",
        paddingRight: "13px",
        verticalAlign: "middle",
        textAlign: "left",
        fontWeight: "normal",
        fontVariantNumeric: "tabular-nums",
      },
      bodyLast: {
        borderLeft: "1px",
        borderRight: "1px",
        paddingTop: "2px",
        paddingBottom: "6px",
        paddingLeft: "13px",
        paddingRight: "13px",
        verticalAlign: "middle",
        textAlign: "left",
        fontWeight: "normal",
        fontVariantNumeric: "tabular-nums",
      },
      classes: [
        "cm-file-table-cell cm-file-table-head",
        "cm-file-table-cell cm-file-table-head cm-file-table-last",
        "cm-file-table-cell cm-file-table-body-first",
        "cm-file-table-cell cm-file-table-body-first cm-file-table-last",
      ],
    });
  });

  it("（US-077）区切りで左・右・中央を指定すると、その列の見出しと本文のセルが両方ともその揃えになる", () => {
    const [, , head, , body] = open(
      ["カーソル", "", "| 左 | 中央 | 右 |", "| :--- | :---: | ---: |", "| 一 | 二 | 三 |"],
      1,
    );

    expect({
      head: cells(head).map((cell) => getComputedStyle(cell).textAlign),
      body: cells(body).map((cell) => getComputedStyle(cell).textAlign),
    }).toEqual({
      head: ["left", "center", "right"],
      body: ["left", "center", "right"],
    });
  });

  it("（US-077）見出しの行と本文の 1 行目の間隔が本文の行どうしの間隔と同じになる", () => {
    const [, , head, rule, body, nextBody] = open(
      ["カーソル", "", "| 見出し |", "| --- |", "| 一 |", "| 二 |"],
      1,
    );
    const style = (element: HTMLElement) => getComputedStyle(element);
    const headerBottom = Number.parseFloat(style(cells(head)[0]).paddingBottom);
    const firstBodyTop = Number.parseFloat(style(cells(body)[0]).paddingTop);
    const delimiterHeight = Number.parseFloat(style(rule).lineHeight);
    const bodyBottom = Number.parseFloat(style(cells(body)[0]).paddingBottom);
    const nextBodyTop = Number.parseFloat(style(cells(nextBody)[0]).paddingTop);

    expect(headerBottom + delimiterHeight + firstBodyTop).toBe(bodyBottom + nextBodyTop);
  });

  it("（US-077）見出しの上端と各行の下端に線を引き、本文の 2 行目から 1 行おきに薄い地色を重ねる", () => {
    const [, , head, rule, body1, body2, body3, body4] = open(
      ["カーソル", "", "| 見出し |", "| --- |", "| 一 |", "| 二 |", "| 三 |", "| 四 |"],
      1,
    );
    const tableWidth = cells(head).reduce(
      (sum, cell) =>
        sum + Number(/--cell-width:\s*([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
      0,
    );
    const background = (line: HTMLElement) => ({
      image: styleOf(line, "background-image").map(
        (value) => value.match(/linear-gradient/g)?.length,
      ),
      position: styleOf(line, "background-position"),
      size: styleOf(line, "background-size"),
      color: getComputedStyle(line).backgroundColor,
    });

    expect([head, rule, body1, body2, body3, body4].map(background)).toEqual([
      {
        image: [3],
        position: [`0 top,0 0,calc(${tableWidth}em - 1px) 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
      {
        image: [3],
        position: [`0 center,0 0,calc(${tableWidth}em - 1px) 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
      {
        image: [3],
        position: [`0 bottom,0 0,calc(${tableWidth}em - 1px) 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
      {
        image: [4],
        position: [`0 bottom,0 0,calc(${tableWidth}em - 1px) 0,0 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%,${tableWidth}em 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
      {
        image: [3],
        position: [`0 bottom,0 0,calc(${tableWidth}em - 1px) 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
      {
        image: [4],
        position: [`0 bottom,0 0,calc(${tableWidth}em - 1px) 0,0 0`],
        size: [`${tableWidth}em 1px,1px 100%,1px 100%,${tableWidth}em 100%`],
        color: "rgba(0, 0, 0, 0)",
      },
    ]);
    expect(styleOf(body2, "background-image")[0]).toContain("color-mix");
  });

  it("（US-077）表の区切りの行を選ぶと区切りの記号がそのまま見え、線と高さの指定が外れる", () => {
    const [, , head, rule, body] = open(
      ["カーソル", "", "| 見出し | 値 |", "| --- | --- |", "| 一 | 二 |"],
      4,
    );

    expect(rule.textContent).toBe("| --- | --- |");
    expect(rule.classList.contains("cm-file-table-rule")).toBe(false);
    expect(styleOf(rule, "background-image")).toEqual([]);
    expect(getComputedStyle(rule).lineHeight).not.toBe("8px");
    expect(cells(head)).toHaveLength(2);
    expect(cells(body)).toHaveLength(2);
  });

  it("（US-077）表の行を選ぶと、その行はセルも枠線も縞もなしでソースのまま出る", () => {
    const [, , head, rule, body1, body2, body3] = open(
      ["カーソル", "", "| 見出し |", "| --- |", "| 一 |", "| 二 |", "| 三 |"],
      6,
    );

    expect(cells(body2)).toHaveLength(0);
    expect(body2.textContent).toBe("| 二 |");
    expect(styleOf(body2, "background-image")).toEqual([]);
    expect(cells(head)).toHaveLength(1);
    expect(cells(body1)).toHaveLength(1);
    expect(cells(body3)).toHaveLength(1);
    expect(styleOf(rule, "background-image")).not.toEqual([]);
  });

  it("（US-077）カーソルのある表の行は、表の幅だけの地を塗る", () => {
    const doc = Text.of(["前", "", "| 見出し | 値 |", "| --- | --- |", "| 一 | 二 |"]);
    const parent = document.createElement("div");
    document.body.append(parent);
    const bodyLine = doc.line(5);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: bodyLine.from },
        extensions: [markdownPreview],
      }),
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const [, , head, rule, body] = lines;
    const tableWidth = cells(head).reduce(
      (sum, cell) =>
        sum + Number(/--cell-width:\s*([\d.]+)em/.exec(cell.getAttribute("style") ?? "")?.[1]),
      0,
    );
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");

    expect({
      rows: [head, rule, body].map((line) => line.classList.contains("cm-file-table-row")),
      bodySize: styleOf(body, "background-size")[0].split(",").at(-1),
      bodyPosition: styleOf(body, "background-position")[0].split(",").at(-1),
      bodyFill: styleOf(body, "background-image")[0].includes("var(--table-cursor-fill"),
      otherFill: [head, rule].map((line) =>
        styleOf(line, "background-image")[0].includes("--table-cursor-fill"),
      ),
      activeRule:
        /\.cm-activeLine\.cm-file-table-row\s*\{[^}]*background-color:\s*transparent[^}]*--table-cursor-fill:\s*var\(--color-cursor-line\)/.test(
          css,
        ),
      bandRule:
        /\.cm-activeLine\.cm-band-you\.cm-file-table-row\s*\{[^}]*background-color:\s*var\(--color-raised\)[^}]*--table-cursor-fill:\s*var\(--color-cursor-line-band\)/.test(
          css,
        ),
    }).toEqual({
      rows: [true, true, true],
      bodySize: `${tableWidth}em 100%`,
      bodyPosition: "0 0",
      bodyFill: true,
      otherFill: [false, false],
      activeRule: true,
      bandRule: true,
    });
  });
});
