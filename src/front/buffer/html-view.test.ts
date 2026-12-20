import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createHtmlView,
  cursorBoxAt,
  lineDisplayRows,
  linePositionBox,
  scrollHtmlViewTo,
} from "./html-view";

function mountView() {
  const dom = document.createElement("div");
  const content = document.createElement("div");
  const scroll = document.createElement("div");
  scroll.append(content);
  dom.append(scroll);
  const state = EditorState.create({ doc: "a\nb\nc\nd\ne" });
  const view = createHtmlView(dom, content, scroll, state, { defaultLineHeight: 20 });
  return { view, content, scroll, state };
}

function lineSpan(
  document: Document,
  line: number,
  start: number,
  end: number,
  text: string,
  style: Record<string, string> = {},
) {
  const span = document.createElement("span");
  span.dataset.sourceLine = String(line);
  span.dataset.sourceStart = String(start);
  span.dataset.sourceEnd = String(end);
  Object.assign(span.style, style);
  span.append(document.createTextNode(text));
  return span;
}

describe("HTML の表示の位置", () => {
  it("先頭行の解決結果が返す原文の位置と行の上端から、保存するスクロールのずれを求める", () => {
    const { view, scroll } = mountView();
    scroll.scrollTop = 50;
    view.setTopLineResolver(() => ({ from: 4, top: 30 }));
    expect(view.lineBlockAtHeight(50)).toMatchObject({ from: 4 });
    const snapshot = view.scrollSnapshot() as unknown as {
      value: { topLine: number; offset: number };
    };
    expect(snapshot.value).toEqual({ topLine: 2, offset: 20 });
  });

  it("親のまとまりが全体を覆っていても、実際の行の要素から先頭行とずれを求める", () => {
    const { view, content, scroll } = mountView();
    const group = document.createElement("div");
    group.className = "cm-md-group";
    group.dataset.line = "0";
    group.dataset.sourceStart = "0";
    group.dataset.sourceEnd = "9";
    const body = document.createElement("div");
    body.className = "markdown-body";
    body.setAttribute("data-md-root", "");
    const paragraph = document.createElement("p");
    paragraph.dataset.sourceStart = "0";
    paragraph.dataset.sourceEnd = "9";
    const lines = ["a", "b", "c", "d", "e"];
    for (const [index, value] of lines.entries()) {
      const span = document.createElement("span");
      span.dataset.sourceLine = String(index);
      span.dataset.sourceStart = String(index * 2);
      span.dataset.sourceEnd = String(index * 2 + 1);
      span.textContent = value;
      paragraph.append(span);
    }
    body.append(paragraph);
    group.append(body);
    content.append(group);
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
        if (this === scroll) return rect(0, 300);
        if (this === group || this === paragraph) return rect(-scroll.scrollTop, 150);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 30 - scroll.scrollTop, 30);
        }
        return rect(0, 0);
      });
    try {
      scroll.scrollTop = 70;
      expect(view.lineBlockAtHeight(70)).toMatchObject({ from: 4 });
      const snapshot = view.scrollSnapshot() as unknown as {
        value: { topLine: number; offset: number };
      };
      expect(snapshot.value).toEqual({ topLine: 2, offset: 10 });
      scroll.scrollTop = 0;
      view.scrollToTopLine(2);
      expect(scroll.scrollTop).toBe(60);
    } finally {
      spy.mockRestore();
    }
  });

  it("仮想化で行が描かれていなくても、その範囲を持つ MarkdownReader の位置へ移す", () => {
    const { view, content } = mountView();
    const reader = document.createElement("div");
    reader.setAttribute("data-markdown-reader", "");
    reader.dataset.readerStart = "0";
    reader.dataset.readerEnd = "9";
    const scrollToSource = vi.fn();
    (
      reader as unknown as { __markdownReader?: { scrollToSource(pos: number): void } }
    ).__markdownReader = { scrollToSource };
    content.append(reader);
    view.scrollToTopLine(3);
    expect(scrollToSource).toHaveBeenCalledWith(6);
  });

  it("折り返した行が複数の要素に分かれていても、先頭の行とずれは行全体の上端から求める", () => {
    const dom = document.createElement("div");
    const content = document.createElement("div");
    const scroll = document.createElement("div");
    scroll.append(content);
    dom.append(scroll);
    const state = EditorState.create({ doc: "abcd\n\nefgh" });
    const view = createHtmlView(dom, content, scroll, state, { defaultLineHeight: 21 });
    const rect = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        height,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const row1 = lineSpan(document, 0, 0, 2, "ab");
    const row2 = lineSpan(document, 0, 2, 4, "cd");
    const next = lineSpan(document, 2, 5, 9, "efgh");
    row1.getBoundingClientRect = () => rect(20 - scroll.scrollTop, 21);
    row2.getBoundingClientRect = () => rect(41 - scroll.scrollTop, 21);
    next.getBoundingClientRect = () => rect(700 - scroll.scrollTop, 21);
    content.append(row1, row2, next);
    scroll.getBoundingClientRect = () => rect(0, 600);
    scroll.scrollTop = 45;
    const snapshot = view.scrollSnapshot() as unknown as {
      value: { topLine: number; offset: number };
    };
    expect(snapshot.value).toEqual({ topLine: 0, offset: 25 });
    view.scrollToTopLine(0);
    expect(scroll.scrollTop).toBe(20);
  });

  it("DOM の順の先頭の要素が行の上端より下にあっても、先頭の行のずれとスクロール先は行の上端に合わせる", () => {
    const dom = document.createElement("div");
    const content = document.createElement("div");
    const scroll = document.createElement("div");
    scroll.append(content);
    dom.append(scroll);
    const state = EditorState.create({ doc: "abcd\n\nefgh" });
    const view = createHtmlView(dom, content, scroll, state, { defaultLineHeight: 21 });
    const rect = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        height,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const row2 = lineSpan(document, 0, 2, 4, "cd");
    const row1 = lineSpan(document, 0, 0, 2, "ab");
    const next = lineSpan(document, 2, 5, 9, "efgh");
    row2.getBoundingClientRect = () => rect(41 - scroll.scrollTop, 21);
    row1.getBoundingClientRect = () => rect(20 - scroll.scrollTop, 21);
    next.getBoundingClientRect = () => rect(700 - scroll.scrollTop, 21);
    content.append(row2, row1, next);
    scroll.getBoundingClientRect = () => rect(0, 600);
    scroll.scrollTop = 45;
    const snapshot = view.scrollSnapshot() as unknown as {
      value: { topLine: number; offset: number };
    };
    expect(snapshot.value).toEqual({ topLine: 0, offset: 25 });
    view.scrollToTopLine(0);
    expect(scroll.scrollTop).toBe(20);
  });

  it("折り返した行の複数の要素を含めて画面内へ入れる", () => {
    const dom = document.createElement("div");
    const content = document.createElement("div");
    const scroll = document.createElement("div");
    scroll.append(content);
    dom.append(scroll);
    const state = EditorState.create({ doc: "abcdefgh" });
    const view = createHtmlView(dom, content, scroll, state, { defaultLineHeight: 21 });
    const rect = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        height,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const row1 = lineSpan(document, 0, 0, 4, "abcd");
    const row2 = lineSpan(document, 0, 4, 8, "efgh");
    row1.getBoundingClientRect = () => rect(700 - scroll.scrollTop, 21);
    row2.getBoundingClientRect = () => rect(721 - scroll.scrollTop, 21);
    content.append(row1, row2);
    scroll.getBoundingClientRect = () => rect(0, 600);
    expect(scrollHtmlViewTo(view, 5, "nearest")).toBe(true);
    expect(scroll.scrollTop).toBe(142);
    scroll.scrollTop = 0;
    expect(scrollHtmlViewTo(view, 5, "start")).toBe(true);
    expect(scroll.scrollTop).toBe(700);
  });
});

