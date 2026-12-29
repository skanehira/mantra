import { findConflicts } from "../../buffer/keymap/conflicts";
import { helpLines } from "../../buffer/help-lines";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vite-plus/test";
import type { StockItem, StockSendResponse, Thread } from "../../../shared/stock";
import type { ServerMessage } from "../../../shared/ws";
import { Buffer } from "../../buffer/Buffer";
import { Frame } from "../../buffer/Frame";
import { Layout } from "../../buffer/Layout";
import { runShellRead } from "../../buffer/shell-read.test-support";
import { BufferController } from "../../buffer/controller";
import { rightGuide } from "../../buffer/right-window";
import type { LineInfo } from "../../buffer/line";
import { ConversationApiError, createConversationApi } from "../../lib/conversation/api";
import { ConversationCompletion } from "../../lib/conversation/completion";
import type { Event, Snapshot } from "../../lib/conversation/types";
import { markdownPreview } from "../../lib/files/markdown-decorations";
import type { StockApi } from "../../lib/stock/api";
import { conversationSource, fileSource } from "../../lib/stock/quote";
import { createStockWorkspace } from "../../lib/stock/workspace";
import type { ObserveOverflow } from "./thread-parts";
import { deferred } from "../../deferred.test-support";
import { cursorText, itemTexts, itemWindow, lineView } from "../../items/item-window.test-support";

const conversationLines: LineInfo[] = [
  { kind: "text", text: "abcd", seq: 1, seqLine: 0 },
  { kind: "text", text: "xyzt", seq: 1, seqLine: 1 },
  { kind: "separator", text: "ここから未読" },
];
const fileLines: LineInfo[] = [{ kind: "code", text: "# **見出し**" }];

async function fixture(
  lines = conversationLines,
  view = "conversation",
  initial: StockItem[] = [],
  conversations = createConversationApi(async () => new Response(null, { status: 404 })),
  threads: Thread[] = [],
  lookup?: (id: string) => { id: string; title: string } | undefined,
  observeOverflow?: ObserveOverflow,
  removeConversation?: (id: string) => Promise<unknown>,
) {
  let items = initial;
  const callbacks = new Set<(message?: ServerMessage) => void>();
  const threadCallbacks = new Set<(message?: ServerMessage) => void>();
  const file = view !== "conversation";
  const openFile = vi.fn<() => void>();
  const api = {
    list: vi.fn(async () => items.filter((item) => item.state !== "cancelled")),
    threads: vi.fn(async () => threads),
    add: vi.fn<StockApi["add"]>(async (conversationId, body) => {
      const item: StockItem = {
        ...body,
        images: body.images ?? [],
        id: "a",
        conversationId,
        state: "stocked",
        stale: false,
        sentAt: null,
        sentSeq: null,
        thread: null,
      };
      items = [item];
      return item;
    }),
    edit: vi.fn<StockApi["edit"]>(async (id, text, images) => {
      const edited = {
        ...items.find((item) => item.id === id)!,
        text,
        ...(images === undefined ? {} : { images }),
      };
      items = [edited];
      return edited;
    }),
    cancel: vi.fn<StockApi["cancel"]>(async (id) => {
      const cancelled = { ...items.find((item) => item.id === id)!, state: "cancelled" as const };
      items = [cancelled];
      return cancelled;
    }),
    restore: vi.fn<StockApi["restore"]>(async (id) => {
      const restored = { ...items.find((item) => item.id === id)!, state: "stocked" as const };
      items = [restored];
      return restored;
    }),
    send: vi.fn<StockApi["send"]>(async () => ({
      instructions: { count: 0, delivery: null },
      questions: [],
    })),
    propose: vi.fn<StockApi["propose"]>(async () => null),
    close: vi.fn(async () => ({ id: "thread", closedAt: 100 })),
    finish: vi.fn(async () => ({ item: items[0], thread: { id: "thread", closedAt: 100 } })),
  } satisfies StockApi;
  const controller = new BufferController({
    url: file ? "/conversations/c/file?path=readme.md&line=1" : "/conversations/c",
  });
  const env = { clientId: "test", id: () => "entry", now: () => 0, schedule: () => () => {} };
  const workspace = createStockWorkspace({
    api,
    controller,
    conversations,
    env,
    completion: new ConversationCompletion(conversations, env),
    subscribe: (_topic, callback) => {
      callbacks.add(callback);
      return () => {
        callbacks.delete(callback);
      };
    },
    subscribeThread: (session, reload) => {
      const receive = (message?: ServerMessage) => {
        if (!message || message.type === "resync") reload();
        else session.receive(message);
      };
      threadCallbacks.add(receive);
      return () => {
        threadCallbacks.delete(receive);
      };
    },
    openFile,
    queuedId: () => undefined,
    lookup,
    observeOverflow,
    removeConversation,
  });
  const stop = workspace.start();
  workspace.enter({ id: "c", title: "予約の会話", cwd: "/tmp/shop" });
  const store = workspace.session("c");
  const frame = render(
    <Layout
      controller={controller}
      renderRight={(view) => {
        const guide = rightGuide(view, {
          conversation: controller.activeConversation(),
          fileRange: controller.activeFileRange(),
        });
        if (guide)
          return (
            <Frame title={guide.title} side="right">
              <p className="px-4 py-2 text-[13px] text-muted">{guide.message}</p>
            </Frame>
          );
        return workspace.right(view);
      }}
      main={
        <Frame side="main" title="本文">
          <Buffer
            side="main"
            viewName={view}
            lines={lines}
            marks={store.bufferMarks(
              file ? (value) => fileSource("readme.md", value) : conversationSource,
            )}
            display={view === "markdown-file" ? markdownPreview : undefined}
            onReady={() => {}}
          />
        </Frame>
      }
    />,
  );
  await act(async () => {});
  const main = screen.getByRole("region", { name: "本文" });
  const editor = lineView(main);
  const press = async (
    ...keys: (string | { key: string; ctrlKey?: boolean; shiftKey?: boolean })[]
  ) => {
    await act(async () => {
      for (const key of keys) {
        const target = document.activeElement!;
        fireEvent.keyDown(target, typeof key === "string" ? { key } : key);
      }
    });
  };
  const submit = async (text: string) => {
    await act(async () => {
      controller.setPromptDraft(text);
      await controller.submitPrompt(text);
    });
  };
  const focus = (line: number, col: number) =>
    act(() => {
      editor.focus();
      controller.place("main", line, col);
    });
  const marks = () =>
    [
      ...[...main.querySelectorAll(".cm-gutterElement span")].map((node) => node.textContent),
      ...[...main.querySelectorAll(".cm-line-mark")].map((node) => node.getAttribute("data-mark")),
    ].filter((text) => text === "!" || text === "?" || text === "›");
  return {
    api,
    controller,
    workspace,
    main,
    marks,
    press,
    submit,
    focus,
    reconnect: async () => {
      await act(async () => {
        callbacks.forEach((callback) => callback());
        threadCallbacks.forEach((callback) => callback());
      });
    },
    deliver: async (message: ServerMessage) => {
      await act(async () => {
        threadCallbacks.forEach((callback) => callback(message));
      });
    },
    threadSubscribers: () => threadCallbacks.size,
    update: async (replacement: StockItem[]) => {
      items = replacement;
      await act(async () => {
        callbacks.forEach((callback) =>
          callback({
            type: "changed",
            topic: "conversation:c",
            seq: 2,
            payload: { parts: ["stock"] },
          }),
        );
      });
    },
    close: () =>
      act(() => {
        frame.unmount();
        stop();
      }),
  };
}

const skills = [
  { name: "dev-spec", description: "設計を進める" },
  { name: "review", description: "レビューする" },
];
const workingFiles = ["README.md", "src/order/confirm.ts", "src/order/reconfirm.ts"];
function completionRoutes(id: string, path: RequestInfo | URL): Response | undefined {
  if (path === `/api/conversations/${id}/commands`)
    return Response.json({ commands: skills, loading: false });
  if (path === `/api/conversations/${id}/files`)
    return Response.json({ files: workingFiles, truncated: false, changed: [] });
}
const conversationsWithCompletion = () =>
  createConversationApi(
    async (path) => completionRoutes("c", path) ?? new Response(null, { status: 404 }),
  );
async function promptView(name: string): Promise<EditorView> {
  return EditorView.findFromDOM(await screen.findByRole("textbox", { name }))!;
}
function write(view: EditorView, text: string) {
  act(() => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
    });
  });
}
function completionRows(): string[] | string | null {
  const window = screen.queryByLabelText("補完の候補");
  const list = window && within(window).queryByRole("listbox");
  if (!list) return window?.textContent ?? null;
  return within(list)
    .getAllByRole("option")
    .map(
      (option) =>
        `${option.getAttribute("aria-selected") === "true" ? ">" : " "}${[...option.children].map((child) => child.textContent).join(" ")}`,
    );
}
const skillRows = [">/dev-spec 設計を進める", " /review レビューする"];
const fileRows = [">README.md ", " src/order/confirm.ts ", " src/order/reconfirm.ts "];

it("（US-082）会話で行を選んで Space c で開いた「指示」の入力欄で @ に続けて名前の一部を打つと、送り先の会話の作業ディレクトリのファイルが並び、Enter で @<パス> を入れる", async () => {
  const f = await fixture(conversationLines, "conversation", [], conversationsWithCompletion());
  try {
    f.focus(0, 0);
    await f.press({ key: "V", shiftKey: true }, " ", "c");
    const input = await promptView("指示");
    write(input, "@conf");
    await waitFor(() =>
      expect(completionRows()).toEqual([">src/order/confirm.ts ", " src/order/reconfirm.ts "]),
    );
    act(() => {
      fireEvent.keyDown(input.contentDOM, { key: "Enter" });
    });
    expect(input.state.doc.toString()).toBe("@src/order/confirm.ts ");
  } finally {
    f.close();
  }
});

it("（US-046）ファイルの表示で Space q で開いた「質問」の入力欄の先頭で / を打つと、そのファイルを開いた会話のスキルが並び、Enter で /<スキルの名前> を入れる", async () => {
  const f = await fixture(fileLines, "file", [], conversationsWithCompletion());
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const input = await promptView("質問");
    write(input, "/");
    await waitFor(() => expect(completionRows()).toEqual(skillRows));
    act(() => {
      fireEvent.keyDown(input.contentDOM, { key: "Enter" });
    });
    expect(input.state.doc.toString()).toBe("/dev-spec ");
  } finally {
    f.close();
  }
});

it("（US-046）印の行で Space c を押して開いた、ストックの指示を直す入力欄でも、/ と @ で候補のウィンドウが出る", async () => {
  const f = await fixture(
    conversationLines,
    "conversation",
    [stockSeed("a", "abcd", 0)],
    conversationsWithCompletion(),
  );
  try {
    f.focus(0, 0);
    await f.press(" ", "c");
    const input = await promptView("指示");
    write(input, "/");
    await waitFor(() => expect(completionRows()).toEqual(skillRows));
    write(input, "@");
    await waitFor(() => expect(completionRows()).toEqual(fileRows));
    expect(f.controller.snapshot().prompt?.initialText).toBe("abcd");
  } finally {
    f.close();
  }
});

it("文字の選択を会話の1行から引用して質問を入れる", async () => {
  const f = await fixture();
  try {
    f.focus(0, 1);
    await f.press("v", "l", " ", "q");
    expect(f.marks()).toEqual(["›"]);
    await f.submit("質問を保存");
    expect(f.api.add).toHaveBeenCalledWith("c", {
      kind: "question",
      text: "質問を保存",
      quote: {
        kind: "conversation",
        mode: "char",
        text: "bc",
        start: { seq: 1, line: 0, col: 1 },
        end: { seq: 1, line: 0, col: 3 },
      },
    });
    expect(f.marks()).toEqual(["?"]);
  } finally {
    f.close();
  }
});

it("矩形で二行を選ぶと両行の同じ桁を引用し、取り消しとuで印が変わる", async () => {
  const f = await fixture();
  try {
    f.focus(0, 1);
    await f.press({ key: "v", ctrlKey: true }, "2", "G", "0", "l", "l");
    await f.press(" ", "c");
    await f.submit("指示を保存");
    expect(f.api.add).toHaveBeenCalledWith("c", {
      kind: "instruction",
      text: "指示を保存",
      quote: {
        kind: "conversation",
        mode: "block",
        text: "bc\nyz",
        start: { seq: 1, line: 0, col: 1 },
        end: { seq: 1, line: 1, col: 3 },
      },
    });
    expect(f.marks()).toEqual(["!", "!"]);
    await f.press("d", "d");
    expect(f.marks()).toEqual([]);
    expect(f.api.cancel).toHaveBeenCalledWith("a");
    await f.press("u");
    expect(f.marks()).toEqual(["!", "!"]);
    expect(f.api.restore).toHaveBeenCalledWith("a");
  } finally {
    f.close();
  }
});

it("印を dd で取り消したあとに、ほかの取り消せる操作 (送った発言など) をすると、u は印を戻さない", async () => {
  const f = await fixture();
  try {
    f.focus(0, 1);
    await f.press(" ", "c");
    await f.submit("指示を保存");
    await f.press("d", "d");
    f.controller.claimUndo();

    await f.press("u");

    expect({
      cancelled: f.api.cancel.mock.calls.length,
      restored: f.api.restore.mock.calls,
    }).toEqual({ cancelled: 1, restored: [] });
  } finally {
    f.close();
  }
});

it("選ばない場合は行を引用し、印のEnterでストックへ移って編集できる", async () => {
  const f = await fixture();
  try {
    f.focus(1, 1);
    await f.press(" ", "c");
    await f.submit("直して");
    expect(f.api.add).toHaveBeenCalledWith("c", {
      kind: "instruction",
      text: "直して",
      quote: {
        kind: "conversation",
        mode: "line",
        text: "xyzt",
        start: { seq: 1, line: 1, col: 0 },
        end: { seq: 1, line: 1, col: 4 },
      },
    });
    await f.press("Enter");
    const right = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(within(right).getByText("指示", { exact: true })).toBeVisible());
    expect(within(right).getAllByText("直して").length).toBeGreaterThan(0);
    expect(within(right).getByText("会話", { exact: true })).toBeVisible();
    expect(within(right).getAllByText("xyzt").length).toBeGreaterThan(0);
    expect(right.querySelectorAll(".cm-editor")).toHaveLength(0);
    await f.press("c", "c");
    expect(f.controller.snapshot().prompt?.initialText).toBe("直して");
    await f.submit("追記して");
    expect(f.api.edit).toHaveBeenCalledWith("a", "追記して");
  } finally {
    f.close();
  }
});

