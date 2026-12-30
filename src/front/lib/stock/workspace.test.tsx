import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { StockItem } from "../../../shared/stock";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { ConversationCompletion } from "../conversation/completion";
import type { StockApi } from "./api";
import { SWRConfig } from "swr";
import { createConversationApi } from "../conversation/api";
import { createStockApi } from "./api";
import { createStockWorkspace } from "./workspace";

const item = (conversationId: string, text: string): StockItem => ({
  id: `${conversationId}-item`,
  conversationId,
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
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 0, col: 4 },
  },
});

test("右のウィンドウのストックの一覧は、操作中の画面に頼らず表示の対象の会話から読む", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const address =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (address.endsWith("/threads")) return Response.json({ threads: [] });
    const id = address.split("/").at(-2)!;
    return Response.json({ items: [item(id, `${id} の件`)] });
  });
  const api = createStockApi(fetcher);
  const workspace = createStockWorkspace({
    api,
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: `会話 ${id}` }),
  });
  controller.openRight({ view: "stock-list", target: "c2" }, { focus: false });
  const rendered = render(
    <Layout controller={controller} main={null} renderRight={(view) => workspace.right(view)} />,
  );
  try {
    expect(await screen.findByRole("region", { name: "ストック: 会話 c2" })).toBeVisible();
    await act(async () => {
      await workspace.session("c2").load();
    });
    await waitFor(() => expect(screen.getAllByText("c2 の件").length).toBeGreaterThan(0));
    expect(
      fetcher.mock.calls
        .map(([input]) =>
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        )
        .filter((url) => url.endsWith("/stock")),
    ).toEqual(["/api/conversations/c2/stock"]);
  } finally {
    rendered.unmount();
  }
});

test("ストックの動作は会話を開いているときだけ使える印を持つ", () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const workspace = createStockWorkspace({
    api: createStockApi(vi.fn<typeof fetch>()),
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: `会話 ${id}` }),
  });
  const stop = workspace.start();
  try {
    for (const name of [
      "stock.list",
      "thread.list",
      "stock.send.all",
      "stock.send.questions",
      "stock.send.instructions",
    ]) {
      expect(controller.actions.describe(name)?.requiresConversation).toBe(true);
    }
  } finally {
    stop();
  }
});

const embeddedConversation = {
  id: "edit-chat",
  title: "デプロイの確認 の編集",
  kind: "chat" as const,
  agentRevision: 0,
};
const embeddedLines = [{ kind: "text" as const, text: "確認しました。", seq: 1, seqLine: 0 }];
const embeddedQuote = {
  kind: "conversation" as const,
  mode: "line" as const,
  text: "確認しました。",
  start: { seq: 1, line: 0, col: 0 },
  end: { seq: 1, line: 0, col: 7 },
};

function embeddedFixture(items: StockItem[]) {
  const controller = new BufferController({ url: "/schedule/t1" });
  const navigate = vi.fn();
  const notify = vi.fn();
  controller.navigate = navigate as unknown as BufferController["navigate"];
  controller.notify = notify as unknown as BufferController["notify"];
  const splitId = controller.snapshot().splitId;
  let position = { line: 0, column: 0, topLine: 0 };
  const focus = vi.fn();
  let flashed: unknown;
  const removeWindow = controller.registerWindow(
    "schedule-conversation",
    {
      focus,
      contains: () => false,
      name: "会話",
      view: "conversation",
      posKey: "/schedule/t1:conversation",
      url: "/schedule/t1",
      lines: () => embeddedLines,
      position: () => ({ ...position }),
      place: (next) => {
        position = { line: next.line, column: next.column, topLine: 0 };
      },
      scrollCursor: () => {},
      flash: (range) => {
        flashed = range;
      },
    },
    undefined,
    splitId,
  );
  const stockApi = {
    list: vi.fn(async () => items),
    threads: vi.fn(async () => []),
    add: vi.fn(),
    edit: vi.fn(),
    cancel: vi.fn(),
    restore: vi.fn(),
    send: vi.fn(async () => ({ instructions: { count: 0, delivery: null }, questions: [] })),
    propose: vi.fn(async () => null),
    close: vi.fn(),
    finish: vi.fn(),
  } as unknown as StockApi;
  const workspace = createStockWorkspace({
    api: stockApi,
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => (id === "edit-chat" ? embeddedConversation : undefined),
  });
  const stop = workspace.start();
  const unregister = controller.registerScheduleConversation(splitId, "edit-chat");
  return {
    controller,
    workspace,
    navigate,
    focus,
    position: () => position,
    setPosition: (next: { line: number; column: number; topLine: number }) => {
      position = next;
    },
    flashed: () => flashed,
    close() {
      unregister();
      stop();
      removeWindow();
    },
  };
}

test("埋め込みの会話をストックの送り先にし、引用の箇所へ同じ画面の会話の窓で移る", async () => {
  const f = embeddedFixture([item("edit-chat", "確認しました。")]);
  try {
    await act(async () => {
      await f.workspace.session("edit-chat").load();
    });
    expect(f.controller.activeConversation()).toBe("edit-chat");
    await act(async () => {
      await f.controller.run("stock.list");
    });
    expect(f.controller.right.current).toEqual({ view: "stock-list", target: "edit-chat" });
    f.setPosition({ line: 1, column: 3, topLine: 0 });
    await act(async () => {
      await f.workspace.jumpQuote("edit-chat", embeddedQuote);
    });
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.focus).toHaveBeenCalled();
    expect(f.position().line).toBe(0);
    expect(f.flashed()).toEqual({ from: 0, to: 0 });
    expect(f.controller.snapshot().active).toBe("schedule-conversation");
  } finally {
    f.close();
  }
});

