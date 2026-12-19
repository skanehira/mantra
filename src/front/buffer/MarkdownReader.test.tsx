import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MarkdownReader, type MarkdownReaderHandle } from "./MarkdownReader";
import { splitMarkdownChunks } from "./markdown-viewport";
import { markdown } from "../lib/files/markdown-syntax";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("HTML の Markdown を仮想化して描く", () => {
  it("長い本文は画面の近くの範囲だけを描き、画面外の範囲も原文の検索と位置の対象に残す", () => {
    const source = Array.from({ length: 200 }, (_, index) => `段落 ${index + 1}`).join("\n\n");
    const { container } = render(<MarkdownReader source={source} virtualize />);
    const chunks = splitMarkdownChunks(source);
    const rendered = container.querySelectorAll("[data-chunk]");
    expect(chunks.length).toBe(200);
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(chunks.length);
    expect(container.textContent).toContain("段落 1");
    expect(container.textContent).not.toContain("段落 200");
  });

  it("原文の位置へ移ると、その範囲を含む組を出す", () => {
    const source = Array.from({ length: 120 }, (_, index) => `段落 ${index + 1}`).join("\n\n");
    let handle: MarkdownReaderHandle | null = null;
    const { container } = render(
      <MarkdownReader source={source} onReady={(value) => (handle = value)} />,
    );
    const scroller = container.querySelector<HTMLElement>("[data-markdown-reader]")!;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    act(() => handle!.scrollToSource(source.indexOf("段落 115")));
    fireEvent.scroll(scroller);
    expect(container.textContent).toContain("段落 115");
  });

  it("長いコードの囲みは言語を保った組に分けて描き、表示範囲の境界でコードが分断されない", () => {
    const code = [
      "```ts",
      ...Array.from({ length: 80 }, (_, index) => `const v${index} = ${index};`),
      "```",
    ].join("\n");
    const { container } = render(<MarkdownReader source={code} maxLines={32} />);
    expect(container.querySelector("pre code")?.textContent).toContain("const v0 = 0;");
    expect(container.querySelector("pre")?.textContent).not.toContain("```");
  });

  it("長い文書でも、別の段落で定義した参照形式の画像を書いた位置に表示し、全体は描かない", () => {
    const source = [
      "![図][id]",
      "",
      ...Array.from({ length: 80 }, (_, index) => `段落 ${index + 1}\n\n`),
      "[id]: https://e.test/a.png",
    ].join("");
    const { container } = render(<MarkdownReader source={source} maxLines={8} />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://e.test/a.png");
    expect(container.textContent).not.toContain("[id]:");
    expect(container.querySelectorAll("[data-chunk]").length).toBeLessThan(
      splitMarkdownChunks(source, { maxLines: 8 }).length,
    );
  });

  it("長い箇条書きと長い表も範囲だけを描き、表の見出しは最初の組にだけ出す", () => {
    const list = Array.from({ length: 120 }, (_, index) => `- 項目 ${index}`).join("\n");
    const listResult = render(<MarkdownReader source={list} maxLines={4} />);
    expect(listResult.container.querySelectorAll("[data-chunk]").length).toBeLessThan(
      splitMarkdownChunks(list, { maxLines: 4 }).length,
    );
    expect(listResult.container.textContent).toContain("項目 0");
    expect(listResult.container.textContent).not.toContain("項目 119");
    cleanup();
    const table = [
      "| 名前 | 数 |",
      "| --- | --- |",
      ...Array.from({ length: 120 }, (_, index) => `| 行 ${index} | ${index} |`),
    ].join("\n");
    const tableResult = render(<MarkdownReader source={table} maxLines={4} />);
    expect(tableResult.container.querySelectorAll("[data-chunk]").length).toBeLessThan(
      splitMarkdownChunks(table, { maxLines: 4 }).length,
    );
    expect(tableResult.container.textContent).toContain("行 0");
    expect(tableResult.container.textContent).not.toContain("行 119");
    expect(tableResult.container.querySelectorAll("thead")).toHaveLength(1);
    expect(tableResult.container.querySelectorAll("table").length).toBeGreaterThan(1);
  });

  it("長い表を分けて描いても、すべての組の列の幅をそろえる", () => {
    const table = [
      "| 名前 | 数 |",
      "| --- | --- |",
      ...Array.from(
        { length: 24 },
        (_, index) => `| ${index === 5 ? "五番目のとても長い名前" : `行 ${index}`} | ${index} |`,
      ),
    ].join("\n");
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.firstElementChild?.classList.contains("md-table-scroll") ? 400 : 0;
      });
    try {
      const { container } = render(<MarkdownReader source={table} maxLines={4} />);
      const columns = [...container.querySelectorAll("table")].map((table) =>
        [...table.querySelectorAll("col")].map((col) => Number.parseFloat(col.style.width)),
      );

      expect(columns.length).toBeGreaterThan(1);
      expect(new Set(columns.map((widths) => widths.join(","))).size).toBe(1);
      expect(columns[0]![0]! + columns[0]![1]!).toBeCloseTo(399, 1);
      expect(columns[0]![0]!).toBeGreaterThan(250);
    } finally {
      width.mockRestore();
    }
  });

  it("折りたたみを含む長い本文も、折りたたみの組と画面近くの組だけを描く", () => {
    const source = [
      "<details>",
      "<summary>結果</summary>",
      "中身",
      "</details>",
      "",
      ...Array.from({ length: 120 }, (_, index) => `段落 ${index}`)
        .join("\n\n")
        .split("\n"),
    ].join("\n");
    const folds = [
      { key: "k", start: 0, heading: 1, end: 3, initial: false, label: "結果", column: 9 },
    ];
    const chunks = splitMarkdownChunks(source, { maxLines: 8, folds });
    const { container } = render(
      <MarkdownReader source={source} folds={folds} foldStates={new Map()} maxLines={8} />,
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(container.querySelectorAll("[data-chunk]").length).toBeLessThan(chunks.length);
    expect(screen.getByRole("button", { name: "結果" })).toHaveAttribute("aria-expanded", "false");
    expect(container.textContent).not.toContain("段落 119");
  });

  it("長いコードを分けた組でも、最後の内容行にカーソルがあると active line を渡す", () => {
    const code = [
      "```ts",
      "const a = 0;",
      "const b = 1;",
      "const c = 2;",
      "const d = 3;",
      "```",
    ].join("\n");
    const { container } = render(
      <MarkdownReader source={code} maxLines={3} cursorLine={4} lineBase={0} />,
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-cursor-line="true"]'),
        (element) => element.textContent ?? "",
      )
        .join("")
        .trim(),
    ).toBe("const d = 3;");
  });

  it("長い表を分けた続きの組でも、最後の内容行にカーソルがあると active line を渡す", () => {
    const table = [
      "| 名前 | 数 |",
      "| --- | --- |",
      "| 行 0 | 0 |",
      "| 行 1 | 1 |",
      "| 行 2 | 2 |",
      "| 行 3 | 3 |",
      "| 行 4 | 4 |",
    ].join("\n");
    const { container } = render(
      <MarkdownReader source={table} maxLines={3} cursorLine={6} lineBase={0} />,
    );
    const active = Array.from(container.querySelectorAll<HTMLElement>('[data-cursor-line="true"]'));
    expect(active.length).toBeGreaterThan(0);
    expect(
      active.every(
        (element) => element.closest("[data-chunk]")?.getAttribute("data-chunk") === "1",
      ),
    ).toBe(true);
    expect(active.some((element) => element.textContent === "行 4")).toBe(true);
  });

  it("仮想化で可視行の DOM が無いときも、高さに対応する行の先頭を返す", () => {
    const source = Array.from(
      { length: 40 },
      (_, index) => `行${String(index).padStart(2, "0")}`,
    ).join("\n");
    let handle: MarkdownReaderHandle | null = null;
    render(
      <MarkdownReader
        source={source}
        maxLines={8}
        onReady={(value) => {
          handle = value;
        }}
      />,
    );
    expect(handle!.resolveHeight(418)).toEqual({ source: 72, top: 414 });
  });

  it("組の高さが変わったとき、表示の先頭にある原文の位置を保つようスクロールを合わせ直す", () => {
    let handle: MarkdownReaderHandle | null = null;
    const { container } = render(
      <div className="html-buffer-scroll">
        <MarkdownReader source={"a\n\nb"} onReady={(value) => (handle = value)} />
      </div>,
    );
    const outer = container.querySelector<HTMLElement>(".html-buffer-scroll")!;
    Object.defineProperty(outer, "clientHeight", { value: 300, configurable: true });
    let changed = false;
    const rect = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        height,
        left: 0,
        right: 300,
        width: 300,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === outer) return rect(0, 300);
        if (this.hasAttribute("data-chunk")) {
          const index = Number(this.dataset.chunk);
          const firstHeight = changed ? 160 : 100;
          const height = index === 0 ? firstHeight : 200;
          const top = index === 0 ? 0 : firstHeight;
          return rect(top - outer.scrollTop, height);
        }
        return rect(0, 0);
      });
    try {
      outer.scrollTop = 120;
      fireEvent.scroll(outer);
      changed = true;
      act(() => handle!.remeasure());
      expect(outer.scrollTop).toBe(180);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    {
      kind: "コード",
      maxLines: 2,
      before: [
        "```ts",
        ...Array.from({ length: 10 }, (_, index) => `const v${index} = ${index};`),
        "```",
      ].join("\n"),
      after: [
        "```ts",
        ...Array.from({ length: 10 }, (_, index) => `const v${index} = ${index};`),
        "const added = 1;",
        "```",
      ].join("\n"),
      first: "const v0 = 0;",
      added: "const added = 1;",
    },
    {
      kind: "箇条書き",
      maxLines: 2,
      before: Array.from({ length: 10 }, (_, index) => `- 項目 ${index}`).join("\n"),
      after: [
        ...Array.from({ length: 10 }, (_, index) => `- 項目 ${index}`),
        "- 追記した項目",
      ].join("\n"),
      first: "- 項目 0",
      added: "追記した項目",
    },
    {
      kind: "表",
      maxLines: 2,
      before: [
        "| 名前 | 数 |",
        "| --- | --- |",
        ...Array.from({ length: 10 }, (_, index) => `| 行 ${index} | ${index} |`),
      ].join("\n"),
      after: [
        "| 名前 | 数 |",
        "| --- | --- |",
        ...Array.from({ length: 10 }, (_, index) => `| 行 ${index} | ${index} |`),
        "| 追記した行 | 99 |",
      ].join("\n"),
      first: "行 0",
      added: "追記した行",
    },
  ])(
    "長い$kind の末尾に追記すると、先頭の組を再解析せずに描き直す",
    ({ maxLines, before, after, first, added }) => {
      const { container, rerender } = render(
        <MarkdownReader source={before} maxLines={maxLines} />,
      );
      const spy = vi.spyOn(markdown, "parse");
      rerender(<MarkdownReader source={after} maxLines={maxLines} />);
      const parsed = spy.mock.calls.map(([source]) => source as string);
      expect(parsed.length).toBeGreaterThan(0);
      expect(parsed.every((source) => !source.includes(first))).toBe(true);
      expect(container.textContent).toContain(added);
    },
  );

  it("折りたたみのある本文は開閉状態を反映して描く", () => {
    const source = "前\n<details>\n<summary>結果</summary>\n中身\n</details>\n後";
    const folds = [
      { key: "k", start: 1, heading: 2, end: 4, initial: false, label: "結果", column: 9 },
    ];
    render(<MarkdownReader source={source} folds={folds} foldStates={new Map()} />);
    expect(screen.getByRole("button", { name: "結果" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("PC の表の幅と列の幅", () => {
  function withStyle() {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/front/styles/markdown.css", "utf8");
    document.head.appendChild(style);
    return () => style.remove();
  }

  function mockTableWidth(value: number) {
    return vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.firstElementChild?.classList.contains("md-table-scroll") ? value : 0;
    });
  }

  function columnWidths(container: HTMLElement): number[] {
    return [...container.querySelectorAll<HTMLElement>("table col")].map((col) =>
      Number.parseFloat(col.style.width),
    );
  }

  it("表の列の幅は、文字参照とインライン HTML を表示した内容の幅の比で決める", () => {
    const removeStyle = withStyle();
    const width = mockTableWidth(300);
    try {
      const source = ["| a | b |", "| --- | --- |", "| &amp; <b>太</b> | 説明文 |"].join("\n");
      const { container } = render(<MarkdownReader source={source} />);
      const table = container.querySelector("table")!;
      const widths = columnWidths(container);
      const first = (0.6 + 0.6 + 1.05) * 14 + 26 + 2;
      const second = 3 * 14 + 26 + 2;

      expect(parseFloat(table.style.width)).toBeCloseTo(300, 6);
      expect(widths[0]).toBeCloseTo((299 * first) / (first + second), 6);
      expect(widths[1]).toBeCloseTo((299 * second) / (first + second), 6);
    } finally {
      width.mockRestore();
      removeStyle();
    }
  });

  it("参照形式の画像を含む表は、参照定義から画像の場所を解決し、読み込めた表示の幅で列の幅を求め直す", () => {
    const removeStyle = withStyle();
    const width = mockTableWidth(300);
    try {
      const url = "https://e.test/reader-reference-cell-432.png";
      const source = [
        "| 画面 | 説明 |",
        "| --- | --- |",
        "| ![設定][img] | 設定の画面 |",
        "",
        ...Array.from({ length: 4 }, (_, index) => `段落 ${index}\n`),
        `[img]: ${url}`,
      ].join("\n");
      const { container } = render(<MarkdownReader source={source} />);
      const image = container.querySelector<HTMLImageElement>("img")!;
      const before = columnWidths(container);
      Object.defineProperty(image, "naturalWidth", { value: 1024 });
      Object.defineProperty(image, "naturalHeight", { value: 512 });
      act(() => {
        fireEvent.load(image);
      });
      const after = columnWidths(container);

      expect(image.getAttribute("src")).toBe(url);
      expect(before[0]).toBeCloseTo((299 * 117.6) / 215.6, 6);
      expect(before[1]).toBeCloseTo((299 * 98) / 215.6, 6);
      expect(after[0]).toBeCloseTo(201, 6);
      expect(after[1]).toBeCloseTo(98, 6);
    } finally {
      width.mockRestore();
      removeStyle();
    }
  });

  it("相対パスの画像は基準の場所から URL を解決し、読み込めた表示の幅で列の幅を求め直す", () => {
    const removeStyle = withStyle();
    const width = mockTableWidth(300);
    try {
      const source = [
        "| 画面 | 説明 |",
        "| --- | --- |",
        "| ![設定](shots/cell-432.png) | 設定の画面 |",
      ].join("\n");
      const { container } = render(
        <MarkdownReader source={source} base={{ conversation: "c432" }} />,
      );
      const image = container.querySelector<HTMLImageElement>("img")!;
      const before = columnWidths(container);
      Object.defineProperty(image, "naturalWidth", { value: 1024 });
      Object.defineProperty(image, "naturalHeight", { value: 512 });
      act(() => {
        fireEvent.load(image);
      });
      const after = columnWidths(container);

      expect(image.getAttribute("src")).toBe(
        "/api/conversations/c432/files/image?path=shots%2Fcell-432.png",
      );
      expect(before[0]).toBeCloseTo((299 * 117.6) / 215.6, 6);
      expect(after[0]).toBeCloseTo(201, 6);
      expect(after[1]).toBeCloseTo(98, 6);
    } finally {
      width.mockRestore();
      removeStyle();
    }
  });

  it("長い表に広い行を追記すると、すべての組の列の幅を新しい内容に合わせて更新する", () => {
    const removeStyle = withStyle();
    const width = mockTableWidth(300);
    try {
      const rows = Array.from({ length: 12 }, (_, index) => `| 行 ${index} | ${index} |`);
      const before = ["| 名前 | 数 |", "| --- | --- |", ...rows].join("\n");
      const after = `${before}\n| ${"長".repeat(20)} | 99 |`;
      const { container, rerender } = render(<MarkdownReader source={before} maxLines={2} />);
      const beforeTables = [...container.querySelectorAll("table")];
      const beforeWidths = beforeTables.map((table) => columnWidths(table as HTMLElement));
      rerender(<MarkdownReader source={after} maxLines={2} />);
      const afterTables = [...container.querySelectorAll("table")];
      const afterWidths = afterTables.map((table) => columnWidths(table as HTMLElement));

      expect(beforeTables.length).toBeGreaterThan(1);
      expect(new Set(beforeWidths.map((values) => values.join(","))).size).toBe(1);
      expect(afterTables.length).toBeGreaterThan(1);
      expect(new Set(afterWidths.map((values) => values.join(","))).size).toBe(1);
      expect(afterWidths[0]![0]).toBeCloseTo(254.2, 6);
      expect(afterWidths[0]![1]).toBeCloseTo(44.8, 6);
      expect(afterWidths[0]![0]).not.toBeCloseTo(beforeWidths[0]![0]!, 1);
    } finally {
      width.mockRestore();
      removeStyle();
    }
  });
});