it("装飾を表示したMarkdownの選択がソースの位置になり、配信後は古い印だけ消える", async () => {
  const f = await fixture(fileLines, "markdown-file");
  try {
    f.focus(0, 4);
    await f.press("v", "l", "l", " ", "q");
    await f.submit("見出しの質問");
    const quote = {
      kind: "file",
      mode: "char",
      path: "readme.md",
      text: "見出し",
      start: { line: 1, col: 4 },
      end: { line: 1, col: 7 },
    } as const;
    expect(f.api.add).toHaveBeenCalledWith("c", { kind: "question", text: "見出しの質問", quote });
    expect(f.marks()).toEqual(["?"]);
    await f.update([
      {
        id: "a",
        conversationId: "c",
        images: [],
        kind: "question",
        text: "見出しの質問",
        quote,
        state: "stocked",
        stale: true,
        sentAt: null,
        sentSeq: null,
        thread: null,
      },
    ]);
    expect(f.marks()).toEqual([]);
    await f.press(" ", "l");
    const right = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    expect(
      within(right).getByText("箇所が古くなっています (保存した引用の文を出しています)", {
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    f.close();
  }
});

it("普通のファイルで指示を書けて、会話の区切りでは理由を知らせる", async () => {
  const file = await fixture([{ kind: "code", text: "return value" }], "file");
  try {
    file.focus(0, 3);
    await file.press(" ", "c");
    await file.submit("戻り値を変える");
    expect(file.api.add).toHaveBeenCalledWith("c", {
      kind: "instruction",
      text: "戻り値を変える",
      quote: {
        kind: "file",
        mode: "line",
        path: "readme.md",
        text: "return value",
        start: { line: 1, col: 0 },
        end: { line: 1, col: 12 },
      },
    });
    expect(file.marks()).toEqual(["!"]);
  } finally {
    file.close();
  }

  const conversation = await fixture([
    { kind: "separator", text: "ここから未読", seq: 1, seqLine: 0 },
  ]);
  try {
    conversation.focus(0, 0);
    await conversation.press(" ", "q");
    expect(conversation.controller.snapshot().notice?.message).toBe(
      "この行には質問と指示を付けられません",
    );
  } finally {
    conversation.close();
  }
});

it("Vで選んだ二行は最後の行の行末まで指示に入れる", async () => {
  const f = await fixture();
  try {
    f.focus(0, 2);
    await f.press({ key: "V", shiftKey: true }, "2", "G", " ", "c");
    await f.submit("二行を保存");
    expect(f.api.add).toHaveBeenCalledWith("c", {
      kind: "instruction",
      text: "二行を保存",
      quote: {
        kind: "conversation",
        mode: "line",
        text: "abcd\nxyzt",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 1, col: 4 },
      },
    });
  } finally {
    f.close();
  }
});

const stockSeed = (id: string, text: string, start: number, end = start): StockItem => ({
  id,
  conversationId: "c",
  images: [],
  kind: "instruction",
  text,
  state: "stocked",
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
  quote: {
    kind: "conversation",
    mode: "line",
    text,
    start: { seq: 1, line: start, col: 0 },
    end: { seq: 1, line: end, col: 4 },
  },
});
const quotedItem = (
  id: string,
  text: string,
  quoteText: string,
  extra: Partial<StockItem> = {},
): StockItem => ({
  ...stockSeed(id, text, 0),
  quote: {
    kind: "conversation",
    mode: "line",
    text: quoteText,
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 1, col: 4 },
  },
  ...extra,
});

async function openStockForSend() {
  const instruction = stockSeed("i", "残す指示", 1);
  const f = await fixture(conversationLines, "conversation", [
    { ...stockSeed("q", "質問", 0), kind: "question" },
    instruction,
  ]);
  const sending = deferred<StockSendResponse>();
  f.api.send.mockReturnValueOnce(sending.promise);
  f.focus(0, 0);
  await f.press(" ", "l");
  const requests = () => f.api.send.mock.calls.map(([, body]) => body.kinds);
  return { f, instruction, sending, requests };
}

it("ストックの質問を送信中に 4 番を Enter で選んでも、完了後の Enter はカーソルの質問だけを送る", async () => {
  const { f, instruction, sending, requests } = await openStockForSend();
  try {
    await f.press("4", "Enter");
    await f.press("5", "Enter");
    await f.update([instruction]);
    await act(async () =>
      sending.resolve({
        instructions: { count: 0, delivery: null },
        questions: [],
      }),
    );
    expect(cursorText(itemWindow())).toBe("2  質問だけ送る (0 件)");
    await f.press("Enter");
    expect(requests()).toEqual(["questions", "questions"]);
  } finally {
    f.close();
  }
});

it("ストックの送信キーで送信中は番号でも別の送信キーでも重ねず、失敗後は送り直せる", async () => {
  const { f, sending, requests } = await openStockForSend();
  try {
    await f.press(" ", "s", "q");
    await f.press("4", "Enter");
    await f.press(" ", "s", "a");
    expect(requests()).toEqual(["questions"]);
    await act(async () => sending.reject(new Error("送信できませんでした")));
    expect(f.controller.snapshot().notice?.message).toBe("送信できませんでした");
    await f.press(" ", "s", "c");
    expect(requests()).toEqual(["questions", "instructions"]);
  } finally {
    f.close();
  }
});

const stockedQuestion = (id: string, line: number): StockItem => ({
  ...stockSeed(id, `質問 ${id}`, line),
  kind: "question",
});
const createdThread = (id: string, title: string): Thread => ({
  id,
  title,
  stockId: `q-${id}`,
  quote: stockSeed(id, title, 0).quote,
  runState: "idle",
  closedAt: null,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
});
const threadConversations = (
  titles: Record<string, string> = { t1: "期限の質問", t2: "在庫の質問" },
) =>
  createConversationApi(async (path) => {
    for (const [id, title] of Object.entries(titles)) {
      if (path === `/api/conversations/${id}`) return Response.json(threadSnapshot(id, title));
      if (typeof path === "string" && path.startsWith(`/api/conversations/${id}/events?`))
        return Response.json({ events: [], lastSeq: 0, hasMore: false });
      const completion = completionRoutes(id, path);
      if (completion) return completion;
    }
    return new Response(null, { status: 404 });
  });
const created = (...pairs: [stockId: string, threadId: string][]): StockSendResponse => ({
  instructions: { count: 0, delivery: null },
  questions: pairs.map(([stockId, threadId]) => ({ stockId, ok: true, threadId })),
});
const newThreads = [createdThread("t1", "期限の質問"), createdThread("t2", "在庫の質問")];

async function sendingFixture(
  previous: Thread[] = [],
  removeConversation?: (id: string) => Promise<unknown>,
) {
  const f = await fixture(
    conversationLines,
    "conversation",
    [stockedQuestion("q1", 0), stockedQuestion("q2", 1)],
    threadConversations(),
    previous,
    undefined,
    undefined,
    removeConversation,
  );
  f.focus(0, 0);
  return f;
}
const back = { key: "h", ctrlKey: true };
const threadRegion = (title: string) => screen.findByRole("region", { name: `スレッド: ${title}` });

it("（US-020）ストックを開くと、内訳の帯の下に、質問と指示が種類と位置・引用元の先頭 1 行・本文の抜粋 2 行の 3 段の 1 件として並び、続きがある件には「… 残り n 行 (Enter で開く)」が出て、1 件を編集または削除できる", async () => {
  const question: StockItem = {
    ...stockSeed("q1", "**質問**する\n続きの行", 0),
    kind: "question",
    quote: {
      kind: "file",
      mode: "line",
      text: "引用元の行\n引用の二行目",
      path: "src/a.ts",
      start: { line: 1, col: 0 },
      end: { line: 2, col: 1 },
    },
  };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(itemTexts(stock)).toEqual([
        "ストック 2 件? 質問 1! 指示 1",
        "?質問src/a.ts:1",
        "引用元の行",
        "質問する",
        "… 残り 2 行 (Enter で開く)",
        "1  編集",
        "2  削除",
        "!指示会話",
        "指示する",
        "指示する",
        "送る (送り先: 予約の会話)",
        "3  全部送る (2 件)",
        "4  質問だけ送る (1 件)",
        "5  指示だけ送る (1 件)",
      ]),
    );
    expect(within(stock).getByText("ストック 2 件")).toBeVisible();
    expect(within(stock).getByText("? 質問 1")).toBeVisible();
    expect(within(stock).getByText("! 指示 1")).toBeVisible();
    expect(
      [...stock.querySelectorAll('[data-kind="row"]')].map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "? 質問 src/a.ts:1 引用元の行 **質問**する\n続きの行",
      "! 指示 会話 指示する 指示する",
    ]);
    const body = stock.querySelector('[data-kind="text"] .item-text p')!;
    expect(body.textContent).toBe("質問する");
    expect(body.querySelector("strong")?.textContent).toBe("質問");
    expect(body.className).toContain("line-clamp-2");
    expect(body.className).toContain("font-medium");
    const quote = stock.querySelector('[data-kind="note"] .item-text p')!;
    expect(quote.textContent).toBe("引用元の行");
    expect(quote.className).toContain("border-l-2");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧で、1 件のすぐ下の「編集」「削除」のボタンを押すと、その 1 件の編集の入力欄が開く / その 1 件が削除されてメッセージが出る", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    expect(
      [...stock.querySelectorAll('[data-kind="row"] .item-text')].map((row) => row.textContent),
    ).toEqual(["?質問会話", "!指示会話"]);
    expect(within(stock).getByText("編集")).toBeVisible();
    expect(within(stock).getByText("削除")).toBeVisible();
    await pressOn(f, stock, "編集", "Enter");
    expect(f.controller.snapshot().prompt?.initialText).toBe("質問する");
    await act(async () => f.controller.closePrompt());
    await pressOn(f, stock, "削除", "Enter");
    expect(f.api.cancel).toHaveBeenCalledWith("q1");
    expect(f.controller.snapshot().notice?.message).toBe("質問を削除しました。u で戻せます");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧の 1 件の 1 段目で cc / dd を押すと、その 1 件の編集の入力欄が開く / その 1 件が削除されてメッセージが出る", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    await f.press("c", "c");
    expect(f.controller.snapshot().prompt?.initialText).toBe("質問する");
    await act(async () => f.controller.closePrompt());
    await f.press("d", "d");
    expect(f.api.cancel).toHaveBeenCalledWith("q1");
    expect(f.controller.snapshot().notice?.message).toBe("質問を削除しました。u で戻せます");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧で j / k を押すと、カーソルは 1 件の 1 段目から次の 1 件の 1 段目へ移り、本文と引用の段には止まらない", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    const selected = () =>
      stock
        .querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        ?.getAttribute("data-kind");
    const stageText = (kind: string) =>
      [...stock.querySelectorAll(`[data-kind="${kind}"][role="option"] .item-text`)].map(
        (row) => row.textContent,
      );
    expect(selected()).toBe("row");
    await f.press("j");
    expect({ kind: selected(), text: cursorText(stock) }).toEqual({
      kind: "row",
      text: "!指示会話",
    });
    expect(stageText("text")).toEqual(["質問する", "指示する"]);
    expect(stageText("note").slice(1)).toEqual(["質問する", "指示する"]);
    expect(stageText("menu").slice(0, 2)).toEqual(["1  編集", "2  削除"]);
    await f.press("k");
    expect({ kind: selected(), text: cursorText(stock) }).toEqual({
      kind: "row",
      text: "?質問会話",
    });
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧で j / k でカーソルを移すと、「編集」「削除」のメニューの行はカーソルの件のすぐ下へ移り、その件の編集と削除になる", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    const stages = () =>
      [...stock.querySelectorAll<HTMLElement>('[role="option"][data-kind]')].map((row) => ({
        kind: row.getAttribute("data-kind"),
        text: row.querySelector(".item-text")?.textContent ?? "",
      }));
    expect(stages()).toEqual([
      { kind: "note", text: "ストック 2 件? 質問 1! 指示 1" },
      { kind: "row", text: "?質問会話" },
      { kind: "note", text: "質問する" },
      { kind: "text", text: "質問する" },
      { kind: "menu", text: "1  編集" },
      { kind: "menu", text: "2  削除" },
      { kind: "row", text: "!指示会話" },
      { kind: "note", text: "指示する" },
      { kind: "text", text: "指示する" },
      { kind: "section", text: "送る (送り先: 予約の会話)" },
      { kind: "menu", text: "3  全部送る (2 件)" },
      { kind: "menu", text: "4  質問だけ送る (1 件)" },
      { kind: "menu", text: "5  指示だけ送る (1 件)" },
    ]);
    await f.press("j");
    expect(stages()).toEqual([
      { kind: "note", text: "ストック 2 件? 質問 1! 指示 1" },
      { kind: "row", text: "?質問会話" },
      { kind: "note", text: "質問する" },
      { kind: "text", text: "質問する" },
      { kind: "row", text: "!指示会話" },
      { kind: "note", text: "指示する" },
      { kind: "text", text: "指示する" },
      { kind: "menu", text: "1  編集" },
      { kind: "menu", text: "2  削除" },
      { kind: "section", text: "送る (送り先: 予約の会話)" },
      { kind: "menu", text: "3  全部送る (2 件)" },
      { kind: "menu", text: "4  質問だけ送る (1 件)" },
      { kind: "menu", text: "5  指示だけ送る (1 件)" },
    ]);
    expect(
      stock.querySelector('[role="option"][aria-selected="true"]')?.getAttribute("data-kind"),
    ).toBe("row");
    await pressOn(f, stock, "編集", "Enter");
    expect(f.controller.snapshot().prompt?.initialText).toBe("指示する");
    await act(async () => f.controller.closePrompt());
    await pressOn(f, stock, "削除", "Enter");
    expect(f.api.cancel).toHaveBeenCalledWith("i1");
    expect(f.controller.snapshot().notice?.message).toBe("指示を削除しました。u で戻せます");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧でカーソルが送るのボタンにあるときは、どの件にも「編集」「削除」のメニューの行を出さず、カーソルの色も付けない", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    act(() => {
      const view = lineView(stock);
      view.focus();
      view.dispatch({ selection: { anchor: 0 } });
    });
    await f.press("j", "j", " ", "s", "a");
    expect(f.api.send).toHaveBeenCalled();
    await act(async () => {});
    expect(
      [
        ...stock.querySelectorAll<HTMLElement>(
          '[role="option"][data-kind="row"], [role="option"][data-kind="menu"]',
        ),
      ].map(
        (row) => `${row.getAttribute("data-kind")}:${row.querySelector(".item-text")?.textContent}`,
      ),
    ).toEqual([
      "row:?質問会話",
      "row:!指示会話",
      "menu:1  全部送る (2 件)",
      "menu:2  質問だけ送る (1 件)",
      "menu:3  指示だけ送る (1 件)",
    ]);
    const instructionRow = [...stock.querySelectorAll<HTMLElement>('[data-kind="row"]')].find(
      (row) => row.querySelector(".item-text")?.textContent?.startsWith("!"),
    )!;
    expect(cursorText(stock)).toBe("1  全部送る (2 件)");
    expect(instructionRow.getAttribute("aria-selected")).toBe("false");
    const pill = [...instructionRow.querySelectorAll<HTMLElement>('span[aria-hidden="true"]')].find(
      (span) => span.style.background !== "",
    )!;
    expect(pill.style.background).toBe("var(--color-raised)");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの一覧の 1 件の 1 段目で Enter かダブルクリック、2 段目以降をクリックすると、右のウィンドウにその件の表示が開き、引用元と本文 (Markdown) の全文が並ぶ", async () => {
  const body = "**太字**と`コード`\n\n# 見出し\n\n- 箇条書き\n\n段落";
  const item = quotedItem("q1", body, "引用の一行目\n引用の二行目\n引用の三行目");
  const f = await fixture(conversationLines, "conversation", [item]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    expect(stock.querySelector('[data-kind="text"] .item-text p strong')?.textContent).toBe("太字");
    expect(stock.querySelector('[data-kind="text"] .item-text p code')?.textContent).toBe("コード");
    expect(stock.querySelector('[data-kind="text"] .item-text p')!.className).toContain(
      "line-clamp-2",
    );
    await f.press("Enter");
    const detail = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    expect(within(detail).getByRole("heading", { name: "見出し" })).toBeVisible();
    expect(within(detail).getByRole("listitem")).toHaveTextContent("箇条書き");
    expect(within(detail).getByText("太字")).toBeVisible();
    expect(within(detail).getByText("コード")).toBeVisible();
    expect(
      [...detail.querySelectorAll('[data-kind="note"] .item-text p')].map(
        (paragraph) => paragraph.textContent,
      ),
    ).toEqual(["引用の一行目\n引用の二行目", "… 残り 1 行 (zo で開く)"]);

    await f.press(back);
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    const list = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(list)).toBe("!指示会話"));
    act(() => {
      fireEvent.doubleClick(list.querySelector('[data-kind="row"]')!);
    });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    await f.press(back);
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    const reopened = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    const quoteRow = [
      ...reopened.querySelectorAll<HTMLElement>('[data-kind="note"][role="option"]'),
    ].find((row) => row.querySelector(".item-text")?.textContent === "引用の一行目")!;
    act(() => {
      fireEvent.mouseDown(quoteRow);
    });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    await f.press(back);
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    const again = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    const bodyRow = [
      ...again.querySelectorAll<HTMLElement>('[data-kind="text"][role="option"]'),
    ].find((row) => row.querySelector(".item-text")?.textContent === "太字とコード")!;
    act(() => {
      fireEvent.mouseDown(bodyRow);
    });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
  } finally {
    f.close();
  }
});