describe("カーソルの文字と位置", () => {
  function mountChars(
    doc: string,
    spans: {
      line: number;
      start: number;
      end: number;
      text: string;
      style?: Record<string, string>;
    }[],
  ) {
    const root = document.createElement("div");
    for (const span of spans)
      root.append(lineSpan(document, span.line, span.start, span.end, span.text, span.style));
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const state = EditorState.create({ doc });
    const spy = vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Range,
    ) {
      const element =
        this.startContainer.nodeType === Node.TEXT_NODE
          ? this.startContainer.parentElement
          : (this.startContainer as HTMLElement);
      const line = Number(element?.dataset.sourceLine ?? "0");
      const base = Number(element?.dataset.sourceStart ?? "0");
      const left = 10 + (base + this.startOffset) * 8;
      const width = Math.max(0, this.endOffset - this.startOffset) * 8;
      return new DOMRect(left, 20 + line * 21, width, 20);
    });
    return { root, state, restore: () => spy.mockRestore() };
  }

  it("位置を測った文字を含む要素の書体を返し、行末は最後の文字の右端に空白 1 マスで置く", () => {
    const { root, state, restore } = mountChars("ab", [
      {
        line: 0,
        start: 0,
        end: 3,
        text: "ab\n",
        style: {
          fontFamily: '"Test Sans"',
          fontSize: "16px",
          fontWeight: "700",
          fontStyle: "italic",
        },
      },
    ]);
    try {
      expect(cursorBoxAt(root, state, 0)).toEqual({
        left: 10,
        top: 20,
        width: 8,
        height: 20,
        char: "a",
        fontFamily: '"Test Sans"',
        fontSize: "16px",
        fontWeight: "700",
        fontStyle: "italic",
      });
      expect(cursorBoxAt(root, state, 1)).toEqual({
        left: 18,
        top: 20,
        width: 8,
        height: 20,
        char: "b",
        fontFamily: '"Test Sans"',
        fontSize: "16px",
        fontWeight: "700",
        fontStyle: "italic",
      });
      expect(cursorBoxAt(root, state, 2)).toEqual({
        left: 26,
        top: 20,
        width: 8,
        height: 20,
        char: " ",
        fontFamily: '"Test Sans"',
        fontSize: "16px",
        fontWeight: "700",
        fontStyle: "italic",
      });
    } finally {
      restore();
    }
  });

  it("隠した記号の位置では直前の見えている文字の右端に置き、行頭までに見えている文字が無ければ直後の見えている文字に置く", () => {
    const { root, state, restore } = mountChars("a**b\n**x", [
      { line: 0, start: 0, end: 1, text: "a" },
      { line: 0, start: 3, end: 4, text: "b" },
      { line: 1, start: 7, end: 8, text: "x" },
    ]);
    try {
      expect(cursorBoxAt(root, state, 0)).toMatchObject({ left: 10, char: "a" });
      expect(cursorBoxAt(root, state, 1)).toMatchObject({ left: 18, char: " " });
      expect(cursorBoxAt(root, state, 2)).toMatchObject({ left: 18, char: " " });
      expect(cursorBoxAt(root, state, 3)).toMatchObject({ left: 34, char: "b" });
      expect(cursorBoxAt(root, state, 4)).toMatchObject({ left: 42, char: " " });
      expect(cursorBoxAt(root, state, 5)).toMatchObject({ left: 66, char: "x" });
      expect(cursorBoxAt(root, state, 6)).toMatchObject({ left: 66, char: "x" });
    } finally {
      restore();
    }
  });

  it("Markdown の空行では空白 1 マスのカーソルを前後の行の境目に出す", () => {
    const root = document.createElement("div");
    const previous = lineSpan(document, 0, 0, 1, "a");
    const next = lineSpan(document, 2, 3, 4, "b");
    previous.getBoundingClientRect = () => new DOMRect(12, 20, 8, 21);
    next.getBoundingClientRect = () => new DOMRect(12, 62, 8, 21);
    root.append(previous, next);
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const state = EditorState.create({ doc: "a\n\nb" });
    const box = cursorBoxAt(root, state, 2);
    expect(box).toMatchObject({ left: 12, top: 41, height: 21, char: " " });
    expect(box?.width).toBeCloseTo(7.7, 6);
  });

  it("親のまとまりと折り返した行を含む原文の空行では、直前の原文の行の最終段の下端に空白 1 マスを出す", () => {
    const root = document.createElement("div");
    const group = document.createElement("div");
    group.className = "cm-md-group";
    group.dataset.line = "0";
    group.dataset.sourceStart = "0";
    group.dataset.sourceEnd = "5";
    group.getBoundingClientRect = () => new DOMRect(0, 0, 800, 300);
    const segment = document.createElement("div");
    segment.dataset.line = "0";
    segment.getBoundingClientRect = () => new DOMRect(0, 0, 800, 300);
    const firstRow = lineSpan(document, 0, 0, 2, "ab");
    const secondRow = lineSpan(document, 0, 2, 4, "cd");
    firstRow.getBoundingClientRect = () => new DOMRect(12, 20, 200, 21);
    secondRow.getBoundingClientRect = () => new DOMRect(12, 41, 100, 21);
    const next = lineSpan(document, 2, 5, 6, "b");
    next.getBoundingClientRect = () => new DOMRect(12, 90, 8, 21);
    segment.append(firstRow, secondRow);
    group.append(segment);
    root.append(group, next);
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const state = EditorState.create({ doc: "abcd\n\nb" });
    const box = cursorBoxAt(root, state, 5);
    expect(box).toMatchObject({ left: 12, top: 62, height: 21, char: " " });
    expect(box?.width).toBeCloseTo(7.7, 6);
  });

  it("折り返した行の次の空行は、最初の段ではなく最終段の下端から始まる", () => {
    const root = document.createElement("div");
    const firstRow = lineSpan(document, 0, 0, 2, "ab");
    const secondRow = lineSpan(document, 0, 2, 4, "cd");
    firstRow.getBoundingClientRect = () => new DOMRect(12, 20, 200, 21);
    secondRow.getBoundingClientRect = () => new DOMRect(12, 41, 100, 21);
    const next = lineSpan(document, 2, 5, 6, "b");
    next.getBoundingClientRect = () => new DOMRect(12, 90, 8, 21);
    root.append(firstRow, secondRow, next);
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const state = EditorState.create({ doc: "abcd\n\nb" });
    expect(linePositionBox(root, state.doc, 1)).toEqual({ top: 62, bottom: 83, height: 21 });
  });

  it("表の行で 1 つのセルだけが 2 段に折り返し、別の 1 行のセルが縦の中央に寄っていても、段は 2 つのままにする", () => {
    const root = document.createElement("div");
    const wrapped = lineSpan(document, 0, 0, 10, "wrappedcel");
    wrapped.getClientRects = () =>
      [new DOMRect(0, 6, 100, 21), new DOMRect(0, 27, 100, 21)] as unknown as DOMRectList;
    const centered = lineSpan(document, 0, 10, 12, "ab");
    centered.getClientRects = () => [new DOMRect(150, 16.5, 20, 21)] as unknown as DOMRectList;
    root.append(wrapped, centered);
    const state = EditorState.create({ doc: "wrappedcelab" });
    expect(lineDisplayRows(root, state.doc, 0).map(({ top, bottom }) => ({ top, bottom }))).toEqual(
      [
        { top: 6, bottom: 27 },
        { top: 27, bottom: 48 },
      ],
    );
  });

  it("1 つの要素が複数の段に折り返す行でも、空行の位置と高さは 1 段分になる", () => {
    const root = document.createElement("div");
    const single = lineSpan(document, 0, 0, 4, "abcd");
    single.getClientRects = () =>
      [new DOMRect(12, 20, 200, 21), new DOMRect(12, 41, 100, 21)] as unknown as DOMRectList;
    single.getBoundingClientRect = () => new DOMRect(12, 20, 200, 42);
    const next = lineSpan(document, 2, 5, 6, "b");
    next.getBoundingClientRect = () => new DOMRect(12, 90, 8, 21);
    root.append(single, next);
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const state = EditorState.create({ doc: "abcd\n\nb" });
    expect(linePositionBox(root, state.doc, 1)).toEqual({ top: 62, bottom: 83, height: 21 });
    expect(cursorBoxAt(root, state, 5)).toMatchObject({ left: 12, top: 62, height: 21 });
  });
});
