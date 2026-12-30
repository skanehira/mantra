import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { createTestIme } from "../../ime/anthy.test-support";
import { editorValue, editorViewOf, setEditorValue } from "../../ime/ImeEditor.test-support";
import type { ImeEngine } from "../../ime/engine";
import { ConversationApiError } from "../../lib/conversation/api";
import type { ConversationApi, ConversationHistory, Event } from "../../lib/conversation/types";
import type { SearchResult } from "../../lib/lifecycle/api";
import { conversationUrl } from "../../lib/lifecycle/rows";
import { registerConversationSearch } from "./ConversationSearch";

function mockScrollGeometry(view: EditorView) {
  const scrollDOM = view.scrollDOM;
  let top = 0;
  Object.defineProperty(scrollDOM, "clientHeight", { value: 400, configurable: true });
  Object.defineProperty(scrollDOM, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
    },
    configurable: true,
  });
  scrollDOM.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  view.contentDOM.getBoundingClientRect = () => new DOMRect(0, -top, 400, 400);
  const block = (index: number) =>
    ({
      from: view.state.doc.line(index + 1).from,
      top: index * 24,
      bottom: (index + 1) * 24,
      height: 24,
    }) as unknown as ReturnType<typeof view.lineBlockAt>;
  view.lineBlockAt = ((pos: number) =>
    block(view.state.doc.lineAt(pos).number - 1)) as typeof view.lineBlockAt;
  view.lineBlockAtHeight = ((height: number) =>
    block(
      Math.max(0, Math.min(view.state.doc.lines - 1, Math.floor(height / 24))),
    )) as typeof view.lineBlockAtHeight;
  return () => top;
}

async function settleScroll() {
  for (let index = 0; index < 5; index += 1)
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanup();
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

const result = (id: string, patch: Partial<SearchResult> = {}): SearchResult =>
  ({
    type: "conversation",
    id,
    projectId: "p1",
    kind: "chat",
    title: `会話 ${id}`,
    runState: "idle",
    stage: "reply",
    lastActivityAt: 1000,
    ...patch,
  }) as SearchResult;
const assistant = (seq: number, text: string): Event => ({
  seq,
  createdAt: seq * 1000,
  type: "assistant_text",
  payload: { text, parent_tool_use_id: null },
});
const history = (
  id: string,
  events: Event[] = [assistant(1, `履歴 ${id}`)],
): ConversationHistory => ({
  id,
  cwd: "/project",
  events,
});

function scheduler() {
  const timers: { at: number; run: () => void }[] = [];
  let now = 10_000;
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
    advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((item) => item.at <= now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

type Options = {
  search?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<{ results: SearchResult[]; truncated: boolean }>;
  projects?: () => Promise<{ id: string; name: string }[]>;
  preview?: (id: string, signal?: AbortSignal) => Promise<ConversationHistory>;
  toolResultContent?: (
    id: string,
    seq: number,
    signal?: AbortSignal,
  ) => Promise<{ content: string }>;
  ime?: ImeEngine;
  settle?: () => Promise<void>;
  keymap?: NonNullable<ConstructorParameters<typeof BufferController>[0]>["keymap"];
  url?: string;
};

function mount(options: Options = {}) {
  const clock = scheduler();
  const navigate = vi.fn();
  const controller = new BufferController({
    url: options.url ?? "/",
    navigate,
    ...(options.ime ? { ime: options.ime } : {}),
    ...(options.keymap ? { keymap: options.keymap } : {}),
  });
  const search = vi.fn<NonNullable<Options["search"]>>(
    options.search ??
      (async () => ({ results: [result("a", { title: "在庫の相談" })], truncated: false })),
  );
  const projects = vi.fn<NonNullable<Options["projects"]>>(
    options.projects ?? (async () => [{ id: "p1", name: "予約" }]),
  );
  const preview = vi.fn<NonNullable<Options["preview"]>>(
    options.preview ?? (async (id: string) => history(id)),
  );
  const toolResultContent = vi.fn<NonNullable<Options["toolResultContent"]>>(
    options.toolResultContent ?? (async () => ({ content: "" })),
  );
  const conversations = { projects, preview, toolResultContent } as unknown as ConversationApi;
  const unregister = registerConversationSearch(
    controller,
    { search },
    conversations,
    clock,
    async (direction, id) => {
      await controller.openExistingInNewSplit(direction, conversationUrl(id), { openUrl: true });
    },
  );
  cleanups.push(unregister);
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  const open = () => {
    act(() => {
      main.focus();
      fireEvent.keyDown(main, { key: " " });
      fireEvent.keyDown(main, { key: "f" });
    });
  };
  const dialog = () => screen.getByRole("dialog", { name: "会話を検索" });
  const input = () => within(dialog()).getByRole("combobox");
  const type = (value: string) =>
    act(() => {
      setEditorValue(input(), value);
    });
  const advance = (ms = 150) =>
    act(() => {
      clock.advance(ms);
    });
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
    await act(async () => {
      fireEvent.keyDown(input(), { key, ...init });
      await options.settle?.();
    });
  };
  const typeKeys = async (text: string) => {
    for (const char of text) await press(char);
  };
  return {
    clock,
    navigate,
    controller,
    search,
    projects,
    preview,
    toolResultContent,
    main,
    open,
    dialog,
    input,
    type,
    advance,
    press,
    typeKeys,
  };
}

it("Space f で会話の検索の fuzzy finder が開き、語を入れると見出しと候補が並び、Enter で会話を開く", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [
        result("c1", { title: "予約 API の壁打ち" }),
        result("t1", { kind: "thread", parentId: "c1", title: "在庫が足りないときの応答は?" }),
      ],
      truncated: false,
    })),
    preview: vi.fn(async (id: string) => history(id, [assistant(1, `履歴 ${id}`)])),
  });
  app.open();
  expect(app.dialog()).toBeVisible();
  expect(app.input()).toHaveFocus();
  expect(editorValue(app.input())).toBe("");
  expect(within(app.dialog()).getByText("検索する語を入れてください")).toBeVisible();
  app.type("在庫");
  expect(within(app.dialog()).getByText("読み込み中")).toBeVisible();
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByText(/「在庫」を含む会話\s+2 件/)).toBeVisible(),
  );
  const options = within(app.dialog()).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "予約 API の壁打ち指示待ち · 予約 · 9秒前",
    "スレッド: 在庫が足りないときの応答は?返事待ち · 予約 · 9秒前",
  ]);
  expect(options[0]).toHaveAttribute("aria-selected", "true");
  expect(await within(app.dialog()).findByText("履歴 c1", { exact: true })).toBeVisible();
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Enter" });
  });
  expect(app.navigate).toHaveBeenCalledWith("/conversations/c1");
});