it("（US-020）ストックの 1 件の表示で、「元の箇所へ」「編集」「削除」のボタンは、クリックでも番号を押して Enter でも押せる", async () => {
  const first = stockSeed("q1", "最初の指示", 0);
  const f = await fixture(conversationLines, "conversation", [first]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await f.press("Enter");
    const detail = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    const menu = (region: HTMLElement) =>
      [...region.querySelectorAll<HTMLElement>('[data-kind="menu"] .item-text')].map(
        (row) => row.textContent,
      );
    expect(menu(detail)).toEqual(["1  元の箇所へ", "2  編集", "3  削除"]);
    await f.press("1", "Enter");
    await waitFor(() => expect(f.controller.snapshot().active).toBe("main"));
    expect(f.controller.windowPosition("main")?.line).toBe(0);
    expect(f.controller.snapshot().notice?.message).toBe(
      "引用した箇所へ移りました。Ctrl+o で戻ります",
    );
    await f.press({ key: "o", ctrlKey: true });
    await waitFor(() => expect(f.controller.snapshot().active).toBe("right"));
    expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" });
    await f.press("2", "Enter");
    expect(f.controller.snapshot().prompt?.initialText).toBe("最初の指示");
    await act(async () => f.controller.closePrompt());
    await f.press("3", "Enter");
    expect(f.api.cancel).toHaveBeenCalledWith("q1");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    expect(f.controller.snapshot().notice?.message).toBe("指示を削除しました。u で戻せます");
  } finally {
    f.close();
  }

  const second = stockSeed("i1", "次の指示", 1);
  const clicked = await fixture(conversationLines, "conversation", [second]);
  try {
    clicked.focus(0, 0);
    await clicked.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await clicked.press("Enter");
    const detail = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(clicked.controller.right.current).toEqual({
        view: "stock-item",
        target: "i1",
        parent: "c",
      }),
    );
    const click = (region: HTMLElement, label: string) => {
      const button = [...region.querySelectorAll<HTMLElement>('[data-kind="menu"]')].find((row) =>
        row.querySelector(".item-text")?.textContent?.endsWith(label),
      )!;
      act(() => {
        fireEvent.mouseDown(button);
        fireEvent.click(button, { detail: 1 });
      });
    };
    click(detail, "元の箇所へ");
    await waitFor(() => expect(clicked.controller.snapshot().active).toBe("main"));
    expect(clicked.controller.windowPosition("main")?.line).toBe(1);
    await clicked.press({ key: "o", ctrlKey: true });
    await waitFor(() => expect(clicked.controller.snapshot().active).toBe("right"));
    const reopened = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    click(reopened, "編集");
    expect(clicked.controller.snapshot().prompt?.initialText).toBe("次の指示");
    await act(async () => clicked.controller.closePrompt());
    const editing = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    click(editing, "削除");
    expect(clicked.api.cancel).toHaveBeenCalledWith("i1");
    await waitFor(() =>
      expect(clicked.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
  } finally {
    clicked.close();
  }
});

it("（US-020）ストックの 1 件の表示から Ctrl+h で一覧へ戻ると、開いた件にカーソルがある", async () => {
  const question = { ...stockSeed("q1", "質問する", 0), kind: "question" as const };
  const instruction = stockSeed("i1", "指示する", 1);
  const f = await fixture(conversationLines, "conversation", [question, instruction]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("?質問会話"));
    await f.press("j", "Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "i1", parent: "c" }),
    );
    await f.press(back);
    const list = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(list)).toBe("!指示会話"));
    expect(f.controller.windowPosition("right")?.id).toBe("i1");
  } finally {
    f.close();
  }
});

it("（US-020）ストックの 1 件の表示の 1 段目で Enter を押すか「元の箇所へ」を押すと、引用した箇所へ移り、Ctrl+o で 1 件の表示へ戻る。ターミナルの引用では「元の箇所へ」を出さず、メッセージが出る", async () => {
  const conversation = stockSeed("q1", "会話の指示", 1);
  const terminal: StockItem = {
    ...stockSeed("t1", "ターミナルの指示", 0),
    quote: { kind: "terminal", mode: "line", text: "出力" },
  };
  const f = await fixture(conversationLines, "conversation", [conversation, terminal]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await f.press("Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    await f.press("Enter");
    await waitFor(() => expect(f.controller.snapshot().active).toBe("main"));
    expect(f.controller.windowPosition("main")?.line).toBe(1);
    expect(f.controller.snapshot().notice?.message).toBe(
      "引用した箇所へ移りました。Ctrl+o で戻ります",
    );
    await f.press({ key: "o", ctrlKey: true });
    await waitFor(() => expect(f.controller.snapshot().active).toBe("right"));
    expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" });
    await f.press(back);
    const list = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(list)).toBe("!指示会話"));
    await f.press("j", "Enter");
    const detail = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "t1", parent: "c" }),
    );
    expect(
      [...detail.querySelectorAll<HTMLElement>('[data-kind="menu"] .item-text')].map(
        (row) => row.textContent,
      ),
    ).toEqual(["1  編集", "2  削除"]);
    await f.press("Enter");
    await waitFor(() =>
      expect(f.controller.snapshot().notice?.message).toBe(
        "ターミナルの出力の引用は、移る先がありません",
      ),
    );
    expect(f.controller.snapshot().active).toBe("right");
    expect(f.controller.right.current).toEqual({ view: "stock-item", target: "t1", parent: "c" });
  } finally {
    f.close();
  }
});

it("（US-020）ストックの 1 件の表示で、3 行以上の引用は先頭 2 行と「… 残り n 行 (zo で開く)」で畳まれ、zo で全文が開き、zc で先頭 2 行に畳まれる", async () => {
  const longQuote = quotedItem("q1", "長い引用の指示", "一行目\n二行目\n三行目\n四行目");
  const shortQuote = quotedItem("q2", "短い引用の指示", "一行目\n二行目");
  const f = await fixture(conversationLines, "conversation", [longQuote, shortQuote]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await f.press("Enter");
    const detail = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    const quote = (region: HTMLElement) =>
      [...region.querySelectorAll('[data-kind="note"] .item-text p')].map(
        (paragraph) => paragraph.textContent,
      );
    expect(quote(detail)).toEqual(["一行目\n二行目", "… 残り 2 行 (zo で開く)"]);
    await f.press("z", "o");
    await waitFor(() => expect(quote(detail)).toEqual(["一行目\n二行目\n三行目\n四行目"]));
    await f.press("z", "c");
    await waitFor(() =>
      expect(quote(detail)).toEqual(["一行目\n二行目", "… 残り 2 行 (zo で開く)"]),
    );
    await f.press("z", "o");
    await waitFor(() => expect(quote(detail)).toEqual(["一行目\n二行目\n三行目\n四行目"]));
    await f.press(back);
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    const list = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(list)).toBe("!指示会話"));
    await f.press("j", "Enter");
    const second = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q2", parent: "c" }),
    );
    expect(quote(second)).toEqual(["一行目\n二行目"]);
    await f.press("z", "o");
    expect(quote(second)).toEqual(["一行目\n二行目"]);
    await f.press(back);
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    const again = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(again)).toBe("!指示会話"));
    await f.press("k", "Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    const reopened = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    expect(quote(reopened)).toEqual(["一行目\n二行目", "… 残り 2 行 (zo で開く)"]);
  } finally {
    f.close();
  }
});

it("別の件を開いてもカーソルは 1 段目に置かれ、Enter で元の箇所へ移る (前の件のメニューの位置を復元しない)", async () => {
  const first = quotedItem("q1", "最初の指示", "引用");
  const terminal: StockItem = {
    ...stockSeed("t1", "ターミナルの指示", 1),
    quote: { kind: "terminal", mode: "line", text: "出力" },
  };
  const f = await fixture(conversationLines, "conversation", [first, terminal]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await f.press("Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({
        view: "stock-item",
        target: "q1",
        parent: "c",
      }),
    );
    await f.press("2", "Enter");
    expect(f.controller.snapshot().prompt?.initialText).toBe("最初の指示");
    await act(async () => f.controller.closePrompt());
    await f.press(back);
    const list = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(list)).toBe("!指示会話"));
    await f.press("j", "Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({
        view: "stock-item",
        target: "t1",
        parent: "c",
      }),
    );
    await waitFor(() => expect(f.controller.windowPosition("right")?.line).toBe(0));
    await f.press("Enter");
    await waitFor(() =>
      expect(f.controller.snapshot().notice?.message).toBe(
        "ターミナルの出力の引用は、移る先がありません",
      ),
    );
    expect(f.api.cancel).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});

it("ストックの一覧で検索中にヘッダーの「閉じる」を押すと、検索のコマンド行を閉じてから右のウィンドウを閉じる", async () => {
  const f = await fixture();
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    act(() => {
      lineView(stock).focus();
    });
    await f.press("/");
    expect(f.controller.searchingItems("right")).toBe(true);
    await act(async () => {
      fireEvent.click(within(stock).getByRole("button", { name: /閉じる/ }));
    });
    expect({
      searching: f.controller.searchingItems("right"),
      command: f.controller.snapshot().command,
      right: f.controller.right.current,
    }).toEqual({ searching: false, command: null, right: null });
  } finally {
    f.close();
  }
});

it("（US-020）ストックの 1 件の表示で cc / dd を押すか「編集」「削除」を押すと、編集の入力欄が開く / その件が削除されて一覧へ戻る。他のタブや端末で件が送られたときも一覧へ戻る", async () => {
  const item = stockSeed("q1", "直す指示", 0);
  const f = await fixture(conversationLines, "conversation", [item]);
  try {
    f.focus(0, 0);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await f.press("Enter");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-item", target: "q1", parent: "c" }),
    );
    await f.press("c", "c");
    expect(f.controller.snapshot().prompt?.initialText).toBe("直す指示");
    await act(async () => f.controller.closePrompt());
    await f.press("d", "d");
    expect(f.api.cancel).toHaveBeenCalledWith("q1");
    await waitFor(() =>
      expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
    expect(f.controller.snapshot().notice?.message).toBe("指示を削除しました。u で戻せます");
  } finally {
    f.close();
  }

  const sent = await fixture(conversationLines, "conversation", [
    stockSeed("q2", "送られる指示", 0),
  ]);
  try {
    sent.focus(0, 0);
    await sent.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await waitFor(() => expect(cursorText(stock)).toBe("!指示会話"));
    await sent.press("Enter");
    await waitFor(() =>
      expect(sent.controller.right.current).toEqual({
        view: "stock-item",
        target: "q2",
        parent: "c",
      }),
    );
    await sent.update([{ ...stockSeed("q2", "送られる指示", 0), state: "sent" }]);
    await waitFor(() =>
      expect(sent.controller.right.current).toEqual({ view: "stock-list", target: "c" }),
    );
  } finally {
    sent.close();
  }
});

it("（US-021）Space s a で送って質問からスレッドが 1 つできると、右のウィンドウにそのスレッドが開いてフォーカスが移り、Ctrl+h でスレッドの一覧へ戻る", async () => {
  const f = await sendingFixture();
  try {
    f.api.send.mockResolvedValueOnce(created(["q1", "t1"]));
    f.api.threads.mockResolvedValue([newThreads[0]]);
    await f.press(" ", "s", "a");
    expect(await threadRegion("期限の質問")).toBeVisible();
    expect(f.controller.snapshot().active).toBe("right");
    await f.press(back);
    expect(await threadRegion("予約の会話")).toBeVisible();
  } finally {
    f.close();
  }
});

it("（US-021）ストックの一覧の「全部送る」で送って質問からスレッドが 2 つできると、右のウィンドウにスレッドの一覧が開き、今回できたスレッドのうち一覧で一番上の行にカーソルが置かれ、Ctrl+h でストックの一覧へ戻る", async () => {
  const f = await sendingFixture([createdThread("t0", "前の質問")]);
  try {
    f.api.send.mockResolvedValueOnce(created(["q1", "t2"], ["q2", "t1"]));
    f.api.threads.mockResolvedValue([createdThread("t0", "前の質問"), ...newThreads]);
    await f.press(" ", "l");
    const stock = await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await pressOn(f, stock, "全部送る (2 件)", "Enter");
    const list = await threadRegion("予約の会話");
    await waitFor(() =>
      expect(cursorText(list)).toBe("返事待ち 在庫の質問 在庫の質問 回答はまだありません"),
    );
    expect(f.controller.snapshot().active).toBe("right");
    await f.press(back);
    expect(await screen.findByRole("region", { name: "ストック: 予約の会話" })).toBeVisible();
  } finally {
    f.close();
  }
});

it("送って開いたスレッドの一覧を右に開いたまま、また送ってスレッドが 2 つできると、その一覧で今回できたスレッドのうち一番上の行にカーソルを置く", async () => {
  const f = await sendingFixture();
  try {
    f.api.send.mockResolvedValueOnce(created(["q1", "t1"], ["q2", "t2"]));
    f.api.threads.mockResolvedValue(newThreads);
    await f.press(" ", "s", "a");
    const list = () => screen.getByRole("region", { name: "スレッド: 予約の会話" });
    await waitFor(() =>
      expect(cursorText(list())).toBe("返事待ち 在庫の質問 在庫の質問 回答はまだありません"),
    );
    const later = [createdThread("t3", "返金の質問"), createdThread("t4", "配送の質問")];
    f.api.send.mockResolvedValueOnce(created(["q3", "t3"], ["q4", "t4"]));
    f.api.threads.mockResolvedValue([...newThreads, ...later]);
    await f.press(" ", "s", "a");
    await waitFor(() =>
      expect(cursorText(list())).toBe("返事待ち 配送の質問 配送の質問 回答はまだありません"),
    );
  } finally {
    f.close();
  }
});

it("送って開いたスレッドの一覧でカーソルを動かすと、ほかの表示を開いてから一覧を開き直しても、動かした行にカーソルが残る", async () => {
  const f = await sendingFixture();
  try {
    f.api.send.mockResolvedValueOnce(created(["q1", "t1"], ["q2", "t2"]));
    f.api.threads.mockResolvedValue(newThreads);
    await f.press(" ", "s", "a");
    const list = await threadRegion("予約の会話");
    await waitFor(() =>
      expect(cursorText(list)).toBe("返事待ち 在庫の質問 在庫の質問 回答はまだありません"),
    );
    await f.press("j");
    await f.press(" ", "l");
    await f.press(" ", "r");
    expect(cursorText(await threadRegion("予約の会話"))).toBe(
      "返事待ち 期限の質問 期限の質問 回答はまだありません",
    );
  } finally {
    f.close();
  }
});

it("（US-021）スレッドの一覧を開くと、進行中と終了に分かれて新しい順に並び、進行中の 1 件に状況・経過・題名・引用・AI の最新の回答が出て、読んでいない回答があるスレッドには「新しい回答」が付く", async () => {
  const f = await sendingFixture([
    {
      ...createdThread("t1", "期限の質問"),
      lastActivityAt: -120_000,
      latestAnswer: "30 分です",
      unread: true,
    },
    { ...createdThread("t2", "在庫の質問"), runState: "working", lastActivityAt: -5_000 },
    { ...createdThread("t3", "返金の質問"), closedAt: -3_600_000, latestAnswer: "済み" },
  ]);
  try {
    await f.press(" ", "r");
    const list = await threadRegion("予約の会話");
    await waitFor(() =>
      expect(itemTexts(list)).toEqual([
        "進行中 2",
        "作業中 5秒前 在庫の質問 在庫の質問 回答はまだありません",
        "返事待ち ● 新しい回答 2分前 期限の質問 期限の質問 AI 30 分です",
        "終了 1",
        "✓ 返金の質問 1時間前",
      ]),
    );
  } finally {
    f.close();
  }
});

it("（US-021）スレッドの一覧の行で dd を押し、確認で y と答えると、そのスレッドを削除して一覧を読み直す", async () => {
  const removeConversation = vi.fn(async () => ({ deleted: ["t1"] }));
  const f = await sendingFixture([createdThread("t1", "期限の質問")], removeConversation);
  try {
    await f.press(" ", "r");
    const list = await threadRegion("予約の会話");
    await waitFor(() =>
      expect(itemTexts(list).some((text) => text.includes("期限の質問"))).toBe(true),
    );
    await f.press("d", "d");
    expect(screen.getByLabelText("操作の確認")).toHaveTextContent(
      "「スレッド: 期限の質問」を削除しますか? 取り消せません",
    );
    await f.press("n");
    expect(removeConversation).not.toHaveBeenCalled();
    f.api.threads.mockResolvedValue([]);
    await f.press("d", "d", "y");
    await waitFor(() => expect(removeConversation.mock.calls).toEqual([["t1"]]));
    await waitFor(() =>
      expect(itemTexts(list)).toEqual([
        "この会話にスレッドはありません。",
        "質問をストックして送ると、質問ごとにスレッドが始まります。",
      ]),
    );
  } finally {
    f.close();
  }
});

it("応答を待つあいだに右に別の表示を開くとスレッドを開かず、別の表示を開いてから元の表示に戻したときは開く", async () => {
  const f = await sendingFixture();
  try {
    const first = deferred<StockSendResponse>();
    f.api.send.mockReturnValueOnce(first.promise);
    f.api.threads.mockResolvedValue(newThreads);
    await f.press(" ", "s", "q");
    await f.press(" ", "l");
    await act(async () => first.resolve(created(["q1", "t1"])));
    expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" });

    const second = deferred<StockSendResponse>();
    f.api.send.mockReturnValueOnce(second.promise);
    await f.press(" ", "s", "a");
    await f.press(" ", "r");
    await f.press(back);
    await act(async () => second.resolve(created(["q2", "t2"])));
    expect(await threadRegion("在庫の質問")).toBeVisible();
  } finally {
    f.close();
  }
});

