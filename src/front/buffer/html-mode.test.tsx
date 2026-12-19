import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getCM } from "@replit/codemirror-vim";
import type { EditorView } from "@codemirror/view";
import { Buffer, type BufferHandle, type BufferProps } from "./Buffer";
import type { ConversationSession } from "../lib/conversation/session";
import type { WorkingTarget } from "../lib/conversation/work-monitor";
import { BufferController, BufferControllerContext } from "./controller";
import type { HtmlView } from "./html-view";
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
    root.querySelectorAll(".cm-buffer-visual-selection"),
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
  } = {},
) {
  const holder: { handle: BufferHandle | null } = { handle: null };
  const { container, unmount } = render(
    <DiagramRenderer value={props.renderer ?? diagrams}>
      <Buffer
        side="main"
        lines={lines}
        html={{ variant: "comment" }}
        followTail={props.followTail}
        scrollPastEnd={props.scrollPastEnd}
        working={props.working}
        onReady={(handle) => {
          holder.handle = handle;
        }}
      />
    </DiagramRenderer>,
  );
  const view = lineView(container);
  if (holder.handle === null) throw new Error("操作が受け取れていない");
  return { view, handle: holder.handle, container, unmount };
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

  it("書きかけに新しい行が追記されても行選択を保ち、選んだ原文の行を出す", async () => {
    const { view, handle } = mountHtml([text("前", { markdown: true, seq: 0 })]);
    await flush(() => handle.setTail("reply", message(["一行目", "二行目", "三行目", "四行目"])));
    run(() => handle.jumpTo(1));
    view.focus();
    move(view, "V", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("一行目\n二行目");
    await flush(() =>
      handle.setTail("reply", message(["一行目", "二行目", "三行目", "四行目", "追記"])),
    );
    expect(cm.getSelection()).toBe("一行目\n二行目");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(2);
  });

  it("別の発言が追記されても選んだ行の原文を保つ", async () => {
    const { view, handle } = mountHtml(message(["一行目", "二行目", "三行目"], 1));
    view.focus();
    run(() => handle.jumpTo(0));
    move(view, "V", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("一行目\n二行目");
    await flush(() => handle.append(message(["追記された発言"], 2)));
    expect(cm.getSelection()).toBe("一行目\n二行目");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(2);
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

  it("リンクを含む行をドラッグすると、押している間は整えたままで、離すと元の記法の行で元の範囲を選ぶ", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { view } = mountHtml([
      message(["前 &amp; 後 [案内](https://example.com/guide) です"], 1)[0]!,
    ]);
    view.focus();
    const link = view.contentDOM.querySelector<HTMLElement>("[data-md-link]")!;
    expect(link.textContent).toBe("案内");
    expect(view.contentDOM.textContent).toContain("前 & 後");

    act(() => {
      fireEvent.mouseDown(link, { button: 0, detail: 1 });
      fireEvent.pointerDown(link, { button: 0, pointerId: 1 });
    });
    const linkText = textNodeIn(link, "案内");
    const start = linkText.data.indexOf("案内");
    const range = document.createRange();
    range.setStart(linkText, start);
    range.setEnd(linkText, start + 2);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();

    act(() => {
      fireEvent.mouseUp(link, { button: 0, detail: 1 });
    });
    const raw = view.contentDOM.querySelector(".cm-md-raw")!;
    expect(raw.textContent).toContain("[案内](https://example.com/guide)");
    const main = view.state.selection.main;
    expect(view.state.sliceDoc(main.from, main.to)).toBe("案内");
    const line = view.state.doc.lineAt(main.from);
    expect(line.text.slice(main.from - line.from)).toBe("案内](https://example.com/guide) です");
    act(() => {
      fireEvent.pointerUp(link, { button: 0, pointerId: 1 });
      fireEvent.click(link, { button: 0, detail: 1 });
    });
    expect(open).not.toHaveBeenCalled();
    move(view, "Escape");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(view.contentDOM.querySelector("[data-md-link]")?.textContent).toBe("案内");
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

  it("画面外の文字を検索すると、その行へ移り、選択すると原文の行を出す", async () => {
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
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain(
      "遠くの目印がある行",
    );
    move(view, "Escape");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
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

  it("折りたたみをまたぐ範囲を選択しても、タグを出さず選んだ行だけを原文で出す", () => {
    const { view, handle } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    view.focus();
    run(() => handle.jumpTo(3));
    move(view, "V", "j");
    const raw = Array.from(view.contentDOM.querySelectorAll(".cm-md-raw"));
    expect(raw.map((element) => element.textContent)).toEqual(["中身", "後"]);
    expect(view.contentDOM.querySelector("button[data-md-fold]")?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).not.toContain("<details");
    expect(view.contentDOM.textContent).not.toContain("<summary");
    expect(view.contentDOM.textContent).not.toContain("</details");
    move(view, "Escape");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
    expect(view.contentDOM.querySelector("button[data-md-fold]")?.textContent).toContain("結果");
    expect(view.contentDOM.textContent).toContain("中身");
  });

  it("折りたたみを含む本文でも、選んだ行だけを原文で出し、解除すると整形と折りたたみに戻る", () => {
    const { view, handle } = mountHtml(
      message(["前", "<details open>", "<summary>結果</summary>", "中身", "</details>", "後"], 1),
    );
    view.focus();
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
    run(() => handle.jumpTo(3));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain("中身");
    expect(view.contentDOM.querySelector("button[data-md-fold]")).not.toBeNull();
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    move(view, "Escape");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
    expect(view.contentDOM.querySelector("button[data-md-fold]")).not.toBeNull();
  });

  it("長い本文の行を選択しても、選んだ行だけを原文にし、残りの範囲は仮想化したままにする", async () => {
    const lines = Array.from({ length: 240 }, (_, index) => `行 ${index + 1}`);
    const { view, handle } = mountHtml(message(lines, 2));
    view.focus();
    await flush(() => run(() => handle.jumpTo(0)));
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    expect(view.contentDOM.textContent).not.toContain("行 240");
    run(() => handle.jumpTo(0));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain("行 1");
    expect(view.contentDOM.querySelectorAll("[data-chunk]").length).toBeGreaterThan(0);
    move(view, "Escape");
    expect(view.contentDOM.querySelectorAll(".cm-md-raw")).toHaveLength(0);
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

  it("PC のバッファで Mermaid の図を 1 回クリックすると、モーダルを開かずに閉じのフェンスの行へカーソルを移す", async () => {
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
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("```");
    expect(view.state.doc.lineAt(view.state.selection.main.head).number - 1).toBe(5);
  });

  it("表の行を選ぶと、表示しない余分なセルを含む原文を読め、解除すると表に戻る", () => {
    const { view, handle } = mountHtml(
      message(["前", "", "| 名前 | 数 |", "| --- | --- |", "| 在庫 | 1 | 余り |"], 1),
    );
    view.focus();
    expect(view.contentDOM.textContent).not.toContain("余り");
    run(() => handle.jumpTo(4));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain(
      "| 在庫 | 1 | 余り |",
    );
    move(view, "Escape");
    expect(view.contentDOM.querySelector(".cm-md-raw")).toBeNull();
    expect(view.contentDOM.querySelector("table")).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain("余り");
  });

  it("画像と図を含む行を選ぶと元の記法を読み、解除すると元の位置に画像と図が戻る", async () => {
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
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain(
      "![図](https://example.com/a.png)",
    );
    move(view, "Escape");
    expect(container.querySelector("[data-md-image-button] img")?.getAttribute("src")).toBe(
      "https://example.com/a.png",
    );

    run(() => handle.jumpTo(6));
    move(view, "V");
    expect(view.contentDOM.querySelector(".cm-md-raw")?.textContent).toContain("A-->B");
    expect(container.querySelector(".md-mermaid img")).toBeNull();
    move(view, "Escape");
    await waitFor(() => expect(container.querySelector(".md-mermaid img")).not.toBeNull());
  });
});
