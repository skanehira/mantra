import { conversationDisplay } from "../pages/conversation/tool-images";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { act, fireEvent, render } from "@testing-library/react";
import { ChangeSet, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getCM, Vim } from "@replit/codemirror-vim";
import { Buffer, type BufferHandle, type BufferProps } from "./Buffer";
import { bufferField } from "./state";
import {
  ADD_STRONG,
  BAR_CURSOR,
  CONCEALED_CURSOR,
  CURSOR_LETTER,
  DEL_STRONG,
  MARK_CURSOR,
  SEARCH_HIGHLIGHT,
} from "./theme";
import { MARK_CURSOR_CLASS } from "../lib/files/markdown-blocks";
import { mermaidRenderer } from "../lib/files/markdown-mermaid";
import { fullMotion } from "../components/working-line";
import type { ConversationSession } from "../lib/conversation/session";
import { workingSource } from "../lib/conversation/work-monitor";
import type { ColumnDef, LineInfo, QuoteCardPart } from "./line";

function text(value: string, extra: Partial<LineInfo> = {}): LineInfo {
  return { kind: "text", text: value, ...extra };
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

type Mounted = { handle: BufferHandle; view: EditorView };

function mount(props: Partial<BufferProps> & { lines: LineInfo[] }): Mounted {
  const holder: { handle: BufferHandle | null } = { handle: null };
  const { container } = render(
    <Buffer
      side="main"
      {...props}
      onReady={(value) => {
        holder.handle = value;
      }}
    />,
  );
  const editor = container.querySelector<HTMLElement>(".cm-editor");
  if (editor === null) throw new Error("エディターが描画されていない");
  const view = EditorView.findFromDOM(editor);
  if (view === null) throw new Error("EditorView が見つからない");
  if (holder.handle === null) throw new Error("操作が受け取れていない");
  return { handle: holder.handle, view };
}

function decorations(state: EditorState): { from: number; to: number; class: string }[] {
  const found: { from: number; to: number; class: string }[] = [];
  const cursor = state.field(bufferField).decorations.iter();
  while (cursor.value !== null) {
    found.push({ from: cursor.from, to: cursor.to, class: cursor.value.spec.class ?? "" });
    cursor.next();
  }
  return found;
}

function lineClasses(state: EditorState, index: number): string[] {
  const from = state.doc.line(index + 1).from;
  return decorations(state)
    .filter((item) => item.from === from && item.to === from)
    .flatMap((item) => item.class.split(" "))
    .filter((name) => name !== "");
}

function cursorLine(view: EditorView): number {
  return view.state.doc.lineAt(view.state.selection.main.head).number - 1;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("回数の入力・ビジュアルモード・検索の入力の途中で追記しても、カーソルとその状態が保たれる", () => {
  it("行の書き換えの直後のジャンプは、新しい行の末尾へ移る", () => {
    const { handle, view } = mount({ lines: [text("読み込み中")] });
    handle.replaceAll([text("最初"), text("途中"), text("末尾")]);
    handle.jumpTo(Number.MAX_SAFE_INTEGER);
    expect(view.state.doc.toString()).toBe("最初\n途中\n末尾");
    expect(cursorLine(view)).toBe(2);
  });
  it("回数を打ちかけのまま追記しても、カーソルと回数が残る", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "3" });
    expect(getCM(view)?.state.vim?.status).toBe("3");
    const head = view.state.selection.main.head;

    handle.append([text("追記")]);
    await nextFrame();

    expect(getCM(view)?.state.vim?.status).toBe("3");
    expect(view.state.selection.main.head).toBe(head);
    expect(view.state.doc.line(view.state.doc.lines).text).toBe("追記");
  });

  it("ビジュアルモードのまま追記しても、選んだ範囲が残る", async () => {
    const { handle, view } = mount({
      lines: [text("あいうえお"), text("かきくけこ")],
      followTail: true,
    });
    handle.jumpTo(1);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "v" });
    fireEvent.keyDown(view.contentDOM, { key: "w" });
    const selection = view.state.selection;
    expect(getCM(view)?.state.vim?.visualMode).toBe(true);
    expect(selection.main.empty).toBe(false);

    handle.append([text("追記")]);
    await nextFrame();

    expect(getCM(view)?.state.vim?.visualMode).toBe(true);
    expect(view.state.selection.main.anchor).toBe(selection.main.anchor);
    expect(view.state.selection.main.head).toBe(selection.main.head);
  });

  it("Ctrl+v の矩形で回数を打ちかけのまま追記しても、矩形と回数が残る", async () => {
    const { handle, view } = mount({
      lines: [text("あいうえお"), text("かきくけこ")],
      followTail: true,
    });
    handle.jumpTo(0);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true });
    for (const key of ["G", "l", "3"]) fireEvent.keyDown(view.contentDOM, { key });
    const ranges = view.state.selection.ranges;
    expect(ranges).toHaveLength(2);

    handle.append([text("追記")]);
    await nextFrame();

    expect(getCM(view)?.state.vim?.status).toBe("3");
    expect(view.state.selection.ranges).toEqual(ranges);
  });

  it("Ctrl+v の矩形のまま行が全部置き換わっても、表示をカーソルへ寄せず、続く移動では寄せて矩形も残す", async () => {
    const lines = [text("あいうえお"), text("かきくけこ")];
    const { handle, view } = mount({ lines });
    handle.jumpTo(0);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "v", ctrlKey: true });
    for (const key of ["G", "l"]) fireEvent.keyDown(view.contentDOM, { key });
    const update = vi.spyOn(view, "update");
    const scrolls = () => {
      const count = update.mock.calls
        .flatMap(([transactions]) => transactions)
        .filter((transaction) => transaction.scrollIntoView).length;
      update.mockClear();
      return count;
    };

    handle.replaceAll(lines);
    await nextFrame();
    const byReplace = scrolls();
    fireEvent.keyDown(view.contentDOM, { key: "h" });
    const byMove = scrolls();

    expect({ byReplace, byMove }).toEqual({ byReplace: 0, byMove: 1 });
    expect(view.state.selection.ranges).toHaveLength(2);
  });

  it("検索の入力をしている途中に追記しても、検索の語とカーソルが残る", async () => {
    const { handle, view } = mount({
      lines: [text("テストの行"), text("ほかの行")],
      followTail: true,
    });
    handle.jumpTo(1);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "/" });
    const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input");
    if (input === null) throw new Error("検索の入力欄が開いていない");
    input.value = "テスト";
    fireEvent.keyUp(input, { key: "ト" });
    expect(getCM(view)?.state.vim?.status).toBe("/");
    const head = view.state.selection.main.head;

    handle.append([text("追記")]);
    await nextFrame();

    expect(getCM(view)?.state.vim?.status).toBe("/");
    expect(view.dom.querySelector(".cm-vim-panel input")).toBe(input);
    expect(input.value).toBe("テスト");
    expect(view.state.selection.main.head).toBe(head);
  });
});

describe("読み取り専用のバッファ", () => {
  it("編集のキーを押しても文字は変わらない", () => {
    const { view } = mount({ lines: [text("そのまま"), text("残る")] });
    view.focus();
    const before = view.state.doc.toString();

    for (const key of ["x", "d", "d", "i", "o", "p"]) {
      fireEvent.keyDown(view.contentDOM, { key });
    }

    expect(view.state.doc.toString()).toBe(before);
  });
});

describe("途中の行の書き換え", () => {
  it("範囲の中のカーソルは同じ行番号に残る", async () => {
    const lines = Array.from({ length: 8 }, (_, index) => text(`行${index}`));
    const { handle, view } = mount({ lines });
    handle.jumpTo(5);

    handle.replace(4, 7, [text("差し替え1"), text("差し替え2")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(5);
  });

  it("範囲の新しい最後の行までに詰める", async () => {
    const lines = Array.from({ length: 8 }, (_, index) => text(`行${index}`));
    const { handle, view } = mount({ lines });
    handle.jumpTo(6);

    handle.replace(4, 7, [text("差し替え")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(4);
  });

  it("範囲の後のカーソルは変更に合わせて動く", async () => {
    const lines = Array.from({ length: 8 }, (_, index) => text(`行${index}`));
    const { handle, view } = mount({ lines });
    handle.jumpTo(7);

    handle.replace(4, 6, [text("差し替え")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(6);
    expect(view.state.doc.line(7).text).toBe("行7");
  });
});

describe("並べ替え", () => {
  it("同じ識別子の行へ移る", async () => {
    const lines = [text("A", { id: "a" }), text("B", { id: "b" }), text("C", { id: "c" })];
    const { handle, view } = mount({ lines });
    handle.jumpTo(1);

    handle.replaceAll([text("B", { id: "b" }), text("C", { id: "c" }), text("A", { id: "a" })]);
    await nextFrame();

    expect(cursorLine(view)).toBe(0);
    expect(view.state.doc.line(1).text).toBe("B");
  });

  it("同じ識別子が無ければ同じ行番号に詰めて置く", async () => {
    const lines = [text("A", { id: "a" }), text("B", { id: "b" }), text("C", { id: "c" })];
    const { handle, view } = mount({ lines });
    handle.jumpTo(2);

    handle.replaceAll([text("X"), text("Y")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(1);
  });
});

describe("全体の置き換えの文字の変更", () => {
  it("番号の変わらないメニューの行は変更に含めず、書き換えた行と足した行を別の変更にする", async () => {
    const menu: LineInfo = { kind: "menu", text: "開く  ファイルを開く" };
    const { handle, view } = mount({ lines: [text("見出し"), menu, text("本文"), text("末尾")] });
    const dispatch = vi.spyOn(view, "dispatch");

    handle.replaceAll([
      text("見出し"),
      menu,
      text("本文改"),
      text("追記1"),
      text("追記2"),
      text("末尾"),
    ]);
    await nextFrame();

    const changes = dispatch.mock.calls.flatMap(([spec]) => {
      if (!("changes" in spec) || !(spec.changes instanceof ChangeSet)) return [];
      const found: { from: number; to: number; insert: string }[] = [];
      spec.changes.iterChanges((from, to, _fromB, _toB, inserted) =>
        found.push({ from, to, insert: inserted.toString() }),
      );
      return found;
    });
    expect(changes).toEqual([
      { from: 19, to: 21, insert: "本文改" },
      { from: 22, to: 22, insert: "追記1\n追記2\n" },
    ]);
    expect(view.state.doc.toString()).toBe(
      "見出し\n1  開く  ファイルを開く\n本文改\n追記1\n追記2\n末尾",
    );
  });
});

describe("末尾について行く", () => {
  it("最後の行にいるときだけ、追記で新しい最後の行へ移る", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);

    handle.append([text("追記1"), text("追記2")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(3);
  });

  it("最後の行にいないときは動かない", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(0);
    const head = view.state.selection.main.head;

    handle.append([text("追記")]);
    await nextFrame();

    expect(view.state.selection.main.head).toBe(head);
  });

  it("ビジュアルモードのあいだは、末尾について行かない", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "v" });
    expect(getCM(view)?.state.vim?.visualMode).toBe(true);
    const head = view.state.selection.main.head;

    handle.append([text("追記")]);
    await nextFrame();

    expect(view.state.selection.main.head).toBe(head);
  });

  it("末尾について行く指定が無ければ動かない", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")] });
    handle.jumpTo(1);
    const head = view.state.selection.main.head;

    handle.append([text("追記")]);
    await nextFrame();

    expect(view.state.selection.main.head).toBe(head);
  });
});

describe("末尾について行く判定と画面の見え方", () => {
  type LineBox = { top: number; bottom: number };
  function mockScroll(
    scroller: () => { top?: number; height: number; width?: number },
    lines: (element: Element) => LineBox | undefined,
  ) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("cm-scroller")) {
        const { top = 0, height, width = 400 } = scroller();
        return new DOMRect(0, top, width, height);
      }
      const box = lines(this);
      return box ? new DOMRect(0, box.top, 0, box.bottom - box.top) : new DOMRect(0, 0, 0, 0);
    });
  }
  const byText = (boxes: Record<string, LineBox>) => (element: Element) =>
    element.classList.contains("cm-line") ? boxes[element.textContent ?? ""] : undefined;
  const cursorText = (view: EditorView) =>
    view.state.doc.lineAt(view.state.selection.main.head).text;

  it.each([
    ["追記", "append"],
    ["末尾の区画の書き換え", "setTail"],
  ] as const)(
    "%sで最後に置ける行が見えているときは、カーソルを新しい末尾へ移し、表示を末尾へ合わせる",
    async (_label, kind) => {
      mockScroll(
        () => ({ height: 400 }),
        byText({ 二: { top: 376, bottom: 400 }, 三: { top: 396, bottom: 420 } }),
      );
      const { handle, view } = mount({ lines: [text("二")], followTail: true });

      if (kind === "append") handle.append([text("三")]);
      else handle.setTail("reply", [text("三")]);
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "三",
        scrollTop: 20,
      });
    },
  );

  it.each([
    ["追記", "append"],
    ["末尾の区画の書き換え", "setTail"],
  ] as const)(
    "%sで最後に置ける行が見えていないときは、カーソルだけが新しい末尾へ移り、表示は動かない",
    async (_label, kind) => {
      mockScroll(
        () => ({ height: 400 }),
        byText({ 二: { top: 800, bottom: 824 }, 三: { top: 824, bottom: 848 } }),
      );
      const { handle, view } = mount({ lines: [text("二")], followTail: true });

      if (kind === "append") handle.append([text("三")]);
      else handle.setTail("reply", [text("三")]);
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "三",
        scrollTop: 0,
      });
    },
  );

  it("全体を置き換える前に最後に置ける行が見えているときは、カーソルを新しい末尾の行へ移し、表示を末尾へ合わせる", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({ 二: { top: 376, bottom: 400 }, 三: { top: 396, bottom: 420 } }),
    );
    const { handle, view } = mount({ lines: [text("二")], followTail: true });

    handle.replaceAll([text("一"), text("二"), text("三")], { followTail: true });
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "三",
      scrollTop: 20,
    });
  });

  it("全体を置き換える前に最後に置ける行が見えていないときは、カーソルだけが新しい末尾の行へ移り、表示は動かない", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({ 二: { top: 800, bottom: 824 }, 三: { top: 824, bottom: 848 } }),
    );
    const { handle, view } = mount({ lines: [text("二")], followTail: true });

    handle.replaceAll([text("一"), text("二"), text("三")], { followTail: true });
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "三",
      scrollTop: 0,
    });
  });

  it("全体を置き換えるときにカーソルが最後に置ける行にないときは、同じ id の行へ移り、表示は動かない", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({ B: { top: 376, bottom: 400 }, C: { top: 396, bottom: 420 } }),
    );
    const { handle, view } = mount({
      lines: [text("A", { id: "a" }), text("B", { id: "b" })],
      followTail: true,
    });
    handle.jumpTo(0);

    handle.replaceAll([text("A", { id: "a" }), text("B", { id: "b" }), text("C", { id: "c" })], {
      followTail: true,
    });
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "A",
      scrollTop: 0,
    });
  });

  it.each([
    ["消す", "setTail"],
    ["本文へ移す", "append"],
  ] as const)(
    "末尾の質問の区画の行を%s書き換えで、カーソルがその区画の行にあり最後に置ける行が見えているときは、カーソルを新しい最後に置ける行へ移し表示を末尾へ合わせる",
    async (_label, kind) => {
      mockScroll(
        () => ({ height: 400 }),
        byText({
          一: { top: 0, bottom: 24 },
          二: { top: 24, bottom: 48 },
          質問: { top: 48, bottom: 72 },
          選択肢1: { top: 72, bottom: 96 },
          選択肢2: { top: 96, bottom: 120 },
          届く前A: { top: 120, bottom: 144 },
          届く前B: { top: 396, bottom: 420 },
          三: { top: 144, bottom: 168 },
        }),
      );
      const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
      handle.setTail("question", [text("質問"), text("選択肢1"), text("選択肢2")]);
      handle.setTail("queue", [text("届く前A"), text("届く前B")]);
      await nextFrame();
      handle.jumpTo(3);

      if (kind === "append") handle.append([text("三")], ["question"]);
      else handle.setTail("question", []);
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "届く前B",
        scrollTop: 20,
      });
    },
  );

  it("末尾の質問の区画の行を消す書き換えで最後に置ける行が見えていないときは、カーソルだけを新しい最後に置ける行へ移し表示は動かさない", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({
        一: { top: 0, bottom: 24 },
        二: { top: 24, bottom: 48 },
        質問: { top: 48, bottom: 72 },
        選択肢1: { top: 72, bottom: 96 },
        選択肢2: { top: 96, bottom: 120 },
        届く前A: { top: 120, bottom: 144 },
        届く前B: { top: 800, bottom: 824 },
      }),
    );
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.setTail("question", [text("質問"), text("選択肢1"), text("選択肢2")]);
    handle.setTail("queue", [text("届く前A"), text("届く前B")]);
    await nextFrame();
    handle.jumpTo(3);

    handle.setTail("question", []);
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "届く前B",
      scrollTop: 0,
    });
  });

  it("末尾の質問の区画の行を本文へ移す書き換えでカーソルがその区画の行にないときは、カーソルも表示も動かさない", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({
        一: { top: 0, bottom: 24 },
        二: { top: 24, bottom: 48 },
        質問: { top: 48, bottom: 72 },
        選択肢1: { top: 72, bottom: 96 },
        選択肢2: { top: 96, bottom: 120 },
        届く前A: { top: 120, bottom: 144 },
        届く前B: { top: 396, bottom: 420 },
        三: { top: 144, bottom: 168 },
      }),
    );
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.setTail("question", [text("質問"), text("選択肢1"), text("選択肢2")]);
    handle.setTail("queue", [text("届く前A"), text("届く前B")]);
    await nextFrame();
    handle.jumpTo(0);

    handle.append([text("三")], ["question"]);
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "一",
      scrollTop: 0,
    });
  });

  it("同じ描画でまとめた操作のあとに質問の区画へ別の行が入るときも、カーソルは新しい最後に置ける行へ移る", async () => {
    mockScroll(
      () => ({ height: 400 }),
      byText({
        一: { top: 0, bottom: 24 },
        二: { top: 24, bottom: 48 },
        質問1: { top: 48, bottom: 72 },
        選択肢1a: { top: 72, bottom: 96 },
        選択肢1b: { top: 800, bottom: 824 },
        質問2: { top: 824, bottom: 848 },
        選択肢2a: { top: 848, bottom: 872 },
        選択肢2b: { top: 872, bottom: 896 },
      }),
    );
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.setTail("question", [text("質問1"), text("選択肢1a"), text("選択肢1b")]);
    await nextFrame();
    handle.jumpTo(3);

    handle.setTail("question", []);
    handle.setTail("question", [text("質問2"), text("選択肢2a"), text("選択肢2b")]);
    await nextFrame();
    await nextFrame();

    expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
      cursor: "選択肢2b",
      scrollTop: 0,
    });
  });

  it.each([
    ["見えている", "合わせる", { top: 396, bottom: 420 }, 20],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "画像の読み込みで高さが変わるとき、変わる前に最後に置ける行が%sときは表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      const { handle, view } = mount({
        lines: [text("![図](/tmp/tail-row.png)", { markdown: true }), text("終わり")],
        followTail: true,
      });
      handle.jumpTo(1);
      mockScroll(() => ({ height: 400 }), byText({ 終わり: box }));
      const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-images img")!;

      fireEvent.load(image);
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "終わり",
        scrollTop,
      });
    },
  );

  it.each([
    ["見えている", "合わせる", { top: 396, bottom: 420 }, 20],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "表のセルの画像の読み込みで高さが変わるとき、変わる前に最後に置ける行が%sときは表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      const { handle, view } = mount({
        lines: [
          text("| 表 |", { markdown: true }),
          text("| --- |", { markdown: true }),
          text("| ![セル](/tmp/tail-cell.png) |", { markdown: true }),
          text("", { markdown: true }),
          text("終わり", { markdown: true }),
        ],
        followTail: true,
      });
      handle.jumpTo(4);
      mockScroll(() => ({ height: 400 }), byText({ 終わり: box }));
      const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-cell-image img")!;
      Object.defineProperty(image, "naturalWidth", { value: 1024 });
      Object.defineProperty(image, "naturalHeight", { value: 512 });

      fireEvent.load(image);
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "終わり",
        scrollTop,
      });
    },
  );

  it.each([
    ["見えている", "合わせる", { top: 396, bottom: 420 }, 20],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "Mermaid の図の描き終えで高さが変わるとき、変わる前に最後に置ける行が%sときは表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      let resolve!: (svg: string) => void;
      const svg = new Promise<string>((done) => {
        resolve = done;
      });
      const { handle, view } = mount({
        lines: ["```mermaid", "graph TD", "A-->B", "```", "終わり"].map((line) =>
          text(line, { markdown: true }),
        ),
        followTail: true,
        display: mermaidRenderer.of(() => svg),
      });
      handle.jumpTo(4);
      mockScroll(() => ({ height: 400 }), byText({ 終わり: box }));
      expect(view.dom.querySelector(".cm-mermaid")).not.toBeNull();

      await act(async () => {
        resolve("<svg></svg>");
        await svg;
      });
      await nextFrame();
      await nextFrame();

      expect({ cursor: cursorText(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "終わり",
        scrollTop,
      });
    },
  );
});