it("応答を待つあいだに別の会話へ移るとスレッドを開かず、戻ってから送り直すと開く", async () => {
  const f = await sendingFixture();
  try {
    const first = deferred<StockSendResponse>();
    f.api.send.mockReturnValueOnce(first.promise);
    f.api.threads.mockResolvedValue(newThreads);
    await f.press(" ", "s", "a");
    await act(async () => {
      f.controller.changeScreen("/conversations/d");
      f.workspace.enter({ id: "d", title: "別の会話", cwd: "/tmp/shop" });
    });
    await act(async () => first.resolve(created(["q1", "t1"])));
    expect(f.controller.right.current).toBeNull();

    await act(async () => {
      f.controller.changeScreen("/conversations/c");
      f.workspace.enter({ id: "c", title: "予約の会話", cwd: "/tmp/shop" });
    });
    f.api.send.mockResolvedValueOnce(created(["q2", "t2"]));
    f.focus(0, 0);
    await f.press(" ", "s", "a");
    expect(await threadRegion("在庫の質問")).toBeVisible();
  } finally {
    f.close();
  }
});

it("応答を待つあいだに右のウィンドウから入力欄を開くと右を替えず、主のウィンドウから入力欄を開くと右は開いてフォーカスは入力欄に残る", async () => {
  const f = await sendingFixture();
  try {
    f.api.threads.mockResolvedValue(newThreads);
    await f.press(" ", "l");
    await screen.findByRole("region", { name: "ストック: 予約の会話" });
    const first = deferred<StockSendResponse>();
    f.api.send.mockReturnValueOnce(first.promise);
    await f.press(" ", "s", "a");
    await f.press("c", "c");
    expect(f.controller.snapshot().prompt?.label).toBe("質問");
    await act(async () => first.resolve(created(["q1", "t1"])));
    expect(f.controller.right.current).toEqual({ view: "stock-list", target: "c" });
    expect(f.controller.snapshot().active).toBe("prompt");

    await act(async () => f.controller.closePrompt());
    const second = deferred<StockSendResponse>();
    f.api.send.mockReturnValueOnce(second.promise);
    f.focus(0, 0);
    await f.press(" ", "s", "a");
    await f.press(" ", "q");
    await act(async () => second.resolve(created(["q2", "t2"])));
    expect(await threadRegion("在庫の質問")).toBeVisible();
    expect(f.controller.snapshot().active).toBe("prompt");
  } finally {
    f.close();
  }
});

it.each<[string, (controller: BufferController) => void]>([
  ["コマンド行", (controller) => controller.openCommand()],
  [
    "機能のモーダル",
    (controller) => void controller.openModal({ content: null, receiveKey: () => {} }),
  ],
  ["画像の表示", (controller) => controller.openImageModal(["https://example.test/a.png"], 0)],
  [
    "確認",
    (controller) =>
      controller.confirm("消しますか", { view: "conversation", window: "main", line: 0 }, () => {}),
  ],
  [
    "ワークスペースの選択メニュー",
    (controller) => controller.update({ workspaceMenu: true, workspaceMode: "NORMAL" }),
  ],
])(
  "主のウィンドウから送り、応答を待つあいだに%sを開くと、右にスレッドを開いてフォーカスは主のウィンドウから動かさない",
  async (_place, leave) => {
    const f = await sendingFixture();
    try {
      const sending = deferred<StockSendResponse>();
      f.api.send.mockReturnValueOnce(sending.promise);
      f.api.threads.mockResolvedValue([newThreads[0]]);
      await f.press(" ", "s", "q");
      act(() => leave(f.controller));
      await act(async () => sending.resolve(created(["q1", "t1"])));
      expect(await threadRegion("期限の質問")).toBeVisible();
      expect(f.controller.snapshot().active).toBe("main");
    } finally {
      f.close();
    }
  },
);

it("スレッドが 2 つできたのに一覧を読めなければ、一覧に読み込みの失敗の行を出し、あとで読めてもカーソルを今回のスレッドに置かない", async () => {
  const f = await sendingFixture([createdThread("t0", "前の質問")]);
  try {
    f.api.send.mockResolvedValueOnce(created(["q1", "t1"], ["q2", "t2"]));
    f.api.threads.mockRejectedValue(new Error("スレッドを読み込めませんでした"));
    await f.press(" ", "s", "a");
    const list = await threadRegion("予約の会話");
    await waitFor(() =>
      expect(itemTexts(list)).toEqual([
        "進行中 1",
        "返事待ち 前の質問 前の質問 回答はまだありません",
        "スレッドを読み込めませんでした",
      ]),
    );
    f.api.threads.mockResolvedValue([createdThread("t0", "前の質問"), ...newThreads]);
    await f.reconnect();
    await waitFor(() => expect(itemTexts(list)).toHaveLength(4));
    expect(cursorText(list)).toBe("返事待ち 前の質問 前の質問 回答はまだありません");
  } finally {
    f.close();
  }
});

it("送る前に一覧の読み込みに失敗していても、送ったあとに一覧を読めれば、スレッドが 2 つできたときに今回できたスレッドのうち一番上の行にカーソルを置く", async () => {
  const f = await sendingFixture([createdThread("t0", "前の質問")]);
  try {
    f.api.threads.mockRejectedValue(new Error("スレッドを読み込めませんでした"));
    await f.reconnect();
    f.api.send.mockResolvedValueOnce(created(["q1", "t1"], ["q2", "t2"]));
    f.api.threads.mockResolvedValue([createdThread("t0", "前の質問"), ...newThreads]);
    await f.press(" ", "s", "a");
    const list = await threadRegion("予約の会話");
    await waitFor(() => expect(itemTexts(list)).toHaveLength(4));
    expect(cursorText(list)).toBe("返事待ち 在庫の質問 在庫の質問 回答はまだありません");
  } finally {
    f.close();
  }
});

it("質問 2 件のうち 1 件だけスレッドができると、右のウィンドウにそのスレッドを開き、失敗のメッセージも出す", async () => {
  const f = await sendingFixture();
  try {
    f.api.send.mockResolvedValueOnce({
      instructions: { count: 0, delivery: null },
      questions: [
        { stockId: "q1", ok: true, threadId: "t1" },
        {
          stockId: "q2",
          ok: false,
          error: { code: "fork_failed", message: "分岐に失敗しました" },
        },
      ],
    });
    f.api.threads.mockResolvedValue([newThreads[0]]);
    await f.press(" ", "s", "q");
    expect(await threadRegion("期限の質問")).toBeVisible();
    expect(f.controller.snapshot().notice).toEqual({
      message:
        "質問 1 件はスレッドを始められませんでした。ストックに残しています: 分岐に失敗しました",
      kind: "error",
    });
  } finally {
    f.close();
  }
});

function threadSnapshot(
  id: string,
  title: string,
  {
    closedAt = null,
    runState = "idle",
    draft = null,
    queue = [],
  }: {
    closedAt?: number | null;
    runState?: "idle" | "working" | "waiting_answer" | "waiting_permission";
    draft?: Snapshot["draft"];
    queue?: Snapshot["queue"];
  } = {},
) {
  return {
    conversation: {
      id,
      projectId: "p",
      projectName: "予約管理",
      kind: "thread",
      apiProvider: null,
      agent: "claude",
      parentConversationId: "c",
      title,
      cwd: "/tmp/shop",
      worktree: null,
      runState,
      stopReason: null,
      resetsAt: null,
      lastSeq: 0,
      lastReadSeq: 0,
      lastPosition: null,
      closedAt,
    },
    draft,
    queue,
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  } satisfies Snapshot;
}

async function openThread(
  events: Event[],
  {
    draft = null,
    saved = [],
    closedAt = 100,
    others = [],
    runState = "idle",
    questionText = "abcd",
    images = [],
    queue = [],
    editQueue,
    threadQuote,
    observeOverflow,
  }: {
    draft?: Snapshot["draft"];
    saved?: unknown[];
    closedAt?: number | null;
    runState?: "idle" | "working" | "waiting_answer" | "waiting_permission";
    others?: { id: string; title: string; events: Event[] }[];
    questionText?: string;
    images?: string[];
    queue?: Snapshot["queue"];
    editQueue?: (
      itemId: string,
      body: { text: string; images: string[] },
    ) => Response | Promise<Response>;
    threadQuote?: StockItem["quote"];
    observeOverflow?: ObserveOverflow;
  } = {},
) {
  const title = "期限についての質問";
  const threads = [{ id: "thread", title, events }, ...others];
  const snapshot = (id: string, title: string) =>
    threadSnapshot(id, title, { closedAt, runState, draft, queue });
  const stopped: string[] = [];
  const sent: unknown[] = [];
  const conversations = createConversationApi(async (path, init) => {
    if (path === "/api/conversations/thread/stop" && init?.method === "POST") {
      stopped.push("thread");
      return Response.json({ runState: "stopped" }, { status: 202 });
    }
    if (path === "/api/conversations/thread/messages" && init?.method === "POST") {
      sent.push(JSON.parse(init.body as string));
      return Response.json({ result: "delivered", queueItem: null }, { status: 202 });
    }
    if (path === "/api/conversations/thread/draft" && init?.method === "PUT") {
      const body = JSON.parse(init.body as string) as { text: string; images: string[] };
      saved.push(body);
      return Response.json({
        applied: true,
        draft: { text: body.text, images: body.images, updatedAt: 2, updatedBy: "test" },
      });
    }
    if (
      typeof path === "string" &&
      path.startsWith("/api/conversations/thread/queue/") &&
      init?.method === "PATCH"
    ) {
      const itemId = decodeURIComponent(path.slice("/api/conversations/thread/queue/".length));
      const body = JSON.parse(init.body as string) as { text: string; images: string[] };
      return editQueue ? editQueue(itemId, body) : Response.json({});
    }
    const completion = completionRoutes("thread", path);
    if (completion) return completion;
    for (const thread of threads) {
      if (path === `/api/conversations/${thread.id}`)
        return Response.json(snapshot(thread.id, thread.title));
      if (typeof path === "string" && path.startsWith(`/api/conversations/${thread.id}/events?`))
        return Response.json({
          events: thread.events,
          lastSeq: thread.events.length,
          hasMore: false,
        });
    }
    return new Response(null, { status: 404 });
  });
  const question = stockSeed("question", "abcd", 0);
  const f = await fixture(
    conversationLines,
    "conversation",
    [
      {
        ...question,
        text: questionText,
        images,
        kind: "question",
        state: "sent",
        sentAt: 1,
        thread: { id: "thread", title, runState: "idle", closed: closedAt !== null },
      },
    ],
    conversations,
    others.length || threadQuote
      ? threads.map((thread) => ({
          id: thread.id,
          title: thread.title,
          stockId: question.id,
          quote: threadQuote ?? question.quote,
          runState: "idle",
          closedAt,
          lastActivityAt: null,
          latestAnswer: null,
          unread: false,
        }))
      : [],
    undefined,
    observeOverflow,
  );
  try {
    await waitFor(() =>
      expect(
        within(f.main).getByText(closedAt === null ? "»" : "✓", { exact: true }),
      ).toBeVisible(),
    );
    f.focus(0, 0);
    await f.press("Enter");
    return {
      f,
      stopped,
      sent,
      thread: await screen.findByRole("region", { name: `スレッド: ${title}` }),
    };
  } catch (error) {
    f.close();
    throw error;
  }
}

const answerEvents: Event[] = [
  {
    seq: 1,
    createdAt: 0,
    type: "user_message",
    payload: { text: "次の箇所について質問です。\n\n> abcd\n\nabcd", images: [], origin: "stock" },
  },
  {
    seq: 2,
    createdAt: 0,
    type: "assistant_text",
    payload: { text: "期限は 30 分", parent_tool_use_id: null },
  },
];

it.each([
  {
    state: "返事待ち",
    options: { closedAt: null, runState: "idle" },
    head: "返事待ちabcd元の会話: 予約の会話1元の箇所へabcd",
    buttons: ["1元の箇所へ", "i返信する", "2確定事項をまとめて終える", "3閉じるだけ"],
  },
  {
    state: "作業中",
    options: { closedAt: null, runState: "working" },
    head: "作業中abcd元の会話: 予約の会話1元の箇所へabcd",
    buttons: ["1元の箇所へ", "i返信する", "2閉じるだけ", "3AI を止める"],
  },
  {
    state: "終了",
    options: { closedAt: 100, runState: "idle" },
    head: "✓終了0秒前abcd元の会話: 予約の会話1元の箇所へabcd",
    buttons: ["1元の箇所へ", "i再開する"],
  },
] as const)(
  "（US-021）PC で $state のスレッドを開くと、会話の行の上に状況・質問・元の会話の引用が、下に操作のボタンが、会話の行のスクロールの外に出る",
  async ({ options, head, buttons }) => {
    const { f, thread } = await openThread(answerEvents, options);
    try {
      const heading = await within(thread).findByRole("region", { name: "スレッドの見出し" });
      expect(heading.textContent).toBe(head);
      const pressable = within(thread)
        .getAllByRole("button")
        .filter((button) => button.querySelector("[aria-hidden]"));
      expect(pressable.map((button) => button.textContent)).toEqual(buttons);
      const scroller = thread.querySelector(".cm-scroller")!;
      expect([heading, ...pressable].map((element) => scroller.contains(element))).toEqual(
        Array.from({ length: buttons.length + 1 }, () => false),
      );
      await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    } finally {
      f.close();
    }
  },
);

it("（US-024）PC のスレッドの見出しには「会話の設定」のボタンも送り先の名前も出ず、Normal の Space , を押すと会話の設定のダイアログが開く", async () => {
  const { f, thread } = await openThread(answerEvents);
  try {
    const heading = within(thread).getByRole("heading", { name: "スレッド: 期限についての質問" });
    const shown = {
      header: heading.parentElement?.textContent,
      settingsButton: within(thread).queryByRole("button", { name: "会話の設定" }),
    };
    act(() => lineView(thread).focus());
    await f.press(" ", ",");
    const dialog = await screen.findByRole("dialog", { name: "会話の設定" });

    expect({ shown, dialog: dialog.getAttribute("aria-label") }).toEqual({
      shown: { header: "スレッド: 期限についての質問", settingsButton: null },
      dialog: "会話の設定",
    });
  } finally {
    f.close();
  }
});

function overflowSwitch(initial: boolean) {
  let overflowing = initial;
  const reports = new Set<(overflowing: boolean) => void>();
  const observe: ObserveOverflow = (_element, report) => {
    reports.add(report);
    report(overflowing);
    return () => reports.delete(report);
  };
  return {
    observe,
    set(value: boolean) {
      overflowing = value;
      act(() => reports.forEach((report) => report(value)));
    },
  };
}
const longQuestion = "あ".repeat(70);
const longOpening: Event[] = [
  {
    ...answerEvents[0],
    payload: {
      text: `次の箇所について質問です。\n\n> abcd\n\n${longQuestion}`,
      images: [],
      origin: "stock",
    },
  } as Event,
  answerEvents[1],
];

it("PC のスレッドの表示で、ウィンドウの幅が変わって質問の本文が見出しに収まらなくなると、最初の発言を会話の行に並べ、会話の行のカーソルは同じ発言の行に残る", async () => {
  const overflow = overflowSwitch(false);
  const { f, thread } = await openThread(longOpening, {
    closedAt: null,
    questionText: longQuestion,
    observeOverflow: overflow.observe,
  });
  try {
    await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    act(() => f.controller.place("right", 0, 1));

    overflow.set(true);

    await waitFor(() => {
      const { state } = lineView(thread);
      expect({
        lines: state.doc.lines,
        cursor: state.doc.lineAt(state.selection.main.head).text,
      }).toEqual({ lines: 6, cursor: "期限は 30 分" });
    });
  } finally {
    f.close();
  }
});

