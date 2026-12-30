import { markdownPreview } from "../lib/files/markdown-decorations";
import { helpLines } from "./help-lines";
import { StrictMode, type ReactNode } from "react";
import { deferred } from "../deferred.test-support";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { getCM, Vim } from "@replit/codemirror-vim";
import { EditorView } from "@codemirror/view";
import { Buffer, type BufferHandle, type BufferProps } from "./Buffer";
import { App } from "../App";
import { Tree } from "../components/tree";
import { createConversationApi } from "../lib/conversation/api";
import { createBrowserController } from "../lib/browser";
import { inboxFixture, pageOptions } from "../lib/inbox.test-support";
import { InboxPage } from "../pages/inbox";
import { ProjectPage } from "../pages/project";
import { createNavigation } from "../shell/navigation";
import { Layout } from "./Layout";
import { Frame } from "./Frame";
import { Skeleton } from "../shell/loading";
import { BufferController, NOTIFICATIONS_SIDE } from "./controller";
import { PositionStore } from "./position-store";
import { layoutIds, layoutRects } from "./window-layout";
import type { KeymapConfig, KeymapEntry } from "./keymap/registry";
import type { LineInfo } from "./line";
import { lineView } from "../items/item-window.test-support";
import { ConversationLinks, linksTitle, linksView } from "./right-links.test-support";
import { fullMotion } from "../components/working-line";

const lines: LineInfo[] = [
  { kind: "text", text: "本文" },
  { kind: "menu", text: "保存  内容を保存する", action: "save" },
  { kind: "menu", text: "削除  内容を削除する", action: "delete" },
];
function mount(
  controller: BufferController,
  value = lines,
  props: {
    right?: boolean;
    view?: string;
    side?: "main" | "list" | "table";
    treeLines?: LineInfo[];
    display?: BufferProps["display"];
    conversation?: boolean;
  } = {},
) {
  const handles: BufferHandle[] = [];
  const result = render(
    <Layout
      controller={controller}
      renderRight={() => (
        <Frame title="目次" side="right">
          <Buffer
            side="right"
            lines={[{ kind: "text", text: "章" }]}
            onReady={(h) => handles.push(h)}
          />
        </Frame>
      )}
      tree={
        <Frame title="ツリー" side="tree">
          <Buffer
            side="tree"
            lines={props.treeLines ?? [{ kind: "text", text: "一覧" }]}
            onReady={(h) => handles.push(h)}
          />
        </Frame>
      }
      main={
        <Frame title="会話" side={props.side ?? "main"}>
          <Buffer
            side={props.side ?? "main"}
            viewName={props.view}
            display={props.display}
            conversation={props.conversation}
            lines={value}
            onReady={(h) => handles.push(h)}
          />
        </Frame>
      }
      right={
        props.right ? (
          <Frame title="目次" side="right">
            <Buffer
              side="right"
              lines={[{ kind: "text", text: "章" }]}
              onReady={(h) => handles.push(h)}
            />
          </Frame>
        ) : undefined
      }
    />,
  );
  const views = [...result.container.querySelectorAll<HTMLElement>(".cm-editor")].map((node) =>
    EditorView.findFromDOM(node)!,
  );
  act(() => lineView(screen.getByRole("region", { name: "会話" })).focus());
  return { ...result, views, handles };
}
function key(view: EditorView, value: string, ctrlKey = false, extra = {}) {
  act(() => {
    fireEvent.keyDown(view.contentDOM, { key: value, ctrlKey, ...extra });
  });
}
function promptView(): EditorView {
  return EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" })!)!;
}
function register(controller: BufferController, name: string, run = vi.fn(), extra = {}) {
  controller.actions.register({
    name,
    label: name,
    group: "そのほか",
    where: "会話",
    run,
    ...extra,
  });
  return run;
}

it.each([{ shape: "隠した記号の無い行", rows: ["前の行", "  plain 行"], line: 1, column: 2 }])(
  "（US-024）:<数> で Markdown の $shape へ移ると、行頭の空白を除いた最初の見えている文字に置く",
  async ({ rows, line: expected, column }) => {
    const controller = new BufferController();
    const { views } = mount(
      controller,
      rows.map((text) => ({ kind: "text" as const, text, seq: 1, markdown: true })),
    );
    const view = views[1];

    await act(() => controller.command("2"));

    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    expect({ line: line.number - 1, column: head - line.from }).toEqual({
      line: expected,
      column,
    });
  },
);

it("Vim検索の入力欄はフォーカスを保ち、検索のEnterでは行を開かない", () => {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  const { views } = mount(controller, [
    { kind: "text", text: "先頭", target: { url: "/first" } },
    { kind: "text", text: "予約A", target: { url: "/a" } },
    { kind: "text", text: "予約B", target: { url: "/b" } },
  ]);
  const view = views[1];
  key(view, "/");
  const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  expect(input).toHaveFocus();
  fireEvent.input(input, { target: { value: "予約" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  key(view, "n");
  expect(controller.currentLine()?.text).toBe("予約B");
  expect(navigate.mock.calls).toEqual([]);
  key(view, "Enter");
  expect(navigate.mock.calls).toEqual([["/b"]]);
});

it("所属を確認中に右が消え、主へフォーカスを移せなくても確認後に主へ戻る", () => {
  const controller = new BufferController();
  const { views } = mount(controller, lines, { right: true });
  act(() => controller.focus("right"));
  const blocked = vi.spyOn(views[1], "focus").mockImplementation(() => {});
  const release = controller.subscribe(() => controller.focusMainFromRight());
  try {
    act(() => controller.focusMainFromRight());
  } finally {
    release();
    blocked.mockRestore();
  }
  act(() => controller.restoreWindowFocus());
  expect(views[1].contentDOM).toHaveFocus();
});

it("表示できなくなった右から開いたコマンド行は、文と入力フォーカスを保ってから主へ戻る", () => {
  const controller = new BufferController();
  const { views } = mount(controller, lines, { right: true });
  act(() => controller.focus("right"));
  key(views[2], ":");
  const command = screen.getByRole("textbox", { name: "コマンド" });
  fireEvent.change(command, { target: { value: "保つコマンド" } });

  act(() => controller.focusMainFromRight());
  expect(command).toHaveFocus();
  expect(command).toHaveValue("保つコマンド");
  expect(controller.snapshot().active).toBe("main");
  fireEvent.keyDown(command, { key: "Escape" });

  expect(views[1].contentDOM).toHaveFocus();
});

it("右が表示できなくなった相談を送信中にツリーを選ぶと、送信後もツリーを操作できる", async () => {
  const controller = new BufferController();
  const { views } = mount(controller, lines, { right: true });
  let finish = () => {};
  const sending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  act(() => {
    controller.focus("right");
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      initialText: "選んだ相談",
      submit: () => sending,
      close: () => {},
    });
    controller.focusMainFromRight();
  });
  const prompt = screen.getByRole("textbox", { name: "指示" });
  expect(prompt).toHaveFocus();
  expect(prompt).toHaveTextContent("選んだ相談");
  let submission: Promise<boolean>;
  act(() => {
    submission = controller.submitPrompt("選んだ相談");
    controller.focus("tree");
  });
  await act(async () => {
    finish();
    await submission;
  });

  expect(views[0].contentDOM).toHaveFocus();
  expect(prompt).not.toBeInTheDocument();
});

it("表示できなくなった右で始めた確認をやめると、主に戻る", () => {
  const controller = new BufferController();
  const { views } = mount(controller, lines, { right: true });
  const run = vi.fn();
  act(() => {
    controller.focus("right");
    controller.confirm("実行しますか?", controller.context(), run);
    controller.focusMainFromRight();
  });
  key(views[1], "n");

  expect(views[1].contentDOM).toHaveFocus();
  expect(run).not.toHaveBeenCalled();
});

describe("メニューと確認", () => {
  it("カーソルの行と番号で選んだ行を実行し、無い番号は知らせる", async () => {
    const controller = new BufferController();
    const save = register(controller, "save");
    const remove = register(controller, "delete");
    const { views, handles } = mount(controller);
    const view = views[1];
    act(() => handles[1].jumpTo(1));
    key(view, "Enter");
    await act(async () => {});
    expect(save).toHaveBeenCalledTimes(1);
    key(view, "2");
    key(view, "Enter");
    await act(async () => {});
    expect(remove).toHaveBeenCalledTimes(1);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
    key(view, "9");
    key(view, "Enter");
    expect(screen.getByRole("alert").textContent).toBe("! 9 番の操作は、この画面にありません");
    expect(remove).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["見えていれば表示は動かさず", { top: 100, bottom: 124 }, 0],
    ["見えていなければ見える位置まで最小限だけスクロールする", { top: 500, bottom: 524 }, 129],
  ] as const)(
    "バッファのウィンドウでメニューの行を番号 + Enter で実行すると、その行が%s",
    async (_label, box, scrollTop) => {
      const controller = new BufferController();
      register(controller, "delete");
      const { views } = mount(controller, [
        { kind: "text", text: "本文" },
        { kind: "menu", text: "削除  内容を削除する", action: "delete" },
      ]);
      const view = views[1];
      const scroll = view.scrollDOM;
      scroll.style.overflowY = "auto";
      Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 10_000 });
      Object.defineProperty(scroll, "offsetHeight", { configurable: true, value: 400 });
      Object.defineProperty(scroll, "offsetWidth", { configurable: true, value: 400 });
      const boxes: Record<string, { top: number; bottom: number }> = {
        本文: { top: 0, bottom: 24 },
        "1  削除": box,
      };
      const boxOf = (element: Element) =>
        element.classList.contains("cm-line") && view.contentDOM.contains(element)
          ? boxes[element.textContent ?? ""]
          : undefined;
      const rectOf = (value: { top: number; bottom: number }) =>
        new DOMRect(100, value.top - scroll.scrollTop, 100, value.bottom - value.top);
      const rangeSpy = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (
        this: Range,
      ) {
        const node = this.startContainer;
        const element = node instanceof Element ? node : node.parentElement;
        const line = element?.closest(".cm-line");
        const value = line ? boxOf(line) : undefined;
        const rect = value ? rectOf(value) : new DOMRect(0, 0, 0, 0);
        return Object.assign([rect], { item: () => rect }) as unknown as DOMRectList;
      });
      const rectSpy = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          if (this === scroll) return new DOMRect(0, 0, 400, 400);
          const value = boxOf(this);
          return value ? rectOf(value) : new DOMRect(0, 0, 0, 0);
        });
      try {
        key(view, "1");
        key(view, "Enter");
        for (let frame = 0; frame < 2; frame += 1)
          await act(async () => {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          });
      } finally {
        rangeSpy.mockRestore();
        rectSpy.mockRestore();
      }

      expect({
        cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
        scrollTop: scroll.scrollTop,
      }).toEqual({ cursor: "1  削除  内容を削除する", scrollTop });
    },
  );
  it.each(["n", "Escape", "変換中"])(
    "確認の %s は中止して確認を消し、メッセージを出さず、y だけ実行する",
    async (cancel) => {
      const controller = new BufferController();
      const remove = register(controller, "delete", vi.fn(), { confirm: "削除しますか?" });
      const { views } = mount(controller);
      const view = views[1];
      key(view, "2");
      key(view, "Enter");
      expect(screen.getByLabelText("操作の確認").textContent).toBe("削除しますか? (y / n)");
      key(view, cancel, false, { isComposing: cancel === "変換中" });
      expect({
        confirmation: screen.queryByLabelText("操作の確認"),
        message: controller.snapshot().notice,
      }).toEqual({ confirmation: null, message: null });
      expect(remove).toHaveBeenCalledTimes(0);
      key(view, "Enter");
      key(view, "y");
      await act(async () => {});
      expect(remove).toHaveBeenCalledTimes(1);
    },
  );
  it("処理中は同じウィンドウの Enter を重ねず Spinner を出し、別のボタンをクリックしても操作先を変えない", async () => {
    let finish = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const controller = new BufferController();
    const save = register(
      controller,
      "save",
      vi.fn(() => pending),
    );
    const { views } = mount(controller);
    const view = views[1];
    key(view, "1");
    key(view, "Enter");
    key(view, "Enter");
    expect(screen.getByRole("progressbar", { name: "操作の実行中" })).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
    await userEvent.click(view.contentDOM.querySelectorAll(".cm-menu-name")[1]);
    await act(async () => finish());
    key(view, "Enter");
    await act(async () => {});
    expect(save).toHaveBeenCalledTimes(2);
  });
  it("メニューの行の h / l で隣のメニューの行へ移り、端のボタンでは動かず、メニューの行の外の h / l は文字に沿って動く", () => {
    const controller = new BufferController();
    const { views, handles } = mount(controller);
    const view = views[1];
    const caret = () => {
      const { head } = view.state.selection.main;
      const line = view.state.doc.lineAt(head);
      return [line.number, head - line.from];
    };
    const moves: number[][] = [caret()];
    for (const value of ["l", "h"]) {
      key(view, value);
      moves.push(caret());
    }
    act(() => handles[1].jumpTo(1));
    for (const value of ["h", "l", "l", "h"]) {
      key(view, value);
      moves.push(caret());
    }

    expect(moves).toEqual([
      [1, 0],
      [1, 1],
      [1, 0],
      [2, 0],
      [3, 0],
      [3, 0],
      [2, 0],
    ]);
  });

  it("本文で番号を打ちかけて別のボタンの名前を押すと、離したときと続く Enter でそのボタンを一度ずつ実行する", async () => {
    const controller = new BufferController();
    const save = register(controller, "save");
    const remove = register(controller, "delete");
    const { views } = mount(controller);
    const view = views[1];
    const user = userEvent.setup();
    vi.spyOn(view, "posAndSideAtCoords").mockReturnValue({
      pos: view.state.doc.line(3).from + 3,
      assoc: 1,
    });

    key(view, "1");
    await user.pointer({
      target: view.contentDOM.querySelectorAll(".cm-menu-name")[1],
      keys: "[MouseLeft>]",
    });
    expect(controller.context().line).toBe(0);
    await user.pointer("[/MouseLeft]");
    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([0, 1]);
    key(view, "Enter");
    await act(async () => {});
    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([0, 2]);
  });

  it("押したボタンから外へドラッグして戻しても実行せず、元の番号で Enter を押せる", async () => {
    const controller = new BufferController();
    const save = register(controller, "save");
    const remove = register(controller, "delete");
    const { views, handles } = mount(controller);
    const view = views[1];
    act(() => handles[1].jumpTo(2));
    const user = userEvent.setup();
    const [first, second] = view.contentDOM.querySelectorAll(".cm-menu-button");
    vi.spyOn(view, "posAndSideAtCoords").mockReturnValue({
      pos: view.state.doc.line(3).from,
      assoc: 1,
    });

    key(view, "1");
    await user.pointer([
      { target: second, keys: "[MouseLeft>]" },
      { target: first },
      { target: second, keys: "[/MouseLeft]" },
    ]);
    key(view, "Enter");
    await act(async () => {});

    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([1, 0]);
  });

  it.each([
    { changed: "動作", change: { action: "next" }, after: [0, 1] },
    { changed: "質問", change: { seq: 2 }, after: [1, 0] },
  ])(
    "ボタンを押している間に同じ名前で $changed が替わると中止し、改めて押したときだけ実行する",
    async ({ change, after }) => {
      const controller = new BufferController();
      const save = register(controller, "save");
      const next = register(controller, "next");
      const original = { ...lines[1], seq: 1 };
      const { views, handles } = mount(controller, [lines[0], original]);
      const view = views[1];
      const button = () => view.contentDOM.querySelector(".cm-menu-button")!;

      fireEvent.mouseDown(button());
      act(() => handles[1].replaceAll([lines[0], { ...original, ...change }]));
      fireEvent.mouseUp(button());
      fireEvent.click(button());
      await act(async () => {});
      expect([save.mock.calls.length, next.mock.calls.length]).toEqual([0, 0]);

      await userEvent.click(button());
      expect([save.mock.calls.length, next.mock.calls.length]).toEqual(after);
    },
  );

  it("番号の入力後、押したボタンを離すまでに本文だけが更新されても、そのボタンを実行し、続く Enter にも番号を渡さない", async () => {
    const controller = new BufferController();
    const save = register(controller, "save");
    const remove = register(controller, "delete");
    const { views, handles } = mount(controller);
    const view = views[1];
    act(() => handles[1].jumpTo(2));
    const user = userEvent.setup();
    key(view, "1");
    await user.pointer({
      target: view.contentDOM.querySelectorAll(".cm-menu-number")[1],
      keys: "[MouseLeft>]",
    });
    act(() => handles[1].replaceAll([{ kind: "text", text: "新しい本文" }, ...lines.slice(1)]));
    await user.pointer("[/MouseLeft]");
    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([0, 1]);
    key(view, "Enter");
    await act(async () => {});
    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([0, 2]);
  });

  it("番号入力後のダブルクリックは見出しやボタンの余白で隣の操作を呼ばず、本文ならその行を開く", async () => {
    const controller = new BufferController();
    const open = vi.fn();
    const save = register(controller, "save");
    const { views, handles } = mount(controller, [
      { ...lines[0], open },
      { kind: "heading", text: "操作" },
      lines[1],
    ]);
    const view = views[1];
    act(() => handles[1].jumpTo(2));

    for (const row of [".cm-kind-heading", ".cm-menu", ".cm-kind-text"]) {
      key(view, "1");
      fireEvent.doubleClick(view.contentDOM.querySelector(row)!);
      await act(async () => {});
    }

    expect(save).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  it("メニューの行のボタンを 1 回クリックすると、カーソルがそのボタンへ移ってその動作が実行され、ダブルクリックの 2 回目では実行されない", async () => {
    const controller = new BufferController();
    const save = register(controller, "save");
    const remove = register(controller, "delete");
    const { views } = mount(controller);
    const view = views[1];
    const second = () => view.contentDOM.querySelectorAll(".cm-menu-button")[1];

    fireEvent.click(second(), { detail: 1 });
    await act(async () => {});
    fireEvent.click(second(), { detail: 2 });
    fireEvent.doubleClick(second());
    await act(async () => {});

    expect([save.mock.calls.length, remove.mock.calls.length]).toEqual([0, 1]);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  });
  it("lines を持つ動作のキーは、カーソルの行の種類が合うときだけ同じキーのほかの動作より先にその動作を呼び、合わない行では同じキーのほかの動作を呼ぶ", async () => {
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [
            { keys: "x", context: "normal", to: { action: "any.line" } },
            { keys: "x", context: "normal", to: { action: "menu.only" } },
          ],
        }),
        subscribe: () => () => {},
        save: vi.fn(),
      },
    });
    const onMenu = register(controller, "menu.only", vi.fn(), { lines: ["menu"] });
    const anywhere = register(controller, "any.line");
    const { views, handles } = mount(controller);
    await act(async () => {});
    key(views[1], "x");
    act(() => handles[1].jumpTo(1));
    key(views[1], "x");
    await act(async () => {});

    expect([anywhere.mock.calls.length, onMenu.mock.calls.length]).toEqual([1, 1]);
  });
});

describe("キーとコマンド", () => {
  it("Space の直後に同じ割り当てを再取得しても w でワークスペースを選べる", async () => {
    let refresh = () => {};
    const controller = new BufferController({
      keymap: {
        load: async () => ({ version: 1, entries: [] }),
        subscribe: (callback) => {
          refresh = callback;
          return () => {};
        },
        save: vi.fn(),
      },
    });
    const choose = register(controller, "workspace.select");
    const { views } = mount(controller);
    await act(async () => {});
    key(views[1], " ");
    await act(async () => refresh());
    key(views[1], "w");
    expect(choose).toHaveBeenCalledTimes(1);
  });
  it("Space と Space s で候補が変わり、Ctrl+[ と Esc で元のウィンドウに戻る", () => {
    const controller = new BufferController();
    register(controller, "stock.send.all");
    register(controller, "stock.question");
    const { views } = mount(controller);
    const view = views[1];
    key(view, " ");
    expect(screen.getByLabelText("続けて押せるキー").textContent).toBe(
      "Spaceq stock.questions +送るm ツリーを開く・閉じる",
    );
    key(view, "s");
    expect(screen.getByLabelText("続けて押せるキー").textContent).toBe("Space sa stock.send.all");
    key(view, "[", true);
    expect(controller.snapshot().prefix).toBe("");
    expect(view.hasFocus).toBe(true);
    key(view, " ");
    key(view, "Escape");
    expect(controller.snapshot().prefix).toBe("");
  });
  it("Space の候補には、今の画面で押しても動かない動作のキーを出さない", () => {
    const controller = new BufferController();
    register(controller, "stock.send.all", vi.fn(), { views: ["conversation"] });
    register(controller, "stock.list", vi.fn(), { views: ["conversation"] });
    register(controller, "search.open");
    const { views } = mount(controller, lines, { view: "inbox" });
    key(views[1], " ");
    expect(screen.getByLabelText("続けて押せるキー").textContent).toBe(
      "Spacef search.openm ツリーを開く・閉じる",
    );
  });
  it("Space の候補には、今の画面で動く動作のキーを出す", () => {
    const controller = new BufferController();
    register(controller, "stock.send.all", vi.fn(), { views: ["conversation"] });
    register(controller, "stock.list", vi.fn(), { views: ["conversation"] });
    register(controller, "search.open");
    const { views } = mount(controller, lines, { view: "conversation" });
    key(views[1], " ");
    expect(screen.getByLabelText("続けて押せるキー").textContent).toBe(
      "Spacel stock.lists +送るf search.openm ツリーを開く・閉じる",
    );
  });
  it("設定の割り当てが無い動作を指すあいだは、そのキーが既定の動作を呼び、動作ができると設定の割り当てが効く", async () => {
    const save = vi.fn();
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys: "<Space>q", context: "normal", to: { action: "example.later" } }],
        }),
        subscribe: () => () => {},
        save,
      },
    });
    const question = register(controller, "stock.question");
    const { views } = mount(controller);
    await act(async () => {});
    key(views[1], " ");
    key(views[1], "q");
    let later = vi.fn();
    act(() => {
      later = register(controller, "example.later");
    });
    key(views[1], " ");
    key(views[1], "q");
    await act(async () => {});
    expect({
      question: question.mock.calls.length,
      later: later.mock.calls.length,
      saved: save.mock.calls.length,
    }).toEqual({ question: 1, later: 1, saved: 0 });
  });
  it("設定の割り当てが無い動作を指すキーへ :map すると、その割り当てとの重なりを確かめ、y で外す行と新しい行を保存する", async () => {
    const save = vi.fn(async () => {});
    const other: KeymapEntry = {
      keys: "<Space>T",
      context: "normal",
      to: { action: "example.elsewhere" },
    };
    const controller = new BufferController({
      keymap: {
        load: async () => ({ version: 1, entries: [other] }),
        subscribe: () => () => {},
        save,
      },
    });
    register(controller, "example.here", vi.fn(), { views: ["conversation"] });
    const stop = controller.start();
    await act(async () => {});
    await controller.command("map <Space>T example.here");
    const confirmation = controller.snapshot().confirmation?.text;
    controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    await act(async () => {});
    stop();
    expect({ confirmation, saved: save.mock.calls }).toEqual({
      confirmation:
        "Space T は「example.elsewhere」に使われています。新しい割り当てを使いますか? (y: 新しい割り当て / n: 今のまま)",
      saved: [
        [{ keys: "<Space>T", context: "normal", to: null }],
        [{ keys: "<Space>T", context: "normal", to: { action: "example.here" } }],
      ],
    });
  });
  it("設定の割り当てが無い動作を指すキーへ、既定の動作と画面の重ならない動作を :map しても、確認はその割り当てだけを示し、y のあとも既定の動作がそのキーで動く", async () => {
    const save = vi.fn(async () => {});
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys: "zo", context: "normal", to: { action: "example.elsewhere" } }],
        }),
        subscribe: () => () => {},
        save,
      },
    });
    const expand = register(controller, "diff.expand", vi.fn(), { views: ["conversation"] });
    register(controller, "files.folder-open", vi.fn(), { views: ["file-tree"] });
    register(controller, "stock.quote.expand", vi.fn(), { views: ["stock-item"] });
    register(controller, "example.here", vi.fn(), { views: ["inbox"] });
    const { views } = mount(controller, lines, { view: "conversation" });
    await act(async () => {});
    await act(() => controller.command("map zo example.here"));
    const confirmation = controller.snapshot().confirmation?.text;
    await act(async () => {
      controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    });
    key(views[1], "z");
    key(views[1], "o");
    expect({ confirmation, expanded: expand.mock.calls.length }).toEqual({
      confirmation:
        "z o は「example.elsewhere」に使われています。新しい割り当てを使いますか? (y: 新しい割り当て / n: 今のまま)",
      expanded: 1,
    });
  });
  it("設定の割り当てが無い動作を指す行のあとに同じキーの別の動作の行があっても、:map はその割り当てとの重なりを確かめる", async () => {
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [
            { keys: "zo", context: "normal", to: { action: "example.elsewhere" } },
            { keys: "zo", context: "normal", to: { action: "example.timeline" } },
          ],
        }),
        subscribe: () => () => {},
        save: vi.fn(async () => {}),
      },
    });
    register(controller, "example.timeline", vi.fn(), { views: ["timeline"] });
    register(controller, "example.here", vi.fn(), { views: ["inbox"] });
    mount(controller);
    await act(async () => {});
    await act(() => controller.command("map zo example.here"));
    expect(controller.snapshot().confirmation?.text).toBe(
      "z o は「example.elsewhere」に使われています。新しい割り当てを使いますか? (y: 新しい割り当て / n: 今のまま)",
    );
  });
  it("設定の割り当てが無い動作を指す行を後の行で外したキーへ :map すると、確かめずに新しい行を保存する", async () => {
    const save = vi.fn(async () => {});
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [
            { keys: "zo", context: "normal", to: { action: "example.elsewhere" } },
            { keys: "zo", context: "normal", to: null },
          ],
        }),
        subscribe: () => () => {},
        save,
      },
    });
    register(controller, "example.here", vi.fn(), { views: ["inbox"] });
    mount(controller);
    await act(async () => {});
    await act(() => controller.command("map zo example.here"));
    expect({
      confirmation: controller.snapshot().confirmation,
      saved: save.mock.calls,
    }).toEqual({
      confirmation: null,
      saved: [[{ keys: "zo", context: "normal", to: { action: "example.here" } }]],
    });
  });
  it("設定の再配信後も同じ EditorView で、新しいキーだけ動く", async () => {
    let changed = () => {};
    let config: KeymapConfig = { version: 1, entries: [] };
    const controller = new BufferController({
      keymap: {
        load: async () => config,
        subscribe: (fn) => {
          changed = fn;
          return () => {};
        },
        save: vi.fn(),
      },
    });
    const run = register(controller, "stock.question");
    const { views } = mount(controller);
    const view = views[1];
    await act(async () => {});
    key(view, " ");
    key(view, "q");
    expect(run).toHaveBeenCalledTimes(1);
    config = {
      version: 1,
      entries: [
        { keys: "<Space>q", context: "normal", to: null },
        { keys: "Q", context: "normal", to: { action: "stock.question" } },
      ],
    };
    await act(async () => changed());
    key(view, " ");
    key(view, "q");
    expect(run).toHaveBeenCalledTimes(1);
    key(view, "Q");
    expect(run).toHaveBeenCalledTimes(2);
    expect(EditorView.findFromDOM(view.dom)).toBe(view);
  });
  it("コマンド行は完全一致で引き、IME の Enter は実行しない", async () => {
    const controller = new BufferController();
    const run = vi.fn();
    controller.commands.register({ name: "help", label: "ヘルプ", run });
    const { views } = mount(controller);
    key(views[1], ":");
    expect(controller.snapshot().mode).toBe("COMMAND");
    const input = screen.getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "help" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(run).toHaveBeenCalledTimes(0);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(run).toHaveBeenCalledTimes(1);
    key(views[1], ":");
    fireEvent.change(screen.getByRole("textbox", { name: "コマンド" }), { target: { value: "s" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "コマンド" }), { key: "Enter" });
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe(
      "! コマンド :s はありません。:h で一覧を見られます",
    );
  });
});