describe("印の桁と行番号", () => {
  it("主のウィンドウのファイルなどのバッファには印の桁だけが出て、行番号の桁は出ない。会話のバッファには印の桁も出ない", () => {
    const file = mount({ side: "main", lines: [text("一", { mark: "!" }), text("二")] });
    expect(
      [...file.view.dom.querySelectorAll(".cm-gutter")].map((gutter) =>
        [...gutter.classList].filter((name) => name !== "cm-gutter"),
      ),
    ).toEqual([["cm-mark-gutter"]]);
    const marks = {
      read: () => new Map([[0, "!"]]),
      subscribe: () => () => {},
    };
    const conversation = mount({
      side: "main",
      conversation: true,
      marks,
      lines: [text("一", { band: "you" }), text("二", { band: "you" })],
    });
    expect(conversation.view.dom.querySelectorAll(".cm-gutter")).toHaveLength(0);
    const marked = conversation.view.contentDOM.querySelector<HTMLElement>(".cm-line");
    expect({
      mark: marked?.classList.contains("cm-line-mark"),
      data: marked?.getAttribute("data-mark"),
    }).toEqual({ mark: true, data: "!" });
  });
});

describe("ツールの行", () => {
  it("結果の行の ⎿ だけを 1 マス幅の印で囲み、続きの行と字の頭を揃える", () => {
    const { view } = mount({
      lines: [
        { kind: "tool", text: "● Bash(rg ⎿)" },
        { kind: "tool", text: "  ⎿  一" },
        { kind: "tool", text: "     二" },
      ],
    });
    const from = view.state.doc.line(2).from;

    expect(decorations(view.state).filter((item) => item.from !== item.to)).toEqual([
      { from: from + 2, to: from + 3, class: "cm-tool-elbow" },
    ]);
  });
});

describe("出力の行の選択の地", () => {
  const outputLine: LineInfo = {
    kind: "output",
    text: "赤 暗",
    ansi: [
      { from: 0, to: 1, style: "color: rgb(165, 31, 64);" },
      { from: 2, to: 3, style: "color: rgb(255, 255, 255); background-color: rgb(26, 29, 36);" },
    ],
  };

  function accentSelectionSelectors(editor: HTMLElement): string[] {
    const selectors = new Set<string>();
    for (const style of document.querySelectorAll("style")) {
      const sheet = style.sheet;
      if (sheet === null) continue;
      for (const rule of Array.from(sheet.cssRules)) {
        const styleRule = rule as CSSStyleRule;
        if (
          typeof styleRule.selectorText !== "string" ||
          !styleRule.selectorText.includes("::selection") ||
          !styleRule.style?.getPropertyValue("background-color").includes("var(--color-accent) 15%")
        )
          continue;
        const prefix = styleRule.selectorText.match(/^\.[^\s:]+/)?.[0];
        if (prefix !== undefined && editor.classList.contains(prefix.slice(1)))
          selectors.add(styleRule.selectorText);
      }
    }
    return [...selectors];
  }

  function visualSelectionColor(line: LineInfo): string {
    let handle: BufferHandle | null = null;
    const { container } = render(
      <Buffer side="main" lines={[text("前"), line]} onReady={(value) => (handle = value)} />,
    );
    const editor = container.querySelector<HTMLElement>(".cm-editor")!;
    const view = EditorView.findFromDOM(editor)!;
    view.focus();
    handle!.jumpTo(1, { column: 0 });
    fireEvent.keyDown(view.contentDOM, { key: "v" });
    fireEvent.keyDown(view.contentDOM, { key: "l" });
    const mark = view.contentDOM.querySelector<HTMLElement>(".cm-buffer-visual-selection")!;
    return getComputedStyle(mark).backgroundColor;
  }

  it("v で選んだ選択の地は、出力の行では accent 15% の半透明で、発言の行では選択の色のままになる", () => {
    expect(visualSelectionColor(outputLine)).toBe(
      "color-mix(in srgb, var(--color-accent) 15%, transparent)",
    );
    expect(visualSelectionColor(text("本文"))).toBe("var(--color-sel)");
  });

  it("出力の行を含むバッファの選択レイヤーの地は accent 15% の半透明になる", () => {
    const { container } = render(<Buffer side="main" lines={[outputLine]} onReady={() => {}} />);
    const editor = container.querySelector<HTMLElement>(".cm-editor")!;
    const view = EditorView.findFromDOM(editor)!;
    const layer = view.scrollDOM.querySelector(".cm-selectionLayer")!;
    const background = document.createElement("div");
    background.className = "cm-selectionBackground";
    layer.append(background);

    expect(getComputedStyle(background).backgroundColor).toBe(
      "color-mix(in srgb, var(--color-accent) 15%, transparent)",
    );
  });

  it("通常選択の accent 15% は背景色を持つ出力の断片にだけ掛かり、視覚選択のあいだは掛からない", () => {
    const { container } = render(<Buffer side="main" lines={[outputLine]} onReady={() => {}} />);
    const editor = container.querySelector<HTMLElement>(".cm-editor")!;
    const view = EditorView.findFromDOM(editor)!;
    const line = view.contentDOM.querySelector<HTMLElement>(".cm-line.cm-kind-output")!;
    const spans = [...line.querySelectorAll<HTMLElement>("span")];
    const colorOnly = spans.find((span) => span.style.backgroundColor === "")!;
    const backed = spans.find((span) => span.style.backgroundColor !== "")!;
    const targets = accentSelectionSelectors(editor).map((selector) =>
      selector.replace(/\s*::selection$/, ""),
    );

    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((selector) => backed.matches(selector))).toEqual(targets);
    expect(targets.filter((selector) => colorOnly.matches(selector))).toEqual([]);
    expect(targets.filter((selector) => line.matches(selector))).toEqual([]);
    view.scrollDOM.classList.add("cm-buffer-visual-char");
    expect(targets.filter((selector) => backed.matches(selector))).toEqual([]);
  });
});

describe("発言の帯と札", () => {
  it("追記で発言が続いても、前の最終行から作り直されて途切れない", async () => {
    const you = (value: string): LineInfo => text(value, { band: "you" });
    const { handle, view } = mount({ lines: [you("一"), you("二")] });

    handle.append([you("三"), you("四")]);
    await nextFrame();

    expect(lineClasses(view.state, 0)).toContain("cm-band-you");
    expect(lineClasses(view.state, 0)).toContain("cm-band-first");
    expect(lineClasses(view.state, 1)).toContain("cm-band-you");
    expect(lineClasses(view.state, 1)).not.toContain("cm-band-first");
    expect(lineClasses(view.state, 2)).toContain("cm-band-you");
    expect(lineClasses(view.state, 3)).toContain("cm-band-you");
    expect(lineClasses(view.state, 3)).not.toContain("cm-band-first");
  });

  it.each(["separator", "heading", "section", "row", "note", "queued"] as const)(
    "%s の後の行には、前の発言の帯を付けない",
    (kind) => {
      const boundary: LineInfo = {
        kind,
        text: "境目",
        ...(kind === "heading" ? { target: { url: "/x" } } : {}),
      };
      const { view } = mount({
        lines: [text("一", { band: "you" }), boundary, text("二")],
      });

      expect(lineClasses(view.state, 0)).toContain("cm-band-you");
      expect(lineClasses(view.state, 2)).not.toContain("cm-band-you");
      expect(lineClasses(view.state, 2)).not.toContain("cm-band-ai");
    },
  );

  it("選択式の質問の文と選択肢の行は直前の発言者によらず AI の帯に置き、回答をまとめて送る行は帯の外に置く", async () => {
    const { handle, view } = mount({
      lines: [text("直して", { seq: 1, markdown: true, band: "you" })],
    });
    handle.setTail("question", [
      { kind: "ask", text: "Q1. どうする?", markdown: true, seq: 2, band: "ai" },
      {
        kind: "menu",
        text: "1.  A. はい  すぐ進める",
        plain: true,
        group: "question:0:0",
        seq: 2,
        band: "ai",
      },
      {
        kind: "menu",
        text: "2.  選択肢にない (自由に書く)  選ぶと入力欄が開く",
        plain: true,
        group: "question:0:free",
        seq: 2,
        band: "ai",
      },
      {
        kind: "menu",
        text: "3.  回答をまとめて送る (0 / 1 件)  答えていない質問が 1 件ある",
        plain: true,
        group: "send",
        seq: 2,
      },
    ]);
    await nextFrame();
    expect({
      ask: lineClasses(view.state, 1),
      choice: lineClasses(view.state, 2),
      free: lineClasses(view.state, 3),
      send: lineClasses(view.state, 4),
    }).toEqual({
      ask: expect.arrayContaining(["cm-band-ai"]),
      choice: expect.arrayContaining(["cm-band-ai"]),
      free: expect.arrayContaining(["cm-band-ai"]),
      send: expect.not.arrayContaining(["cm-band-ai"]),
    });

    for (const lineNumber of [3, 4]) {
      view.dispatch({ selection: { anchor: view.state.doc.line(lineNumber).from } });
      expect(lineClasses(view.state, lineNumber - 1)).toEqual(
        expect.arrayContaining(["cm-band-ai"]),
      );
      expect(lineClasses(view.state, lineNumber - 1)).not.toContain("cm-band-you");
    }
  });

  it("質問の選択肢の説明は名前の下の段に block で出し、最大 46rem で折り返し、選択肢の行の間と最後の下に空きを置く", async () => {
    const { handle, view } = mount({
      lines: [{ kind: "ask", text: "Q1. どうする?", markdown: true, seq: 2 }],
    });
    handle.setTail("question", [
      {
        kind: "menu",
        text: "A. はい",
        cols: ["A. はい", "1 分ごとに戻す"],
        plain: true,
        group: "question:0:0",
        seq: 2,
      },
      {
        kind: "menu",
        text: "B. いいえ",
        cols: ["B. いいえ", ""],
        plain: true,
        group: "question:0:1",
        seq: 2,
      },
      {
        kind: "menu",
        text: "選択肢にない (自由に書く)",
        cols: ["選択肢にない (自由に書く)", "選ぶと入力欄が開く"],
        plain: true,
        group: "question:0:free",
        seq: 2,
      },
      {
        kind: "menu",
        text: "回答をまとめて送る (0 / 1 件)",
        cols: ["回答をまとめて送る (0 / 1 件)", "答えていない質問が 1 件ある"],
        plain: true,
        group: "send",
        seq: 2,
        main: true,
      },
    ]);
    await nextFrame();
    const rows = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const rowWith = (value: string) => rows.find((row) => row.textContent?.includes(value))!;
    const choice = rowWith("A. はい");
    const description = choice.querySelector<HTMLElement>(".cm-menu-plain-description")!;
    const noDescription = rowWith("B. いいえ");
    const free = rowWith("選択肢にない");
    const send = rowWith("回答をまとめて送る");
    const sendDescription = send.querySelector<HTMLElement>(".cm-menu-plain-description")!;
    expect({
      display: getComputedStyle(description).display,
      maxWidth: getComputedStyle(description).maxWidth,
      wrap: getComputedStyle(description).whiteSpace,
      choicePad: getComputedStyle(choice).paddingBottom,
      freePad: getComputedStyle(free).paddingBottom,
      noDescription: noDescription.querySelector(".cm-menu-plain-description"),
      sendDisplay: getComputedStyle(sendDescription).display,
      lines: view.state.doc.lines,
    }).toEqual({
      display: "block",
      maxWidth: "46rem",
      wrap: "normal",
      choicePad: "4px",
      freePad: "12px",
      noDescription: null,
      sendDisplay: "inline",
      lines: 5,
    });
  });

  it("カーソルの行は淡い accent の地を本文の桁に塗り、あなたの発言の帯の地 (raised) と分ける", () => {
    mount({
      lines: [
        { kind: "speaker", text: "あなた", seq: 1 },
        text("あなたの発言", { seq: 1 }),
        { kind: "speaker", text: "AI", seq: 2 },
        text("AI の発言", { seq: 2 }),
      ],
    });
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");

    expect({
      active:
        /\.cm-line\.cm-activeLine\s*\{[^}]*background-color:\s*var\(--color-cursor-line\)[^}]*background-clip:\s*content-box/.test(
          css,
        ),
      you: /\.cm-line\.cm-activeLine\.cm-band-you\s*\{[^}]*background-color:\s*var\(--color-cursor-line-band\)[^}]*background-clip:\s*border-box/.test(
        css,
      ),
      band: /\.cm-line\.cm-band-you\s*\{[^}]*background-color:\s*var\(--color-raised\)/.test(css),
    }).toEqual({ active: true, you: true, band: true });
  });

  it("あなたの発言の中のコードの囲みは箱の地を ground にし、囲みの記号の行も箱にし、カーソルを置いた行は帯の地のままコードの箱の中だけを cursor-line-band の地にする", () => {
    const you = (value: string, seqLine: number) =>
      text(value, { seq: 1, seqLine, markdown: true, band: "you" });
    const { view } = mount({
      conversation: true,
      lines: [you("出力", 0), you("```", 1), you("$ vp i", 2), you("Done", 3), you("```", 4)],
    });
    const lines = () => [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    view.focus();
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(5).from } }));
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");

    expect({
      classes: lines().map((line) =>
        [...line.classList].filter(
          (name) => name.startsWith("cm-file-code") || name === "cm-band-you",
        ),
      ),
      backgrounds: lines().map((line) => getComputedStyle(line).backgroundColor),
      box: /\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-ground\)/.test(
        css,
      ),
      padBox:
        /\.cm-file-code-pad::before[^{]*\{[^}]*background-color:\s*var\(--color-ground\)/.test(css),
      cursorLine: {
        line: /\.cm-activeLine\.cm-file-code-line[^{]*\{[^}]*background-color:\s*transparent/.test(
          css,
        ),
        bandLine:
          /\.cm-activeLine\.cm-band-you\.cm-file-code-line[^{]*\{[^}]*background-color:\s*var\(--color-raised\)/.test(
            css,
          ),
        box: /\.cm-activeLine\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-cursor-line\)/.test(
          css,
        ),
        bandBox:
          /\.cm-activeLine\.cm-band-you\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-cursor-line-band\)/.test(
            css,
          ),
        hidden: /\.cm-activeLine\.cm-file-code-line::before[^{]*\{[^}]*display:\s*none/.test(css),
      },
    }).toEqual({
      classes: [
        ["cm-band-you"],
        ["cm-band-you", "cm-file-code-pad", "cm-file-code-pad-top"],
        ["cm-band-you", "cm-file-code-line"],
        ["cm-band-you", "cm-file-code-line"],
        ["cm-band-you", "cm-file-code-pad", "cm-file-code-pad-bottom"],
      ],
      backgrounds: [
        "var(--color-raised)",
        "var(--color-raised)",
        "var(--color-raised)",
        "var(--color-raised)",
        "var(--color-raised)",
      ],
      box: true,
      padBox: true,
      cursorLine: {
        line: true,
        bandLine: true,
        box: true,
        bandBox: true,
        hidden: false,
      },
    });
  });

  it("区切りのすぐ後から書き換えても、前の発言の帯を付けない", async () => {
    const { handle, view } = mount({
      lines: [
        { kind: "speaker", text: "あなた" },
        { kind: "separator", text: "ここから" },
        text("一"),
        text("二"),
      ],
    });

    handle.replace(3, 4, [text("差し替え")]);
    await nextFrame();

    expect(lineClasses(view.state, 2)).not.toContain("cm-band-you");
    expect(lineClasses(view.state, 3)).not.toContain("cm-band-you");
  });

  it("発言の帯の中のブロックの間の余白にも、帯の地の色を塗り、引用の線を帯の字下げに合わせる", () => {
    const markdownLine = (value: string, seq: number, seqLine: number, band: "you" | "ai") =>
      text(value, { seq, seqLine, markdown: true, band });
    const { view } = mount({
      conversation: true,
      lines: [
        markdownLine("> 引用1", 1, 0, "you"),
        markdownLine(">", 1, 1, "you"),
        markdownLine("> 引用2", 1, 2, "you"),
        markdownLine("一", 2, 0, "ai"),
        markdownLine("", 2, 1, "ai"),
        markdownLine("二", 2, 2, "ai"),
      ],
    });
    const margins = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-file-margin")];
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .join("\n");
    const rule = (selector: string) =>
      css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

    expect(margins.map((margin) => [...margin.classList])).toEqual([
      ["cm-file-margin", "cm-file-margin-you"],
      ["cm-file-margin", "cm-file-margin-you"],
      ["cm-file-margin", "cm-file-margin-ai"],
    ]);
    expect(margins[0].style.backgroundPosition).toBe(
      "calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0",
    );
    expect(rule(".cm-file-margin-you")).toMatch(/background-color:\s*var\(--color-raised\)/);
    expect(rule(".cm-file-margin-you")).not.toMatch(/box-shadow/);
    expect(rule(".cm-file-margin-you")).toMatch(/margin-left:\s*3px/);
    expect(rule(".cm-file-margin-you")).toMatch(/margin-right:\s*3px/);
    expect(rule(".cm-file-margin-you")).toMatch(/--line-pad:\s*10px/);
    expect(rule(".cm-file-margin-ai")).not.toMatch(/box-shadow/);
    expect(rule(".cm-file-margin-ai")).toMatch(/margin-left:\s*3px/);
    expect(rule(".cm-file-margin-ai")).toMatch(/margin-right:\s*3px/);
    expect(rule(".cm-file-margin-ai")).toMatch(/--line-pad:\s*10px/);
  });
  it("あなたの帯の最初の行に「›」、AI の発言の最初の本文の行に「•」が装飾で付き、行の文字には入らない", () => {
    const { view } = mount({
      conversation: true,
      lines: [
        text("指示", { seq: 1, markdown: true, band: "you" }),
        text("続き", { seq: 1, markdown: true, band: "you" }),
        text("回答", { seq: 2, markdown: true, band: "ai" }),
        text("回答の続き", { seq: 2, markdown: true, band: "ai" }),
        text("次の発言", { seq: 3, markdown: true, band: "ai" }),
        { kind: "speaker", text: "定期タスク", seq: 4 },
        text("定期タスクの本文", { seq: 4, band: "you" }),
      ],
    });
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .filter((text) => text.includes(".cm-line-mark"))
      .join("\n");
    expect({
      youFirst: lineClasses(view.state, 0),
      youSecond: lineClasses(view.state, 1),
      aiFirst: lineClasses(view.state, 2),
      aiSecond: lineClasses(view.state, 3),
      aiNext: lineClasses(view.state, 4),
      speaker: lineClasses(view.state, 5),
      scheduleFirst: lineClasses(view.state, 6),
      text: view.state.doc.toString(),
      arrow:
        /\.cm-line\.cm-band-you\.cm-band-first:not\(\.cm-quote-line\):not\(\.cm-line-mark\):not\(\.cm-file-code-line\):not\(\.cm-file-code-pad\)::before\s*\{[^}]*content:\s*"›"/.test(
          css,
        ),
      bullet:
        /\.cm-line\.cm-band-ai\.cm-ai-bullet:not\(\.cm-line-mark\):not\(\.cm-file-code-line\):not\(\.cm-file-code-pad\)::before\s*\{[^}]*content:\s*"•"/.test(
          css,
        ),
      label:
        /\.cm-line\.cm-kind-speaker\s*\{[^}]*font-size:\s*12px[^}]*color:\s*var\(--color-muted\)/.test(
          css,
        ),
    }).toEqual({
      youFirst: expect.arrayContaining(["cm-band-you", "cm-band-first"]),
      youSecond: expect.not.arrayContaining(["cm-band-first"]),
      aiFirst: expect.arrayContaining(["cm-band-ai", "cm-ai-bullet"]),
      aiSecond: expect.not.arrayContaining(["cm-ai-bullet"]),
      aiNext: expect.arrayContaining(["cm-band-ai", "cm-ai-bullet"]),
      speaker: expect.arrayContaining(["cm-kind-speaker"]),
      scheduleFirst: expect.arrayContaining(["cm-band-you", "cm-band-first"]),
      text: "指示\n続き\n回答\n回答の続き\n次の発言\n定期タスク\n定期タスクの本文",
      arrow: true,
      bullet: true,
      label: true,
    });
  });

  it("会話のバッファでは印の桁が無く、行と帯は左右を 3px 空け、あなたの帯の角を丸めず、印を行の左の余白に重ねて描き、印のある行には「•」を付けない", () => {
    const marks = {
      read: () => new Map([[1, "?"]]),
      subscribe: () => () => {},
    };
    const { view } = mount({
      conversation: true,
      marks,
      lines: [
        text("指示", { seq: 1, markdown: true, band: "you" }),
        text("回答", { seq: 2, markdown: true, band: "ai" }),
      ],
    });
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .join("\n");
    const rule = (selector: string) =>
      [...css.matchAll(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`, "g"))].at(
        -1,
      )?.[1] ?? "";
    const lines = view.contentDOM.querySelectorAll<HTMLElement>(".cm-line");
    const you = getComputedStyle(lines[0]);
    const ai = getComputedStyle(lines[1]);
    expect({
      gutters: view.dom.querySelectorAll(".cm-gutter").length,
      markClass: lines[1].classList.contains("cm-line-mark"),
      dataMark: lines[1].getAttribute("data-mark"),
      bulletClass: lines[1].classList.contains("cm-ai-bullet"),
      base: /\.cm-line\s*\{[^}]*margin-left:\s*3px[^}]*margin-right:\s*3px/.test(css),
      you: {
        background: you.backgroundColor,
        radius: you.borderRadius,
        paddingLeft: you.paddingLeft,
        paddingRight: you.paddingRight,
        marginLeft: you.marginLeft,
        marginRight: you.marginRight,
        shadow: you.boxShadow,
        borderTop: `${you.borderTopWidth} ${you.borderTopStyle} ${you.borderTopColor}`,
      },
      ai: {
        background: ai.backgroundColor,
        radius: ai.borderRadius,
        paddingLeft: ai.paddingLeft,
        paddingRight: ai.paddingRight,
        marginLeft: ai.marginLeft,
        marginRight: ai.marginRight,
        shadow: ai.boxShadow,
      },
      mark: rule(".cm-line.cm-line-mark::before"),
      bulletSuppressed:
        /\.cm-line\.cm-band-ai\.cm-ai-bullet:not\(\.cm-line-mark\):not\(\.cm-file-code-line\):not\(\.cm-file-code-pad\)::before/.test(
          css,
        ),
    }).toEqual({
      gutters: 0,
      markClass: true,
      dataMark: "?",
      bulletClass: true,
      base: true,
      you: {
        background: "var(--color-raised)",
        radius: "0px",
        paddingLeft: "10px",
        paddingRight: "12px",
        marginLeft: "3px",
        marginRight: "3px",
        shadow: "",
        borderTop: "12px solid rgba(0, 0, 0, 0)",
      },
      ai: {
        background: "rgba(0, 0, 0, 0)",
        radius: "0px",
        paddingLeft: "10px",
        paddingRight: "0px",
        marginLeft: "3px",
        marginRight: "3px",
        shadow: "",
      },
      mark: expect.stringMatching(
        /content:\s*attr\(data-mark\)[^}]*left:\s*0[^}]*color:\s*var\(--color-accent\)/,
      ),
      bulletSuppressed: true,
    });
  });

  it("mantra と定期タスクの発言では札の行の下の最初の本文の行に帯の上余白を付けず、札の無い帯の最初の行には 12px の上余白を付ける", () => {
    const { view } = mount({
      conversation: true,
      lines: [
        { kind: "speaker", text: "定期タスク", seq: 1 },
        text("定期タスクの本文", { seq: 1, band: "you" }),
        text("AI の発言", { seq: 2, band: "ai" }),
      ],
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    expect({
      speakerPad: getComputedStyle(lines[0]).paddingTop,
      afterSpeaker: {
        bandFirst: lines[1].classList.contains("cm-band-first"),
        bandTop: lines[1].classList.contains("cm-band-top"),
        borderTopStyle: getComputedStyle(lines[1]).borderTopStyle,
      },
      noSpeaker: {
        bandFirst: lines[2].classList.contains("cm-band-first"),
        bandTop: lines[2].classList.contains("cm-band-top"),
        borderTopStyle: getComputedStyle(lines[2]).borderTopStyle,
        borderTopWidth: getComputedStyle(lines[2]).borderTopWidth,
      },
    }).toEqual({
      speakerPad: "12px",
      afterSpeaker: { bandFirst: true, bandTop: false, borderTopStyle: "none" },
      noSpeaker: {
        bandFirst: true,
        bandTop: true,
        borderTopStyle: "solid",
        borderTopWidth: "12px",
      },
    });
  });

  it("会話のバッファのボタンの並びの行は左端を AI の発言の本文の左端 (ウィンドウの左端から 13px) にそろえ、ほかのバッファのメニューの行の余白は変えない", () => {
    const menu: LineInfo = {
      kind: "menu",
      text: "1  残り 20 行",
      cols: ["1", "残り 20 行"],
      action: "conversation.diff.1",
    };
    const conversation = mount({ conversation: true, lines: [menu] });
    const file = mount({ lines: [menu] });
    const read = (view: EditorView) => {
      const line = view.contentDOM.querySelector<HTMLElement>(".cm-line.cm-menu")!;
      const style = getComputedStyle(line);
      return { paddingLeft: style.paddingLeft, marginLeft: style.marginLeft };
    };
    expect({ conversation: read(conversation.view), file: read(file.view) }).toEqual({
      conversation: { paddingLeft: "10px", marginLeft: "3px" },
      file: { paddingLeft: "8px", marginLeft: "0" },
    });
  });

  it("Markdown として描かない AI の本文の行も、発言の先頭に印を付けた行に「•」を付ける", () => {
    const { view } = mount({
      conversation: true,
      lines: [
        text("1 行目", { seq: 1, band: "ai", aiBullet: true }),
        text("2 行目", { seq: 1, band: "ai" }),
        text("別の返信", { seq: 2, band: "ai", aiBullet: true }),
      ],
    });
    expect({
      first: lineClasses(view.state, 0),
      second: lineClasses(view.state, 1),
      next: lineClasses(view.state, 2),
    }).toEqual({
      first: expect.arrayContaining(["cm-band-ai", "cm-ai-bullet"]),
      second: expect.not.arrayContaining(["cm-ai-bullet"]),
      next: expect.arrayContaining(["cm-band-ai", "cm-ai-bullet"]),
    });
  });

  it("引用の囲みの行に印が付いたときは、囲みの地の ::before を保ったまま、印を行頭の別の要素で描く", () => {
    const quote = {
      kind: "conversation" as const,
      mode: "line" as const,
      text: "引用",
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 0, col: 1 },
    };
    const marks = { read: () => new Map([[1, "?"]]), subscribe: () => () => {} };
    const { view } = mount({
      conversation: true,
      marks,
      lines: [
        text("指示", { seq: 1, seqLine: 0, markdown: true, band: "you" }),
        text("> 引用", {
          seq: 1,
          seqLine: 1,
          markdown: true,
          band: "you",
          quoteCard: {
            itemId: "s1",
            part: "body",
            first: true,
            last: true,
            button: false,
            stale: false,
            quote,
          },
        }),
      ],
    });
    const line = view.contentDOM.querySelector<HTMLElement>(".cm-line.cm-quote-line")!;
    const widget = line.querySelector<HTMLElement>(".cm-line-mark-widget");
    expect({
      mark: line.classList.contains("cm-line-mark"),
      dataMark: line.getAttribute("data-mark"),
      widget: widget?.textContent ?? null,
      ariaHidden: widget?.getAttribute("aria-hidden") ?? null,
      plainWidget:
        view.contentDOM
          .querySelector<HTMLElement>(".cm-line.cm-line-mark:not(.cm-quote-line)")
          ?.querySelector(".cm-line-mark-widget") ?? null,
    }).toEqual({
      mark: true,
      dataMark: "?",
      widget: "?",
      ariaHidden: "true",
      plainWidget: null,
    });
  });

  it("コードの囲みの行に印が付いたときは、箱の左端を保ったまま、印を ::before と別の ::after で描く", async () => {
    const marks = { read: () => new Map([[2, "?"]]), subscribe: () => () => {} };
    const you = (value: string, seqLine: number) =>
      text(value, { seq: 1, seqLine, markdown: true, band: "you" });
    const { view } = mount({
      conversation: true,
      marks,
      lines: [you("出力", 0), you("```", 1), you("$ vp i", 2), you("Done", 3), you("```", 4)],
    });
    await nextFrame();
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .join("\n");
    const line = view.contentDOM.querySelector<HTMLElement>(".cm-file-code-line")!;
    expect({
      mark: line.classList.contains("cm-line-mark"),
      dataMark: line.getAttribute("data-mark"),
      box: /\.cm-line\.cm-line-mark\.cm-file-code-line:not\(\.cm-quote-line\)::before[^{]*\{[^}]*content:\s*""[^}]*left:\s*var\(--code-box-left, var\(--line-pad, 0px\)\)/.test(
        css,
      ),
      markAfter:
        /\.cm-line\.cm-line-mark\.cm-file-code-line:not\(\.cm-quote-line\)::after[^{]*\{[^}]*content:\s*attr\(data-mark\)/.test(
          css,
        ),
    }).toEqual({ mark: true, dataMark: "?", box: true, markAfter: true });
  });

  it("コードの囲みで始まる発言の印は箱の ::before と取り合わず、箱の行の印を ::after に描く", async () => {
    const ai = (value: string, seq: number, seqLine: number) =>
      text(value, { seq, seqLine, markdown: true, band: "ai" });
    const you = (value: string, seq: number, seqLine: number) =>
      text(value, { seq, seqLine, markdown: true, band: "you" });
    const { view } = mount({
      conversation: true,
      lines: [
        ai("    const indented = 1;", 1, 0),
        ai("```", 2, 0),
        ai("const fenced = 1;", 2, 1),
        ai("```", 2, 2),
        you("    const userIndented = 1;", 3, 0),
        ai("普通の文です。", 4, 0),
        you("```", 5, 0),
        you("const userFenced = 1;", 5, 1),
        you("```", 5, 2),
      ],
    });
    await nextFrame();
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .join("\n");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((match) =>
      match[1].split(",").map((part) => ({ selector: part.trim(), body: match[2] })),
    );
    const markerRules = (band: string, markClass: string, pseudo: string, mark: string) =>
      rules.filter(
        (rule) =>
          rule.selector.includes(`.${band}`) &&
          rule.selector.includes(`.${markClass}`) &&
          rule.selector.includes(pseudo) &&
          rule.body.includes(`content: "${mark}"`),
      );
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const pick = (value: string) => lines.find((line) => line.textContent === value)!;
    const has = (value: string, names: string[]) =>
      names.every((name) => pick(value).classList.contains(name));
    const describe = (found: { selector: string; body: string }[]) =>
      found.map((rule) => ({
        selector: rule.selector,
        left: /left:\s*0\b/.test(rule.body),
        top: /top:\s*0\b/.test(rule.body),
        lineHeight: /line-height:\s*var\(--mark-line-height, inherit\)/.test(rule.body),
        background: /background/.test(rule.body),
      }));
    const excludesBox = (found: { selector: string }[]) =>
      found.every(
        (rule) =>
          rule.selector.includes(":not(.cm-file-code-line)") &&
          rule.selector.includes(":not(.cm-file-code-pad)"),
      );
    const arrowBefore = markerRules("cm-band-you", "cm-band-first", "::before", "›");
    const arrowAfter = markerRules("cm-band-you", "cm-band-first", "::after", "›");
    const bulletBefore = markerRules("cm-band-ai", "cm-ai-bullet", "::before", "•");
    const bulletAfter = markerRules("cm-band-ai", "cm-ai-bullet", "::after", "•");
    expect({
      classes: {
        aiIndented: has("const indented = 1;", ["cm-band-ai", "cm-ai-bullet", "cm-file-code-line"]),
        aiFencedPadTop: [
          ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-file-code-pad-top"),
        ][0].classList.contains("cm-ai-bullet"),
        aiFencedCode: has("const fenced = 1;", ["cm-file-code-line"]),
        userIndented: has("const userIndented = 1;", [
          "cm-band-you",
          "cm-band-first",
          "cm-file-code-line",
        ]),
        userFencedPadTop: [
          ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-file-code-pad-top"),
        ][1].classList.contains("cm-band-first"),
        userFencedCode: has("const userFenced = 1;", ["cm-file-code-line"]),
      },
      boxRule:
        /\.cm-file-code-line::before,[^{]*\.cm-file-code-pad::before\s*\{[^}]*content:\s*""[^}]*left:\s*var\(--code-box-left, var\(--line-pad, 0px\)\)/.test(
          css,
        ),
      arrowBefore: { count: arrowBefore.length, excludesBox: excludesBox(arrowBefore) },
      arrowAfter: describe(arrowAfter),
      bulletBefore: { count: bulletBefore.length, excludesBox: excludesBox(bulletBefore) },
      bulletAfter: describe(bulletAfter),
    }).toEqual({
      classes: {
        aiIndented: true,
        aiFencedPadTop: true,
        aiFencedCode: true,
        userIndented: true,
        userFencedPadTop: true,
        userFencedCode: true,
      },
      boxRule: true,
      arrowBefore: { count: 1, excludesBox: true },
      arrowAfter: [
        {
          selector: expect.stringContaining(".cm-file-code-line::after"),
          left: true,
          top: true,
          lineHeight: true,
          background: false,
        },
        {
          selector: expect.stringContaining(".cm-file-code-pad::after"),
          left: true,
          top: true,
          lineHeight: true,
          background: false,
        },
      ],
      bulletBefore: { count: 1, excludesBox: true },
      bulletAfter: [
        {
          selector: expect.stringContaining(".cm-file-code-line::after"),
          left: true,
          top: true,
          lineHeight: true,
          background: false,
        },
        {
          selector: expect.stringContaining(".cm-file-code-pad::after"),
          left: true,
          top: true,
          lineHeight: true,
          background: false,
        },
      ],
    });
  });
});