test("送った指示の印の行で Enter を押すと、埋め込みの会話の窓の該当する行へ移る", async () => {
  const f = embeddedFixture([
    {
      ...item("edit-chat", "確認しました。"),
      state: "sent",
      sentAt: 1,
      sentSeq: 1,
    },
  ]);
  try {
    await act(async () => {
      await f.workspace.session("edit-chat").load();
    });
    act(() => {
      f.controller.focus("schedule-conversation");
      f.controller.place("schedule-conversation", 0, 4);
    });
    await act(async () => {
      f.controller.open();
    });
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.position()).toEqual({ line: 0, column: 0, topLine: 0 });
    expect(f.controller.snapshot().active).toBe("schedule-conversation");
  } finally {
    f.close();
  }
});

test("印の移動の前に、読み込んでいない古い記録を全部読み込む", async () => {
  const controller = new BufferController({ url: "/conversations/c1", navigate: vi.fn() });
  controller.notify = vi.fn() as never;
  let lines = [{ kind: "text" as const, text: "新しい発言", seq: 5, seqLine: 0 }];
  let position = { line: 0, column: 0, topLine: 0 };
  const removeWindow = controller.registerWindow("main", {
    focus: () => {},
    contains: () => false,
    name: "会話",
    view: "conversation",
    posKey: "/conversations/c1:main",
    url: "/conversations/c1",
    lines: () => lines,
    position: () => ({ ...position }),
    place: (next) => {
      position = { line: next.line, column: next.column, topLine: 0 };
    },
    scrollCursor: () => {},
  });
  const stockApi = {
    list: vi.fn(async () => [item("c1", "古い発言")]),
    threads: vi.fn(async () => []),
    add: vi.fn(),
    edit: vi.fn(),
    cancel: vi.fn(),
    restore: vi.fn(),
    send: vi.fn(),
    propose: vi.fn(),
    close: vi.fn(),
    finish: vi.fn(),
  } as unknown as StockApi;
  const ensureLoaded = vi.fn(async () => {
    lines = [{ kind: "text" as const, text: "古い発言", seq: 1, seqLine: 0 }, ...lines];
    position = { ...position, line: position.line + 1 };
  });
  const workspace = createStockWorkspace({
    api: stockApi,
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: "会話" }),
    ensureLoaded,
  });
  const stop = workspace.start();
  try {
    workspace.enter({ id: "c1", title: "会話" });
    await act(async () => {
      await workspace.session("c1").load();
    });
    controller.focus("main");
    await act(async () => {
      await controller.run("mark.prev");
    });
    expect({
      calls: ensureLoaded.mock.calls,
      position,
      text: lines[position.line]?.text,
    }).toEqual({
      calls: [["c1"]],
      position: { line: 0, column: 0, topLine: 0 },
      text: "古い発言",
    });
  } finally {
    stop();
    removeWindow();
  }
});

test("右のウィンドウにスレッドを開くと、スレッドの記録はストックのスレッドの窓のセッションが 1 回だけ読む", async () => {
  const threadEvents: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/conversations/t/events")) {
      threadEvents.push(url);
      return Response.json({
        events: [
          {
            seq: 1,
            createdAt: 1,
            type: "assistant_text",
            payload: { text: "スレッドの回答", parent_tool_use_id: null },
          },
        ],
        lastSeq: 1,
        hasMore: false,
      });
    }
    if (url.endsWith("/api/conversations/t")) {
      return Response.json({
        conversation: {
          id: "t",
          projectId: "p",
          projectName: "p",
          title: "質問",
          kind: "thread",
          apiProvider: null,
          agent: "claude",
          parentConversationId: "c",
          cwd: "/p",
          worktree: null,
          runState: "idle",
          stopReason: null,
          resetsAt: null,
          lastSeq: 1,
          lastReadSeq: 0,
          lastPosition: null,
          closedAt: null,
        },
        draft: null,
        queue: [],
        pendingAnswers: null,
        pendingPermission: null,
        backgroundWait: null,
      });
    }
    if (url.includes("/commands")) return Response.json({ commands: [], loading: false });
    if (url.endsWith("/api/conversations/c/stock")) return Response.json({ items: [] });
    if (url.endsWith("/api/conversations/c/threads")) return Response.json({ threads: [] });
    throw new Error("Unexpected " + url);
  });
  const controller = new BufferController({ url: "/conversations/c?thread=t" });
  const conversations = createConversationApi(fetcher);
  const workspace = createStockWorkspace({
    api: createStockApi(fetcher),
    controller,
    conversations,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion(conversations, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: "会話" }),
  });
  const stop = workspace.start();
  controller.openRight({ view: "thread", target: "t", parent: "c" }, { focus: false });
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout controller={controller} main={null} renderRight={(view) => workspace.right(view)} />
    </SWRConfig>,
  );
  try {
    await waitFor(() => expect(screen.getAllByText("スレッドの回答").length).toBeGreaterThan(0));
    expect(threadEvents).toEqual(["/api/conversations/t/events?before=2&limit=2000"]);
  } finally {
    rendered.unmount();
    stop();
  }
});