describe("ウィンドウとジャンプ", () => {
  it("Ctrl+w の左右移動は存在するウィンドウの端で止まる", () => {
    const controller = new BufferController();
    const { views } = mount(controller);
    const [tree, main] = views;
    key(main, "w", true);
    key(main, "l");
    expect(main.hasFocus).toBe(true);
    key(main, "w", true);
    key(main, "h");
    expect(tree.hasFocus).toBe(true);
    key(tree, "w", true);
    key(tree, "l");
    expect(main.hasFocus).toBe(true);
  });
  it("pushJump は動かさず、Ctrl+o で積んだ行へ移る", () => {
    const controller = new BufferController();
    const { handles, views } = mount(controller);
    const main = views[1];
    handles[1].pushJump(2);
    expect(main.state.doc.lineAt(main.state.selection.main.head).number).toBe(1);
    key(main, "o", true);
    expect(main.state.doc.lineAt(main.state.selection.main.head).number).toBe(3);
  });
  it("右の表示を開いて Ctrl+h で前へ戻り、空なら閉じる", () => {
    const controller = new BufferController();
    const { views } = mount(controller, lines, { right: true });
    act(() => {
      controller.openRight({ view: "toc", target: "c1" });
      controller.openRight({ view: "stock", target: "c1" });
    });
    key(views[2], "h", true);
    expect(controller.right.current).toEqual({ view: "toc", target: "c1" });
    key(views[2], "h", true);
    expect(controller.right.current).toBeNull();
  });
});

describe("画面の記憶の操作中のウィンドウ", () => {
  it("主と右のウィンドウへフォーカスを移すと記憶を書き換え、左のツリーと一時的な場所では書き換えない", () => {
    const controller = new BufferController({ url: "/conversations/c1" });
    const { views } = mount(controller, lines, { right: true });
    const active = () => controller.positions.screen("/conversations/c1")?.active;
    act(() => controller.openRight({ view: "timeline", target: "c1" }));
    expect(active()).toBe("right");
    act(() => views[0].focus());
    expect({ state: controller.snapshot().active, memory: active() }).toEqual({
      state: "tree",
      memory: "right",
    });
    act(() => views[1].focus());
    expect({ state: controller.snapshot().active, memory: active() }).toEqual({
      state: "main",
      memory: "main",
    });
    act(() => views[2].focus());
    expect({ state: controller.snapshot().active, memory: active() }).toEqual({
      state: "right",
      memory: "right",
    });
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    act(() => controller.focus("prompt"));
    expect({ state: controller.snapshot().active, memory: active() }).toEqual({
      state: "prompt",
      memory: "right",
    });
    act(() => {
      void controller.openModal({ content: null, receiveKey: () => {} });
    });
    expect(active()).toBe("right");
    act(() => controller.closeRight());
    expect({
      screen: controller.positions.screen("/conversations/c1"),
      right: controller.positions.right(),
    }).toEqual({
      screen: { active: "main" },
      right: { current: null, stack: [] },
    });
  });
  it("画面の記憶から戻した右のウィンドウで Ctrl+h を押すと 1 つ前の表示に戻り、積んだ順が無ければ閉じる", () => {
    const earlier = { view: "timeline", target: "c1" };
    const shown = { view: "file-tree", target: "c1" };
    const positions = new PositionStore();
    positions.setRight({ current: shown, stack: [earlier] });
    positions.setScreen("/", { active: "right" });
    const controller = new BufferController({
      positions,
      url: "/",
      rightViews: new Set(["timeline", "file-tree"]),
    });
    const { views } = mount(controller, lines, { right: true });
    expect(controller.right.state()).toEqual({ current: shown, stack: [earlier] });
    act(() => controller.focus("right"));
    key(views[2], "h", true);
    expect({
      right: controller.right.current,
      active: controller.snapshot().active,
      memory: positions.screen("/"),
      stored: positions.right(),
    }).toEqual({
      right: earlier,
      active: "right",
      memory: { active: "right" },
      stored: { current: earlier, stack: [] },
    });
    key(views[2], "h", true);
    expect({
      right: controller.right.current,
      closed: controller.rightClosed,
      active: controller.snapshot().active,
      memory: positions.screen("/"),
      stored: positions.right(),
    }).toEqual({
      right: null,
      closed: true,
      active: "main",
      memory: { active: "main" },
      stored: { current: null, stack: [] },
    });
  });

  it("背景の分割ウィンドウの Buffer は自分の分割にウィンドウを登録し、操作中の分割の focus と背景のフォーカスや更新で操作中の分割の active と mode を変えない", async () => {
    const controller = new BufferController({ url: "/a" });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    const handles: BufferHandle[] = [];
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => (
          <Frame title={`画面 ${id}`} side="main">
            <Buffer
              side="main"
              viewName="conversation"
              lines={[{ kind: "text", text: id }]}
              onReady={(handle) => handles.push(handle)}
            />
          </Frame>
        )}
      />,
    );
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const w1 = document.querySelector<HTMLElement>('[data-split-window="w1"]')!;
    const w2 = document.querySelector<HTMLElement>('[data-split-window="w2"]')!;
    act(() => controller.update({ active: "main", mode: "VISUAL" }));
    act(() => controller.focus("main"));
    const focused = {
      inW1: w1.contains(document.activeElement),
      inW2: w2.contains(document.activeElement),
    };
    const w2View = EditorView.findFromDOM(w2.querySelector<HTMLElement>(".cm-editor")!)!;
    act(() => controller.update({ active: "main", mode: "VISUAL" }));
    act(() => w2View.contentDOM.focus());
    const afterBackgroundFocus = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      mode: controller.snapshot().mode,
    };
    await act(async () => {
      handles[1]!.replaceAll([{ kind: "text", text: "更新" }]);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect({
      focused,
      afterBackgroundFocus,
      afterBackgroundUpdate: {
        split: controller.snapshot().splitId,
        active: controller.snapshot().active,
        mode: controller.snapshot().mode,
        text: w2View.state.doc.toString(),
      },
    }).toEqual({
      focused: { inW1: true, inW2: false },
      afterBackgroundFocus: { split: "w1", active: "main", mode: "VISUAL" },
      afterBackgroundUpdate: {
        split: "w1",
        active: "main",
        mode: "VISUAL",
        text: "更新",
      },
    });
  });
});

describe("入力欄を開いたまま右のウィンドウへ移ったあと", () => {
  it.each([
    { action: "右のウィンドウを閉じる", leave: (c: BufferController) => c.closeRight() },
    {
      action: "積みが空の右のウィンドウで 1 つ前に戻る",
      leave: (c: BufferController) => c.previousRight(),
    },
  ])(
    "$action と、操作中のウィンドウは主になり、主のバッファへフォーカスが戻り、入力欄は主のウィンドウの下に残る",
    ({ leave }) => {
      const controller = new BufferController();
      const { container, views } = mount(controller, lines, { right: true });
      act(() => controller.openRight({ view: "timeline", target: "c1" }));
      act(() =>
        controller.openPrompt({
          label: "指示",
          target: "会話",
          verb: "送る",
          submit: vi.fn(),
          close: vi.fn(),
        }),
      );
      act(() => controller.focus("right"));
      act(() => leave(controller));
      const prompt = screen.getByRole("textbox", { name: "指示" }).closest(".cm-editor")!;
      expect({
        active: controller.snapshot().active,
        focusedMain: document.activeElement === views[1].contentDOM,
        inMain: container.querySelector("[data-main-window]")!.parentElement!.contains(prompt),
        right: screen.queryByRole("separator", { name: "右のウィンドウの幅" }),
      }).toEqual({ active: "main", focusedMain: true, inMain: true, right: null });
    },
  );
});

describe("画面の復元とコピー", () => {
  it("再表示では行の識別子でカーソルを戻し、別のタブの位置には影響しない", () => {
    const controller = new BufferController();
    const first = mount(controller, [
      { kind: "text", text: "一", id: "one" },
      { kind: "text", text: "二", id: "two" },
    ]);
    act(() => first.handles[1].jumpTo(1));
    first.unmount();
    const next = new BufferController({ positions: controller.positions });
    const restored = mount(next, [
      { kind: "text", text: "二", id: "two" },
      { kind: "text", text: "一", id: "one" },
    ]);
    expect(
      restored.views[1].state.doc.lineAt(restored.views[1].state.selection.main.head).number,
    ).toBe(1);
    expect(restored.views[1].state.doc.line(1).text).toBe("二");
    expect(new BufferController().positions.position("/:main:main")).toBeNull();
  });
  it("y の待機と取消しや f の引数では書き込まず、別のバッファと同じ文を連続でコピーできる", () => {
    const write = vi.fn(async (_text: string) => {});
    const controller = new BufferController({
      clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
    });
    const { views } = mount(controller, [{ kind: "text", text: "ab😀 yep" }]);
    const [tree, main] = views;
    key(main, "y");
    key(main, "Escape");
    key(main, "f");
    key(main, "y");
    key(main, "y");
    expect(write.mock.calls).toEqual([]);
    key(main, "i");
    key(main, "w");
    expect(write.mock.calls).toEqual([["yep"]]);
    key(tree, "y");
    key(tree, "y");
    key(main, "0");
    key(main, "y");
    key(main, "w");
    key(main, "y");
    key(main, "w");
    expect(write.mock.calls).toEqual([["yep"], ["一覧\n"], ["ab"], ["ab"]]);
  });
  it("（US-014）あなたと AI の発言の行を選んで y でコピーした文字に「›」「•」「あなた」「AI」が入らない", async () => {
    const write = vi.fn(async (_text: string) => {});
    const controller = new BufferController({
      clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
    });
    const { views } = mount(
      controller,
      [
        { kind: "text", text: "直して", seq: 1, markdown: true, band: "you" },
        { kind: "text", text: "直しました", seq: 2, markdown: true, band: "ai" },
      ],
      { view: "conversation", conversation: true },
    );
    const view = views[1];
    key(view, "V");
    key(view, "j");
    key(view, "y");
    await act(async () => {});
    expect(write.mock.calls).toEqual([["直して\n直しました\n"]]);
  });

  const quoteCardLines = (): LineInfo[] => {
    const quote = {
      kind: "conversation" as const,
      mode: "line" as const,
      text: "a",
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 0, col: 1 },
    };
    const card = (part: "head" | "body" | "more") => ({
      itemId: "s",
      part,
      first: part === "head",
      last: part === "more",
      button: part === "head",
      stale: false,
      quote,
    });
    return [
      { kind: "text", text: "前の発言", seq: 0, seqLine: 0 },
      { kind: "text", text: "AI の発言から", seq: 1, seqLine: 0 },
      { kind: "text", text: "AI の発言から", seq: 2, id: "quote-head:s", quoteCard: card("head") },
      { kind: "text", text: "> 手順 1", seq: 2, seqLine: 0, quoteCard: card("body") },
      { kind: "text", text: "… 残り 5 行 (Enter か zo で開く)", seq: 2, quoteCard: card("more") },
      { kind: "text", text: "直して", seq: 2, seqLine: 14 },
    ];
  };
  const yankFrom = async (view: EditorView, line: number, keys: string[]) => {
    await act(async () => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.line(line + 1).from } });
    });
    await act(async () => {
      for (const name of keys) fireEvent.keyDown(view.contentDOM, { key: name });
    });
  };

  it("送った指示の引用の囲みに足した見出しの行と「残り n 行」の行は、途中の行から V で選んで写す文字に含めない", async () => {
    const write = vi.fn(async (_text: string) => {});
    const controller = new BufferController({
      clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
    });
    const { views } = mount(controller, quoteCardLines());

    await yankFrom(views[1], 1, ["V", "G", "y"]);

    expect(write.mock.calls).toEqual([["AI の発言から\n> 手順 1\n直して\n"]]);
  });

  it("送った指示の引用の囲みの上の行を、上へ向かう動き (ygg) で写すと、本物の行をすべて写す", async () => {
    const write = vi.fn(async (_text: string) => {});
    const controller = new BufferController({
      clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
    });
    const { views } = mount(controller, quoteCardLines());

    await yankFrom(views[1], 1, ["y", "g", "g"]);

    expect(write.mock.calls).toEqual([["前の発言\nAI の発言から\n"]]);
  });

  it("回数付きの行コピーは代替手段に一度渡し、書けなければ通知してレジスタに残す", () => {
    const fallback = vi.fn(() => false);
    const notify = vi.fn();
    const controller = new BufferController({
      clipboard: { secure: false, fallback, write: vi.fn(), notify },
    });
    const { views } = mount(controller, lines);
    for (const input of "2yy") key(views[1], input);
    const expected = "本文\n1  保存  内容を保存する\n";
    expect(fallback.mock.calls).toEqual([[expected]]);
    expect(notify.mock.calls).toEqual([
      ["クリップボードに書けませんでした。Vim のレジスタには入っています", "error"],
    ]);
    expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(expected);
  });

  it("y で選択した文字は Vim のレジスタとコピーの手段へ渡す", async () => {
    const fallback = vi.fn(() => true);
    const controller = new BufferController({
      clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
    });
    const { views } = mount(controller, [{ kind: "text", text: "copy this" }]);
    key(views[1], "v");
    key(views[1], "l");
    key(views[1], "y");
    await act(async () => {});
    expect(fallback.mock.calls).toEqual([["co"]]);
  });
  it.each([
    { title: "a😀b", keys: ["l", "v"], expected: "😀" },
    { title: "ab😀", keys: ["$", "v", "Escape", "v"], expected: "😀" },
    { title: "a👩🏽‍🚀b", keys: ["l", "v", "h"], expected: "a👩🏽‍🚀" },
  ])(
    "見出し $title で $keys の後、選択した文字だけを y でコピーする",
    async ({ title, keys, expected }) => {
      const write = vi.fn(async (_text: string) => {});
      const controller = new BufferController({
        clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
      });
      const { views } = mount(controller, [
        { kind: "text", text: "<details>", markdown: true },
        { kind: "text", text: `<summary>${title}</summary>`, markdown: true },
        { kind: "text", text: "本文", markdown: true },
        { kind: "text", text: "</details>", markdown: true },
      ]);
      const view = views[1];
      for (const input of keys) key(view, input);
      expect(getCM(view)?.getSelection()).toBe(expected);
      expect(view.contentDOM.querySelector(".cm-buffer-visual-selection")?.textContent).toBe(
        expected,
      );
      key(view, "y");
      await act(async () => {});
      expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
        expected,
      );
      expect(write.mock.calls).toEqual([[expected]]);
    },
  );
  it.each([
    { text: "a😀b", keys: ["v", "l"], expected: "a😀" },
    { text: "aéb", keys: ["l", "v", "l"], expected: "éb" },
    { text: "a👍🏼b", keys: ["v", "2", "l"], expected: "a👍🏼b" },
  ])(
    "通常の行 $text で右へ選択を伸ばしても表示文字を切らずにコピーする",
    async ({ text, keys, expected }) => {
      const fallback = vi.fn(() => true);
      const controller = new BufferController({
        clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
      });
      const { views } = mount(controller, [{ kind: "text", text }]);
      for (const input of [...keys, "y"]) key(views[1], input);
      await act(async () => {});
      expect(fallback.mock.calls).toEqual([[expected]]);
    },
  );
  it.each([
    { operation: "追記", first: "👍", rest: "🏼", expected: "👍🏼" },
    { operation: "確定", first: "か", rest: "゙", expected: "が" },
  ])(
    "見出しの末尾の $first が $operation で1文字になったら選択色とコピーに同じ文字を使う",
    async ({ operation, first, rest, expected }) => {
      const write = vi.fn(async (_text: string) => {});
      const controller = new BufferController({
        clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
      });
      const { views, handles } = mount(controller, [{ kind: "text", text: "依頼" }]);
      const view = views[1];
      const handle = handles[1];
      const reply = (rows: string[], seq?: number): LineInfo[] =>
        rows.map((text) => ({ kind: "text", text, markdown: true, seq }));
      const title = "<summary>ab" + first;
      await act(async () => {
        handle.setTail("reply", reply(["<details open>", title]));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      for (const input of ["G", "$", "v"]) key(view, input);
      expect(getCM(view)?.getSelection()).toBe(first);
      const complete = ["<details open>", title + rest + "</summary>", "本文", "</details>"];
      await act(async () => {
        if (operation === "追記") handle.setTail("reply", reply(complete));
        else handle.append(reply(["追加", ...complete], 2), ["reply"]);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(getCM(view)?.getSelection()).toBe(expected);
      expect(view.contentDOM.querySelector(".cm-buffer-visual-selection")?.textContent).toBe(
        expected,
      );
      key(view, "y");
      await act(async () => {});
      expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
        expected,
      );
      expect(write.mock.calls).toEqual([[expected]]);
    },
  );
  it.each([
    { title: "ab😀 next", keys: "llyE", expected: "😀 next" },
    { title: "abが next", keys: "llyw", expected: "が " },
    { title: "ab👍🏼 next", keys: "llyB", expected: "ab" },
    { title: "ab 👩🏽‍🚀", keys: "y2e", expected: "ab 👩🏽‍🚀" },
    { title: "ab 😀", keys: "wyW", expected: "😀" },
    { title: "ab😀 end", keys: "2yE", expected: "ab😀 end" },
  ])(
    "見出し $title の $keys はタグを語に含めず表示文字の境界までコピーする",
    ({ title, keys, expected }) => {
      const { views } = mount(new BufferController(), [
        { kind: "text", text: `<details><summary>${title}</summary>`, markdown: true },
        { kind: "text", text: "中身", markdown: true },
        { kind: "text", text: "</details>", markdown: true },
        { kind: "text", text: "次" },
      ]);
      for (const input of keys) key(views[1], input);
      expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
        expected,
      );
    },
  );

  it("ye の移動先が補った「詳細」なら、直前の改行までをコピーする", () => {
    const { views } = mount(
      new BufferController(),
      ["x", "<details>", "中身", "</details>"].map((text) => ({
        kind: "text",
        text,
        markdown: true,
      })),
    );
    for (const input of "ye") key(views[1], input);
    expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe("x\n");
  });

  it("閉じた節を越える ye は、移動先の最後の表示文字までの原文をコピーする", () => {
    const body = ["one", "<details><summary>字</summary>", "中身", "</details>", "👩🏽‍🚀 next"];
    const { views } = mount(
      new BufferController(),
      body.map((text) => ({ kind: "text", text, markdown: true })),
    );
    for (const input of "3ye") key(views[1], input);
    expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
      "one\n<details><summary>字</summary>\n中身\n</details>\n👩🏽‍🚀",
    );
  });

  it("絵文字で終わる単語の先へ E で選択を伸ばし、次の単語までコピーする", async () => {
    const fallback = vi.fn(() => true);
    const controller = new BufferController({
      clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
    });
    const { views } = mount(controller, [{ kind: "text", text: "ab👩🏽‍🚀 next more" }]);
    const view = views[1];
    for (const input of ["v", "E", "E", "y"]) key(view, input);
    await act(async () => {});
    expect(fallback.mock.calls).toEqual([["ab👩🏽‍🚀 next"]]);
  });
  it("節の本文の末尾の絵文字まで単語で選択して Esc で戻ると、同じ絵文字だけをコピーできる", async () => {
    const write = vi.fn(async (_text: string) => {});
    const controller = new BufferController({
      clipboard: { secure: true, fallback: vi.fn(), write, notify: vi.fn() },
    });
    const { views, handles } = mount(controller, [
      { kind: "text", text: "<details open>", markdown: true },
      { kind: "text", text: "ab👩🏽‍🚀", markdown: true },
      { kind: "text", text: "</details>", markdown: true },
      { kind: "text", text: "次" },
    ]);
    const view = views[1];
    act(() => handles[1].jumpTo(1));
    for (const input of ["v", "E"]) key(view, input);
    expect(getCM(view)?.getSelection()).toBe("ab👩🏽‍🚀");
    key(view, "Escape");
    expect(getCM(view)?.getCursor()).toEqual({ line: 1, ch: 2 });
    key(view, "v");
    key(view, "y");
    await act(async () => {});
    expect(write.mock.calls).toEqual([["👩🏽‍🚀"]]);
  });
  it("改行直前の文字に選択端を戻して y を押すと、行末の文字までコピーする", async () => {
    const fallback = vi.fn(() => true);
    const controller = new BufferController({
      clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
    });
    const { views } = mount(controller, [
      { kind: "text", text: "abcde" },
      { kind: "text", text: "fghij" },
    ]);
    for (const input of ["$", "v", "h", "o", "y"]) key(views[1], input);
    await act(async () => {});
    expect(fallback.mock.calls).toEqual([["de"]]);
  });
  it.each([
    { name: "下へ", start: [], end: ["G", "0", "l", "l"] },
    { name: "上へ", start: ["G"], end: ["g", "g", "0", "l", "l"] },
  ])(
    "Ctrl+v の矩形を $name 伸ばして選んだまま行が全部置き換わっても、y は矩形の全行の文字をコピーする",
    async ({ start, end }) => {
      const fallback = vi.fn(() => true);
      const controller = new BufferController({
        clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
      });
      const block: LineInfo[] = ["あいうえお", "かきくけこ", "さしすせそ", "たちつてと"].map(
        (text) => ({ kind: "text", text }),
      );
      const { views, handles } = mount(controller, block);
      for (const input of [...start, "l"]) key(views[1], input);
      key(views[1], "v", true);
      for (const input of end) key(views[1], input);

      await act(async () => {
        handles[1].replaceAll(block);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      key(views[1], "y");
      await act(async () => {});

      expect(fallback.mock.calls).toEqual([["いう\nきく\nしす\nちつ"]]);
    },
  );
  it.each([
    { name: "f", pending: "f", next: "と", copied: "いうえお\nきくけこ\nしすせそ\nちつてと" },
    { name: "回数の 2", pending: "2", next: "h", copied: "あい\nかき\nさし\nたち" },
  ])(
    "Ctrl+v の矩形で $name を打ちかけたまま行が全部置き換わっても、続けて打ったキーが打ちかけにつながり、y は矩形の全行の文字をコピーする",
    async ({ pending, next, copied }) => {
      const fallback = vi.fn(() => true);
      const controller = new BufferController({
        clipboard: { secure: false, fallback, write: vi.fn(), notify: vi.fn() },
      });
      const block: LineInfo[] = ["あいうえお", "かきくけこ", "さしすせそ", "たちつてと"].map(
        (text) => ({ kind: "text", text }),
      );
      const { views, handles } = mount(controller, block);
      key(views[1], "l");
      key(views[1], "v", true);
      for (const input of ["G", "0", "l", "l", pending]) key(views[1], input);

      await act(async () => {
        handles[1].replaceAll(block);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(getCM(views[1])?.state.vim?.status).toBe(pending);
      key(views[1], next);
      key(views[1], "y");
      await act(async () => {});

      expect(fallback.mock.calls).toEqual([[copied]]);
    },
  );
});

describe("Vim の移動を保った割り当て", () => {
  async function mappedBuffer(text: string[], entries: KeymapEntry[], secure = true) {
    const writes: string[] = [];
    const controller = new BufferController({
      keymap: {
        load: async () => ({ version: 1, entries }),
        subscribe: () => () => {},
        save: vi.fn(),
      },
      clipboard: {
        secure,
        write: async (value) => {
          writes.push(value);
        },
        fallback: (value) => {
          writes.push(value);
          return true;
        },
        notify: vi.fn(),
      },
    });
    const { views } = mount(
      controller,
      text.map((text) => ({ kind: "text", text, markdown: true })),
    );
    await act(async () => {});
    return { view: views[1], writes };
  }

  it.each([
    { keys: "yE", title: "ab😀 next", expected: "😀 next" },
    { keys: "vwy", title: "abが! next", expected: "が!" },
    { keys: "yB", title: "ab👍🏼 next", expected: "ab" },
    { keys: "y<C-BS>", title: "abc", expected: "ab" },
    { keys: "y<S-BS>", title: "が next", expected: "が " },
    { keys: "y<C-Space>", title: "abc", expected: "c" },
    { keys: "v<S-Space>y", title: "abが next", expected: "が n" },
    { keys: "yge", title: "👩🏽‍🚀 😀 next", expected: "👩🏽‍🚀 😀" },
    { keys: "ygE", title: "a!😀", expected: "a!😀" },
  ])(
    "見出し $title で割り当てた $keys は表示文字を分けずタグも含めずにコピーする",
    async ({ keys, title, expected }) => {
      const { view, writes } = await mappedBuffer(
        [`<details><summary>${title}</summary>`, "中身", "</details>"],
        [{ keys: "X", context: "normal", to: { keys } }],
      );
      await act(async () => {
        for (const input of "llX") key(view, input);
      });
      expect(writes).toEqual([expected]);
      expect(Vim.getVimGlobalState_().registerController.getRegister('"').toString()).toBe(
        expected,
      );
    },
  );

  it.each([
    { keys: "<Space>vy", expected: "b" },
    { keys: "<End>vy", expected: "字" },
    { keys: "f<lt>vy", expected: "<" },
  ])("割り当てた $keys の特殊キーを移動と文字の引数で使い分ける", async ({ keys, expected }) => {
    const { view, writes } = await mappedBuffer(
      ["<details><summary>ab👩🏽‍🚀b<字</summary>", "中身", "</details>"],
      [{ keys: "X", context: "normal", to: { keys } }],
    );
    await act(async () => {
      for (const input of "llX") key(view, input);
    });
    expect(writes).toEqual([expected]);
  });

  it("Ctrl+n と割り当てた Ctrl+p は閉じた節を飛ばし、見出しと同じ表示の桁へ動く", async () => {
    const { view, writes } = await mappedBuffer(
      ["<details><summary>abc</summary>", "本文", "</details>", "xyz"],
      [{ keys: "X", context: "normal", to: { keys: "<C-p>vy" } }],
    );
    await act(async () => {
      key(view, "l");
      key(view, "n", true);
      key(view, "v");
      key(view, "y");
      key(view, "X");
    });
    expect(writes).toEqual(["y", "b"]);
  });

  it("前の語末へ移り、さらに前へ選択すると閉じた節を飛ばして絵文字までの原文を選ぶ", async () => {
    const rows = ["a😀👩🏽‍🚀", "<details><summary>title</summary>", "本文", "</details>", "次"];
    const { view, writes } = await mappedBuffer(rows, [
      { keys: "X", context: "normal", to: { keys: "GgevgE" } },
    ]);
    await act(async () => key(view, "X"));
    expect(getCM(view)?.getSelection()).toBe("👩🏽‍🚀\n<details><summary>title");
    await act(async () => key(view, "y"));
    expect(writes).toEqual(["👩🏽‍🚀\n<details><summary>title"]);
  });

  it("直接入力の Ctrl+Space は絵文字の先まで進み、Ctrl+Backspace で元の語をコピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["<details><summary>a😀 b</summary>", "本文", "</details>"],
      [],
    );
    key(view, " ", true);
    key(view, "y");
    key(view, "Backspace", true);
    expect(writes).toEqual(["a😀 "]);
  });

  it("逆向きの語末への回数には空行と見出しを数え、選択の両端の間は原文でコピーする", async () => {
    const rows = [
      "a😀",
      "",
      "<details><summary>foo bar</summary>",
      "隠れた本文",
      "</details>",
      "が",
    ];
    const { view, writes } = await mappedBuffer(rows, []);
    for (const input of "G2y2gE") key(view, input);
    expect(writes).toEqual([rows.join("\n").slice(1)]);
  });

  it("割り当てた y の検索欄で取り消した後、検索を確定すると一致の直前までを一度コピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["first next word"],
      [{ keys: "X", context: "normal", to: { keys: "y/" } }],
    );
    key(view, "X");
    const input = () => view.dom.querySelector(".cm-vim-panel input")!;
    fireEvent.keyDown(input(), { key: "Escape", keyCode: 27 });
    expect(writes).toEqual([]);
    key(view, "X");
    fireEvent.input(input(), { target: { value: "next" } });
    await act(async () => {
      fireEvent.keyDown(input(), { key: "Enter", keyCode: 13 });
    });
    expect(writes).toEqual(["first "]);
  });

  it("割り当てた y に続く検索は空白を含む検索語の直前までをコピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["first next word"],
      [{ keys: "X", context: "normal", to: { keys: "y/next<Space>word<CR>" } }],
    );
    key(view, "X");
    expect(writes).toEqual(["first "]);
  });

  it("割り当ての中のキーは別の割り当てを呼ばず、回数だけ閉じた節を越えて移動する", async () => {
    const { view } = await mappedBuffer(
      ["one", "<details><summary>字</summary>", "中身", "</details>", "👩🏽‍🚀 next"],
      [
        { keys: "X", context: "normal", to: { keys: "e" } },
        { keys: "e", context: "normal", to: { keys: "gg" } },
      ],
    );
    key(view, "3");
    key(view, "X");
    expect(getCM(view)?.getCursor()).toEqual({ line: 4, ch: 0 });
    key(view, "e");
    expect(getCM(view)?.getCursor()).toEqual({ line: 0, ch: 0 });
  });

  it("割り当てた下矢印は閉じた節を飛ばし、選択の y は両端の間の原文を含める", async () => {
    const text = ["one", "<details><summary>字</summary>", "中身", "</details>", "two"];
    const { view, writes } = await mappedBuffer(text, [
      { keys: "X", context: "visual", to: { keys: "<Down>y" } },
    ]);
    key(view, "j");
    key(view, "V");
    await act(async () => key(view, "X"));
    expect(writes).toEqual([text.slice(1).join("\n") + "\n"]);
  });

  it("y を押してから割り当てた単語移動を使うと、見出しだけをコピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["<details><summary>word</summary>", "中身", "</details>"],
      [{ keys: "X", context: "normal", to: { keys: "E" } }],
    );
    key(view, "y");
    key(view, "X");
    expect(writes).toEqual(["word"]);
  });

  it("割り当てた検索語の中の移動キーは検索に使い、Enter の後に見出しをコピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["before", "<details><summary>word</summary>", "中身", "</details>"],
      [{ keys: "X", context: "normal", to: { keys: "/word<CR>yE" } }],
    );
    key(view, "X");
    expect(writes).toEqual(["word"]);
  });

  it("割り当てたコピーの直後に移動しても、移動前の行を一度だけクリップボードに書く", async () => {
    const { view, writes } = await mappedBuffer(
      ["first", "next"],
      [{ keys: "X", context: "normal", to: { keys: "yyj" } }],
    );
    key(view, "X");
    expect(writes).toEqual(["first\n"]);
    expect(getCM(view)?.getCursor()).toEqual({ line: 1, ch: 0 });
  });

  it("割り当てで同じ行を二度と次の行を一度コピーすると代替手段にも順番に三度書く", async () => {
    const { view, writes } = await mappedBuffer(
      ["first", "next"],
      [{ keys: "X", context: "normal", to: { keys: 'yy"ayyjyy<Esc>' } }],
      false,
    );
    key(view, "X");
    expect(writes).toEqual(["first\n", "first\n", "next\n"]);
    expect(Vim.getVimGlobalState_().registerController.getRegister("a").toString()).toBe("first\n");
  });

  it("割り当てた y の取消しと f・t の引数では書き込まず、最後の y に続けた単語をコピーする", async () => {
    const { view, writes } = await mappedBuffer(
      ["aey foo"],
      [{ keys: "X", context: "normal", to: { keys: "y<Esc>fetywy" } }],
    );
    key(view, "X");
    expect(writes).toEqual([]);
    key(view, "i");
    key(view, "w");
    expect(writes).toEqual(["foo"]);
  });

  it("f の次の i は文字を探し、単独の i は入力欄の動作を呼ぶ", () => {
    const controller = new BufferController();
    const open = register(controller, "prompt.open");
    const { views } = mount(controller, [{ kind: "text", text: "find it" }]);
    key(views[1], "f");
    key(views[1], "i");
    expect(views[1].state.selection.main.head).toBe(1);
    expect(open).toHaveBeenCalledTimes(0);
    key(views[1], "i");
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("ウィンドウの表示", () => {
  it("q は右のウィンドウを閉じて主へ戻す", () => {
    const controller = new BufferController();
    const { views } = mount(controller, lines, { right: true });
    expect(screen.getByRole("region", { name: "目次" })).toBeInTheDocument();
    key(views[1], "q");
    expect(screen.queryByRole("region", { name: "目次" })).toBeNull();
    expect(views[1].hasFocus).toBe(true);
  });
  it("右のウィンドウの境目をダブルクリックすると、覚えた幅が 23rem に戻る", () => {
    const values = new Map([
      [
        "mantra:positions:v1",
        JSON.stringify({
          positions: [],
          right: { current: null, stack: [] },
          active: "main",
          commands: [],
          jumps: [],
          rightWidth: 30,
        }),
      ],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const controller = new BufferController({ positions: new PositionStore(storage) });
    mount(controller, lines, { right: true });
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    expect(right.style.width).toBe("30rem");
    fireEvent.doubleClick(screen.getByRole("separator", { name: "右のウィンドウの幅" }));
    expect(right.style.width).toBe("23rem");
    controller.positions.flush();
    expect(new PositionStore(storage).rightWidth()).toBe(23);
  });
  it("主のウィンドウを操作中に右のウィンドウの境目を押してドラッグし、続けて j を押すと、主のウィンドウのカーソルが下の行へ動く", () => {
    const controller = new BufferController();
    mount(
      controller,
      [
        { kind: "text", text: "一" },
        { kind: "text", text: "二" },
      ],
      { right: true },
    );
    expect(controller.currentLine()?.text).toBe("一");
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    const edge = screen.getByRole("separator", { name: "右のウィンドウの幅" });
    const interaction = controller.interactionRevision();
    fireEvent.pointerDown(edge, { button: 0, clientX: 600 });
    fireEvent.mouseDown(edge, { button: 0, clientX: 600 });
    fireEvent.pointerMove(window, { clientX: 900 });
    fireEvent.pointerUp(window, { clientX: 900 });
    fireEvent.mouseUp(edge, { button: 0, clientX: 900 });
    fireEvent.click(edge, { button: 0, clientX: 900 });
    expect(right.style.width).toBe("16rem");
    expect(controller.interactionRevision()).toBe(interaction);
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "j" });
    });
    expect(controller.snapshot().active).toBe("main");
    expect(controller.currentLine()?.text).toBe("二");
  });
  it("右のウィンドウの境目を押して横に動かすまでは、覚えた幅を変えない", () => {
    const positions = new PositionStore();
    positions.setRightWidth(30);
    mount(new BufferController({ positions }), lines, { right: true });
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    right.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 65 * 16, 600);
    const edge = screen.getByRole("separator", { name: "右のウィンドウの幅" });
    fireEvent.pointerDown(edge, { button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 500, clientY: 300 });
    expect([right.style.width, positions.rightWidth()]).toEqual(["30rem", 30]);
    fireEvent.pointerMove(window, { clientX: 480, clientY: 300 });
    fireEvent.pointerUp(window, { clientX: 480, clientY: 300 });
    expect([right.style.width, positions.rightWidth()]).toEqual(["20rem", 20]);
  });
  it("右のウィンドウの境目をドラッグしているあいだに右のウィンドウが閉じると、閉じたときの幅を覚え、その後の動きでは変えない", () => {
    const controller = new BufferController();
    const { views } = mount(controller, lines, { right: true });
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    right.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 200 * 16, 600);
    const edge = screen.getByRole("separator", { name: "右のウィンドウの幅" });
    fireEvent.pointerDown(edge, { button: 0, clientX: 1000 });
    fireEvent.pointerMove(window, { clientX: 840 });
    expect(right.style.width).toBe("33rem");
    key(views[1], "q");
    expect(screen.queryByRole("region", { name: "目次" })).toBeNull();
    fireEvent.pointerMove(window, { clientX: 680 });
    fireEvent.pointerUp(window, { clientX: 680 });
    act(() => controller.openRight({ view: "toc", target: "c1" }));
    expect(screen.getByRole("region", { name: "目次" }).parentElement!.style.width).toBe("33rem");
  });
});