describe("カーソルを置けない行の飛ばし", () => {
  it("区切りの行に乗ると、同じ向きの次の置ける行へ移る", () => {
    const { view } = mount({
      lines: [text("一"), { kind: "separator", text: "ここから" }, text("二")],
    });
    view.focus();

    fireEvent.keyDown(view.contentDOM, { key: "j" });

    expect(cursorLine(view)).toBe(2);
  });

  it("端では逆の向きの置ける行に置かれる", () => {
    const { view } = mount({
      lines: [text("一"), { kind: "separator", text: "ここから" }],
    });
    view.focus();

    fireEvent.keyDown(view.contentDOM, { key: "j" });

    expect(cursorLine(view)).toBe(0);
  });
});

describe("末尾の区画", () => {
  it("保存した発言が届くと、書きかけが消えて 1 回だけ出て、届く前の指示が最後に残る", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")] });
    handle.setTail("reply", [text("書きかけ")]);
    handle.setTail("queue", [{ kind: "queued", text: "届く前の指示" }]);
    await nextFrame();
    expect(view.state.doc.toString()).toBe("一\n二\n書きかけ\n届く前の指示");

    handle.append([text("保存した発言")], ["reply"]);
    await nextFrame();

    expect(view.state.doc.toString()).toBe("一\n二\n保存した発言\n届く前の指示");
    expect(view.state.doc.toString().split("保存した発言")).toHaveLength(2);
    expect(view.state.doc.line(view.state.doc.lines).text).toBe("届く前の指示");
  });
});

describe("追記のまとめ", () => {
  it("1 万行のバッファに追記しても、状態を作り直さない", async () => {
    const create = vi.spyOn(EditorState, "create");
    const lines = Array.from({ length: 10_000 }, (_, index) => text(`行${index}`));
    const { handle, view } = mount({ lines });
    expect(create).toHaveBeenCalledTimes(1);
    const setState = vi.spyOn(view, "setState");

    handle.append([text("追記")]);
    await nextFrame();

    expect(create).toHaveBeenCalledTimes(1);
    expect(setState).toHaveBeenCalledTimes(0);
    expect(view.state.doc.lines).toBe(10_001);
  });
});

describe("同じ描画までに追記と操作が重なったとき", () => {
  it("CR を含む行とメニューをまとめて差し替えた後に末尾へ移れる", () => {
    const { handle, view } = mount({ lines: [text("保存済み\r"), text("続き")] });

    handle.replaceAll([text("途中\r完了\r"), { kind: "menu", text: "詳細\r表示" }]);
    handle.setTail("queue", [text("次の指示")]);
    handle.jumpTo(2);

    expect(view.state.doc.toString()).toBe("途中\r完了\r\n1  詳細\r表示  \n次の指示");
    expect(cursorLine(view)).toBe(2);
  });

  it("複数の追記をまとめても、新しい最後の行について行く", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);

    handle.append([text("三")]);
    handle.append([text("四")]);
    handle.append([text("五")]);
    await nextFrame();

    expect(view.state.doc.toString()).toBe("一\n二\n三\n四\n五");
    expect(cursorLine(view)).toBe(4);
  });

  it("追記を予約した後に前の行へ移ったら、その位置を保つ", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);
    view.focus();

    handle.append([text("三")]);
    fireEvent.keyDown(view.contentDOM, { key: "k" });
    await nextFrame();

    expect(cursorLine(view)).toBe(0);
    expect(view.state.doc.toString()).toBe("一\n二\n三");
  });

  it("追記を予約した後に回数を打ちかけたら、位置と入力を保つ", async () => {
    const { handle, view } = mount({ lines: [text("一"), text("二")], followTail: true });
    handle.jumpTo(1);
    view.focus();

    handle.append([text("三")]);
    fireEvent.keyDown(view.contentDOM, { key: "3" });
    await nextFrame();

    expect(cursorLine(view)).toBe(1);
    expect(getCM(view)?.state.vim?.status).toBe("3");
    expect(view.state.doc.toString()).toBe("一\n二\n三");
  });

  it("追記の後の書き換えでも、範囲の中の行番号と桁を保つ", async () => {
    const { handle, view } = mount({ lines: [text("一番"), text("二番"), text("三番")] });
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 1 } });

    handle.append([text("四番")]);
    handle.replace(0, 3, [text("変更一"), text("変更二"), text("変更三")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(1);
    expect(view.state.selection.main.head - view.state.doc.line(2).from).toBe(1);
    expect(view.state.doc.toString()).toBe("変更一\n変更二\n変更三\n四番");
  });
});

describe("末尾の区画のカーソル", () => {
  it("区画を縮めても、範囲の中のカーソルを新しい最後の行と桁に詰める", async () => {
    const { handle, view } = mount({ lines: [text("確定")] });
    handle.setTail("reply", [text("途中一"), text("途中二"), text("途中三")]);
    await nextFrame();
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 1 } });

    handle.setTail("reply", [text("新しい本文")]);
    await nextFrame();

    expect(cursorLine(view)).toBe(1);
    expect(view.state.selection.main.head - view.state.doc.line(2).from).toBe(1);
    expect(view.state.doc.toString()).toBe("確定\n新しい本文");
  });
});

describe("桁の装飾", () => {
  it.each([
    ["", "本文", "最後"],
    ["番号", "", "最後"],
    ["番号", "本文", ""],
  ])("空欄を含む桁 %s/%s/%s は、描画と更新で文字と列の対応を保つ", async (...cols) => {
    const classes = ["first-column", "second-column", "third-column"];
    const columns: ColumnDef[] = [
      {
        name: "empty-columns",
        widths: [3, 5, 7],
        align: ["left", "right", "left"],
        classes,
      },
    ];
    const row: LineInfo = { kind: "row", text: cols.join("  "), cols, colDef: "empty-columns" };
    const { handle, view } = mount({ lines: [row], columns });
    const readColumns = () =>
      [...view.dom.querySelectorAll<HTMLElement>(".cm-column")].map((element) => ({
        text: element.textContent,
        class: element.className,
        align: element.style.textAlign,
      }));
    const expected = cols.map((value, index) => ({
      text: value,
      class: `cm-column ${classes[index]}`,
      align: index === 1 ? "right" : "",
    }));

    expect(view.state.doc.toString()).toBe(row.text);
    expect(readColumns()).toEqual(expected);

    handle.append([row]);
    await nextFrame();
    expect(view.state.doc.toString()).toBe(`${row.text}\n${row.text}`);
    expect(readColumns()).toEqual([...expected, ...expected]);

    handle.replace(0, 1, [row]);
    handle.setTail("reply", [row]);
    await nextFrame();
    expect(view.state.doc.toString()).toBe([row.text, row.text, row.text].join("\n"));
    expect(readColumns()).toEqual([...expected, ...expected, ...expected]);
  });

  it("メニューの番号と名前に、桁をつなぐ空白を混ぜない", () => {
    const { view } = mount({
      lines: [{ kind: "menu", text: "1  続ける  実行する", cols: ["1", "続ける", "実行する"] }],
    });

    expect(
      [...view.dom.querySelectorAll(".cm-menu-number, .cm-menu-name")].map((el) => el.textContent),
    ).toEqual(["1", "続ける"]);
    expect(view.state.doc.toString()).toBe("1  続ける  実行する");
  });

  it("途中を書き換えても、範囲の外の行の装飾は残る", async () => {
    const { handle, view } = mount({
      lines: [text("一"), text("二"), text("三"), { kind: "tool", text: "残すコマンド" }],
    });
    handle.replace(1, 2, [text("変更")]);
    await nextFrame();

    expect(lineClasses(view.state, 3)).toEqual(["cm-kind-tool"]);
    expect(view.state.doc.line(4).text).toBe("残すコマンド");
  });
});

describe("バッファのウィンドウのメニューの行", () => {
  it("続く 3 つのメニューの行が 1 つの並びのボタンとして描かれ、カーソルのあるボタンにだけ選んだ印が付き、並びの下にそのボタンの名前と説明が出る。並びの外へ出ると説明の行が消える", () => {
    const { view } = mount({
      lines: [
        text("上の行"),
        { kind: "menu", text: "送る  1 通にまとめて届く", main: true },
        { kind: "menu", text: "下書き  AI は動かない" },
        { kind: "menu", text: "止める  このスレッドだけ", danger: true },
        text("下の行"),
      ],
    });
    const read = () => ({
      rows: [...view.contentDOM.querySelectorAll(".cm-line")].map((line) =>
        [...line.querySelectorAll(".cm-menu-button")].map((button) => button.textContent),
      ),
      cursor: [...view.contentDOM.querySelectorAll(".cm-menu-cursor")].map(
        (button) => button.textContent,
      ),
      description: view.contentDOM.querySelector(".cm-menu-description")?.textContent ?? null,
      selected: [...view.contentDOM.querySelectorAll(".cm-menu-selected")].map(
        (button) => button.textContent,
      ),
      blockCursorHidden: view.scrollDOM.classList.contains("cm-menu-on-cursor"),
    });

    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 4 } });
    const onSecond = read();
    view.dispatch({
      selection: { anchor: view.state.doc.line(1).from, head: view.state.doc.line(2).to },
    });
    const selecting = read().selected;
    view.dispatch({
      selection: { anchor: view.state.doc.line(1).from, head: view.state.doc.line(2).from },
    });
    const beforeButtons = read().selected;
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from } });

    expect(onSecond).toEqual({
      rows: [[], ["1  送る", "2  下書き", "3  止める"], []],
      cursor: ["2  下書き"],
      description: "下書き: AI は動かない",
      selected: [],
      blockCursorHidden: true,
    });
    expect([selecting, beforeButtons]).toEqual([["1  送る"], []]);
    expect(read()).toEqual({
      rows: [[], ["1  送る", "2  下書き", "3  止める"], []],
      cursor: [],
      description: null,
      selected: [],
      blockCursorHidden: false,
    });
  });

  it("選んだ選択肢のボタンにだけ、選んだ印の枠と名前が付く", () => {
    const { view } = mount({
      lines: [
        text("Q1. どれにしますか"),
        { kind: "menu", text: "A  この選択肢を選ぶ" },
        { kind: "menu", text: "B  ✓ 選んだ (まだ送っていない)", done: true },
      ],
    });

    expect(
      [...view.contentDOM.querySelectorAll(".cm-menu-button")].map((button) => ({
        button: button.className,
        name: button.querySelector(".cm-menu-name")?.className,
      })),
    ).toEqual([
      { button: "cm-menu-button", name: "cm-menu-name" },
      { button: "cm-menu-button cm-menu-button-done", name: "cm-menu-name cm-menu-done" },
    ]);
  });

  it("選んだ印が止める操作と重なると、名前は止める操作の色で枠は選んだ色にならず、主の操作と重なると主の操作の見た目のまま、どれも「✓」の印が付く", () => {
    // cross-product: src/front/buffer/theme.ts:142 (止める操作の名前) と :163 (主の操作の名前) の 2 つの規則の順で、主の操作と止める操作が重なった名前の色が決まる
    const { view } = mount({
      lines: [
        text("上の行"),
        { kind: "menu", text: "選んだ", done: true },
        { kind: "menu", text: "止める", danger: true, done: true },
        { kind: "menu", text: "送る", main: true, done: true },
        { kind: "menu", text: "止めて送る", main: true, danger: true, done: true },
      ],
    });

    expect(
      [...view.contentDOM.querySelectorAll(".cm-menu-button")].map((button) => {
        const name = button.querySelector(".cm-menu-name")!;
        return {
          color: getComputedStyle(name).color,
          buttonDone: button.classList.contains("cm-menu-button-done"),
          nameDone: name.classList.contains("cm-menu-done"),
        };
      }),
    ).toEqual([
      { color: "var(--color-accent)", buttonDone: true, nameDone: true },
      { color: "var(--color-wait)", buttonDone: false, nameDone: true },
      { color: "var(--color-surface)", buttonDone: true, nameDone: true },
      { color: "var(--color-surface)", buttonDone: false, nameDone: true },
    ]);
  });
});

