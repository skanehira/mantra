import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { createHtmlView } from "./html-view";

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
});