describe("入力欄から戻る先", () => {
  it("i で開いた入力欄からコマンド行を開いて戻っても、閉じると元のウィンドウへ戻る", () => {
    const close = vi.fn();
    const controller = new BufferController({
      prompt: () => ({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "書きかけ",
        submit: vi.fn(),
        close,
      }),
    });
    const { views, container } = mount(controller);
    key(views[1], "i");
    const prompt = EditorView.findFromDOM(
      container.querySelectorAll<HTMLElement>(".cm-editor")[2],
    )!;
    key(prompt, "[", true);
    key(prompt, ":");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "コマンド" }), {
      key: "[",
      ctrlKey: true,
    });
    key(prompt, "[", true);
    expect(close.mock.calls).toEqual([["書きかけ"]]);
    expect(views[1].hasFocus).toBe(true);
  });
});

describe("メニューの番号", () => {
  it("初期表示・追記・削除のあとも、ウィンドウ全体で上から 1 から番号を振る", async () => {
    const controller = new BufferController();
    const { handles, views } = mount(controller);
    expect(views[1].state.doc.toString()).toBe(
      "本文\n1  保存  内容を保存する\n2  削除  内容を削除する",
    );
    act(() => handles[1].append([{ kind: "menu", text: "続ける  次へ進む", action: "save" }]));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(views[1].state.doc.line(4).text).toBe("3  続ける  次へ進む");
    act(() => handles[1].replace(1, 2, []));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(views[1].state.doc.toString()).toBe(
      "本文\n1  削除  内容を削除する\n2  続ける  次へ進む",
    );
  });
});

describe("別画面へのジャンプ", () => {
  it("開く処理が描画を待たなくても、新しい画面のバッファに位置を置く", async () => {
    const controller = new BufferController({ url: "/issues/i1" });
    const first = mount(controller, [{ kind: "text", text: "issue" }]);
    controller.jumps.push({ url: "/conversations/c1", window: "main", line: 2 });
    controller.options.navigate = () => {
      first.rerender(
        <Layout
          controller={controller}
          main={
            <Buffer
              key="conversation"
              side="main"
              lines={[
                { kind: "text", text: "一" },
                { kind: "text", text: "二" },
                { kind: "text", text: "三" },
              ]}
              onReady={() => {}}
            />
          }
        />,
      );
    };
    await act(async () => controller.jumpBack());
    const view = lineView(first.container);
    expect(view.state.doc.toString()).toBe("一\n二\n三");
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  });
  it("読み込み表示は主ウィンドウのフォーカスを受け取り、保存済みの位置とジャンプを本文へ渡す", async () => {
    const url = "/conversations/c1";
    const position = { line: 2, column: 0, topLine: 2 };
    const controller = new BufferController({ url: "/issues/i1" });
    controller.positions.setPosition(`${url}:main:main`, position);
    controller.jumps.push({ url, window: "main", line: 1 });
    const first = mount(controller, [{ kind: "text", text: "issue" }]);
    controller.options.navigate = () =>
      first.rerender(<Layout controller={controller} main={<Skeleton side="main" />} />);

    await act(async () => key(first.views[1], "o", true));
    expect(screen.getByRole("status", { name: "読み込み中" })).toContainElement(
      document.activeElement as HTMLElement,
    );
    expect(controller.positions.position(`${url}:main:main`)).toEqual(position);
    first.rerender(
      <Layout
        controller={controller}
        main={
          <Buffer
            side="main"
            lines={[
              { kind: "text", text: "一" },
              { kind: "text", text: "二" },
              { kind: "text", text: "三" },
            ]}
            onReady={() => {}}
          />
        }
      />,
    );
    expect(controller.currentLine()?.text).toBe("二");
    expect(screen.getByRole("textbox", { name: "バッファ" })).toHaveFocus();
    expect(controller.positions.position(`${url}:main:main`)).toEqual(position);
  });
});

describe("Ctrl+o で記録の行へ戻る", () => {
  const record: LineInfo[] = [
    { kind: "text", text: "発言", seq: 1, seqLine: 0 },
    { kind: "tool", text: "▸ 結果", seq: 2, id: "result:2" },
    { kind: "text", text: "末尾", seq: 3, seqLine: 0 },
  ];
  const opened: LineInfo[] = [
    { kind: "tool", text: "▾ 結果", seq: 2, id: "result:2" },
    { kind: "tool", text: "一行目", seq: 2, seqLine: 0 },
    { kind: "tool", text: "二行目", seq: 2, seqLine: 1 },
  ];
  it.each([
    {
      name: "主のウィンドウで口が畳んだ記録を開くと、開いた本文の行",
      window: "main",
      opener: "opens",
      jump: { line: 4, seq: 2, seqLine: 1 },
      doc: "発言\n▾ 結果\n一行目\n二行目\n末尾",
      cursor: "二行目",
    },
    {
      name: "口の無い表示では、記録と本文の行番号で探した行",
      window: "main",
      opener: "none",
      jump: { line: 0, seq: 3, seqLine: 0 },
      doc: "発言\n▸ 結果\n末尾",
      cursor: "末尾",
    },
    {
      name: "口が開かない記録では、記録と本文の行番号で探した行",
      window: "main",
      opener: "closed",
      jump: { line: 0, seq: 3, seqLine: 0 },
      doc: "発言\n▸ 結果\n末尾",
      cursor: "末尾",
    },
    {
      name: "どれでも見つからないと、積んだときの行番号",
      window: "main",
      opener: "none",
      jump: { line: 1, seq: 9, seqLine: 0 },
      doc: "発言\n▸ 結果\n末尾",
      cursor: "▸ 結果",
    },
    {
      name: "右のウィンドウでは口を使わず、無ければ積んだときの行番号",
      window: "right",
      opener: "opens",
      jump: { line: 2, seq: 2, seqLine: 1 },
      doc: "発言\n▸ 結果\n末尾",
      cursor: "末尾",
    },
  ] as const)(
    "$name に置き、その行を画面の先頭に出す",
    async ({ window, opener, jump, doc, cursor }) => {
      const controller = new BufferController();
      const handles: Record<string, BufferHandle> = {};
      const view = { main: "conversation", right: "thread" }[window];
      const result = render(
        <Layout
          controller={controller}
          main={
            <Frame title="会話" side="main">
              <Buffer
                side="main"
                viewName="conversation"
                lines={record}
                onReady={(h) => (handles.main = h)}
              />
            </Frame>
          }
          right={
            <Frame title="スレッド" side="right">
              <Buffer
                side="right"
                viewName="thread"
                lines={record}
                onReady={(h) => (handles.right = h)}
              />
            </Frame>
          }
        />,
      );
      if (opener !== "none")
        controller.registerRecordOpener(view, (seq, seqLine) => {
          if (opener === "closed") return undefined;
          handles[window].replace(1, 2, opened);
          return { seq, seqLine };
        });
      controller.jumps.push({ url: "/", window, ...jump });
      const scroll = vi.spyOn(EditorView, "scrollIntoView");
      try {
        await act(async () => controller.jumpBack());
        const target = EditorView.findFromDOM(
          within(
            result.getByRole("region", { name: window === "main" ? "会話" : "スレッド" }),
          ).getByRole("textbox", { name: "バッファ" }),
        )!;
        const line = target.state.doc.lineAt(target.state.selection.main.head);
        expect({ doc: target.state.doc.toString(), cursor: line.text }).toEqual({ doc, cursor });
        const top = scroll.mock.calls.findLast(([, options]) => options?.y === "start");
        expect(target.state.doc.lineAt(top![0] as number).number).toBe(line.number);
      } finally {
        scroll.mockRestore();
      }
    },
  );
});

describe("バッファの検索から戻る", () => {
  it.each([
    ["Escape", false],
    ["[", true],
  ])("検索の入力中も %s は Esc と同じように閉じる", (escape, ctrlKey) => {
    const controller = new BufferController();
    const { views } = mount(controller);
    key(views[1], "/");
    const input = views[1].dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
    expect(input).toBeInTheDocument();
    fireEvent.keyDown(input, { key: escape, ctrlKey });
    expect(views[1].dom.querySelector(".cm-vim-panel input")).toBeNull();
    expect(views[1].hasFocus).toBe(true);
  });
});

describe("主の表示の種類と操作対象", () => {
  it.each(["list", "table", "main"] as const)(
    "%s を論理 main として移動・復元する",
    async (side) => {
      const controller = new BufferController();
      const { views, handles } = mount(controller, lines, { side, right: true });
      const [tree, main, right] = views;
      expect(controller.context()).toEqual({ window: "main", view: side, line: 0 });
      key(main, "w", true);
      key(main, "h");
      expect(tree.hasFocus).toBe(true);
      key(tree, "w", true);
      key(tree, "l");
      expect(main.hasFocus).toBe(true);
      expect(
        screen
          .getByRole("region", { name: "会話" })
          .querySelector("h2")
          ?.parentElement?.classList.contains("font-bold"),
      ).toBe(true);
      key(main, "w", true);
      key(main, "l");
      expect(right.hasFocus).toBe(true);
      key(right, "q");
      expect({ focus: main.hasFocus, active: controller.snapshot().active }).toEqual({
        focus: true,
        active: "main",
      });
      key(main, "w", true);
      key(main, "l");
      expect(main.hasFocus).toBe(true);
      act(() => handles[1].pushJump(2));
      key(main, "o", true);
      expect(main.state.doc.lineAt(main.state.selection.main.head).number).toBe(3);
      expect(controller.positions.position(`/:main:${side}`)).toEqual({
        line: 2,
        column: 0,
        topLine: 0,
      });
      act(() =>
        controller.openPrompt({
          label: "指示",
          target: "会話",
          verb: "送る",
          submit: vi.fn(),
          close: vi.fn(),
        }),
      );
      const prompt = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
      key(prompt, "Escape");
      key(prompt, "w", true);
      key(prompt, "k");
      expect({ focus: main.hasFocus, active: controller.snapshot().active }).toEqual({
        focus: true,
        active: "main",
      });
      act(() => tree.focus());
      fireEvent.mouseDown(screen.getByRole("heading", { name: "会話" }));
      expect({ focus: main.hasFocus, active: controller.snapshot().active }).toEqual({
        focus: true,
        active: "main",
      });
    },
  );
  it.each(["new", "different", "same"])("右の %s 表示は実フォーカスと保存対象を揃える", (kind) => {
    const controller = new BufferController();
    const { views, container } = mount(controller, lines, { right: kind !== "new" });
    if (kind !== "new") act(() => controller.openRight({ view: "toc", target: "c1" }));
    act(() => views[1].focus());
    act(() => controller.openRight({ view: kind === "different" ? "stock" : "toc", target: "c1" }));
    const right = EditorView.findFromDOM(container.querySelectorAll<HTMLElement>(".cm-editor")[2])!;
    expect({
      focus: right.hasFocus,
      active: controller.snapshot().active,
      saved: controller.positions.screen("/")?.active,
      mode: controller.snapshot().mode,
    }).toEqual({ focus: true, active: "right", saved: "right", mode: "NORMAL" });
  });
});

describe("Vim が待つ文字とアプリの先頭キー", () => {
  it.each([{ motion: "f", target: " " }])(
    "$motion の次の $target を直ちに Vim に渡す",
    ({ motion, target }) => {
      const controller = new BufferController();
      for (const name of [
        "item.delete",
        "item.edit",
        "mark.prev",
        "mark.next",
        "diff.expand",
        "files.open-path",
      ])
        register(controller, name);
      const { views } = mount(controller, [{ kind: "text", text: `ab${target} tail` }]);
      key(views[1], motion);
      key(views[1], target);
      expect({
        cursor: views[1].state.selection.main.head,
        prefix: controller.snapshot().prefix,
      }).toEqual({ cursor: 2, prefix: "" });
    },
  );
  it.each([
    ["d", "d", "item.delete"],
    ["c", "c", "item.edit"],
    ["[", "c", "mark.prev"],
  ])("アプリの %s%s はその動作を呼ぶ", (first, second, name) => {
    const controller = new BufferController();
    const run = register(controller, name);
    const { views } = mount(controller);
    key(views[1], first);
    key(views[1], second);
    expect(run).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().prefix).toBe("");
  });
});

const shiftedMappings = Array.from({ length: 8 }, (_, mask) => ({
  keys: `<${mask & 1 ? "C-" : ""}${mask & 2 ? "A-" : ""}${mask & 4 ? "M-" : ""}S-a>`,
  event: {
    key: "A",
    ctrlKey: Boolean(mask & 1),
    altKey: Boolean(mask & 2),
    metaKey: Boolean(mask & 4),
    shiftKey: true,
  },
}));
const lessThanMappings = Array.from({ length: 8 }, (_, mask) => ({
  keys: `<${mask & 1 ? "C-" : ""}${mask & 2 ? "A-" : ""}${mask & 4 ? "M-" : ""}lt>`,
  event: {
    key: "<",
    code: "Comma",
    ctrlKey: Boolean(mask & 1),
    altKey: Boolean(mask & 2),
    metaKey: Boolean(mask & 4),
    shiftKey: true,
  },
}));
const shiftedSpecialMappings = [
  ["CR", "Enter"],
  ["Left", "ArrowLeft"],
  ["Space", " "],
].flatMap(([name, key]) =>
  Array.from({ length: 8 }, (_, mask) => ({
    keys: `<${mask & 1 ? "C-" : ""}${mask & 2 ? "A-" : ""}${mask & 4 ? "M-" : ""}S-${name}>`,
    event: {
      key,
      ctrlKey: Boolean(mask & 1),
      altKey: Boolean(mask & 2),
      metaKey: Boolean(mask & 4),
      shiftKey: true,
    },
  })),
);
const specialMappings = [
  ["Space", " "],
  ["CR", "Enter"],
  ["Esc", "Escape"],
  ["Tab", "Tab"],
  ["BS", "Backspace"],
  ["Del", "Delete"],
  ["Up", "ArrowUp"],
  ["Down", "ArrowDown"],
  ["Left", "ArrowLeft"],
  ["Right", "ArrowRight"],
  ["Home", "Home"],
  ["End", "End"],
  ["lt", "<"],
].map(([name, key]) => ({ keys: `<${name}>`, event: { key } }));
describe("保存した記法で動作を呼ぶ", () => {
  it.each([
    ...specialMappings,
    ...shiftedMappings,
    ...lessThanMappings,
    ...shiftedSpecialMappings,
    {
      keys: "<S-A-M-C-a>",
      event: { key: "A", ctrlKey: true, altKey: true, metaKey: true, shiftKey: true },
    },
  ])("$keys の設定を読み直して実際のキー入力で実行する", async ({ keys, event }) => {
    const controller = new BufferController({
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys, context: "normal", to: { action: "test.run" } }],
        }),
        save: vi.fn(),
        subscribe: () => () => {},
      },
    });
    const run = register(controller, "test.run");
    const { views } = mount(controller);
    await act(async () => {});
    key(views[1], event.key, Boolean("ctrlKey" in event && event.ctrlKey), event);
    expect(run).toHaveBeenCalledTimes(1);
    expect(getCM(views[1])?.state.vim?.inputState.keyBuffer).toEqual([]);
  });
});