describe("AI の発言の Markdown の表示", () => {
  const ai = (value: string, seq: number, extra: Partial<LineInfo> = {}): LineInfo =>
    text(value, { seq, markdown: true, band: "ai", ...extra });
  const texts = (view: EditorView, selector: string): string[] =>
    [...view.contentDOM.querySelectorAll(selector)].map((el) => el.textContent ?? "");

  it("印の付いた行だけ、記号を隠して強調とコードと見出しを整える", () => {
    const { view } = mount({
      lines: [
        { kind: "speaker", text: "AI" },
        ai("前置き", 1),
        ai("## なぜ止めたか", 1),
        ai("**太字** と `origin/main`", 1),
        text("**あなたの発言** はそのまま"),
      ],
    });

    expect(texts(view, ".cm-file-strong")).toEqual(["太字"]);
    expect(texts(view, ".cm-file-inline-code")).toEqual(["origin/main"]);
    expect(view.contentDOM.querySelector(".cm-file-heading-2")?.textContent).toBe("なぜ止めたか");
    expect(view.contentDOM.textContent).toContain("**あなたの発言** はそのまま");
    expect(view.contentDOM.textContent).not.toContain("**太字**");
    expect(view.state.doc.line(4).text).toBe("**太字** と `origin/main`");
  });

  it("（US-077）見出しとコードの囲みと表の区切りと横線と太字とインラインコードは、バッファの基本の行の指定に負けずに GitHub と同じ大きさと余白で出る", () => {
    const { view } = mount({
      lines: [
        { kind: "speaker", text: "AI" },
        ai("## 見出し", 1),
        ai("", 1),
        ai("```", 1),
        ai("code", 1),
        ai("```", 1),
        ai("", 1),
        ai("| 見出し |", 1),
        ai("| --- |", 1),
        ai("| 値 |", 1),
        ai("", 1),
        ai("---", 1),
        ai("", 1),
        ai("**太字** と `code`", 1),
      ],
    });
    const pick = (selector: string) => view.contentDOM.querySelector<HTMLElement>(selector)!;
    const style = (selector: string) => getComputedStyle(pick(selector));
    const css = [...document.head.querySelectorAll("style")]
      .map((sheet) => sheet.textContent ?? "")
      .join("\n");

    expect({
      heading: style(".cm-file-heading-2").lineHeight,
      code: style(".cm-file-code-line").lineHeight,
      pad: style(".cm-file-code-pad").lineHeight,
      tableRule: style(".cm-file-table-rule").lineHeight,
      rule: [style(".cm-file-rule").lineHeight, style(".cm-file-rule").height],
      strong: style(".cm-file-strong").fontWeight,
      inlineCode: style(".cm-file-inline-code").lineHeight,
    }).toEqual({
      heading: "1.25",
      code: "1.45",
      pad: "16px",
      tableRule: "8px",
      rule: ["0.25em", "0.25em"],
      strong: "600",
      inlineCode: "1.5",
    });
    expect(css).toMatch(/\.cm-line\.cm-file-heading-border\s*\{[^}]*padding-bottom:\s*0\.3em/);
    expect(css).toMatch(
      /\.cm-content \.cm-line\.cm-file-code-line\s*\{[^}]*padding-left:\s*calc\(var\(--line-pad, 0px\) \+ 16px\)/,
    );
    expect(css).toMatch(
      /\.cm-content \.cm-line\.cm-file-code-line\s*\{[^}]*padding-right:\s*calc\(var\(--line-end, 16px\) \+ 16px\)/,
    );
  });

  it("（US-077）Normal モードのカーソルを置いた行も、記号を隠して整えて出す", () => {
    const { view } = mount({ lines: [ai("**太字**", 1), ai("次の行", 1)] });

    expect(cursorLine(view)).toBe(0);
    expect(texts(view, ".cm-line")).toEqual(["太字", "次の行"]);
  });

  it.each([
    { mode: "v", press: { key: "v" }, from: 1, to: "4" },
    { mode: "V", press: { key: "V" }, from: 1, to: "4" },
    { mode: "下へ伸ばした Ctrl+v", press: { key: "v", ctrlKey: true }, from: 1, to: "4" },
    { mode: "上へ伸ばした Ctrl+v", press: { key: "v", ctrlKey: true }, from: 3, to: "2" },
  ])(
    "（US-077）$mode で選ぶと、選択がかかる行だけを記号を含むソースの文字で出し、y でコピーすると整えた表示に戻る",
    ({ press, from, to }) => {
      const { handle, view } = mount({
        lines: [
          ai("- 前", 1),
          ai("**一二三四五**", 1),
          ai("`短`", 1),
          ai("**六七八九十**", 1),
          ai("- 後", 1),
        ],
      });
      act(() => handle.jumpTo(from, { column: 5 }));
      view.focus();
      for (const event of [press, { key: to }, { key: "G" }, { key: "5" }, { key: "l" }])
        fireEvent.keyDown(view.contentDOM, event);

      expect(texts(view, ".cm-line")).toEqual([
        "前",
        "**一二三四五**",
        "`短`",
        "**六七八九十**",
        "後",
      ]);
      expect(view.contentDOM.querySelectorAll(".cm-file-bullet-disc")).toHaveLength(2);

      fireEvent.keyDown(view.contentDOM, { key: "y" });

      expect(texts(view, ".cm-line")).toEqual(["前", "一二三四五", "短", "六七八九十", "後"]);
      expect(view.contentDOM.querySelectorAll(".cm-file-bullet-disc")).toHaveLength(2);
    },
  );

  it("（US-077）マウスでリンクの角括弧から URL までを選ぶあいだは整えたまま出し、ボタンを離すと選択がかかる行をソースの文字で出して、両端の外の隠した記号を選択に含めない", () => {
    const link = "[操作ガイド](https://example.com/guide)";
    const { view } = mount({ lines: [ai("前", 1), ai(`${link} です`, 1)] });
    const line = view.state.doc.line(2);
    fireEvent.mouseDown(view.contentDOM, { button: 0, detail: 1 });
    act(() => view.dispatch({ selection: { anchor: line.from, head: line.from + 34 } }));

    expect(texts(view, ".cm-line")).toEqual(["前", "操作ガイド です"]);

    fireEvent.mouseUp(window, { button: 0, detail: 1 });

    expect(texts(view, ".cm-line")).toEqual(["前", `${link} です`]);
    const { main } = view.state.selection;
    expect(view.state.sliceDoc(main.from, main.to)).toBe("操作ガイド");
  });

  it("（US-077）選択を出したままマウスのボタンを押すと、押した位置をソースの文字で出した表示で求める", () => {
    const { handle, view } = mount({ lines: [ai("前", 1), ai("**太字**の行", 1)] });
    act(() => handle.jumpTo(1, { column: 2 }));
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "v" });
    const shown: string[][] = [];
    vi.spyOn(view, "posAndSideAtCoords").mockImplementation(() => {
      shown.push(texts(view, ".cm-line"));
      return { pos: view.state.doc.line(2).from, assoc: 1 };
    });

    fireEvent.mouseDown(view.contentDOM, { button: 0, detail: 1, clientX: 1, clientY: 1 });

    expect(shown[0]).toEqual(["前", "**太字**の行"]);
  });

  it("発言ごとに分けて読み、閉じていないコードの囲みが次の発言へ及ばない", () => {
    const { view } = mount({
      lines: [ai("前置き", 1), ai("```ts", 1), ai("const a = 1;", 1), ai("**次の発言**", 2)],
    });

    expect(texts(view, ".cm-file-code-line")).toEqual(["const a = 1;"]);
    expect(texts(view, ".cm-file-strong")).toEqual(["次の発言"]);
  });

  it("リストは印に置き換え、左の帯の余白を保ったまま字下げする", () => {
    const { view } = mount({
      lines: [{ kind: "speaker", text: "AI" }, ai("前置き", 1), ai("- 項目", 1)],
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const line = lines.find((element) => element.textContent === "項目")!;
    const plain = lines[lines.indexOf(line) - 1];

    expect(line.querySelector(".cm-file-bullet-disc")).not.toBeNull();
    expect(line.style.paddingLeft).toContain("var(--line-pad, 0px)");
    expect(getComputedStyle(line).getPropertyValue("--line-pad").trim()).toBe(
      getComputedStyle(plain).paddingLeft,
    );
  });

  describe("表", () => {
    const table = [
      ai("前置き", 1),
      ai("| 列 | 値 |", 1),
      ai("| --- | ---: |", 1),
      ai("| とても長いセル | **1** |", 1),
      ai("| | 空のあと |", 1),
    ];
    const rows = (view: EditorView) =>
      [...view.contentDOM.querySelectorAll(".cm-line")]
        .map((line) => [...line.querySelectorAll<HTMLElement>(".cm-file-table-cell")])
        .filter((cells) => cells.length > 0);
    const styleOf = (cell: HTMLElement) => cell.getAttribute("style") ?? "";
    const widthEm = (cell: HTMLElement) =>
      Number(/--cell-width: *([\d.]+)em/.exec(styleOf(cell))?.[1] ?? Number.NaN);

    it("縦棒と区切りの行を隠し、セルだけを出す", () => {
      const { view } = mount({ lines: table });

      expect(rows(view).map((cells) => cells.map((cell) => cell.textContent))).toEqual([
        ["列", "値"],
        ["とても長いセル", "1"],
        ["", "空のあと"],
      ]);
      expect(view.contentDOM.textContent).not.toContain("|");
      expect(view.contentDOM.textContent).not.toContain("---");
      expect(view.state.doc.line(4).text).toBe("| とても長いセル | **1** |");
    });

    it("同じ列のセルは、いちばん長いセルに合わせた同じ幅で出す", () => {
      const { view } = mount({ lines: table });
      const widths = rows(view).map((cells) => cells.map(widthEm));

      expect(new Set(widths.map((row) => row[0])).size).toBe(1);
      expect(new Set(widths.map((row) => row[1])).size).toBe(1);
      expect(widths[0][0]).toBeGreaterThan(widths[0][1]);
    });

    it("URL のセルは、画面に出る URL の文字の幅で測る", () => {
      const url = "https://example.com/bbbbbbbb";
      const { view } = mount({
        lines: [
          ai("前置き", 1),
          ai("| a | b |", 1),
          ai("| --- | --- |", 1),
          ai(`| <${url}> | x |`, 1),
          ai("| 短 | y |", 1),
        ],
      });
      const [, autolink, short] = rows(view);

      expect(autolink[0].textContent).toBe(url);
      expect(widthEm(short[0])).toBeGreaterThanOrEqual(url.length * 0.6);
    });

    it("ウィンドウより広い表は、短い列の幅を保って、長い列だけを発言の行の内側に収まるまで縮める", async () => {
      const { view } = mount({
        conversation: true,
        lines: [
          ai("前置き", 1),
          ai("| a | b |", 1),
          ai("| --- | --- |", 1),
          ai(`| 短 | ${"長".repeat(80)} |`, 1),
        ],
      });
      Object.defineProperty(view.contentDOM, "clientWidth", { value: 300, configurable: true });
      await nextFrame();
      await nextFrame();
      const [, body] = rows(view);
      const line = body[0].closest<HTMLElement>(".cm-line") ?? view.contentDOM;
      const style = getComputedStyle(line);
      const size = Number.parseFloat(style.fontSize) || 16;
      const sides = ["marginLeft", "marginRight", "paddingLeft", "paddingRight"] as const;
      const inner = 300 - sides.reduce((sum, side) => sum + Number.parseFloat(style[side]), 0);
      const table = (widthEm(body[0]) + widthEm(body[1])) * size;

      expect(300 - inner).toBe(16);
      expect(widthEm(body[0])).toBeCloseTo(1 + 28 / size + 0.1, 6);
      expect(table).toBeLessThanOrEqual(inner);
      expect(table).toBeGreaterThan(inner - size);
    });

    it("画像だけのセルと、端に画像のあるセルも、枠の中に画像の印を出して列を保つ", () => {
      const { view } = mount({
        lines: [
          ai("前置き", 1),
          ai("| a | b |", 1),
          ai("| --- | --- |", 1),
          ai("| ![図](/tmp/a.png) | x |", 1),
          ai("| 説明 ![図](/tmp/a.png) | y |", 1),
        ],
      });
      const [, only, edge] = rows(view);

      expect(only.map((cell) => cell.textContent)).toEqual(["[画像: 図]", "x"]);
      expect(edge.map((cell) => cell.textContent)).toEqual(["説明 [画像: 図]", "y"]);
    });

    it("（US-077）表のセルの画像は、読み込むまで代わりの文を出し、読み込めたらセルの中に出して、高さ 16rem に縮めた幅で列を測り直す", async () => {
      const { view } = mount({
        lines: [
          ai("前置き", 1),
          ai("| 画面 | 説明 |", 1),
          ai("| --- | --- |", 1),
          ai("| ![設定](/tmp/settings.png) | 設定の画面 |", 1),
          ai("| 短 | ![外](https://example.com/x.png) |", 1),
        ],
      });
      const [, before] = rows(view);
      const textWidth = widthEm(before[0]);

      expect(before[0].textContent).toBe("[画像: 設定]");
      expect(
        [...view.contentDOM.querySelectorAll(".cm-md-cell-image > img")].map((cell) =>
          cell.getAttribute("referrerpolicy"),
        ),
      ).toEqual([null, "no-referrer"]);
      expect(view.contentDOM.querySelector(".cm-md-images")).toBeNull();

      const image = before[0].querySelector<HTMLImageElement>("img[src]")!;
      expect(image.getAttribute("src")).toBe(
        `/api/local-images?path=${encodeURIComponent("/tmp/settings.png")}`,
      );
      Object.defineProperty(image, "naturalWidth", { value: 1024 });
      Object.defineProperty(image, "naturalHeight", { value: 512 });
      act(() => {
        fireEvent.load(image);
      });
      await nextFrame();
      const [, loaded, short] = rows(view);

      expect(loaded[0].textContent).toBe("");
      expect(loaded[0].querySelector("img[src]")?.getAttribute("alt")).toBe("設定");
      const lineSize = Number.parseFloat(getComputedStyle(loaded[0].closest(".cm-line")!).fontSize);
      expect(widthEm(loaded[0])).toBeCloseTo(512 / lineSize + 28 / lineSize + 0.1, 6);
      expect(widthEm(short[0])).toBe(widthEm(loaded[0]));
      expect(textWidth).toBeLessThan(widthEm(loaded[0]));
    });

    it("見出しの行のセルは太字にし、区切りの行の寄せを列に当てる", () => {
      const { view } = mount({ lines: table });
      const [head, body] = rows(view);

      expect(head.map((cell) => cell.classList.contains("cm-file-table-head"))).toEqual([
        true,
        true,
      ]);
      expect(body.map((cell) => cell.classList.contains("cm-file-table-head"))).toEqual([
        false,
        false,
      ]);
      expect(body.map((cell) => cell.style.textAlign)).toEqual(["", "right"]);
    });

    it("選択がかかる行は、記号を含めたソースのまま出す", () => {
      const { view } = mount({ lines: table, startLine: 3 });
      view.focus();
      fireEvent.keyDown(view.contentDOM, { key: "v" });

      expect(rows(view)).toHaveLength(2);
      expect(view.contentDOM.textContent).toContain("| とても長いセル | **1** |");
    });
  });

  it("（US-077）あなたの発言の帯の中の表でも帯の地の色を残し、本文の 2 行目から 1 行おきに薄い地色を重ねる", () => {
    const you = (value: string): LineInfo => text(value, { seq: 1, markdown: true, band: "you" });
    const { view } = mount({
      conversation: true,
      lines: [
        you("| 見出し | 値 |"),
        you("| --- | --- |"),
        you("| 一 | あ |"),
        you("| 二 | い |"),
        you("| 三 | う |"),
      ],
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const second = lines.find((line) => line.textContent === "二い")!;
    const first = lines.find((line) => line.textContent === "一あ")!;
    const style = getComputedStyle(second);

    expect({
      band: second.classList.contains("cm-band-you"),
      background: style.backgroundColor,
      bar: style.boxShadow,
      stripe: second.getAttribute("style")?.includes("color-mix(in srgb, var(--color-ink) 3.5%"),
      firstStripe: first.getAttribute("style")?.includes("color-mix"),
      inlineBackground: second.style.backgroundColor,
    }).toEqual({
      band: true,
      background: "var(--color-raised)",
      bar: "",
      stripe: true,
      firstStripe: false,
      inlineBackground: "",
    });
  });

  describe("Mermaid", () => {
    const diagram = ["```mermaid", "graph TD", "A-->B", "```"];

    it("同じテキストをAIの発言に切り替えると図を表示する", async () => {
      const { handle, view } = mount({
        lines: diagram.map((line) => text(line)),
        display: mermaidRenderer.of(async () => "<svg></svg>"),
      });
      expect(view.dom.querySelector(".cm-mermaid")).toBeNull();

      handle.replaceAll(diagram.map((line) => ai(line, 1)));
      await nextFrame();

      expect(view.state.doc.toString()).toBe(diagram.join("\n"));
      expect(view.dom.querySelector(".cm-mermaid svg")).not.toBeNull();
    });

    it("発言の中の閉じた mermaid のブロックの次に図を描き、ほかの発言のフェンスとはつなげない", async () => {
      const codes: string[] = [];
      const { view } = mount({
        lines: [
          ...diagram.map((line) => ai(line, 1)),
          ai("```mermaid", 2),
          ai("graph LR", 2),
          ai("```", 3),
          text("```mermaid"),
          text("graph TD"),
          text("```"),
        ],
        display: mermaidRenderer.of(async (code) => {
          codes.push(code);
          return "<svg></svg>";
        }),
      });
      await nextFrame();

      expect(codes).toEqual(["graph TD\nA-->B"]);
      expect(view.dom.querySelectorAll(".cm-mermaid svg")).toHaveLength(1);
      expect(view.state.doc.lines).toBe(10);
    });

    it("発言の帯の中の図は、あなたの帯なら raised の地、AI の帯なら地も線も付けない", async () => {
      const you = (line: string) => text(line, { seq: 1, markdown: true, band: "you" });
      const { view } = mount({
        lines: [...diagram.map(you), ...diagram.map((line) => ai(line, 2))],
        display: mermaidRenderer.of(async () => "<svg></svg>"),
      });
      await nextFrame();

      expect(
        [...view.dom.querySelectorAll(".cm-mermaid")].map((box) => {
          const style = getComputedStyle(box);
          return { background: style.backgroundColor, bar: style.boxShadow };
        }),
      ).toEqual([
        { background: "var(--color-raised)", bar: "" },
        { background: "rgba(0, 0, 0, 0)", bar: "" },
      ]);
    });

    it("同じ図の帯の持ち主が替わると、図の帯も替わる", async () => {
      const lines = (band: "you" | "ai") =>
        diagram.map((line) => text(line, { seq: 1, markdown: true, band }));
      const { handle, view } = mount({
        lines: lines("you"),
        display: mermaidRenderer.of(async () => "<svg></svg>"),
      });
      await nextFrame();

      handle.replaceAll(lines("ai"));
      await nextFrame();

      expect(view.dom.querySelector(".cm-mermaid")?.className).toBe("cm-mermaid cm-mermaid-ai");
    });

    it("送った指示の引用の囲みの中の画像と図は、囲みの地と左の線を引き継ぐ", async () => {
      const quote = {
        kind: "conversation" as const,
        mode: "line" as const,
        text: "![画面](/tmp/a.png)\n\n```mermaid\ngraph TD\nA-->B\n```",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 5, col: 3 },
      };
      const card = (first: boolean, last: boolean) => ({
        itemId: "s",
        part: "body" as const,
        first,
        last,
        button: first,
        stale: false,
        quote,
      });
      const quoted = (value: string, seqLine: number, first: boolean, last: boolean): LineInfo =>
        text(value, { seq: 1, seqLine, markdown: true, band: "you", quoteCard: card(first, last) });
      const { view } = mount({
        lines: [
          quoted("> ![画面](/tmp/a.png)", 0, true, false),
          quoted(">", 1, false, false),
          quoted("> ```mermaid", 2, false, false),
          quoted("> graph TD", 3, false, false),
          quoted("> A-->B", 4, false, false),
          quoted("> ```", 5, false, true),
          text("直して", { seq: 1, seqLine: 6, band: "you" }),
        ],
        display: [mermaidRenderer.of(async () => "<svg></svg>"), conversationDisplay("c")],
      });
      await nextFrame();
      const css = [...document.head.querySelectorAll("style")]
        .map((style) => style.textContent ?? "")
        .join("\n");
      const rule = (selector: string) =>
        css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
      const cardLines = Array.from(view.contentDOM.querySelectorAll(".cm-line.cm-quote-line"));
      expect({
        images: [...view.contentDOM.querySelector(".cm-md-images")!.classList],
        diagram: [...view.dom.querySelector(".cm-mermaid")!.classList],
        lastBeforeBlock: cardLines.at(-1)?.classList.contains("cm-quote-before-block"),
        firstBeforeBlock: cardLines[0]?.classList.contains("cm-quote-before-block"),
        fill: rule(".cm-file-quote-block::before"),
        line: rule(".cm-file-quote-block::after"),
        endFill: rule(".cm-file-quote-block.cm-file-quote-block-end::before"),
        endLine: rule(".cm-file-quote-block.cm-file-quote-block-end::after"),
        cancel: rule(".cm-line.cm-quote-line.cm-quote-last.cm-quote-before-block::before"),
        quoteVars: rule(".cm-md-images.cm-file-quote-block"),
      }).toEqual({
        images: ["cm-md-images", "cm-md-images-you", "cm-file-quote-block"],
        diagram: ["cm-mermaid", "cm-mermaid-you", "cm-file-quote-block", "cm-file-quote-block-end"],
        lastBeforeBlock: true,
        firstBeforeBlock: false,
        fill: expect.stringMatching(/background-color:\s*var\(--color-ground\)/),
        line: expect.stringMatching(/width:\s*2px[^}]*background-color:\s*var\(--color-line\)/),
        endFill: expect.stringMatching(
          /bottom:\s*4px[^}]*border-bottom-left-radius:\s*6px[^}]*border-bottom-right-radius:\s*6px/,
        ),
        endLine: expect.stringMatching(/bottom:\s*4px/),
        cancel: expect.stringMatching(
          /bottom:\s*0[^}]*border-bottom-left-radius:\s*0[^}]*border-bottom-right-radius:\s*0/,
        ),
        quoteVars: expect.stringMatching(
          /--line-pad:\s*calc\(24px - 13px\)[^}]*--md-body-size:\s*13px/,
        ),
      });
    });

    it("書きかけの発言でフェンスが閉じると図を描く", async () => {
      const codes: string[] = [];
      const { handle, view } = mount({
        lines: [text("先頭")],
        display: mermaidRenderer.of(async (code) => {
          codes.push(code);
          return "<svg></svg>";
        }),
      });
      handle.setTail(
        "reply",
        diagram.slice(0, 3).map((line) => text(line, { markdown: true })),
      );
      await nextFrame();
      expect(view.dom.querySelector(".cm-mermaid")).toBeNull();

      handle.setTail(
        "reply",
        diagram.map((line) => text(line, { markdown: true })),
      );
      await nextFrame();
      expect(codes).toEqual(["graph TD\nA-->B"]);
    });
  });

  it("追記した発言の行も整える", async () => {
    const { handle, view } = mount({ lines: [text("先頭")] });
    handle.append([ai("**届いた**", 3)]);
    await nextFrame();

    expect(texts(view, ".cm-file-strong")).toEqual(["届いた"]);
  });
});

