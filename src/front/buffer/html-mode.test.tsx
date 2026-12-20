import { readFileSync } from "node:fs";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getCM } from "@replit/codemirror-vim";
import type { EditorView } from "@codemirror/view";
import { Buffer, type BufferHandle, type BufferProps } from "./Buffer";
import type { ConversationSession } from "../lib/conversation/session";
import type { WorkingTarget } from "../lib/conversation/work-monitor";
import { BufferController, BufferControllerContext } from "./controller";
import type { HtmlView } from "./html-view";
import { canPlaceCursorAt } from "./no-cursor";
import { bufferField } from "./state";
import { isTailFollowing } from "./tail-follow";
import { DiagramRenderer } from "../components/MarkdownBody";
import { lineView } from "../items/item-window.test-support";
import type { LineInfo } from "./line";

afterEach(() => {
  vi.restoreAllMocks();
});

function text(value: string, extra: Partial<LineInfo> = {}): LineInfo {
  return { kind: "text", text: value, ...extra };
}

function message(values: string[], seq?: number): LineInfo[] {
  return values.map((value) => text(value, { markdown: true, seq }));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function run(action: () => void): void {
  act(action);
}

async function flush(action: () => void): Promise<void> {
  await act(async () => {
    action();
    await nextFrame();
  });
}

function textNodeIn(root: Element, value: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.includes(value)) return node as Text;
  }
  throw new Error(`文字列「${value}」がありません`);
}

function selectedText(root: Element): string {
  return Array.from(
    root.querySelectorAll(".md-selected, .cm-buffer-visual-selection"),
    (node) => node.textContent ?? "",
  ).join("");
}

const diagrams: (code: string) => Promise<string> = async (code) =>
  `<svg viewBox="0 0 100 50"><text>${code.slice(0, 10)}</text></svg>`;

function mountHtml(
  lines: LineInfo[],
  props: {
    followTail?: boolean;
    scrollPastEnd?: boolean;
    renderer?: typeof diagrams;
    working?: BufferProps["working"];
    controller?: BufferController;
    viewName?: string;
    clipboard?: { write: (text: string) => Promise<void> };
  } = {},
) {
  const holder: { handle: BufferHandle | null } = { handle: null };
  const controller =
    props.controller ??
    (props.clipboard
      ? new BufferController({
          clipboard: {
            secure: true,
            write: props.clipboard.write,
            fallback: vi.fn(),
            notify: vi.fn(),
          },
        })
      : undefined);
  const tree = (
    <DiagramRenderer value={props.renderer ?? diagrams}>
      <Buffer
        side="main"
        viewName={props.viewName}
        lines={lines}
        html={{ variant: "comment" }}
        followTail={props.followTail}
        scrollPastEnd={props.scrollPastEnd}
        working={props.working}
        onReady={(handle) => {
          holder.handle = handle;
        }}
      />
    </DiagramRenderer>
  );
  const { container, unmount } = render(
    controller ? (
      <BufferControllerContext value={controller}>{tree}</BufferControllerContext>
    ) : (
      tree
    ),
  );
  const view = lineView(container);
  if (holder.handle === null) throw new Error("操作が受け取れていない");
  return { view, handle: holder.handle, container, unmount, controller };
}

function move(view: EditorView, ...keys: string[]) {
  act(() => {
    for (const key of keys)
      fireEvent.keyDown(view.contentDOM, key === "Ctrl-v" ? { key: "v", ctrlKey: true } : { key });
  });
}