it("（US-021）PC のスレッドの表示で、「元の箇所へ」は番号を押して Enter で、操作のボタンはクリックで押せる", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    await within(thread).findByRole("button", { name: "閉じるだけ" });
    await pressThreadButton(f, thread, "元の箇所へ");
    await waitFor(() => expect(f.controller.snapshot().active).toBe("main"));
    expect(f.controller.windowPosition("main")?.line).toBe(0);
    await act(async () => {
      fireEvent.click(within(thread).getByRole("button", { name: "閉じるだけ" }));
    });
    await waitFor(() => expect(f.api.close).toHaveBeenCalledWith("thread"));
    expect(f.controller.snapshot().active).toBe("right");
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示の番号は、「元の箇所へ」を 1、会話の行のメニューの行を 2 から、下の操作のボタンをその続きから振り、判断待ちでは「確定事項をまとめて終える」の代わりに「AI を止める」を出す", async () => {
  const { f, thread } = await openThread(
    [
      answerEvents[0],
      {
        type: "question",
        payload: {
          request_id: "q2",
          questions: [
            {
              question: "期限はどうしますか?",
              header: "期限",
              multi_select: false,
              options: [
                { label: "30 分", description: "" },
                { label: "1 時間", description: "" },
              ],
            },
          ],
        },
        seq: 2,
        createdAt: 0,
      } as Event,
    ],
    { closedAt: null, runState: "waiting_answer" },
  );
  try {
    const closeOnly = await within(thread).findByRole("button", { name: "閉じるだけ" });
    const numbers = within(thread)
      .getAllByRole("button")
      .filter((button) => button.querySelector("[aria-hidden]"))
      .map((button) => button.textContent);
    const inner = lineView(thread)
      .state.doc.toString()
      .split("\n")
      .flatMap((line) => /^\d+/.exec(line) ?? []);
    act(() => lineView(thread).focus());
    await f.press("6", "Enter");
    await waitFor(() => expect(f.api.close).toHaveBeenCalledWith("thread"));
    expect({ numbers, inner, closeOnly: closeOnly.textContent }).toEqual({
      numbers: ["1元の箇所へ", "i返信する", "6閉じるだけ", "7AI を止める"],
      inner: ["2", "3", "4", "5"],
      closeOnly: "6閉じるだけ",
    });
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示で、許可の確認を待つあいだも、下の操作のボタンは「返信する」「閉じるだけ」「AI を止める」にする", async () => {
  const { f, thread } = await openThread(
    [
      answerEvents[0],
      {
        type: "permission_request",
        payload: { request_id: "p", tool_name: "Bash", input: { command: "rm a.txt" } },
        seq: 2,
        createdAt: 0,
      } as Event,
    ],
    { closedAt: null, runState: "waiting_permission" },
  );
  try {
    await within(thread).findByRole("button", { name: "閉じるだけ" });
    const heading = within(thread).getByRole("region", { name: "スレッドの見出し" });
    const labels = within(thread)
      .getAllByRole("button")
      .filter((button) => button.querySelector("[aria-hidden]") && !heading.contains(button))
      .map((button) => button.lastChild?.textContent);
    expect(labels).toEqual(["返信する", "閉じるだけ", "AI を止める"]);
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示で、ターミナルの引用には「元の箇所へ」を出さず、下の操作のボタンを 1 から振る", async () => {
  const { f, thread } = await openThread(answerEvents, {
    closedAt: null,
    threadQuote: { kind: "terminal", mode: "line", text: "abcd" },
  });
  try {
    await within(thread).findByRole("button", { name: "閉じるだけ" });
    const numbers = within(thread)
      .getAllByRole("button")
      .filter((button) => button.querySelector("[aria-hidden]"))
      .map((button) => button.textContent);
    act(() => lineView(thread).focus());
    await f.press("2", "Enter");
    await waitFor(() => expect(f.api.close).toHaveBeenCalledWith("thread"));
    expect(numbers).toEqual(["i返信する", "1確定事項をまとめて終える", "2閉じるだけ"]);
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示で、ボタンの動作が終わるまでは、もう一度クリックしても動作を始めず、右のウィンドウへも移らない", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    let finish = () => {};
    f.api.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: "thread", closedAt: 100 });
        }),
    );
    const closeOnly = await within(thread).findByRole("button", { name: "閉じるだけ" });
    await act(async () => {
      fireEvent.click(closeOnly);
    });
    f.focus(0, 0);
    await act(async () => {
      fireEvent.click(closeOnly);
    });
    const state = { calls: f.api.close.mock.calls.length, active: f.controller.snapshot().active };
    await act(async () => finish());
    expect(state).toEqual({ calls: 1, active: "main" });
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示の案内は、一覧の上に開くと Ctrl+h で一覧へ戻ることも出し、ほかの表示の上に開くと番号の押し方だけを出す", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    const hint = (region: HTMLElement) =>
      within(region).getByText(/^番号を押して Enter で実行します。/).textContent;
    await within(thread).findByRole("button", { name: "閉じるだけ" });
    const overList = hint(thread);
    await f.press(" ", "l");
    await screen.findByRole("region", { name: "ストック: 予約の会話" });
    act(() => f.controller.openRight({ view: "thread", target: "thread", parent: "c" }));
    const reopened = await screen.findByRole("region", { name: "スレッド: 期限についての質問" });
    await within(reopened).findByRole("button", { name: "閉じるだけ" });
    expect({ overList, overStock: hint(reopened) }).toEqual({
      overList: "番号を押して Enter で実行します。Ctrl+h で一覧へ戻ります。",
      overStock: "番号を押して Enter で実行します。",
    });
  } finally {
    f.close();
  }
});

it("PC のスレッドの表示で、番号を押して Enter で操作のボタンを押しても、会話の行のカーソルは動かない", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    const before = f.controller.windowPosition("right");
    await pressThreadButton(f, thread, "閉じるだけ");
    await waitFor(() => expect(f.api.close).toHaveBeenCalledWith("thread"));
    expect(f.controller.windowPosition("right")).toEqual(before);
  } finally {
    f.close();
  }
});

it("（US-014）右に開いたスレッドでもツールの結果の画像を並びに出す", async () => {
  const { f, thread } = await openThread([
    {
      seq: 1,
      createdAt: 0,
      type: "tool_use",
      payload: { tool_use_id: "t", name: "take_screenshot", input: {}, parent_tool_use_id: null },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "tool_result",
      payload: {
        tool_use_id: "t",
        is_error: false,
        content: "Took a screenshot.",
        truncated: false,
        bytes: 18,
        images: [{ id: "01J0000000000000000000000A", media_type: "image/png" }],
      },
    },
  ]);
  try {
    await within(thread).findByText("▸ ツールの実行を表示 (1 件)", { exact: false });
    await pressOn(f, thread, "▸ ツールの実行を表示 (1 件)", "Enter");
    await within(thread).findByText("▸ 結果を表示 (1 行・画像 1 件)", { exact: false });
    expect(within(thread).queryByRole("img", { name: "画像 1 / 1" })).toBeNull();
    await pressOn(f, thread, "  ▸ 結果を表示 (1 行・画像 1 件)", "Enter");
    expect(await within(thread).findByRole("img", { name: "画像 1 / 1" })).toHaveAttribute(
      "src",
      "/api/conversations/thread/images/01J0000000000000000000000A",
    );
  } finally {
    f.close();
  }
});

async function pressOn(
  f: Awaited<ReturnType<typeof fixture>>,
  region: HTMLElement,
  text: string,
  key: string,
) {
  const view = lineView(region);
  const line = Array.from({ length: view.state.doc.lines }, (_, index) =>
    view.state.doc.line(index + 1),
  ).find((line) => line.text === text || line.text.split("  ")[1] === text);
  expect(line).toBeDefined();
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: line!.from } });
  });
  await f.press(key);
}
async function pressThreadButton(
  f: Awaited<ReturnType<typeof fixture>>,
  region: HTMLElement,
  label: string,
) {
  const button = within(region).getByRole("button", { name: label });
  const number = button.querySelector("[aria-hidden]")!.textContent!;
  act(() => lineView(region).focus());
  await f.press(...number.split(""), "Enter");
}
function toolLines(region: HTMLElement) {
  const lines = lineView(region).state.doc.toString().split("\n");
  const from = lines.findIndex((line) => /^[▸▾] ツールの実行/.test(line));
  const end = lines.findIndex(
    (line, index) => index > from + 1 && !line.startsWith(" ") && !line.startsWith("●"),
  );
  return lines.slice(from, end < 0 ? undefined : end);
}

it("（US-014）右に開いたストックのスレッドで、要約の行の Enter で結果を開閉でき、つなぎ直しでは開いたまま残り、閉じて開き直すと畳まれる", async () => {
  const { f, thread } = await openThread([
    {
      seq: 1,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "t",
        name: "Bash",
        input: { command: "ls" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "tool_result",
      payload: {
        tool_use_id: "t",
        is_error: false,
        content: "a.ts\n\nb.ts",
        truncated: false,
        bytes: 0,
      },
    },
  ]);
  const opened = [
    "▾ ツールの実行を隠す (1 件)",
    "● Bash(ls)",
    "  ▾ 結果を隠す (2 行)",
    "  ⎿  a.ts",
    "     b.ts",
  ];
  try {
    await within(thread).findByText("▸ ツールの実行を表示 (1 件)", { exact: false });
    expect(toolLines(thread)).toEqual(["▸ ツールの実行を表示 (1 件)"]);
    await pressOn(f, thread, "▸ ツールの実行を表示 (1 件)", "Enter");
    await waitFor(() =>
      expect(toolLines(thread)).toEqual([
        "▾ ツールの実行を隠す (1 件)",
        "● Bash(ls)",
        "  ▸ 結果を表示 (2 行)",
      ]),
    );
    await pressOn(f, thread, "  ▸ 結果を表示 (2 行)", "Enter");
    await waitFor(() => expect(toolLines(thread)).toEqual(opened));
    await f.reconnect();
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(toolLines(thread)).toEqual(opened);
    await pressOn(f, thread, "▾ ツールの実行を隠す (1 件)", "Enter");
    await waitFor(() => expect(toolLines(thread)).toEqual(["▸ ツールの実行を表示 (1 件)"]));
    await pressOn(f, thread, "▸ ツールの実行を表示 (1 件)", "Enter");
    await waitFor(() => expect(toolLines(thread)).toEqual(opened));
    await f.press("q");
    await waitFor(() => expect(screen.queryByRole("region", { name: /^スレッド:/ })).toBeNull());
    f.focus(0, 0);
    await f.press("Enter");
    const reopened = await screen.findByRole("region", { name: /^スレッド:/ });
    await within(reopened).findByText("▸ ツールの実行を表示 (1 件)", { exact: false });
    expect(toolLines(reopened)).toEqual(["▸ ツールの実行を表示 (1 件)"]);
    await pressOn(f, reopened, "▸ ツールの実行を表示 (1 件)", "Enter");
    await waitFor(() =>
      expect(toolLines(reopened)).toEqual([
        "▾ ツールの実行を隠す (1 件)",
        "● Bash(ls)",
        "  ▸ 結果を表示 (2 行)",
      ]),
    );
    await pressOn(f, reopened, "  ▸ 結果を表示 (2 行)", "Enter");
    await waitFor(() => expect(toolLines(reopened)).toEqual(opened));
  } finally {
    f.close();
  }
});

it("右に開いたストックのスレッドで結果を開いたまま確定事項の案を読み込んでも、結果は開いたまま残る", async () => {
  const { f, thread } = await openThread(
    [
      {
        seq: 1,
        createdAt: 0,
        type: "tool_use",
        payload: {
          tool_use_id: "t",
          name: "Bash",
          input: { command: "ls" },
          parent_tool_use_id: null,
        },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "tool_result",
        payload: { tool_use_id: "t", is_error: false, content: "a.ts", truncated: false, bytes: 0 },
      },
      {
        seq: 3,
        createdAt: 0,
        type: "user_message",
        payload: { text: "まとめて", images: [], origin: "finish_proposal" },
      },
      {
        seq: 4,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "期限は 30 分", parent_tool_use_id: null },
      },
      {
        seq: 5,
        createdAt: 0,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 0,
          permission_denials: 0,
        },
      },
    ],
    { closedAt: null },
  );
  try {
    await openBashResult(f, thread);
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    expect(
      await screen.findByText("記録 3 の確定事項の案「期限は 30 分」を開きますか?", {
        exact: false,
      }),
    ).toBeVisible();
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(toolLines(thread)).toEqual(openedBash);
  } finally {
    f.close();
  }
});

const proposalEvents: Event[] = [
  {
    seq: 1,
    createdAt: 0,
    type: "user_message",
    payload: { text: "まとめて", images: [], origin: "finish_proposal" },
  },
  {
    seq: 2,
    createdAt: 0,
    type: "assistant_text",
    payload: { text: "期限は 30 分", parent_tool_use_id: null },
  },
  {
    seq: 3,
    createdAt: 0,
    type: "turn_end",
    payload: {
      subtype: "success",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      duration_ms: 0,
      permission_denials: 0,
    },
  },
];