it("最後の更新の時刻が 0 の候補は、経過の代わりに記録なしと書き、読み上げの名前にも記録なしを含める", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("empty", { title: "記録の無い会話", lastActivityAt: 0 })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByText(/「在庫」を含む会話\s+1 件/)).toBeVisible(),
  );
  const option = within(app.dialog()).getByRole("option", {
    name: "記録の無い会話 指示待ち · 予約 · 記録なし",
  });
  expect(option.textContent).toBe("記録の無い会話指示待ち · 予約 · 記録なし");
});

it("（US-103）候補の行で、終了していない会話に結び付いた有効な定期タスクがあるときだけ題名の前に時計を出す", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [
        result("open", { title: "在庫 開いた会話", scheduleTaskCount: 2 }),
        result("one", { title: "在庫 1 件の会話", scheduleTaskCount: 1 }),
        result("plain", { title: "在庫 印の無い会話", scheduleTaskCount: 0 }),
        result("closed", { title: "在庫 終了した会話", stage: "done", scheduleTaskCount: 2 }),
        result("thread", {
          kind: "thread",
          parentId: "open",
          closedAt: 1000,
          title: "在庫 スレッドの会話",
          scheduleTaskCount: 2,
        }),
      ],
      truncated: false,
    })),
  });
  app.open();
  app.type("会話");
  app.advance();
  await waitFor(() => expect(within(app.dialog()).getAllByRole("option")).toHaveLength(5));
  const optionOf = (title: string) =>
    within(app.dialog())
      .getAllByRole("option")
      .find((option) => option.textContent?.includes(title))!;
  const mark = (title: string, count = 2) => {
    const option = optionOf(title);
    const icon = within(option).queryByRole("img", { name: `定期タスク ${count} 件` });
    if (!icon) return null;
    const highlighted = option.querySelector("mark")!;
    const glyph = icon.querySelector<HTMLElement>(".nf")!;
    return {
      glyph: glyph.textContent,
      size: glyph.style.fontSize,
      beforeTitle:
        (icon.compareDocumentPosition(highlighted) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    };
  };
  expect({
    open: mark("在庫 開いた会話"),
    one: mark("在庫 1 件の会話", 1),
    plain: mark("在庫 印の無い会話"),
    ended: mark("在庫 終了した会話"),
    thread: mark("在庫 スレッドの会話"),
  }).toEqual({
    open: { glyph: "", size: "13px", beforeTitle: true },
    one: { glyph: "", size: "13px", beforeTitle: true },
    plain: null,
    ended: null,
    thread: null,
  });
});

it("スレッドの候補では元の会話にスレッドを付けて開く", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("t1", { kind: "thread", parentId: "c1", title: "在庫の質問" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() => expect(within(app.dialog()).getByRole("option")).toBeVisible());
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Enter" });
  });
  expect(app.navigate).toHaveBeenCalledWith("/conversations/c1?thread=t1");
});

it(":find <語> で語入りで開いて検索を始め、語が無いときと 200 文字を超えるときは知らせる", async () => {
  const app = mount({
    search: vi.fn(async () => ({ results: [result("a")], truncated: false })),
  });
  await act(async () => {
    await app.controller.command(":find 在庫");
  });
  expect(editorValue(app.input())).toBe("在庫");
  expect(app.search).toHaveBeenCalledWith("在庫", expect.any(AbortSignal));
  await waitFor(() => expect(within(app.dialog()).getByRole("option")).toBeVisible());
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Escape" });
  });
  await act(async () => {
    await app.controller.command(":find");
  });
  expect(app.controller.snapshot().notice).toEqual({
    message: "検索する語を入れてください",
    kind: "error",
  });
  expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull();
  await act(async () => {
    await app.controller.command(":find " + "😀".repeat(201));
  });
  expect(app.controller.snapshot().notice).toEqual({
    message: "検索する語は 200 文字までです",
    kind: "error",
  });
});