describe("隣り合う Markdown のかたまりの境界の余白", () => {
  const ai = (value: string, seq: number): LineInfo =>
    text(value, { seq, markdown: true, band: "ai" });
  const marginRows = (view: EditorView) =>
    [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-file-margin")].map((margin) => {
      const previous = margin.previousElementSibling;
      return {
        before: previous?.classList.contains("cm-line") ? previous.textContent : null,
        gap: `${/calc\(([\d.]+) \* var\(--md-body-size, 1em\)\)/.exec(margin.style.height)?.[1] ?? "0"}em`,
        classes: [...margin.classList],
      };
    });
  const blocks: Record<string, (seq: number) => LineInfo[]> = {
    heading: (seq) => [ai("# 見出し", seq)],
    paragraph: (seq) => [ai("段落", seq)],
    list: (seq) => [ai("- 項目", seq)],
    table: (seq) => [ai("| a |", seq), ai("| --- |", seq), ai("| b |", seq)],
    code: (seq) => [ai("```", seq), ai("code", seq), ai("```", seq)],
    quote: (seq) => [ai("> 引用", seq)],
    hr: (seq) => [ai("---", seq)],
    fold: (seq) => [
      ai("<details>", seq),
      ai("<summary>折りたたみ</summary>", seq),
      ai("中", seq),
      ai("</details>", seq),
    ],
  };
  const pair = (previous: string, next: string) =>
    mount({
      lines: [{ kind: "speaker", text: "AI", seq: 0 }, ...blocks[previous](1), ...blocks[next](2)],
    }).view;

  it("（US-014）AI の発言や Agent の結果の本文の直後に質問の文が行を挟まずに続くと、前の最後のブロックと質問の最初のブロックのあいだにブロックの間の余白が入る", async () => {
    const cases: { name: string; lines: LineInfo[]; before: string; band: string }[] = [
      {
        name: "AI の発言 (リスト) と選択式の質問",
        lines: [
          ai("- 検査一", 1),
          ai("- 検査二", 1),
          { kind: "ask" as const, text: "Q1. どうする?", markdown: true, seq: 2, band: "ai" },
          { kind: "menu" as const, text: "はい", seq: 2, band: "ai" },
        ],
        before: "検査二",
        band: "cm-file-margin-ai",
      },
      {
        name: "AI の発言 (段落) と AI が渡した質問の文",
        lines: [
          ai("確認したいことがあります。", 1),
          text("在庫を戻す方法は?", { seq: 2, markdown: true, band: "ai" }),
        ],
        before: "確認したいことがあります。",
        band: "cm-file-margin-ai",
      },
      {
        name: "Agent の結果の本文と選択式の質問",
        lines: [
          { kind: "tool" as const, text: "  ⎿  まとめ", seq: 3, band: "ai" },
          text("結果の本文です。", { seq: 3, markdown: true, band: "ai" }),
          { kind: "ask" as const, text: "Q1. 次は?", markdown: true, seq: 4, band: "ai" },
        ],
        before: "結果の本文です。",
        band: "cm-file-margin-ai",
      },
    ];
    for (const entry of cases) {
      const { view } = mount({ lines: entry.lines });
      expect({ name: entry.name, margins: marginRows(view) }).toEqual({
        name: entry.name,
        margins: [{ before: entry.before, gap: "1em", classes: ["cm-file-margin", entry.band] }],
      });
    }

    const { handle, view } = mount({
      lines: [text("直して", { seq: 1, markdown: true, band: "you" })],
    });
    handle.setTail("question", [
      { kind: "ask", text: "Q1. どうする?", markdown: true, seq: 2, band: "ai" },
      { kind: "menu", text: "はい", seq: 2, band: "ai" },
    ]);
    await nextFrame();
    expect(marginRows(view)).toEqual([
      { before: "直して", gap: "1em", classes: ["cm-file-margin", "cm-file-margin-you"] },
    ]);
  });

  it("（US-077）あなたの発言の直後の質問文の中のブロックの間の余白は AI の帯で続ける", async () => {
    const { handle, view } = mount({
      lines: [text("直して", { seq: 1, markdown: true, band: "you" })],
    });
    handle.setTail("question", [
      { kind: "ask", text: "Q1. どちらにする?", markdown: true, seq: 2, band: "ai" },
      ai("- 定期処理で戻す", 2),
    ]);
    await nextFrame();
    expect(marginRows(view)).toEqual([
      { before: "直して", gap: "1em", classes: ["cm-file-margin", "cm-file-margin-you"] },
      {
        before: "Q1. どちらにする?",
        gap: "1em",
        classes: ["cm-file-margin", "cm-file-margin-ai"],
      },
    ]);
  });

  it.each([
    { label: "見出し", kind: "heading", gap: "1em" },
    { label: "リスト", kind: "list", gap: "1em" },
    { label: "表", kind: "table", gap: "1em" },
    { label: "コードの囲み", kind: "code", gap: "1em" },
    { label: "引用", kind: "quote", gap: "1em" },
    { label: "横線", kind: "hr", gap: "1.5em" },
  ])(
    "（US-077）前の最後のブロックが $label のとき、次の段落とのあいだに $gap の余白を置く",
    ({ kind, gap }) => {
      const view = pair(kind, "paragraph");
      expect(marginRows(view).map((row) => row.gap)).toEqual([gap]);
    },
  );

  it.each([
    { label: "見出し", kind: "heading", gap: "1.5em" },
    { label: "段落", kind: "paragraph", gap: "1em" },
    { label: "リスト", kind: "list", gap: "1em" },
    { label: "表", kind: "table", gap: "1em" },
    { label: "コードの囲み", kind: "code", gap: "1em" },
    { label: "引用", kind: "quote", gap: "1em" },
    { label: "横線", kind: "hr", gap: "1.5em" },
    { label: "折りたたみ", kind: "fold", gap: "1em" },
  ])(
    "（US-077）次の最初のブロックが $label のとき、前の段落とのあいだに $gap の余白を置く",
    ({ kind, gap }) => {
      const view = pair("paragraph", kind);
      expect(marginRows(view).map((row) => row.gap)).toEqual([gap]);
    },
  );

  it("（US-077）閉じた折りたたみで終わるかたまりのあとは、その見出しの後ろに余白を置く", () => {
    const view = pair("fold", "paragraph");
    expect(marginRows(view)).toEqual([
      { before: "折りたたみ", gap: "1em", classes: ["cm-file-margin", "cm-file-margin-ai"] },
    ]);
  });

  it("（US-077）送った指示の引用の囲みと前後の発言の本文の境には余白を置かず、会話の引用を 2 件以上まとめて送ったときの本文から次の囲みの境にも置かない", () => {
    const card = (itemId: string): QuoteCardPart => ({
      itemId,
      part: "body",
      first: true,
      last: true,
      button: false,
      stale: false,
      quote: {
        kind: "conversation",
        mode: "line",
        text: "引用",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 2 },
      },
    });
    const { view } = mount({
      lines: [
        text("前の文", { seq: 1, seqLine: 0, markdown: true, band: "you" }),
        text("> 引用一", {
          seq: 1,
          seqLine: 1,
          markdown: true,
          band: "you",
          quoteCard: card("s1"),
        }),
        text("> 引用二", {
          seq: 1,
          seqLine: 2,
          markdown: true,
          band: "you",
          quoteCard: card("s2"),
        }),
        text("後の文", { seq: 1, seqLine: 3, markdown: true, band: "you" }),
        ai("発言の終わり", 2),
        { kind: "ask", text: "Q1. どうする?", markdown: true, seq: 3, band: "ai" },
      ],
    });
    expect(marginRows(view)).toEqual([
      { before: "後の文", gap: "1em", classes: ["cm-file-margin", "cm-file-margin-you"] },
      { before: "発言の終わり", gap: "1em", classes: ["cm-file-margin", "cm-file-margin-ai"] },
    ]);
  });

  it("（US-077）行を挟んで続くかたまりのあいだには境界の余白を置かず、ブロックの無いかたまりは 0 として扱い、相手側の余白が 0 なら余白を置かない", () => {
    const separated = mount({
      lines: [ai("前", 1), text("間の行"), ai("後", 2)],
    }).view;
    expect(marginRows(separated)).toEqual([]);

    const emptyBeforeParagraph = mount({
      lines: [text("", { seq: 1, markdown: true, band: "ai" }), ai("次", 2)],
    }).view;
    expect(marginRows(emptyBeforeParagraph)).toEqual([]);

    const emptyBeforeHeading = mount({
      lines: [text("", { seq: 1, markdown: true, band: "ai" }), ai("# 次", 2)],
    }).view;
    expect(marginRows(emptyBeforeHeading).map((row) => row.gap)).toEqual(["1.5em"]);
  });
});

it("発言の追記で成立した節の開閉は、書きかけの確定でも残り、次の発言とは共有しない", async () => {
  const { handle, view } = mount({ lines: [text("最初")] });
  const partial = ["<details>", "<summary>更新</summary>", "内側"];
  const lines = (values: string[], seq?: number) =>
    values.map((value) => text(value, { markdown: true, seq }));
  const shown = () =>
    [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent);
  handle.setTail("reply", lines(partial));
  await nextFrame();
  expect(shown()).toEqual(["最初", ...partial]);
  const complete = [...partial, "</details>"];
  handle.setTail("reply", lines(complete));
  await nextFrame();
  expect(shown()).toEqual(["最初", "更新"]);
  fireEvent.click(view.contentDOM.querySelector("button")!);
  handle.setTail("reply", lines([...complete, "追記"]));
  await nextFrame();
  expect(shown()).toEqual(["最初", "更新", "内側", "追記"]);
  handle.append([...lines([...complete, "追記"], 1), ...lines(complete, 2)], ["reply"]);
  await nextFrame();
  expect(shown()).toEqual(["最初", "更新", "内側", "追記", "更新"]);
});

it("選択式の質問は自動番号の後から折りたたみ、選択肢と次の発言を隠さない", () => {
  const { view } = mount({
    lines: [
      { kind: "ask", text: "Q1. <details>", markdown: true, seq: 4 },
      text("<summary>質問</summary>", { markdown: true, seq: 4 }),
      text("中身", { markdown: true, seq: 4 }),
      text("</details>", { markdown: true, seq: 4 }),
      { kind: "menu", text: "はい", seq: 4 },
      text("<details>", { seq: 5, markdown: true }),
      text("</details>", { seq: 6, markdown: true }),
    ],
  });
  expect([...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent)).toEqual(
    ["Q1. 質問", "1  はい", "<details>", "</details>"],
  );
});

it("読んでいる行が追記で閉じた節の中に入ると見出しへ戻り、行の指定で開き直せる", async () => {
  const source = ["<details>", "<summary>場所</summary>", "読む行"];
  const { view, handle } = mount({
    lines: source.map((value) => text(value, { markdown: true, seq: 1 })),
  });
  handle.jumpTo(2);
  handle.append([text("</details>", { markdown: true, seq: 1 })]);
  await nextFrame();
  expect([cursorLine(view), view.contentDOM.textContent]).toEqual([1, "場所"]);
  handle.jumpTo(2);
  expect([cursorLine(view), view.contentDOM.textContent]).toEqual([2, "場所読む行"]);
});

it("開いた節の最後の行が画像の並びでも、並びと節の後の行のあいだに空の行を挟まない", async () => {
  const { view } = mount({
    lines: [
      "<details open>",
      "<summary>R</summary>",
      "![画面](/tmp/a.png)",
      "</details>",
      "後",
    ].map((value) => text(value, { markdown: true, seq: 1 })),
  });
  await nextFrame();

  expect([...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent)).toEqual(
    ["R", "[画像: 画面]", "後"],
  );
});