describe("HTML の会話バッファ", () => {
  it("書きかけの本文を追記しても逆向きの選択と選択色は残り、選んだ文字の間に別の文字が入ると選択を解く", async () => {
    const { view, handle } = mountHtml([text("前", { markdown: true, seq: 0 })]);
    await flush(() => handle.setTail("reply", message(["abc", "def", "ghi"])));
    run(() => handle.jumpTo(1, { column: 1 }));
    view.focus();
    move(view, "v", "l", "l");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("bc");
    expect(selectedText(view.contentDOM)).toBe("bc");

    await flush(() => handle.setTail("reply", message(["abc", "def", "ghi追加"])));
    expect(cm.getSelection()).toBe("bc");
    expect(selectedText(view.contentDOM)).toBe("bc");

    await flush(() => handle.append(message(["abc", "def", "ghi追加"], 2), ["reply"]));
    expect(cm.getSelection()).toBe("bc");
    expect(selectedText(view.contentDOM)).toBe("bc");
    move(view, "Escape");
    expect(view.contentDOM.querySelector(".cm-buffer-visual-selection")).toBeNull();
  });

  it("書きかけに新しい行が追記されても行選択を保ち、表示は整えたままにする", async () => {
    const { view, handle } = mountHtml([text("前", { markdown: true, seq: 0 })]);
    await flush(() => handle.setTail("reply", message(["一行目", "二行目", "三行目", "四行目"])));
    run(() => handle.jumpTo(1));
    view.focus();
    move(view, "V", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("一行目\n二行目");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(selectedText(view.contentDOM)).toBe("一行目\n二行目");
    await flush(() =>
      handle.setTail("reply", message(["一行目", "二行目", "三行目", "四行目", "追記"])),
    );
    expect(cm.getSelection()).toBe("一行目\n二行目");
    expect(selectedText(view.contentDOM)).toBe("一行目\n二行目");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
  });

  it("別の発言が追記されても選んだ行の選択と表示を保つ", async () => {
    const { view, handle } = mountHtml(message(["一行目", "二行目", "三行目"], 1));
    view.focus();
    run(() => handle.jumpTo(0));
    move(view, "V", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("一行目\n二行目");
    await flush(() => handle.append(message(["追記された発言"], 2)));
    expect(cm.getSelection()).toBe("一行目\n二行目");
    expect(selectedText(view.contentDOM)).toBe("一行目\n二行目");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
  });

  it("確定時に選んだ文字の間に別の文字が入ると、その文字を含めず選択を解く", async () => {
    const { view, handle } = mountHtml([text("前", { markdown: true, seq: 0 })]);
    await flush(() => handle.setTail("reply", message(["abc", "def"])));
    run(() => handle.jumpTo(1));
    view.focus();
    move(view, "v", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("abc\nd");
    await flush(() => handle.append(message(["abc追加", "def"], 2), ["reply"]));
    expect([cm.state.vim?.visualMode, cm.getSelection()]).toEqual([false, ""]);
  });

  it("リンクを含む行は原文のままリンク色で表示し、ドラッグで見えている文字を選び、クリックでは開かない", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { view } = mountHtml([
      message(["前 &amp; 後 [案内](https://example.com/guide) です"], 1)[0]!,
    ]);
    view.focus();
    expect(view.contentDOM.textContent).toContain("前 & 後 [案内](https://example.com/guide) です");
    const raw = view.contentDOM.querySelector<HTMLElement>(".md-link-raw")!;
    expect(raw.textContent).toBe("[案内](https://example.com/guide)");
    expect(view.contentDOM.querySelector("[data-md-link]")).toBeNull();

    act(() => {
      fireEvent.mouseDown(raw, { button: 0, detail: 1 });
      fireEvent.pointerDown(raw, { button: 0, pointerId: 1 });
    });
    const linkText = textNodeIn(raw, "案内");
    const start = linkText.data.indexOf("案内");
    const range = document.createRange();
    range.setStart(linkText, start);
    range.setEnd(linkText, start + 2);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();

    act(() => {
      fireEvent.mouseUp(raw, { button: 0, detail: 1 });
    });
    const main = view.state.selection.main;
    expect(view.state.sliceDoc(main.from, main.to)).toBe("案内");
    expect(selectedText(view.contentDOM)).toBe("案内");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(view.contentDOM.textContent).toContain("[案内](https://example.com/guide)");
    act(() => {
      fireEvent.pointerUp(raw, { button: 0, pointerId: 1 });
      fireEvent.click(raw, { button: 0, detail: 1 });
    });
    expect(open).not.toHaveBeenCalled();
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(view.contentDOM.textContent).toContain("[案内](https://example.com/guide)");
  });

  it("文字参照をドラッグして選ぶと、表示した 1 文字を元の &amp; の範囲で選ぶ", () => {
    const { view } = mountHtml([message(["前 &amp; 後"], 1)[0]!]);
    view.focus();
    const span = Array.from(
      view.contentDOM.querySelectorAll<HTMLElement>("[data-source-start]"),
    ).find((element) => element.textContent === "&")!;
    act(() => {
      fireEvent.mouseDown(span, { button: 0, detail: 1 });
    });
    const range = document.createRange();
    range.setStart(span.firstChild as Text, 0);
    range.setEnd(span.firstChild as Text, 1);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    act(() => {
      fireEvent.mouseUp(span, { button: 0, detail: 1 });
    });
    const main = view.state.selection.main;
    expect(view.state.sliceDoc(main.from, main.to)).toBe("&amp;");
    expect(main.from).toBe(2);
    expect(main.to).toBe(7);
  });

  it("画面外の文字を検索すると、その行へ移り、選択しても整えた表示のまま選択色を付ける", async () => {
    const lines = Array.from({ length: 300 }, (_, index) =>
      index === 240 ? "遠くの目印がある行" : `行 ${index + 1}`,
    );
    const { view, handle } = mountHtml(message(lines, 1));
    view.focus();
    await flush(() => run(() => handle.jumpTo(0)));
    move(view, "/");
    const input = view.dom.querySelector<HTMLInputElement>(".html-buffer-dialog input")!;
    fireEvent.input(input, { target: { value: "遠くの目印" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    await waitFor(() =>
      expect(view.state.doc.lineAt(view.state.selection.main.head).number - 1).toBe(240),
    );
    const expectedLine = "遠くの目印がある行";
    move(view, "V");
    await waitFor(() => expect(selectedText(view.contentDOM)).toBe(expectedLine));
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(view.contentDOM.textContent).toContain(expectedLine);
  });

  it("検索の一致の途中を選んでも、一致した文字の検索色と選択色を保つ", async () => {
    const { view, handle } = mountHtml(message(["在庫を記録します。"], 1));
    view.focus();
    run(() => handle.jumpTo(0));
    move(view, "/");
    const input = view.dom.querySelector<HTMLInputElement>(".html-buffer-dialog input")!;
    fireEvent.input(input, { target: { value: "在庫を記録" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    await waitFor(() =>
      expect(view.state.doc.lineAt(view.state.selection.main.head).number - 1).toBe(0),
    );
    move(view, "l", "v", "l", "l");
    const marks = Array.from(view.contentDOM.querySelectorAll("mark.bg-sel"));
    expect(marks.map((mark) => mark.textContent).join("")).toBe("在庫を記録");
    expect(
      marks
        .filter((mark) => mark.classList.contains("md-selected"))
        .map((mark) => mark.textContent)
        .join(""),
    ).toBe("庫を記");
    move(view, "Escape");
    expect(view.contentDOM.querySelector(".md-selected")).toBeNull();
    expect(
      Array.from(view.contentDOM.querySelectorAll("mark.bg-sel"))
        .map((mark) => mark.textContent)
        .join(""),
    ).toBe("在庫を記録");
  });

  it("折りたたみの見出し行を選択しても、タグを出さず見出しのままにする", () => {
    const { view, handle } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    view.focus();
    run(() => handle.jumpTo(2));
    move(view, "V");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
    const heading = view.contentDOM.querySelector("button[data-md-fold]");
    expect(heading?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).not.toContain("<summary");
    expect(view.contentDOM.textContent).not.toContain("<details");
    move(view, "Escape");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
    expect(view.contentDOM.querySelector("button[data-md-fold]")?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).toContain("中身");
  });

  it("折りたたみをまたぐ範囲を選択しても、タグを出さず整えた表示のまま選択色を付ける", () => {
    const { view, handle } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    view.focus();
    run(() => handle.jumpTo(3));
    move(view, "V", "j");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(selectedText(view.contentDOM)).toBe("中身後");
    expect(view.contentDOM.querySelector("button[data-md-fold]")?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).not.toContain("<details");
    expect(view.contentDOM.textContent).not.toContain("<summary");
    expect(view.contentDOM.textContent).not.toContain("</details");
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(view.contentDOM.querySelector("button[data-md-fold]")?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).toContain("中身");
  });

  it("折りたたみを含む本文でも、選択中は整えた表示と折りたたみを保ち、選択色を付ける", () => {
    const { view, handle } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    view.focus();
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    run(() => handle.jumpTo(3));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(selectedText(view.contentDOM)).toBe("中身");
    expect(view.contentDOM.querySelector("button[data-md-fold]")).not.toBeNull();
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(view.contentDOM.querySelector("button[data-md-fold]")).not.toBeNull();
  });

  it("長い本文の行を選択しても、表示は整えたまま選択色を付け、残りの範囲は仮想化したままにする", async () => {
    const lines = Array.from({ length: 240 }, (_, index) => `行 ${index + 1}`);
    const { view, handle } = mountHtml(message(lines, 2));
    view.focus();
    await flush(() => run(() => handle.jumpTo(0)));
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    expect(view.contentDOM.textContent).not.toContain("行 240");
    run(() => handle.jumpTo(0));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(selectedText(view.contentDOM)).toBe("行 1");
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
  });

  it("スクロールした後の先頭行をビューポートとスクロール量を混ぜずに内容の座標から求める", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `行 ${String(index).padStart(2, "0")}`);
    const { view } = mountHtml(message(lines, 1));
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, "clientHeight", { value: 300, configurable: true });
    scroller.scrollTop = 245;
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
    const group = view.contentDOM.querySelector<HTMLElement>(".cm-md-group")!;
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return rect(0, 300);
        if (this === group) return rect(-scroller.scrollTop, 600);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 20 - scroller.scrollTop, 20);
        }
        return rect(0, 0);
      });
    try {
      const block = view.lineBlockAtHeight(245);
      expect(view.state.doc.lineAt(block.from).number - 1).toBe(12);
      const snapshot = view.scrollSnapshot() as unknown as {
        value: { topLine: number; offset: number };
      };
      expect(snapshot.value).toEqual({ topLine: 12, offset: 5 });
      (view as unknown as HtmlView).scrollToTopLine(12);
      expect(scroller.scrollTop).toBe(240);
    } finally {
      spy.mockRestore();
    }
  });

  it("折りたたみの見出し行を画面の先頭にしたときも、見出しを先頭の行として覚えて戻す", () => {
    const { view } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, "clientHeight", { value: 300, configurable: true });
    scroller.scrollTop = 40;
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
    const group = view.contentDOM.querySelector<HTMLElement>(".cm-md-group")!;
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return rect(0, 300);
        if (this === group) return rect(-scroller.scrollTop, 600);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 20 - scroller.scrollTop, 20);
        }
        return rect(0, 0);
      });
    try {
      const heading = view.contentDOM.querySelector<HTMLElement>(
        "[data-md-fold-heading] [data-source-line]",
      );
      expect(heading?.dataset.sourceLine).toBe("2");
      const block = view.lineBlockAtHeight(40);
      expect(view.state.doc.lineAt(block.from).number - 1).toBe(2);
      const snapshot = view.scrollSnapshot() as unknown as {
        value: { topLine: number; offset: number };
      };
      expect(snapshot.value).toEqual({ topLine: 2, offset: 0 });
      scroller.scrollTop = 0;
      (view as unknown as HtmlView).scrollToTopLine(2);
      expect(scroller.scrollTop).toBe(40);
    } finally {
      spy.mockRestore();
    }
  });

  it("位置の記憶・復元・スクロール保持に、まとまりの先頭ではなく見えている行を使う", async () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      text(`行 ${String(index).padStart(2, "0")}`, { markdown: true, seq: 1 }),
    );
    const controller = new BufferController({ url: "/conversations/c1" });
    let shift = 0;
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
        if (this.matches(".html-buffer-scroll")) return rect(0, 300);
        const live = this.closest<HTMLElement>(".html-buffer-scroll")?.scrollTop ?? 0;
        if (this.matches(".cm-md-group")) return rect(shift - live, 600);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 20 + shift - live, 20);
        }
        return rect(0, 0);
      });
    const mount = () => {
      const result = render(
        <BufferControllerContext value={controller}>
          <Buffer side="main" lines={lines} html={{ variant: "comment" }} onReady={() => {}} />
        </BufferControllerContext>,
      );
      const view = lineView(result.container);
      Object.defineProperty(view.scrollDOM, "clientHeight", { value: 300, configurable: true });
      return { result, view };
    };
    try {
      const first = mount();
      first.view.scrollDOM.scrollTop = 245;
      expect(controller.windowPosition("main")).toMatchObject({ line: 0, column: 0, topLine: 12 });
      const restore = controller.holdScroll(["main"]);
      shift = 10;
      await act(async () => {
        restore();
        await nextFrame();
      });
      expect(first.view.scrollDOM.scrollTop).toBe(255);
      first.result.unmount();
      controller.positions.setPosition("/conversations/c1:main:main", {
        line: 0,
        column: 0,
        topLine: 12,
      });
      const second = mount();
      await act(async () => {
        await nextFrame();
      });
      expect(second.view.scrollDOM.scrollTop).toBe(250);
      second.result.unmount();
    } finally {
      spy.mockRestore();
    }
  });

  it("末尾を追っているとき、本文の画像が読み込まれて高さが変わると末尾に合わせ直す", () => {
    const { view, handle } = mountHtml(
      message(["前", "", "![図](https://e.com/a.png)", "", "後"], 1),
      { followTail: true },
    );
    const scroller = view.scrollDOM;
    let height = 800;
    Object.defineProperties(scroller, {
      clientHeight: { value: 300, configurable: true },
      scrollHeight: { get: () => height, configurable: true },
    });
    view.focus();
    run(() => handle.jumpTo(4));
    scroller.scrollTop = 490;
    fireEvent.scroll(scroller);
    height = 900;
    const img = view.contentDOM.querySelector("img")!;
    act(() => {
      fireEvent.load(img);
    });
    expect(scroller.scrollTop).toBe(600);
  });

  it("末尾について行くあいだは、スクロールを保持して戻すときも末尾の位置を変えない", async () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      text(`行 ${String(index).padStart(2, "0")}`, { markdown: true, seq: 1 }),
    );
    const controller = new BufferController({ url: "/conversations/c1" });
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
        if (this.matches(".html-buffer-scroll")) return rect(0, 300);
        const live = this.closest<HTMLElement>(".html-buffer-scroll")?.scrollTop ?? 0;
        if (this.matches(".cm-md-group")) return rect(-live, 600);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 20 - live, 20);
        }
        return rect(0, 0);
      });
    let handle: BufferHandle | null = null;
    try {
      const result = render(
        <BufferControllerContext value={controller}>
          <Buffer
            side="main"
            lines={lines}
            html={{ variant: "comment" }}
            followTail
            onReady={(value) => {
              handle = value;
            }}
          />
        </BufferControllerContext>,
      );
      const view = lineView(result.container);
      Object.defineProperties(view.scrollDOM, {
        clientHeight: { value: 300, configurable: true },
        scrollHeight: { value: 600, configurable: true },
      });
      view.focus();
      run(() => handle!.jumpTo(29));
      await act(async () => {
        await nextFrame();
      });
      const restore = controller.holdScroll(["main"]);
      view.scrollDOM.scrollTop = 100;
      await act(async () => {
        restore();
        await nextFrame();
      });
      expect(view.scrollDOM.scrollTop).toBe(100);
      result.unmount();
    } finally {
      spy.mockRestore();
    }
  });

  it("末尾について行くとき、最後に置ける行の後ろに続く作業中の表示の終わりまでスクロールする", () => {
    const sessionSnapshot = { data: { conversation: { runState: "idle" } } };
    const workingSnapshot = { online: true, outputTokens: null, samples: [], heldRate: null };
    const progressSnapshot = { data: null };
    const session = {
      subscribe: () => () => {},
      snapshot: () => sessionSnapshot,
      subscribeWorking: () => () => {},
      workingSnapshot: () => workingSnapshot,
      eventRecords: () => [],
      clock: { now: () => 0, schedule: () => () => {} },
    } as unknown as ConversationSession;
    const working: WorkingTarget = {
      session,
      source: {
        subscribe: () => () => {},
        snapshot: () => progressSnapshot,
        now: () => 0,
        schedule: () => () => {},
        motion: { subscribe: () => () => {}, snapshot: () => false },
      },
    };
    const { view, handle } = mountHtml(message(["一", "二", "三"], 1), {
      followTail: true,
      scrollPastEnd: true,
      working,
    });
    const scroller = view.scrollDOM;
    Object.defineProperties(scroller, {
      clientHeight: { value: 300, configurable: true },
      scrollHeight: { get: () => 424, configurable: true },
    });
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 800, 300);
    const element = view.contentDOM.querySelector<HTMLElement>(".cm-working")!;
    element.getBoundingClientRect = () => new DOMRect(0, 378 - scroller.scrollTop, 800, 22);
    run(() => handle.jumpTo(2));
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(100);
    expect(element.getBoundingClientRect().bottom).toBeLessThanOrEqual(300);
  });

  it("PC のバッファで Mermaid の図を 1 回クリックすると、モーダルを開かずに最後の置けるコードの行へカーソルを移す", async () => {
    const { view, handle, container } = mountHtml(
      message(["前", "", "```mermaid", "graph TD", "A-->B", "```", "", "後"], 1),
      { renderer: diagrams },
    );
    await waitFor(() => expect(container.querySelector(".md-mermaid-button")).not.toBeNull());
    view.focus();
    run(() => handle.jumpTo(0));
    act(() => {
      fireEvent.click(container.querySelector(".md-mermaid-button")!);
    });
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("A-->B");
    expect(view.state.doc.lineAt(view.state.selection.main.head).number - 1).toBe(4);
  });

  it("表の行を選んでも表のままで、余分なセルは表示せず選択色を付け、コピーには余分なセルも含める", async () => {
    const write = vi.fn(async (_text: string) => {});
    const { view, handle, container } = mountHtml(
      message(["前", "", "| 名前 | 数 |", "| --- | --- |", "| 在庫 | 1 | 余り |"], 1),
      { clipboard: { write } },
    );
    view.focus();
    expect(view.contentDOM.textContent).not.toContain("余り");
    run(() => handle.jumpTo(4));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(container.querySelector("table")).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain("余り");
    expect(selectedText(view.contentDOM)).toBe("在庫1");
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([["| 在庫 | 1 | 余り |\n"]]);
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(container.querySelector("table")).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain("余り");
  });

  it("画像と図を含む行を選んでも画像は記法に戻さず、Mermaid のブロックだけは元のコードを出し、解除すると図に戻る", async () => {
    const { view, handle, container } = mountHtml(
      message(
        [
          "# 見出し",
          "",
          "前 ![図](https://example.com/a.png) 後",
          "",
          "```mermaid",
          "graph TD",
          "A-->B",
          "```",
        ],
        1,
      ),
      { renderer: diagrams },
    );
    await waitFor(() => expect(container.querySelector(".md-mermaid img")).not.toBeNull());
    expect(container.querySelector("[data-md-image-button] img")?.getAttribute("src")).toBe(
      "https://example.com/a.png",
    );
    view.focus();
    run(() => handle.jumpTo(2));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(container.querySelector("[data-md-image-button] img")?.getAttribute("src")).toBe(
      "https://example.com/a.png",
    );
    expect(
      container.querySelector("[data-md-image-button]")?.classList.contains("md-selected"),
    ).toBe(true);
    expect(selectedText(view.contentDOM)).toBe("前  後");
    move(view, "Escape");
    expect(
      container.querySelector("[data-md-image-button]")?.classList.contains("md-selected"),
    ).toBe(false);

    run(() => handle.jumpTo(6));
    move(view, "V");
    expect(container.querySelector(".md-mermaid img")).toBeNull();
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(view.contentDOM.textContent).toContain("A-->B");
    expect(selectedText(view.contentDOM)).toContain("A-->B");
    move(view, "Escape");
    await waitFor(() => expect(container.querySelector(".md-mermaid img")).not.toBeNull());
    expect(selectedText(view.contentDOM)).toBe("");
  });

  it("（US-077）PC の会話の本文を V で行選択すると原文の行を写し、表示は整えたままで選択色だけを付ける", async () => {
    const write = vi.fn(async (_text: string) => {});
    const lines = message(
      [
        "前",
        "- alpha **beta** gamma",
        "",
        "```ts",
        "const a = 1;",
        "```",
        "",
        "| 名前 | 数 |",
        "| --- | --- |",
        "| 在庫 | 1 | 余り |",
        "後",
      ],
      1,
    );
    const { view, handle, container } = mountHtml(lines, { clipboard: { write } });
    view.focus();
    run(() => handle.jumpTo(1));
    move(view, "V");
    for (let index = 0; index < 9; index++) move(view, "j");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(container.querySelector("table")).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain("余り");
    expect(view.contentDOM.querySelector("strong")?.textContent).toBe("beta");
    expect(view.contentDOM.querySelector("pre")?.textContent).toContain("const a = 1;");
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([
      [
        lines
          .slice(1, 11)
          .map((line) => line.text)
          .join("\n") + "\n",
      ],
    ]);
    move(view, "Escape");
    expect(selectedText(view.contentDOM)).toBe("");
    expect(view.contentDOM.querySelector("strong")?.textContent).toBe("beta");
  });

  it("（US-077）PC の会話の本文を v と Ctrl+v で選んでも整えた表示のままで、隠した記号は両端のあいだだけを写す", async () => {
    const write = vi.fn(async (_text: string) => {});
    const { view, handle } = mountHtml(message(["前の**太字**です", "", "一行目", "二行目"], 1), {
      clipboard: { write },
    });
    view.focus();
    run(() => handle.jumpTo(0, { column: 1 }));
    move(view, "v");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(view.contentDOM.querySelector("strong")?.textContent).toBe("太字");
    move(view, "l", "l", "l");
    expect(selectedText(view.contentDOM)).toBe("の**太");
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([["の**太"]]);
    expect(view.contentDOM.querySelector("strong")?.textContent).toBe("太字");

    write.mockClear();
    run(() => handle.jumpTo(2, { column: 0 }));
    move(view, "Ctrl-v");
    move(view, "j");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(selectedText(view.contentDOM)).toBe("一二");
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([["一\n二"]]);
  });

  it("（US-077）折りたたみをまたぐコピーでは、見出しの文字と閉じた中身を写し、タグと補った「詳細」は含めない", async () => {
    const write = vi.fn(async (_text: string) => {});
    const { view, handle } = mountHtml(
      message(
        [
          "前",
          "<details>",
          "<summary>結果</summary>",
          "閉じた中身",
          "</details>",
          "<details>",
          "<summary></summary>",
          "詳細の中身",
          "</details>",
          "後",
        ],
        1,
      ),
      { clipboard: { write } },
    );
    view.focus();
    run(() => handle.jumpTo(0));
    move(view, "V");
    for (let index = 0; index < 9; index++) move(view, "j");
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([["前\n結果\n閉じた中身\n\n詳細の中身\n後\n"]]);
  });

  it("（US-024）引用の中や入れ子のリストの中にあるコードの囲み・表の区切り・横線の行にもカーソルを置かず、表にならない区切り行には置ける", () => {
    const { view } = mountHtml(
      message(
        [
          "> ```ts",
          "> const a = 1;",
          "> ```",
          "",
          "> | a | b |",
          "> | --- | --- |",
          "> | 1 | 2 |",
          "",
          "> ---",
          "",
          "- a",
          "    ```ts",
          "    x",
          "    ```",
          "",
          "後",
        ],
        1,
      ),
    );
    const state = view.state;
    const lines = state.field(bufferField).lines;
    expect([0, 2, 5, 8, 11, 13].map((index) => canPlaceCursorAt(state, lines, index))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      [1, 3, 4, 6, 7, 9, 10, 12, 14, 15].map((index) => canPlaceCursorAt(state, lines, index)),
    ).toEqual(Array.from({ length: 10 }, () => true));
    const mismatched = mountHtml(message(["a | b", "--- | --- | ---"], 1));
    const other = mismatched.view.state;
    expect(
      [0, 1].map((index) =>
        canPlaceCursorAt(other, mismatched.view.state.field(bufferField).lines, index),
      ),
    ).toEqual([true, true]);
    const indented = mountHtml(message(["    ```ts", "    <details>", "    ```"], 1));
    const indentedState = indented.view.state;
    expect(
      [0, 1, 2].map((index) =>
        canPlaceCursorAt(indentedState, indentedState.field(bufferField).lines, index),
      ),
    ).toEqual([true, true, true]);
  });

  it("（US-024）PC のバッファでは上下の移動が見えている行の段ごとに移り、見えていない空行と、コードの囲み・表の区切り・横線の行には止まらない", () => {
    const { view, handle } = mountHtml(
      message(
        [
          "前",
          "",
          "```ts",
          "const a = 1;",
          "```",
          "",
          "| 名前 | 数 |",
          "| --- | --- |",
          "| 在庫 | 1 |",
          "",
          "---",
          "後",
        ],
        1,
      ),
    );
    view.focus();
    run(() => handle.jumpTo(0));
    const cursorLine = () => view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    const steps: number[] = [];
    for (let index = 0; index < 4; index++) {
      move(view, "j");
      steps.push(cursorLine());
    }
    const backed: number[] = [];
    for (let index = 0; index < 4; index++) {
      move(view, "k");
      backed.push(cursorLine());
    }
    expect({ steps, backed }).toEqual({
      steps: [3, 6, 8, 11],
      backed: [8, 6, 3, 0],
    });
  });

  it("（US-077）PC の表のセルの中の画像も 1 か所として選べて Enter で開き、余分なセルの画像は読み込みもモーダルの対象にも含めない", async () => {
    const controller = new BufferController();
    const openModal = vi.spyOn(controller, "openImageModal").mockImplementation(() => {});
    const first = "https://example.com/cell-a.png";
    const second = "https://example.com/cell-b.png";
    const extra = "https://example.com/extra.png";
    const lines = message(
      [
        "| 名前 | 図 |",
        "| --- | --- |",
        `| 一行目 | ![図](<${first}>) | ![余分](<${extra}>) |`,
        `| 二行目 | ![図](<${second}>) |`,
      ],
      1,
    );
    const { view, container } = mountHtml(lines, { controller });
    view.focus();
    const images = Array.from(
      container.querySelectorAll<HTMLImageElement>(".cm-md-cell-image img"),
    );
    expect(images.map((image) => image.getAttribute("src"))).toEqual([first, second]);
    const buttons = Array.from(container.querySelectorAll<HTMLElement>(".cm-md-cell-image"));
    expect(buttons).toHaveLength(2);
    act(() => {
      fireEvent.click(buttons[1]!);
    });
    const imageStart = view.state.doc.line(4).from + lines[3]!.text.indexOf("![図]");
    expect(view.state.selection.main.head).toBe(imageStart);
    move(view, "Enter");
    expect(openModal.mock.calls).toEqual([[[first, second], 1]]);
  });

  it("（US-077）PC で Markdown の本文の直接 URL は go で開き、ツールの出力の行にある URL では go しても開かない", () => {
    const openLink = vi.fn();
    const controller = new BufferController({ openLink });
    const { view, handle } = mountHtml(
      [
        { kind: "speaker", text: "AI", seq: 1 },
        text("結果 https://example.com/body", { markdown: true, seq: 1, seqLine: 0 }),
        { kind: "tool", text: "https://example.com/tool", seq: 2 },
      ],
      { controller, viewName: "conversation" },
    );
    view.focus();
    run(() => handle.jumpTo(1, { column: "結果 https://example.com/body".indexOf("https://") }));
    move(view, "g", "o");
    expect(openLink.mock.calls).toEqual([["https://example.com/body"]]);
    run(() => handle.jumpTo(2, { column: 0 }));
    move(view, "g", "o");
    expect(openLink.mock.calls).toEqual([["https://example.com/body"]]);
  });

  it("（US-077）PC の Markdown のリンクは原文のままリンク色で表示し、原文の範囲のどこでも go で開き、クリックでは開かない", () => {
    const openLink = vi.fn();
    const controller = new BufferController({ openLink });
    const lines = message(
      [
        "前 [操作ガイド](https://example.com/guide) 後",
        '前 <a href="https://example.com/html">リンク名</a> 後',
        "自動 <https://example.com/auto> です",
        "直接 https://example.com/direct。",
      ],
      1,
    );
    const { view, handle, container } = mountHtml(lines, {
      controller,
      viewName: "conversation",
    });
    view.focus();
    const line = (index: number) => view.state.doc.line(index + 1);
    const jump = (index: number, column: number) => run(() => handle.jumpTo(index, { column }));
    const go = () => move(view, "g", "o");
    expect(container.textContent).toContain("前 [操作ガイド](https://example.com/guide) 後");
    expect(container.textContent).toContain("自動 https://example.com/auto です");

    const rawLink = container.querySelector(".md-link-raw")!;
    expect(rawLink.textContent).toBe("[操作ガイド](https://example.com/guide)");
    expect(rawLink.classList.contains("underline")).toBe(false);
    const htmlLink = container.querySelector<HTMLElement>(
      '[data-md-link="https://example.com/html"]',
    )!;
    expect(htmlLink.textContent).toBe("リンク名");
    expect(htmlLink.classList.contains("underline")).toBe(true);
    expect(
      container
        .querySelector<HTMLElement>('[data-md-link="https://example.com/auto"]')
        ?.classList.contains("underline"),
    ).toBe(true);
    expect(
      container
        .querySelector<HTMLElement>('[data-md-link="https://example.com/direct"]')
        ?.classList.contains("underline"),
    ).toBe(true);

    const firstText = line(0).text;
    jump(0, firstText.indexOf("["));
    go();
    jump(0, firstText.indexOf(")"));
    go();
    expect(openLink.mock.calls).toEqual([
      ["https://example.com/guide"],
      ["https://example.com/guide"],
    ]);

    openLink.mockClear();
    jump(0, firstText.indexOf("[") - 1);
    go();
    jump(0, firstText.indexOf(")") + 1);
    go();
    expect(openLink.mock.calls).toEqual([]);

    jump(1, line(1).text.indexOf("リンク名"));
    go();
    jump(2, line(2).text.indexOf("https://example.com/auto"));
    go();
    jump(3, line(3).text.indexOf("https://example.com/direct"));
    go();
    expect(openLink.mock.calls).toEqual([
      ["https://example.com/html"],
      ["https://example.com/auto"],
      ["https://example.com/direct"],
    ]);

    openLink.mockClear();
    act(() => {
      fireEvent.mouseDown(htmlLink, { button: 0, detail: 1 });
      fireEvent.mouseUp(htmlLink, { button: 0, detail: 1 });
      fireEvent.click(htmlLink, { button: 0, detail: 1 });
      fireEvent.mouseDown(rawLink, { button: 0, detail: 1 });
      fireEvent.mouseUp(rawLink, { button: 0, detail: 1 });
      fireEvent.click(rawLink, { button: 0, detail: 1 });
    });
    expect(openLink.mock.calls).toEqual([]);
  });

  it("（US-024）Markdown の空行へ移ると前の行の下端に見えるカーソル枠に合わせて最小限だけスクロールし、上端指定ではその位置を上端に合わせる", async () => {
    const { view, handle } = mountHtml(message(["前", "", "後"], 1));
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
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
        if (this === scroller) return rect(0, 200);
        const live = scroller.scrollTop;
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          if (line === 0) return rect(180 - live, 20);
          if (line === 2) return rect(260 - live, 20);
        }
        if (this.matches(".cm-md-group") || this.hasAttribute("data-markdown-reader"))
          return rect(-live, 600);
        return rect(0, 0);
      });
    view.focus();
    try {
      run(() => handle.jumpTo(0));
      expect(scroller.scrollTop).toBe(0);
      await flush(() => run(() => handle.jumpTo(1)));
      expect(scroller.scrollTop).toBe(20);
      await flush(() => run(() => handle.jumpTo(1, { topLine: 1 })));
      expect(scroller.scrollTop).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });

  it("（US-024）Mermaid の図の中のコード行へ移ると、図が画面内に収まるまで最小限だけスクロールし、図の高さを超えて寄せない", async () => {
    const { view, handle, container } = mountHtml(
      message(["前", "", "```mermaid", "graph TD", "A-->B", "```", "", "後"], 1),
      { renderer: diagrams },
    );
    await waitFor(() => expect(container.querySelector(".md-mermaid-button")).not.toBeNull());
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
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
        if (this === scroller) return rect(0, 200);
        const live = scroller.scrollTop;
        if (this.classList.contains("md-mermaid-frame")) return rect(150 - live, 60);
        if (this.hasAttribute("data-source-line")) {
          const line = Number(this.dataset.sourceLine);
          return rect(line * 20 - live, 20);
        }
        if (this.matches(".cm-md-group") || this.hasAttribute("data-markdown-reader"))
          return rect(-live, 600);
        return rect(0, 0);
      });
    view.focus();
    try {
      run(() => handle.jumpTo(0));
      expect(scroller.scrollTop).toBe(0);
      await flush(() => run(() => handle.jumpTo(4)));
      expect(scroller.scrollTop).toBe(10);
      await flush(() => run(() => handle.jumpTo(4, { topLine: 4 })));
      expect(scroller.scrollTop).toBe(150);
    } finally {
      spy.mockRestore();
    }
  });

  it("（US-077）閉じた折りたたみの中の画像は Enter で開く画像のモーダルの並びに含めない", () => {
    const controller = new BufferController();
    const openModal = vi.spyOn(controller, "openImageModal").mockImplementation(() => {});
    const open = "https://e.com/open.png";
    const closed = "https://e.com/closed.png";
    const lines = message(
      [
        `![開いた](<${open}>)`,
        "",
        "<details>",
        "<summary>閉じた</summary>",
        "",
        `![隠れた](<${closed}>)`,
        "</details>",
      ],
      1,
    );
    const { view, handle, container } = mountHtml(lines, { controller });
    view.focus();
    expect(container.querySelectorAll("[data-md-image-button]")).toHaveLength(1);
    run(() => handle.jumpTo(0, { column: lines[0]!.text.indexOf("![開いた]") }));
    move(view, "Enter");
    expect(openModal.mock.calls).toEqual([[[open], 0]]);
  });

  it("（US-077）あなたの送信済み回答の直接 URL には下線を引き go で開き、Markdown 記法は装飾しない", () => {
    const openLink = vi.fn();
    const controller = new BufferController({ openLink });
    const url = "https://example.com/answer";
    const answer = `Q1: 回答 ${url}。 [参照](${url}) **太字**`;
    const { view, handle, container } = mountHtml(
      [{ kind: "speaker", text: "あなた", seq: 1 }, text(answer, { seq: 1, seqLine: 0 })],
      { controller, viewName: "conversation" },
    );
    view.focus();
    expect(
      Array.from(container.querySelectorAll(".md-link"), (element) => element.textContent),
    ).toEqual([url]);
    expect(container.querySelector("strong")).toBeNull();
    expect(container.textContent).toContain(`[参照](${url}) **太字**`);
    run(() => handle.jumpTo(1, { column: answer.indexOf("https://") }));
    move(view, "g", "o");
    expect(openLink.mock.calls).toEqual([[url]]);
  });

  it("（US-024）PC のバッファで強調の記号は見えている文字として 1 文字ずつ止まり、囲まれた文字にだけ太字を当てる", () => {
    const { view, handle, container } = mountHtml(message(["前の**太字**です"], 1));
    view.focus();
    run(() => handle.jumpTo(0, { column: 1 }));
    const overlay = () => view.contentDOM.querySelector<HTMLElement>(".md-cursor-overlay");
    move(view, "l");
    expect(view.state.selection.main.head - view.state.doc.line(1).from).toBe(2);
    expect(overlay()?.dataset.char).toBe("*");
    move(view, "l");
    expect(view.state.selection.main.head - view.state.doc.line(1).from).toBe(3);
    expect(overlay()?.dataset.char).toBe("*");
    move(view, "l");
    expect(view.state.selection.main.head - view.state.doc.line(1).from).toBe(4);
    expect(overlay()?.dataset.char).toBe("太");
    expect(container.querySelector("strong")?.textContent).toBe("太字");
    expect(container.textContent).toContain("前の**太字**です");
  });

  it("（US-024）Markdown でない行でも h と l で文字ごとに移り、ツールの行と送った回答の行に文字の大きさのカーソル枠を出す", () => {
    const { view, handle } = mountHtml([
      { kind: "speaker", text: "AI", seq: 1 },
      { kind: "tool", text: "  ⎿  結果 abc", seq: 1 },
      { kind: "speaker", text: "あなた", seq: 2 },
      text("Q1: 回答 xyz", { seq: 2, seqLine: 0 }),
    ]);
    view.focus();
    const overlay = () => view.contentDOM.querySelector<HTMLElement>(".md-cursor-overlay");
    const column = () => {
      const head = view.state.selection.main.head;
      return head - view.state.doc.lineAt(head).from;
    };
    run(() => handle.jumpTo(1, { column: 0 }));
    expect(overlay()?.dataset.char).toBe(" ");
    move(view, "l", "l");
    expect(column()).toBe(2);
    expect(overlay()?.dataset.char).toBe("⎿");
    move(view, "l");
    expect(column()).toBe(3);
    expect(overlay()?.dataset.char).toBe(" ");
    move(view, "l", "l");
    expect(column()).toBe(5);
    expect(overlay()?.dataset.char).toBe("結");
    expect(overlay()?.style.width).toBe("8px");
    run(() => handle.jumpTo(3, { column: 0 }));
    expect(overlay()?.dataset.char).toBe("Q");
    move(view, "l");
    expect(column()).toBe(1);
    expect(overlay()?.dataset.char).toBe("1");
    expect(overlay()?.style.width).toBe("8px");
  });

  it("末尾がコードの閉じの囲みの行で終わる書きかけでも、最後に置けるコードの行で追従し、次の追記にも追う", async () => {
    const { view, handle } = mountHtml([text("前")], { followTail: true });
    const cursorLine = () => view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    await flush(() => handle.setTail("reply", message(["```", "const a = 1;", "```"], 2)));
    expect(cursorLine()).toBe(2);
    expect(isTailFollowing(view.state, false, true)).toBe(true);
    await flush(() => handle.setTail("reply", message(["```", "const a = 1;", "```", "次"], 2)));
    expect(cursorLine()).toBe(4);
    expect(isTailFollowing(view.state, false, true)).toBe(true);
  });

  it("あなたの帯のコードブロックはフォーカスが無いときカーソル行の背景を消し、選択した画像は枠で選択色を示す", () => {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/front/styles/html-buffer.css", "utf8");
    document.head.append(style);
    const host = document.createElement("div");
    host.innerHTML =
      '<div class="html-buffer-content">' +
      '<div class="cm-md-group cm-band-you"><div class="markdown-body"><pre data-active-pre="true">x</pre></div></div>' +
      '<div class="cm-md-group"><div class="markdown-body"><pre data-active-pre="true">y</pre></div></div>' +
      '<button class="md-image-button md-selected"><img src="x" /></button>' +
      '<button class="md-image-button"><img src="y" /></button>' +
      "</div>";
    document.body.append(host);
    try {
      const pres = host.querySelectorAll("pre");
      expect(getComputedStyle(pres[0]!).getPropertyValue("--md-pre-active-bg").trim()).toBe(
        "transparent",
      );
      expect(getComputedStyle(pres[1]!).getPropertyValue("--md-pre-active-bg").trim()).toBe(
        "transparent",
      );
      const selected = host.querySelector<HTMLElement>(".md-image-button.md-selected")!;
      expect(getComputedStyle(selected).outline).toContain("2px solid");
      expect(
        getComputedStyle(host.querySelector<HTMLElement>(".md-image-button:not(.md-selected)")!)
          .outline,
      ).toBe("");
    } finally {
      host.remove();
      style.remove();
    }
  });

  it("$ のあとに j を押すと、次の行の最後の見えている文字へ移る", () => {
    const { view, handle } = mountHtml(message(["ab", "abcdefghij"], 1));
    view.focus();
    run(() => handle.jumpTo(0));
    move(view, "$", "j");
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    expect({ line: line.number - 1, ch: head - line.from }).toEqual({ line: 1, ch: 9 });
  });

  it("HTML バッファで y j を押すと、原文の 2 行を写す", async () => {
    const write = vi.fn(async (_text: string) => {});
    const { view, handle } = mountHtml(message(["abc", "def"], 1), { clipboard: { write } });
    view.focus();
    run(() => handle.jumpTo(0, { column: 1 }));
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "y" });
      fireEvent.keyDown(view.contentDOM, { key: "j" });
      await Promise.resolve();
    });
    expect(write.mock.calls).toEqual([["abc\ndef\n"]]);
  });

  it("メニューの並びを抜けて置けない行を飛ばしても、次の行で元の横の位置を保つ", () => {
    const { view, handle } = mountHtml([
      { kind: "menu", text: "1  左のボタン", cols: ["1", "左のボタン"] },
      { kind: "menu", text: "2  右のボタン", cols: ["2", "右のボタン"] },
      { kind: "separator", text: "──" },
      text("abcdefghij"),
    ]);
    const coords = vi
      .spyOn(view, "coordsAtPos")
      .mockReturnValue({ left: 100, right: 110, top: 0, bottom: 10 });
    try {
      view.focus();
      run(() => handle.jumpTo(0, { column: 3 }));
      move(view, "j");
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      expect({ line: line.number - 1, ch: head - line.from }).toEqual({ line: 3, ch: 3 });
    } finally {
      coords.mockRestore();
    }
  });

  it("メニューの並びへ上の行から入るときは、移る前の横の位置に近いボタンへ移る", () => {
    const { view, handle } = mountHtml([
      text("abcdefghij"),
      { kind: "menu", text: "1  左のボタン", cols: ["1", "左のボタン"] },
      { kind: "menu", text: "2  右のボタン", cols: ["2", "右のボタン"] },
      text("klmnopqrst"),
    ]);
    const coords = vi
      .spyOn(view, "coordsAtPos")
      .mockReturnValue({ left: 110, right: 120, top: 0, bottom: 10 });
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (!this.classList.contains("cm-menu-button")) return new DOMRect(0, 0, 0, 0);
      const line = Number((this as HTMLElement).dataset.menuLine);
      return line === 1 ? new DOMRect(0, 0, 80, 20) : new DOMRect(100, 0, 80, 20);
    });
    try {
      view.focus();
      run(() => handle.jumpTo(0, { column: 3 }));
      move(view, "j");
      const head = view.state.selection.main.head;
      expect(view.state.doc.lineAt(head).number - 1).toBe(2);
    } finally {
      coords.mockRestore();
      rects.mockRestore();
    }
  });

  it("画像の並びに入るときに近い画像へ移しても、次の j で元の横の位置を保つ", async () => {
    const images: (LineInfo & { image: { url: string; alt: string } })[] = [
      { kind: "image", text: "画像 1 / 2", seq: 1, image: { url: "/a.png", alt: "画像 1 / 2" } },
      { kind: "image", text: "画像 2 / 2", seq: 1, image: { url: "/b.png", alt: "画像 2 / 2" } },
    ];
    const { view, handle } = mountHtml([text("abcdefghij"), ...images, text("klmnopqrst")]);
    const coords = vi
      .spyOn(view, "coordsAtPos")
      .mockReturnValue({ left: 110, right: 120, top: 0, bottom: 10 });
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const alt = this.querySelector("img")?.getAttribute("alt");
      if (alt === "画像 1 / 2") return new DOMRect(0, 0, 40, 20);
      if (alt === "画像 2 / 2") return new DOMRect(100, 0, 40, 20);
      return new DOMRect(0, 0, 0, 0);
    });
    try {
      view.focus();
      run(() => handle.jumpTo(0, { column: 3 }));
      move(view, "j");
      await flush(() => {});
      const entered = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
      move(view, "j");
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      expect({
        entered,
        line: line.number - 1,
        ch: head - line.from,
      }).toEqual({ entered: 2, line: 3, ch: 3 });
    } finally {
      coords.mockRestore();
      rects.mockRestore();
    }
  });
});