it("確定事項を指示としてストックに入れてスレッドを終えると、メッセージは出さない", async () => {
  const { f, thread } = await openThread(proposalEvents, { closedAt: null });
  try {
    await waitFor(() =>
      expect(
        within(thread).getByRole("button", { name: "確定事項をまとめて終える" }),
      ).toBeVisible(),
    );
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    await waitFor(() =>
      expect(f.controller.snapshot().confirmation?.text).toContain("確定事項の案「期限は 30 分」"),
    );
    act(() => {
      f.controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    });
    await waitFor(() => expect(f.controller.snapshot().prompt?.label).toBe("確定事項"));
    await act(async () => {
      await f.controller.submitPrompt("期限は 30 分");
    });
    await waitFor(() => expect(f.api.finish).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(f.controller.snapshot().notice).toBeNull();
  } finally {
    f.close();
  }
});

it("（US-046・US-082）スレッドの返信の入力欄では / と @ で候補のウィンドウが出て、「確定事項」の入力欄では出ない", async () => {
  const { f, thread } = await openThread(proposalEvents, { closedAt: null });
  try {
    await f.press("i");
    const reply = await promptView("返信");
    write(reply, "/");
    await waitFor(() => expect(completionRows()).toEqual(skillRows));
    write(reply, "@");
    await waitFor(() => expect(completionRows()).toEqual(fileRows));
    write(reply, "");
    await f.press("Escape", "Escape");
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    await waitFor(() => expect(f.controller.snapshot().confirmation).not.toBeNull());
    act(() => {
      f.controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    });
    const finish = await promptView("確定事項");
    write(finish, "/");
    const afterSlash = completionRows();
    write(finish, "@");
    await act(async () => {});
    expect({ afterSlash, afterAt: completionRows() }).toEqual({ afterSlash: null, afterAt: null });
  } finally {
    f.close();
  }
});

it("右のウィンドウで開いたスレッドの返信の入力欄は、右のウィンドウを閉じると閉じる", async () => {
  const { f } = await openThread(proposalEvents, { closedAt: null });
  try {
    await f.press("i");
    await promptView("返信");
    act(() => f.controller.closeRight());
    expect({
      prompt: f.controller.snapshot().prompt,
      textbox: screen.queryByRole("textbox", { name: "返信" }),
    }).toEqual({ prompt: null, textbox: null });
  } finally {
    f.close();
  }
});

it("右のウィンドウで開いたスレッドの返信の入力欄で預けた指示を直す状態に移ると、右のウィンドウを閉じても閉じずに主のウィンドウの下へ移る", async () => {
  const { f } = await openThread(proposalEvents, {
    closedAt: null,
    queue: [
      {
        id: "queued",
        text: "預けた本文",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
    ],
  });
  try {
    await f.press("i");
    const reply = await promptView("返信");
    act(() => {
      fireEvent.keyDown(reply.contentDOM, { key: "ArrowUp" });
    });
    await promptView("預けた指示を直す (1 / 1 件目)");
    act(() => f.controller.closeRight());
    const frame = screen
      .getByRole("textbox", { name: "預けた指示を直す (1 / 1 件目)" })
      .closest(".cm-editor")!.parentElement!.parentElement!;
    expect({
      label: f.controller.snapshot().prompt?.label,
      text: frame.querySelector(".cm-content")?.textContent ?? frame.textContent,
      inMain: document.querySelector("[data-main-window]")!.parentElement!.contains(frame),
      right: screen.queryByRole("separator", { name: "右のウィンドウの幅" }),
    }).toEqual({
      label: "預けた指示を直す (1 / 1 件目)",
      text: "預けた本文",
      inMain: true,
      right: null,
    });
  } finally {
    f.close();
  }
});

it("右のウィンドウで預けた指示を直している入力欄は、右のウィンドウを閉じずに別の表示へ替えると閉じる", async () => {
  const { f } = await openThread(proposalEvents, {
    closedAt: null,
    queue: [
      {
        id: "queued",
        text: "預けた本文",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
    ],
  });
  try {
    await f.press("i");
    const reply = await promptView("返信");
    act(() => {
      fireEvent.keyDown(reply.contentDOM, { key: "ArrowUp" });
    });
    await promptView("預けた指示を直す (1 / 1 件目)");
    act(() => f.controller.openRight({ view: "stock-list", target: "c" }, { focus: false }));
    expect({
      stock: screen
        .getByRole("region", { name: "ストック: 予約の会話" })
        .getAttribute("aria-label"),
      prompt: f.controller.snapshot().prompt,
      textbox: screen.queryByRole("textbox", { name: "預けた指示を直す (1 / 1 件目)" }),
    }).toEqual({
      stock: "ストック: 予約の会話",
      prompt: null,
      textbox: null,
    });
  } finally {
    f.close();
  }
});

describe("右のウィンドウを閉じて主のウィンドウの下に移した「預けた指示を直す」入力欄", () => {
  const queued: Snapshot["queue"][number] = {
    id: "queued",
    text: "預けた本文",
    images: [],
    position: 1,
    stockItemId: null,
    clientId: null,
    createdAt: 0,
  };
  async function queueEditInMain(
    events: Event[],
    queue: Snapshot["queue"],
    editQueue?: (
      itemId: string,
      body: { text: string; images: string[] },
    ) => Response | Promise<Response>,
  ) {
    const { f } = await openThread(events, {
      closedAt: null,
      draft: { text: "書きかけ", images: [], updatedAt: 1, updatedBy: "other" },
      queue,
      editQueue,
    });
    await f.press("i");
    const reply = await promptView("返信");
    act(() => {
      fireEvent.keyDown(reply.contentDOM, { key: "ArrowUp" });
    });
    const editing = await promptView("預けた指示を直す (1 / 1 件目)");
    write(editing, "直した本文");
    act(() => f.controller.closeRight());
    expect(f.controller.snapshot().prompt?.label).toBe("預けた指示を直す (1 / 1 件目)");
    return f;
  }
  const savedFailure = () =>
    Response.json(
      { error: { code: "internal", message: "保存できませんでした" } },
      { status: 500 },
    );

  it.each([
    {
      notice: "この指示はもう届いていました。直した内容を書きかけの後ろに足しました",
      deliver: true,
    },
    {
      notice: "この指示は取り消されました。直した内容を書きかけに戻しました",
      deliver: false,
    },
  ])(
    "直しているあいだに別の端末がその指示を届けるか取り消すと、書きかけに戻り、届いたこと・取り消されたことを案内する",
    async ({ notice, deliver }) => {
      const events: Event[] = [];
      const queue: Snapshot["queue"] = [queued];
      const f = await queueEditInMain(events, queue);
      try {
        queue.length = 0;
        if (deliver) {
          const event: Event = {
            seq: 1,
            createdAt: 1,
            type: "user_message",
            payload: {
              text: "直した本文",
              images: [],
              origin: "developer",
              queued_ids: ["queued"],
            },
          };
          events.push(event);
          await f.deliver({
            topic: "conversation:thread",
            seq: 1,
            type: "event",
            payload: { ...event, conversation_id: "thread", created_at: 1, sdk_uuid: null },
          });
        }
        await f.deliver({
          topic: "conversation:thread",
          seq: 1,
          type: "changed",
          payload: { parts: ["queue"] },
        });
        await waitFor(() =>
          expect({
            label: f.controller.snapshot().prompt?.label,
            text: f.controller.promptText(),
            notice: f.controller.snapshot().notice,
          }).toEqual({
            label: "返信",
            text: "書きかけ\n\n直した本文",
            notice: { message: notice, kind: "info" },
          }),
        );
      } finally {
        f.close();
      }
    },
  );

  it("Esc で閉じたあとに保存に失敗すると、入力欄を主のウィンドウの下に開き直して理由を出す", async () => {
    const events: Event[] = [];
    const queue: Snapshot["queue"] = [queued];
    const f = await queueEditInMain(events, queue, savedFailure);
    try {
      expect(f.controller.promptText()).toBe("直した本文");
      act(() => f.controller.closePrompt());
      await waitFor(() =>
        expect({
          label: f.controller.snapshot().prompt?.label,
          text: f.controller.promptText(),
          notice: f.controller.snapshot().notice,
          inMain: document
            .querySelector("[data-main-window]")!
            .parentElement!.contains(
              screen.getByRole("textbox", { name: "預けた指示を直す (1 / 1 件目)" }),
            ),
          right: screen.queryByRole("separator", { name: "右のウィンドウの幅" }),
        }).toEqual({
          label: "預けた指示を直す (1 / 1 件目)",
          text: "直した本文",
          notice: { message: "保存できませんでした", kind: "error" },
          inMain: true,
          right: null,
        }),
      );
    } finally {
      f.close();
    }
  });

  it("Esc で閉じたあとに保存が通ると、スレッドの配信の購読をやめる", async () => {
    const events: Event[] = [];
    const queue: Snapshot["queue"] = [queued];
    const f = await queueEditInMain(events, queue);
    try {
      expect(f.threadSubscribers()).toBe(1);
      act(() => f.controller.closePrompt());
      await waitFor(() => expect(f.threadSubscribers()).toBe(0));
      expect(f.controller.snapshot().prompt).toBeNull();
    } finally {
      f.close();
    }
  });

  it("会話の画面を離れて保存に失敗したときは、入力欄を開き直さない", async () => {
    const events: Event[] = [];
    const queue: Snapshot["queue"] = [queued];
    const f = await queueEditInMain(events, queue, savedFailure);
    try {
      act(() => {
        f.controller.changeScreen("/conversations/other");
      });
      await waitFor(() =>
        expect(f.controller.snapshot().notice).toEqual({
          message: "保存できませんでした",
          kind: "error",
        }),
      );
      expect({
        prompt: f.controller.snapshot().prompt,
        textbox: screen.queryByRole("textbox", { name: "預けた指示を直す (1 / 1 件目)" }),
      }).toEqual({ prompt: null, textbox: null });
    } finally {
      f.close();
    }
  });
});

it("右のウィンドウで開いた確定事項の入力欄は、右のウィンドウを閉じると閉じる", async () => {
  const { f, thread } = await openThread(proposalEvents, { closedAt: null });
  try {
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    await waitFor(() => expect(f.controller.snapshot().confirmation).not.toBeNull());
    act(() => {
      f.controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    });
    await promptView("確定事項");
    act(() => f.controller.closeRight());
    expect({
      prompt: f.controller.snapshot().prompt,
      textbox: screen.queryByRole("textbox", { name: "確定事項" }),
    }).toEqual({ prompt: null, textbox: null });
  } finally {
    f.close();
  }
});

it("確定事項の案を頼んで主のウィンドウへ移ると、案が届いたことを、そのスレッドを開き先にしたこのタブだけの通知で知らせる", async () => {
  const events: Event[] = [];
  const { f, thread } = await openThread(events, { closedAt: null });
  const notifyTab = vi.fn();
  f.controller.options.notifyTab = notifyTab;
  let accept!: (sequence: number) => void;
  f.api.propose.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        accept = resolve;
      }),
  );
  try {
    await waitFor(() =>
      expect(
        within(thread).getByRole("button", { name: "確定事項をまとめて終える" }),
      ).toBeVisible(),
    );
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    f.focus(0, 0);
    events.push(
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "まとめて", images: [], origin: "finish_proposal" },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "期限は 30 分", parent_tool_use_id: null },
      },
      {
        seq: 3,
        createdAt: 0,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 0,
          permission_denials: 0,
        },
      },
    );
    await act(async () => accept(1));
    await waitFor(() => expect(notifyTab).toHaveBeenCalled());
    expect(notifyTab.mock.calls).toEqual([
      [
        "proposal",
        {
          title: "スレッド: 期限についての質問",
          body: "確定事項の案が届きました。スレッドの「確定事項をまとめて終える」から開けます",
          level: "info",
          url: "/conversations/c?thread=thread",
        },
      ],
    ]);
  } finally {
    f.close();
  }
});

it("右のウィンドウのストックの一覧は、操作中の会話が変わるとその会話のストックの一覧に切り替わる", async () => {
  const f = await fixture(conversationLines, "conversation", [], undefined, undefined, (id) =>
    id === "other" ? { id, title: "別の会話" } : undefined,
  );
  try {
    await f.press(" ", "l");
    await screen.findByRole("region", { name: "ストック: 予約の会話" });
    await act(async () => {
      f.controller.changeScreen("/conversations/other");
      f.controller.update({});
    });
    expect(await screen.findByRole("region", { name: "ストック: 別の会話" })).toBeVisible();
    expect(f.controller.right.current).toEqual({ view: "stock-list", target: "other" });
  } finally {
    f.close();
  }
});

const bashEvents: Event[] = [
  {
    seq: 1,
    createdAt: 0,
    type: "tool_use",
    payload: { tool_use_id: "t", name: "Bash", input: { command: "ls" }, parent_tool_use_id: null },
  },
  {
    seq: 2,
    createdAt: 0,
    type: "tool_result",
    payload: { tool_use_id: "t", is_error: false, content: "a.ts", truncated: false, bytes: 0 },
  },
];
const foldedBash = ["▸ ツールの実行を表示 (1 件)"];
const collapsedBash = ["▾ ツールの実行を隠す (1 件)", "● Bash(ls)", "  ▸ 結果を表示 (1 行)"];
const openedBash = [
  "▾ ツールの実行を隠す (1 件)",
  "● Bash(ls)",
  "  ▾ 結果を隠す (1 行)",
  "  ⎿  a.ts",
];
const firstThread = { name: "スレッド: 期限についての質問" };
async function openBashResult(f: Awaited<ReturnType<typeof fixture>>, region: HTMLElement) {
  await within(region).findByText("▸ ツールの実行を表示 (1 件)", { exact: false });
  await pressOn(f, region, "▸ ツールの実行を表示 (1 件)", "Enter");
  await within(region).findByText("● Bash(ls)", { exact: false });
  await pressOn(f, region, "  ▸ 結果を表示 (1 行)", "Enter");
  await waitFor(() => expect(toolLines(region)).toEqual(openedBash));
}
async function shownBash(name: string) {
  const region = await screen.findByRole("region", { name });
  await within(region).findByText("ツールの実行を", { exact: false });
  return toolLines(region);
}
async function reopenedBash(f: Awaited<ReturnType<typeof fixture>>, name: string) {
  expect(await shownBash(name)).toEqual(foldedBash);
  const region = await screen.findByRole("region", { name });
  await pressOn(f, region, "▸ ツールの実行を表示 (1 件)", "Enter");
  await within(region).findByText("● Bash(ls)", { exact: false });
  return toolLines(region);
}
const nextFrame = () =>
  act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

it("右に開いたストックのスレッドで結果を開き、スレッドの一覧から別のスレッドに替えて開き直すと、結果は畳まれている", async () => {
  const { f, thread } = await openThread(bashEvents, {
    others: [{ id: "other", title: "別の質問", events: [] }],
  });
  try {
    await openBashResult(f, thread);
    await f.press(" ", "r");
    const list = await screen.findByRole("region", { name: "スレッド: 予約の会話" });
    await within(list).findByText("別の質問", { exact: true });
    expect(list.querySelectorAll(".cm-editor")).toHaveLength(0);
    await pressOn(f, list, "✓ 別の質問 0秒前", "Enter");
    expect(await screen.findByRole("region", { name: "スレッド: 別の質問" })).toBeVisible();
    await f.press(" ", "r");
    const again = await screen.findByRole("region", { name: "スレッド: 予約の会話" });
    await within(again).findByText("期限についての質問", { exact: true });
    await pressOn(f, again, "✓ 期限についての質問 0秒前", "Enter");
    expect(await reopenedBash(f, firstThread.name)).toEqual(collapsedBash);
  } finally {
    f.close();
  }
});

it("右に開いたストックのスレッドで結果を開き、URL の指定と同じく別のスレッドへ直接替えてから開き直すと、結果は畳まれている", async () => {
  const { f, thread } = await openThread(bashEvents, {
    others: [{ id: "other", title: "別の質問", events: [] }],
  });
  try {
    await openBashResult(f, thread);
    await act(async () => f.controller.openRight({ view: "thread", target: "other", parent: "c" }));
    expect(await screen.findByRole("region", { name: "スレッド: 別の質問" })).toBeVisible();
    await act(async () =>
      f.controller.openRight({ view: "thread", target: "thread", parent: "c" }),
    );
    expect(await reopenedBash(f, firstThread.name)).toEqual(collapsedBash);
  } finally {
    f.close();
  }
});

it("右に開いたストックのスレッドで結果を開き、ストックの一覧を開いてから Ctrl+h でスレッドへ戻ると、結果は畳まれている", async () => {
  const { f, thread } = await openThread(bashEvents);
  try {
    await openBashResult(f, thread);
    await f.press(" ", "l");
    await waitFor(() => expect(screen.queryByRole("region", firstThread)).toBeNull());
    await f.press({ key: "h", ctrlKey: true });
    expect(await reopenedBash(f, firstThread.name)).toEqual(collapsedBash);
  } finally {
    f.close();
  }
});

it("右に開いたストックのスレッドで結果を開き、主のウィンドウが別の会話へ移ってスレッドの表示が一覧に替わったあと、戻ってスレッドを開き直すと、結果は畳まれている", async () => {
  const { f, thread } = await openThread(bashEvents);
  try {
    await openBashResult(f, thread);
    await act(async () => {
      f.controller.changeScreen("/conversations/other");
      f.controller.update({});
    });
    expect(f.controller.right.current).toEqual({ view: "stock-thread-list", target: "other" });
    await act(async () => {
      f.controller.changeScreen("/conversations/c");
      f.workspace.enter({ id: "c", title: "予約の会話", cwd: "/tmp/shop" });
    });
    f.focus(0, 0);
    await f.press("Enter");
    expect(await reopenedBash(f, firstThread.name)).toEqual(collapsedBash);
  } finally {
    f.close();
  }
});

it("右に開いたストックのスレッドで結果を開き、会話を開いていない画面へ移って案内が出たあと、同じ会話へ戻ると結果は畳まれている", async () => {
  const { f, thread } = await openThread(bashEvents);
  try {
    await openBashResult(f, thread);
    await showScreen(f, "/");
    expect(await screen.findByText("会話を開くと、スレッドを使えます。")).toBeVisible();
    expect(screen.queryByRole("region", firstThread)).toBeNull();
    await showScreen(f, "/conversations/c");
    expect(await reopenedBash(f, firstThread.name)).toEqual(collapsedBash);
  } finally {
    f.close();
  }
});

it("右にストックのスレッドを出したまま、主のウィンドウでそのスレッドの印を Enter で開くと、開いた結果は配信をつなぎ直しても開いたまま残る", async () => {
  const { f, thread } = await openThread(bashEvents);
  try {
    await openBashResult(f, thread);
    f.focus(0, 0);
    await f.press("Enter");
    await f.reconnect();
    await nextFrame();
    expect(f.controller.right.current).toEqual({ view: "thread", target: "thread", parent: "c" });
    expect(await shownBash(firstThread.name)).toEqual(openedBash);
  } finally {
    f.close();
  }
});

it("右の表示をストックのスレッドのまま、ストックから出て入り直しても、開いた結果は開いたまま残る", async () => {
  const { f, thread } = await openThread(bashEvents);
  try {
    await openBashResult(f, thread);
    await act(async () => f.workspace.leave());
    expect(await shownBash(firstThread.name)).toEqual(openedBash);
    await act(async () => f.workspace.enter({ id: "c", title: "予約の会話", cwd: "/tmp/shop" }));
    await nextFrame();
    expect(await shownBash(firstThread.name)).toEqual(openedBash);
  } finally {
    f.close();
  }
});

async function showScreen(f: Awaited<ReturnType<typeof fixture>>, url: string) {
  await act(async () => {
    f.controller.changeScreen(url);
    f.controller.update({});
  });
}

async function leaveAndReturn(f: Awaited<ReturnType<typeof fixture>>, url = "/conversations/c") {
  await showScreen(f, "/terminals/t");
  await showScreen(f, url);
  f.focus(0, 0);
  await f.press(" ", "l");
}

it("会話から外の画面へ移って会話へ戻ると、会話を読み込み直さなくても Space l でストックの一覧が開く", async () => {
  const f = await fixture();
  try {
    await leaveAndReturn(f);
    expect(await screen.findByRole("region", { name: "ストック: 予約の会話" })).toBeVisible();
  } finally {
    f.close();
  }
});

it("記録を消した会話へ外の画面から戻ると、Space l で会話を開くよう知らせ、ストックの一覧を開かない", async () => {
  const f = await fixture();
  try {
    act(() => f.workspace.forget("c"));
    await leaveAndReturn(f);
    expect(f.controller.snapshot().notice?.message).toBe("会話を開いてから使えます");
    expect(f.controller.right.current).toBeNull();
  } finally {
    f.close();
  }
});

it("ストックに入ったことの無い会話へ外の画面から移ると、Space l で会話を開くよう知らせる", async () => {
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, (id) =>
    id === "thread" ? { id, title: "前提のスレッド" } : undefined,
  );
  try {
    await leaveAndReturn(f, "/conversations/thread");
    expect(f.controller.snapshot().notice?.message).toBe("会話を開いてから使えます");
    expect(f.controller.right.current).toBeNull();
  } finally {
    f.close();
  }
});

it("右のウィンドウのスレッドの入力欄では、d がそのスレッドの書きかけの画像を外す", async () => {
  const saved: unknown[] = [];
  const { f, thread } = await openThread([], {
    draft: { text: "返信", images: ["img-a", "img-b"], updatedAt: 1, updatedBy: "other" },
    saved,
  });
  try {
    expect(thread).toBeVisible();
    await f.press("i");
    await f.press("Escape", { key: "w", ctrlKey: true }, "j");
    await f.press("d");
    await waitFor(() =>
      expect(saved).toEqual([{ text: "返信", images: ["img-a"], clientId: "test", editedAt: 2 }]),
    );
    expect(
      within(screen.getByRole("listbox", { name: "貼った画像" }))
        .getAllByRole("img")
        .map((image) => image.getAttribute("src")),
    ).toEqual(["/api/conversations/thread/images/img-a"]);
  } finally {
    f.close();
  }
});