it("（US-048）:find の会話の検索のモーダルは画面からステータス行と外側の余白を除いた領域の幅と高さの 80% の大きさにする", async () => {
  const app = mount({
    search: vi.fn(async () => ({ results: [result("a")], truncated: false })),
  });
  await act(async () => {
    await app.controller.command(":find 在庫");
  });
  await within(app.dialog()).findByText("履歴 a", { exact: true });
  expect(app.dialog()).toHaveClass("h-[80%]", "w-[80%]");
  expect(app.dialog()).not.toHaveClass("max-w-5xl", "h-[min(34rem,100%)]");
});

it("空・200 文字超え・0 件の表示を出し、検索しない", async () => {
  const app = mount({
    search: vi.fn(async () => ({ results: [], truncated: false })),
  });
  app.open();
  expect(within(app.dialog()).getByText("検索する語を入れてください")).toBeVisible();
  app.type("😀".repeat(201));
  expect(within(app.dialog()).getByText("検索する語は 200 文字までです")).toBeVisible();
  app.advance();
  expect(app.search).not.toHaveBeenCalled();
  app.type("存在しない語");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByText("一致する会話はありません")).toBeVisible(),
  );
  expect(within(app.dialog()).getByText(/「存在しない語」を含む会話\s+0 件/)).toBeVisible();
  expect(app.search).toHaveBeenCalledTimes(1);
});

it("入力が止まってから検索し、語が変わったら前の応答を捨てる", async () => {
  const replies = new Map<
    string,
    (value: { results: SearchResult[]; truncated: boolean }) => void
  >();
  const app = mount({
    search: vi.fn<NonNullable<Options["search"]>>(
      (query) =>
        new Promise((resolve) => {
          replies.set(query, resolve);
        }),
    ),
  });
  app.open();
  app.type("古");
  app.advance(100);
  app.type("古い");
  app.advance(100);
  expect(app.search).not.toHaveBeenCalled();
  app.advance(50);
  expect(app.search).toHaveBeenCalledTimes(1);
  expect(app.search.mock.calls[0]?.[0]).toBe("古い");
  app.type("新しい");
  app.advance(150);
  expect(app.search.mock.calls[1]?.[0]).toBe("新しい");
  await act(async () => {
    replies.get("新しい")?.({
      results: [result("new", { title: "新しい会話" })],
      truncated: false,
    });
  });
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /新しい会話/ })).toBeVisible(),
  );
  await act(async () => {
    replies.get("古い")?.({ results: [result("old", { title: "古い会話" })], truncated: false });
  });
  expect(within(app.dialog()).queryByRole("option", { name: /古い会話/ })).toBeNull();
  expect(within(app.dialog()).getByRole("option", { name: /新しい会話/ })).toBeVisible();
});

it("検索と履歴の失敗を出し、それぞれ再試行で読み直す", async () => {
  const search = vi
    .fn<NonNullable<Options["search"]>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [result("a", { title: "在庫の相談" })], truncated: true });
  const preview = vi
    .fn<NonNullable<Options["preview"]>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(history("a", [assistant(1, "履歴 a")]));
  const app = mount({ search, preview });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  expect(await within(dialog).findByText("検索できませんでした")).toBeVisible();
  act(() => {
    fireEvent.click(within(dialog).getByRole("button", { name: "再試行" }));
  });
  await waitFor(() =>
    expect(within(dialog).getByText(/「在庫」を含む会話\s+1 件 \(100 件まで\)/)).toBeVisible(),
  );
  expect(await within(dialog).findByText("会話の履歴を取得できませんでした")).toBeVisible();
  act(() => {
    fireEvent.click(within(dialog).getByRole("button", { name: "再試行" }));
  });
  expect(await within(dialog).findByText("履歴 a", { exact: true })).toBeVisible();
});