it("左のツリーでプロジェクトを開き、別の行へ移動してから Ctrl+o で戻ると開いた行に戻る", async () => {
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
  const { store } = inboxFixture();
  const navigation = createNavigation({ kind: "home" }, () => {});
  const { controller, dispose } = createBrowserController(window, navigation.open);
  const mounted = render(
    <StrictMode>
      <SWRConfig value={{ provider: () => new Map() }}>
        <App
          controller={controller}
          navigation={navigation}
          renderTree={(route) => (
            <Tree
              store={store}
              route={route}
              terminals={{ open: async () => {} }}
              motion={fullMotion}
              schedule={() => () => {}}
            />
          )}
          loadScreen={async (route) =>
            route.kind === "home"
              ? {
                  kind: "ready",
                  title: "一覧",
                  fullWindow: true,
                  content: <InboxPage {...pageOptions(store, controller)} />,
                }
              : {
                  kind: "ready",
                  title: "プロジェクト",
                  fullWindow: true,
                  content: (
                    <ProjectPage
                      {...pageOptions(store, controller)}
                      id="p"
                      startConversation={async () => {
                        throw Error("not used");
                      }}
                    />
                  ),
                }
          }
        />
      </SWRConfig>
    </StrictMode>,
  );
  try {
    await act(async () => {});
    expect(screen.getByRole("region", { name: "一覧" })).toBeVisible();
    const tree = screen.getByRole("region", { name: "mantra" });
    const project = (await within(tree).findByText("shop-api", { exact: true })).closest("button")!;
    const key = async (value: string, ctrlKey = false) => {
      await act(async () => fireEvent.keyDown(document.activeElement!, { key: value, ctrlKey }));
    };
    act(() => project.focus());
    expect(project).toHaveFocus();
    await key("Enter");
    expect(window.location.pathname).toBe("/projects/p");
    expect(screen.getByRole("region", { name: "shop-api" })).toBeVisible();
    act(() => project.focus());
    await key("l");
    await key("j");
    const conversation = within(tree).getByText("予約 API の壁打ち").closest("button")!;
    expect(conversation).toHaveFocus();
    await key("o", true);
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("region", { name: "一覧" })).toBeVisible();
    expect(project).toHaveFocus();
    await key("Enter");
    expect(screen.getByRole("region", { name: "shop-api" })).toBeVisible();
    act(() => conversation.focus());
    await key("Enter");
    expect(window.location.pathname).toBe("/conversations/c");
    act(() => project.focus());
    await key("o", true);
    expect(window.location.pathname).toBe("/projects/p");
    expect(conversation).toHaveFocus();
  } finally {
    await act(async () => {
      mounted.unmount();
      dispose();
      store.dispose();
    });
  }
}, 15000);

it("（US-068）左のツリーのターミナルの行で Enter を押してターミナルを開き、Ctrl+o を押すと開く前の画面とツリーの行に戻る", async () => {
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
  const { store, api } = inboxFixture();
  api.projects.mockResolvedValue({
    homeTerminals: [],
    urgent: [],
    projects: [
      {
        id: "p",
        name: "shop-api",
        colorIndex: 0,
        counts: { decision: 0, instruction: 0, working: 0 },
        conversationTotal: 0,
        conversations: [],
        terminals: [{ id: "t1", worktreeId: null, name: "main" }],
      },
    ],
  });
  const navigation = createNavigation({ kind: "home" }, () => {});
  const { controller, dispose } = createBrowserController(window, navigation.open);
  const terminals = {
    open: async (_target: unknown, beforeShow: () => void) => {
      beforeShow();
      await controller.navigate("/terminals/t1");
    },
  };
  const mounted = render(
    <StrictMode>
      <SWRConfig value={{ provider: () => new Map() }}>
        <App
          controller={controller}
          navigation={navigation}
          renderTree={(route) => (
            <Tree
              store={store}
              route={route}
              terminals={terminals}
              motion={fullMotion}
              schedule={() => () => {}}
            />
          )}
          loadScreen={async (route) =>
            route.kind === "home"
              ? {
                  kind: "ready",
                  title: "一覧",
                  fullWindow: true,
                  content: <InboxPage {...pageOptions(store, controller)} />,
                }
              : { kind: "ready", title: "ターミナル", fullWindow: true, content: <p>端末</p> }
          }
        />
      </SWRConfig>
    </StrictMode>,
  );
  try {
    await act(async () => {});
    const tree = screen.getByRole("region", { name: "mantra" });
    fireEvent.click(await within(tree).findByRole("button", { name: /を開閉$/ }));
    const terminal = within(tree).getByRole("button", { name: "ターミナル main" });
    act(() => terminal.focus());
    await act(async () => fireEvent.keyDown(terminal, { key: "Enter" }));
    expect(window.location.pathname).toBe("/terminals/t1");
    const home = within(tree).getByRole("button", { name: "一覧" });
    act(() => home.focus());
    await act(async () => fireEvent.keyDown(home, { key: "o", ctrlKey: true }));
    expect(window.location.pathname).toBe("/");
    expect(terminal).toHaveFocus();
  } finally {
    await act(async () => {
      mounted.unmount();
      dispose();
      store.dispose();
    });
  }
}, 15000);

it("開いたままの右のウィンドウから別会話へ移動して、Ctrl+o で元の右の行へ戻る", async () => {
  const path = "/conversations/c1";
  window.history.replaceState(null, "", path);
  window.sessionStorage.clear();
  const navigation = createNavigation({ kind: "conversation", id: "c1" }, () => {});
  const { controller, dispose } = createBrowserController(window, navigation.open);
  const api = createConversationApi(async () =>
    Response.json({
      projects: [
        {
          id: "p",
          name: "shop-api",
          conversations: [
            { id: "c1", title: "最初の会話" },
            { id: "c2", title: "別の会話" },
            { id: "c3", title: "三番目の会話" },
          ],
          issues: [],
        },
      ],
    }),
  );
  const mounted = render(
    <StrictMode>
      <SWRConfig value={{ provider: () => new Map() }}>
        <App
          controller={controller}
          navigation={navigation}
          loadScreen={async ({ id }) => ({
            kind: "ready",
            title: "会話 " + id,
            content: (
              <Buffer side="main" lines={[{ kind: "text", text: id ?? "" }]} onReady={() => {}} />
            ),
          })}
          renderRight={(view) => (view.view === linksView ? <ConversationLinks api={api} /> : null)}
        />
      </SWRConfig>
    </StrictMode>,
  );
  const getEditor = (region: HTMLElement) => lineView(region);
  const currentLine = (view: EditorView) =>
    view.state.doc.lineAt(view.state.selection.main.head).text;
  const key = async (view: EditorView, value: string, ctrlKey = false) => {
    await act(async () => fireEvent.keyDown(view.contentDOM, { key: value, ctrlKey }));
  };
  const choose = (view: EditorView, text: string) => {
    const element = within(screen.getByRole("region", { name: linksTitle })).getByText(text, {
      exact: true,
    });
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: view.posAtDOM(element) } });
    });
    expect(currentLine(view)).toBe(text);
  };
  try {
    const main = getEditor(await screen.findByRole("region", { name: "会話 c1" }));
    act(() => main.focus());
    act(() => controller.openRight({ view: linksView, target: "" }));
    const right = await screen.findByRole("region", { name: linksTitle });
    await within(right).findByText("別の会話", { exact: true });
    const view = getEditor(right);
    choose(view, "別の会話");
    await key(view, "Enter");
    expect(window.location.pathname).toBe("/conversations/c2");
    await screen.findByRole("region", { name: "会話 c2" });
    expect(getEditor(screen.getByRole("region", { name: linksTitle })).contentDOM).toBe(
      view.contentDOM,
    );
    choose(view, "三番目の会話");
    await key(view, "o", true);
    expect(window.location.pathname).toBe(path);
    await screen.findByRole("region", { name: "会話 c1" });
    expect(currentLine(view)).toBe("別の会話");
    await key(view, "Enter");
    await screen.findByRole("region", { name: "会話 c2" });
    choose(view, "三番目の会話");
    await key(view, "Enter");
    await screen.findByRole("region", { name: "会話 c3" });
    choose(view, "最初の会話");
    await key(view, "o", true);
    expect(window.location.pathname).toBe("/conversations/c2");
    expect(currentLine(view)).toBe("三番目の会話");
  } finally {
    mounted.unmount();
    dispose();
  }
}, 15000);

it("Ctrl+o の遷移中に右の表示が置き換わると、別の表示へ履歴を適用しない", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const result = render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "本文" }]} onReady={() => {}} />}
      right={
        <Frame title="元の右" side="right">
          <Buffer
            viewName="original"
            side="right"
            lines={[
              { kind: "text", text: "先頭" },
              { kind: "text", text: "別の会話", target: { url: "/conversations/c2" } },
            ]}
            onReady={() => {}}
          />
        </Frame>
      }
    />,
  );
  const original = lineView(screen.getByRole("region", { name: "元の右" }));
  act(() => {
    original.focus();
    original.dispatch({ selection: { anchor: original.state.doc.line(2).from } });
  });
  key(original, "Enter");
  expect(controller.options.url).toBe("/conversations/c2");
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  controller.options.navigate = () => pending;
  key(original, "o", true);
  result.rerender(
    <Layout
      controller={controller}
      main={<Skeleton side="main" />}
      right={
        <Frame title="別の右" side="right">
          <Buffer
            key="replacement"
            viewName="replacement"
            side="right"
            lines={[
              { kind: "text", text: "別の先頭" },
              { kind: "text", text: "別の末尾" },
            ]}
            onReady={() => {}}
          />
        </Frame>
      }
    />,
  );
  await act(async () => finish());
  const replacement = lineView(screen.getByRole("region", { name: "別の右" }));
  expect(controller.options.url).toBe("/conversations/c1");
  expect(replacement.state.doc.toString()).toBe("別の先頭\n別の末尾");
  expect(replacement.state.doc.lineAt(replacement.state.selection.main.head).text).toBe("別の先頭");
});

describe("左のツリーの開閉", () => {
  const treeRegion = () => screen.queryByRole("region", { name: "ツリー" });
  const space = (view: EditorView, next: string) => {
    key(view, " ");
    key(view, next);
  };
  const ctrlW = (view: EditorView, next: string) => {
    key(view, "w", true);
    key(view, next);
  };
  const memory = (saved?: object) => {
    const values = new Map<string, string>(
      saved ? [["mantra:positions:v1", JSON.stringify(saved)]] : [],
    );
    return {
      getItem: (name: string) => values.get(name) ?? null,
      setItem: (name: string, value: string) => {
        values.set(name, value);
      },
    };
  };
  it("主のウィンドウを操作中に Space m を押すとツリーが消えて主のウィンドウが操作中のまま残り、もう一度押すとツリーが出て、主のウィンドウが操作中のまま残る", () => {
    const controller = new BufferController();
    const { views } = mount(controller);
    space(views[1], "m");
    expect(treeRegion()).toBeNull();
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
    space(views[1], "m");
    expect(treeRegion()).toBeInTheDocument();
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
  it("ツリーを操作中に Space m を押すとツリーが消え、主のウィンドウが操作中になる", () => {
    const controller = new BufferController();
    const { views } = mount(controller);
    ctrlW(views[1], "h");
    expect(controller.snapshot().active).toBe("tree");
    space(views[0], "m");
    expect(treeRegion()).toBeNull();
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
  it("ツリーを閉じているあいだ、主のウィンドウで Ctrl+w h を押しても操作中のウィンドウは変わらず、右のウィンドウで Ctrl+w h を押すと主のウィンドウへ移る", () => {
    const controller = new BufferController();
    const { views } = mount(controller, lines, { right: true });
    space(views[1], "m");
    ctrlW(views[1], "h");
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
    act(() => controller.focus("right"));
    ctrlW(views[2], "h");
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
  it("Space m でツリーを閉じて再読み込みするとツリーは閉じたまま出て、もう一度 Space m を押すとツリーが出る", () => {
    const storage = memory();
    const first = mount(new BufferController({ positions: new PositionStore(storage) }));
    space(first.views[1], "m");
    first.unmount();
    const { views } = mount(new BufferController({ positions: new PositionStore(storage) }));
    expect(treeRegion()).toBeNull();
    space(views[0], "m");
    expect(treeRegion()).toBeInTheDocument();
  });
  it("ツリーを閉じ、操作中のウィンドウをツリーと覚えた位置の記憶を読むと、主のウィンドウが操作中になる", () => {
    const storage = memory({
      positions: [],
      right: { current: null, stack: [] },
      active: "tree",
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: false,
    });
    const controller = new BufferController({ positions: new PositionStore(storage) });
    expect(controller.snapshot().active).toBe("main");
  });
  it("ツリーを閉じているときの右のウィンドウの出す幅は、段の幅から 30rem を引いた幅を上限にする", () => {
    const observed: [Element, ResizeObserverCallback][] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(element: Element) {
          observed.push([element, this.callback]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      const positions = new PositionStore();
      positions.setRightWidth(40);
      const { views } = mount(new BufferController({ positions }), lines, { right: true });
      const right = screen.getByRole("region", { name: "目次" }).parentElement!;
      const row = right.parentElement!;
      row.getBoundingClientRect = () => new DOMRect(0, 0, 65 * 16, 600);
      act(() => {
        for (const [element, callback] of observed)
          if (element === row) callback([], {} as ResizeObserver);
      });
      expect(right.style.width).toBe("20rem");
      space(views[1], "m");
      expect(right.style.width).toBe("35rem");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("右のウィンドウの境目をドラッグしているあいだに Space m でツリーを閉じると、ツリーの幅を 0 として上限を求め直す", () => {
    const positions = new PositionStore();
    positions.setRightWidth(20);
    const { views } = mount(new BufferController({ positions }), lines, { right: true });
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    right.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 65 * 16, 600);
    const edge = screen.getByRole("separator", { name: "右のウィンドウの幅" });
    fireEvent.pointerDown(edge, { button: 0, clientX: 800 });
    space(views[1], "m");
    fireEvent.pointerMove(window, { clientX: 800 - 10 * 16 });
    fireEvent.pointerUp(window, { clientX: 800 - 10 * 16 });
    expect(right.style.width).toBe("30rem");
  });
  it("ツリーで i を押して入力欄を開き、Ctrl+w k で主のウィンドウへ移って Space m でツリーを閉じ、入力欄を閉じると、主のウィンドウが操作中になる", () => {
    const close = vi.fn();
    const controller = new BufferController({
      prompt: () => ({ label: "指示", target: "会話", verb: "送る", submit: vi.fn(), close }),
    });
    const { views } = mount(controller);
    const prompt = () =>
      EditorView.findFromDOM(
        screen.getByRole("textbox", { name: "指示" }).closest<HTMLElement>(".cm-editor")!,
      )!;
    ctrlW(views[1], "h");
    key(views[0], "i");
    key(prompt(), "[", true);
    ctrlW(prompt(), "k");
    space(views[1], "m");
    ctrlW(views[1], "j");
    expect(controller.snapshot().active).toBe("prompt");
    key(prompt(), "[", true);
    expect(close.mock.calls).toEqual([[""]]);
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
  it("ツリーの行で Enter を押して画面を移り、Space m でツリーを閉じて右のウィンドウへ移ってから Ctrl+o を押すと、元の画面が開いて主のウィンドウが操作中になり、後で Space m でツリーを開いてもツリーのカーソルは動かない", async () => {
    const navigate = vi.fn();
    const controller = new BufferController({ url: "/a", navigate });
    const { views } = mount(controller, lines, {
      right: true,
      treeLines: [
        { kind: "text", text: "別の画面", target: { url: "/b" } },
        { kind: "text", text: "下" },
      ],
    });
    ctrlW(views[1], "h");
    key(views[0], "Enter");
    key(views[0], "j");
    space(views[0], "m");
    ctrlW(views[1], "l");
    expect(controller.snapshot().active).toBe("right");
    await act(async () => key(views[2], "o", true));
    expect(navigate.mock.calls).toEqual([["/b"], ["/a"]]);
    expect(controller.snapshot().active).toBe("main");
    space(views[1], "m");
    expect(controller.currentLine("tree")?.text).toBe("下");
  });
  it("ツリーを閉じてからツリーが復元先の Ctrl+o を押し、画面を開くあいだに右のウィンドウへ移ると、開いた後も右のウィンドウが操作中のまま残る", async () => {
    let finish = () => {};
    const controller = new BufferController({
      url: "/a",
      navigate: (url) =>
        url === "/a"
          ? new Promise<void>((resolve) => {
              finish = resolve;
            })
          : undefined,
    });
    const { views } = mount(controller, lines, {
      right: true,
      treeLines: [{ kind: "text", text: "別の画面", target: { url: "/b" } }],
    });
    ctrlW(views[1], "h");
    key(views[0], "Enter");
    space(views[0], "m");
    key(views[1], "o", true);
    ctrlW(views[1], "l");
    await act(async () => finish());
    expect(controller.options.url).toBe("/a");
    expect(controller.snapshot().active).toBe("right");
  });
  it("ツリーを閉じてから、同じ画面のツリーの行が復元先の Ctrl+o を右のウィンドウで押すと、主のウィンドウが操作中になる", () => {
    const controller = new BufferController();
    const { handles, views } = mount(controller, lines, { right: true });
    handles[0].pushJump(0);
    space(views[1], "m");
    ctrlW(views[1], "l");
    expect(controller.snapshot().active).toBe("right");
    key(views[2], "o", true);
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
  it("ツリーを閉じてからツリーが復元先の Ctrl+o を押し、画面を開くあいだに右のウィンドウで Space m でツリーを開くと、開いた後も右のウィンドウが操作中のまま残り、ツリーのカーソルは動かない", async () => {
    let finish = () => {};
    const controller = new BufferController({
      url: "/a",
      navigate: (url) =>
        url === "/a"
          ? new Promise<void>((resolve) => {
              finish = resolve;
            })
          : undefined,
    });
    const { views } = mount(controller, lines, {
      right: true,
      treeLines: [
        { kind: "text", text: "別の画面", target: { url: "/b" } },
        { kind: "text", text: "下" },
      ],
    });
    ctrlW(views[1], "h");
    key(views[0], "Enter");
    key(views[0], "j");
    space(views[0], "m");
    ctrlW(views[1], "l");
    key(views[2], "o", true);
    space(views[2], "m");
    expect(treeRegion()).toBeInTheDocument();
    await act(async () => finish());
    expect({
      active: controller.snapshot().active,
      line: controller.currentLine("tree")?.text,
    }).toEqual({ active: "right", line: "下" });
  });
  it("ツリーを操作中に機能のモーダルを開き、ツリーを閉じて右のウィンドウへ移ってからモーダルを閉じると、主のウィンドウが操作中になる", () => {
    const controller = new BufferController();
    const { views } = mount(controller, lines, { right: true });
    ctrlW(views[1], "h");
    const modal = { content: null, receiveKey: () => {} };
    act(() => {
      controller.openModal(modal);
      controller.toggleTree();
      controller.focus("right");
    });
    act(() => controller.closeModal(modal));
    expect(controller.snapshot().active).toBe("main");
    expect(views[1].hasFocus).toBe(true);
  });
});

it("プレフィックス変更後は新しい候補からだけ操作し、同じ設定の再配信では続きを入力できる", async () => {
  let changed = () => {};
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        leader: ",",
        entries: [{ keys: "<Space>P", context: "normal", to: { action: "back" } }],
      }),
      subscribe: (listener) => {
        changed = listener;
        return () => {};
      },
      save: vi.fn(),
    },
  });
  const run = register(controller, "stock.question");
  const {
    views: [, view],
  } = mount(controller);
  await act(async () => {});
  key(view, " ");
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  key(view, "q");
  key(view, ",");
  await act(async () => changed());
  expect(screen.getByLabelText("続けて押せるキー").textContent).toBe(
    ",q stock.questionm ツリーを開く・閉じる",
  );
  key(view, "q");
  expect(run).toHaveBeenCalledTimes(1);
});

it("メニューの候補は同じキーの通常動作より行の動作を優先し、Vim の右辺はプレフィックスで始まるものだけ案内する", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        leader: ",",
        entries: [
          { context: "normal", keys: "<Leader>Q", to: { action: "menu.next" } },
          { context: "normal", keys: "<Leader>Q", to: { action: "back" } },
          { context: "normal", keys: "<Leader>Z", to: { keys: "j" } },
          { context: "normal", keys: "X", to: { keys: "j" } },
          { context: "normal", keys: "<Leader>sZ", to: { action: "back" } },
        ],
      }),
      subscribe: () => () => {},
      save: vi.fn(),
    },
  });
  const {
    views: [, view],
  } = mount(controller);
  await act(async () => {});
  key(view, "2");
  key(view, "G");
  key(view, ",");
  expect(screen.getByLabelText("続けて押せるキー").textContent).toBe(
    ",m ツリーを開く・閉じるQ 並びの右のボタンへZ Vim: js +操作",
  );
  key(view, "Q");
  expect(controller.currentLine()?.action).toBe("delete");
});

it("設定を変えると Vim の回数と次の文字待ちだけを消す", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({ version: 1, entries: [] }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const {
    views: [, view],
  } = mount(controller, [{ kind: "text", text: "abcdef" }]);
  await act(async () => {});
  key(view, "2");
  await act(() => controller.command("map Q back"));
  key(view, "l");
  expect(view.state.selection.main.head).toBe(1);
  key(view, "f");
  await act(() => controller.command("map R back"));
  key(view, " ");
  expect(screen.getByLabelText("続けて押せるキー")).toBeVisible();
});

it("入力欄の移動と主の戻るが同じ xx でも、ウィンドウを移ると打ちかけを引き継がない", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        entries: [
          { context: "prompt", keys: "xx", to: { action: "win.up" } },
          { context: "normal", keys: "xx", to: { action: "back" } },
        ],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const back = register(controller, "back");
  const {
    views: [, main],
  } = mount(controller);
  await act(async () => {
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      submit: vi.fn(),
      close: vi.fn(),
    });
  });
  const prompt = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
  key(prompt, "Escape");
  key(prompt, "x");
  expect(controller.snapshot().prefix).toBe("x");
  key(prompt, "Escape");
  key(main, "x");
  expect(back).toHaveBeenCalledTimes(0);
  act(() => controller.focus("main"));
  key(main, "x");
  expect(back).toHaveBeenCalledTimes(1);
});

it("別のウィンドウに移ると Vim の回数と文字待ちを解除し、選択中の範囲は残す", async () => {
  const controller = new BufferController();
  const {
    views: [, view],
  } = mount(controller, [{ kind: "text", text: "abcdef" }]);
  const visitTree = () =>
    act(() => {
      controller.focus("tree");
      controller.focus("main");
    });
  key(view, "v");
  key(view, "3");
  visitTree();
  key(view, "l");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    "ab",
  );
  key(view, "Escape");
  key(view, "f");
  visitTree();
  key(view, " ");
  await act(async () => {});
  expect(screen.getByLabelText("続けて押せるキー")).toBeVisible();
});

it("画面の切り替えを始めたら以前の候補を消し、同じ側の表示が差し替わっても続きを受け付けない", () => {
  const controller = new BufferController();
  const {
    views: [, view],
  } = mount(controller);
  key(view, " ");
  act(() => {
    controller.changeScreen("/settings");
  });
  expect(controller.snapshot().prefix).toBe("");
  const handle = {
    name: "設定",
    temporary: true,
    url: "/settings",
    posKey: "settings",
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    lines: () => [],
    place() {},
    scrollCursor() {},
    focus() {},
  };
  key(view, " ");
  act(() => {
    controller.registerWindow("main", { ...handle, view: "settings", identity: {} });
  });
  key(view, "m");
  expect(controller.snapshot().treeOpen).toBe(true);
});

it("0 を先頭に持つ割り当ては通常の動作も選択中の Vim の移動も一度だけ実行する", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        leader: "0",
        entries: [
          { context: "normal", keys: "0", to: null },
          { context: "visual", keys: "0Q", to: { keys: "l" } },
        ],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const {
    views: [, view],
  } = mount(controller, [{ kind: "text", text: "abc" }]);
  await act(async () => {});
  key(view, "0");
  key(view, "m");
  expect(controller.snapshot().treeOpen).toBe(false);
  key(view, "v");
  key(view, "0");
  key(view, "Q");
  await act(async () => {});
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    "ab",
  );
});