describe("（US-024）隠した記号とカーソル", () => {
  const md = (value: string) => text(value, { seq: 1, markdown: true });
  const link = "[操作ガイド](https://example.com/guide)";
  const press = (view: EditorView, keys: string[]) => {
    view.focus();
    for (const key of keys) fireEvent.keyDown(view.contentDOM, { key });
  };
  const caret = (view: EditorView) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return { line: line.number - 1, column: head - line.from };
  };
  const start = (rows: string[], line: number, column: number) => {
    const mounted = mount({ lines: rows.map(md) });
    act(() => mounted.handle.jumpTo(line, { column }));
    return mounted.view;
  };

  const shownLine = (view: EditorView, index: number) =>
    view.contentDOM.querySelectorAll(".cm-line")[index]?.textContent;

  it("（US-077）Normal モードのカーソルがリンクの上にあると、そのリンクだけを角括弧と URL を含む原文で出し、カーソルがリンクを出ると整えた表示に戻る", () => {
    const faq = "[よくある質問](https://example.com/faq)";
    const row = `${link} と ${faq}`;
    const { handle, view } = mount({ lines: [md(row)] });
    act(() => handle.jumpTo(0, { column: 3 }));

    expect(shownLine(view, 0)).toBe(`${link} と よくある質問`);

    act(() => handle.jumpTo(0, { column: row.indexOf("と") }));

    expect(shownLine(view, 0)).toBe("操作ガイド と よくある質問");
  });

  it.each([
    {
      name: "文字参照",
      row: "前 [a &amp; b](https://e/a) 後",
      shown: "前 [a &amp; b](https://e/a) 後",
    },
    {
      name: "絵文字",
      row: "前 [x :tada: y](https://e/a) 後",
      shown: "前 [x :tada: y](https://e/a) 後",
    },
    {
      name: "改行のタグ",
      row: "前 [前<br>後](https://e/a) 後",
      shown: "前 [前<br>後](https://e/a) 後",
    },
    {
      name: "画像のタグ",
      row: '前 [<img src="https://e/a.png">](https://e/a) 後',
      shown: '前 [<img src="https://e/a.png">](https://e/a) 後',
    },
  ])("（US-077）カーソルをリンクの上に置くと $name も原文の文字で出る", ({ row, shown }) => {
    const view = start([row], 0, 3);

    expect([caret(view).column, shownLine(view, 0)]).toEqual([3, shown]);
  });

  it.each([
    {
      name: "山括弧のリンク",
      row: "前 <https://example.com/faq> 後",
      column: 3,
      shown: "前 <https://example.com/faq> 後",
    },
    {
      name: "リンク名に画像の記法を含むリンク",
      row: "前 [![図](a.png)](https://example.com/b) 後",
      column: 3,
      shown: "前 [![図](a.png)](https://example.com/b) 後",
    },
  ])(
    "（US-077）カーソルを $name の上に置くと、リンクの記法だけを原文で出す",
    ({ row, column, shown }) => {
      const view = start([row], 0, column);

      expect([caret(view).column, shownLine(view, 0)]).toEqual([column, shown]);
    },
  );

  it("（US-077）表のセルの中のリンクを原文で出しても、列の幅は整えた表示の文字で測ったまま変えない", () => {
    const row = `| 予約の変更 | ${link} |`;
    const { handle, view } = mount({ lines: ["| 手順 | 参照 |", "| --- | --- |", row].map(md) });
    const widths = () =>
      [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-file-table-cell")].map((cell) =>
        cell.style.getPropertyValue("--cell-width"),
      );
    const before = widths();

    act(() => handle.jumpTo(2, { column: row.indexOf("操") }));

    expect([widths(), shownLine(view, 2)]).toEqual([before, `予約の変更${link}`]);
  });

  it("（US-077）マウスのボタンを押しているあいだはカーソルの下のリンクの表示を押す前のまま保ち、離すとカーソルの位置で決め直す", () => {
    const faq = "[よくある質問](https://example.com/faq)";
    const row = `${link} と ${faq}`;
    const view = start([row], 0, 3);
    const pressed = view.state.doc.line(1).from + row.indexOf("よ") + 1;
    vi.spyOn(view, "posAndSideAtCoords").mockReturnValue({ pos: pressed, assoc: 1 });

    fireEvent.mouseDown(view.contentDOM, { button: 0, detail: 1, clientX: 1, clientY: 1 });

    expect([view.state.selection.main.head, shownLine(view, 0)]).toEqual([
      pressed,
      `${link} と よくある質問`,
    ]);

    fireEvent.mouseUp(window, { button: 0, detail: 1 });

    expect(shownLine(view, 0)).toBe(`操作ガイド と ${faq}`);
  });

  it("（US-077）ビジュアルモードでリンクの上を選んだままマウスのボタンを押すと、押しているあいだはリンクを原文に保たず整えた表示に戻す", () => {
    const view = start(["前の行", `${link} です`], 1, 4);
    press(view, ["v"]);
    vi.spyOn(view, "posAndSideAtCoords").mockReturnValue({ pos: 1, assoc: 1 });

    fireEvent.mouseDown(view.contentDOM, { button: 0, detail: 1, clientX: 1, clientY: 1 });

    expect(shownLine(view, 1)).toBe("操作ガイド です");
  });

  it("（US-077）置けない行から元のリンクの行へ置き直すときは、移動を始めたときの表示で寄せ、原文のリンクの角括弧に置く", () => {
    const { handle, view } = mount({
      lines: [md(`${link} です`), { kind: "speaker", text: "AI" }],
    });
    act(() => handle.jumpTo(0, { column: 3 }));

    act(() =>
      view.dispatch({
        selection: EditorSelection.single(view.state.doc.line(2).from),
        userEvent: "select.pointer",
      }),
    );

    expect(caret(view)).toEqual({ line: 0, column: 0 });
  });

  it("（US-024）リンクの外から l でリンク名に着くとリンクを原文で出し、続く h で角括弧に止まる", () => {
    const view = start([`前の${link}`], 0, 1);

    press(view, ["l"]);

    expect([caret(view), shownLine(view, 0)]).toEqual([{ line: 0, column: 3 }, `前の${link}`]);

    press(view, ["h"]);

    expect(caret(view)).toEqual({ line: 0, column: 2 });
  });

  it("（US-077）G で行の頭がリンクの行へ移ると、移る前の表示で最初の見えている文字に置く", () => {
    const view = start(["前の行", `${link} です`], 0, 1);

    press(view, ["G"]);

    expect(caret(view)).toEqual({ line: 1, column: 1 });
  });

  it("（US-024）タイトルの無いリンクのリンク名から f( で丸括弧へ移り yi( を押すと、URL だけを写す", () => {
    const view = start([`前の${link}`], 0, 4);

    press(view, ["f", "(", "y", "i", "("]);

    expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
      "https://example.com/guide",
    );
  });

  it.each([
    {
      name: "vi( で URL を選んで y で抜ける",
      from: 4,
      keys: ["f", "(", "v", "i", "(", "y"],
      to: 10,
    },
    {
      name: "リンク名の最後の文字から v l で ] まで選んで Esc で抜ける",
      from: 7,
      keys: ["v", "l", "Escape"],
      to: 8,
    },
  ])(
    "（US-077）$name と、カーソルを見えている文字へ寄せずに残し、リンクを原文で出す",
    ({ from, keys, to }) => {
      const view = start([`前の${link}`], 0, from);

      press(view, keys);

      expect([caret(view), shownLine(view, 0)]).toEqual([{ line: 0, column: to }, `前の${link}`]);
    },
  );

  it.each([
    { name: "整えたリンクの隠した URL を押すと、リンク名の最後の文字へ寄せる", from: 0, to: 7 },
    { name: "原文のリンクの URL を押すと、押した文字に置く", from: 4, to: 15 },
  ])("（US-077）クリックの行き先は押した時点の表示で決め、$name", ({ from, to }) => {
    const view = start([`前の${link}`], 0, from);

    act(() =>
      view.dispatch({
        selection: EditorSelection.single(view.state.doc.line(1).from + 15),
        userEvent: "select.pointer",
      }),
    );

    expect(caret(view)).toEqual({ line: 0, column: to });
  });

  it.each([
    { name: "l は隠した ** を飛ばす", rows: ["前の**太字**です"], from: 1, keys: "l", to: 4 },
    {
      name: "回数付きの l は見えている文字で数える",
      rows: ["前の**太字**です"],
      from: 1,
      keys: "3l",
      to: 8,
    },
    {
      name: "回数付きの h は見えている文字で数える",
      rows: ["前の**太字**です"],
      from: 8,
      keys: "2h",
      to: 4,
    },
    {
      name: "w は見えている文字だけで単語を区切る",
      rows: ["foo**bar** baz"],
      from: 0,
      keys: "w",
      to: 11,
    },
    {
      name: "b は見えている文字だけで単語を区切る",
      rows: ["**foo**bar baz"],
      from: 11,
      keys: "b",
      to: 2,
    },
    {
      name: "e は見えている文字だけで単語を区切る",
      rows: ["foo**bar** baz"],
      from: 0,
      keys: "e",
      to: 7,
    },
    {
      name: "f は見えている文字だけから探す",
      rows: ["x [y](https://a.test) a"],
      from: 0,
      keys: "fa",
      to: 22,
    },
    {
      name: "t は見えている文字だけから探す",
      rows: ["x [y](https://a.test) a"],
      from: 0,
      keys: "ta",
      to: 21,
    },
    {
      name: "F は見えている文字だけから探す",
      rows: ["a x [y](https://a.test) z"],
      from: 24,
      keys: "Fa",
      to: 0,
    },
    {
      name: "T は見えている文字だけから探す",
      rows: ["a x [y](https://a.test) z"],
      from: 24,
      keys: "Ta",
      to: 1,
    },
    {
      name: "; は前の f の続きを見えている文字だけから探す",
      rows: ["x [y](https://a.test) a b a"],
      from: 0,
      keys: "fa;",
      to: 26,
    },
  ])("Normal モードの $name", ({ rows, from, keys, to }) => {
    const view = start(rows, 0, from);

    press(view, keys.split(""));

    expect(caret(view)).toEqual({ line: 0, column: to });
  });

  it("$ の後の j は、移った行の最後の見えている文字へ移る", () => {
    const view = start(["前の**太字**", "**次**の行**です**"], 0, 1);

    press(view, ["$", "j"]);

    expect(caret(view)).toEqual({ line: 1, column: 10 });
  });

  it("Ctrl+d で移った行では、最初の見えている文字に置く", () => {
    const view = start(["前の行です", "**太字**の行"], 0, 3);

    press(view, ["1"]);
    fireEvent.keyDown(view.contentDOM, { key: "d", ctrlKey: true });

    expect(caret(view)).toEqual({ line: 1, column: 2 });
  });

  it("隠した記号のある行から j で Markdown でない行へ移ると、画面の上の同じ横の位置にある文字に置く", () => {
    const source = "[guide](https://example.com/very/long/url) で終わる";
    const { handle, view } = mount({
      lines: [md(source), text("● Bash(ls -la /some/path/that/is/quite/long/here/and/more)")],
    });
    act(() => handle.jumpTo(0, { column: source.indexOf("で") }));
    const shown = (line: number, ch: number) =>
      line === 1 ? ch : ch <= 0 ? 0 : ch < 6 ? ch - 1 : ch < 42 ? 5 : ch - 37;
    const cm = getCM(view)!;
    vi.spyOn(cm, "charCoords").mockImplementation(({ line, ch }) => ({
      left: shown(line, ch) * 10,
      right: shown(line, ch) * 10 + 10,
      top: line * 20,
      bottom: line * 20 + 20,
    }));
    vi.spyOn(cm, "coordsChar").mockImplementation(({ left, top }) => ({
      line: Math.floor(top / 20),
      ch: Math.floor(left / 10),
    }));

    press(view, ["j"]);

    expect(caret(view)).toEqual({ line: 1, column: 6 });
  });

  it.each([
    { keys: "G", rows: ["前の行", "  **太字**の行"], from: { line: 0, column: 1 }, line: 1 },
    { keys: "gg", rows: ["  **太字**の行", "後の行"], from: { line: 1, column: 1 }, line: 0 },
    { keys: "^", rows: ["前の行", "  **太字**の行"], from: { line: 1, column: 8 }, line: 1 },
    {
      keys: "}",
      rows: ["前の行", "", "  **太字**の行", "", "後の行"],
      from: { line: 0, column: 1 },
      line: 2,
    },
    {
      keys: "{",
      rows: ["前の行", "", "  **太字**の行", "", "後の行"],
      from: { line: 4, column: 1 },
      line: 2,
    },
  ])(
    "$keys は、行頭の空白の後に隠した記号が続く行で、空白を除いた最初の見えている文字に置く",
    ({ keys, rows, from, line }) => {
      const view = start(rows, from.line, from.column);

      press(view, keys.split(""));

      expect(caret(view)).toEqual({ line, column: 4 });
    },
  );

  it("y} は段落の終わりまでを写し、カーソルを写し始めの位置に残して行の最初の見えている文字へ置き直さない", () => {
    const view = start(["前の**行**です", "", "後の行"], 0, 1);

    press(view, ["y", "}"]);

    expect({
      copied: Vim.getVimGlobalState_().registerController.getRegister('"').toString(),
      caret: caret(view),
    }).toEqual({ copied: "の**行**です", caret: { line: 0, column: 1 } });
  });

  it("クリックなどで置けない行に着いて次の置ける行へ移るときも、隠した記号の中でなく見えている文字に置く", () => {
    const view = start(["前の行", "", "**太字**の行"], 0, 1);

    act(() =>
      view.dispatch({
        selection: EditorSelection.single(view.state.doc.line(2).from),
        userEvent: "select.pointer",
      }),
    );

    expect(caret(view)).toEqual({ line: 2, column: 2 });
  });

  const blockLetter = (view: EditorView) =>
    view.scrollDOM.classList.contains(CONCEALED_CURSOR)
      ? (JSON.parse(view.scrollDOM.style.getPropertyValue(CURSOR_LETTER)) as string)
      : null;

  it("（US-077）Normal モードのカーソルが箇条書きの印の上にあると、印の要素をカーソルの見た目にし、行の頭にブロックの文字を出さない", () => {
    const view = start(["- 項目"], 0, 0);

    expect([
      [...view.contentDOM.querySelectorAll(`.${MARK_CURSOR_CLASS}`)].map(
        (node) => node.querySelector(".cm-file-bullet-disc") !== null,
      ),
      view.scrollDOM.classList.contains(MARK_CURSOR),
      blockLetter(view),
    ]).toEqual([[true], true, null]);
  });

  it("（US-077）Normal モードのカーソルが画像の印の上にあると、印の要素をカーソルの見た目にし、行の頭にブロックの文字を出さない", () => {
    const view = start(["前 ![図](a.png)"], 0, 2);

    expect([
      [...view.contentDOM.querySelectorAll(`.${MARK_CURSOR_CLASS}`)].map(
        (node) => node.textContent,
      ),
      view.scrollDOM.classList.contains(MARK_CURSOR),
      blockLetter(view),
    ]).toEqual([["[画像: 図]"], true, null]);
  });

  it("（US-077）Normal モードのカーソルがチェックボックスの上にあると、覆わずに左の端に縦の棒を出し、印の要素はカーソルの見た目にしない", () => {
    const view = start(["- [ ] 未"], 0, 0);

    expect([
      view.contentDOM.querySelectorAll(`.${MARK_CURSOR_CLASS}`).length,
      view.scrollDOM.classList.contains(MARK_CURSOR),
      view.scrollDOM.classList.contains(BAR_CURSOR),
      view.contentDOM.querySelector(".cm-file-checkbox") !== null,
    ]).toEqual([0, false, true, true]);
  });

  it("（US-077）チェックボックスの上のカーソルの縦の棒は、accent の 2px 幅にする", () => {
    start(["- [ ] 未"], 0, 0);
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");

    expect(css).toMatch(
      /\.cm-buffer-bar-cursor > \.cm-vimCursorLayer \.cm-cursor-primary \{[^}]*width:\s*2px !important/,
    );
    expect(css).toMatch(
      /\.cm-buffer-bar-cursor > \.cm-vimCursorLayer \.cm-cursor-primary \{[^}]*background-color:\s*var\(--color-accent\)/,
    );
  });

  it("Normal モードのブロックカーソルは、見えている文字の上ではソースの文字を出す", () => {
    const view = start(["- 項目"], 0, 2);

    expect(blockLetter(view)).toBe(null);
  });

  it("表の区切りの行でビジュアルモードに入るとソースの文字をブロックに出し、抜けると空白の 1 マスに戻す", () => {
    const view = start(["| a | b |", "| --- | --- |", "| 1 | 2 |"], 1, 0);

    press(view, ["v"]);

    expect(blockLetter(view)).toBe(null);

    press(view, ["Escape"]);

    expect(blockLetter(view)).toBe("");
  });

  it("選択を抜けたときにカーソルが隠した記号の上にあれば、直前の見えている文字へ移す", () => {
    const view = start(["前の**太字**"], 0, 1);

    press(view, ["v", "l", "Escape"]);

    expect(caret(view)).toEqual({ line: 0, column: 1 });
  });

  it("検索の一致がリンクの URL にあると、URL の一致した文字に置いてリンクを原文で出し、n で次の一致へ進む", () => {
    const view = start(["前", `${link} と ${link}`], 0, 0);
    press(view, ["/"]);
    const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
    fireEvent.input(input, { target: { value: "example" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

    expect([caret(view), shownLine(view, 1)]).toEqual([
      { line: 1, column: 16 },
      `${link} と 操作ガイド`,
    ]);

    press(view, ["n"]);

    expect(caret(view)).toEqual({ line: 1, column: 53 });
  });

  it.each([
    { keys: "yl", rows: ["前の**太字**"], from: 1, copied: "の**" },
    { keys: "yw", rows: ["foo**bar** baz"], from: 0, copied: "foo**bar** " },
    { keys: "ye", rows: ["foo**bar** baz"], from: 0, copied: "foo**bar**" },
    { keys: "yb", rows: ["**foo** baz"], from: 8, copied: "**foo** " },
    { keys: "yf字", rows: ["前の**太字**です"], from: 1, copied: "の**太字**" },
    { keys: "yh", rows: ["**前**の太字"], from: 6, copied: "**の" },
    { keys: "yF太", rows: ["前の**太字**です"], from: 9, copied: "**太字**で" },
  ])(
    "$keys は行き先を Normal の移動と同じに決め、隠した記号を含めて写す",
    ({ keys, rows, from, copied }) => {
      const view = start(rows, 0, from);

      press(view, keys.split(""));

      expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(copied);
    },
  );
});

describe("折りたたみを含む発言の操作", () => {
  const message = (values: string[], seq?: number) =>
    values.map((value) => text(value, { markdown: true, seq }));
  const folded = ["<details>", "<summary>Results</summary>", "one", "</details>"];
  const move = (view: EditorView, ...keys: string[]) => {
    for (const key of keys)
      fireEvent.keyDown(view.contentDOM, key === "Ctrl-v" ? { key: "v", ctrlKey: true } : { key });
  };

  const searchWithBefore = async (view: EditorView, query: string) => {
    view.focus();
    move(view, "/");
    await nextFrame();
    const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input");
    if (input === null) throw new Error("検索の入力欄が開いていない");
    fireEvent.input(input, { target: { value: query } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    await nextFrame();
  };

  it.each([
    ["v", "2j", "abc\n<details>\n<summary>Results</summary>\none\n</details>\nd"],
    ["V", "2k", "abc\n<details>\n<summary>Results</summary>\none\n</details>\ndef"],
    ["Ctrl-v", "2j", "a\n<\n<\no\n<\nd"],
  ])("%s で %s を押すと見出しを1行に数え、閉じた範囲の原文も選ぶ", (mode, keys, expected) => {
    const { view, handle } = mount({ lines: message(["abc", ...folded, "def", "end"]) });
    view.focus();
    handle.jumpTo(keys === "2k" ? 5 : 0);
    move(view, mode, keys[0], keys[1]);
    const cm = getCM(view)!;
    expect([cm.state.vim?.visualMode, cm.getSelection()]).toEqual([true, expected]);
  });

  it("選択中の上下移動では隠れた行だけを飛ばし、発言者や空行にも止まる", () => {
    const { view, handle } = mount({
      lines: [
        text("前"),
        ...message(folded, 1),
        { kind: "speaker", text: "AI" },
        text(""),
        text("後"),
      ],
    });
    view.focus();
    move(view, "2", "j");
    expect(cursorLine(view)).toBe(7);
    move(view, "v", "ArrowUp");
    expect(cursorLine(view)).toBe(6);
    move(view, "Escape");
    handle.jumpTo(0);
    move(view, "V", "2", "j");
    expect(cursorLine(view)).toBe(5);
    move(view, "Escape");
    handle.jumpTo(7);
    move(view, "Ctrl-v", "2", "k");
    expect(cursorLine(view)).toBe(5);
  });

  it("矩形の選択端が空行のときも、前の行の選択を保つ", () => {
    const { view } = mount({ lines: [text("前"), text(""), text("次"), ...message(folded, 1)] });
    view.focus();
    move(view, "Ctrl-v", "j");
    expect([cursorLine(view), getCM(view)?.getSelection()]).toEqual([1, "前\n"]);
  });

  it("文字選択では短い行を経ても、選択端の元の桁を保つ", () => {
    const { view } = mount({ lines: message(["abcde", "a", "abcde", ...folded]) });
    view.focus();
    move(view, "l", "l", "v", "j", "j");
    expect(getCM(view)?.getSelection()).toBe("cde\na\nabc");
  });

  it.each(["menu", "image"] as const)(
    "閉じた節に隣り合う %s の段を上下移動では1行に数える",
    (kind) => {
      const row = ["A", "B"].map((value) =>
        kind === "menu"
          ? { kind, text: value, group: "actions" }
          : { kind, text: value, seq: 1, image: { url: "/" + value + ".png", alt: value } },
      );
      const { view, handle } = mount({
        lines: [text("前"), ...row, ...message(folded, 2), text("後")],
        display: conversationDisplay("c"),
      });
      view.focus();
      handle.jumpTo(1);
      move(view, "ArrowDown");
      expect(cursorLine(view)).toBe(4);
      move(view, "k");
      expect(cursorLine(view)).toBe(1);
      handle.jumpTo(2);
      move(view, "k");
      expect(cursorLine(view)).toBe(0);
    },
  );

  const searchDetails = (view: EditorView, query = "details") => {
    view.focus();
    move(view, "/");
    const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
    fireEvent.input(input, { target: { value: query } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  };

  it("beforeSearch を待ってから折りたたみの summary 内の語を / で検索し、n で次の一致へ進む", async () => {
    const { view, handle } = mount({
      lines: [
        text("前"),
        ...message(
          ["<details>", "<summary>Results</summary>", "one", "</details>", "next Results"],
          1,
        ),
      ],
      beforeSearch: async () => {},
    });
    handle.jumpTo(0);
    await searchWithBefore(view, "sult");
    const first = getCM(view)!.getCursor();
    move(view, "n");
    await nextFrame();
    expect({ first, next: getCM(view)!.getCursor() }).toEqual({
      first: { line: 2, ch: 11 },
      next: { line: 5, ch: 7 },
    });
  });

  it("beforeSearch を待って検索して n で次へ進んだあと、followTail の追記で末尾へ動かない", async () => {
    const { view, handle } = mount({
      lines: [text("一"), text("二"), text("二")],
      followTail: true,
      beforeSearch: async () => {},
    });
    handle.jumpTo(0);
    await searchWithBefore(view, "二");
    move(view, "n");
    await nextFrame();
    const matched = getCM(view)!.getCursor();
    handle.append([text("追記")]);
    await nextFrame();
    const cursor = getCM(view)!.getCursor();
    expect({
      matched,
      cursor,
      text: getCM(view)!.getLine(cursor.line),
    }).toEqual({
      matched: { line: 2, ch: 0 },
      cursor: { line: 2, ch: 0 },
      text: "二",
    });
  });

  it("summary のラベルが文字参照と絵文字で始まっても、見出しのボタンをクリックと Enter と Space で開閉でき、フォーカスを見出しに戻す", () => {
    const { view } = mount({
      lines: message(["<details>", "<summary>&amp; :tada:</summary>", "中身", "</details>"]),
    });
    const button = () => view.contentDOM.querySelector<HTMLButtonElement>("button[data-md-fold]")!;
    expect(button().textContent).toBe("& 🎉");
    expect(view.contentDOM.querySelectorAll("[data-md-fold]")).toHaveLength(1);
    expect(button().getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(button());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(view.contentDOM.textContent).toContain("中身");

    button().focus();
    fireEvent.keyDown(button(), { key: "Enter" });
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button());

    button().focus();
    fireEvent.keyDown(button(), { key: " " });
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(button());
  });

  it("追記で最終行が伸びて同じ語の行も増えたら、検索した行が見え、n で新しい行へ進む", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    handle.setTail("reply", message(folded.slice(0, 3)));
    await nextFrame();
    handle.jumpTo(0);
    searchDetails(view, "one");
    handle.setTail(
      "reply",
      message([...folded.slice(0, 2), "one plus", "</details>", "one", "next one"]),
    );
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 3, ch: 0 });
    expect(view.contentDOM.querySelector("button")).toHaveAttribute("aria-expanded", "true");
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 5, ch: 0 });
  });

  it("補われた行の中に同じ語があっても元の行を選び、解除すると元の桁へ戻る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message([...folded, "後"]));
    await nextFrame();
    searchDetails(view, "one");
    move(view, "l", "V");
    handle.append(
      message([...folded.slice(0, 2), "someone else", "one", "one more", "</details>", "後"], 2),
      ["reply"],
    );
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("one");
    move(view, "Escape");
    expect(cm.getCursor()).toEqual({ line: 4, ch: 1 });
  });

  it("同じ開始タグの別の節を前に補っても開閉は元の見出しに残る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(["start", ...folded]));
    await nextFrame();
    fireEvent.click(view.contentDOM.querySelector("button")!);
    const other = ["<details>", "<summary>Other</summary>", "two", "</details>"];
    handle.append(message(["start", ...other, ...folded, "後"], 1), ["reply"]);
    await nextFrame();
    expect(
      [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent),
    ).toEqual(["前", "start", "Other", "Results", "one", "後"]);
  });

  it("末尾で検索した本文に閉じタグが追記されたら親だけを開き、次の一致へ進める", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    const prefix = ["<details><summary>Outer</summary>", ...folded.slice(0, 3)];
    handle.setTail("reply", message(prefix));
    await nextFrame();
    handle.jumpTo(0);
    searchDetails(view, "one");
    const complete = [
      ...prefix,
      "</details>",
      "</details>",
      "<details>",
      "hidden",
      "</details>",
      "next one",
      "last",
    ];
    handle.setTail("reply", message(complete));
    await nextFrame();
    const cm = getCM(view)!;
    expect(
      [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent),
    ).toEqual(["前", "Outer", "Results", "one", "詳細", "next one", "last"]);
    expect(cm.getCursor()).toEqual({ line: 4, ch: 0 });
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 10, ch: 5 });
    move(view, "N");
    expect(cm.getCursor()).toEqual({ line: 4, ch: 0 });
  });

  it("書きかけの見出しの終了タグに一致して節が成立した後も原文の桁から検索する", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded.slice(0, 3)));
    await nextFrame();
    searchDetails(view, "summary");
    move(view, "n");
    handle.append(message(["補完", ...folded, "next summary"], 2), ["reply"]);
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 3, ch: 9 });
    expect(view.contentDOM.querySelector("button")).toHaveAttribute("aria-expanded", "false");
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 6, ch: 5 });
  });

  it("確定時に閉じタグが届くと検索していない逆向きの選択も同じ文字と色で残る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded.slice(0, 3)));
    await nextFrame();
    handle.jumpTo(3, { column: 2 });
    view.focus();
    move(view, "v", "h");
    handle.append(message(["補完", ...folded.slice(0, 2), "oneplus", "one", "</details>"], 2), [
      "reply",
    ]);
    await nextFrame();
    expect(view.contentDOM.querySelector(".cm-buffer-visual-selection")?.textContent).toBe("ne");
    move(view, "h");
    expect(getCM(view)?.getSelection()).toBe("one");
  });

  it("検索後に別の行へ移った場合は閉じタグが届くと通常どおり見出しに戻る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = [...folded.slice(0, 3), "one more"];
    handle.setTail("reply", message(body));
    await nextFrame();
    searchDetails(view, "one");
    move(view, "j");
    handle.setTail("reply", message([...body, "</details>"]));
    await nextFrame();
    expect([cursorLine(view), view.contentDOM.textContent]).toEqual([2, "前Results"]);
  });

  it("補完で同じ見出しの節が前に増えても開始タグの検索は元の節から続く", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const introduction = "前置き".repeat(25);
    handle.setTail("reply", message([introduction, ...folded, "next details"]));
    await nextFrame();
    searchDetails(view);
    const other = [...folded.slice(0, 2), "other", "</details>"];
    handle.append(message([introduction, ...other, ...folded, "next details", "補完"], 1), [
      "reply",
    ]);
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 7, ch: 9 });
    move(view, "n", "n");
    expect(cm.getCursor()).toEqual({ line: 10, ch: 5 });
  });

  it("補完で行頭に文字も増えたときは、続く行とつながる一致を矩形の両端にする", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const prefix = ["<details open><summary>Results</summary>"];
    handle.setTail("reply", message([...prefix, "one", "two", "</details>"]));
    await nextFrame();
    handle.jumpTo(3);
    view.focus();
    move(view, "Ctrl-v", "l", "k");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("on\ntw");
    handle.append(message([...prefix, "someone else", "xxone", "xxtwo", "</details>", "後"], 2), [
      "reply",
    ]);
    await nextFrame();
    expect(cm.getSelection()).toBe("on\ntw");
    move(view, "l");
    expect(cm.getSelection()).toBe("one\ntwo");
  });

  it("節を明示的に閉じてから外側の閉じタグが届いても内側を開き直さない", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = ["<details open><summary>Outer</summary>", ...folded];
    handle.setTail("reply", message(body));
    await nextFrame();
    searchDetails(view, "one");
    fireEvent.click(view.contentDOM.querySelector("button")!);
    handle.append(message(["先頭", ...body, "</details>", "後"], 1), ["reply"]);
    await nextFrame();
    expect(view.contentDOM.textContent).toBe("前先頭OuterResults後");
  });

  it("選択の途中で成立した節だけを開き、前から閉じていた内側の節は閉じたままにする", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = [
      "start",
      "<details><summary>Outer</summary>",
      "選んだ行",
      ...folded,
      "</detail",
      "last",
    ];
    handle.setTail("reply", message(body));
    await nextFrame();
    const heading = () => view.contentDOM.querySelector("button")!;
    fireEvent.click(heading());
    fireEvent.click(heading());
    handle.jumpTo(1);
    view.focus();
    move(view, "V", "5", "j");
    expect(getCM(view)?.getSelection()).toBe(body.join("\n"));
    const complete = [...body.slice(0, -2), "</details>", "last"];
    handle.append(message(complete, 1), ["reply"]);
    await nextFrame();
    expect(
      [...view.contentDOM.querySelectorAll("button")].map((button) => [
        button.textContent,
        button.getAttribute("aria-expanded"),
      ]),
    ).toEqual([
      ["Outer", "true"],
      ["Results", "false"],
    ]);
    expect(getCM(view)?.getSelection()).toBe(complete.join("\n"));
    expect(view.contentDOM.textContent).toBe("前startOuter選んだ行Resultslast");
  });

  it("タグ内の一致は見出しを指し、n と N で後続の一致との間を往復できる", () => {
    const { view } = mount({ lines: message(["before", ...folded, "next details"]) });
    searchDetails(view);
    const positions = [cursorLine(view)];
    for (const key of ["n", "n", "N", "N", "N"]) {
      move(view, key);
      positions.push(cursorLine(view));
    }
    expect(positions).toEqual([2, 2, 5, 2, 2, 5]);
  });

  it("更新を挟んでも同じ見出しにあるタグの検索位置から次と前の一致へ進む", async () => {
    const lines = message(["before", ...folded, "next details"], 1);
    const { view, handle } = mount({ lines });
    searchDetails(view);
    const positions = [cursorLine(view)];
    handle.setTail("reply", message(["続き"]));
    await nextFrame();
    move(view, "n");
    positions.push(cursorLine(view));
    handle.replace(0, 0, [text("前の発言")]);
    await nextFrame();
    move(view, "n");
    positions.push(cursorLine(view));
    move(view, "N");
    handle.replaceAll([text("前の発言"), ...lines]);
    await nextFrame();
    move(view, "N");
    positions.push(cursorLine(view));
    handle.append(message(["新着"], 2));
    await nextFrame();
    move(view, "N");
    positions.push(cursorLine(view));
    expect(positions).toEqual([2, 2, 6, 3, 6]);
  });

  it("タグの次の本文で再取得を挟んでも同じ桁の一致を繰り返さない", async () => {
    const lines = message(["前", ...folded, "next details", "last details"], 1);
    const { view, handle } = mount({ lines });
    searchDetails(view);
    move(view, "n", "n");
    expect(cursorLine(view)).toBe(5);
    handle.replaceAll([...lines]);
    await nextFrame();
    move(view, "n");
    expect(cursorLine(view)).toBe(6);
  });

  it("書きかけの終了タグに一致した後で発言が確定しても、nで次の本文に進める", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const reply = (seq?: number): LineInfo[] => [
      { kind: "speaker", text: "AI", seq },
      ...message([...folded, "next details"], seq),
    ];
    handle.setTail("reply", reply());
    await nextFrame();
    searchDetails(view);
    move(view, "n");
    expect(cursorLine(view)).toBe(3);
    handle.append(reply(1), ["reply"]);
    handle.setTail("reply", reply());
    await nextFrame();
    move(view, "n");
    expect(cursorLine(view)).toBe(6);
  });

  it("発言の先頭と末尾近くに行が補われても、検索した終了タグから次の一致に進む", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = [...folded, "続き", "next details"];
    handle.setTail("reply", message(body));
    await nextFrame();
    searchDetails(view);
    move(view, "n");
    handle.append(message(["補完", ...folded, "続き", "追加", "next details"], 2), ["reply"]);
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 3, ch: 9 });
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 8, ch: 5 });
  });

  it("見出しの途中に文字が補われても検索した summary の終了タグを繰り返さない", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = [...folded, "next summary"];
    handle.setTail("reply", message(body));
    await nextFrame();
    searchDetails(view, "summary");
    move(view, "n");
    handle.append(
      message(
        body.map((row) => row.replace("Results", "New Results")),
        2,
      ),
      ["reply"],
    );
    await nextFrame();
    move(view, "n");
    expect(getCM(view)?.getCursor()).toEqual({ line: 5, ch: 5 });
  });

  it("検索した本文より前の行と文字が補われても同じ発言の同じ一致を指す", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message([...folded, "next one"]));
    await nextFrame();
    searchDetails(view, "one");
    const [start, heading, body, end] = folded;
    handle.append(message(["one", start, heading, "追記" + body, end, "next one"], 2), ["reply"]);
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 4, ch: 2 });
    expect(view.contentDOM.querySelector("button")).toHaveAttribute("aria-expanded", "true");
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 6, ch: 5 });
  });

  it("同じ語が繰り返されても確定した見出しの逆向きの選択を同じ文字に置く", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const reply = (title: string, seq?: number) =>
      message(["<details>", `<summary>${title}</summary>`, "one", "</details>"], seq);
    handle.setTail("reply", reply("one two one"));
    await nextFrame();
    searchDetails(view, "one");
    move(view, "n", "l", "l", "v", "h");
    handle.append(reply("one two extra one", 2), ["reply"]);
    await nextFrame();
    const cm = getCM(view)!;
    expect([cm.getCursor(), cm.getSelection()]).toEqual([{ line: 2, ch: 24 }, "ne"]);
    expect(view.contentDOM.querySelector(".cm-buffer-visual-selection")?.textContent).toBe("ne");
    move(view, "h");
    expect(cm.getSelection()).toBe("one");
  });

  it("確定時に選んだ文字の間に別の文字が入ると、その文字を含めず選択を解く", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(["abc", "def"]));
    await nextFrame();
    handle.jumpTo(1);
    view.focus();
    move(view, "v", "j");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("abc\nd");
    handle.append(message(["abc追加", "def"], 2), ["reply"]);
    await nextFrame();
    expect([cm.state.vim?.visualMode, cm.getSelection()]).toEqual([false, ""]);
  });

  it("矩形より前の桁と行が補われても同じ文字を保ち、上端から伸ばせる", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message([...folded, "abc", "def", "ghi"]));
    await nextFrame();
    handle.jumpTo(7);
    view.focus();
    move(view, "Ctrl-v", "l", "k");
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("de\ngh");
    handle.append(message([...folded, "補完", "00abc", "00def", "00ghi"], 2), ["reply"]);
    await nextFrame();
    expect(cm.getSelection()).toBe("de\ngh");
    move(view, "k");
    expect(cm.getSelection()).toBe("ab\nde\ngh");
  });

  it("行選択の手前で本文を補っても、解除すると選んでいた文字に戻る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(["abc", "def"]));
    await nextFrame();
    handle.jumpTo(1, { column: 1 });
    view.focus();
    move(view, "V");
    handle.append(message(["補完", "追加abc", "def"], 2), ["reply"]);
    await nextFrame();
    const cm = getCM(view)!;
    expect(cm.getSelection()).toBe("追加abc");
    move(view, "Escape");
    expect(cm.getCursor()).toEqual({ line: 2, ch: 3 });
  });

  it("書きかけの見出しの検索位置は札が消えても同じ発言に残り、次と前の一致に進める", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    const body = [...folded, "next Results", "end"];
    handle.setTail("reply", [{ kind: "speaker", text: "AI" }, ...message(body)]);
    await nextFrame();
    handle.jumpTo(0);
    searchDetails(view, "sult");
    const cm = getCM(view)!;
    expect(cm.getCursor()).toEqual({ line: 3, ch: 11 });
    handle.replace(0, 0, [text("追加1"), text("追加2")]);
    handle.append(message(body, 2), ["reply"]);
    handle.setTail("reply", message(body));
    handle.append(message(body, 3), ["reply"]);
    await nextFrame();
    expect(cm.getCursor()).toEqual({ line: 4, ch: 11 });
    move(view, "n");
    expect(cm.getCursor()).toEqual({ line: 7, ch: 7 });
    move(view, "N");
    expect(cm.getCursor()).toEqual({ line: 4, ch: 11 });
  });

  it("本文の逆向きの文字選択と選択色は追記と確定をまたいで残り、別の行も選び直せる", async () => {
    const { view, handle } = mount({ lines: [text("依頼")], followTail: true });
    const body = [...folded, "続き"];
    handle.setTail("reply", [{ kind: "speaker", text: "AI" }, ...message(body)]);
    await nextFrame();
    handle.jumpTo(0);
    searchDetails(view, "one");
    const cm = getCM(view)!;
    const selected = () => [
      cm.getSelection(),
      view.contentDOM.querySelector(".cm-buffer-visual-selection")?.textContent,
    ];
    move(view, "l", "l", "v", "h");
    handle.setTail("reply", [{ kind: "speaker", text: "AI" }, ...message([...body, "追加"])]);
    await nextFrame();
    expect(selected()).toEqual(["ne", "ne"]);
    handle.append(message([...body, "追加"], 2), ["reply"]);
    await nextFrame();
    expect(selected()).toEqual(["ne", "ne"]);
    move(view, "h");
    expect(selected()).toEqual(["one", "one"]);
    move(view, "Escape", "g", "g", "v", "l");
    expect(selected()).toEqual(["依頼", "依頼"]);
  });

  it("書きかけの末尾で選んだ行は同じ行への追記も含めて確定後まで残る", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    handle.setTail("reply", message([...folded, "続き"]));
    await nextFrame();
    view.focus();
    move(view, "V");
    const body = [...folded, "続きです", "最後"];
    handle.setTail("reply", message(body));
    await nextFrame();
    expect(getCM(view)?.getSelection()).toBe("続きです");
    handle.append(message(body, 2), ["reply"]);
    await nextFrame();
    move(view, "j");
    expect(getCM(view)?.getSelection()).toBe("続きです\n最後");
  });

  it("確定前に選んだ矩形は全行が移り、そのまま選択を伸ばせる", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    const body = [...folded, "abc", "def", "ghi"];
    handle.setTail("reply", message(body));
    await nextFrame();
    view.focus();
    move(view, "Ctrl-v", "l", "k");
    handle.append([{ kind: "speaker", text: "AI" }, ...message(body, 2)], ["reply"]);
    await nextFrame();
    expect(getCM(view)?.getSelection()).toBe("de\ngh");
    move(view, "k");
    expect(getCM(view)?.getSelection()).toBe("ab\nde\ngh");
  });

  it("見出しの行を逆向きに選んで確定しても、選択を解くと元の桁に戻る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    const body = [...folded, "after"];
    handle.setTail("reply", message(body));
    await nextFrame();
    handle.jumpTo(5, { column: 2 });
    view.focus();
    move(view, "V", "k");
    handle.append(message(body, 2), ["reply"]);
    await nextFrame();
    move(view, "Escape");
    expect(getCM(view)?.getCursor()).toEqual({ line: 2, ch: 11 });
  });

  it("書きかけが取り消されると、同じ内容の次の発言には選択を移さない", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded));
    await nextFrame();
    handle.jumpTo(1);
    view.focus();
    move(view, "v", "l");
    expect(getCM(view)?.getSelection()).toBe("Re");
    handle.append([], ["reply"]);
    handle.setTail("reply", message(folded));
    await nextFrame();
    expect([getCM(view)?.state.vim?.visualMode, getCM(view)?.getSelection()]).toEqual([false, ""]);
  });

  it("単語はタグを飛ばし、見出しの右端で行頭に戻らない", () => {
    const { view } = mount({ lines: message(["before", ...folded, "after"]) });
    view.focus();
    const pos = () => getCM(view)!.getCursor();
    move(view, "w", "$", "l");
    expect(pos()).toEqual({ line: 2, ch: 15 });
    move(view, "w");
    expect(pos()).toEqual({ line: 5, ch: 0 });
    move(view, "b");
    expect(pos()).toEqual({ line: 2, ch: 9 });
  });

  it("見出しの先頭で左へ移動しても文字選択に開始タグが入らない", () => {
    const { view, handle } = mount({ lines: message(["before", ...folded, "after"]) });
    view.focus();
    handle.jumpTo(1);
    move(view, "v");
    const selections = ["h", "ArrowLeft", "0", "^"].map((key) => {
      move(view, key);
      return getCM(view)?.getSelection();
    });
    expect(selections).toEqual(["R", "R", "R", "R"]);
  });

  it.each(["c", "😀"])(
    "通常の行末の %s から改行へ伸ばした選択は左へ1文字戻っても末尾の文字を含む",
    (last) => {
      const { view } = mount({ lines: [text("ab" + last), text("次")] });
      view.focus();
      move(view, "$", "v", "h", "o", "l", "h");
      expect(getCM(view)?.getSelection()).toBe("b" + last);
    },
  );

  it("e で見出しの絵文字に進み、もう一度押すと閉じた本文を飛ばして次の単語末に進む", () => {
    const { view } = mount({
      lines: message(["<details><summary>ab😀</summary>", "hidden", "</details>", "next"]),
    });
    view.focus();
    const cm = getCM(view)!;
    move(view, "e", "e");
    expect(cm.getCursor()).toEqual({ line: 0, ch: 20 });
    move(view, "e");
    expect(cm.getCursor()).toEqual({ line: 3, ch: 3 });
    move(view, "g", "g", "0", "3", "e");
    expect(cm.getCursor()).toEqual({ line: 3, ch: 3 });
  });

  it("w は結合濁点に止まらず、記号の先頭と次の単語の先頭に順に進む", () => {
    const { view } = mount({ lines: [text("abが! next")] });
    view.focus();
    const cm = getCM(view)!;
    move(view, "l", "l", "w");
    expect(cm.getCursor()).toEqual({ line: 0, ch: 4 });
    move(view, "w");
    expect(cm.getCursor()).toEqual({ line: 0, ch: 6 });
  });

  it("絵文字で終わる単語まで選んでも、続く空白は含めない", () => {
    const { view } = mount({ lines: [text("ab😀 more")] });
    view.focus();
    move(view, "v", "E");
    expect(getCM(view)?.getSelection()).toBe("ab😀");
  });

  it("通常行で単語の末尾の絵文字まで選んでから Esc と v で同じ文字を選べる", () => {
    const { view } = mount({ lines: [text("ab😀"), text("次")] });
    view.focus();
    move(view, "l", "v", "e", "Escape", "v");
    expect(getCM(view)?.getSelection()).toBe("😀");
  });

  it("通常行の末尾の結合文字に移り、左へ1文字戻ると直前の文字を選べる", () => {
    const { view } = mount({ lines: [text("abが"), text("次")] });
    view.focus();
    move(view, "$", "h", "v");
    expect(getCM(view)?.getSelection()).toBe("b");
  });

  it("同じ行の見出しで最後の絵文字に止まり、選択には絵文字の両方の単位が入る", () => {
    const { view } = mount({
      lines: message(["<details><summary>a😀b🧸</summary>", "中", "</details>"]),
    });
    view.focus();
    const cm = getCM(view)!;
    move(view, "$");
    expect(cm.getCursor()).toEqual({ line: 0, ch: 22 });
    move(view, "l", "v", "0");
    expect(cm.getSelection()).toBe("a😀b🧸");
    move(view, "Escape", "0", "v", "l");
    expect(cm.getSelection()).toBe("a😀");
    move(view, "E");
    expect(cm.getSelection()).toBe("a😀b🧸");
  });

  it("同じ行の見出しで E を使うと、末尾の結合文字の先頭に止まる", () => {
    const { view } = mount({
      lines: message(["<details><summary>abが</summary>", "中", "</details>"]),
    });
    view.focus();
    move(view, "E");
    expect(getCM(view)?.getCursor()).toEqual({ line: 0, ch: 20 });
  });

  it("長い行から上下に選択を伸ばすと、見出し末尾の絵文字を含み両端の間の原文を保つ", () => {
    const { view, handle } = mount({
      lines: message([
        "abcdef",
        "<details>",
        "<summary>ab😀</summary>",
        "本文",
        "</details>",
        "abcdef",
      ]),
    });
    view.focus();
    move(view, "4", "l", "v", "j");
    expect(getCM(view)?.getSelection()).toBe("ef\n<details>\n<summary>ab😀");
    move(view, "Escape");
    handle.jumpTo(5, { column: 4 });
    move(view, "v", "k");
    expect(getCM(view)?.getSelection()).toBe("😀</summary>\n本文\n</details>\nabcde");
  });

  it("回数付きの $ は閉じた節の見出しを1行と数えて次の表示行の末尾に進む", () => {
    const { view } = mount({ lines: message(["前", ...folded, "after"]) });
    view.focus();
    move(view, "2", "$");
    expect(getCM(view)?.getCursor()).toEqual({ line: 2, ch: 15 });
    move(view, "0", "v", "2", "$");
    expect(getCM(view)?.getSelection()).toBe("Results</summary>\none\n</details>\nafter");
  });

  it("別行の見出しに付けた印は開閉後も残り、閉じた本文の印だけが隠れる", () => {
    const { view } = mount({
      lines: message(["前", ...folded, "後"]),
      marks: {
        read: () =>
          new Map([
            [2, "?"],
            [3, "!"],
          ]),
        subscribe: () => () => {},
      },
    });
    const marks = () =>
      [...view.dom.querySelectorAll(".cm-gutters .cm-gutterElement span")].map(
        (el) => el.textContent,
      );
    expect(marks()).toEqual(["?"]);
    fireEvent.click(view.contentDOM.querySelector("button")!);
    expect(marks()).toEqual(["?", "!"]);
  });

  it.each([
    ["append", false, 2],
    ["setTail", true, 3],
  ] as const)("%s は末尾の節の最後の表示行から次の追記に追従する", async (kind, open, last) => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    const body = message([open ? "<details open>" : "<details>", ...folded.slice(1)], 2);
    if (kind === "append") handle.append(body);
    else handle.setTail("reply", body);
    await nextFrame();
    expect(cursorLine(view)).toBe(last);
    if (kind === "append") handle.append([text("次")]);
    else handle.setTail("reply", [...body, text("次")]);
    await nextFrame();
    expect(cursorLine(view)).toBe(5);
  });

  it("開いた節の末尾で空行と終了タグを飛ばし、次の書きかけにも追従する", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    handle.append(message(["<details open>", "本文", "", "</details>", "  "], 1));
    await nextFrame();
    expect(cursorLine(view)).toBe(2);
    handle.setTail("reply", message([...folded, ""]));
    await nextFrame();
    expect(cursorLine(view)).toBe(7);
    handle.setTail("reply", message([...folded, "", "続き"]));
    await nextFrame();
    expect(cursorLine(view)).toBe(11);
  });

  it("同じ発言の再取得と追記が重なっても、閉じた節の後の空行で追従が止まらない", async () => {
    const rows = message([...folded, ""], 1);
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    handle.append(rows);
    await nextFrame();
    handle.replaceAll([text("前"), ...rows]);
    handle.append([text("次")]);
    await nextFrame();
    expect(cursorLine(view)).toBe(6);
  });

  it("前方の行の置換と新着が同じ描画に入っても、閉じた末尾から追従する", async () => {
    const { view, handle } = mount({ lines: [text("前")], followTail: true });
    handle.append(message(folded, 1));
    await nextFrame();
    handle.replace(0, 1, [text("変更")]);
    handle.append([text("続き")]);
    await nextFrame();
    expect(cursorLine(view)).toBe(5);
  });

  it("書きかけを別の本文で置き換えたときは、同じ見出しでも初期値に戻す", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded));
    await nextFrame();
    fireEvent.click(view.contentDOM.querySelector("button")!);
    handle.append(
      message(
        folded.map((line) => (line === "one" ? "別の回答" : line)),
        1,
      ),
      ["reply"],
    );
    await nextFrame();
    expect(view.contentDOM.querySelector("button")).toHaveAttribute("aria-expanded", "false");
  });

  it("同じ描画までに連続して確定しても開閉は操作した発言だけに残る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded));
    await nextFrame();
    fireEvent.click(view.contentDOM.querySelector("button")!);
    handle.append(message(folded, 2), ["reply"]);
    handle.setTail("reply", message(folded));
    handle.append(message(folded, 3), ["reply"]);
    await nextFrame();
    expect(
      [...view.contentDOM.querySelectorAll("button")].map((el) => el.getAttribute("aria-expanded")),
    ).toEqual(["true", "false"]);
  });

  it("確定と前方の行の追加と次の発言が重なっても、開いた節は確定した発言だけに残る", async () => {
    const { view, handle } = mount({ lines: [text("前")] });
    handle.setTail("reply", message(folded));
    await nextFrame();
    fireEvent.click(view.contentDOM.querySelector("button")!);
    handle.replace(0, 0, [text("追加")]);
    handle.append(message(folded, 2), ["reply"]);
    handle.setTail("reply", message(folded));
    await nextFrame();
    expect(
      [...view.contentDOM.querySelectorAll("button")].map((el) => el.getAttribute("aria-expanded")),
    ).toEqual(["true", "false"]);
  });
});