it("履歴の 404 で候補から外して選択を空にし、ほかの候補を自動で選ばない", async () => {
  const preview = vi.fn(async (id: string) => {
    if (id === "a") throw new ConversationApiError(404, "not_found", "会話が見つかりません。");
    return history(id, [assistant(1, "履歴 b")]);
  });
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "消えた会話" }), result("b", { title: "残る会話" })],
      truncated: false,
    })),
    preview,
  });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  await waitFor(() => expect(within(dialog).getByText("会話が見つかりません")).toBeVisible());
  expect(within(dialog).queryByRole("option", { name: /消えた会話/ })).toBeNull();
  expect(within(dialog).getByRole("option", { name: /残る会話/ })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Enter" });
  });
  expect(app.navigate).not.toHaveBeenCalled();
  await app.press("v", { ctrlKey: true });
  expect(app.dialog()).toBeVisible();
  expect(app.controller.splitWindows.ids()).toEqual(["w1"]);
  act(() => {
    fireEvent.click(within(dialog).getByRole("option", { name: /残る会話/ }));
  });
  expect(await within(dialog).findByText("履歴 b", { exact: true })).toBeVisible();
  expect(within(dialog).getByRole("option", { name: /残る会話/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

it("記録が 0 件のときに「表示できる発言はありません」を出す", async () => {
  const app = mount({
    preview: vi.fn(async (id: string) => history(id, [])),
  });
  app.open();
  app.type("在庫");
  app.advance();
  expect(await within(app.dialog()).findByText("表示できる発言はありません")).toBeVisible();
});

it("候補を選ぶと右に履歴が出て、Ctrl+d / Ctrl+u でスクロールしても選択を保ち、PgUp / PgDn では動かず案内にも出ない", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "長い履歴" }), result("b", { title: "別の履歴" })],
      truncated: false,
    })),
    preview: vi.fn(async (id: string) =>
      history(
        id,
        Array.from({ length: 40 }, (_, index) => assistant(index + 1, `${id} の行 ${index + 1}`)),
      ),
    ),
  });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  expect(within(dialog).getByText("Ctrl+v 左に分割して開く")).toBeVisible();
  expect(within(dialog).getByText("Ctrl+x 下に分割して開く")).toBeVisible();
  expect(within(dialog).queryByText(/PgUp|PgDn/)).toBeNull();
  const buffer = await within(dialog).findByRole("textbox", { name: "バッファ" });
  const scroller = buffer.closest(".cm-editor")!.querySelector<HTMLElement>(".cm-scroller")!;
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy;
  Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
  const press = (key: string, ctrlKey = false) =>
    act(() => {
      fireEvent.keyDown(app.input(), { key, ctrlKey });
    });
  press("d", true);
  press("u", true);
  press("PageDown");
  press("PageUp");
  expect(scrollBy.mock.calls).toEqual([[{ top: 200 }], [{ top: -200 }]]);
  expect(within(dialog).getByRole("option", { name: /長い履歴/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  act(() => {
    fireEvent.keyDown(app.input(), { key: "ArrowDown" });
  });
  expect(await within(dialog).findByText("b の行 1", { exact: true })).toBeVisible();
  expect(within(dialog).getByRole("option", { name: /別の履歴/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

it("候補の題名とプレビューの本文で一致した語をハイライトし、最初の一致を含む行から始め、ツールの行には印を付けない", async () => {
  const events: Event[] = [
    assistant(1, "前置きの文"),
    assistant(2, "在庫を確認します"),
    {
      seq: 3,
      createdAt: 3000,
      type: "tool_use",
      payload: {
        tool_use_id: "t",
        name: "Bash",
        input: { command: "在庫を調べる" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 4,
      createdAt: 4000,
      type: "tool_result",
      payload: {
        tool_use_id: "t",
        content: "在庫あり",
        bytes: 10,
        truncated: false,
        is_error: false,
      },
    },
  ];
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "在庫の相談" })],
      truncated: false,
    })),
    preview: vi.fn(async (id: string) => history(id, events)),
  });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  const option = await within(dialog).findByRole("option", { name: /在庫の相談/ });
  expect([...option.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["在庫"]);
  const buffer = await within(dialog).findByRole("textbox", { name: "バッファ" });
  const view = EditorView.findFromDOM(buffer)!;
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("在庫を確認します");
  expect(
    [...view.dom.querySelectorAll(".cm-search-highlight")].map((el) => el.textContent),
  ).toEqual(["在庫"]);
  expect(view.dom.querySelector(".cm-line.cm-search-highlight")).toBeNull();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: /ツールの実行を表示/ }));
  });
  const toolLines = [...view.dom.querySelectorAll(".cm-line.cm-kind-tool")].map(
    (line) => line.textContent ?? "",
  );
  expect(toolLines.some((line) => line.includes("在庫"))).toBe(true);
  expect(view.dom.querySelectorAll(".cm-kind-tool .cm-search-highlight")).toHaveLength(0);
});

it("プレビューの開閉のボタンを Tab と Enter / Space で操作でき、折りたたんだツールの結果を開くと本文を読み込む", async () => {
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 1000,
      type: "tool_use",
      payload: {
        tool_use_id: "t",
        name: "Bash",
        input: { command: "echo" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 2,
      createdAt: 2000,
      type: "tool_result",
      payload: {
        tool_use_id: "t",
        lines: 2,
        bytes: 16,
        truncated: false,
        is_error: false,
      },
    },
  ];
  const app = mount({
    preview: vi.fn(async (id: string) => history(id, events)),
    toolResultContent: vi.fn(async () => ({ content: "一行目\n二行目" })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  await within(dialog).findByRole("textbox", { name: "バッファ" });
  const group = within(dialog).getByRole("button", { name: /ツールの実行を表示/ });
  expect(app.input()).toHaveFocus();
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Tab" });
  });
  expect(within(dialog).getByRole("button", { name: "開く" })).toHaveFocus();
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Tab" });
  });
  expect(group).toHaveFocus();
  act(() => {
    fireEvent.keyDown(group, { key: "Enter" });
  });
  const result = await within(dialog).findByRole("button", { name: /結果を表示 \(2 行/ });
  result.focus();
  act(() => {
    fireEvent.keyDown(result, { key: " " });
  });
  expect(await within(dialog).findByText(/一行目/)).toBeVisible();
  expect(app.toolResultContent).toHaveBeenCalledWith("a", 2, undefined);
});