it("プレフィックスが 0 でも 10 の末尾は回数として読み取る", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({
        version: 1,
        leader: "0",
        entries: [{ context: "normal", keys: "0", to: null }],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  const {
    views: [, view],
  } = mount(controller, [{ kind: "text", text: "abcdefghijk" }]);
  await act(async () => {});
  for (const token of "10l") key(view, token);
  expect(view.state.selection.main.head).toBe(10);
});

it("Vim はプレフィックスの途中の PageDown で候補を閉じ、修飾キーだけでは閉じない", async () => {
  const controller = new BufferController();
  const {
    views: [, view],
  } = mount(controller);
  key(view, " ");
  expect(fireEvent.keyDown(view.contentDOM, { key: "PageDown" })).toBe(false);
  expect(screen.queryByLabelText("続けて押せるキー")).toBeNull();
  key(view, "m");
  expect(controller.snapshot().treeOpen).toBe(true);
  key(view, "Escape");
  key(view, " ");
  key(view, "Shift");
  key(view, "m");
  expect(controller.snapshot().treeOpen).toBe(false);
  await act(async () => {});
});

it("割り当ての確認中は会話のボタンをクリックしても動かず、取り消した後は実行できる", async () => {
  const controller = new BufferController({
    keymap: {
      load: async () => ({ version: 1, entries: [] }),
      save: async () => {},
      subscribe: () => () => {},
    },
  });
  const save = register(controller, "save");
  const {
    views: [, view],
  } = mount(controller);
  await act(() => controller.command("map j back"));
  const button = () => view.contentDOM.querySelector(".cm-menu-button")!;
  await userEvent.click(button());
  expect(save).not.toHaveBeenCalled();
  key(view, "n");
  await userEvent.click(button());
  expect(save).toHaveBeenCalledOnce();
});

async function mapWithDelayedRead() {
  const config: KeymapConfig = { version: 1, entries: [] };
  const loadLatest = vi.fn(async () => config);
  const replace = vi.fn(async (entries: KeymapEntry[]) => ({ ...config, entries }));
  const controller = new BufferController({
    keymap: { load: async () => config, loadLatest, replace, subscribe: () => () => {} },
  });
  const {
    views: [, view, right],
  } = mount(controller, lines, { right: true });
  await act(async () => {});
  const delay = () => {
    const read = deferred<KeymapConfig>();
    loadLatest.mockReturnValueOnce(read.promise);
    return () => act(async () => read.resolve(config));
  };
  const submit = async (value: string) => {
    key(view, ":");
    const input = screen.getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
  };
  return { delay, submit, replace, view, right };
}

it("キー変更の読み直しと承認後の再取得で同じ行をクリックしても、確認と保存を続ける", async () => {
  const { view, delay, submit, replace } = await mapWithDelayedRead();
  const line = () => view.contentDOM.querySelector(".cm-line")!;
  const finish = delay();
  await submit("map j back");
  await userEvent.click(line());
  await finish();
  expect(screen.getByLabelText("操作の確認")).toBeVisible();
  const finishApproved = delay();
  key(view, "y");
  await userEvent.click(line());
  await finishApproved();
  expect(replace).toHaveBeenCalledOnce();
  expect(screen.getByText("キーの割り当てを保存しました")).toBeVisible();
});

it("読み直し中に範囲選択に入り元のモードへ戻ったらキー変更の確認を出さない", async () => {
  const { view, delay, submit, replace } = await mapWithDelayedRead();
  const finish = delay();
  await submit("map j back");
  await act(async () => key(view, "v"));
  await act(async () => key(view, "Escape"));
  await finish();
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
  await submit("map <F4> back");
  expect(replace).toHaveBeenCalledOnce();
});

it("別ウィンドウへのクリックで未送信の変更を中止し、送信済みの保存を続ける", async () => {
  const { view, right, delay, submit, replace } = await mapWithDelayedRead();
  const other = () => userEvent.click(right.contentDOM.querySelector(".cm-line")!);
  const finish = delay();
  await submit("map <F4> back");
  await other();
  await finish();
  expect(replace.mock.calls).toEqual([]);
  await userEvent.click(view.contentDOM.querySelector(".cm-line")!);
  const saved = deferred<KeymapConfig>();
  replace.mockReturnValueOnce(saved.promise);
  await submit("map <F5> back");
  await other();
  const entries = [{ context: "normal", keys: "<F5>", to: { action: "back" } }] as const;
  expect(replace.mock.calls).toEqual([[entries]]);
  await act(async () => saved.resolve({ version: 1, entries: [...entries] }));
  await userEvent.click(view.contentDOM.querySelector(".cm-line")!);
  key(view, "F5");
  expect(screen.getByText("これより前の画面はありません")).toBeVisible();
});

describe("本文の Web リンク", () => {
  const url = "https://example.com/guide";
  const text = `[操作ガイド](${url} "題")`;
  const answer: LineInfo = { kind: "text", text, markdown: true };
  it.each([
    "conversation",
    "thread",
    "stock-thread",
    "subagent",
    "markdown-file",
    "project-markdown-file",
  ])(
    "（US-077）%s では Normal モードのカーソルの下のリンクを原文で出し、リンク名と URL のどちらの go でも開き、括弧では開かず、回数が付いても一つだけ開く",
    async (name) => {
      const openLink = vi.fn();
      const file = name.endsWith("markdown-file");
      const { views } = mount(
        new BufferController({ openLink }),
        [file ? { kind: "text", text } : answer],
        { view: name, display: file ? markdownPreview : undefined },
      );
      const view = views[1];
      expect(
        within(view.contentDOM)
          .getAllByRole("link")
          .map((node) => node.textContent),
      ).toEqual(["操作ガイド", url]);
      await act(async () => {
        for (const token of "gol3go7lgovgo") key(view, token);
      });
      expect(openLink.mock.calls).toEqual([[url], [url]]);
    },
  );

  it("（US-077）:<数> で行の頭がリンクの行へ移ると、移る前の表示で最初の見えている文字に置く", async () => {
    const controller = new BufferController({ url: "/conversations/c1" });
    const { views } = mount(controller, [{ ...answer, text: "前の行" }, answer], {
      view: "conversation",
    });

    await act(() => controller.command(":2"));

    const view = views[1];
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from + 1);
  });

  it("（US-077）保存した位置がリンクの URL の中なら、見えている文字へ寄せずにその桁に置き、リンクを原文で出す", () => {
    const row = `前の${text}`;
    const controller = new BufferController({ url: "/conversations/c1" });
    controller.positions.setPosition("/conversations/c1:main:conversation", {
      line: 0,
      column: 15,
      topLine: 0,
    });

    const { views } = mount(controller, [{ ...answer, text: row }], { view: "conversation" });

    const view = views[1];
    expect([
      view.state.selection.main.head,
      view.contentDOM.querySelector(".cm-line")?.textContent,
    ]).toEqual([15, row]);
  });

  it("（US-077）あなたの本文は原文を保ち、折りたたみの直後でも送った URL だけを開く。画像、コード、ツールの出力と相対パスは開かない", () => {
    const openLink = vi.fn();
    const body = `**確認** ${url}。 www.example.com/p?x=1[参照 https://next.test/v](guide.md "題") \`https://code.com\` ![画像](https://img.com)`;
    const { views } = mount(
      new BufferController({ openLink }),
      [
        { kind: "text", text: "<details open>", seq: 1, seqLine: 0, band: "you" },
        { kind: "text", text: "[資料](https://doc.test)", seq: 1, seqLine: 1, band: "you" },
        { kind: "text", text: "</details>", seq: 1, seqLine: 2, band: "you" },
        { kind: "text", text: body, seq: 1, seqLine: 3, band: "you" },
        { kind: "tool", text: "https://tool.com", seq: 2, band: "ai" },
        { ...answer, text: "[資料](./index.md) [送信](mailto:a@test)", band: "you" },
      ],
      { view: "conversation" },
    );
    const view = views[1];
    const link = within(view.contentDOM).getByRole("link");
    expect(link.closest(".cm-line")?.textContent).toBe(body);
    expect(link.textContent).toBe(url);
    act(() => view.dispatch({ selection: { anchor: view.posAtDOM(link) } }));
    key(view, "g");
    key(view, "o");
    expect(openLink.mock.calls).toEqual([[url]]);
  });

  function pointerFixture() {
    const openLink = vi.fn();
    const navigate = vi.fn();
    const { views, handles } = mount(
      new BufferController({ openLink, navigate }),
      [{ ...answer, target: { url: "/row" } }],
      { view: "conversation" },
    );
    const view = views[1];
    const link = () => within(view.contentDOM).getAllByRole("link")[0];
    function click(init: MouseEventInit) {
      fireEvent.mouseDown(link(), init);
      fireEvent.mouseUp(link(), init);
      fireEvent.click(link(), init);
    }
    return { view, handle: handles[1], link, click, openLink, navigate };
  }

  it("（US-024）Ctrl を押しながらクリックしてもリンクを開かない", async () => {
    const { click, openLink } = pointerFixture();
    await act(async () => click({ ctrlKey: true, detail: 1 }));
    expect(openLink.mock.calls).toEqual([]);
  });

  it("（US-024）ダブルクリックではリンクを一つだけ開き、行の操作をしない", async () => {
    const { click, link, openLink, navigate } = pointerFixture();
    await act(async () => {
      click({ detail: 1 });
      click({ detail: 2 });
      fireEvent.doubleClick(link(), { detail: 2 });
    });
    expect({ links: openLink.mock.calls, rows: navigate.mock.calls }).toEqual({
      links: [[url]],
      rows: [],
    });
  });

  it("（US-024）1 回目のクリックでリンクが原文に替わり、ダブルクリックの 2 回目がリンクの外に届いても、リンクを一つだけ開いて行の操作をしない", async () => {
    const openLink = vi.fn();
    const navigate = vi.fn();
    const { views } = mount(
      new BufferController({ openLink, navigate }),
      [{ ...answer, text: `前の${text}`, target: { url: "/row" } }],
      { view: "conversation" },
    );
    const view = views[1];
    vi.spyOn(view, "posAndSideAtCoords").mockReturnValue({ pos: 4, assoc: 1 });
    const label = within(view.contentDOM).getByRole("link");
    const line = () => view.contentDOM.querySelector(".cm-line")!;

    await act(async () => {
      fireEvent.mouseDown(label, { detail: 1, button: 0 });
      fireEvent.mouseUp(label, { detail: 1, button: 0 });
      fireEvent.click(label, { detail: 1, button: 0 });
    });
    expect(line().textContent).toBe(`前の${text}`);
    await act(async () => {
      fireEvent.mouseDown(line(), { detail: 2, button: 0 });
      fireEvent.mouseUp(line(), { detail: 2, button: 0 });
      fireEvent.click(line(), { detail: 2, button: 0 });
      fireEvent.doubleClick(line(), { detail: 2 });
    });

    expect({ links: openLink.mock.calls, rows: navigate.mock.calls }).toEqual({
      links: [[url]],
      rows: [],
    });
  });

  it("（US-024）リンクからドラッグすると文字が選択され、リンクは開かない", async () => {
    const { view, link, openLink } = pointerFixture();
    vi.spyOn(view, "posAndSideAtCoords").mockImplementation(({ x }) => ({
      pos: x === 100 ? 1 : 3,
      assoc: 1,
    }));
    await act(async () => {
      fireEvent.mouseDown(link(), { detail: 1, buttons: 1, clientX: 100 });
      fireEvent.mouseMove(view.contentDOM, { buttons: 1, clientX: 120 });
      fireEvent.mouseUp(view.contentDOM, { clientX: 120, detail: 1 });
      fireEvent.click(view.contentDOM, { detail: 1 });
    });
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      "操作",
    );
    expect(openLink.mock.calls).toEqual([]);
  });

  it.each([
    { label: "外で離す", move: false },
    { label: "外へ動かして戻る", move: true },
  ])("（US-024）押したリンクの端から 2px $label とクリックを取り消す", async ({ move }) => {
    const { view, link, openLink } = pointerFixture();
    const rectangles = [new DOMRect(90, 0, 11, 12), new DOMRect(0, 12, 108, 12)];
    link().getClientRects = () => Object.assign(rectangles, { item: (i: number) => rectangles[i] });
    await act(async () => {
      fireEvent.mouseDown(link(), { detail: 1, buttons: 1, clientX: 100 });
      if (move) fireEvent.mouseMove(view.contentDOM, { buttons: 1, clientX: 102 });
      fireEvent.mouseUp(move ? link() : view.contentDOM, { detail: 1, clientX: move ? 100 : 102 });
    });
    expect(openLink.mock.calls).toEqual([]);
  });

  it("（US-024）リンク名の太字の境目で 2px 動いても同じリンクを開く", async () => {
    const openLink = vi.fn();
    const { views } = mount(
      new BufferController({ openLink }),
      [lines[0], { ...answer, text: `[操作**ガイド**](${url})` }],
      { view: "conversation" },
    );
    const view = views[1];
    const [left, right] = within(view.contentDOM).getAllByRole("link");
    for (const [index, element] of [left, right].entries()) {
      const rect = new DOMRect(91 + index * 10, 0, 10, 12);
      element.getClientRects = () => Object.assign([rect], { item: () => rect });
    }
    await act(async () => {
      fireEvent.mouseDown(left, { detail: 1, buttons: 1, clientX: 100 });
      fireEvent.mouseUp(view.contentDOM, { detail: 1, clientX: 102 });
    });
    expect(openLink.mock.calls).toEqual([[url]]);
  });

  it("（US-024）メニューの保存中も本文のリンクをクリックでき、保存は重複しない", async () => {
    const openLink = vi.fn();
    const controller = new BufferController({ openLink });
    const pending = deferred<void>();
    const save = register(
      controller,
      "save",
      vi.fn(() => pending.promise),
    );
    const { views } = mount(controller, [answer, lines[1]], { view: "conversation" });
    const view = views[1];
    key(view, "1");
    key(view, "Enter");
    await userEvent.click(view.contentDOM.querySelector(".cm-menu-name")!);
    await userEvent.click(within(view.contentDOM).getByRole("link", { name: "操作ガイド" }));
    await act(async () => pending.resolve());
    expect({ saves: save.mock.calls.length, links: openLink.mock.calls }).toEqual({
      saves: 1,
      links: [[url]],
    });
  });

  it("（US-024）押した後に本文が更新されてリンク先が変わったら開かない", async () => {
    const { handle, link, view, openLink } = pointerFixture();
    await act(async () => {
      fireEvent.mouseDown(link(), { detail: 1 });
      handle.replaceAll([{ ...answer, text: text.replace("guide", "other") }]);
      fireEvent.mouseUp(view.contentDOM, { detail: 1 });
    });
    await act(async () => key(view, "v"));
    expect(
      within(view.contentDOM).getByRole("link", { name: "https://example.com/other" }),
    ).toBeVisible();
    expect(openLink.mock.calls).toEqual([]);
  });

  it("（US-024）go を解除して gx に変えるとヘルプと操作が替わり、gg と gf が使える", async () => {
    const openLink = vi.fn();
    const controller = new BufferController({
      openLink,
      keymap: {
        load: async () => ({
          version: 1,
          entries: [
            { context: "normal", keys: "go", to: null },
            { context: "normal", keys: "gx", to: { action: "link.open" } },
          ],
        }),
        save: vi.fn(),
        subscribe: () => () => {},
      },
    });
    const path = register(controller, "files.open-path");
    const { views } = mount(controller, [answer, { kind: "text", text: "guide.md" }], {
      view: "conversation",
    });
    await act(async () => {});
    const view = views[1];
    for (const token of "jgfgglgo") key(view, token);
    expect(openLink.mock.calls).toEqual([]);
    for (const token of "gx") key(view, token);
    const help = helpLines(controller.bindingSnapshot(), controller.actions, controller.commands);
    expect({
      help: help.find((line) => line.cols?.[2] === "link.open")?.cols,
      files: path.mock.calls.map(([ctx]) => ctx.line),
      links: openLink.mock.calls,
    }).toEqual({
      help: [
        "g x",
        "カーソルの下のリンクを開く",
        "link.open",
        "会話・スレッド・サブエージェント・Markdown ファイル",
      ],
      files: [1],
      links: [[url]],
    });
  });
});

function mountSplits(
  controller: BufferController,
  props: {
    right?: boolean;
    renderRight?: (view: { view: string; target: string }) => ReactNode;
    beforeSearch?: () => Promise<void>;
  } = {},
) {
  const handles: BufferHandle[] = [];
  const result = render(
    <Layout
      controller={controller}
      main={null}
      renderRight={props.renderRight}
      renderSplit={(id) => (
        <Frame title={`画面 ${id}`} side="main">
          <Buffer
            side="main"
            viewName="conversation"
            lines={lines}
            beforeSearch={props.beforeSearch}
            onReady={(handle) => handles.push(handle)}
          />
        </Frame>
      )}
      right={
        props.right ? (
          <Frame title="目次" side="right">
            <Buffer
              side="right"
              lines={[{ kind: "text", text: "章" }]}
              onReady={(handle) => handles.push(handle)}
            />
          </Frame>
        ) : undefined
      }
      tree={
        <Frame title="ツリー" side="tree">
          <Buffer
            side="tree"
            lines={[{ kind: "text", text: "一覧" }]}
            onReady={(handle) => handles.push(handle)}
          />
        </Frame>
      }
    />,
  );
  const viewOf = (title: string) => {
    const region = screen.getByRole("region", { name: title });
    return EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
  };
  const headingBold = (title: string) =>
    screen
      .getByRole("region", { name: title })
      .querySelector("h2")
      ?.parentElement?.classList.contains("font-bold") ?? false;
  return { ...result, handles, viewOf, headingBold };
}

function splitHandle(side: string, splitId: string, url: string, focus = vi.fn()) {
  return {
    focus,
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    view: side,
    name: side,
    posKey: `${splitId}:${side}`,
    url,
    scrollCursor: () => {},
  };
}