it.each([
  {
    where: "畳んだツールの実行の中にだけある",
    stock: [stockSeed("a", "abcd", 0)],
    notice: "この画面の印は、畳んだ行の中にあります",
  },
  {
    where: "畳んだツールの実行の中にも外にも無い",
    stock: [],
    notice: "この画面に質問・指示の印はありません",
  },
])("印が$whereとき、]c は止まらずに「$notice」と知らせる", async ({ stock, notice }) => {
  const summary: LineInfo = {
    kind: "tool",
    text: "▸ ツールの実行を表示 (1 件)",
    seq: 1,
    id: "tools:1",
    seqs: [1],
  };
  const f = await fixture(
    [{ kind: "text", text: "前の発言", seq: 0, seqLine: 0 }, summary],
    "conversation",
    stock,
  );
  const unregister = f.controller.registerUnfoldedLines("conversation", () => [
    { kind: "text", text: "前の発言", seq: 0, seqLine: 0 },
    summary,
    { kind: "tool", text: "abcd", seq: 1, seqLine: 0 },
  ]);
  try {
    f.focus(0, 0);
    await f.press("]", "c");
    expect(f.controller.currentLine("main")?.text).toBe("前の発言");
    expect(f.controller.snapshot().notice?.message).toBe(notice);
  } finally {
    unregister();
    f.close();
  }
});

it("非引用の行で分かれても ]c と [c は同じ件を再び数えない", async () => {
  const f = await fixture(
    [
      { kind: "text", text: "第一行", seq: 1, seqLine: 0 },
      { kind: "separator", text: "区切り" },
      { kind: "text", text: "同じ件の第二行", seq: 1, seqLine: 1 },
      { kind: "text", text: "別の件", seq: 1, seqLine: 2 },
    ],
    "conversation",
    [stockSeed("a", "第一行\n同じ件の第二行", 0, 1), stockSeed("b", "別の件", 2)],
  );
  try {
    f.focus(0, 0);
    await f.press("]", "c");
    expect(f.controller.currentLine("main")?.text).toBe("別の件");
    await f.press("[", "c");
    expect(f.controller.currentLine("main")?.text).toBe("第一行");
  } finally {
    f.close();
  }
});

it("引用品の入力欄は先頭5行と残件数を示し、閉じても書きかけは残すと案内する", async () => {
  const f = await fixture(conversationLines, "conversation", [
    stockSeed("a", "一\n二\n三\n四\n五\n六", 0),
  ]);
  try {
    f.focus(0, 0);
    await f.press(" ", "c");
    expect(f.controller.snapshot().prompt?.quote).toEqual(["一", "二", "三", "四", "五", "六"]);
    expect(screen.getByText("…ほか 1 行", { exact: true })).toBeVisible();
    await f.press("Escape");
    expect(
      screen.getByText("Enter ストックする Esc 閉じる (書きかけは残る)", { exact: true }),
    ).toBeVisible();
  } finally {
    f.close();
  }
});

it("取り消し済みの新しい件をuで戻したあとも、遅い古い応答を復元対象にしない", async () => {
  const first = stockSeed("a", "先の指示", 0);
  const second = stockSeed("b", "後の指示", 1);
  const f = await fixture(conversationLines, "conversation", [first, second]);
  try {
    let resolveFirst!: (item: StockItem) => void;
    const firstResponse = new Promise<StockItem>((resolve) => {
      resolveFirst = resolve;
    });
    f.api.cancel.mockImplementationOnce(() => firstResponse);
    f.focus(0, 0);
    await f.press("d", "d");
    f.focus(1, 0);
    await f.press("d", "d");
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([["b"]]);
    await act(async () => resolveFirst({ ...first, state: "cancelled" }));
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([["b"]]);
  } finally {
    f.close();
  }
});

it("新しい取消しが配信された後も、応答がそろうまでuで先の別件を戻さない", async () => {
  const first = stockSeed("a", "先の指示", 0);
  const second = stockSeed("b", "後の指示", 1);
  const f = await fixture(conversationLines, "conversation", [first, second]);
  try {
    f.focus(0, 0);
    await f.press("d", "d");
    await f.update([second]);
    let resolveSecond!: (item: StockItem) => void;
    const secondResponse = new Promise<StockItem>((resolve) => {
      resolveSecond = resolve;
    });
    f.api.cancel.mockImplementationOnce(() => secondResponse);
    f.focus(1, 0);
    await f.press("d", "d");
    const cancelled = { ...second, state: "cancelled" as const };
    await f.update([cancelled]);
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([]);
    expect(f.controller.snapshot().notice?.message).toBe(
      "取り消しの結果を確認してから u で戻せます",
    );
    await act(async () => resolveSecond(cancelled));
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([["b"]]);
  } finally {
    f.close();
  }
});

it("応答がなく別端末で取り消された同じ件をuで戻さず、後に自タブで成功した件だけを戻す", async () => {
  const first = stockSeed("a", "先の指示", 0);
  const second = stockSeed("b", "応答を失った指示", 1);
  const f = await fixture(conversationLines, "conversation", [first, second]);
  try {
    f.focus(0, 0);
    await f.press("d", "d");
    await f.update([second]);
    f.api.cancel.mockRejectedValueOnce(new Error("応答がありません"));
    f.focus(1, 0);
    await f.press("d", "d");
    await f.update([{ ...second, state: "cancelled" }]);
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([]);
    expect(f.controller.snapshot().notice?.message).toBe(
      "このタブで取り消したことを確認できないため、戻せません",
    );
    await f.update([second]);
    f.focus(1, 0);
    await f.press("d", "d");
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([["b"]]);
  } finally {
    f.close();
  }
});

it("後の取り消しが409で拒否されたときは先に成功した件を戻せる", async () => {
  const first = stockSeed("a", "先の指示", 0);
  const second = stockSeed("b", "送られた指示", 1);
  const f = await fixture(conversationLines, "conversation", [first, second]);
  try {
    f.focus(0, 0);
    await f.press("d", "d");
    await f.update([second]);
    f.api.cancel.mockRejectedValueOnce(
      new ConversationApiError(409, "conflict", "この指示はすでに送っています"),
    );
    f.api.restore.mockResolvedValueOnce(first);
    f.focus(1, 0);
    await f.press("d", "d");
    expect(f.controller.snapshot().notice?.message).toBe("この指示はすでに送っています");
    await f.press("u");
    expect(f.api.restore.mock.calls).toEqual([["a"]]);
  } finally {
    f.close();
  }
});

it("（US-078）PC の右のウィンドウで開くスレッドでも、AI が作業中のあいだ、そのスレッドの最後の行のすぐ下に作業中の表示が出る", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null, runState: "working" });
  try {
    const working = await within(thread).findByLabelText("作業中の状況");
    await waitFor(() => expect(within(thread).getByText("期限は 30 分")).toBeVisible());
    const host = working.closest(".cm-working")!;
    const content = host.closest(".cm-content")!;
    const last = [...content.querySelectorAll(".cm-line")].findLast(
      (line) => line.textContent === "期限は 30 分",
    )!;
    expect({
      previous: host.previousElementSibling?.textContent,
      next: last.nextElementSibling === host,
      stage: working.textContent?.includes(" / "),
    }).toEqual({ previous: "期限は 30 分", next: true, stage: false });
  } finally {
    f.close();
  }
});

it("作業中のスレッドの AI を止めると、止める要求を送り、メッセージは出さない", async () => {
  const { f, thread, stopped } = await openThread([], { closedAt: null, runState: "working" });
  try {
    await waitFor(() =>
      expect(within(thread).getByRole("button", { name: "AI を止める" })).toBeVisible(),
    );
    await pressThreadButton(f, thread, "AI を止める");
    await waitFor(() => expect(stopped).toEqual(["thread"]));
    await act(async () => {});
    expect(f.controller.snapshot().notice).toBeNull();
  } finally {
    f.close();
  }
});

it("（US-077）Markdown ファイルで閉じた中を飛ばし、検索は該当する節だけ開いて原文の行を引用する", async () => {
  const source = [
    "最初",
    "<details>",
    "<summary>結果</summary>",
    "一つ目",
    "対象の行",
    "</details>",
    "続き",
    "<details>",
    "別",
    "</details>",
  ];
  const f = await fixture(
    source.map((text) => ({ kind: "code", text, cursor: true })),
    "markdown-file",
  );
  try {
    f.focus(0, 0);
    await f.press("j");
    expect(screen.getByRole("button", { name: "結果" })).toHaveAttribute("aria-expanded", "false");
    expect(f.controller.windowPosition("main")?.line).toBe(2);
    await f.press("j");
    expect(f.controller.currentLine()?.text).toBe("続き");
    await f.press("k");
    expect(f.controller.windowPosition("main")?.column).toBe(9);
    await f.press("/");
    const input = f.main.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
    fireEvent.input(input, { target: { value: "対象" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(screen.getByRole("button", { name: "結果" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "詳細" })).toHaveAttribute("aria-expanded", "false");
    await f.press("V", " ", "q");
    await f.submit("位置");
    expect(f.api.add).toHaveBeenCalledWith("c", {
      kind: "question",
      text: "位置",
      quote: {
        kind: "file",
        mode: "line",
        path: "readme.md",
        text: "対象の行",
        start: { line: 5, col: 0 },
        end: { line: 5, col: 4 },
      },
    });
    expect(f.marks()).toEqual(["?"]);
    fireEvent.click(screen.getByRole("button", { name: "結果" }));
    expect(f.marks()).toEqual([]);
    expect(f.controller.windowPosition("main")?.line).toBe(2);
    expect(screen.getByRole("button", { name: "結果" }).textContent).toBe("結果");
  } finally {
    f.close();
  }
});

it("開始タグと見出しに別の印があると、見出しの Enter は表示した印のストックを開く", async () => {
  const lines = ["前", "<details>", "<summary>案</summary>", "本文", "</details>"].map(
    (text, seqLine): LineInfo => ({ kind: "text", text, markdown: true, seq: 1, seqLine }),
  );
  const f = await fixture(lines, "conversation", [
    stockSeed("b", "開始行への指示", 1),
    { ...stockSeed("a", "見出しへの質問", 2), kind: "question" },
  ]);
  try {
    f.focus(2, 9);
    expect(f.marks()).toEqual(["!"]);
    await f.press("Enter");
    expect(f.controller.currentLine()?.id).toBe("b");
    await f.press("c", "c");
    expect(f.controller.snapshot().prompt?.initialText).toBe("開始行への指示");
  } finally {
    f.close();
  }
});

it("ストックの 1 件の表示の引用元の開閉は、ヘルプに「ストックの 1 件の表示」で並ぶ", async () => {
  const f = await fixture();
  try {
    const rows = helpLines(f.controller.entries(), f.controller.actions, f.controller.commands);
    expect(
      rows
        .filter((line) =>
          ["stock.quote.expand", "stock.quote.collapse"].includes(line.cols?.[2] ?? ""),
        )
        .map((line) => line.cols),
    ).toEqual([
      ["z o", "引用元を開く", "stock.quote.expand", "ストックの 1 件の表示"],
      ["z c", "引用元を畳む", "stock.quote.collapse", "ストックの 1 件の表示"],
    ]);
  } finally {
    f.close();
  }
});

it("ストックの質問と指示のヘルプは送信できる表示に限り、拒否する表示でもキーの重なりを検出する", async () => {
  const f = await fixture();
  const { controller } = f;
  const rows = helpLines(controller.entries(), controller.actions, controller.commands).filter(
    (line) => ["stock.question", "stock.instruct"].includes(line.cols?.[2] ?? ""),
  );
  expect(rows.map((line) => line.cols)).toEqual([
    ["Space q", "箇所に質問を書く", "stock.question", "会話・ファイル・設計・差分・ターミナル"],
    [
      "Space c",
      "箇所に指示を書く (スレッドでは引用して返信する)",
      "stock.instruct",
      "会話・スレッド・ファイル・設計・差分・ターミナル",
    ],
  ]);
  act(() => {
    controller.actions.declareHelp([
      {
        name: "subagent.only",
        label: "詳細",
        group: "そのほか",
        where: "サブエージェント",
        views: ["subagent"],
      },
      ...["files.diff-question", "files.diff-instruct"].map((name) => ({
        name,
        label: name,
        group: "そのほか" as const,
        where: "差分",
        views: ["file-changes"],
      })),
    ]);
  });
  expect(
    ["<Space>q", "<Space>c"].map((keys) =>
      findConflicts(
        controller.entries(),
        { keys, context: "normal", to: { action: "subagent.only" } },
        controller.actions,
      ).map((entry) => entry.to),
    ),
  ).toEqual([[{ action: "stock.question" }], [{ action: "stock.instruct" }]]);
  f.close();
});

function imageUploads() {
  let uploaded = 0;
  return {
    api: createConversationApi(async (path, init) => {
      if (path === "/api/conversations/c/images" && init?.method === "POST")
        return Response.json({
          image: { id: `img-${++uploaded}`, mediaType: "image/png", bytes: 1 },
        });
      return new Response(null, { status: 404 });
    }),
  };
}
const pastedImageSources = () =>
  within(screen.getByRole("listbox", { name: "貼った画像" }))
    .queryAllByRole("img")
    .map((image) => image.getAttribute("src"));
const pasteImages = async (input: EditorView, ...names: string[]) => {
  await act(async () => {
    fireEvent.paste(input.contentDOM, {
      clipboardData: {
        files: names.map((name) => new File([name], name, { type: "image/png" })),
      },
    });
  });
};

it("（US-096）PC の質問の入力欄で画像を貼ると縮小が番号付きで並び、Ctrl+w j で画像の段に移って d で外し、Enter でストックすると外した画像が件に残らない", async () => {
  const f = await fixture(conversationLines, "conversation", [], imageUploads().api);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const input = await promptView("質問");
    await pasteImages(input, "a.png", "b.png");
    await waitFor(() =>
      expect(pastedImageSources()).toEqual([
        "/api/conversations/c/images/img-1",
        "/api/conversations/c/images/img-2",
      ]),
    );
    expect(
      within(screen.getByRole("listbox", { name: "貼った画像" }))
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-label")),
    ).toEqual(["画像 1", "画像 2"]);
    expect(screen.getByText("画像 2 件 (送るときに一緒に届く)", { exact: true })).toBeVisible();
    await f.press("Escape", { key: "w", ctrlKey: true }, "j");
    expect(screen.getByText("画像の段", { exact: true })).toBeVisible();
    await f.press("h", "d");
    await waitFor(() =>
      expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-2"]),
    );
    await f.press("Escape");
    write(input, "この画面を直して");
    await f.press("Enter");
    await waitFor(() => expect(f.api.add).toHaveBeenCalledTimes(1));
    expect(f.api.add.mock.calls[0]).toEqual([
      "c",
      {
        kind: "question",
        text: "この画面を直して",
        quote: {
          kind: "conversation",
          mode: "line",
          text: "abcd",
          start: { seq: 1, line: 0, col: 0 },
          end: { seq: 1, line: 0, col: 4 },
        },
        images: ["img-2"],
      },
    ]);
  } finally {
    f.close();
  }
});

it("2 枚目が先に読み込まれても貼った順と選択を保ち、d で 2 枚目だけを外して保存できる", async () => {
  const first = deferred<{ image: { id: string } }>();
  const second = deferred<{ image: { id: string } }>();
  const conversations = imageUploads().api;
  conversations.upload = (_, file) => (file.name === "a.png" ? first.promise : second.promise);
  const f = await fixture(conversationLines, "conversation", [], conversations);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    await pasteImages(await promptView("質問"), "a.png", "b.png");
    await f.press("Escape", { key: "w", ctrlKey: true }, "j");
    await act(async () => {
      second.resolve({ image: { id: "b" } });
    });
    const selected = screen.getByRole("option", { name: "画像 2", selected: true });
    expect(within(selected).getByRole("img")).toHaveAttribute(
      "src",
      "/api/conversations/c/images/b",
    );
    await f.press("d");
    await act(async () => {
      first.resolve({ image: { id: "a" } });
    });
    await f.press({ key: "w", ctrlKey: true }, "k", "Enter");
    expect(f.api.add).toHaveBeenCalledExactlyOnceWith("c", {
      kind: "question",
      text: "",
      quote: {
        kind: "conversation",
        mode: "line",
        text: "abcd",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 4 },
      },
      images: ["a"],
    });
  } finally {
    f.close();
  }
});