describe("末尾の作業中の表示", () => {
  function workingTarget() {
    const snapshot = { data: { conversation: { runState: "working" } } };
    const signals = { online: true, outputTokens: null, samples: [], heldRate: null };
    const session = {
      clock: { now: () => 0, schedule: () => () => {} },
      subscribe: () => () => {},
      snapshot: () => snapshot,
      subscribeWorking: () => () => {},
      workingSnapshot: () => signals,
      eventRecords: () => [],
      receivedThrough: () => 0,
    } as unknown as ConversationSession;
    return { session, source: workingSource(session, fullMotion) };
  }

  it("followTail を渡さないバッファでも、最後に置ける行へスクロールに入れる要求があると、作業中の表示の下端まで画面に入れる", async () => {
    const { view } = mount({ lines: [text("一"), text("二")], working: workingTarget() });
    const host = view.contentDOM.querySelector<HTMLElement>(".cm-working")!;
    const scroll = view.scrollDOM;
    scroll.scrollTop = 0;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this === host) return new DOMRect(0, 0, 0, 500);
      if (this === scroll) return new DOMRect(0, 0, 0, 400);
      return new DOMRect(0, 0, 0, 0);
    });
    const range = EditorSelection.cursor(view.state.doc.length);
    const handlers = view.state.facet(EditorView.scrollHandler);
    act(() => {
      for (const handler of handlers)
        handler(view, range, { x: "nearest", y: "nearest", xMargin: 5, yMargin: 5 });
    });
    await nextFrame();
    await nextFrame();
    expect({ registered: handlers.length > 0, scrollTop: scroll.scrollTop }).toEqual({
      registered: true,
      scrollTop: 100,
    });
  });

  function fakeResize() {
    const observed = new Map<Element, () => void>();
    const Original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        observed.set(target, () => this.callback([], this as unknown as ResizeObserver));
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
    } as unknown as typeof ResizeObserver;
    return {
      observed: () => [...observed.keys()],
      run: (target: Element) => {
        const callback = observed.get(target);
        if (!callback) throw new Error("観測されていない要素です");
        act(() => callback());
      },
      restore: () => {
        globalThis.ResizeObserver = Original;
      },
    };
  }

  function mockTailRects(state: {
    scrollerWidth?: () => number;
    scrollerHeight: () => number;
    workingTop: () => number;
    workingHeight: () => number;
    lastLineTop: () => number;
  }) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("cm-scroller"))
        return new DOMRect(0, 0, state.scrollerWidth?.() ?? 400, state.scrollerHeight());
      if (this.classList.contains("cm-working"))
        return new DOMRect(0, state.workingTop(), 0, state.workingHeight());
      if (this.classList.contains("cm-line") && this.textContent === "三")
        return new DOMRect(0, state.lastLineTop(), 0, 24);
      return new DOMRect(0, 0, 0, 0);
    });
  }

  it("末尾について行くとき、作業中の表示が後から出てきても画面の下端まで見える", async () => {
    const resize = fakeResize();
    try {
      let workingHeight = 0;
      mockTailRects({
        scrollerHeight: () => 400,
        workingTop: () => 400,
        workingHeight: () => workingHeight,
        lastLineTop: () => 376,
      });
      const { handle, view } = mount({
        lines: [text("一"), text("二")],
        followTail: true,
        working: workingTarget(),
      });
      const host = view.contentDOM.querySelector<HTMLElement>(".cm-working")!;
      handle.jumpTo(1);
      handle.append([text("三")]);
      await nextFrame();
      await nextFrame();
      workingHeight = 24;
      resize.run(host);
      await nextFrame();
      await nextFrame();

      expect({
        observed: resize.observed().includes(host) && resize.observed().includes(view.scrollDOM),
        scrollTop: view.scrollDOM.scrollTop,
      }).toEqual({ observed: true, scrollTop: 24 });
    } finally {
      resize.restore();
    }
  });

  it("末尾について行くとき、画面の下端が縮んでも末尾の行が見えたままになる", async () => {
    const resize = fakeResize();
    try {
      let scrollerHeight = 400;
      mockTailRects({
        scrollerHeight: () => scrollerHeight,
        workingTop: () => 400,
        workingHeight: () => 0,
        lastLineTop: () => 376,
      });
      const { handle, view } = mount({
        lines: [text("一"), text("二")],
        followTail: true,
        working: workingTarget(),
      });
      handle.jumpTo(1);
      handle.append([text("三")]);
      await nextFrame();
      await nextFrame();
      scrollerHeight = 372;
      resize.run(view.scrollDOM);
      await nextFrame();
      await nextFrame();

      expect(view.scrollDOM.scrollTop).toBe(28);
    } finally {
      resize.restore();
    }
  });

  it("幅だけが変わったときは、末尾の行が見えていてもスクロールしない", async () => {
    const resize = fakeResize();
    try {
      let scrollerWidth = 400;
      mockTailRects({
        scrollerWidth: () => scrollerWidth,
        scrollerHeight: () => 400,
        workingTop: () => 400,
        workingHeight: () => 24,
        lastLineTop: () => 376,
      });
      const { handle, view } = mount({
        lines: [text("一"), text("二")],
        followTail: true,
        working: workingTarget(),
      });
      handle.jumpTo(1);
      handle.append([text("三")]);
      await nextFrame();
      await nextFrame();
      scrollerWidth = 200;
      resize.run(view.scrollDOM);
      await nextFrame();
      await nextFrame();

      expect(view.scrollDOM.scrollTop).toBe(0);
    } finally {
      resize.restore();
    }
  });

  it("上へスクロールして末尾の行が見えていないときは、大きさが変わっても表示を動かさない", async () => {
    const resize = fakeResize();
    try {
      mockTailRects({
        scrollerHeight: () => 400,
        workingTop: () => 1200,
        workingHeight: () => 24,
        lastLineTop: () => 1200,
      });
      const { handle, view } = mount({
        lines: [text("一"), text("二")],
        followTail: true,
        working: workingTarget(),
      });
      const host = view.contentDOM.querySelector<HTMLElement>(".cm-working")!;
      handle.jumpTo(1);
      handle.append([text("三")]);
      await nextFrame();
      await nextFrame();
      resize.run(host);
      await nextFrame();
      await nextFrame();

      expect(view.scrollDOM.scrollTop).toBe(0);
    } finally {
      resize.restore();
    }
  });
});