describe("分割ウィンドウ", () => {
  it("Ctrl+w j / Ctrl+w k で上下の分割ウィンドウへフォーカスを移し、端では動かず、操作中の見出しの印が移る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    controller.toggleTree();
    const { viewOf, headingBold } = mountSplits(controller);
    act(() => viewOf("画面 w1").focus());
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      w1: headingBold("画面 w1"),
      w2: headingBold("画面 w2"),
    }).toEqual({ split: "w1", active: "main", w1: true, w2: false });
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "j");
    expect({
      split: controller.snapshot().splitId,
      w1: headingBold("画面 w1"),
      w2: headingBold("画面 w2"),
    }).toEqual({ split: "w2", w1: false, w2: true });
    key(viewOf("画面 w2"), "w", true);
    key(viewOf("画面 w2"), "k");
    expect(controller.snapshot().splitId).toBe("w1");
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "k");
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "h");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w1", active: "main" });
  });

  it("Ctrl+w l / Ctrl+w h で左右の分割ウィンドウへフォーカスを移し、端では動かず、ツリーから Ctrl+w l で左端の分割ウィンドウへ入る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    controller.focusSplit("w1");
    controller.toggleTree();
    const { viewOf } = mountSplits(controller);
    act(() => viewOf("画面 w1").focus());
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "l");
    expect(controller.snapshot().splitId).toBe("w1");
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "h");
    expect(controller.snapshot().splitId).toBe("w2");
    key(viewOf("画面 w2"), "w", true);
    key(viewOf("画面 w2"), "h");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w2", active: "main" });
    act(() => controller.toggleTree());
    const tree = EditorView.findFromDOM(
      screen.getByRole("region", { name: "ツリー" }).querySelector<HTMLElement>(".cm-editor")!,
    )!;
    act(() => tree.focus());
    key(tree, "w", true);
    key(tree, "l");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w2", active: "main" });
  });

  it("下の分割ウィンドウから左のツリーへ移り Ctrl+w l で上の分割ウィンドウへ入ったあと、Ctrl+w j で下の分割ウィンドウの主のウィンドウへ移る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    const { viewOf, headingBold } = mountSplits(controller);
    act(() => viewOf("画面 w2").focus());
    key(viewOf("画面 w2"), "w", true);
    key(viewOf("画面 w2"), "h");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w2", active: "tree" });
    key(viewOf("ツリー"), "w", true);
    key(viewOf("ツリー"), "l");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w1", active: "main" });
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "j");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      w2: headingBold("画面 w2"),
      focus: viewOf("画面 w2").hasFocus,
    }).toEqual({ split: "w2", active: "main", w2: true, focus: true });
  });

  it("左のツリーへ移ってから別の分割ウィンドウへ移っても、元の分割ウィンドウの画面の記憶の操作中のウィンドウはツリーにならず、戻ると前のウィンドウが操作中になる", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.openRight({ view: "timeline", target: "c2" });
    mountSplits(controller, { right: true });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w2", active: "right" });
    act(() => controller.focus("tree"));
    await act(async () => {
      await controller.run("win.right");
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c2")?.active,
    }).toEqual({ split: "w1", active: "main", memory: "right" });
    await act(async () => {
      await controller.run("win.down");
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w2", active: "right" });
  });

  it("左のツリーから開いた画面の分割ウィンドウへ Ctrl+w で移ると、左のツリーではなく主のウィンドウへフォーカスを置く", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.positions.setScreen("/conversations/c2", { active: "tree" });
    const { headingBold } = mountSplits(controller);
    await act(async () => {
      await controller.run("win.down");
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      w2: headingBold("画面 w2"),
    }).toEqual({ split: "w2", active: "main", w2: true });
  });

  it("上下の分割ウィンドウがあるときは Ctrl+w j / k が分割ウィンドウへ移り、無いときは入力欄と会話の間を移る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      submit: vi.fn(),
      close: vi.fn(),
    });
    controller.focus("main");
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    const { viewOf } = mountSplits(controller);
    act(() => viewOf("画面 w1").focus());
    key(viewOf("画面 w1"), "w", true);
    key(viewOf("画面 w1"), "j");
    expect(controller.snapshot().splitId).toBe("w2");
    key(viewOf("画面 w2"), "w", true);
    key(viewOf("画面 w2"), "k");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w1", active: "main" });
    act(() => {
      controller.focusSplit("w2");
      controller.closeSplitWindow();
      controller.focus("main");
    });
    const main = viewOf("画面 w1");
    key(main, "w", true);
    key(main, "j");
    expect({
      active: controller.snapshot().active,
      prompt: controller.snapshot().prompt?.label,
    }).toEqual({
      active: "prompt",
      prompt: "指示",
    });
    key(promptView(), "Escape");
    key(promptView(), "w", true);
    key(promptView(), "k");
    expect(controller.snapshot().active).toBe("main");
  });

  it("フォーカスを別の分割ウィンドウへ移すと右のウィンドウは閉じず、移った先の会話のタイムラインに切り替わり、戻すと元の会話のタイムラインに戻る", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("main");
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focus("main");
    const { headingBold } = mountSplits(controller, {
      renderRight: (view) => (
        <Frame title={view.view} side="right">
          <Buffer side="right" lines={[{ kind: "text", text: view.target }]} onReady={() => {}} />
        </Frame>
      ),
    });
    expect({
      current: controller.right.current,
      region: screen.getByRole("region", { name: "timeline" }) !== null,
    }).toEqual({
      current: { view: "timeline", target: "c2" },
      region: true,
    });
    act(() => {
      controller.focusSplit("w1");
    });
    expect(controller.right.current).toEqual({ view: "timeline", target: "c1" });
    expect(screen.getByRole("region", { name: "timeline" })).toBeInTheDocument();
    act(() => {
      controller.focusSplit("w2");
    });
    expect(controller.right.current).toEqual({ view: "timeline", target: "c2" });
    expect(headingBold("画面 w2")).toBe(true);
  });

  it("右のウィンドウを q で閉じてから別の分割ウィンドウへ移り、元へ戻っても右のウィンドウは閉じたままである", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("main");
    const { viewOf } = mountSplits(controller, {
      renderRight: (view) => (
        <Frame title={view.view} side="right">
          <Buffer side="right" lines={[{ kind: "text", text: "右" }]} onReady={() => {}} />
        </Frame>
      ),
    });
    act(() => controller.focus("right"));
    key(viewOf("画面 w1"), "q");
    expect({ closed: controller.rightClosed, current: controller.right.current }).toEqual({
      closed: true,
      current: null,
    });
    act(() => {
      controller.focusSplit("w2");
      controller.focusSplit("w1");
    });
    expect({ closed: controller.rightClosed, current: controller.right.current }).toEqual({
      closed: true,
      current: null,
    });
  });

  it("Ctrl+w c / q で操作中の分割ウィンドウを閉じて隣へフォーカスを移し、1 つだけのときは閉じずメッセージを出す", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller);
    act(() => {
      controller.focusSplit("w2");
    });
    await act(async () => {
      await controller.run("win.close");
    });
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ ids: ["w1"], focused: "w1", active: "main" });
    await act(async () => {
      await controller.run("win.close");
    });
    expect({
      ids: controller.splitWindows.ids(),
      notice: controller.snapshot().notice,
    }).toEqual({
      ids: ["w1"],
      notice: { message: "最後の分割ウィンドウは閉じられません", kind: "error" },
    });
  });

  it("分割が 2 つ以上のときの :q は操作中の分割ウィンドウを閉じ、右のウィンドウや横のファイルを操作中なら今までの動きをする", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller);
    act(() => {
      controller.focusSplit("w2");
    });
    await act(async () => {
      await controller.command(":q");
    });
    expect(controller.splitWindows.ids()).toEqual(["w1"]);
    act(() => {
      controller.openRight({ view: "timeline", target: "c1" });
      controller.focus("right");
    });
    await act(async () => {
      await controller.command(":q");
    });
    expect({ ids: controller.splitWindows.ids(), right: controller.right.current }).toEqual({
      ids: ["w1"],
      right: null,
    });
    await act(async () => {
      await controller.command(":q");
    });
    expect(controller.snapshot().notice).toEqual({
      message: "これより前の画面はありません",
      kind: "info",
    });
  });

  it("2 つの分割ウィンドウがあるとき、分割ウィンドウの入力欄や左のツリーを操作中の :q も操作中の分割ウィンドウを閉じる", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller);
    act(() => {
      controller.focusSplit("w2");
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      });
    });
    await act(async () => {
      await controller.command(":q");
    });
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
    }).toEqual({ ids: ["w1"], focused: "w1" });
    await act(async () => {
      await controller.openInNewSplit("vertical", "/b", "none");
    });
    const second = controller.splitWindows.ids()[1];
    act(() => {
      controller.focusSplit("w1");
      controller.focus("tree");
    });
    await act(async () => {
      await controller.command(":q");
    });
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
    }).toEqual({ ids: [second], focused: second });
  });

  it("入力欄を開いたまま Ctrl+w で別の分割ウィンドウへ移っても、元の分割ウィンドウの入力欄は開いたままで書きかけも残る", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    mountSplits(controller);
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "書きかけ",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    controller.setPromptDraft("書きかけの文");
    await act(async () => {
      await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    expect({
      visible: screen.getByRole("textbox", { name: "指示" }) !== null,
      stored: controller.splitPromptsFor("w1")?.draft,
      activePrompt: controller.snapshot().prompt,
    }).toEqual({ visible: true, stored: "書きかけの文", activePrompt: null });
    act(() => {
      controller.focusSplit("w1");
    });
    expect({
      prompt: controller.snapshot().prompt?.label,
      text: controller.promptText(),
      active: controller.snapshot().active,
    }).toEqual({ prompt: "指示", text: "書きかけの文", active: "main" });
    act(() => controller.focus("prompt"));
    expect(
      EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" })!)!.state.doc.toString(),
    ).toBe("書きかけの文");
  });

  it("同じ画面を別の分割ウィンドウから開くとその分割ウィンドウへフォーカスを移し、同じ画面を 2 つの分割ウィンドウに開かない", async () => {
    const navigate = vi.fn();
    const controller = new BufferController({ url: "/conversations/c1", navigate });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    expect(controller.splitWindows.ids()).toEqual(["w1", "w2"]);
    await controller.navigate("/conversations/c1?seq=3");
    expect({
      split: controller.snapshot().splitId,
      urls: controller.splitWindows.splits().map((split) => split.url),
      navigate: navigate.mock.calls,
    }).toEqual({
      split: "w1",
      urls: ["/conversations/c1?seq=3", "/conversations/c2"],
      navigate: [["/conversations/c2", undefined], ["/conversations/c1?seq=3"]],
    });
  });

  it("まだどの分割ウィンドウにも開いていない画面を開くと、操作中の分割ウィンドウの画面だけが替わる", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    await controller.navigate("/conversations/c3");
    expect(controller.splitWindows.splits().map((split) => split.url)).toEqual([
      "/conversations/c1",
      "/conversations/c3",
    ]);
    expect(controller.snapshot().splitId).toBe("w2");
  });

  it("分割ウィンドウで入力欄を開いても操作中の分割ウィンドウの見出しの印は残り、右のウィンドウから開いた入力欄では印を付けない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    const { headingBold } = mountSplits(controller, { right: true });
    act(() => {
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      });
    });
    expect({
      w1: headingBold("画面 w1"),
      w2: headingBold("画面 w2"),
      active: controller.snapshot().active,
    }).toEqual({ w1: true, w2: false, active: "prompt" });
    act(() => {
      controller.openPrompt(
        { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close: vi.fn() },
        "right",
      );
    });
    expect({
      w1: headingBold("画面 w1"),
      w2: headingBold("画面 w2"),
      active: controller.snapshot().active,
    }).toEqual({ w1: false, w2: false, active: "prompt" });
  });

  it("入力欄を開いているあいだに画面を表示しても、操作中のウィンドウは入力欄のままにする", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    act(() => {
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      });
    });
    act(() => {
      controller.applyScreen("/conversations/c2", "main");
    });
    expect({ active: controller.snapshot().active, split: controller.snapshot().splitId }).toEqual({
      active: "prompt",
      split: "w2",
    });
  });

  it("分割ウィンドウの中の見出しをマウスで押すと、その分割ウィンドウとウィンドウへフォーカスを移し、見出しの印が移る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    const { headingBold } = mountSplits(controller);
    fireEvent.mouseDown(screen.getByRole("heading", { name: "画面 w2" }));
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      w1: headingBold("画面 w1"),
      w2: headingBold("画面 w2"),
    }).toEqual({ split: "w2", active: "main", w1: false, w2: true });
  });

  it.each(["list", "table"] as const)(
    "分割ウィンドウの %s の見出しをマウスで押すと、その分割ウィンドウと主のウィンドウへフォーカスを移す",
    async (side) => {
      const controller = new BufferController({ url: "/a", navigate: vi.fn() });
      await controller.openInNewSplit("vertical", "/b", "none");
      controller.focusSplit("w1");
      render(
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) => (
            <Frame title={`画面 ${id}`} side={id === "w1" ? "main" : side}>
              <Buffer side={id === "w1" ? "main" : side} lines={lines} onReady={() => {}} />
            </Frame>
          )}
        />,
      );
      fireEvent.mouseDown(screen.getByRole("heading", { name: "画面 w2" }));
      expect({
        split: controller.snapshot().splitId,
        active: controller.snapshot().active,
      }).toEqual({ split: "w2", active: "main" });
    },
  );

  it("右のウィンドウの入力欄では、下の分割ウィンドウがあっても Ctrl+w j で画像の段へ移り、画像が無ければ分割ウィンドウへ移らない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("right");
    controller.openPrompt(
      {
        label: "返信",
        target: "会話",
        verb: "送る",
        pastedImages: [{ id: "img", url: "/img" }],
        submit: vi.fn(),
        close: vi.fn(),
      },
      "right",
    );
    controller.focus("prompt");
    await controller.run("win.down");
    const withImage = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      mode: controller.snapshot().mode,
      image: controller.snapshot().promptImage,
    };
    controller.openPrompt(
      {
        label: "返信2",
        target: "会話",
        verb: "送る",
        pastedImages: [],
        submit: vi.fn(),
        close: vi.fn(),
      },
      "right",
    );
    controller.focus("prompt");
    await controller.run("win.down");
    expect({
      withImage,
      withoutImage: {
        split: controller.snapshot().splitId,
        active: controller.snapshot().active,
        mode: controller.snapshot().mode,
        image: controller.snapshot().promptImage,
      },
    }).toEqual({
      withImage: { split: "w1", active: "prompt", mode: "IMAGE", image: "img" },
      withoutImage: { split: "w1", active: "prompt", mode: "INSERT", image: null },
    });
  });

  it("別の分割ウィンドウのウィンドウへフォーカスを移すと、その分割ウィンドウの画面の記憶の操作中のウィンドウも更新し、再読み込みで保つ", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.openRight({ view: "timeline", target: "c2" });
    controller.focus("main");
    controller.focusSplit("w1");
    controller.focusWindow("w2", "right");
    const reloaded = new BufferController({
      url: "/conversations/c2",
      positions: controller.positions,
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c2")?.active,
      reloaded: { split: reloaded.snapshot().splitId, active: reloaded.snapshot().active },
    }).toEqual({
      split: "w2",
      active: "right",
      memory: "right",
      reloaded: { split: "w2", active: "right" },
    });
  });

  it("forcedSide なしで別の分割ウィンドウへ戻っても、その分割の画面の記憶の操作中のウィンドウは上書きされない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focusSplit("w2");
    controller.focusSplit("w1");
    const reloaded = new BufferController({
      url: "/conversations/c1",
      positions: controller.positions,
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c1")?.active,
      reloaded: { split: reloaded.snapshot().splitId, active: reloaded.snapshot().active },
    }).toEqual({
      split: "w1",
      active: "right",
      memory: "right",
      reloaded: { split: "w1", active: "right" },
    });
  });

  it("別の分割ウィンドウの主のウィンドウの見出しをマウスで押すと、その分割の画面の記憶の操作中のウィンドウを主にして再読み込みでも保つ", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.openRight({ view: "timeline", target: "c2" });
    controller.focusSplit("w1");
    controller.registerWindow(
      "main",
      splitHandle("main", "w2", "/conversations/c2"),
      undefined,
      "w2",
    );
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => (
          <Frame title={`画面 ${id}`} side="main">
            <div />
          </Frame>
        )}
      />,
    );
    fireEvent.mouseDown(screen.getByRole("heading", { name: "画面 w2" }));
    const reloaded = new BufferController({
      url: "/conversations/c2",
      positions: controller.positions,
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c2")?.active,
      reloaded: { split: reloaded.snapshot().splitId, active: reloaded.snapshot().active },
    }).toEqual({
      split: "w2",
      active: "main",
      memory: "main",
      reloaded: { split: "w2", active: "main" },
    });
  });

  it("別の分割ウィンドウの横のファイルの見出しをマウスで押すと、その分割の画面の記憶の操作中のウィンドウを横のファイルにして再読み込みでも保つ", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.openRight({ view: "timeline", target: "c2" });
    controller.focusSplit("w1");
    controller.positions.setSideFile("c2", { path: "src/order.ts" });
    controller.registerWindow(
      "side",
      splitHandle("side", "w2", "/conversations/c2"),
      undefined,
      "w2",
    );
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => (
          <Frame title={`画面 ${id}`} side={id === "w1" ? "main" : "side"}>
            <div />
          </Frame>
        )}
      />,
    );
    fireEvent.mouseDown(screen.getByRole("heading", { name: "画面 w2" }));
    const reloaded = new BufferController({
      url: "/conversations/c2",
      positions: controller.positions,
      sideFileRestorable: () => true,
    });
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c2")?.active,
      reloaded: { split: reloaded.snapshot().splitId, active: reloaded.snapshot().active },
    }).toEqual({
      split: "w2",
      active: "side",
      memory: "side",
      reloaded: { split: "w2", active: "side" },
    });
  });

  it("横のファイルを開いて操作中のウィンドウを主にした分割へ戻ると、主のウィンドウのままにする", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.positions.setSideFile("c1", { path: "src/order.ts" });
    controller.registerSideWindow("c1", { close: vi.fn(), only: vi.fn() });
    controller.activate("main");
    controller.focusSplit("w2");
    controller.focusSplit("w1");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w1", active: "main" });
  });

  it("横のファイルのウィンドウが登録済みなら、横のファイルを復元できないときでも操作中のウィンドウを横のファイルのままにする", async () => {
    const controller = new BufferController({
      url: "/conversations/c1",
      navigate: vi.fn(),
      sideFileRestorable: () => false,
    });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.positions.setSideFile("c1", { path: "src/order.ts" });
    controller.registerSideWindow("c1", { close: vi.fn(), only: vi.fn() });
    controller.activate("side");
    controller.focusSplit("w2");
    controller.focusSplit("w1");
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ split: "w1", active: "side" });
  });

  it("横のファイルで開いた入力欄のまま別の分割へ移って戻っても、その分割の画面の記憶の操作中のウィンドウは横のファイルのまま", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.positions.setSideFile("c1", { path: "src/order.ts" });
    controller.registerSideWindow("c1", { close: vi.fn(), only: vi.fn() });
    controller.activate("side");
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    controller.focusSplit("w2");
    controller.focusSplit("w1");
    const reloaded = new BufferController({
      url: "/conversations/c1",
      positions: controller.positions,
    });
    expect({
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c1")?.active,
      reloaded: { split: reloaded.snapshot().splitId, active: reloaded.snapshot().active },
    }).toEqual({
      active: "side",
      memory: "side",
      reloaded: { split: "w1", active: "side" },
    });
  });

  it("横のファイルで開いた入力欄のまま分割を閉じても、その画面の記憶の操作中のウィンドウは横のファイルのまま", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.positions.setSideFile("c1", { path: "src/order.ts" });
    controller.registerSideWindow("c1", { close: vi.fn(), only: vi.fn() });
    controller.activate("side");
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    expect(controller.closeSplitWindow()).toBe(true);
    const reloaded = new BufferController({
      url: "/conversations/c1",
      positions: controller.positions,
    });
    expect({
      memory: controller.positions.screen("/conversations/c1")?.active,
      active: reloaded.snapshot().active,
    }).toEqual({ memory: "side", active: "side" });
  });

  it("右のウィンドウの入力欄を開いたまま新しい分割を開くと、元の分割の入力欄は閉じ、戻っても開かない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("right");
    const close = vi.fn();
    controller.openPrompt(
      { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close },
      "right",
    );
    controller.focus("prompt");
    await act(async () => {
      await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    controller.focusSplit("w1");
    expect({
      prompt: controller.snapshot().prompt,
      stored: controller.splitPromptsFor("w1"),
      closed: close.mock.calls.length,
      memory: controller.positions.screen("/conversations/c1")?.active,
    }).toEqual({ prompt: null, stored: null, closed: 1, memory: "right" });
  });

  it("右のウィンドウの入力欄を開いたまま主のウィンドウへ移ると、:q と win.close は操作中の分割ウィンドウを閉じ、右のウィンドウは閉じずに残った分割の会話に合わせる", async () => {
    const setup = async () => {
      const controller = new BufferController({ url: "/a", navigate: vi.fn() });
      await controller.openInNewSplit("vertical", "/b", "none");
      controller.focusSplit("w1");
      controller.openRight({ view: "timeline", target: "a" });
      controller.focus("right");
      controller.openPrompt(
        { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close: vi.fn() },
        "right",
      );
      controller.activate("main");
      return controller;
    };
    const byQuit = await setup();
    await act(async () => {
      await byQuit.command(":q");
    });
    const byClose = await setup();
    await act(async () => {
      await byClose.run("win.close");
    });
    expect({
      quit: { ids: byQuit.splitWindows.ids(), right: byQuit.right.current },
      close: { ids: byClose.splitWindows.ids(), right: byClose.right.current },
    }).toEqual({
      quit: { ids: ["w2"], right: { view: "timeline", target: "a" } },
      close: { ids: ["w2"], right: { view: "timeline", target: "a" } },
    });
  });

  it("右のウィンドウを閉じて入力欄が分割の下に移ったあと win.close を押すと分割が閉じ、1 つならメッセージを出す", async () => {
    const two = new BufferController({ url: "/a", navigate: vi.fn() });
    await two.openInNewSplit("vertical", "/b", "none");
    two.focusSplit("w1");
    two.openRight({ view: "timeline", target: "a" });
    two.focus("right");
    two.openPrompt(
      { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close: vi.fn() },
      "right",
    );
    two.closeRight();
    const before = {
      active: two.snapshot().active,
      prompt: two.snapshot().prompt?.label,
      right: two.right.current,
      rightClosed: two.rightClosed,
    };
    await act(async () => {
      await two.run("win.close");
    });
    const one = new BufferController({ url: "/a", navigate: vi.fn() });
    one.openRight({ view: "timeline", target: "a" });
    one.focus("right");
    one.openPrompt(
      { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close: vi.fn() },
      "right",
    );
    one.closeRight();
    await act(async () => {
      await one.run("win.close");
    });
    expect({
      before,
      two: two.splitWindows.ids(),
      one: { ids: one.splitWindows.ids(), notice: one.snapshot().notice },
    }).toEqual({
      before: { active: "prompt", prompt: "返信", right: null, rightClosed: true },
      two: ["w2"],
      one: {
        ids: ["w1"],
        notice: { message: "最後の分割ウィンドウは閉じられません", kind: "error" },
      },
    });
  });

  it("背景の分割ウィンドウの横のファイルの見出しには操作中の印を付けない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.activate("side");
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => (
          <>
            <Frame title={`主 ${id}`} side="main">
              <div />
            </Frame>
            <Frame title={`横 ${id}`} side="side">
              <div />
            </Frame>
          </>
        )}
      />,
    );
    const bold = (title: string) =>
      screen.getByRole("heading", { name: title }).parentElement?.classList.contains("font-bold") ??
      false;
    expect({ w1: bold("横 w1"), w2: bold("横 w2") }).toEqual({ w1: true, w2: false });
  });

  it("操作中の分割に同じ URL を開いても画面を作り直さず、別の分割に同じ画面と URL があればフォーカスだけを移す", async () => {
    const navigate = vi.fn();
    const replaceViewUrl = vi.fn();
    const controller = new BufferController({
      url: "/conversations/c1",
      navigate,
      replaceViewUrl,
    });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const openings = {
      w1: controller.splitOpening("w1"),
      w2: controller.splitOpening("w2"),
    };
    const navigateCalls = navigate.mock.calls.length;
    await controller.navigate("/conversations/c2");
    const sameFocused = {
      split: controller.snapshot().splitId,
      openings: {
        w1: controller.splitOpening("w1"),
        w2: controller.splitOpening("w2"),
      },
      navigate: navigate.mock.calls.length,
      replace: replaceViewUrl.mock.calls.length,
    };
    await controller.navigate("/conversations/c1");
    expect({
      sameFocused,
      other: {
        split: controller.snapshot().splitId,
        openings: {
          w1: controller.splitOpening("w1"),
          w2: controller.splitOpening("w2"),
        },
        navigate: navigate.mock.calls.length,
        replace: replaceViewUrl.mock.calls,
        navigateCalls,
      },
    }).toEqual({
      sameFocused: {
        split: "w2",
        openings,
        navigate: navigateCalls,
        replace: 0,
      },
      other: {
        split: "w1",
        openings,
        navigate: navigateCalls,
        replace: [["/conversations/c1", undefined, "w1"]],
        navigateCalls,
      },
    });
  });

  it("Ctrl+o は操作中の分割ウィンドウのジャンプだけを使い、閉じた分割ウィンドウのジャンプは捨てる", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.jumps.push({ url: "/conversations/c1", window: "main", line: 1, splitId: "w1" });
    controller.jumps.push({ url: "/conversations/c2", window: "main", line: 2, splitId: "w2" });
    controller.focusSplit("w2");
    await controller.jumpBack();
    const afterJump = controller.positions.jumps().map((jump) => [jump.url, jump.splitId]);
    controller.jumps.push({ url: "/conversations/c2", window: "main", line: 3, splitId: "w2" });
    controller.closeSplitWindow();
    expect({
      afterJump,
      afterClose: controller.positions.jumps().map((jump) => [jump.url, jump.splitId]),
    }).toEqual({
      afterJump: [["/conversations/c1", "w1"]],
      afterClose: [["/conversations/c1", "w1"]],
    });
  });

  it("Ctrl+o で開いた画面の読み込み中に別の分割へフォーカスを移しても、背景の分割で行を復元し、戻っても二重にフォーカスせず、後で内容が更新されてもカーソルは動かない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    controller.jumps.push({
      url: "/conversations/c1",
      window: "main",
      line: 3,
      splitId: "w1",
    });
    await controller.jumpBack();
    controller.focusSplit("w2");
    const content = [
      { kind: "text" as const, text: "行1" },
      { kind: "text" as const, text: "行2" },
      { kind: "text" as const, text: "行3" },
      { kind: "text" as const, text: "行4" },
    ];
    let ready = false;
    const place = vi.fn();
    const focus = vi.fn();
    const handle = {
      focus,
      lines: () => content,
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place,
      view: "conversation",
      name: "会話",
      posKey: "w1:main",
      url: "/conversations/c1",
      opening: controller.splitOpening("w1"),
      ready: () => ready,
      scrollCursor: () => {},
    };
    const unregister = controller.registerWindow("main", handle, undefined, "w1");
    const registered = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      focus: focus.mock.calls.length,
      place: place.mock.calls.length,
    };
    ready = true;
    controller.windowChanged("main", handle, "w1");
    const background = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      focus: focus.mock.calls.length,
      place: place.mock.calls,
    };
    controller.focusSplit("w1");
    const returned = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      focus: focus.mock.calls.length,
      place: place.mock.calls.length,
    };
    content.push({ kind: "text", text: "行5" });
    controller.windowChanged("main", handle, "w1");
    expect({
      registered,
      background,
      returned,
      afterUpdate: { place: place.mock.calls.length, focus: focus.mock.calls.length },
    }).toEqual({
      registered: { split: "w2", active: "main", focus: 0, place: 0 },
      background: {
        split: "w2",
        active: "main",
        focus: 0,
        place: [[{ line: 3, column: 0, topLine: 3 }, { preserveFocus: true }]],
      },
      returned: { split: "w1", active: "main", focus: 1, place: 1 },
      afterUpdate: { place: 1, focus: 1 },
    });
    unregister();
  });

  it("Ctrl+o の読み込み中に別の分割へフォーカスを移し、読み込み完了後に元の分割へ戻ると行が復元される", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    controller.jumps.push({
      url: "/conversations/c1",
      window: "main",
      line: 2,
      splitId: "w1",
    });
    await controller.jumpBack();
    controller.focusSplit("w2");
    const content = [
      { kind: "text" as const, text: "行1" },
      { kind: "text" as const, text: "行2" },
      { kind: "text" as const, text: "行3" },
    ];
    const place = vi.fn();
    const focus = vi.fn();
    const handle = {
      focus,
      lines: () => content,
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place,
      view: "conversation",
      name: "会話",
      posKey: "w1:main",
      url: "/conversations/c1",
      opening: controller.splitOpening("w1"),
      ready: () => true,
      scrollCursor: () => {},
    };
    const unregister = controller.registerWindow("main", handle, undefined, "w1");
    const background = {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      focus: focus.mock.calls.length,
      place: place.mock.calls.length,
    };
    controller.focusSplit("w1");
    expect({
      background,
      returned: {
        split: controller.snapshot().splitId,
        active: controller.snapshot().active,
        focus: focus.mock.calls.length,
        place: place.mock.calls,
      },
    }).toEqual({
      background: { split: "w2", active: "main", focus: 0, place: 0 },
      returned: {
        split: "w1",
        active: "main",
        focus: 1,
        place: [[{ line: 2, column: 0, topLine: 2 }, { preserveFocus: true }]],
      },
    });
    unregister();
  });

  it("右のウィンドウの入力欄を開いたまま focusSplit で別の分割へ移ると、元の分割の入力欄を閉じて書きかけを渡し、戻っても開かない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("right");
    const close = vi.fn();
    controller.openPrompt(
      { label: "返信", target: "会話", verb: "送る", submit: vi.fn(), close },
      "right",
    );
    controller.focus("prompt");
    controller.setPromptDraft("書きかけの返信");
    controller.focusSplit("w2");
    const closed = {
      split: controller.snapshot().splitId,
      prompt: controller.snapshot().prompt,
      stored: controller.splitPromptsFor("w1"),
      close: close.mock.calls,
      memory: controller.positions.screen("/conversations/c1")?.active,
    };
    controller.focusSplit("w1");
    expect({
      closed,
      returned: {
        prompt: controller.snapshot().prompt,
        stored: controller.splitPromptsFor("w1"),
      },
    }).toEqual({
      closed: {
        split: "w2",
        prompt: null,
        stored: null,
        close: [["書きかけの返信"]],
        memory: "right",
      },
      returned: { prompt: null, stored: null },
    });
  });

  it("既存の会話を新しい分割ウィンドウで開くと、元の分割を残して左の分割にフォーカスを移し、右のウィンドウは閉じずにその会話の内容へ切り替える", async () => {
    const navigate = vi.fn();
    const controller = new BufferController({ url: "/conversations/c1", navigate });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    const result = await controller.openExistingInNewSplit("horizontal", "/conversations/c2");
    expect({
      result,
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
      urls: [controller.splitUrl("w1"), controller.splitUrl("w2")],
      active: controller.snapshot().active,
      right: controller.right.state(),
      memory: controller.positions.screen("/conversations/c2"),
      navigate: navigate.mock.calls,
    }).toEqual({
      result: "opened",
      ids: ["w2", "w1"],
      focused: "w2",
      urls: ["/conversations/c1", "/conversations/c2"],
      active: "main",
      right: { current: { view: "timeline", target: "c2" }, stack: [] },
      memory: { active: "main" },
      navigate: [["/conversations/c2", undefined]],
    });
  });

  it("既存の会話を新しい分割ウィンドウで開くと、右のウィンドウの会話の特定の項目の表示は移った先の会話の一覧に切り替わる", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    controller.openRight({ view: "subagent", target: "c1/a", parent: "c1" }, { focus: false });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    await controller.openExistingInNewSplit("vertical", "/conversations/c2");
    expect(controller.right.state()).toEqual({
      current: { view: "timeline", target: "c2" },
      stack: [{ view: "subagents", target: "c2", parent: "c2" }],
    });
  });

  it("既存の会話を新しい分割ウィンドウで開くとき、その会話の画面の記憶があれば操作中のウィンドウを記憶に従い、右のウィンドウは閉じずにその会話の内容へ切り替える", async () => {
    const controller = new BufferController({
      url: "/conversations/c1",
      navigate: vi.fn(),
    });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    controller.positions.setScreen("/conversations/c2", { active: "right" });
    await controller.openExistingInNewSplit("vertical", "/conversations/c2");
    expect({
      focused: controller.snapshot().splitId,
      active: controller.snapshot().active,
      right: controller.right.state(),
      memory: controller.positions.screen("/conversations/c2"),
    }).toEqual({
      focused: "w2",
      active: "right",
      right: { current: { view: "timeline", target: "c2" }, stack: [] },
      memory: { active: "right" },
    });
  });

  it("既存の会話を新しい分割ウィンドウで開くとき、画面の記憶の操作中のウィンドウが左のツリーなら主のウィンドウとして扱い、記憶も主のウィンドウに書き換える", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    controller.positions.setScreen("/conversations/c2", { active: "tree" });
    await controller.openExistingInNewSplit("vertical", "/conversations/c2");
    expect({
      focused: controller.snapshot().splitId,
      active: controller.snapshot().active,
      memory: controller.positions.screen("/conversations/c2"),
    }).toEqual({
      focused: "w2",
      active: "main",
      memory: { active: "main" },
    });
  });

  it("既存の会話が別の分割ウィンドウに開いていれば新しい分割を作らずその分割へフォーカスを移し、操作中の分割にあれば何もしない", async () => {
    const navigate = vi.fn();
    const controller = new BufferController({ url: "/conversations/c1", navigate });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    navigate.mockClear();
    const focused = await controller.openExistingInNewSplit("horizontal", "/conversations/c2");
    const afterFocus = {
      focused,
      ids: controller.splitWindows.ids(),
      split: controller.snapshot().splitId,
      navigate: navigate.mock.calls,
    };
    const current = await controller.openExistingInNewSplit("horizontal", "/conversations/c2");
    expect({
      afterFocus,
      current,
      split: controller.snapshot().splitId,
      ids: controller.splitWindows.ids(),
    }).toEqual({
      afterFocus: { focused: "focused", ids: ["w1", "w2"], split: "w2", navigate: [] },
      current: "current",
      split: "w2",
      ids: ["w1", "w2"],
    });
  });

  it("左のツリーにフォーカスがある状態で既存の会話を新しい分割ウィンドウで開いても、元の画面の記憶の操作中のウィンドウを tree で上書きしない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    controller.positions.setScreen("/conversations/c1", { active: "right" });
    controller.update({ active: "tree" });
    await controller.openExistingInNewSplit("horizontal", "/conversations/c2");
    expect({
      memory: controller.positions.screen("/conversations/c1")?.active,
      splitActive: controller.splitWindows.state("w1")?.active,
    }).toEqual({ memory: "right", splitActive: "right" });
  });

  it("既存の会話を新しい分割ウィンドウで開き続けても分割ウィンドウの数に上限はない", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    for (const id of ["c2", "c3", "c4", "c5"])
      await controller.openExistingInNewSplit(
        id === "c3" || id === "c5" ? "vertical" : "horizontal",
        `/conversations/${id}`,
      );
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
      urls: controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      ids: ["w2", "w4", "w5", "w3", "w1"],
      focused: "w5",
      urls: [
        "/conversations/c2",
        "/conversations/c4",
        "/conversations/c5",
        "/conversations/c3",
        "/conversations/c1",
      ],
    });
  });

  it("分割の入力欄に書きかけを入れた状態で分割ウィンドウを閉じると、書きかけを渡して閉じ、閉じた分割の画面の記憶を残す", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    const close = vi.fn();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      submit: vi.fn(),
      close,
    });
    controller.setPromptDraft("書きかけの文");
    const closed = controller.closeSplitWindow();
    expect({
      closed,
      close: close.mock.calls,
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
      prompt: controller.snapshot().prompt,
      stored: controller.splitPromptsFor("w1"),
      memory: controller.positions.screen("/conversations/c1"),
    }).toEqual({
      closed: true,
      close: [["書きかけの文"]],
      ids: ["w2"],
      focused: "w2",
      prompt: null,
      stored: null,
      memory: { active: "main" },
    });
  });
});