it("画面が移るとモーダルを閉じ、検索語と候補を残して開き直すと戻す", async () => {
  const app = mount();
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() => expect(within(app.dialog()).getByRole("option")).toBeVisible());
  await act(async () => {
    await app.controller.navigate("/help");
  });
  expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull();
  expect(app.search).toHaveBeenCalledTimes(1);
  app.open();
  expect(editorValue(app.input())).toBe("在庫");
  expect(within(app.dialog()).getByRole("option", { name: /在庫の相談/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(app.search).toHaveBeenCalledTimes(1);
});

const modeBadge = () => {
  const line = screen
    .getAllByRole("status")
    .find((element) => element.classList.contains("bg-ground"));
  return line?.querySelector("span")?.textContent ?? null;
};

it("（US-085）会話の検索の検索欄で日本語入力を使って語を確定すると、確定した語で検索して見出しと候補が変わり、ステータス行のモードの札は変わらない", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async (query: string) => ({
      results: [
        query === "日本語"
          ? result("jp", { title: "日本語の相談" })
          : result("a", { title: "在庫の相談" }),
      ],
      truncated: false,
    })),
  });
  app.open();
  const badge = modeBadge();
  expect(within(app.dialog()).getByText("Ctrl+j 日本語入力")).toBeVisible();
  await app.press("j", { ctrlKey: true });
  expect(modeBadge()).toBe(badge);
  expect(screen.getByRole("status", { name: "入力モード" })).toHaveTextContent("あ");
  expect(within(app.dialog()).getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  await app.typeKeys("nihongo");
  expect(editorValue(app.input())).toBe("");
  expect(app.search).not.toHaveBeenCalled();
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("にほんご");
  expect(within(app.dialog()).getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
  expect(within(app.dialog()).getByText("検索する語を入れてください")).toBeVisible();
  expect(within(app.dialog()).getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  expect(within(app.dialog()).queryByText("↑↓ 候補を選ぶ")).toBeNull();
  await app.press(" ");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("日本語");
  expect(within(app.dialog()).queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
  await app.press("Enter");
  expect(editorValue(app.input())).toBe("日本語");
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  expect(within(app.dialog()).getByText("↑↓ 候補を選ぶ")).toBeVisible();
  expect(within(app.dialog()).getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  app.advance(150);
  await waitFor(() =>
    expect(within(app.dialog()).getByText(/「日本語」を含む会話\s+1 件/)).toBeVisible(),
  );
  expect(within(app.dialog()).getByRole("option", { name: /日本語の相談/ })).toBeVisible();
  expect(app.search).toHaveBeenCalledWith("日本語", expect.any(AbortSignal));
});

it("（US-085）検索欄の候補のウィンドウが出ているときは ↓ / ↑ と Ctrl+n / Ctrl+p で日本語入力の候補を移って Enter で確定し、無いときは窓の候補を移って Enter で開く", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async () => ({
      results: [result("a", { title: "会話 A" }), result("b", { title: "会話 B" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("会話");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await app.press("ArrowDown");
  expect(within(app.dialog()).getByRole("option", { name: /会話 B/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("n", { ctrlKey: true });
  expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  app.type("");
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("nihongo");
  const list = () => within(app.dialog()).getByRole("listbox", { name: "日本語入力の候補" });
  const options = () => within(list()).getAllByRole("option");
  await app.press("ArrowDown");
  expect(options()[0]).toHaveAttribute("aria-selected", "true");
  await app.press("n", { ctrlKey: true });
  expect(options()[1]).toHaveAttribute("aria-selected", "true");
  await app.press("p", { ctrlKey: true });
  expect(options()[0]).toHaveAttribute("aria-selected", "true");
  await app.press("ArrowUp");
  expect(options()[0]).toHaveAttribute("aria-selected", "false");
  await app.press("ArrowDown");
  await app.press("Enter");
  expect(editorValue(app.input())).toBe("日本語");
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  app.advance(150);
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await app.press("ArrowDown");
  expect(within(app.dialog()).getByRole("option", { name: /会話 B/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("Enter");
  expect(app.navigate).toHaveBeenCalledWith("/conversations/b");
});

it("（US-085）検索欄で未確定の文字があるときに Esc か Ctrl+[ を押すと未確定の文字が消えて窓に残り、無いときに押すと窓が閉じる", async () => {
  const ime = createTestIme({ words: { かんじ: ["漢字", "感じ"] } });
  const app = mount({ ime: ime.engine, settle: ime.settle });
  app.open();
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("kanji");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("かんじ");
  await app.press("Escape");
  expect(screen.getByRole("dialog", { name: "会話を検索" })).toBeVisible();
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  expect(editorValue(app.input())).toBe("");
  await app.typeKeys("kanji");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("かんじ");
  await app.press("[", { ctrlKey: true });
  expect(screen.getByRole("dialog", { name: "会話を検索" })).toBeVisible();
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  await app.press("Escape");
  expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull();
  app.open();
  await app.press("[", { ctrlKey: true });
  expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull();
});

it("（US-085）検索欄で未確定の文字があるときに Tab を押すか窓の候補の行をクリックすると、未確定の文字を捨ててから窓のふだんの動きをする", async () => {
  const ime = createTestIme({ words: { かんじ: ["漢字", "感じ"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async () => ({
      results: [result("a", { title: "在庫の相談" }), result("b", { title: "別の相談" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /在庫の相談/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("kanji");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("かんじ");
  await app.press("Tab");
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  expect(editorValue(app.input())).toBe("在庫");
  expect(within(app.dialog()).getByRole("button", { name: "開く" })).toHaveFocus();
  act(() => {
    app.input().focus();
  });
  await app.typeKeys("kanji");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("かんじ");
  act(() => {
    fireEvent.click(within(app.dialog()).getByRole("option", { name: /別の相談/ }));
  });
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
  expect(within(app.dialog()).getByRole("option", { name: /別の相談/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(editorValue(app.input())).toBe("在庫");
  await within(app.dialog()).findByText("履歴 b", { exact: true });
});

it("（US-085）会話の入力欄でオンにしたまま fuzzy finder を開くと検索欄でもオンのままで、確定した語の学習を保存する", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({ ime: ime.engine, settle: ime.settle });
  await act(async () => {
    ime.engine.toggle();
    await ime.settle();
  });
  expect(ime.engine.enabled()).toBe(true);
  app.open();
  expect(within(app.dialog()).getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  await app.typeKeys("nihongo");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("にほんご");
  await app.press(" ");
  await app.press("Enter");
  expect(editorValue(app.input())).toBe("日本語");
  expect(ime.anthy.commits).toEqual([["日本語"]]);
  await ime.runTimers();
  expect(
    ime.requests.some(({ url, method }) => url === "/api/ime/learning" && method === "PUT"),
  ).toBe(true);
});

it("（US-085）検索欄の日本語入力は prompt-ime の割り当てのキーを使う", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    keymap: {
      load: async () => ({
        version: 1,
        entries: [
          { context: "prompt-ime", keys: "<C-j>", to: null },
          { context: "prompt-ime", keys: "<C-k>", to: { action: "prompt.ime.toggle" } },
        ],
      }),
      save: vi.fn(),
      subscribe: () => () => {},
    },
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  app.open();
  expect(within(app.dialog()).getByText("Ctrl+k 日本語入力")).toBeVisible();
  await app.press("j", { ctrlKey: true });
  expect(ime.engine.enabled()).toBe(false);
  expect(screen.queryByRole("status", { name: "入力モード" })).toBeNull();
  await app.press("k", { ctrlKey: true });
  expect(ime.engine.enabled()).toBe(true);
  expect(screen.getByRole("status", { name: "入力モード" })).toHaveTextContent("あ");
  expect(within(app.dialog()).getByText("Ctrl+k 日本語入力を止める")).toBeVisible();
});

it("（US-085）検索欄で nihongo と打って Space で変換した直後に ↓ を押すと、候補のウィンドウが出て 2 番目の候補が選ばれ、窓の候補は移らない", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async () => ({
      results: [result("a", { title: "会話 A" }), result("b", { title: "会話 B" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("会話");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("nihongo");
  await app.press(" ");
  expect(within(app.dialog()).queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("日本語");
  await app.press("ArrowDown");
  const list = within(app.dialog()).getByRole("listbox", { name: "日本語入力の候補" });
  expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("二本後");
  expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

it("日本語入力の部品が無いときは検索欄はふつうの入力欄として動き、日本語入力の案内も出さない", async () => {
  const app = mount();
  app.open();
  expect(within(app.dialog()).queryByText(/Ctrl\+j/)).toBeNull();
  app.type("在庫");
  expect(editorValue(app.input())).toBe("在庫");
  await app.press("j", { ctrlKey: true });
  expect(screen.queryByRole("status", { name: "入力モード" })).toBeNull();
  expect(app.dialog().querySelector(".cm-ime-preedit")).toBeNull();
});

it("検索欄で Ctrl+a を押すと全文が選ばれ、Backspace で消える", async () => {
  const app = mount();
  app.open();
  app.type("xa");
  const view = editorViewOf(app.input())!;
  act(() => {
    view.dispatch({ selection: { anchor: 1 } });
  });
  await app.press("a", { ctrlKey: true });
  expect({
    from: view.state.selection.main.from,
    to: view.state.selection.main.to,
  }).toEqual({ from: 0, to: 2 });
  await app.press("Backspace");
  expect(editorValue(app.input())).toBe("");
});

it("モーダルを閉じてから Space f を押し直すと検索語・候補・選んでいる候補・プレビュー (先頭の行と折りたたみ) が戻る", async () => {
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 1000,
      type: "tool_use",
      payload: {
        tool_use_id: "t",
        name: "Bash",
        input: { command: "echo" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 2,
      createdAt: 2000,
      type: "tool_result",
      payload: { tool_use_id: "t", lines: 2, bytes: 16, truncated: false, is_error: false },
    },
    ...Array.from({ length: 40 }, (_, index) => assistant(index + 3, `行 ${index + 3}`)),
  ];
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "長い履歴" })],
      truncated: false,
    })),
    preview: vi.fn(async (id: string) => history(id, events)),
    toolResultContent: vi.fn(async () => ({ content: "一行目\n二行目" })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  const dialog = app.dialog();
  const group = await within(dialog).findByRole("button", { name: /ツールの実行を表示/ });
  act(() => {
    fireEvent.click(group);
  });
  act(() => {
    fireEvent.click(within(dialog).getByRole("button", { name: /結果を表示 \(2 行/ }));
  });
  expect(await within(dialog).findByText(/一行目/)).toBeVisible();
  const buffer = within(dialog).getByRole("textbox", { name: "バッファ" });
  const view = EditorView.findFromDOM(buffer)!;
  const original = view.lineBlockAtHeight.bind(view);
  const firstBlock = original(0);
  view.lineBlockAtHeight = ((height: number) =>
    height >= 24
      ? (Object.assign(Object.create(null) as object, firstBlock, {
          from: view.state.doc.line(22).from,
        }) as ReturnType<typeof original>)
      : original(height)) as typeof view.lineBlockAtHeight;
  let top = 24;
  Object.defineProperty(view.scrollDOM, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
    },
    configurable: true,
  });
  act(() => {
    fireEvent.scroll(view.scrollDOM);
  });
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Escape" });
  });
  expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull();
  const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  try {
    app.open();
    expect(editorValue(app.input())).toBe("在庫");
    expect(within(app.dialog()).getByRole("option", { name: /長い履歴/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await within(app.dialog()).findByRole("button", { name: /結果を隠す/ })).toBeVisible();
    expect(within(app.dialog()).getByText(/一行目/)).toBeVisible();
    const restoredBuffer = within(app.dialog()).getByRole("textbox", { name: "バッファ" });
    const restoredView = EditorView.findFromDOM(restoredBuffer)!;
    expect(restoredView.state.doc.lineAt(restoredView.state.selection.main.head).number - 1).toBe(
      21,
    );
    const restoredTop = mockScrollGeometry(restoredView);
    await settleScroll();
    expect({
      topLine:
        restoredView.state.doc.lineAt(restoredView.lineBlockAtHeight(restoredTop()).from).number -
        1,
      scrollTop: restoredTop(),
    }).toEqual({ topLine: 21, scrollTop: 21 * 24 });
    expect(app.search).toHaveBeenCalledTimes(1);
    expect(app.preview).toHaveBeenCalledTimes(1);
  } finally {
    clientHeight.mockRestore();
  }
});

it("モーダルを閉じてから :find <語> を実行すると前の候補を捨てて <語> で検索し直す", async () => {
  const search = vi.fn(async (query: string) => ({
    results: [
      result(query === "予約" ? "b" : "a", {
        title: query === "予約" ? "予約の会話" : "在庫の会話",
      }),
    ],
    truncated: false,
  }));
  const app = mount({ search });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /在庫の会話/ })).toBeVisible(),
  );
  act(() => {
    fireEvent.keyDown(app.input(), { key: "Escape" });
  });
  await act(async () => {
    await app.controller.command(":find 予約");
  });
  expect(editorValue(app.input())).toBe("予約");
  expect(within(app.dialog()).queryByRole("option", { name: /在庫の会話/ })).toBeNull();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /予約の会話/ })).toBeVisible(),
  );
  expect(search).toHaveBeenLastCalledWith("予約", expect.any(AbortSignal));
});

it("会話の候補を Ctrl+v で左右に分割して左の新しい分割ウィンドウに開き、閉じた会話も開ける", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("closed", { title: "閉じた会話", closedAt: 5 })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /閉じた会話/ })).toBeVisible(),
  );
  const direction = () => {
    const layout = app.controller.snapshot().layout;
    return layout.kind === "split" ? layout.direction : null;
  };
  await app.press("v", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  await waitFor(() =>
    expect({
      ids: app.controller.splitWindows.ids(),
      urls: app.controller.splitWindows.splits().map((split) => split.url),
      focused: app.controller.snapshot().splitId,
      direction: direction(),
    }).toEqual({
      ids: ["w2", "w1"],
      urls: ["/conversations/closed", "/"],
      focused: "w2",
      direction: "horizontal",
    }),
  );
});

it("会話の候補を Ctrl+x で上下に分割して下の新しい分割ウィンドウに開く", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "在庫の相談" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /在庫の相談/ })).toBeVisible(),
  );
  const direction = () => {
    const layout = app.controller.snapshot().layout;
    return layout.kind === "split" ? layout.direction : null;
  };
  await app.press("x", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  await waitFor(() =>
    expect({
      ids: app.controller.splitWindows.ids(),
      urls: app.controller.splitWindows.splits().map((split) => split.url),
      focused: app.controller.snapshot().splitId,
      direction: direction(),
    }).toEqual({
      ids: ["w1", "w2"],
      urls: ["/", "/conversations/a"],
      focused: "w2",
      direction: "vertical",
    }),
  );
});

it("スレッドの候補と選んでいる候補が無いときは Ctrl+v / Ctrl+x を押しても何も起きない", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("t1", { kind: "thread", parentId: "c1", title: "スレッドの質問" })],
      truncated: false,
    })),
  });
  app.open();
  await app.press("v", { ctrlKey: true });
  expect(app.dialog()).toBeVisible();
  expect(app.controller.splitWindows.ids()).toEqual(["w1"]);
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /スレッドの質問/ })).toBeVisible(),
  );
  await app.press("v", { ctrlKey: true });
  await app.press("x", { ctrlKey: true });
  expect(app.dialog()).toBeVisible();
  expect(editorValue(app.input())).toBe("在庫");
  expect(app.controller.splitWindows.ids()).toEqual(["w1"]);
});