describe("差分の行の中で変わった部分の濃い地の色", () => {
  it("追加と削除の行の変わった範囲にだけ濃い地の色の印を付け、行の地には付けない", () => {
    const { view } = mount({
      lines: [
        { kind: "add", text: "0123456789", diffRanges: [{ from: 2, to: 8 }] },
        { kind: "del", text: "abcdefghij", diffRanges: [{ from: 1, to: 4 }] },
        { kind: "code", text: "klmnopqrst", diffRanges: [{ from: 2, to: 5 }] },
      ],
    });
    const strong = decorations(view.state).filter(
      (item) => item.class.includes(ADD_STRONG) || item.class.includes(DEL_STRONG),
    );

    expect(strong).toEqual([
      { from: 2, to: 8, class: ADD_STRONG },
      { from: 12, to: 15, class: DEL_STRONG },
    ]);
    expect(view.state.doc.toString()).toBe("0123456789\nabcdefghij\nklmnopqrst");
  });

  it("検索の一致の範囲で濃い範囲を分け、検索の一致を内側に出す", () => {
    const { view } = mount({
      lines: [
        {
          kind: "add",
          text: "0123456789",
          diffRanges: [{ from: 2, to: 8 }],
          highlights: [{ from: 4, to: 6 }],
        },
      ],
    });
    const marks = decorations(view.state).filter(
      (item) => item.class.includes(ADD_STRONG) || item.class.includes(SEARCH_HIGHLIGHT),
    );

    expect(marks).toEqual([
      { from: 2, to: 4, class: ADD_STRONG },
      { from: 4, to: 6, class: SEARCH_HIGHLIGHT },
      { from: 6, to: 8, class: ADD_STRONG },
    ]);
    expect(view.contentDOM.querySelector(".cm-line")?.innerHTML).toBe(
      '01<span class="cm-add-strong">23</span><span class="cm-search-highlight">45</span><span class="cm-add-strong">67</span>89',
    );
  });

  it("検索の一致の範囲が濃い範囲より広いときも、検索の一致の文字の地を検索の色にする", () => {
    const { view } = mount({
      lines: [
        {
          kind: "add",
          text: "0123456789",
          diffRanges: [{ from: 3, to: 5 }],
          highlights: [{ from: 1, to: 9 }],
        },
      ],
    });
    const marks = decorations(view.state).filter(
      (item) => item.class.includes(ADD_STRONG) || item.class.includes(SEARCH_HIGHLIGHT),
    );

    expect(marks).toEqual([{ from: 1, to: 9, class: SEARCH_HIGHLIGHT }]);
    expect(view.contentDOM.querySelector(".cm-line")?.innerHTML).toBe(
      '0<span class="cm-search-highlight">12345678</span>9',
    );
  });
});

describe("一致した単語の印", () => {
  it("印は一致した文字の範囲にだけ付き、行の地には付けない", () => {
    const { view } = mount({
      lines: [text("在庫が足りない", { highlights: [{ from: 0, to: 2 }] }), text("在庫の確認")],
    });
    const marks = decorations(view.state).filter((item) => item.class.includes(SEARCH_HIGHLIGHT));
    expect(marks).toEqual([{ from: 0, to: 2, class: SEARCH_HIGHLIGHT }]);
    expect(lineClasses(view.state, 0)).not.toContain(SEARCH_HIGHLIGHT);
    expect(lineClasses(view.state, 1)).not.toContain(SEARCH_HIGHLIGHT);
  });
});

describe("先頭への行の追加と先頭に達したとき", () => {
  const lineHeight = 24;
  function mockLineBlocks() {
    vi.spyOn(EditorView.prototype, "lineBlockAt").mockImplementation(function (
      this: EditorView,
      pos: number | { from: number; to: number },
    ) {
      const at = typeof pos === "number" ? pos : pos.from;
      const index = this.state.doc.lineAt(at).number - 1;
      const line = this.state.doc.line(index + 1);
      return {
        from: line.from,
        to: line.to,
        top: index * lineHeight,
        bottom: (index + 1) * lineHeight,
        height: lineHeight,
      } as never;
    });
    vi.spyOn(EditorView.prototype, "lineBlockAtHeight").mockImplementation(function (
      this: EditorView,
      height: number,
    ) {
      const index = Math.max(
        0,
        Math.min(this.state.doc.lines - 1, Math.floor(height / lineHeight)),
      );
      return this.lineBlockAt(this.state.doc.line(index + 1).from);
    });
  }
  it("先頭に行を足してもカーソルは同じ記録の行に残り、表示の先頭の記録も変わらず、先頭に達すると 1 回知らせる", async () => {
    mockLineBlocks();
    const onTopReached = vi.fn();
    const { handle, view } = mount({
      lines: [
        text("一", { id: "1", seq: 1 }),
        text("二", { id: "2", seq: 2 }),
        text("三", { id: "3", seq: 3 }),
      ],
      onTopReached,
    });
    handle.jumpTo(1);
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("二");
    view.scrollDOM.scrollTop = lineHeight;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).not.toHaveBeenCalled();

    handle.prepend([text("零", { id: "0", seq: 0 }), text("一の前", { id: "00", seq: -1 })]);
    await nextFrame();

    expect({
      doc: view.state.doc.toString(),
      cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({
      doc: "零\n一の前\n一\n二\n三",
      cursor: "二",
      scrollTop: lineHeight * 3,
    });

    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).toHaveBeenCalledTimes(1);
    view.scrollDOM.scrollTop = lineHeight;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).toHaveBeenCalledTimes(2);
  });

  it("先頭行の先頭にカーソルがあるときも prepend で同じ記録の行に残り、1 回の dispatch で収まる", async () => {
    const { handle, view } = mount({
      lines: [text("一", { seq: 1 }), text("二", { seq: 2 })],
    });
    handle.jumpTo(0);
    const dispatch = vi.spyOn(view, "dispatch");

    handle.prepend([text("零", { seq: 0 }), text("前", { seq: -1 })]);
    await nextFrame();
    expect({
      line: cursorLine(view),
      text: view.state.doc.lineAt(view.state.selection.main.head).text,
      selectionDispatches: dispatch.mock.calls.filter(
        ([spec]) => spec !== undefined && "selection" in spec && spec.selection !== undefined,
      ).length,
    }).toEqual({ line: 2, text: "一", selectionDispatches: 0 });
  });

  it("最初の位置を指定して開いた直後は、表示の先頭が 0 のスクロールで onTopReached を呼ばず、上へ戻ると呼ぶ", () => {
    mockLineBlocks();
    const onTopReached = vi.fn();
    const { view } = mount({
      lines: [text("一"), text("二"), text("三"), text("四"), text("五")],
      startTopLine: 3,
      onTopReached,
    });
    const scroll = (value: number) => {
      view.scrollDOM.scrollTop = value;
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    };

    scroll(0);
    expect(onTopReached).not.toHaveBeenCalled();

    scroll(lineHeight * 2);
    scroll(0);
    expect(onTopReached).not.toHaveBeenCalled();

    scroll(lineHeight * 2);
    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    scroll(0);
    expect(onTopReached).toHaveBeenCalledTimes(1);
  });

  it("タップと下方向のスワイプでは先頭到達の読み込みを呼ばず、上へスワイプして先頭に達すると呼ぶ", () => {
    mockLineBlocks();
    const onTopReached = vi.fn();
    const { view } = mount({
      lines: [text("一"), text("二"), text("三"), text("四"), text("五")],
      onTopReached,
    });
    const point = (clientY: number) => ({ clientY });
    const scroll = () => {
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    };

    fireEvent.touchStart(view.scrollDOM, { touches: [point(300)], changedTouches: [point(300)] });
    fireEvent.touchEnd(view.scrollDOM, { touches: [], changedTouches: [point(300)] });
    scroll();
    expect(onTopReached).not.toHaveBeenCalled();

    fireEvent.touchStart(view.scrollDOM, { touches: [point(300)], changedTouches: [point(300)] });
    fireEvent.touchMove(view.scrollDOM, { touches: [point(200)], changedTouches: [point(200)] });
    scroll();
    expect(onTopReached).not.toHaveBeenCalled();

    fireEvent.touchStart(view.scrollDOM, { touches: [point(200)], changedTouches: [point(200)] });
    fireEvent.touchMove(view.scrollDOM, { touches: [point(300)], changedTouches: [point(300)] });
    scroll();
    expect(onTopReached).toHaveBeenCalledTimes(1);
  });

  it("上へスクロールして armed にしたあと place や prepend で先頭へ移っても onTopReached を呼ばない", async () => {
    mockLineBlocks();
    const onTopReached = vi.fn();
    const { handle, view } = mount({
      lines: [text("一"), text("二"), text("三"), text("四"), text("五")],
      onTopReached,
    });

    view.scrollDOM.scrollTop = lineHeight * 2;
    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    handle.place!({ line: 0, column: 0, topLine: 0 });
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).not.toHaveBeenCalled();

    view.scrollDOM.scrollTop = lineHeight * 2;
    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    handle.prepend([text("前")]);
    await nextFrame();
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).not.toHaveBeenCalled();
  });

  it("下方向の wheel だけでは armed にならず、上へスクロールして先頭に達すると呼ばれる", () => {
    mockLineBlocks();
    const onTopReached = vi.fn();
    const { view } = mount({
      lines: [text("一"), text("二"), text("三"), text("四"), text("五")],
      onTopReached,
    });

    view.scrollDOM.scrollTop = lineHeight * 2;
    fireEvent.wheel(view.scrollDOM, { deltaY: 1 });
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).not.toHaveBeenCalled();

    view.scrollDOM.scrollTop = lineHeight * 2;
    fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    view.scrollDOM.scrollTop = 0;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(onTopReached).toHaveBeenCalledTimes(1);
  });

  it("先頭に行を足してもビジュアル選択は選んだ範囲のまま残る", async () => {
    const { handle, view } = mount({
      lines: [text("一", { seq: 1 }), text("あいうえお", { seq: 2 }), text("三", { seq: 3 })],
    });
    handle.jumpTo(1);
    view.focus();
    for (const key of ["v", "l", "l"]) fireEvent.keyDown(view.contentDOM, { key });
    const selected = view.state.doc.sliceString(
      view.state.selection.main.from,
      view.state.selection.main.to,
    );
    expect(view.state.selection.main.empty).toBe(false);

    handle.prepend([text("零", { seq: 0 }), text("前", { seq: -1 })]);
    await nextFrame();

    const selection = view.state.selection.main;
    expect({
      visual: getCM(view)?.state.vim?.visualMode === true,
      empty: selection.empty,
      selected: view.state.doc.sliceString(selection.from, selection.to),
      line: view.state.doc.lineAt(selection.head).text,
      original: selected,
    }).toEqual({
      visual: true,
      empty: false,
      selected,
      line: "あいうえお",
      original: "あいう",
    });
  });

  it("全体を置き換えるときに表示の先頭の行を指定すると、その行を先頭に戻す", async () => {
    mockLineBlocks();
    const { handle, view } = mount({
      lines: [
        text("一", { id: "1" }),
        text("二", { id: "2" }),
        text("三", { id: "3" }),
        text("四", { id: "4" }),
        text("五", { id: "5" }),
      ],
    });
    view.scrollDOM.scrollTop = lineHeight * 3;

    handle.replaceAll(
      [
        text("零", { id: "0" }),
        text("一", { id: "1" }),
        text("二", { id: "2" }),
        text("三", { id: "3" }),
        text("四", { id: "4" }),
      ],
      { position: { line: 3, column: 1 }, topLine: 2 },
    );
    await nextFrame();

    const line = view.state.doc.lineAt(view.state.selection.main.head);
    expect({
      cursorLine: cursorLine(view),
      cursorText: line.text,
      cursorColumn: view.state.selection.main.head - line.from,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({
      cursorLine: 3,
      cursorText: "三",
      cursorColumn: 1,
      scrollTop: lineHeight * 2,
    });
  });

  it("検索のキーは beforeSearch が終わるまで検索を始めず、待つあいだのキーを溜めず、失敗したら始めない", async () => {
    let resolve = () => {};
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const beforeSearch = vi.fn(() => pending);
    const { view } = mount({
      lines: [text("一"), text("二")],
      beforeSearch,
    });
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "/" });
    expect(view.dom.querySelector(".cm-vim-panel input")).toBeNull();
    fireEvent.keyDown(view.contentDOM, { key: "j" });
    resolve();
    await nextFrame();

    expect({
      calls: beforeSearch.mock.calls.length,
      panel: view.dom.querySelector(".cm-vim-panel input") !== null,
      cursor: cursorLine(view),
    }).toEqual({ calls: 1, panel: true, cursor: 0 });
  });

  it("beforeSearch が失敗したら検索を始めない", async () => {
    const beforeSearch = vi.fn(async () => {
      throw new Error("失敗");
    });
    const { view } = mount({
      lines: [text("一"), text("二")],
      beforeSearch,
    });
    view.focus();
    fireEvent.keyDown(view.contentDOM, { key: "/" });
    await nextFrame();

    expect({
      calls: beforeSearch.mock.calls.length,
      panel: view.dom.querySelector(".cm-vim-panel input") !== null,
    }).toEqual({ calls: 1, panel: false });
  });

  it("復元した検索も beforeSearch が終わるまで始めない", async () => {
    let resolve = () => {};
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const { handle, view } = mount({
      lines: [text("一"), text("二")],
      beforeSearch: () => pending,
    });
    handle.restoreSearch!("二");
    expect(getCM(view)?.state.vim?.searchState_?.getQuery()).toBeUndefined();
    resolve();
    await nextFrame();

    expect(getCM(view)?.state.vim?.searchState_?.getQuery()?.source).toBe("二");
  });
});