describe("リサイズモードと分割ウィンドウの移動", () => {
  const width = (rects: ReturnType<typeof layoutRects>, id: string) =>
    rects.get(id)!.right - rects.get(id)!.left;
  const height = (rects: ReturnType<typeof layoutRects>, id: string) =>
    rects.get(id)!.bottom - rects.get(id)!.top;

  it("上下に分割した分割ウィンドウで Ctrl+r のあと j / k を押すと高さが 0.05 ずつ変わり、0.1 から 0.9 の間で止まる。左右の分割が無いので h / l では変わらない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, "r", true);
    key(view, "h");
    key(view, "l");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.5, 9);
    key(view, "j");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.55, 9);
    key(view, "k");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.5, 9);
    for (let step = 0; step < 20; step += 1) key(view, "j");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.9, 9);
    key(view, "j");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.9, 9);
    for (let step = 0; step < 20; step += 1) key(view, "k");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.1, 9);
    key(view, "k");
    expect(height(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.1, 9);
    expect(controller.snapshot().resize).toBe("split");
  });

  it("左右に分割した分割ウィンドウで Ctrl+r のあと l / h を押すと幅が 0.05 ずつ変わり、上下の分割が無いので j / k では変わらない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, "r", true);
    key(view, "j");
    key(view, "k");
    expect(width(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.5, 9);
    key(view, "l");
    expect(width(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.55, 9);
    key(view, "h");
    expect(width(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.5, 9);
    for (let step = 0; step < 20; step += 1) key(view, "l");
    expect(width(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.9, 9);
    for (let step = 0; step < 20; step += 1) key(view, "h");
    expect(width(layoutRects(controller.snapshot().layout), "w2")).toBeCloseTo(0.1, 9);
  });

  it("右のウィンドウにフォーカスがあるとき Ctrl+r のリサイズモードで l / h を押すと幅が 5% ずつ変わり、下限と上限で止まり、j / k では変わらない", () => {
    const observed: [Element, ResizeObserverCallback][] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(element: Element) {
          observed.push([element, this.callback]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      const positions = new PositionStore();
      const controller = new BufferController({ positions });
      const { views } = mount(controller, lines, { right: true });
      const right = screen.getByRole("region", { name: "目次" }).parentElement!;
      const row = right.parentElement!;
      row.getBoundingClientRect = () => new DOMRect(0, 0, 90 * 16, 600);
      act(() => {
        for (const [element, callback] of observed)
          if (element === row) callback([], {} as ResizeObserver);
      });
      act(() => controller.focus("right"));
      const rightView = views[2];
      key(rightView, "r", true);
      expect(controller.snapshot().resize).toBe("right");
      expect(screen.getByRole("status").firstElementChild!.textContent).toBe("RESIZE");
      key(rightView, "j");
      key(rightView, "k");
      expect(right.style.width).toBe("23rem");
      key(rightView, "l");
      expect({ width: right.style.width, remembered: positions.rightWidth() }).toEqual({
        width: "26.75rem",
        remembered: 26.75,
      });
      key(rightView, "h");
      expect({ width: right.style.width, remembered: positions.rightWidth() }).toEqual({
        width: "23rem",
        remembered: 23,
      });
      act(() => controller.setRightWidth(100));
      expect(right.style.width).toBe("45rem");
      key(rightView, "l");
      expect({ width: right.style.width, remembered: positions.rightWidth() }).toEqual({
        width: "45rem",
        remembered: 100,
      });
      act(() => controller.setRightWidth(10));
      expect(right.style.width).toBe("16rem");
      key(rightView, "h");
      expect({ width: right.style.width, remembered: positions.rightWidth() }).toEqual({
        width: "16rem",
        remembered: 10,
      });
      key(rightView, "Escape");
      expect({
        resize: controller.snapshot().resize,
        badge: screen.getByRole("status").firstElementChild!.textContent,
      }).toEqual({ resize: null, badge: "NORMAL" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("段の幅をまだ測れていないときは、右のウィンドウをキーで変えても幅は変わらない", async () => {
    const positions = new PositionStore();
    const controller = new BufferController({ positions });
    mount(controller, lines, { right: true });
    act(() => controller.focus("right"));
    const right = screen.getByRole("region", { name: "目次" }).parentElement!;
    await act(async () => {
      await controller.run("win.resize");
    });
    const view = EditorView.findFromDOM(
      screen.getByRole("region", { name: "目次" }).querySelector<HTMLElement>(".cm-editor")!,
    )!;
    key(view, "l");
    expect({ width: right.style.width, remembered: positions.rightWidth() }).toEqual({
      width: "23rem",
      remembered: 23,
    });
  });

  it("変えた右のウィンドウの幅は再読み込みしても戻る", () => {
    const positions = new PositionStore();
    const first = new BufferController({ positions });
    first.setRightWidth(30);
    const reloaded = new BufferController({ positions });
    render(
      <Layout
        controller={reloaded}
        main={<div>主</div>}
        right={
          <Frame title="目次" side="right">
            <div>目次</div>
          </Frame>
        }
      />,
    );
    expect({
      width: screen.getByRole("region", { name: "目次" }).parentElement!.style.width,
      remembered: reloaded.snapshot().rightWidth,
    }).toEqual({ width: "30rem", remembered: 30 });
  });

  it("分割ウィンドウが 1 つだけのとき、主のウィンドウか会話の横のファイルで Ctrl+r を押しても入らず、メッセージを出す", async () => {
    const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    const { views } = mount(controller);
    key(views[1], "r", true);
    expect({
      resize: controller.snapshot().resize,
      notice: controller.snapshot().notice,
    }).toEqual({
      resize: null,
      notice: { message: "分割ウィンドウが 1 つなので、大きさを変えられません", kind: "error" },
    });
    act(() => {
      controller.registerSideWindow("c1", { close: vi.fn(), only: vi.fn() });
      controller.registerWindow(
        "side",
        splitHandle("side", "w1", "/conversations/c1"),
        undefined,
        "w1",
      );
    });
    act(() => controller.focus("side"));
    await act(() => controller.run("win.resize"));
    expect({
      resize: controller.snapshot().resize,
      notice: controller.snapshot().notice,
    }).toEqual({
      resize: null,
      notice: { message: "分割ウィンドウが 1 つなので、大きさを変えられません", kind: "error" },
    });
  });

  it("左のツリーと通知の領域で Ctrl+r を押すと、リサイズモードに入らず、メッセージを出す", async () => {
    const controller = new BufferController();
    const { views } = mount(controller);
    act(() => views[0].focus());
    key(views[0], "r", true);
    expect({
      resize: controller.snapshot().resize,
      notice: controller.snapshot().notice,
    }).toEqual({
      resize: null,
      notice: {
        message: "分割ウィンドウか右のウィンドウにフォーカスがあるときに使えます",
        kind: "error",
      },
    });
    act(() => controller.update({ notice: null, active: NOTIFICATIONS_SIDE }));
    await act(() => controller.run("win.resize"));
    expect({
      resize: controller.snapshot().resize,
      notice: controller.snapshot().notice,
    }).toEqual({
      resize: null,
      notice: {
        message: "分割ウィンドウか右のウィンドウにフォーカスがあるときに使えます",
        kind: "error",
      },
    });
  });

  it("設定の画面で Ctrl+r を押すと、リサイズモードに入らず、メッセージを出す。Ctrl+w H / J / K / L でも並びは変わらない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    controller.focusSplit("w1");
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) => (
          <Frame title={`画面 ${id}`} side="main">
            <Buffer side="main" viewName="settings" lines={lines} onReady={() => {}} />
          </Frame>
        )}
      />,
    );
    const view = EditorView.findFromDOM(
      screen.getByRole("region", { name: "画面 w1" }).querySelector<HTMLElement>(".cm-editor")!,
    )!;
    act(() => view.focus());
    const ids = layoutIds(controller.snapshot().layout);
    key(view, "r", true);
    expect({
      resize: controller.snapshot().resize,
      notice: controller.snapshot().notice,
    }).toEqual({
      resize: null,
      notice: { message: "設定の画面では大きさを変えられません", kind: "error" },
    });
    key(view, "w", true);
    key(view, "H");
    expect(layoutIds(controller.snapshot().layout)).toEqual(ids);
  });

  it("入力欄の Normal モードで Ctrl+r を押すと、取り消した編集をやり直し、リサイズモードに入らない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller);
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "書きかけ",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    const prompt = promptView();
    act(() =>
      prompt.dispatch({
        changes: { from: prompt.state.doc.length, insert: "の続き" },
        selection: { anchor: prompt.state.doc.length + 3 },
      }),
    );
    key(prompt, "Escape");
    key(prompt, "u");
    const undone = prompt.state.doc.toString();
    key(prompt, "r", true);
    expect({
      undone,
      redone: prompt.state.doc.toString(),
      resize: controller.snapshot().resize,
    }).toEqual({ undone: "書きかけ", redone: "書きかけの続き", resize: null });
  });

  it("コマンド行、確認、モーダルでは Ctrl+r でリサイズモードに入らない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, ":");
    const input = screen.getByRole("textbox", { name: "コマンド" });
    fireEvent.keyDown(input, { key: "r", ctrlKey: true });
    const command = controller.snapshot().command;
    fireEvent.keyDown(input, { key: "Escape" });
    act(() => {
      controller.confirm("続けますか?", controller.context(), () => {});
    });
    key(view, "r", true);
    const confirmation = controller.snapshot().confirmation !== null;
    act(() => {
      controller.openModal({ content: null, receiveKey: vi.fn() });
    });
    key(view, "r", true);
    expect({
      command,
      confirmation,
      modal: controller.snapshot().modal !== null,
      resize: controller.snapshot().resize,
    }).toEqual({ command: "", confirmation: false, modal: true, resize: null });
  });

  it.each(["Escape", "Enter"])(
    "リサイズモードのあいだに %s を押すと終わり、変えた大きさが残る",
    async (leave) => {
      const controller = new BufferController({ url: "/a", navigate: vi.fn() });
      await controller.openInNewSplit("horizontal", "/b", "none");
      const { viewOf } = mountSplits(controller);
      const view = viewOf("画面 w2");
      act(() => view.focus());
      key(view, "r", true);
      key(view, "l");
      const resized = width(layoutRects(controller.snapshot().layout), "w2");
      key(view, leave);
      expect({
        resize: controller.snapshot().resize,
        resized,
        kept: width(layoutRects(controller.snapshot().layout), "w2"),
      }).toEqual({ resize: null, resized: 0.55, kept: 0.55 });
    },
  );

  it("リサイズモードのあいだにマウスで押すか、フォーカスや画面を移ると終わる", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, "r", true);
    fireEvent.pointerDown(view.contentDOM);
    const afterPointer = controller.snapshot().resize;
    key(view, "r", true);
    act(() => {
      controller.focusSplit("w1");
    });
    const afterFocus = controller.snapshot().resize;
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => viewOf("画面 w2").focus());
    key(viewOf("画面 w2"), "r", true);
    await act(async () => {
      await controller.navigate("/c");
    });
    expect({
      afterPointer,
      afterFocus,
      afterScreen: controller.snapshot().resize,
    }).toEqual({ afterPointer: null, afterFocus: null, afterScreen: null });
  });

  it("分割・閉じる・移動・右のウィンドウを閉じることでリサイズモードが終わる", async () => {
    const splitting = new BufferController({ url: "/a", navigate: vi.fn() });
    await splitting.openInNewSplit("vertical", "/b", "none");
    await splitting.run("win.resize");
    await splitting.openInNewSplit("horizontal", "/c", "none");
    const closing = new BufferController({ url: "/a", navigate: vi.fn() });
    await closing.openInNewSplit("vertical", "/b", "none");
    await closing.run("win.resize");
    closing.closeSplitWindow();
    const moving = new BufferController({ url: "/a", navigate: vi.fn() });
    await moving.openInNewSplit("vertical", "/b", "none");
    await moving.run("win.resize");
    await moving.run("win.move.left");
    const right = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
    await right.openInNewSplit("vertical", "/conversations/c2", "none");
    right.openRight({ view: "timeline", target: "c1" });
    await right.run("win.resize");
    const beforeRightClose = right.snapshot().resize;
    right.closeRight();
    expect({
      split: splitting.snapshot().resize,
      close: closing.snapshot().resize,
      move: moving.snapshot().resize,
      right: { before: beforeRightClose, after: right.snapshot().resize },
    }).toEqual({
      split: null,
      close: null,
      move: null,
      right: { before: "right", after: null },
    });
  });

  it("コマンド行・確認・モーダル・画像のモーダルを開くとリサイズモードが終わる", async () => {
    const opening: [string, (controller: BufferController) => void][] = [
      ["command", (controller) => controller.openCommand()],
      ["confirm", (controller) => controller.confirm("?", controller.context(), () => {})],
      ["modal", (controller) => controller.openModal({ content: null, receiveKey: vi.fn() })],
      ["image", (controller) => controller.openImageModal(["/a"], 0)],
    ];
    const results: [string, string | null][] = [];
    for (const [name, open] of opening) {
      const controller = new BufferController({ url: "/a", navigate: vi.fn() });
      await controller.openInNewSplit("vertical", "/b", "none");
      await controller.run("win.resize");
      open(controller);
      results.push([name, controller.snapshot().resize]);
    }
    expect(results).toEqual([
      ["command", null],
      ["confirm", null],
      ["modal", null],
      ["image", null],
    ]);
  });

  it("3 つの分割ウィンドウが左右に並んでいるとき、1 つで Ctrl+w L を押すと右端に移り 3 つとも同じ幅になり、Ctrl+w H で左端に移り画面いっぱいの高さになる", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    await controller.openInNewSplit("horizontal", "/c", "none");
    controller.focusSplit("w1");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w1");
    act(() => view.focus());
    key(view, "w", true);
    key(view, "L");
    const afterL = layoutRects(controller.snapshot().layout);
    const idsAfterL = layoutIds(controller.snapshot().layout);
    expect({
      last: idsAfterL[idsAfterL.length - 1],
      focused: controller.snapshot().splitId,
      widths: idsAfterL.map((id) => width(afterL, id)),
    }).toEqual({
      last: "w1",
      focused: "w1",
      widths: [expect.closeTo(1 / 3, 9), expect.closeTo(1 / 3, 9), expect.closeTo(1 / 3, 9)],
    });
    key(view, "w", true);
    key(view, "H");
    const afterH = layoutRects(controller.snapshot().layout);
    const idsAfterH = layoutIds(controller.snapshot().layout);
    expect({
      first: idsAfterH[0],
      focused: controller.snapshot().splitId,
      heights: idsAfterH.map((id) => height(afterH, id)),
      focus: view.hasFocus,
    }).toEqual({
      first: "w1",
      focused: "w1",
      heights: [1, 1, 1],
      focus: true,
    });
  });

  it("左に 1 つ、右に上下 2 つの分割ウィンドウがあるとき、右下で Ctrl+w K を押すと上端に移り、上の 1 つと下の段が半分ずつの高さになり、下に残りの 2 つが左右に並ぶ。Ctrl+w J では下端に移り画面いっぱいの幅になる", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    controller.focusSplit("w1");
    await controller.openInNewSplit("vertical", "/c", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w3");
    act(() => view.focus());
    key(view, "w", true);
    key(view, "K");
    const afterK = layoutRects(controller.snapshot().layout);
    expect({
      top: {
        left: afterK.get("w3")!.left,
        right: afterK.get("w3")!.right,
        bottom: afterK.get("w3")!.bottom,
      },
      left: { top: afterK.get("w2")!.top, bottom: afterK.get("w2")!.bottom },
      right: { left: afterK.get("w1")!.left, top: afterK.get("w1")!.top },
    }).toEqual({
      top: { left: 0, right: 1, bottom: 0.5 },
      left: { top: 0.5, bottom: 1 },
      right: { left: 0.5, top: 0.5 },
    });
    key(view, "w", true);
    key(view, "J");
    const afterJ = layoutRects(controller.snapshot().layout);
    expect({
      bottom: {
        left: afterJ.get("w3")!.left,
        right: afterJ.get("w3")!.right,
        top: afterJ.get("w3")!.top,
      },
      left: { top: afterJ.get("w2")!.top, bottom: afterJ.get("w2")!.bottom },
      right: { left: afterJ.get("w1")!.left, top: afterJ.get("w1")!.top },
    }).toEqual({
      bottom: { left: 0, right: 1, top: 0.5 },
      left: { top: 0, bottom: 0.5 },
      right: { left: 0.5, top: 0 },
    });
  });

  it("移動する分割ウィンドウを足すと同じ行 (列) の子が 10 個を超えるときは、等分せず移動したウィンドウと残りを半分ずつにする", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    for (let index = 1; index <= 10; index += 1)
      await controller.openInNewSplit("horizontal", `/c${index}`, "none");
    controller.focusSplit("w1");
    await controller.run("win.move.right");
    const rects = layoutRects(controller.snapshot().layout);
    expect({
      moved: width(rects, "w1"),
      rest: Math.max(
        ...controller.splitWindows
          .ids()
          .filter((id) => id !== "w1")
          .map((id) => rects.get(id)!.right),
      ),
    }).toEqual({ moved: 0.5, rest: 0.5 });
  });

  it("分割ウィンドウが 1 つだけのときと通知の領域では Ctrl+w H / J / K / L で並びが変わらない", async () => {
    const single = new BufferController({ url: "/a", navigate: vi.fn() });
    const { viewOf } = mountSplits(single);
    const view = viewOf("画面 w1");
    act(() => view.focus());
    key(view, "w", true);
    key(view, "H");
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    act(() => controller.update({ active: NOTIFICATIONS_SIDE }));
    for (const action of ["win.move.left", "win.move.right", "win.move.up", "win.move.down"])
      await act(() => controller.run(action));
    expect({
      single: layoutIds(single.snapshot().layout),
      notifications: layoutIds(controller.snapshot().layout),
    }).toEqual({ single: ["w1"], notifications: ["w2", "w1"] });
  });

  it("左のツリーと右のウィンドウで Ctrl+w H / J / K / L を押しても並びは変わらない", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    controller.focusSplit("w1");
    controller.openRight({ view: "timeline", target: "c1" });
    controller.focus("main");
    const { viewOf } = mountSplits(controller, { right: true });
    const ids = layoutIds(controller.snapshot().layout);
    const tree = viewOf("ツリー");
    act(() => tree.focus());
    key(tree, "w", true);
    key(tree, "H");
    const afterTree = layoutIds(controller.snapshot().layout);
    const right = viewOf("目次");
    act(() => right.focus());
    key(right, "w", true);
    key(right, "J");
    expect({
      ids,
      afterTree,
      afterRight: layoutIds(controller.snapshot().layout),
      focused: controller.snapshot().splitId,
    }).toEqual({ ids, afterTree: ids, afterRight: ids, focused: "w1" });
  });

  it("分割ウィンドウを Ctrl+w H で移しても画面・カーソル・入力欄・書きかけを保ち、再読み込みで移した並びと大きさが戻る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller);
    act(() => controller.place("main", 1, 2));
    const position = controller.windowPosition("main");
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        initialText: "書きかけ",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    const prompt = promptView();
    key(prompt, "Escape");
    key(prompt, "w", true);
    key(prompt, "H");
    const reloaded = new BufferController({
      url: "/a",
      positions: controller.positions,
      navigate: vi.fn(),
    });
    expect({
      ids: layoutIds(controller.snapshot().layout),
      active: controller.snapshot().active,
      prompt: controller.snapshot().prompt?.label,
      text: prompt.state.doc.toString(),
      position: controller.windowPosition("main"),
      focused: prompt.hasFocus,
      reloaded: {
        ids: layoutIds(reloaded.splitWindows.layout),
        layout: reloaded.splitWindows.layout,
      },
    }).toEqual({
      ids: ["w1", "w2"],
      active: "prompt",
      prompt: "指示",
      text: "書きかけ",
      position,
      focused: true,
      reloaded: {
        ids: ["w1", "w2"],
        layout: {
          kind: "split",
          direction: "horizontal",
          ratio: 0.5,
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
      },
    });
  });

  it("分割ウィンドウを Ctrl+w L / Ctrl+w J で移しても、スクロールしているウィンドウの先頭に見えている行を保つ", async () => {
    const moveAndRead = async (
      direction: "horizontal" | "vertical",
      action: string,
      movedId: string,
    ) => {
      const controller = new BufferController({ url: "/a", navigate: vi.fn() });
      await controller.openInNewSplit(direction, "/b", "none");
      controller.focusSplit(movedId);
      render(
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) => (
            <Frame title={`画面 ${id}`} side="main">
              <div data-testid={`scroller-${id}`} className="min-h-0 flex-1 overflow-auto">
                <div style={{ height: 1200 }} />
              </div>
            </Frame>
          )}
        />,
      );
      const scroller = screen.getByTestId(`scroller-${movedId}`);
      scroller.scrollTop = 300;
      act(() =>
        controller.openPrompt({
          label: "指示",
          target: "会話",
          verb: "送る",
          initialText: "書きかけ",
          submit: vi.fn(),
          close: vi.fn(),
        }),
      );
      const prompt = promptView();
      key(prompt, "Escape");
      prompt.scrollDOM.scrollTop = 120;
      const moved: string[] = [];
      const resetMoved = (node: Node) => {
        if (!(node instanceof HTMLElement) || !node.hasAttribute("data-split-window")) return;
        moved.push(node.getAttribute("data-split-window")!);
        for (const element of [node, ...node.querySelectorAll<HTMLElement>("*")])
          element.scrollTop = 0;
      };
      const container = scroller.closest("[data-split-window]")!.parentElement!;
      const insertBefore = container.insertBefore.bind(container);
      const appendChild = container.appendChild.bind(container);
      container.insertBefore = ((node: Node, child: Node | null) => {
        const result = insertBefore(node, child);
        resetMoved(node);
        return result;
      }) as typeof container.insertBefore;
      container.appendChild = ((node: Node) => {
        const result = appendChild(node);
        resetMoved(node);
        return result;
      }) as typeof container.appendChild;
      try {
        await act(() => controller.run(action));
      } finally {
        Reflect.deleteProperty(container, "insertBefore");
        Reflect.deleteProperty(container, "appendChild");
      }
      const result = {
        moved,
        top: scroller.scrollTop,
        promptTop: prompt.scrollDOM.scrollTop,
        ids: layoutIds(controller.snapshot().layout),
      };
      cleanup();
      return result;
    };
    expect([
      await moveAndRead("horizontal", "win.move.right", "w2"),
      await moveAndRead("vertical", "win.move.down", "w1"),
    ]).toEqual([
      { moved: ["w2"], top: 300, promptTop: 120, ids: ["w1", "w2"] },
      { moved: ["w1"], top: 300, promptTop: 120, ids: ["w2", "w1"] },
    ]);
  });

  it("リサイズモードのあいだに割り当てのないキーを押しても何も起きず、モードは続く。Command を伴うキーはブラウザへ渡る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("horizontal", "/b", "none");
    const { viewOf } = mountSplits(controller);
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, "r", true);
    const before = layoutRects(controller.snapshot().layout).get("w2")!.right;
    key(view, "x");
    key(view, " ");
    const passed = fireEvent.keyDown(view.contentDOM, { key: "r", metaKey: true });
    expect({
      resize: controller.snapshot().resize,
      right: layoutRects(controller.snapshot().layout).get("w2")!.right,
      prefix: controller.snapshot().prefix,
      passed,
    }).toEqual({ resize: "split", right: before, prefix: "", passed: true });
  });

  it("window-resize の Esc を解除しても、Esc でリサイズモードを抜けられる", async () => {
    const controller = new BufferController({
      url: "/a",
      navigate: vi.fn(),
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys: "<Esc>", context: "window-resize", to: null }],
        }),
        save: vi.fn(),
        subscribe: () => () => {},
      },
    });
    await controller.openInNewSplit("horizontal", "/b", "none");
    const { viewOf } = mountSplits(controller);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const view = viewOf("画面 w2");
    act(() => view.focus());
    key(view, "r", true);
    const entered = controller.snapshot().resize;
    key(view, "Escape");
    expect({ entered, left: controller.snapshot().resize }).toEqual({
      entered: "split",
      left: null,
    });
  });

  it("分割の構成と割合は再読み込みしても戻り、Ctrl+w h / j / k / l で移る隣の分割ウィンドウは変えた大きさに従う", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    await controller.openInNewSplit("horizontal", "/c", "none");
    controller.focusSplit("w2");
    await controller.openInNewSplit("horizontal", "/d", "none");
    const before = controller.splitWindows.neighbor("w3", "down");
    controller.focusSplit("w3");
    await controller.run("win.resize");
    for (let step = 0; step < 8; step += 1) await controller.run("win.resize.widen");
    controller.focusSplit("w4");
    await controller.run("win.resize");
    for (let step = 0; step < 8; step += 1) await controller.run("win.resize.narrow");
    controller.focusSplit("w3");
    const neighbor = controller.splitWindows.neighbor("w3", "down");
    await controller.run("win.down");
    const reloaded = new BufferController({
      url: controller.splitWindows.state(controller.splitWindows.focused)?.url,
      positions: controller.positions,
      navigate: vi.fn(),
    });
    expect({
      before,
      neighbor,
      focused: controller.snapshot().splitId,
      reloaded: {
        layout: reloaded.splitWindows.layout,
        neighbor: reloaded.splitWindows.neighbor("w3", "down"),
      },
    }).toEqual({
      before: "w4",
      neighbor: "w2",
      focused: "w2",
      reloaded: {
        layout: controller.splitWindows.layout,
        neighbor: "w2",
      },
    });
  });
});