it("既に別の分割ウィンドウに開いている会話は新しい分割を作らずフォーカスを移し、操作中の分割で同じ URL なら画面を変えない", async () => {
  const app = mount({
    search: vi.fn(async () => ({
      results: [result("a", { title: "会話 A" })],
      truncated: false,
    })),
  });
  await act(async () => {
    await app.controller.openInNewSplit("vertical", "/conversations/a", "none");
  });
  act(() => {
    app.controller.focusSplit("w1");
  });
  app.navigate.mockClear();
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toBeVisible(),
  );
  await app.press("v", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  expect({
    ids: app.controller.splitWindows.ids(),
    focused: app.controller.snapshot().splitId,
    navigate: app.navigate.mock.calls,
  }).toEqual({ ids: ["w1", "w2"], focused: "w2", navigate: [] });
  app.open();
  await app.press("x", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  expect({
    ids: app.controller.splitWindows.ids(),
    focused: app.controller.snapshot().splitId,
    navigate: app.navigate.mock.calls,
  }).toEqual({ ids: ["w1", "w2"], focused: "w2", navigate: [] });
});

it("操作中の分割ウィンドウにクエリの違う URL で開いている会話を Ctrl+v で選ぶと、その会話の画面に替える", async () => {
  const app = mount({
    url: "/conversations/a?thread=t1",
    search: vi.fn(async () => ({
      results: [result("a", { title: "会話 A" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /会話 A/ })).toBeVisible(),
  );
  await app.press("v", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  await waitFor(() => expect(app.navigate).toHaveBeenCalledWith("/conversations/a"));
  expect({
    ids: app.controller.splitWindows.ids(),
    url: app.controller.splitUrl("w1"),
  }).toEqual({ ids: ["w1"], url: "/conversations/a" });
});

it("（US-085）会話の検索の検索欄で未確定の文字があるときに Ctrl+v を押すと、未確定の文字を確定してから確定前に選んでいた会話を分割で開く", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async (query: string) => ({
      results: [result("a", { title: query === "日本語" ? "日本語の会話" : "在庫の会話" })],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /在庫の会話/ })).toBeVisible(),
  );
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("nihongo");
  expect(app.dialog().querySelector(".cm-ime-preedit")?.textContent).toBe("にほんご");
  await app.press("v", { ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "会話を検索" })).toBeNull());
  await waitFor(() =>
    expect(app.controller.splitWindows.splits().map((split) => split.url)).toEqual([
      "/conversations/a",
      "/",
    ]),
  );
  app.open();
  expect(editorValue(app.input())).toBe("在庫にほんご");
  await waitFor(() =>
    expect(app.search).toHaveBeenCalledWith("在庫にほんご", expect.any(AbortSignal)),
  );
});

it("（US-085）会話の検索の検索欄で未確定の文字があるときに Ctrl+v を押し、確定前に選んでいた候補が無ければ確定だけして何も起きない", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({ ime: ime.engine, settle: ime.settle });
  app.open();
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("nihongo");
  await app.press("v", { ctrlKey: true });
  expect(app.dialog()).toBeVisible();
  expect(editorValue(app.input())).toBe("にほんご");
  expect(app.controller.splitWindows.ids()).toEqual(["w1"]);
  app.advance(150);
  await waitFor(() => expect(app.search).toHaveBeenCalledWith("にほんご", expect.any(AbortSignal)));
});

it("（US-085）会話の検索の検索欄で未確定の文字があるときに Ctrl+v を押し、確定前に選んでいた候補がスレッドなら確定だけして何も起きない", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = mount({
    ime: ime.engine,
    settle: ime.settle,
    search: vi.fn(async (query: string) => ({
      results: [
        result("t1", {
          kind: "thread",
          parentId: "c1",
          title: query === "日本語" ? "日本語のスレッド" : "在庫のスレッド",
        }),
      ],
      truncated: false,
    })),
  });
  app.open();
  app.type("在庫");
  app.advance();
  await waitFor(() =>
    expect(within(app.dialog()).getByRole("option", { name: /在庫のスレッド/ })).toBeVisible(),
  );
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("nihongo");
  await app.press("v", { ctrlKey: true });
  expect(app.dialog()).toBeVisible();
  expect(editorValue(app.input())).toBe("在庫にほんご");
  expect(app.controller.splitWindows.ids()).toEqual(["w1"]);
  app.advance(150);
  await waitFor(() =>
    expect(app.search).toHaveBeenCalledWith("在庫にほんご", expect.any(AbortSignal)),
  );
});