it("（US-096）質問と指示の入力欄で文と画像があるまま Esc で閉じ、同じ箇所で開き直すと文と画像が出る", async () => {
  const f = await fixture(conversationLines, "conversation", [], imageUploads().api);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const input = await promptView("質問");
    await pasteImages(input, "a.png");
    await waitFor(() =>
      expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-1"]),
    );
    write(input, "期限の理由を教えて");
    await f.press("Escape", "Escape");
    expect(f.api.add).not.toHaveBeenCalled();
    expect(f.controller.snapshot().prompt).toBeNull();
    f.focus(0, 0);
    await f.press(" ", "q");
    const reopened = await promptView("質問");
    expect(reopened.state.doc.toString()).toBe("期限の理由を教えて");
    expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-1"]);
  } finally {
    f.close();
  }
});

it("（US-096）画像だけを添えて本文を空のまま Enter を押すとストックに入り、本文も画像も無ければ内容が空だと知らせる", async () => {
  const f = await fixture(conversationLines, "conversation", [], imageUploads().api);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    await promptView("質問");
    await f.press("Escape", "Enter");
    expect(f.controller.snapshot().notice).toEqual({
      kind: "error",
      message: "内容が空です。書いてからストックしてください",
    });
    const input = await promptView("質問");
    await pasteImages(input, "a.png");
    await waitFor(() =>
      expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-1"]),
    );
    await f.press("Escape", "Enter");
    await waitFor(() => expect(f.api.add).toHaveBeenCalledTimes(1));
    expect(f.api.add.mock.calls[0]).toEqual([
      "c",
      {
        kind: "question",
        text: "",
        quote: {
          kind: "conversation",
          mode: "line",
          text: "abcd",
          start: { seq: 1, line: 0, col: 0 },
          end: { seq: 1, line: 0, col: 4 },
        },
        images: ["img-1"],
      },
    ]);
  } finally {
    f.close();
  }
});

it("（US-096）直す入力欄で画像を外して Esc で閉じると、外した画像は件に残したまま文だけを保存し、開き直すと画像が出る", async () => {
  const item: StockItem = {
    ...stockSeed("a", "最初の指示", 0),
    kind: "question",
    images: ["img-1"],
  };
  const f = await fixture(conversationLines, "conversation", [item], imageUploads().api);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const input = await promptView("質問");
    expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-1"]);
    await f.press("Escape", { key: "w", ctrlKey: true }, "j", "d");
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "貼った画像" })).toBeNull());
    write(input, "直した指示");
    await f.press("Escape");
    await waitFor(() => expect(f.api.edit).toHaveBeenCalledTimes(1));
    expect(f.api.edit.mock.calls[0]).toEqual(["a", "直した指示"]);
    await waitFor(() => expect(f.api.list).toHaveBeenCalled());
    f.focus(0, 0);
    await f.press(" ", "q");
    await waitFor(() =>
      expect(pastedImageSources()).toEqual(["/api/conversations/c/images/img-1"]),
    );
    expect((await promptView("質問")).state.doc.toString()).toBe("直した指示");
  } finally {
    f.close();
  }
});

it("（US-096）直す入力欄で画像を外して Enter を押すと、外した画像を件から外して保存する", async () => {
  const item: StockItem = {
    ...stockSeed("a", "最初の指示", 0),
    kind: "question",
    images: ["img-1"],
  };
  const f = await fixture(conversationLines, "conversation", [item], imageUploads().api);
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    await promptView("質問");
    await f.press("Escape", { key: "w", ctrlKey: true }, "j", "d");
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "貼った画像" })).toBeNull());
    await f.press("Enter");
    await waitFor(() => expect(f.api.edit).toHaveBeenCalledTimes(1));
    expect(f.api.edit.mock.calls[0]).toEqual(["a", "最初の指示", []]);
  } finally {
    f.close();
  }
});

it("（US-096）スレッドの見出しに質問の画像を縮小で並べ、画像のファイルが見つからないときはその場所に「画像が見つかりません」を出す", async () => {
  const { f, thread } = await openThread([], { images: ["img-1", "img-2"] });
  try {
    const head = within(thread).getByRole("region", { name: "スレッドの見出し" });
    const pictures = within(head).getByRole("group", { name: "質問の画像" });
    const buttons = within(pictures).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "質問の画像 1",
      "質問の画像 2",
    ]);
    expect([...pictures.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(
      ["/api/conversations/c/images/img-1", "/api/conversations/c/images/img-2"],
    );
    await act(async () => {
      fireEvent.error(buttons[0].querySelector("img")!);
    });
    expect(within(buttons[0]).getByText("画像が見つかりません", { exact: true })).toBeVisible();
    expect(buttons[0].querySelector("img")).toBeNull();
    expect(within(buttons[1]).queryByText("画像が見つかりません", { exact: true })).toBeNull();
  } finally {
    f.close();
  }
});

it("ファイルから開いた質問では送り先の会話で実行し、引用と別に結果を保存する", async () => {
  const f = await fixture(fileLines, "file", [], conversationsWithCompletion(), [], (id) => ({
    id,
    projectId: "p",
    cwd: "/tmp/shop",
    title: "予約",
  }));
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const question = await promptView("質問");
    write(question, "定義はどこ？");
    await act(() => f.controller.submitPrompt(f.controller.promptText()));
    expect(f.api.add.mock.calls.map(([id, body]) => [id, body.text, body.quote.text])).toEqual([
      ["c", "定義はどこ？", fileLines[0].text],
    ]);
  } finally {
    f.close();
  }
});
it("ストックの質問の欄は :r! の追記後の本文が 1 万文字ちょうどなら入れ、1 文字超えるときは断る", async () => {
  const f = await fixture(fileLines, "file", [], conversationsWithCompletion(), [], (id) => ({
    id,
    projectId: "p",
    cwd: "/tmp/shop",
    title: "予約",
  }));
  try {
    f.focus(0, 0);
    await f.press(" ", "q");
    const question = await promptView("質問");
    const target = { projectId: "p", conversationId: "c", worktreeId: null };
    await runShellRead(f.controller, "echo over", { output: "あ".repeat(10000), target });
    expect(question.state.doc.toString()).toBe("");
    expect(f.controller.snapshot().notice?.message).toBe(
      "本文は 10,000 文字までです。出力を絞って実行してください",
    );
    const exact = "あ".repeat(9999);
    await runShellRead(f.controller, "echo exact", { output: exact, target });
    expect(question.state.doc.toString()).toBe(`\n${exact}`);
  } finally {
    f.close();
  }
});
it("返信と確定事項は親の会話ではなくスレッドの場所で実行する", async () => {
  const { f, thread } = await openThread(proposalEvents, { closedAt: null });
  try {
    await f.press("i");
    const reply = await promptView("返信");
    write(reply, "返信内容");
    expect(reply.state.doc.toString()).toBe("返信内容");
    write(reply, "");
    await f.press("Escape", "Escape");
    await pressThreadButton(f, thread, "確定事項をまとめて終える");
    await waitFor(() => expect(f.controller.snapshot().confirmation).not.toBeNull());
    act(() => {
      f.controller.answer(new KeyboardEvent("keydown", { key: "y" }));
    });
    const finish = await promptView("確定事項");
    write(finish, "");
    write(finish, "期限は30分");
    await act(() => f.controller.submitPrompt(f.controller.promptText()));
    expect(f.api.finish.mock.calls).toEqual([["thread", "期限は30分"]]);
  } finally {
    f.close();
  }
});

it("編集中のストックは別件の更新で確認を保ち、同じ件の更新で本文と保存の基準を入れ替える", async () => {
  const item = { ...stockSeed("q1", "前\n", 0), kind: "question" as const };
  const f = await fixture(conversationLines, "conversation", [item]);
  try {
    const store = f.workspace.session("c");
    act(() => store.compose(item.kind, "予約", item.quote, item, "p"));
    await f.update([item, stockSeed("i1", "追加", 1)]);
    await f.update([{ ...item, text: "更新\n", images: ["追加画像"] }]);
    expect([
      f.controller.snapshot().mode,
      f.controller.promptText(),
      f.controller.snapshot().prompt?.pastedImages?.map((image) => image.id),
    ]).toEqual(["INSERT", "更新\n", ["追加画像"]]);
    act(() => f.controller.closePrompt());
    expect(f.api.edit.mock.calls).toEqual([]);
  } finally {
    f.close();
  }
});
it("編集中のストックが消えたら手元の文を残して切断し、決定でも閉じても保存しない", async () => {
  const item = stockSeed("i1", "前", 0);
  const f = await fixture(conversationLines, "conversation", [item]);
  try {
    act(() => f.workspace.session("c").compose(item.kind, "予約", item.quote, item, "p"));
    write(await promptView("指示"), "手元の文\n");
    await f.update([]);
    expect([
      f.controller.promptText(),
      f.controller.snapshot().mode,
      f.controller.snapshot().notice?.message,
    ]).toEqual(["手元の文\n", "INSERT", "この指示はストックから削除されました"]);
    await f.submit(f.controller.promptText());
    act(() => f.controller.closePrompt());
    expect(f.api.edit.mock.calls).toEqual([]);
  } finally {
    f.close();
  }
});

it("通常のストック編集で外した画像を戻さず、別の端末で加えた画像も残して新しい本文と保存する", async () => {
  const item = { ...stockSeed("i1", "前", 0), images: ["removed", "kept"] };
  const f = await fixture(conversationLines, "conversation", [item]);
  try {
    act(() => f.workspace.session("c").compose(item.kind, "予約", item.quote, item, "p"));
    act(() => f.controller.snapshot().prompt?.removeImage?.("removed"));
    await f.update([{ ...item, text: "更新", images: ["removed", "kept", "remote"] }]);
    expect(f.controller.promptText()).toBe("更新");
    await f.submit(f.controller.promptText());
    expect(f.api.edit.mock.calls).toEqual([["i1", "更新", ["kept", "remote"]]]);
  } finally {
    f.close();
  }
});

it("（US-021）PC のスレッドの表示で AI の文を選んで Space c を押すと、返信の入力欄が開き、選んだ文が > で始まる引用の行として先頭に入る", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    act(() => {
      lineView(thread).focus();
      f.controller.place("right", 0, 0);
    });
    act(() => {
      for (const key of ["v", "l", "l", " ", "c"]) {
        const target = document.activeElement!;
        fireEvent.keyDown(target, { key });
      }
    });
    const reply = EditorView.findFromDOM(screen.getByRole("textbox", { name: "返信" }))!;
    const text = reply.state.doc.toString();
    expect({
      text,
      cursor: reply.state.selection.main.head,
      end: reply.state.doc.length,
      mode: f.controller.snapshot().mode,
      target: f.controller.snapshot().prompt?.target,
    }).toEqual({
      text: "> 期限は\n\n",
      cursor: 7,
      end: 7,
      mode: "INSERT",
      target: "スレッド: 期限についての質問",
    });
  } finally {
    f.close();
  }
});

it("（US-021）PC のスレッドの表示で何も選ばずに Space c を押すと、カーソルのある行が引用の行として返信の入力欄に入る", async () => {
  const { f, thread } = await openThread(answerEvents, { closedAt: null });
  try {
    await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    act(() => {
      lineView(thread).focus();
      f.controller.place("right", 0, 3);
    });
    await f.press(" ", "c");
    const reply = await promptView("返信");
    expect(reply.state.doc.toString()).toBe("> 期限は 30 分\n\n");
  } finally {
    f.close();
  }
});

it("（US-021）PC のスレッドの表示で返信の書きかけがあるときに Space c を押すと、書きかけの前に引用の行が入り、先頭の引用の行は置き換わる", async () => {
  const existing = await openThread(answerEvents, {
    closedAt: null,
    draft: { text: "409 に揃えて。", images: [], updatedAt: 1, updatedBy: "other" },
  });
  try {
    await waitFor(() =>
      expect(lineView(existing.thread).state.doc.toString()).toBe("期限は 30 分"),
    );
    act(() => {
      lineView(existing.thread).focus();
      existing.f.controller.place("right", 0, 0);
    });
    await existing.f.press(" ", "c");
    expect((await promptView("返信")).state.doc.toString()).toBe(
      "> 期限は 30 分\n\n409 に揃えて。",
    );
  } finally {
    existing.f.close();
  }
  const quoted = await openThread(answerEvents, {
    closedAt: null,
    draft: { text: "> 古い引用\n\n409 に揃えて。", images: [], updatedAt: 1, updatedBy: "other" },
  });
  try {
    await waitFor(() => expect(lineView(quoted.thread).state.doc.toString()).toBe("期限は 30 分"));
    act(() => {
      lineView(quoted.thread).focus();
      quoted.f.controller.place("right", 0, 0);
    });
    await quoted.f.press(" ", "c");
    expect((await promptView("返信")).state.doc.toString()).toBe(
      "> 期限は 30 分\n\n409 に揃えて。",
    );
  } finally {
    quoted.f.close();
  }
});

it("（US-021）PC のスレッドの表示で、引用できる行が無いときと開発者の発言と 20,000 文字を超える範囲では、メッセージを出して返信の入力欄を開かない", async () => {
  const noQuote = await openThread(
    [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "確定事項", images: [], origin: "finish_proposal" },
      },
    ],
    { closedAt: null },
  );
  try {
    await waitFor(() =>
      expect(lineView(noQuote.thread).state.doc.toString()).toBe("確定事項の案を求めました"),
    );
    act(() => {
      lineView(noQuote.thread).focus();
      noQuote.f.controller.place("right", 0, 0);
    });
    await noQuote.f.press(" ", "c");
    expect({
      notice: noQuote.f.controller.snapshot().notice,
      prompt: screen.queryByRole("textbox", { name: "返信" }),
    }).toEqual({
      notice: { kind: "error", message: "この行には引用を付けられません" },
      prompt: null,
    });
  } finally {
    noQuote.f.close();
  }
  const dev = await openThread(
    [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "あなたの発言", images: [], origin: "developer" },
      },
    ],
    { closedAt: null },
  );
  try {
    await waitFor(() => expect(lineView(dev.thread).state.doc.toString()).toBe("あなたの発言"));
    act(() => {
      lineView(dev.thread).focus();
      dev.f.controller.place("right", 0, 0);
    });
    await dev.f.press("V", " ", "c");
    expect({
      notice: dev.f.controller.snapshot().notice,
      prompt: screen.queryByRole("textbox", { name: "返信" }),
    }).toEqual({
      notice: { kind: "error", message: "この行には引用を付けられません" },
      prompt: null,
    });
  } finally {
    dev.f.close();
  }
  const long = await openThread(
    [
      {
        seq: 1,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "あ".repeat(20_001), parent_tool_use_id: null },
      },
    ],
    { closedAt: null },
  );
  try {
    await waitFor(() => expect(lineView(long.thread).state.doc.length).toBe(20_001));
    act(() => {
      lineView(long.thread).focus();
      long.f.controller.place("right", 0, 0);
    });
    await long.f.press("V", " ", "c");
    expect({
      notice: long.f.controller.snapshot().notice,
      prompt: screen.queryByRole("textbox", { name: "返信" }),
    }).toEqual({
      notice: {
        kind: "error",
        message: "選んだ範囲が長すぎます。20,000 文字以内で選んでください",
      },
      prompt: null,
    });
  } finally {
    long.f.close();
  }
});

it("（US-021）PC のスレッドの表示で閉じたスレッドでも Space c で引用して返信でき、送ると再開する", async () => {
  const { f, thread, sent } = await openThread(answerEvents, { closedAt: 100 });
  try {
    await waitFor(() => expect(lineView(thread).state.doc.toString()).toBe("期限は 30 分"));
    act(() => {
      lineView(thread).focus();
      f.controller.place("right", 0, 0);
    });
    await f.press(" ", "c");
    const reply = await promptView("返信");
    expect(reply.state.doc.toString()).toBe("> 期限は 30 分\n\n");
    write(reply, "> 期限は 30 分\n\n409 に揃えて。");
    await f.press("Escape", "Enter");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ text: "> 期限は 30 分\n\n409 に揃えて。" });
  } finally {
    f.close();
  }
});

it("（US-021）スレッドのあなたの発言で、引用の行は Markdown の引用として出る", async () => {
  const { f, thread } = await openThread(
    [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "> 引用する文\n\n409 に揃えて。", images: [], origin: "developer" },
      },
    ],
    { closedAt: null },
  );
  try {
    await waitFor(() =>
      expect(lineView(thread).state.doc.toString()).toBe("> 引用する文\n\n409 に揃えて。"),
    );
    const lines = [...thread.querySelectorAll(".cm-line")];
    const quote = lines.find((line) => (line.textContent ?? "").includes("引用する文"))!;
    const body = lines.find((line) => (line.textContent ?? "").includes("409 に揃えて。"))!;
    expect({
      quote: (quote.getAttribute("style") ?? "").includes("background-image"),
      body: (body.getAttribute("style") ?? "").includes("background-image"),
    }).toEqual({ quote: true, body: false });
  } finally {
    f.close();
  }
});