describe("ウィンドウの下の行", () => {
  const splitOf = (title: string) =>
    screen.getByRole("region", { name: title }).closest<HTMLElement>("[data-split-window]")!;
  const rightColumn = () => screen.getByRole("region", { name: "目次" }).parentElement!;
  const pressActive = (key: string, extra: KeyboardEventInit = {}) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...extra });
  async function twoSplits(props: { right?: boolean } = {}) {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    if (props.right) controller.rightClosed = false;
    const mounted = mountSplits(controller, props);
    act(() => {
      controller.focusSplit("w1");
    });
    return { controller, ...mounted };
  }
  async function sideCommandAfterOtherSplitConfirm() {
    const controller = new BufferController({
      url: "/conversations/c1",
      navigate: vi.fn(),
    });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w2");
    controller.positions.setSideFile("c2", { path: "src/order.ts" });
    const close = vi.fn();
    controller.registerSideWindow("c2", { close, only: vi.fn() });
    const sideFocus = vi.fn();
    controller.registerWindow(
      "side",
      {
        focus: sideFocus,
        lines: () => [],
        position: () => ({ line: 0, column: 0, topLine: 0 }),
        place: () => {},
        view: "side",
        name: "横のファイル",
        posKey: "w2:side",
        url: "/conversations/c2",
        scrollCursor: () => {},
      },
      undefined,
      "w2",
    );
    controller.focus("side");
    mountSplits(controller);
    act(() => controller.openCommand());
    const command = within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(command, { target: { value: "w2の打ちかけ" } });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => {
      controller.confirm("w1で消しますか?", controller.context(), vi.fn());
    });
    act(() => {
      controller.answer(new KeyboardEvent("keydown", { key: "n" }));
    });
    act(() => {
      controller.focusSplit("w2");
    });
    return { controller, close, sideFocus, command };
  }

  it("右のウィンドウのコマンド行・検索の欄・メッセージ・確認は右のウィンドウの下の行に出る", async () => {
    const { controller, viewOf } = await twoSplits({ right: true });
    act(() => controller.focus("right"));
    act(() => controller.openCommand());
    const command = within(rightColumn()).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(command, { target: { value: "右のコマンド" } });
    expect({
      inRight: within(rightColumn()).queryByRole("textbox", { name: "コマンド" }) !== null,
      inSplits: ["画面 w1", "画面 w2"].map(
        (title) => within(splitOf(title)).queryByRole("textbox", { name: "コマンド" }) !== null,
      ),
    }).toEqual({ inRight: true, inSplits: [false, false] });
    fireEvent.keyDown(command, { key: "Escape" });

    act(() => controller.openItemSearch("right", 1));
    expect({
      inRight: within(rightColumn()).queryByRole("textbox", { name: "検索" }) !== null,
      inSplits: ["画面 w1", "画面 w2"].map(
        (title) => within(splitOf(title)).queryByRole("textbox", { name: "検索" }) !== null,
      ),
    }).toEqual({ inRight: true, inSplits: [false, false] });
    fireEvent.keyDown(within(rightColumn()).getByRole("textbox", { name: "検索" }), {
      key: "Escape",
    });

    act(() => controller.notify("右のメッセージ"));
    expect({
      inRight: within(rightColumn()).queryByRole("status", { name: "メッセージ" }) !== null,
      inSplits: ["画面 w1", "画面 w2"].map(
        (title) => within(splitOf(title)).queryByRole("status", { name: "メッセージ" }) !== null,
      ),
    }).toEqual({ inRight: true, inSplits: [false, false] });
    pressActive("j");

    const run = vi.fn();
    act(() => {
      controller.confirm("右で消しますか?", controller.context(), run);
    });
    expect(within(rightColumn()).getByLabelText("操作の確認").textContent).toBe(
      "右で消しますか? (y / n)",
    );
    fireEvent.keyDown(viewOf("目次").contentDOM, { key: "n" });
    expect(controller.snapshot().confirmation).toBeNull();
  });

  it("右のウィンドウのコマンド行・検索の欄・メッセージは別の分割ウィンドウへフォーカスを移すと閉じる", async () => {
    const { controller } = await twoSplits({ right: true });
    act(() => controller.focus("right"));
    act(() => controller.openCommand());
    fireEvent.change(within(rightColumn()).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "右の打ちかけ" },
    });
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      command: controller.snapshot().command,
      input: screen.queryByRole("textbox", { name: "コマンド" }),
    }).toEqual({ command: null, input: null });

    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }, { focus: false }));
    act(() => controller.focus("right"));
    act(() => controller.openItemSearch("right", 1));
    fireEvent.change(within(rightColumn()).getByRole("textbox", { name: "検索" }), {
      target: { value: "右の検索" },
    });
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      command: controller.snapshot().command,
      input: screen.queryByRole("textbox", { name: "検索" }),
    }).toEqual({ command: null, input: null });

    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }, { focus: false }));
    act(() => controller.focus("right"));
    act(() => controller.notify("右のメッセージ"));
    expect(within(rightColumn()).getByRole("status", { name: "メッセージ" }).textContent).toBe(
      "右のメッセージ",
    );
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      notice: controller.snapshot().notice,
      message: screen.queryByRole("status", { name: "メッセージ" }),
    }).toEqual({ notice: null, message: null });
  });

  it("左のツリーから開いたコマンド行・検索の欄・メッセージ・確認は操作中の分割ウィンドウの下の行に出る", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => controller.focus("tree"));
    act(() => {
      void controller.run("cmdline");
    });
    expect({
      inActive: within(splitOf("画面 w2")).queryByRole("textbox", { name: "コマンド" }) !== null,
      inOther: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
      focused:
        within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" }) ===
        document.activeElement,
    }).toEqual({ inActive: true, inOther: false, focused: true });
    fireEvent.keyDown(within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" }), {
      key: "Escape",
    });

    act(() => controller.openItemSearch("tree", 1));
    expect({
      inActive: within(splitOf("画面 w2")).queryByRole("textbox", { name: "検索" }) !== null,
      inOther: within(splitOf("画面 w1")).queryByRole("textbox", { name: "検索" }) !== null,
    }).toEqual({ inActive: true, inOther: false });
    fireEvent.keyDown(within(splitOf("画面 w2")).getByRole("textbox", { name: "検索" }), {
      key: "Escape",
    });

    act(() => controller.notify("ツリーのメッセージ"));
    expect({
      inActive: within(splitOf("画面 w2")).queryByRole("status", { name: "メッセージ" }) !== null,
      inOther: within(splitOf("画面 w1")).queryByRole("status", { name: "メッセージ" }) !== null,
    }).toEqual({ inActive: true, inOther: false });
    pressActive("j");

    act(() => {
      controller.confirm("ツリーで消しますか?", controller.context("tree"), vi.fn());
    });
    expect({
      inActive: within(splitOf("画面 w2")).queryByLabelText("操作の確認") !== null,
      inOther: within(splitOf("画面 w1")).queryByLabelText("操作の確認") !== null,
    }).toEqual({ inActive: true, inOther: false });
    pressActive("n");
  });

  it("分割ウィンドウを閉じると、その分割ウィンドウとその右のウィンドウの下の行のコマンド行・検索の欄・メッセージは閉じる", async () => {
    const first = await twoSplits();
    act(() => {
      first.controller.focusSplit("w2");
    });
    act(() => first.controller.openCommand());
    fireEvent.change(within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "w2の打ちかけ" },
    });
    act(() => first.controller.notify("w2のメッセージ"));
    act(() => {
      first.controller.closeSplitWindow();
    });
    expect({
      ids: first.controller.splitWindows.ids(),
      command: first.controller.snapshot().command,
      notice: first.controller.snapshot().notice,
      rows:
        screen.queryByRole("textbox", { name: "コマンド" }) ??
        screen.queryByRole("status", { name: "メッセージ" }),
    }).toEqual({ ids: ["w1"], command: null, notice: null, rows: null });

    cleanup();
    const second = await twoSplits({ right: true });
    act(() => {
      second.controller.focusSplit("w1");
    });
    act(() => second.controller.openRight({ view: "timeline", target: "a" }));
    act(() => second.controller.focus("right"));
    act(() => second.controller.notify("右のメッセージ"));
    act(() => second.controller.openCommand());
    fireEvent.change(within(rightColumn()).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "右の打ちかけ" },
    });
    act(() => second.controller.focus("main"));
    expect(second.controller.snapshot().command).not.toBeNull();
    act(() => {
      second.controller.closeSplitWindow();
    });
    expect({
      ids: second.controller.splitWindows.ids(),
      command: second.controller.snapshot().command,
      notice: second.controller.snapshot().notice,
      right: second.controller.right.current,
    }).toEqual({
      ids: ["w2"],
      command: null,
      notice: null,
      right: { view: "timeline", target: "a" },
    });
  });

  it("同じ分割ウィンドウに入力欄と下の行が出るときは入力欄の下に下の行が並ぶ", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w2");
    });
    act(() =>
      controller.openPrompt({
        label: "指示",
        target: "会話",
        verb: "送る",
        submit: vi.fn(),
        close: vi.fn(),
      }),
    );
    act(() => controller.openCommand());
    const prompt = within(splitOf("画面 w2")).getByRole("textbox", { name: "指示" });
    const input = within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" });
    const row = input.closest<HTMLElement>("div.relative")!;
    expect({
      inSplit: splitOf("画面 w2").contains(row),
      afterPrompt: prompt.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    }).toEqual({ inSplit: true, afterPrompt: Node.DOCUMENT_POSITION_FOLLOWING });
  });

  it("右のウィンドウに開いた入力欄の下にも右のウィンドウの下の行が並ぶ", async () => {
    const { controller } = await twoSplits({ right: true });
    act(() => controller.focus("right"));
    act(() =>
      controller.openPrompt(
        {
          label: "返信",
          target: "会話",
          verb: "送る",
          submit: vi.fn(),
          close: vi.fn(),
        },
        "right",
      ),
    );
    act(() => controller.openCommand());
    const prompt = within(rightColumn()).getByRole("textbox", { name: "返信" });
    const input = within(rightColumn()).getByRole("textbox", { name: "コマンド" });
    const row = input.closest<HTMLElement>("div.relative")!;
    expect({
      inRight: rightColumn().contains(row),
      afterPrompt: prompt.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    }).toEqual({ inRight: true, afterPrompt: Node.DOCUMENT_POSITION_FOLLOWING });
  });

  it("右のウィンドウの入力欄にフォーカスを移しても、主のウィンドウで開いたコマンド行がフォーカスを奪い返さず残る", async () => {
    const { controller } = await twoSplits({ right: true });
    act(() => controller.focus("right"));
    act(() =>
      controller.openPrompt(
        {
          label: "返信",
          target: "会話",
          verb: "送る",
          submit: vi.fn(),
          close: vi.fn(),
        },
        "right",
      ),
    );
    const prompt = within(rightColumn()).getByRole("textbox", { name: "返信" });
    act(() => controller.focus("main"));
    act(() => controller.openCommand());
    const command = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(command, { target: { value: "主の打ちかけ" } });
    act(() => prompt.focus());
    expect({
      promptFocused: prompt === document.activeElement,
      active: controller.snapshot().active,
      commandOpen: controller.snapshot().command !== null,
      commandInW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
    }).toEqual({ promptFocused: true, active: "prompt", commandOpen: true, commandInW1: true });
  });

  it("別の分割ウィンドウでコマンド行を開いているあいだに右の一覧を押すと右のウィンドウへフォーカスが移る", async () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    mountSplits(controller, {
      renderRight: () => (
        <Frame title="目次" side="right" preserveCommandFocus>
          <Buffer side="right" lines={[{ kind: "text", text: "章" }]} onReady={() => {}} />
        </Frame>
      ),
    });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "w1の打ちかけ" } });
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }, { focus: false }));
    fireEvent.mouseDown(screen.getByRole("region", { name: "目次" }));
    expect({
      active: controller.snapshot().active,
      commandOpen: controller.snapshot().command !== null,
      commandInW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
    }).toEqual({ active: "right", commandOpen: true, commandInW1: true });
  });

  it("確認を出しているあいだはキーもマウスのクリックも確認が受け取り、同じウィンドウのコマンド行を閉じて打ちかけを捨てる", async () => {
    const { controller, viewOf } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "w1の打ちかけ" } });
    const run = vi.fn();
    act(() => {
      controller.confirm("消しますか?", controller.context(), run);
    });
    expect({
      confirmation: within(splitOf("画面 w1")).getByLabelText("操作の確認").textContent,
      command: controller.snapshot().command,
      input: screen.queryByRole("textbox", { name: "コマンド" }),
    }).toEqual({
      confirmation: "消しますか? (y / n)",
      command: null,
      input: null,
    });

    fireEvent.mouseDown(viewOf("画面 w2").contentDOM);
    expect({
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      focusMoved: viewOf("画面 w2").hasFocus,
    }).toEqual({ split: "w1", active: "main", focusMoved: false });

    pressActive("n");
    expect({
      confirmation: controller.snapshot().confirmation,
      run: run.mock.calls.length,
    }).toEqual({ confirmation: null, run: 0 });

    act(() => controller.openCommand());
    expect(within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" })).toHaveValue("");
  });

  it("確認中に n を押すと確認を閉じ、検索の前の履歴の読み込みを始めない", () => {
    const controller = new BufferController({ url: "/a", navigate: vi.fn() });
    const beforeSearch = vi.fn(async () => {});
    const { viewOf } = mountSplits(controller, { beforeSearch });
    const view = viewOf("画面 w1");
    act(() => view.focus());
    act(() => {
      controller.confirm("消しますか?", controller.context(), vi.fn());
    });
    fireEvent.keyDown(view.contentDOM, { key: "n" });

    expect({
      confirmation: controller.snapshot().confirmation,
      beforeSearch: beforeSearch.mock.calls.length,
    }).toEqual({ confirmation: null, beforeSearch: 0 });
  });

  it("n を別のアクションに割り当てた会話画面では、beforeSearch があっても n を検索に使わずアクションを実行する", async () => {
    const controller = new BufferController({
      url: "/a",
      navigate: vi.fn(),
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys: "n", context: "normal", to: { action: "test.run" } }],
        }),
        subscribe: () => () => {},
        save: vi.fn(),
      },
    });
    const run = register(controller, "test.run", vi.fn(), { views: ["conversation"] });
    const beforeSearch = vi.fn(async () => {});
    const { viewOf } = mountSplits(controller, { beforeSearch });
    await act(async () => {});
    const view = viewOf("画面 w1");
    act(() => view.focus());
    fireEvent.keyDown(view.contentDOM, { key: "n" });
    await act(async () => {});

    expect({
      run: run.mock.calls.length,
      beforeSearch: beforeSearch.mock.calls.length,
    }).toEqual({ run: 1, beforeSearch: 0 });
  });

  it("/ をプレフィックスに割り当てた会話画面では、beforeSearch があっても / は検索を始めずプレフィックス待ちになる", async () => {
    const controller = new BufferController({
      url: "/a",
      navigate: vi.fn(),
      keymap: {
        load: async () => ({
          version: 1,
          entries: [{ keys: "/x", context: "normal", to: { action: "test.run" } }],
        }),
        subscribe: () => () => {},
        save: vi.fn(),
      },
    });
    const run = register(controller, "test.run", vi.fn(), { views: ["conversation"] });
    const beforeSearch = vi.fn(async () => {});
    const { viewOf } = mountSplits(controller, { beforeSearch });
    await act(async () => {});
    const view = viewOf("画面 w1");
    act(() => view.focus());
    fireEvent.keyDown(view.contentDOM, { key: "/" });
    await act(async () => {});

    expect({
      prefix: controller.snapshot().prefix,
      beforeSearch: beforeSearch.mock.calls.length,
    }).toEqual({ prefix: "/", beforeSearch: 0 });

    fireEvent.keyDown(view.contentDOM, { key: "x" });
    await act(async () => {});
    expect(run.mock.calls.length).toBe(1);
  });

  it("確認を出すウィンドウと違うウィンドウのコマンド行は閉じずに残す", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => controller.openCommand());
    fireEvent.change(within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "w2の打ちかけ" },
    });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => {
      controller.confirm("w1で消しますか?", controller.context(), vi.fn());
    });
    const w2Input = within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" });
    expect({
      commandOpen: controller.snapshot().command !== null,
      draft: (w2Input as HTMLInputElement).value,
      inW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
      confirmation: within(splitOf("画面 w1")).queryByLabelText("操作の確認") !== null,
    }).toEqual({
      commandOpen: true,
      draft: "w2の打ちかけ",
      inW1: false,
      confirmation: true,
    });
    pressActive("n");
  });

  it("右のウィンドウの表示が替わるときは、右のウィンドウの下の行のコマンド行・検索の欄・メッセージを閉じる", async () => {
    const { controller } = await twoSplits({ right: true });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }));
    act(() => controller.openRight({ view: "file-tree", target: "a" }));
    act(() => controller.focus("right"));
    act(() => controller.openCommand());
    fireEvent.change(within(rightColumn()).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "右の打ちかけ" },
    });
    act(() => controller.previousRight());
    expect({
      command: controller.snapshot().command,
      right: controller.right.current,
      input: within(rightColumn()).queryByRole("textbox", { name: "コマンド" }),
    }).toEqual({
      command: null,
      right: { view: "timeline", target: "a" },
      input: null,
    });

    act(() => controller.openItemSearch("right", 1));
    act(() => controller.openRight({ view: "file-tree", target: "a" }));
    expect(controller.snapshot().command).toBeNull();

    act(() => controller.focus("right"));
    act(() => controller.openCommand());
    fireEvent.change(within(rightColumn()).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "右の打ちかけ 2" },
    });
    act(() => controller.notify("右のメッセージ"));
    act(() => controller.openRight({ view: "timeline", target: "a" }));
    expect({
      command: controller.snapshot().command,
      notice: controller.snapshot().notice,
    }).toEqual({ command: null, notice: null });
  });

  it("右のウィンドウの表示が替わるときに右のウィンドウのメッセージを閉じ、同じ表示を開き直すだけでは閉じない", async () => {
    const { controller } = await twoSplits({ right: true });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }));
    act(() => controller.focus("right"));
    act(() => controller.notify("右のメッセージ"));
    act(() => controller.openRight({ view: "timeline", target: "a" }));
    expect(controller.snapshot().notice).toEqual({
      message: "右のメッセージ",
      kind: "info",
    });
    act(() => controller.openRight({ view: "file-tree", target: "a" }));
    expect(controller.snapshot().notice).toBeNull();
    act(() => controller.notify("右のメッセージ 2"));
    act(() => controller.closeRight());
    expect(controller.snapshot().notice).toBeNull();
  });

  it("分割ウィンドウで開いたコマンド行は別の分割ウィンドウをマウスで押しても残り、戻るとフォーカスを戻す", async () => {
    const { controller, viewOf } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "残す打ちかけ" } });
    fireEvent.mouseDown(viewOf("画面 w2").contentDOM);
    expect({
      split: controller.snapshot().splitId,
      w2Focused: viewOf("画面 w2").hasFocus,
      commandOpen: controller.snapshot().command !== null,
      inW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
    }).toEqual({ split: "w2", w2Focused: true, commandOpen: true, inW1: true });
    fireEvent.mouseDown(viewOf("画面 w1").contentDOM);
    expect({
      focused: document.activeElement === input,
      draft: (input as HTMLInputElement).value,
      mode: controller.snapshot().mode,
    }).toEqual({ focused: true, draft: "残す打ちかけ", mode: "COMMAND" });
  });

  it("別の分割ウィンドウへフォーカスを移してから w1 のコマンド行の入力欄にフォーカスすると、操作中の分割ウィンドウが w1 に移り、:q で w1 が閉じる", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "w1の打ちかけ" } });
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      split: controller.snapshot().splitId,
      commandFocused: controller.snapshot().commandFocused,
    }).toEqual({ split: "w2", commandFocused: false });
    act(() => input.focus());
    expect({
      split: controller.snapshot().splitId,
      commandFocused: controller.snapshot().commandFocused,
      mode: controller.snapshot().mode,
      focused: document.activeElement === input,
    }).toEqual({ split: "w1", commandFocused: true, mode: "COMMAND", focused: true });
    await act(async () => {
      await controller.command(":q");
    });
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
    }).toEqual({ ids: ["w2"], focused: "w2" });
  });

  it("別の分割ウィンドウでの確認のあとに w2 の横のファイルから開いたコマンド行で :q を実行すると、横のファイルだけが閉じて w2 の分割は残る", async () => {
    const { controller, close } = await sideCommandAfterOtherSplitConfirm();
    await act(async () => {
      await controller.command(":q");
    });
    expect({
      closed: close.mock.calls.length,
      ids: controller.splitWindows.ids(),
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    }).toEqual({ closed: 1, ids: ["w1", "w2"], split: "w2", active: "side" });
  });

  it("別の分割ウィンドウでの確認のあとに w2 の横のファイルから開いたコマンド行を Esc で閉じると、横のファイルへフォーカスが戻る", async () => {
    const { controller, sideFocus, command } = await sideCommandAfterOtherSplitConfirm();
    sideFocus.mockClear();
    fireEvent.keyDown(command, { key: "Escape" });
    expect({
      command: controller.snapshot().command,
      active: controller.snapshot().active,
      sideFocused: sideFocus.mock.calls.length,
    }).toEqual({ command: null, active: "side", sideFocused: 1 });
  });

  it("操作の途中でフォーカスを移した後に届いたメッセージは、届いた時点で操作中のウィンドウに出す", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => controller.notify("遅れて届いたメッセージ"));
    expect({
      inW2: within(splitOf("画面 w2")).queryByRole("status", { name: "メッセージ" }) !== null,
      inW1: within(splitOf("画面 w1")).queryByRole("status", { name: "メッセージ" }) !== null,
    }).toEqual({ inW2: true, inW1: false });
  });

  it("分割ウィンドウのメッセージは別の分割ウィンドウへフォーカスを移しても残り、そのウィンドウで押した次のキーで消える", async () => {
    const { controller, viewOf } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.notify("残すメッセージ"));
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      inW1: within(splitOf("画面 w1")).queryByRole("status", { name: "メッセージ" }) !== null,
      inW2: within(splitOf("画面 w2")).queryByRole("status", { name: "メッセージ" }) !== null,
    }).toEqual({ inW1: true, inW2: false });
    fireEvent.keyDown(viewOf("画面 w2").contentDOM, { key: "j" });
    expect(controller.snapshot().notice).toBeNull();
  });

  it("分割ウィンドウの画面が変わるとコマンド行と検索の欄を閉じて打ちかけを捨てる", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    fireEvent.change(within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "画面が変わる打ちかけ" },
    });
    act(() => {
      controller.changeScreen("/c");
    });
    expect({
      command: controller.snapshot().command,
      input: screen.queryByRole("textbox", { name: "コマンド" }),
    }).toEqual({ command: null, input: null });
    act(() => controller.openCommand());
    expect(within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" })).toHaveValue("");
    act(() => controller.closeCommand());

    act(() => controller.openItemSearch("main", 1));
    fireEvent.change(within(splitOf("画面 w1")).getByRole("textbox", { name: "検索" }), {
      target: { value: "検索の打ちかけ" },
    });
    act(() => {
      controller.changeScreen("/d");
    });
    expect({
      command: controller.snapshot().command,
      input: screen.queryByRole("textbox", { name: "検索" }),
    }).toEqual({ command: null, input: null });
  });

  it("コマンド行と検索の欄は開いた分割ウィンドウに残り、戻ると打ちかけ・カーソル・候補と選んだ候補を保ってフォーカスを戻す", async () => {
    const { controller, viewOf } = await twoSplits();
    controller.commands.register({
      name: "pick",
      label: "選ぶ",
      run: () => {},
      complete: () => [
        { insert: "a", label: "a", description: "A" },
        { insert: "b", label: "b", description: "B" },
      ],
    });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "pick " } });
    (input as HTMLInputElement).focus();
    (input as HTMLInputElement).setSelectionRange(4, 4);
    fireEvent.select(input);
    expect({
      active: document.activeElement === input,
      selection: (input as HTMLInputElement).selectionStart,
    }).toEqual({ active: true, selection: 4 });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(within(splitOf("画面 w1")).getByRole("option", { selected: true }).textContent).toBe(
      "bB",
    );

    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      split: controller.snapshot().splitId,
      w2Focused: viewOf("画面 w2").hasFocus,
      keptInW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
      commandOpen: controller.snapshot().command !== null,
    }).toEqual({ split: "w2", w2Focused: true, keptInW1: true, commandOpen: true });

    act(() => {
      controller.focusSplit("w1");
    });
    expect({
      focused: document.activeElement === input,
      value: (input as HTMLInputElement).value,
      cursor: (input as HTMLInputElement).selectionStart,
      selected: within(splitOf("画面 w1")).getByRole("option", { selected: true }).textContent,
      mode: controller.snapshot().mode,
    }).toEqual({ focused: true, value: "pick ", cursor: 4, selected: "bB", mode: "COMMAND" });
  });

  it("検索の欄は開いた分割ウィンドウに残り、戻ると打ちかけとフォーカスを保つ", async () => {
    const { controller, viewOf } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openItemSearch("main", 1));
    const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "検索" });
    fireEvent.change(input, { target: { value: "検索の打ちかけ" } });
    act(() => {
      controller.focusSplit("w2");
    });
    expect({
      w2Focused: viewOf("画面 w2").hasFocus,
      keptInW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "検索" }) !== null,
      commandOpen: controller.snapshot().command !== null,
    }).toEqual({ w2Focused: true, keptInW1: true, commandOpen: true });
    act(() => {
      controller.focusSplit("w1");
    });
    expect({
      focused: document.activeElement === input,
      value: (input as HTMLInputElement).value,
      mode: controller.snapshot().mode,
    }).toEqual({ focused: true, value: "検索の打ちかけ", mode: "COMMAND" });
  });

  it("行を出すウィンドウが違う場所で : や / を押すと前のコマンド行を閉じて打ちかけを捨て、同じなら打ちかけを残してフォーカスを戻す", async () => {
    const { controller } = await twoSplits();
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    fireEvent.change(within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" }), {
      target: { value: "w1の打ちかけ" },
    });
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => {
      void controller.run("cmdline");
    });
    const next = within(splitOf("画面 w2")).getByRole("textbox", { name: "コマンド" });
    expect({
      command: controller.snapshot().command,
      inW1: within(splitOf("画面 w1")).queryByRole("textbox", { name: "コマンド" }) !== null,
      value: (next as HTMLInputElement).value,
      focused: document.activeElement === next,
    }).toEqual({
      command: "",
      inW1: false,
      value: "",
      focused: true,
    });
    fireEvent.keyDown(next, { key: "Escape" });

    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openCommand());
    const first = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(first, { target: { value: "残す打ちかけ" } });
    const id = controller.snapshot().commandId;
    act(() => controller.focus("tree"));
    act(() => controller.openCommand());
    expect({
      commandOpen: controller.snapshot().command !== null,
      id: controller.snapshot().commandId,
      focused: document.activeElement === first,
      value: (first as HTMLInputElement).value,
    }).toEqual({
      commandOpen: true,
      id,
      focused: true,
      value: "残す打ちかけ",
    });
    act(() => controller.focus("tree"));
    act(() => controller.openItemSearch("tree", 1));
    expect({
      label: within(splitOf("画面 w1"))
        .getByRole("textbox", { name: "コマンド" })
        .getAttribute("aria-label"),
      value: (first as HTMLInputElement).value,
      focused: document.activeElement === first,
    }).toEqual({
      label: "コマンド",
      value: "残す打ちかけ",
      focused: true,
    });
  });

  it("右のウィンドウから開いたコマンド行は同じ分割ウィンドウの主のウィンドウへ移っても残り、右へ戻るとフォーカスを戻す", async () => {
    const { controller, viewOf } = await twoSplits({ right: true });
    act(() => {
      controller.focusSplit("w1");
    });
    act(() => controller.openRight({ view: "timeline", target: "a" }));
    act(() => controller.focus("right"));
    act(() => controller.openCommand());
    const input = within(rightColumn()).getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "右の打ちかけ" } });
    act(() => controller.focus("main"));
    expect({
      commandOpen: controller.snapshot().command !== null,
      mainFocused: viewOf("画面 w1").hasFocus,
      inRight: within(rightColumn()).queryByRole("textbox", { name: "コマンド" }) !== null,
      draft: (input as HTMLInputElement).value,
    }).toEqual({ commandOpen: true, mainFocused: true, inRight: true, draft: "右の打ちかけ" });
    act(() => controller.focus("right"));
    expect({
      focused: document.activeElement === input,
      value: (input as HTMLInputElement).value,
      mode: controller.snapshot().mode,
    }).toEqual({ focused: true, value: "右の打ちかけ", mode: "COMMAND" });
  });

  it.each([
    { frameWidth: 400, width: "400px", left: "0px" },
    { frameWidth: 800, width: "640px", left: "60px" },
  ])(
    "分割ウィンドウの中でコマンド行の補完の候補を出すと、候補はその分割ウィンドウのコマンド行の幅 ($frameWidth px) に収まり、コマンド行のすぐ上に出る",
    async ({ frameWidth, width, left }) => {
      const { controller } = await twoSplits();
      controller.commands.register({
        name: "pick",
        label: "選ぶ",
        run: () => {},
        complete: () => [{ insert: "a", label: "a", description: "A" }],
      });
      act(() => {
        controller.focusSplit("w1");
      });
      act(() => controller.openCommand());
      const input = within(splitOf("画面 w1")).getByRole("textbox", { name: "コマンド" });
      const frame = input.closest<HTMLElement>("div.relative")!;
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: HTMLElement) {
          if (this === frame) return new DOMRect(200, 300, frameWidth, 40);
          if (this === input) return new DOMRect(260, 310, 200, 24);
          return new DOMRect(0, 0, 0, 0);
        });
      try {
        fireEvent.change(input, { target: { value: "pick " } });
        const candidate = screen.getByLabelText("補完の候補");
        expect({
          width: candidate.style.width,
          left: candidate.style.left,
          top: candidate.style.top,
          bottom: candidate.style.bottom,
          inSplit: candidate.closest("[data-split-window]") === splitOf("画面 w1"),
        }).toEqual({
          width,
          left,
          top: "",
          bottom: "40px",
          inSplit: true,
        });
      } finally {
        rect.mockRestore();
      }
    },
  );
});
