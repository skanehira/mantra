import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { expect, test, vi } from "vite-plus/test";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
import { ConversationApiError, createConversationApi } from "../../lib/conversation/api";
import type { Event, Snapshot } from "../../lib/conversation/types";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { createConversationWorkspace } from "../../lib/conversation/workspace";
import { createFilesApi, type FilesApi } from "../../lib/files/api";
import type { RealtimeSocket } from "../../lib/realtime";
import { parseRoute } from "../../lib/routes";
import { createNavigation } from "../../shell/navigation";
import { applyScreenOpen } from "../../lib/browser";
import { PositionStore } from "../../buffer/position-store";
import type { StockApi } from "../../lib/stock/api";
import type { StockItem } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { itemTexts, lineView } from "../../items/item-window.test-support";
import type { RunState } from "../../../shared/events";

const data: Snapshot = {
  conversation: {
    id: "c1",
    title: "予約",
    cwd: "/fixture/shop",
    projectId: "p1",
    projectName: "shop",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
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
};
const reply: Event = {
  type: "assistant_text",
  seq: 1,
  createdAt: 0,
  payload: {
    text: "最初の行です。\n詳しくは (`src/order.ts:2`) です。\n最後の行です。",
    parent_tool_use_id: null,
  },
};
const diff: Event = {
  type: "diff",
  seq: 2,
  createdAt: 10,
  payload: {
    tool_use_id: "t",
    path: "/fixture/shop/src/order.ts",
    change: "edit",
    hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-old", "+new"] }],
    truncated: true,
  },
};

function mount(
  overrides: Partial<FilesApi> = {},
  initial = "/conversations/c1",
  watchers: {
    child?: string;
    childUnavailable?: () => boolean;
    childSeq?: () => number;
    scheduled?: Set<() => void>;
    mainWidth?: number;
    halfSecond?: Set<() => void>;
    flash?: Set<() => void>;
    storage?: Map<string, string>;
    stock?: StockApi;
    other?: { id: string; title: string };
    progress?: ProgressApi;
    runState?: () => RunState;
  } = {},
  events: Event[] = [reply, diff],
) {
  const history: { url: string; entry?: string }[] = [{ url: initial }];
  const navigation = createNavigation(parseRoute(initial), () => {});
  const visit = (url: string, entry?: string) => navigation.open({ ...parseRoute(url), entry });
  const storage = watchers.storage;
  const positions = storage
    ? new PositionStore({
        getItem: (name) => storage.get(name) ?? null,
        setItem: (name, value) => void storage.set(name, value),
      })
    : undefined;
  const controller = new BufferController({
    url: initial,
    positions,
    navigate: (url, entry?: string) => {
      history.push({ url, entry });
      applyScreenOpen(controller, url);
      visit(url, entry);
    },
    back: () => {
      if (history.length < 2) return false;
      history.pop();
      const current = history.at(-1)!;
      controller.changeScreen(current.url, current.entry);
      applyScreenOpen(controller, current.url, true);
      visit(current.url, current.entry);
      return true;
    },
    replaceViewUrl: (url, entry) => visit(url, entry),
  });
  const send = vi.fn<RealtimeSocket["send"]>();
  const socket: RealtimeSocket = {
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send,
    close: () => {},
  };
  const fixture = { ...data, conversation: { ...data.conversation, lastSeq: events.at(-1)!.seq } };
  const eventHistory = new Map<string, Event[]>([["c1", events]]);
  if (watchers.other) eventHistory.set(watchers.other.id, [reply]);
  let lastSeq = fixture.conversation.lastSeq;
  const conversationApi = createConversationApi(async (input) => {
    const path =
      typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    if (path.includes("/events")) {
      const url = new URL(path, "http://test");
      const id = url.pathname.split("/").at(-2)!;
      const events = eventHistory.get(id) ?? [];
      const after = Number(url.searchParams.get("after"));
      return Response.json({
        events: events.filter((event) => event.seq > after),
        lastSeq: events.at(-1)?.seq ?? 0,
        hasMore: false,
      });
    }
    if (watchers.other && path.endsWith(`/${watchers.other.id}`))
      return Response.json({
        ...fixture,
        conversation: { ...fixture.conversation, ...watchers.other, lastSeq: reply.seq },
      });
    if (watchers.child && path.endsWith(`/${watchers.child}`)) {
      if (watchers.childUnavailable?.())
        return Response.json(
          { error: { code: "unavailable", message: "再取得中" } },
          { status: 503 },
        );
      return Response.json({
        ...fixture,
        conversation: {
          ...fixture.conversation,
          id: watchers.child,
          parentConversationId: "c1",
          lastSeq: watchers.childSeq?.() ?? fixture.conversation.lastSeq,
        },
      });
    }
    return Response.json({
      ...fixture,
      conversation: { ...fixture.conversation, lastSeq, runState: watchers.runState?.() ?? "idle" },
    });
  });
  let text = "const a = 1;\nconst b = 2;\n";
  const api: FilesApi = {
    list: vi.fn(async () => ({
      files: ["README.md", "src/order.ts"],
      changed: ["src/order.ts"],
      truncated: false,
    })),
    content: vi.fn<FilesApi["content"]>(async (_id, path) => ({
      path,
      kind: "text",
      size: 32,
      content: path.endsWith(".md")
        ? "# Intro\n\nA **bold** word.\n![diagram](https://fixture.test/p.png)"
        : text,
    })),
    search: vi.fn(async (_id, mode, query) =>
      mode === "content"
        ? {
            mode,
            query,
            matches: [{ path: "src/order.ts", line: 2, col: 6, text: "const b = 2;" }],
            timedOut: false,
            truncated: false,
          }
        : { mode, query, matches: [{ path: "src/order.ts" }], truncated: false },
    ),
    changes: async () => ({
      files: [
        {
          path: "src/order.ts",
          added: 1,
          removed: 1,
          changes: [
            {
              seq: 2,
              createdAt: 0,
              change: "edit",
              truncated: true,
              hunks: [
                {
                  oldStart: 7,
                  oldLines: 1,
                  newStart: 2,
                  newLines: 1,
                  lines: ["-before", "+after"],
                },
              ],
            },
          ],
        },
      ],
    }),
    threads: async () => [],
    open: async () => {
      throw new Error("サーバーの Mac で開く API は使わない");
    },
    ...overrides,
  };
  let reconnect: (() => void) | undefined;
  let nextId = 0;
  const workspace = createConversationWorkspace(
    conversationApi,
    controller,
    {
      clientId: "tab",
      id: () => `entry-${++nextId}`,
      now: () => 1,
      schedule: (fn, ms) => {
        if (ms === 1000 && watchers.scheduled) {
          const callbacks = watchers.scheduled;
          callbacks.add(fn);
          return () => callbacks.delete(fn);
        }
        if (ms === 1500 && watchers.flash) {
          const callbacks = watchers.flash;
          callbacks.add(fn);
          return () => callbacks.delete(fn);
        }
        if (ms === 500 && watchers.halfSecond) {
          const callbacks = watchers.halfSecond;
          callbacks.add(fn);
          return () => callbacks.delete(fn);
        }
        if (ms === 500) {
          reconnect = fn;
          return () => {
            reconnect = undefined;
          };
        }
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
    () => socket,
    {
      files: api,
      stock: watchers.stock,
      mainWidth: () => watchers.mainWidth ?? 0,
      progress: watchers.progress && {
        api: watchers.progress,
        storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      },
    },
  );
  const stop = workspace.start();
  socket.onopen?.();
  const mounted = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
      />
    </SWRConfig>,
  );
  const close = () => {
    mounted.unmount();
    stop();
    positions?.flush();
  };
  return {
    api,
    controller,
    socketMessages: () => send.mock.calls.map(([raw]) => JSON.parse(raw)),
    disconnect: () => act(() => socket.onclose?.()),
    reconnect: () =>
      act(() => {
        reconnect?.();
        socket.onopen?.();
      }),
    receive: (message: unknown) => act(() => socket.onmessage?.({ data: JSON.stringify(message) })),
    setLastSeq: (value: number) => {
      lastSeq = value;
    },
    record: (event: Event, id = "c1") => {
      eventHistory.set(
        id,
        [...(eventHistory.get(id) ?? []), event].sort((a, b) => a.seq - b.seq),
      );
    },
    close,
    url: () => history.at(-1)!.url,
    changeText: (value: string) => {
      text = value;
    },
    publish: (event: Event, id = "c1") =>
      act(() =>
        socket.onmessage?.({
          data: JSON.stringify({
            topic: `conversation:${id}`,
            seq: event.seq,
            type: "event",
            payload: { ...event, conversation_id: id, sdk_uuid: null, created_at: event.createdAt },
          }),
        }),
      ),
  };
}

function key(view: EditorView, ...keys: string[]) {
  for (const key of keys)
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key });
    });
}
function caret(view: EditorView) {
  const { head } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  return { line: line.number, column: head - line.from, text: line.text };
}
async function buffer(title: string | RegExp, text: string) {
  const region = await screen.findByRole("region", { name: title });
  return waitFor(() => {
    expect(region.querySelector('.cm-editor, [role="listbox"]')).not.toBeNull();
    const view = lineView(region);
    expect(view.state.doc.toString()).toContain(text);
    return view;
  });
}
async function openToolGroups(view: EditorView) {
  const summary = () =>
    view.state.doc
      .toString()
      .split("\n")
      .find((text) => text.startsWith("▸ ツールの実行を表示"));
  for (let text = summary(); text !== undefined; text = summary()) {
    select(view, text);
    key(view, "Enter");
    await waitFor(() => expect(view.state.doc.toString()).not.toContain(text));
  }
}
function select(view: EditorView, text: string, inLine = "") {
  const line = Array.from({ length: view.state.doc.lines }, (_, i) =>
    view.state.doc.line(i + 1),
  ).find((line) => line.text.includes(text))!;
  act(() =>
    view.dispatch({ selection: { anchor: line.from + (inLine ? line.text.indexOf(inLine) : 0) } }),
  );
}

test("閉じたフォルダを開いてファイルを選ぶと、主に読み取り専用の本文が出る", async () => {
  const app = mount();
  try {
    const conversation = await buffer("予約", "詳しくは");
    key(conversation, " ", "e");
    const tree = await buffer("ファイル", "▸ src");
    expect(tree.state.doc.toString()).not.toContain("order.ts");
    select(tree, "▸ src");
    key(tree, "Enter");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("order.ts"));
    select(tree, "order.ts");
    key(tree, "Enter");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const a");
    expect(document.activeElement).toBe(file.contentDOM);
    expect(file.state.readOnly).toBe(true);
    key(file, "i", "x");
    expect(file.state.doc.toString()).toBe("const a = 1;\nconst b = 2;\n");
    key(file, " ", "e");
    await waitFor(() => expect(caret(tree).text).toContain("order.ts"));
    select(tree, "▾ src");
    key(tree, "z", "c");
    await waitFor(() => expect(tree.state.doc.toString()).not.toContain("order.ts"));
    expect(caret(tree).text).toContain("▸ src");
    key(tree, "z", "o");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("order.ts"));
  } finally {
    app.close();
  }
});

test("ファイルツリーでは l でフォルダが開き h で閉じ、ファイルの行の l と h では何も起きない", async () => {
  const app = mount();
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "▸ src");
    select(tree, "▸ src");
    key(tree, "l");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("order.ts"));
    select(tree, "order.ts");
    const opened = tree.state.doc.toString();
    key(tree, "l");
    key(tree, "h");
    expect([tree.state.doc.toString(), caret(tree).text]).toEqual([
      opened,
      expect.stringContaining("order.ts"),
    ]);
    select(tree, "▾ src");
    key(tree, "h");
    await waitFor(() => expect(tree.state.doc.toString()).not.toContain("order.ts"));
    expect(caret(tree).text).toContain("▸ src");
    expect(tree.dom.querySelectorAll(".cm-editor")).toHaveLength(0);
  } finally {
    app.close();
  }
});

test("回答のパスで gf を押すと指定行へ移り、戻ると元の行に戻る", async () => {
  const app = mount();
  try {
    const conversation = await buffer("予約", "詳しくは");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(caret(file)).toMatchObject({ line: 2, text: "const b = 2;" });
    expect(app.api.content).toHaveBeenCalledTimes(1);
    key(file, "k");
    expect(caret(file).line).toBe(1);
    key(file, "-");
    const returned = await buffer("予約", "詳しくは");
    expect(caret(returned).text).toContain("詳しくは");
    select(returned, "詳しくは", "src");
    key(returned, "g", "f");
    const reopened = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(caret(reopened)).toMatchObject({ line: 2, text: "const b = 2;" });
  } finally {
    app.close();
  }
});

test("スレッド一覧を待つ間の変更は、後から取得した最新の本文に重ねて通知しない", async () => {
  let finish!: () => void;
  const listing = new Promise<[]>((resolve) => {
    finish = () => resolve([]);
  });
  const threads = vi.fn<FilesApi["threads"]>().mockResolvedValue([]);
  const app = mount({ threads });
  try {
    const conversation = await buffer("予約", "詳しくは");
    await openToolGroups(conversation);
    key(conversation, " ", "e");
    await buffer("ファイル", "▸ src");
    act(() => app.controller.focus("main"));
    threads.mockReturnValueOnce(listing);
    const previous = threads.mock.calls.length;
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    await waitFor(() => expect(threads).toHaveBeenCalledTimes(previous + 1));
    expect(app.api.content).not.toHaveBeenCalled();
    const change = { ...diff, seq: 3 };
    app.record(change);
    app.setLastSeq(3);
    app.changeText("const a = 1;\nconst b = 3;");
    app.publish(change);
    await waitFor(() => expect(conversation.state.doc.toString().match(/1 -old/g)).toHaveLength(2));
    await act(async () => finish());
    await buffer(/src\/order.ts.*読み取り専用/, "const b = 3;");
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    expect(app.api.content).toHaveBeenCalledTimes(1);
  } finally {
    app.close();
  }
});

test("読取開始前に観測した番号までの差分は通知せず、開始後の差分は通知する", async () => {
  let finish!: () => void;
  const waiting = new Promise<[]>((resolve) => {
    finish = () => resolve([]);
  });
  const threads = vi.fn<FilesApi["threads"]>().mockResolvedValue([]);
  const app = mount({ threads });
  try {
    const conversation = await buffer("予約", "詳しくは");
    key(conversation, " ", "e");
    await buffer("ファイル", "▸ src");
    act(() => app.controller.focus("main"));
    threads.mockReturnValueOnce(waiting);
    const previous = threads.mock.calls.length;
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    await waitFor(() => expect(threads).toHaveBeenCalledTimes(previous + 1));
    app.changeText("const a = 1;\nconst b = 4;");
    const alreadyRead = { ...diff, seq: 4 };
    app.record(alreadyRead);
    app.publish(alreadyRead);
    await act(async () => finish());
    await buffer(/src\/order.ts.*読み取り専用/, "const b = 4;");
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    app.record({ ...diff, seq: 3 });
    await act(async () => {
      app.receive({ type: "resync", topic: "conversation:c1", seq: 4, payload: { last_seq: 4 } });
    });
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    const later = { ...diff, seq: 5 };
    app.record(later);
    app.publish(later);
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
    expect(app.api.content).toHaveBeenCalledTimes(1);
  } finally {
    app.close();
  }
});

test("既存のスレッドの状態が一時取得できなくても、反映済みの変更を通知しない", async () => {
  let unavailable = false;
  const app = mount({ threads: async () => [arrivingThread] }, "/conversations/c1", {
    child: "child",
    childUnavailable: () => unavailable,
  });
  try {
    app.record(diff, "child");
    const conversation = await buffer("予約", "詳しくは");
    key(conversation, " ", "e");
    await buffer("ファイル", "▸ src");
    await waitFor(() =>
      expect(app.socketMessages()).toContainEqual({
        op: "subscribe",
        topic: "conversation:child",
        after: 2,
      }),
    );
    act(() => app.controller.focus("main"));
    unavailable = true;
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    app.publish({ ...diff, seq: 3 }, "child");
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
    expect(file.state.doc.toString()).toContain("const b = 2;");
    expect(app.api.content).toHaveBeenCalledTimes(1);
  } finally {
    app.close();
  }
});

test("開始番号が不明な既存スレッドは、状態が戻ってから新しい差分を通知する", async () => {
  let unavailable = true;
  const app = mount(
    { threads: async () => [arrivingThread] },
    "/conversations/c1/file?path=src%2Forder.ts&line=2",
    { child: "child", childUnavailable: () => unavailable },
  );
  const subscriptions = () =>
    app
      .socketMessages()
      .filter((message) => message.op === "subscribe" && message.topic === "conversation:child");
  try {
    app.record(diff, "child");
    await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(subscriptions()).toHaveLength(0);
    unavailable = false;
    app.receive({
      topic: "conversation:c1",
      type: "changed",
      seq: 2,
      payload: { parts: ["threads"] },
    });
    await waitFor(() =>
      expect(subscriptions()).toEqual([{ op: "subscribe", topic: "conversation:child", after: 2 }]),
    );
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    app.publish({ ...diff, seq: 3 }, "child");
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
  } finally {
    app.close();
  }
});

test.each([
  { unavailable: "状態", path: "src/order.ts" },
  { unavailable: "一覧", path: "src/order.ts" },
  { unavailable: "一覧", path: "src/other.ts" },
])(
  "スレッド$unavailable の復旧時は、開いているファイルの実際の変更だけ知らせる ($path)",
  async ({ unavailable, path }) => {
    let failed = true;
    let childSeq = 2;
    const app = mount(
      {
        threads: async () => {
          if (failed && unavailable === "一覧")
            throw new ConversationApiError(503, "runner_unavailable", "一時取得できません");
          return [arrivingThread];
        },
      },
      "/conversations/c1/file?path=src%2Forder.ts&line=2",
      {
        child: "child",
        childUnavailable: () => failed && unavailable === "状態",
        childSeq: () => childSeq,
      },
    );
    try {
      const file = await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
      select(file, "const b", "b");
      expect(app.api.content).toHaveBeenCalledTimes(1);
      app.record({ ...diff, seq: 3, payload: { ...diff.payload, path } }, "child");
      childSeq = 3;
      if (path === "src/order.ts") app.changeText("const a = 1;\nconst b = 3;");
      failed = false;
      app.receive({
        type: "changed",
        topic: "conversation:c1",
        seq: 2,
        payload: { parts: ["threads"] },
      });
      await waitFor(() =>
        expect(app.socketMessages()).toContainEqual({
          op: "subscribe",
          topic: "conversation:child",
          after: 3,
        }),
      );
      if (path === "src/order.ts")
        expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
      else {
        await waitFor(() => expect(app.api.content).toHaveBeenCalledTimes(2));
        expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
      }
      expect(caret(file)).toEqual({ line: 2, column: 6, text: "const b = 2;" });
      if (path === "src/order.ts") {
        await act(() => app.controller.command(":e"));
        await waitFor(() => expect(file.state.doc.toString()).toContain("const b = 3;"));
        expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
      }
    } finally {
      app.close();
    }
  },
);

test.each([":e", "別のファイル"])("復旧時の内容比較は %s を選ぶと中止する", async (destination) => {
  let failed = true;
  let finish!: (result: Awaited<ReturnType<FilesApi["content"]>>) => void;
  const comparison = new Promise<Awaited<ReturnType<FilesApi["content"]>>>((resolve) => {
    finish = resolve;
  });
  const content = vi
    .fn<FilesApi["content"]>()
    .mockResolvedValueOnce({
      path: "src/order.ts",
      kind: "text",
      size: 25,
      content: "const a = 1;\nconst b = 2;",
    })
    .mockReturnValueOnce(comparison)
    .mockImplementation(async (_id, path) => ({
      path,
      kind: "text",
      size: 25,
      content: path.endsWith(".md") ? "# 次のファイル" : "const a = 1;\nconst b = 3;",
    }));
  const app = mount(
    { content, threads: async () => [arrivingThread] },
    "/conversations/c1/file?path=src%2Forder.ts&line=2",
    { child: "child", childUnavailable: () => failed },
  );
  try {
    await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
    failed = false;
    app.receive({
      type: "changed",
      topic: "conversation:c1",
      seq: 2,
      payload: { parts: ["threads"] },
    });
    await waitFor(() => expect(content).toHaveBeenCalledTimes(2));
    if (destination === ":e") {
      await act(() => app.controller.command(":e"));
      await buffer(/src\/order.ts.*読み取り専用/, "const b = 3;");
    } else {
      await act(() => app.controller.navigate("/conversations/c1/file?path=README.md"));
      await buffer(/README.md.*読み取り専用/, "次のファイル");
    }
    expect(content.mock.calls[1][2]?.aborted).toBe(true);
    await act(async () =>
      finish({
        path: "src/order.ts",
        kind: "text",
        size: 25,
        content: "const a = 1;\nconst b = 4;",
      }),
    );
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    expect(content).toHaveBeenCalledTimes(3);
  } finally {
    app.close();
  }
});

test.each(["binary"] as const)(
  "本文がない同じサイズの %s は、購読の復旧後も変更を確認できないと案内する",
  async (kind) => {
    let failed = true;
    const content = vi.fn<FilesApi["content"]>(async (_id, path) => ({
      kind,
      path,
      size: 1_048_577,
    }));
    const app = mount(
      { content, threads: async () => [arrivingThread] },
      "/conversations/c1/file?path=src%2Forder.ts",
      { child: "child", childUnavailable: () => failed },
    );
    const unverified = /ファイルの変更を確認できませんでした。:e で読み直します/;
    try {
      const file = await buffer(/src\/order.ts.*読み取り専用/, "表示できません");
      expect(screen.queryByText(unverified)).toBeNull();
      failed = false;
      app.receive({
        type: "changed",
        topic: "conversation:c1",
        seq: 2,
        payload: { parts: ["threads"] },
      });
      expect(await screen.findByText(unverified)).toBeVisible();
      expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
      expect(file.state.doc.toString()).toContain("表示できません");
      expect(content).toHaveBeenCalledTimes(2);
      await act(() => app.controller.command(":e"));
      await waitFor(() => expect(content).toHaveBeenCalledTimes(3));
      expect(screen.queryByText(unverified)).toBeNull();
    } finally {
      app.close();
    }
  },
);

test("比較の503は未確認のまま再接続で1回やり直し、本文を変えず実際の変更を案内する", async () => {
  let failed = true;
  const old = {
    path: "src/order.ts",
    kind: "text" as const,
    size: 25,
    content: "const a = 1;\nconst b = 2;",
  };
  const latest = { ...old, content: "const a = 1;\nconst b = 3;" };
  const content = vi
    .fn<FilesApi["content"]>()
    .mockResolvedValueOnce(old)
    .mockRejectedValueOnce(
      new ConversationApiError(503, "runner_unavailable", "一時取得できません"),
    )
    .mockResolvedValue(latest);
  const app = mount(
    { content, threads: async () => [arrivingThread] },
    "/conversations/c1/file?path=src%2Forder.ts&line=2",
    { child: "child", childUnavailable: () => failed },
  );
  const unverified = /ファイルの変更を確認できませんでした。:e で読み直します/;
  try {
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
    select(file, "const b", "b");
    failed = false;
    app.receive({
      type: "changed",
      topic: "conversation:c1",
      seq: 2,
      payload: { parts: ["threads"] },
    });
    expect(await screen.findByText(unverified)).toBeVisible();
    expect(content).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    app.disconnect();
    app.reconnect();
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
    expect(screen.queryByText(unverified)).toBeNull();
    expect(caret(file)).toEqual({ line: 2, column: 6, text: "const b = 2;" });
    expect(content).toHaveBeenCalledTimes(3);
    await act(() => app.controller.command(":e"));
    await waitFor(() => expect(file.state.doc.toString()).toContain("const b = 3;"));
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    expect(content).toHaveBeenCalledTimes(4);
  } finally {
    app.close();
  }
});

test.each(["gf", "Enter"])(
  "右ツリーが先に受けた変更を %s で取得中のファイルにも引き継ぐ",
  async (keyName) => {
    let finish!: (value: Awaited<ReturnType<FilesApi["content"]>>) => void;
    const reading = new Promise<Awaited<ReturnType<FilesApi["content"]>>>((resolve) => {
      finish = resolve;
    });
    const content = vi
      .fn<FilesApi["content"]>()
      .mockReturnValueOnce(reading)
      .mockResolvedValue({ path: "src/order.ts", kind: "text", size: 12, content: "const b = 3;" });
    const fromThread = keyName === "Enter";
    const app = mount(
      { content, threads: async () => (fromThread ? [arrivingThread] : []) },
      "/conversations/c1",
      { child: "child" },
    );
    try {
      const conversation = await buffer("予約", "詳しくは");
      await openToolGroups(conversation);
      key(conversation, " ", "e");
      await buffer("ファイル", "▸ src");
      act(() => app.controller.focus("main"));
      if (fromThread) {
        await waitFor(() =>
          expect(app.socketMessages()).toContainEqual({
            op: "subscribe",
            topic: "conversation:child",
            after: 2,
          }),
        );
        const tool: Event = {
          type: "tool_use",
          seq: 3,
          createdAt: 1,
          payload: {
            tool_use_id: "read",
            name: "Read",
            input: { file_path: "src/order.ts" },
            parent_tool_use_id: null,
          },
        };
        app.record(tool);
        app.setLastSeq(3);
        app.publish(tool);
        await waitFor(() =>
          expect(conversation.state.doc.toString()).toContain("● Read(src/order.ts)"),
        );
        select(conversation, "● Read(src/order.ts)");
        key(conversation, "Enter");
      } else {
        select(conversation, "詳しくは", "src");
        key(conversation, "g", "f");
      }
      await waitFor(() => expect(content).toHaveBeenCalledTimes(1));
      const change = { ...diff, seq: 3 };
      if (fromThread) {
        app.record(change, "child");
        app.publish(change, "child");
      } else {
        app.record(change);
        app.setLastSeq(3);
        app.publish(change);
        await waitFor(() =>
          expect(conversation.state.doc.toString().match(/1 -old/g)).toHaveLength(2),
        );
      }
      await act(async () =>
        finish({
          path: "src/order.ts",
          kind: "text",
          size: 25,
          content: "const a = 1;\nconst b = 2;",
        }),
      );
      const file = await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
      expect(content).toHaveBeenCalledTimes(1);
      expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
      await act(() => app.controller.command(":e"));
      await waitFor(() => expect(file.state.doc.toString()).toContain("const b = 3;"));
      expect(content).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    } finally {
      app.close();
    }
  },
);

test("取得中にスレッドから別のファイルへ移っても中止した取得を表示しない", async () => {
  let finish!: (value: Awaited<ReturnType<FilesApi["content"]>>) => void;
  const pending = new Promise<Awaited<ReturnType<FilesApi["content"]>>>((resolve) => {
    finish = resolve;
  });
  const content = vi.fn<FilesApi["content"]>(async (_id, path) =>
    path === "src/order.ts"
      ? pending
      : { path, kind: "text", size: 17, content: "# スレッドの資料" },
  );
  const app = mount({ content }, "/conversations/c1", { child: "child" });
  try {
    const conversation = await buffer("予約", "詳しくは");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    await waitFor(() => expect(content).toHaveBeenCalledTimes(1));
    app.record(
      { ...reply, payload: { ...reply.payload, text: "README.md を開いてください。" } },
      "child",
    );
    await act(() => app.controller.navigate("/conversations/child"));
    const thread = await buffer("予約", "README.md を開いてください。");
    expect(content.mock.calls[0][2]?.aborted).toBe(true);
    select(thread, "README.md", "README");
    key(thread, "g", "f");
    const readme = await buffer(/README.md.*読み取り専用/, "スレッドの資料");
    await act(async () =>
      finish({ path: "src/order.ts", kind: "text", size: 12, content: "const b = 2;" }),
    );
    expect(readme.state.doc.toString()).toContain("スレッドの資料");
    expect(screen.queryByRole("region", { name: /src\/order.ts.*読み取り専用/ })).toBeNull();
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    expect(content.mock.calls.map(([, path]) => path)).toEqual(["src/order.ts", "README.md"]);
  } finally {
    app.close();
  }
});

test("履歴でファイルへ戻ると現在の本文を読み、離れていた間の差分は通知しない", async () => {
  const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=1");
  try {
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    select(file, "const b", "b");
    await act(() => app.controller.command(":files order"));
    const results = await buffer("ファイルの名前を検索", "src/order.ts");
    expect(
      screen.getByRole("region", { name: /ファイルの名前を検索/ }).querySelectorAll(".cm-editor"),
    ).toHaveLength(0);
    expect(app.socketMessages()).toContainEqual({ op: "unsubscribe", topic: "conversation:c1" });
    app.changeText("const a = 1;\nconst b = 3;\n");
    const previous = { ...diff, seq: 3 };
    app.record(previous);
    app.setLastSeq(3);
    key(results, "-");
    const reopened = await buffer(/src\/order.ts.*読み取り専用/, "const b = 3");
    const lastSubscribe = () =>
      app
        .socketMessages()
        .filter((message) => message.op === "subscribe")
        .at(-1);
    const after = lastSubscribe()?.after;
    if (after < previous.seq) app.publish(previous);
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    expect(lastSubscribe()?.after).toBe(3);
    expect(caret(reopened)).toEqual({ line: 2, column: 6, text: "const b = 3;" });
    expect(app.api.content).toHaveBeenCalledTimes(2);
  } finally {
    app.close();
  }
});

test("ファイル本文の取得中に届いた差分は取得後も通知する", async () => {
  let finish!: (value: Awaited<ReturnType<FilesApi["content"]>>) => void;
  const reading = new Promise<Awaited<ReturnType<FilesApi["content"]>>>((resolve) => {
    finish = resolve;
  });
  const content = vi.fn<FilesApi["content"]>(() => reading);
  const app = mount({ content }, "/conversations/c1/file?path=src%2Forder.ts&line=2");
  try {
    await waitFor(() => expect(content).toHaveBeenCalledTimes(1));
    const change = { ...diff, seq: 3 };
    app.record(change);
    app.setLastSeq(3);
    app.publish(change);
    await act(async () =>
      finish({
        path: "src/order.ts",
        kind: "text",
        size: 25,
        content: "const a = 1;\nconst b = 2;",
      }),
    );
    await buffer(/src\/order.ts.*読み取り専用/, "const b = 2;");
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
    expect(content).toHaveBeenCalledTimes(1);
  } finally {
    app.close();
  }
});

test("別画面の読み込みを挟んでも Ctrl+o は保存した位置よりジャンプ先を優先する", async () => {
  const app = mount();
  try {
    const conversation = await buffer("予約", "詳しくは");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    key(file, "-");
    const returned = await buffer("予約", "詳しくは");
    select(returned, "最後の行です。");
    await act(() => app.controller.command(":files order"));
    await buffer("ファイルの名前を検索", "src/order.ts");
    await act(() => app.controller.jumpBack());
    const jumped = await buffer("予約", "詳しくは");
    expect(caret(jumped).text).toContain("詳しくは");
  } finally {
    app.close();
  }
});

test("右ツリーから続けてファイルを開くと、Ctrl+o で本文と右の選択を復元する", async () => {
  const app = mount();
  try {
    const conversation = await buffer("予約", "詳しくは");
    key(conversation, " ", "e");
    const tree = await buffer("ファイル", "README.md");
    select(tree, "README.md");
    key(tree, "Enter");
    await buffer(/README.md.*読み取り専用/, "A **bold** word.");
    act(() => app.controller.focus("right"));
    select(tree, "▸ src");
    key(tree, "Enter");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("order.ts"));
    select(tree, "order.ts");
    key(tree, "Enter");
    await buffer(/src\/order.ts.*読み取り専用/, "const a");
    select(tree, "README.md");
    await act(() => app.controller.jumpBack());
    await buffer(/README.md.*読み取り専用/, "A **bold** word.");
    expect(caret(tree).text).toBe("    order.ts");
    expect(document.activeElement).toBe(tree.contentDOM);
  } finally {
    app.close();
  }
});

const bashRun = (seq: number, command: string, content: string): Event[] => [
  {
    type: "tool_use",
    seq,
    createdAt: seq,
    payload: { tool_use_id: command, name: "Bash", input: { command }, parent_tool_use_id: null },
  },
  {
    type: "tool_result",
    seq: seq + 1,
    createdAt: seq + 1,
    payload: { tool_use_id: command, is_error: false, content, truncated: false, bytes: 0 },
  },
];
test.each([
  {
    name: "1 件目だけを開いて",
    open: 1,
    from: "     src/order.ts:2",
    returned: [
      "▾ ツールの実行を隠す (2 件)",
      "● Bash(cat first.log)",
      "  ▾ 結果を隠す (3 行)",
      "  ⎿  first",
      "     src/order.ts:2",
      "     end",
      "● Bash(cat second.log)",
      "  ▸ 結果を表示 (3 行)",
      "次を調べます",
      "▸ ツールの実行を表示 (1 件)",
    ],
  },
  {
    name: "2 件とも開いて 2 件目",
    open: 2,
    from: "     src/order.ts:1",
    returned: [
      "▾ ツールの実行を隠す (2 件)",
      "● Bash(cat first.log)",
      "  ▸ 結果を表示 (3 行)",
      "● Bash(cat second.log)",
      "  ▾ 結果を隠す (3 行)",
      "  ⎿  second",
      "     src/order.ts:1",
      "     last",
      "次を調べます",
      "▸ ツールの実行を表示 (1 件)",
    ],
  },
])(
  "（US-014）$name の結果の本文の行から gf でファイルを会話の横に開き、横のファイルで Ctrl+w o を押して画面いっぱいに開いてから Ctrl+o で戻ると、その結果とそれを含むまとまりだけが開いて同じ本文の行が画面の先頭に置かれる",
  async ({ open, from, returned }) => {
    const app = mount({}, "/conversations/c1", { mainWidth: 40 }, [
      ...bashRun(1, "cat first.log", "first\nsrc/order.ts:2\nend"),
      ...bashRun(3, "cat second.log", "second\nsrc/order.ts:1\nlast"),
      {
        type: "assistant_text",
        seq: 5,
        createdAt: 5,
        payload: { text: "次を調べます", parent_tool_use_id: null },
      },
      ...bashRun(6, "cat third.log", "third"),
    ]);
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    try {
      const conversation = await buffer("予約", "▸ ツールの実行を表示 (2 件)");
      select(conversation, "▸ ツールの実行を表示 (2 件)");
      key(conversation, "Enter");
      await waitFor(() => expect(conversation.state.doc.toString()).toContain("▸ 結果を表示"));
      for (let opened = 0; opened < open; opened += 1) {
        select(conversation, "▸ 結果を表示");
        key(conversation, "Enter");
        await waitFor(() =>
          expect(conversation.state.doc.toString().split("▾ 結果を隠す")).toHaveLength(opened + 2),
        );
      }
      select(conversation, from, "src");
      key(conversation, "g", "f");
      const side = await buffer(/^src\/order.ts 0.0 KB 読み取り専用$/, "const");
      act(() => {
        fireEvent.keyDown(side.contentDOM, { key: "w", ctrlKey: true });
      });
      key(side, "o");
      await waitFor(() => expect(app.url()).toMatch(/^\/conversations\/c1\/file\?/));
      await buffer(/src\/order.ts.*読み取り専用/, "const b");
      scroll.mockClear();
      await act(() => app.controller.jumpBack());
      const back = await buffer("予約", "結果");
      await waitFor(() => expect(back.state.doc.toString()).toBe(returned.join("\n")));
      expect(caret(back).text).toBe(from);
      const top = scroll.mock.calls.findLast(([, options]) => options?.y === "start");
      expect(back.state.doc.lineAt(top![0] as number).number).toBe(caret(back).line);
    } finally {
      scroll.mockRestore();
      app.close();
    }
  },
);

test("消えたファイルをツリーで選ぶと、主に失敗が出てツリーが読み直される", async () => {
  const list = vi
    .fn<FilesApi["list"]>()
    .mockResolvedValueOnce({ files: ["gone.md"], changed: [], truncated: false })
    .mockResolvedValue({ files: ["README.md"], changed: [], truncated: false });
  const app = mount({
    list,
    content: async () => {
      throw new ConversationApiError(404, "not_found", "ファイルがありません: gone.md");
    },
  });
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "gone.md");
    select(tree, "gone.md");
    key(tree, "Enter");
    await buffer(/gone.md.*読み取り専用/, "ファイルがありません: gone.md");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("README.md"));
    expect(tree.state.doc.toString()).not.toContain("gone.md");
  } finally {
    app.close();
  }
});

function openOnServer(respond: () => Response) {
  const requests: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    requests.push({
      url,
      method: init?.method,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    return respond();
  });
  return { open: createFilesApi(fetcher).open, requests };
}

test("（US-066）PC のファイルツリーでファイルかフォルダの行にカーソルを置いて x を押すと、サーバーの Mac でそれが開き、「サーバーの Mac で開きました: <パス>」が出る。メニューの行の x と主のウィンドウの x では何も送らない", async () => {
  const { open, requests } = openOnServer(() => Response.json({ path: "README.md" }));
  const app = mount({ open });
  try {
    const conversation = await buffer("予約", "詳しくは");
    key(conversation, " ", "e");
    const tree = await buffer("ファイル", "README.md");

    select(tree, "AI が変えた箇所");
    key(tree, "x");
    select(tree, "README.md");
    key(conversation, "x");
    key(tree, "x");

    await waitFor(() =>
      expect(app.controller.snapshot().notice).toEqual({
        message: "サーバーの Mac で開きました: README.md",
        kind: "info",
      }),
    );
    expect(requests).toEqual([
      { url: "/api/conversations/c1/files/open", method: "POST", body: { path: "README.md" } },
    ]);
  } finally {
    app.close();
  }
});

test("（US-066）x で開こうとしたファイルが無くなっていると、無いことが表示され、ファイルツリーが更新される", async () => {
  const list = vi
    .fn<FilesApi["list"]>()
    .mockResolvedValueOnce({ files: ["gone.md"], changed: [], truncated: false })
    .mockResolvedValue({ files: ["README.md"], changed: [], truncated: false });
  const { open } = openOnServer(() =>
    Response.json(
      { error: { code: "not_found", message: "ファイルがありません: gone.md" } },
      { status: 404 },
    ),
  );
  const app = mount({ list, open });
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "gone.md");

    select(tree, "gone.md");
    key(tree, "x");

    await waitFor(() => expect(tree.state.doc.toString()).toContain("README.md"));
    expect({
      notice: app.controller.snapshot().notice,
      tree: tree.state.doc.toString().split("\n").slice(1),
    }).toEqual({
      notice: { message: "ファイルがありません: gone.md", kind: "error" },
      tree: ["  README.md"],
    });
  } finally {
    app.close();
  }
});

test("x で開くのが 404 のほかの理由で失敗すると、その文を出し、ツリーは読み直さない", async () => {
  const { open } = openOnServer(() =>
    Response.json(
      { error: { code: "internal", message: "open コマンドで開けませんでした: boom" } },
      { status: 500 },
    ),
  );
  const app = mount({ open });
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "README.md");

    select(tree, "README.md");
    key(tree, "x");

    await waitFor(() =>
      expect(app.controller.snapshot().notice).toEqual({
        message: "open コマンドで開けませんでした: boom",
        kind: "error",
      }),
    );
    await act(async () => {});
    expect(vi.mocked(app.api.list).mock.calls).toHaveLength(1);
  } finally {
    app.close();
  }
});

test("（US-077）Markdownは整えた表示で開き、記号は選択がかかる行にだけ出る", async () => {
  const app = mount({}, "/conversations/c1/file?path=README.md&line=3");
  try {
    const file = await buffer(/README.md.*読み取り専用/, "**bold**");
    const lines = () =>
      Array.from(file.contentDOM.querySelectorAll(".cm-line"), (line) => line.textContent);
    const preview = ["Intro", "", "A bold word.", "[画像: diagram]"];
    expect(caret(file)).toMatchObject({ line: 3 });
    await waitFor(() => expect(lines()).toEqual(preview));
    select(file, "# Intro");
    key(file, "v");
    await waitFor(() =>
      expect(lines()).toEqual(["# Intro", "", "A bold word.", "[画像: diagram]"]),
    );
    expect(
      Array.from(file.contentDOM.querySelectorAll("img[src]"), (image) => [
        image.getAttribute("src"),
        image.getAttribute("referrerpolicy"),
      ]),
    ).toEqual([["https://fixture.test/p.png", "no-referrer"]]);
  } finally {
    app.close();
  }
});

test("（US-077）画像の記法を含む Markdown のファイルを開くと、その行の下に画像が表示される。相対パスの画像は、そのファイルのフォルダから読み込まれる", async () => {
  const source =
    "# 手順\n![変更前](images/before.png) ![変更後](/Users/me/.cache/after.png)\n次の行\n\n| 画面 |\n| --- |\n| ![表](table.png) |";
  const app = mount(
    {
      content: async (_id, path) => ({ path, kind: "text", size: 64, content: source }),
    },
    "/conversations/c1/file?path=docs/guide/README.md",
  );
  try {
    const file = await buffer(/README.md.*読み取り専用/, "次の行");
    const row = await waitFor(() => {
      const found = file.contentDOM.querySelector(".cm-md-images");
      expect(found).not.toBeNull();
      return found!;
    });
    const lineTexts = () =>
      Array.from(file.contentDOM.querySelectorAll(".cm-line"), (line) => line.textContent);

    expect(row.previousElementSibling?.textContent).toBe("[画像: 変更前] [画像: 変更後]");
    expect(
      Array.from(row.querySelectorAll("img"), (image) => [
        image.alt,
        image.getAttribute("src"),
        image.getAttribute("referrerpolicy"),
      ]),
    ).toEqual([
      ["変更前", "/api/conversations/c1/files/image?path=docs%2Fguide%2Fimages%2Fbefore.png", null],
      ["変更後", "/api/local-images?path=%2FUsers%2Fme%2F.cache%2Fafter.png", null],
    ]);
    expect(lineTexts().slice(0, 3)).toEqual(["手順", "[画像: 変更前] [画像: 変更後]", "次の行"]);
    const cellImage = file.contentDOM.querySelector<HTMLImageElement>(
      '.cm-md-cell-image img[alt="表"]',
    )!;
    expect(cellImage.getAttribute("src")).toBe(
      "/api/conversations/c1/files/image?path=docs%2Fguide%2Ftable.png",
    );
    expect(lineTexts()).toHaveLength(file.state.doc.lines);

    Object.defineProperty(cellImage, "naturalWidth", { value: 1024 });
    Object.defineProperty(cellImage, "naturalHeight", { value: 512 });
    act(() => {
      fireEvent.load(cellImage);
    });
    await waitFor(() => {
      const cell = file.contentDOM.querySelector<HTMLElement>(".cm-file-table-cell:has(img)")!;
      const lineSize = Number.parseFloat(getComputedStyle(cell.closest(".cm-line")!).fontSize);
      const style = cell.getAttribute("style") ?? "";
      expect(Number(/--cell-width: *([\d.]+)em/.exec(style)?.[1])).toBeCloseTo(
        512 / lineSize + 28 / lineSize + 0.1,
        6,
      );
    });

    act(() => {
      fireEvent.error(row.querySelector('img[alt="変更前"]')!);
    });
    expect(row.querySelector(".cm-image-missing")?.textContent).toBe("画像が見つかりません");
  } finally {
    app.close();
  }
});

test("rgの空白を含む式をそのまま送り、一致の行と桁へ移る", async () => {
  const app = mount();
  try {
    await buffer("予約", "詳しくは");
    await act(() => app.controller.command(":rg  const  b "));
    const results = await buffer("ファイルの中身を検索", "src/order.ts:2:  const b = 2;");
    expect(
      screen.getByRole("region", { name: "ファイルの中身を検索" }).querySelectorAll(".cm-editor"),
    ).toHaveLength(0);
    expect(app.api.search).toHaveBeenCalledWith(
      "c1",
      "content",
      " const  b ",
      expect.any(AbortSignal),
    );
    key(results, "Enter");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(caret(file)).toEqual({ line: 2, column: 6, text: "const b = 2;" });
  } finally {
    app.close();
  }
});

test("作業場所内のdiffが配信されても再読込せず、:eまで元の本文と行を保つ", async () => {
  const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=2");
  try {
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b = 2");
    await waitFor(() =>
      expect(app.socketMessages()).toContainEqual({
        op: "subscribe",
        topic: "conversation:c1",
        after: 2,
      }),
    );
    app.changeText("const a = 1;\nconst b = 3;\n");
    app.publish({ ...diff, seq: 3 });
    expect(
      await screen.findByText("AI がこのファイルを変えました。:e で読み直します"),
    ).toBeVisible();
    expect(file.state.doc.toString()).toContain("const b = 2");
    expect(app.api.content).toHaveBeenCalledTimes(1);
    await act(() => app.controller.command(":e"));
    await waitFor(() => expect(file.state.doc.toString()).toContain("const b = 3"));
    expect(caret(file).line).toBe(2);
    expect(screen.queryByText("AI がこのファイルを変えました。:e で読み直します")).toBeNull();
  } finally {
    app.close();
  }
});

test("差分には概要・合計・省略を表示し、削除行を開くと新しい側の位置に移る", async () => {
  const app = mount({}, "/conversations/c1/changes");
  try {
    const view = await buffer("AI が変えた箇所", "-before");
    expect(view.state.doc.toString()).toContain(
      "コマンド (Bash など) で変えたファイルは含みません",
    );
    expect(view.state.doc.toString()).toContain("src/order.ts  追加 1 行、削除 1 行");
    expect(
      screen.getByRole("region", { name: "AI が変えた箇所" }).querySelectorAll(".cm-editor"),
    ).toHaveLength(0);
    expect(view.state.doc.toString()).toContain("(差分が大きいため、一部を省いています)");
    key(view, " ", "q");
    const denied = await screen.findByRole("alert");
    expect(denied).toBeVisible();
    expect(denied.textContent).toBe("! 差分には、会話かファイルの表示で質問と指示を付けてください");
    key(view, " ", "c");
    expect(app.controller.snapshot().notice).toEqual({
      message: "差分には、会話かファイルの表示で質問と指示を付けてください",
      kind: "error",
    });
    select(view, "-before");
    key(view, "Enter");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(caret(file).line).toBe(2);
  } finally {
    app.close();
  }
});

test("（US-049）AI が変えた箇所の差分で、削除した行と追加した行が続くかたまりでは、行の中で変わった語や記号だけが濃い地の色になる", async () => {
  const app = mount(
    {
      changes: async () => ({
        files: [
          {
            path: "src/order.ts",
            added: 1,
            removed: 1,
            changes: [
              {
                seq: 2,
                createdAt: 0,
                change: "edit",
                truncated: false,
                hunks: [
                  {
                    oldStart: 1,
                    oldLines: 1,
                    newStart: 1,
                    newLines: 1,
                    lines: [
                      "-在庫は出荷時に減らす。",
                      "+在庫は予約の作成時に引き当て、出荷時に減らす。",
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    },
    "/conversations/c1/changes",
  );
  try {
    const view = await buffer("AI が変えた箇所", "在庫は出荷時に減らす。");
    const rows = [...view.contentDOM.querySelectorAll('[role="option"]')].map((row) => ({
      text: row.querySelector(".item-text")?.textContent,
      strong: [...row.querySelectorAll(".bg-add-strong, .bg-del-strong")].map(
        (span) => span.textContent,
      ),
    }));

    expect(rows).toContainEqual({ text: "1 -在庫は出荷時に減らす。", strong: [] });
    expect(rows).toContainEqual({
      text: "1 +在庫は予約の作成時に引き当て、出荷時に減らす。",
      strong: ["予約の作成時に引き当て、"],
    });
  } finally {
    app.close();
  }
});

test("差分の編集行のEnterで元の会話の記録へ移る", async () => {
  const app = mount({}, "/conversations/c1/changes");
  try {
    const view = await buffer("AI が変えた箇所", "-before");
    select(view, " 編集");
    key(view, "Enter");
    const conversation = await buffer("予約", "1 -old");
    expect(caret(conversation).text).toBe("1 -old");
    select(conversation, "最後の行です。");
    expect(caret(conversation).text).toBe("最後の行です。");
    await act(() => app.controller.command(":files order"));
    const results = await buffer("ファイルの名前を検索", "src/order.ts");
    key(results, "-");
    const returned = await buffer("予約", "1 -old");
    expect(caret(returned).text).toBe("最後の行です。");
  } finally {
    app.close();
  }
});

test("名前検索の結果を選ぶとファイルを開き、戻ると検索結果とカーソルを復元する", async () => {
  const app = mount();
  try {
    await buffer("予約", "詳しくは");
    await act(() => app.controller.command(":files order ts"));
    const results = await buffer("ファイルの名前を検索", "src/order.ts");
    expect(caret(results).text).toBe("src/order.ts");
    key(results, "Enter");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const a");
    key(file, "-");
    const returned = await buffer("ファイルの名前を検索", "src/order.ts");
    expect(caret(returned).text).toBe("src/order.ts");
    expect(app.api.search).toHaveBeenCalledTimes(1);
  } finally {
    app.close();
  }
});

test("二つ目の検索は先の通信を止め、先の応答が後着しても画面を入れ替えない", async () => {
  type Result = Awaited<ReturnType<FilesApi["search"]>>;
  let finish!: (value: Result) => void;
  const old = new Promise<Result>((resolve) => {
    finish = resolve;
  });
  let previous: AbortSignal | undefined;
  const search = vi.fn<FilesApi["search"]>(async (_id, _mode, query, signal) => {
    if (query === "old" && !previous) {
      previous = signal;
      return old;
    }
    return { mode: "name", query, matches: [{ path: "latest.md" }], truncated: false };
  });
  const app = mount({ search });
  try {
    await buffer("予約", "詳しくは");
    await act(() => app.controller.command(":files old"));
    await waitFor(() => expect(previous).toBeDefined());
    await act(() => app.controller.command(":files old"));
    expect(previous?.aborted).toBe(true);
    await act(() => app.controller.command(":files latest"));
    const current = await buffer("ファイルの名前を検索", "latest.md");
    expect(previous?.aborted).toBe(true);
    await act(async () =>
      finish({
        mode: "name",
        query: "old",
        matches: [{ path: "stale.md" }],
        truncated: false,
      }),
    );
    expect(current.state.doc.toString()).toContain("latest.md");
    expect(current.state.doc.toString()).not.toContain("stale.md");
  } finally {
    app.close();
  }
});

test("スレッドの差分も開いているファイルの通知対象にし、離れると購読を解除する", async () => {
  const threads: Awaited<ReturnType<FilesApi["threads"]>> = [
    {
      id: "child",
      title: null,
      stockId: "stock",
      runState: "idle",
      closedAt: null,
      lastActivityAt: null,
      latestAnswer: null,
      unread: false,
      quote: {
        kind: "conversation",
        mode: "line",
        text: "対象",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 2 },
      },
    },
  ];
  const app = mount(
    { threads: async () => threads },
    "/conversations/c1/file?path=src%2Forder.ts&line=2",
    { child: "child" },
  );
  try {
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    expect(app.socketMessages()).toContainEqual({
      op: "subscribe",
      topic: "conversation:child",
      after: 2,
    });
    app.publish({ ...diff, seq: 1 }, "child");
    expect(screen.queryByText(/AI がこのファイルを変えました/)).toBeNull();
    app.publish({ ...diff, seq: 3 }, "child");
    expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
    expect(file.state.doc.toString()).toContain("const b");
    await act(() => app.controller.navigate("/conversations/c1"));
    await buffer("予約", "詳しくは");
    expect(app.socketMessages()).toContainEqual({ op: "unsubscribe", topic: "conversation:child" });
  } finally {
    app.close();
  }
});

test("作成の配信が続いてもツリーを一度だけ読み直す", async () => {
  const scheduled = new Set<() => void>();
  const list = vi
    .fn<FilesApi["list"]>()
    .mockResolvedValueOnce({ files: ["README.md"], changed: [], truncated: false })
    .mockResolvedValue({
      files: ["README.md", "new.md", "next.md"],
      changed: ["new.md", "next.md"],
      truncated: false,
    });
  const app = mount({ list }, "/conversations/c1", { scheduled });
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "README.md");
    app.publish({
      ...diff,
      seq: 3,
      payload: { ...diff.payload, path: "new.md", change: "create" },
    });
    app.publish({
      ...diff,
      seq: 4,
      payload: { ...diff.payload, path: "next.md", change: "create" },
    });
    expect(scheduled.size).toBe(1);
    expect(list).toHaveBeenCalledTimes(1);
    act(() => {
      scheduled.forEach((run) => run());
      scheduled.clear();
    });
    await waitFor(() => expect(tree.state.doc.toString()).toContain("next.md"));
    expect(tree.state.doc.toString()).toContain("new.md");
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    app.close();
  }
});

test.each(["rg", "files"])("同じ %s 検索を再実行しても古い履歴の結果は残る", async (command) => {
  let path = "src/order.ts";
  const search = vi.fn<FilesApi["search"]>(async (_id, mode, query) =>
    mode === "name"
      ? { mode, query, matches: [{ path }], truncated: false }
      : {
          mode,
          query,
          matches: [{ path, line: 2, col: 6, text: "const b" }],
          truncated: false,
          timedOut: false,
        },
  );
  const app = mount({ search });
  try {
    await buffer("予約", "詳しくは");
    await act(() => app.controller.command(`:${command} order`));
    const title = command === "rg" ? "ファイルの中身を検索" : "ファイルの名前を検索";
    await buffer(title, "src/order.ts");
    path = "revised.ts";
    await act(() => app.controller.command(`:${command} order`));
    const after = await buffer(title, "revised.ts");
    expect(after.state.doc.toString()).not.toContain("src/order.ts");
    key(after, "-");
    const history = await buffer(title, "src/order.ts");
    expect(caret(history).text).toContain("src/order.ts");
    expect(search).toHaveBeenCalledTimes(2);
  } finally {
    app.close();
  }
});

test("ファイルの差分メニューは削除済みの差分も数え、印は現在あるファイルだけに付く", async () => {
  const app = mount({
    list: async () => ({ files: ["still.ts"], changed: [], truncated: false }),
    changes: async () => ({ files: [{ path: "deleted.ts", added: 0, removed: 1, changes: [] }] }),
  });
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "AI が変えた箇所 (1 ファイル)");
    expect(tree.state.doc.toString()).not.toContain("deleted.ts");
    expect([...tree.dom.querySelectorAll(".item-mark")].map((mark) => mark.textContent)).toEqual(
      tree.state.doc
        .toString()
        .split("\n")
        .map(() => ""),
    );
    key(tree, "Enter");
    await buffer("AI が変えた箇所", "deleted.ts");
  } finally {
    app.close();
  }
});

test.each(["gap", "resync"])(
  "ファイルを表示中の %s で欠けた編集を API から復旧する",
  async (kind) => {
    const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=2");
    try {
      const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
      await waitFor(() =>
        expect(app.socketMessages()).toContainEqual({
          op: "subscribe",
          topic: "conversation:c1",
          after: 2,
        }),
      );
      app.record({ ...diff, seq: 3 });
      if (kind === "resync")
        app.receive({ type: "resync", topic: "conversation:c1", seq: 3, payload: { last_seq: 3 } });
      else {
        const later = { ...reply, seq: 4 };
        app.record(later);
        app.publish(later);
      }
      expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
      expect(file.state.doc.toString()).toContain("const b");
      expect(app.api.content).toHaveBeenCalledTimes(1);
    } finally {
      app.close();
    }
  },
);

const arrivingThread: Awaited<ReturnType<FilesApi["threads"]>>[number] = {
  id: "child",
  title: "修正確認",
  stockId: "stock",
  runState: "idle",
  closedAt: null,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
  quote: {
    kind: "conversation",
    mode: "line",
    text: "対象",
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 0, col: 2 },
  },
};

test.each(["通知", "再接続"])(
  "表示中に %s で発見したスレッドの変更は、購読より前でも通知する",
  async (discovery) => {
    let threads: (typeof arrivingThread)[] = [];
    const app = mount(
      { threads: async () => threads },
      "/conversations/c1/file?path=src%2Forder.ts&line=2",
      { child: "child" },
    );
    try {
      const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
      if (discovery === "再接続") app.disconnect();
      threads = [arrivingThread];
      app.record(reply, "child");
      app.record(diff, "child");
      if (discovery === "再接続") app.reconnect();
      else
        app.receive({
          topic: "conversation:c1",
          seq: 2,
          type: "changed",
          payload: { parts: ["threads"] },
        });
      const subscriptions = () =>
        app
          .socketMessages()
          .filter((entry) => entry.op === "subscribe" && entry.topic === "conversation:child");
      await waitFor(() => expect(subscriptions()).toHaveLength(1));
      for (const event of [reply, diff])
        if (event.seq > subscriptions()[0].after) app.publish(event, "child");
      expect(await screen.findByText(/AI がこのファイルを変えました/)).toBeVisible();
      expect(file.state.doc.toString()).toContain("const b");
      expect(
        app
          .socketMessages()
          .filter((entry) => entry.op === "shown")
          .at(-1)?.topics,
      ).toEqual([]);
    } finally {
      app.close();
    }
  },
);

test("自動リンクは選択がかかる行以外で山括弧を隠し、インラインと参照リンクは文字を残す", async () => {
  const content = [
    "# Links",
    "<https://fixture.test/docs>",
    "<help@fixture.test>",
    "[読む](https://fixture.test/reference)",
    "[参照リンク][docs]",
    "",
    "[docs]: https://fixture.test",
  ].join("\n");
  const app = mount(
    {
      async content(_id, path) {
        return { path, kind: "text", size: content.length, content };
      },
    },
    "/conversations/c1/file?path=README.md&line=1",
  );
  try {
    const file = await buffer(/README.md.*読み取り専用/, "<https://fixture.test/docs>");
    const rendered = () => Array.from(file.contentDOM.querySelectorAll(".cm-line"));
    expect(rendered()[3].textContent).toBe("読む");
    expect(rendered()[4].textContent).toBe("参照リンク");
    select(file, "<https://fixture.test/docs>");
    key(file, "v");
    expect(caret(file).line).toBe(2);
    expect(rendered()[1].textContent).toBe("<https://fixture.test/docs>");
    key(file, "Escape");
    select(file, "# Links");
    expect(caret(file).line).toBe(1);
    expect(
      rendered()
        .slice(1, 3)
        .map((line) => line.textContent),
    ).toEqual(["https://fixture.test/docs", "help@fixture.test"]);
  } finally {
    app.close();
  }
});

test("裸のGFMリンクにもリンク色が付き通常のリンクと同じように見える", async () => {
  const content = "# Links\nhttps://fixture.test/docs\n[読む](https://fixture.test/reference)";
  const app = mount(
    {
      async content(_id, path) {
        return { path, kind: "text", size: content.length, content };
      },
    },
    "/conversations/c1/file?path=README.md&line=1",
  );
  try {
    const file = await buffer(/README.md.*読み取り専用/, "https://fixture.test/docs");
    const highlighted = () =>
      Array.from(file.contentDOM.querySelectorAll(".cm-file-link"), (el) => el.textContent);
    expect(highlighted()).toEqual(["https://fixture.test/docs", "読む"]);
  } finally {
    app.close();
  }
});

test.each([{ name: "単独CR", separator: "\r" }])(
  "改行が$nameのファイルを読み直しても選んだ行を保つ",
  async ({ separator }) => {
    let raw = ["first", "original", "third"].join(separator);
    const app = mount(
      {
        async content(_id, path) {
          return { path, size: raw.length, kind: "text", content: raw.replaceAll("\r\n", "\n") };
        },
      },
      "/conversations/c1/file?path=src%2Forder.ts&line=1",
    );
    try {
      const file = await buffer(/src\/order.ts.*読み取り専用/, "original");
      expect(file.state.doc.toString()).toContain("original");
      await act(() => app.controller.command(":2"));
      const before = caret(file);
      raw = ["first", "changed", "third"].join(separator);
      await act(() => app.controller.command(":e"));
      await waitFor(() => expect(file.state.doc.toString()).toContain("changed"));
      expect({ before, after: caret(file) }).toEqual({
        before: { line: 2, column: 0, text: "original" },
        after: { line: 2, column: 0, text: "changed" },
      });
    } finally {
      app.close();
    }
  },
);

const sideTitle = /^src\/order.ts 0.0 KB 読み取り専用$/;
const marked = (title: string | RegExp) =>
  screen.getByRole("region", { name: title }).querySelector(":scope > div > span.bg-accent") !==
  null;
async function openSide() {
  const conversation = await buffer("予約", "詳しくは");
  select(conversation, "詳しくは", "src");
  key(conversation, "g", "f");
  const side = await buffer(sideTitle, "const b");
  return { conversation, side };
}
function ctrl(view: EditorView, letter: string) {
  act(() => {
    fireEvent.keyDown(view.contentDOM, { key: letter, ctrlKey: true });
  });
}

test("（US-049）会話の横に開いたファイルと会話のあいだを Ctrl+w h / Ctrl+w l で移ると、操作中の側の見出しに印が付く", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { conversation, side } = await openSide();
    const opened = [app.url(), caret(side).line, marked(sideTitle), marked("予約")];
    ctrl(side, "w");
    key(side, "h");
    const left = [marked(sideTitle), marked("予約"), document.activeElement];
    ctrl(conversation, "w");
    key(conversation, "l");

    expect([opened, left, [marked(sideTitle), document.activeElement]]).toEqual([
      ["/conversations/c1", 2, true, false],
      [false, true, conversation.contentDOM],
      [true, side.contentDOM],
    ]);
  } finally {
    app.close();
  }
});

test("分割ウィンドウを 2 つにしても、横のファイルを開いた分割ウィンドウに戻ると横のファイルが同じ行で操作中になる", async () => {
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await openSide();
    await act(async () => {
      await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    const [first, second] = app.controller.splitWindows.ids();
    await buffer("見積もり", "詳しくは");
    act(() => {
      app.controller.focusSplit(first);
    });
    const returned = await buffer(sideTitle, "const b");
    await waitFor(() => expect(document.activeElement).toBe(returned.contentDOM));
    expect({
      otherSplit: second !== first,
      split: app.controller.snapshot().splitId,
      active: app.controller.snapshot().active,
      caret: caret(returned).line,
      visible: screen.getByRole("region", { name: sideTitle }) !== null,
    }).toEqual({
      otherSplit: true,
      split: first,
      active: "side",
      caret: 2,
      visible: true,
    });
  } finally {
    app.close();
  }
});

test("背景の分割ウィンドウの会話をマウントしても、操作中の分割ウィンドウが横のファイルを操作中のままである", async () => {
  const storage = new Map<string, string>();
  storage.set(
    "mantra:positions:v1",
    JSON.stringify({
      positions: [],
      screens: [
        [
          "/conversations/c1",
          {
            right: { current: null, stack: [] },
            active: "side",
          },
        ],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [["c1", { path: "src/order.ts" }]],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/conversations/c1", active: "side" },
          { id: "w2", url: "/conversations/c2", active: "main" },
        ],
      },
    }),
  );
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    storage,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await waitFor(() => expect(screen.getByRole("region", { name: "見積もり" })).toBeVisible());
    await waitFor(() => expect(screen.getByRole("region", { name: sideTitle })).toBeVisible());
    expect({
      split: app.controller.snapshot().splitId,
      active: app.controller.snapshot().active,
    }).toEqual({ split: "w1", active: "side" });
  } finally {
    app.close();
  }
});

test("背景の分割ウィンドウで横のファイルが復元できなくても、操作中の分割ウィンドウの active を変えずにその store を閉じる", async () => {
  const storage = new Map<string, string>();
  storage.set(
    "mantra:positions:v1",
    JSON.stringify({
      positions: [],
      screens: [
        [
          "/conversations/c1",
          {
            right: { current: null, stack: [] },
            active: "side",
          },
        ],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [
        ["c1", { path: "src/order.ts" }],
        ["c2", { path: "src/order.ts" }],
      ],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/conversations/c1", active: "side" },
          { id: "w2", url: "/conversations/c2", active: "main" },
        ],
      },
    }),
  );
  const app = mount(
    {
      content: vi.fn<FilesApi["content"]>(async (id, path) => {
        if (id === "c2") throw new Error("読み込めません");
        return { path, kind: "text", size: 32, content: "const a = 1;\nconst b = 2;\n" };
      }),
    },
    "/conversations/c1",
    { mainWidth: 40, storage, other: { id: "c2", title: "見積もり" } },
  );
  try {
    await waitFor(() => expect(screen.getByRole("region", { name: "見積もり" })).toBeVisible());
    await waitFor(() =>
      expect(screen.getAllByRole("region", { name: /^src\/order\.ts/ })).toHaveLength(1),
    );
    expect({
      split: app.controller.snapshot().splitId,
      active: app.controller.snapshot().active,
    }).toEqual({ split: "w1", active: "side" });
  } finally {
    app.close();
  }
});

test("分割ウィンドウの横のファイルの見出しをマウスで押すと、その分割ウィンドウと横のファイルへフォーカスを移す", async () => {
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await openSide();
    await act(async () => {
      await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    const [first, second] = app.controller.splitWindows.ids();
    fireEvent.mouseDown(screen.getByRole("heading", { name: sideTitle }));
    expect({
      otherSplit: second !== first,
      split: app.controller.snapshot().splitId,
      active: app.controller.snapshot().active,
    }).toEqual({ otherSplit: true, split: first, active: "side" });
  } finally {
    app.close();
  }
});

test.each([
  [40, "side"],
  [0, "main"],
] as const)(
  "横のファイルの記憶がある分割ウィンドウへフォーカスを移すと、幅が %i のときは操作中のウィンドウが %s になる",
  async (mainWidth, expected) => {
    const storage = new Map<string, string>();
    storage.set(
      "mantra:positions:v1",
      JSON.stringify({
        positions: [],
        screens: [],
        commands: [],
        jumps: [],
        rightWidth: 23,
        treeOpen: true,
        sideFiles: [["c2", { path: "src/order.ts" }]],
        sideRatio: 0.5,
        window: {
          layout: {
            kind: "split",
            direction: "horizontal",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: "w2" },
            ],
          },
          focused: "w1",
          splits: [
            { id: "w1", url: "/conversations/c1", active: "main" },
            { id: "w2", url: "/conversations/c2", active: "side" },
          ],
        },
      }),
    );
    const app = mount({}, "/conversations/c1", {
      mainWidth,
      storage,
      other: { id: "c2", title: "見積もり" },
    });
    try {
      act(() => {
        app.controller.focusSplit("w2");
      });
      expect({
        split: app.controller.snapshot().splitId,
        active: app.controller.snapshot().active,
      }).toEqual({ split: "w2", active: expected });
    } finally {
      app.close();
    }
  },
);

test.each(["q", "-", ":q", "見出しの閉じるボタン"])(
  "（US-049）会話の横のファイルで %s を押すと横のファイルが閉じ、会話が主のウィンドウいっぱいに戻る",
  async (name) => {
    const app = mount({}, "/conversations/c1", { mainWidth: 40 });
    try {
      const { conversation, side } = await openSide();
      key(side, " ", "e");
      const tree = await buffer("ファイル", "▸ src");
      ctrl(tree, "w");
      key(tree, "h");
      await waitFor(() => expect(document.activeElement).toBe(side.contentDOM));
      if (name === ":q") {
        act(() => app.controller.openCommand("q"));
        const command = screen.getByRole("textbox", { name: "コマンド" });
        await act(async () => fireEvent.keyDown(command, { key: "Enter" }));
      } else if (name === "見出しの閉じるボタン")
        fireEvent.click(
          within(screen.getByRole("region", { name: sideTitle })).getByRole("button", {
            name: "横のファイルを閉じる",
          }),
        );
      else key(side, name);

      await waitFor(() => expect(screen.queryByRole("region", { name: sideTitle })).toBeNull());
      expect([
        app.url(),
        document.activeElement,
        screen.getByRole("region", { name: "ファイル" }) !== null,
      ]).toEqual(["/conversations/c1", conversation.contentDOM, true]);
    } finally {
      app.close();
    }
  },
);

test("会話のウィンドウで Ctrl+w o を押すと、横のファイルだけを閉じ、フォーカスは会話のまま残る", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { conversation, side } = await openSide();
    ctrl(side, "w");
    key(side, "h");
    ctrl(conversation, "w");
    key(conversation, "o");

    await waitFor(() => expect(screen.queryByRole("region", { name: sideTitle })).toBeNull());
    expect([app.url(), document.activeElement]).toEqual([
      "/conversations/c1",
      conversation.contentDOM,
    ]);
  } finally {
    app.close();
  }
});

test("右のウィンドウのファイルツリーで Ctrl+w o を押しても、横のファイルは閉じず、フォーカスはツリーに残る", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { side } = await openSide();
    key(side, " ", "e");
    const tree = await buffer("ファイル", "▸ src");
    await waitFor(() => expect(document.activeElement).toBe(tree.contentDOM));
    ctrl(tree, "w");
    key(tree, "o");

    expect([
      screen.getByRole("region", { name: sideTitle }) !== null,
      document.activeElement,
    ]).toEqual([true, tree.contentDOM]);
  } finally {
    app.close();
  }
});

test("横のファイルで i を押すと会話の入力欄が開き、Ctrl+w k で横のファイルへ戻る", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { side } = await openSide();
    key(side, "i");
    await waitFor(() => expect(app.controller.snapshot().active).toBe("prompt"));
    const prompt = document.activeElement!;
    const opened = app.controller.snapshot().prompt !== null;
    for (const init of [{ key: "Escape" }, { key: "w", ctrlKey: true }, { key: "k" }])
      act(() => {
        fireEvent.keyDown(prompt, init);
      });

    expect(opened).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(side.contentDOM));
  } finally {
    app.close();
  }
});

test("（US-049）会話の横のファイルで Ctrl+w o を押すと、そのファイルが画面いっぱいに開き、Ctrl+o で会話に戻る", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { side } = await openSide();
    ctrl(side, "w");
    key(side, "o");
    const full = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    const opened = [app.url(), caret(full).line, screen.queryByRole("region", { name: "予約" })];
    await act(() => app.controller.jumpBack());
    const back = await buffer("予約", "詳しくは");

    expect([opened, caret(back).text, screen.queryByRole("region", { name: sideTitle })]).toEqual([
      ["/conversations/c1/file?path=src%2Forder.ts&line=2", 2, null],
      "詳しくは (`src/order.ts:2`) です。",
      null,
    ]);
  } finally {
    app.close();
  }
});

test("（US-049）会話の横のファイルで Ctrl+o を押すと、横のファイルを開いたまま、会話の gf を押した行へ戻る", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    const { conversation, side } = await openSide();
    key(side, "j");
    await act(() => app.controller.jumpBack());

    expect([
      app.url(),
      document.activeElement,
      caret(conversation).text,
      screen.getByRole("region", { name: sideTitle }) !== null,
    ]).toEqual([
      "/conversations/c1",
      conversation.contentDOM,
      "詳しくは (`src/order.ts:2`) です。",
      true,
    ]);
  } finally {
    app.close();
  }
});

test("（US-049）会話の横にファイルを出しているときに AI がそのファイルを書き換えると、横のファイルが自動で読み直され、カーソルは同じ行番号に残る", async () => {
  const timers = new Set<() => void>();
  const app = mount({}, "/conversations/c1", { mainWidth: 40, halfSecond: timers });
  try {
    await openSide();
    const reads = vi.mocked(app.api.content).mock.calls.length;
    app.changeText("const a = 1;\nconst b = 10;\nconst c = 3;\n");
    for (const seq of [3, 4]) {
      const change = { ...diff, seq };
      app.record(change);
      app.setLastSeq(seq);
      app.publish(change);
    }
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));
    const reloaded = await buffer(sideTitle, "const b = 10;");

    expect([
      vi.mocked(app.api.content).mock.calls.length - reads,
      caret(reloaded),
      app.controller.snapshot().notice,
    ]).toEqual([
      1,
      { line: 2, column: 0, text: "const b = 10;" },
      { message: "AI が変えた中身を読み直しました: src/order.ts", kind: "info" },
    ]);
  } finally {
    app.close();
  }
});

test("横のファイルを AI の変更で自動で読み直すと、ストックの一覧も読み直す", async () => {
  const timers = new Set<() => void>();
  const list = vi.fn<StockApi["list"]>(async () => []);
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    halfSecond: timers,
    stock: stockApi({ list }),
  });
  try {
    await openSide();
    const listed = list.mock.calls.length;
    app.changeText("const a = 1;\nconst b = 10;\n");
    const change = { ...diff, seq: 3 };
    app.record(change);
    app.setLastSeq(3);
    app.publish(change);
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));
    await buffer(sideTitle, "const b = 10;");

    await waitFor(() => expect(list.mock.calls.length).toBe(listed + 1));
  } finally {
    app.close();
  }
});

test("横のファイルを Visual モードで選んでいる途中に AI が変えると、読み直しを待ち、Visual モードを抜けたときに読み直す", async () => {
  const timers = new Set<() => void>();
  const app = mount({}, "/conversations/c1", { mainWidth: 40, halfSecond: timers });
  try {
    const { side } = await openSide();
    const reads = vi.mocked(app.api.content).mock.calls.length;
    key(side, "v");
    app.changeText("const a = 1;\nconst b = 20;\n");
    const change = { ...diff, seq: 3 };
    app.record(change);
    app.setLastSeq(3);
    app.publish(change);
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));
    const during = vi.mocked(app.api.content).mock.calls.length - reads;
    key(side, "Escape");
    await buffer(sideTitle, "const b = 20;");

    expect([during, vi.mocked(app.api.content).mock.calls.length - reads]).toEqual([0, 1]);
  } finally {
    app.close();
  }
});

test("横のファイルの自動の読み直しでファイルが無くなっていると、横のファイルの中身が「ファイルがありません」に替わる", async () => {
  const timers = new Set<() => void>();
  const app = mount({}, "/conversations/c1", { mainWidth: 40, halfSecond: timers });
  try {
    await openSide();
    vi.mocked(app.api.content).mockRejectedValue(
      new ConversationApiError(404, "not_found", "ファイルがありません: src/order.ts"),
    );
    const change = { ...diff, seq: 3 };
    app.record(change);
    app.setLastSeq(3);
    app.publish(change);
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));
    const side = await buffer(/^src\/order.ts 読み取り専用$/, "ファイルがありません");

    expect(side.state.doc.toString()).toBe("ファイルがありません: src/order.ts");
  } finally {
    app.close();
  }
});

test("（US-049）会話の横にファイルを開いたまま再読み込みすると、同じファイルが同じ行で会話の横に開き直る", async () => {
  const storage = new Map<string, string>();
  const first = mount({}, "/conversations/c1", { mainWidth: 40, storage });
  try {
    await openSide();
  } finally {
    first.close();
  }
  const reloaded = mount({}, "/conversations/c1", { mainWidth: 40, storage });
  try {
    const side = await buffer(sideTitle, "const b");
    await waitFor(() => expect(document.activeElement).toBe(side.contentDOM));
    expect({
      line: caret(side).line,
      active: reloaded.controller.snapshot().active,
    }).toEqual({ line: 2, active: "side" });
  } finally {
    reloaded.close();
  }
});

test("画面の記憶から戻した横のファイルを開けなかったときは、主のウィンドウが操作中になる", async () => {
  const storage = new Map<string, string>();
  let missing = false;
  const content = vi.fn<FilesApi["content"]>(async (_id, path) => {
    if (missing) throw new ConversationApiError(404, "not_found", "ファイルがありません: " + path);
    return {
      path,
      kind: "text",
      size: 32,
      content: path.endsWith(".md") ? "# Intro\n\nhello\n" : "const a = 1;\nconst b = 2;\n",
    };
  });
  const first = mount({ content }, "/conversations/c1", { mainWidth: 40, storage });
  try {
    await openSide();
    await waitFor(() => expect(first.controller.snapshot().active).toBe("side"));
  } finally {
    first.close();
  }
  missing = true;
  const reloaded = mount({ content }, "/conversations/c1", { mainWidth: 40, storage });
  try {
    const conversation = await buffer("予約", "詳しくは");
    await waitFor(() => expect(document.activeElement).toBe(conversation.contentDOM));
    expect({
      active: reloaded.controller.snapshot().active,
      side: screen.queryByRole("region", { name: sideTitle }),
      notice: reloaded.controller.snapshot().notice,
    }).toEqual({
      active: "main",
      side: null,
      notice: { message: "ファイルがありません: src/order.ts", kind: "error" },
    });
  } finally {
    reloaded.close();
  }
});

test("横のファイルの読み込み中に別のウィンドウへ移り、横のファイルを開けなかったときは、移った先のウィンドウが操作中のままになる", async () => {
  const storage = new Map<string, string>();
  let hold = false;
  let rejectRestore!: (error: unknown) => void;
  const content = vi.fn<FilesApi["content"]>(async (_id, path) => {
    if (hold) {
      hold = false;
      await new Promise<void>((_resolve, reject) => {
        rejectRestore = reject;
      });
    }
    return {
      path,
      kind: "text",
      size: 32,
      content: path.endsWith(".md") ? "# Intro\n\nhello\n" : "const a = 1;\nconst b = 2;\n",
    };
  });
  const first = mount({ content }, "/conversations/c1", { mainWidth: 40, storage });
  try {
    await openSide();
    await waitFor(() => expect(first.controller.snapshot().active).toBe("side"));
  } finally {
    first.close();
  }
  hold = true;
  const before = content.mock.calls.length;
  const reloaded = mount({ content }, "/conversations/c1", { mainWidth: 40, storage });
  try {
    await waitFor(() => expect(content.mock.calls.length).toBeGreaterThan(before));
    act(() => reloaded.controller.openRight({ view: "file-tree", target: "c1" }));
    expect(reloaded.controller.snapshot().active).toBe("right");
    await act(async () => {
      rejectRestore(
        new ConversationApiError(404, "not_found", "ファイルがありません: src/order.ts"),
      );
    });
    await waitFor(() =>
      expect(reloaded.controller.snapshot().notice).toEqual({
        message: "ファイルがありません: src/order.ts",
        kind: "error",
      }),
    );
    expect({
      active: reloaded.controller.snapshot().active,
      memory: reloaded.controller.positions.screen("/conversations/c1")?.active,
    }).toEqual({ active: "right", memory: "right" });
  } finally {
    reloaded.close();
  }
});

test("横のファイルの開き直し中に別の会話の画面へ移ると、移った先の会話の画面の記憶の操作中のウィンドウが保たれる", async () => {
  const storage = new Map<string, string>();
  storage.set(
    "mantra:positions:v1",
    JSON.stringify({
      positions: [],
      screens: [
        ["/conversations/c1", { right: { current: null, stack: [] }, active: "side" }],
        ["/conversations/c2", { right: { current: null, stack: [] }, active: "side" }],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [
        ["c1", { path: "src/order.ts" }],
        ["c2", { path: "README.md" }],
      ],
    }),
  );
  const content = vi.fn<FilesApi["content"]>(async (_id, path) => {
    if (path === "src/order.ts") await new Promise<void>(() => {});
    return {
      path,
      kind: "text",
      size: 32,
      content: path.endsWith(".md")
        ? "# Intro\n\nA **bold** word.\n![diagram](https://fixture.test/p.png)"
        : "const a = 1;\nconst b = 2;\n",
    };
  });
  const app = mount({ content }, "/conversations/c1", {
    mainWidth: 40,
    storage,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await waitFor(() =>
      expect(content).toHaveBeenCalledWith("c1", "src/order.ts", expect.anything()),
    );
    await act(async () => {
      await app.controller.navigate("/conversations/c2");
    });
    const side = await buffer(/README\.md.*読み取り専用/, "A **bold** word.");
    expect({
      active: app.controller.snapshot().active,
      memory: app.controller.positions.screen("/conversations/c2")?.active,
    }).toEqual({ active: "side", memory: "side" });
    await waitFor(() => expect(document.activeElement).toBe(side.contentDOM));
  } finally {
    app.close();
  }
});

test("横のファイルを操作したまま再読み込みし、主のウィンドウが 40rem に満たないときは、横のファイルを開かずに会話のウィンドウがフォーカスを持つ", async () => {
  const storage = new Map<string, string>();
  const first = mount({}, "/conversations/c1", { mainWidth: 40, storage });
  try {
    await openSide();
    await waitFor(() => expect(first.controller.snapshot().active).toBe("side"));
  } finally {
    first.close();
  }
  const reloaded = mount({}, "/conversations/c1", { mainWidth: 40 - 1 / 16, storage });
  try {
    const conversation = await buffer("予約", "詳しくは");
    await waitFor(() => expect(document.activeElement).toBe(conversation.contentDOM));

    expect([
      reloaded.controller.snapshot().active,
      screen.queryByRole("region", { name: sideTitle }),
    ]).toEqual(["main", null]);
  } finally {
    reloaded.close();
  }
});

test.each([
  { name: "右のツリー", region: "ファイル", text: "▸ src", active: "right" },
  { name: "会話のウィンドウ", region: "予約", text: "詳しくは", active: "main" },
])(
  "横のファイルを出したまま $name を操作して再読み込みすると、横のファイルを開き直し、フォーカスは $name に残る",
  async ({ region, text, active }) => {
    const storage = new Map<string, string>();
    const first = mount({}, "/conversations/c1", { mainWidth: 40, storage });
    try {
      const { side } = await openSide();
      if (active === "right") {
        key(side, " ", "e");
        await buffer("ファイル", "▸ src");
      } else {
        ctrl(side, "w");
        key(side, "h");
      }
      await waitFor(() => expect(first.controller.snapshot().active).toBe(active));
    } finally {
      first.close();
    }
    const reloaded = mount({}, "/conversations/c1", { mainWidth: 40, storage });
    try {
      await buffer(sideTitle, "const b");
      const operated = await buffer(region, text);

      await waitFor(() => expect(document.activeElement).toBe(operated.contentDOM));
    } finally {
      reloaded.close();
    }
  },
);

test("会話の横にファイルを出したまま別の会話の画面へ移ると、移った先には横のファイルが無く、元の会話へ戻ると同じファイルが同じ行で横に開き直る", async () => {
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await openSide();
    await act(async () => {
      await app.controller.navigate("/conversations/c2");
    });
    await buffer("見積もり", "詳しくは");
    const elsewhere = screen.queryByRole("region", { name: sideTitle });
    expect(app.controller.snapshot().active).toBe("main");
    await act(async () => {
      await app.controller.navigate("/conversations/c1");
    });
    const side = await buffer(sideTitle, "const b");
    await waitFor(() => expect(document.activeElement).toBe(side.contentDOM));

    expect([elsewhere, caret(side).line, app.controller.snapshot().active]).toEqual([
      null,
      2,
      "side",
    ]);
  } finally {
    app.close();
  }
});

test("会話の横にファイルを出したまま別の会話の画面へ移り、移った先で横に開いたファイルを AI が書き換えると、横のファイルが自動で読み直される", async () => {
  const timers = new Set<() => void>();
  const app = mount({}, "/conversations/c1", {
    mainWidth: 40,
    halfSecond: timers,
    other: { id: "c2", title: "見積もり" },
  });
  try {
    await openSide();
    await act(async () => {
      await app.controller.navigate("/conversations/c2");
    });
    const conversation = await buffer("見積もり", "詳しくは");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    await buffer(sideTitle, "const b = 2;");
    app.changeText("const a = 1;\nconst b = 10;\n");
    app.record(diff, "c2");
    app.publish(diff, "c2");
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));

    expect((await buffer(sideTitle, "const b = 10;")).state.doc.toString()).toBe(
      "const a = 1;\nconst b = 10;\n",
    );
  } finally {
    app.close();
  }
});

test("横のファイルで :e を押すと、中身を読み直す", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 });
  try {
    await openSide();
    app.changeText("const a = 1;\nconst b = 5;\n");
    act(() => app.controller.openCommand("e"));
    const command = screen.getByRole("textbox", { name: "コマンド" });
    await act(async () => fireEvent.keyDown(command, { key: "Enter" }));

    expect((await buffer(sideTitle, "const b = 5;")).state.doc.toString()).toBe(
      "const a = 1;\nconst b = 5;\n",
    );
  } finally {
    app.close();
  }
});

test("（US-049）主のウィンドウが 40rem に満たないときに gf を押すと、会話の横に開かずにファイルを画面いっぱいに開き、幅が足りないことを知らせる", async () => {
  const app = mount({}, "/conversations/c1", { mainWidth: 40 - 1 / 16 });
  try {
    const conversation = await buffer("予約", "詳しくは");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    await buffer(/src\/order.ts.*読み取り専用/, "const b");

    expect([app.url(), app.controller.snapshot().notice]).toEqual([
      "/conversations/c1/file?path=src%2Forder.ts&line=2",
      { message: "幅が足りないため、画面いっぱいに開きました", kind: "info" },
    ]);
  } finally {
    app.close();
  }
});

test("（US-049）会話の横にファイルを出しているときに回答の別のパスで gf を押すと横のファイルが差し替わり、無いファイルのパスなら今のファイルが残ってエラーが出る", async () => {
  const content = vi.fn<FilesApi["content"]>(async (_id, path) => {
    if (path === "gone.md")
      throw new ConversationApiError(404, "not_found", "ファイルがありません: gone.md");
    return { path, kind: "text", size: 12, content: `${path} の中身` };
  });
  const reply: Event = {
    type: "assistant_text",
    seq: 1,
    createdAt: 0,
    payload: { text: "src/order.ts と README.md と gone.md", parent_tool_use_id: null },
  };
  const app = mount({ content }, "/conversations/c1", { mainWidth: 40 }, [reply]);
  try {
    const conversation = await buffer("予約", "README.md");
    select(conversation, "README.md", "src");
    key(conversation, "g", "f");
    await buffer(/^src\/order.ts /, "src/order.ts の中身");
    act(() => app.controller.focus("main"));
    select(conversation, "README.md", "README");
    key(conversation, "g", "f");
    await buffer(/^README.md /, "README.md の中身");
    act(() => app.controller.focus("main"));
    select(conversation, "README.md", "gone");
    key(conversation, "g", "f");
    await waitFor(() => expect(app.controller.snapshot().notice?.kind).toBe("error"));

    expect([
      screen.getByRole("region", { name: /^README.md / }) !== null,
      app.controller.snapshot().notice,
    ]).toEqual([true, { message: "ファイルがありません: gone.md", kind: "error" }]);
  } finally {
    app.close();
  }
});

test.each(["ツールの実行の行の Enter", "ツリーのファイルの行の Enter"])(
  "（US-049）会話の画面で %s を押すと、ファイルが会話の横に開く",
  async (name) => {
    const tool: Event = {
      type: "tool_use",
      seq: 3,
      createdAt: 1,
      payload: {
        tool_use_id: "read",
        name: "Read",
        input: { file_path: "src/order.ts" },
        parent_tool_use_id: null,
      },
    };
    const app = mount({}, "/conversations/c1", { mainWidth: 40 }, [reply, diff, tool]);
    try {
      const conversation = await buffer("予約", "詳しくは");
      if (name.startsWith("ツール")) {
        await openToolGroups(conversation);
        select(conversation, "● Read(src/order.ts)");
        key(conversation, "Enter");
      } else {
        key(conversation, " ", "e");
        const tree = await buffer("ファイル", "▸ src");
        select(tree, "▸ src");
        key(tree, "Enter");
        await waitFor(() => expect(tree.state.doc.toString()).toContain("order.ts"));
        select(tree, "order.ts");
        key(tree, "Enter");
      }
      const side = await buffer(sideTitle, "const a");

      expect([app.url(), document.activeElement, caret(side).line]).toEqual([
        "/conversations/c1",
        side.contentDOM,
        1,
      ]);
    } finally {
      app.close();
    }
  },
);

test("（US-066）会話の画面のツリーで消えたファイルを選ぶと、会話の横に開かずにエラーが出て、ツリーが読み直される", async () => {
  const list = vi
    .fn<FilesApi["list"]>()
    .mockResolvedValueOnce({ files: ["gone.md"], changed: [], truncated: false })
    .mockResolvedValue({ files: ["README.md"], changed: [], truncated: false });
  const app = mount(
    {
      list,
      content: async () => {
        throw new ConversationApiError(404, "not_found", "ファイルがありません: gone.md");
      },
    },
    "/conversations/c1",
    { mainWidth: 40 },
  );
  try {
    key(await buffer("予約", "詳しくは"), " ", "e");
    const tree = await buffer("ファイル", "gone.md");
    select(tree, "gone.md");
    key(tree, "Enter");
    await waitFor(() => expect(tree.state.doc.toString()).toContain("README.md"));

    expect([
      tree.state.doc.toString().includes("gone.md"),
      app.controller.snapshot().notice,
      app.url(),
    ]).toEqual([
      false,
      { message: "ファイルがありません: gone.md", kind: "error" },
      "/conversations/c1",
    ]);
  } finally {
    app.close();
  }
});

const memo = {
  path: "/home/me/memo/suite.markdown",
  shownPath: "~/memo/suite.markdown",
  outside: true,
};
const memoDiff: Event = {
  ...diff,
  seq: 3,
  payload: { ...diff.payload, path: "/home/me/memo/suite.markdown" },
};

test("（US-049）回答の ~/ のパスで gf を押すと、外のファイルが ~/ の見出しで会話の横に開き、AI がそのファイルを変えると読み直す", async () => {
  let text = "2 つ目の議題 (5 分)\n";
  const content = vi.fn<FilesApi["content"]>(async () => ({
    ...memo,
    kind: "text",
    size: 30,
    content: text,
  }));
  const timers = new Set<() => void>();
  const memoReply: Event = {
    ...reply,
    payload: { text: "`~/memo/suite.markdown` を並べ替えました", parent_tool_use_id: null },
  };
  const app = mount({ content }, "/conversations/c1", { mainWidth: 40, halfSecond: timers }, [
    memoReply,
  ]);
  try {
    const conversation = await buffer("予約", "並べ替えました");
    select(conversation, "並べ替えました", "memo");
    key(conversation, "g", "f");
    await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "(5 分)");
    text = "2 つ目の議題 (10 分)\n";
    app.record(memoDiff);
    app.setLastSeq(3);
    app.publish(memoDiff);
    await waitFor(() => expect(timers.size).toBe(1));
    await act(async () => [...timers].forEach((run) => run()));
    await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "(10 分)");

    expect(content.mock.calls.map(([, path]) => path)).toEqual([
      "~/memo/suite.markdown",
      "/home/me/memo/suite.markdown",
    ]);
  } finally {
    app.close();
  }
});

test("会話の横に ~/ のパスで開いたファイルの別の行で gf を押すと、中身を要求し直さずに、横のファイルのカーソルがその行へ移る", async () => {
  const content = vi.fn<FilesApi["content"]>(async () => ({
    ...memo,
    kind: "text",
    size: 30,
    content: "1 つ目\n2 つ目\n3 つ目\n",
  }));
  const memoReply: Event = {
    ...reply,
    payload: {
      text: "`~/memo/suite.markdown:2` と `~/memo/suite.markdown:3` を見てください",
      parent_tool_use_id: null,
    },
  };
  const app = mount({ content }, "/conversations/c1", { mainWidth: 40 }, [memoReply]);
  try {
    const conversation = await buffer("予約", "見てください");
    select(conversation, "見てください", "memo");
    key(conversation, "g", "f");
    const side = await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "2 つ目");
    await waitFor(() => expect(caret(side).line).toBe(2));
    act(() => app.controller.focus("main"));
    select(conversation, "見てください", "suite.markdown:3");
    key(conversation, "g", "f");
    await waitFor(() => expect(caret(side).line).toBe(3));

    expect([content.mock.calls.length, document.activeElement]).toEqual([1, side.contentDOM]);
  } finally {
    app.close();
  }
});

test("会話の横に絶対パスで開いた外のファイルを、同じファイルの ~/ のパスの別の行で gf すると、中身を読み直した横のファイルのカーソルがその行に移り、フォーカスが横のファイルに移る", async () => {
  const content = vi.fn<FilesApi["content"]>(async () => ({
    ...memo,
    kind: "text",
    size: 30,
    content: "1 つ目\n2 つ目\n3 つ目\n",
  }));
  const memoReply: Event = {
    ...reply,
    payload: {
      text: "`/home/me/memo/suite.markdown:2` と `~/memo/suite.markdown:3` を見てください",
      parent_tool_use_id: null,
    },
  };
  const title = "~/memo/suite.markdown 0.0 KB 読み取り専用";
  const app = mount({ content }, "/conversations/c1", { mainWidth: 40 }, [memoReply]);
  try {
    const conversation = await buffer("予約", "見てください");
    select(conversation, "見てください", "home");
    key(conversation, "g", "f");
    const first = await buffer(title, "2 つ目");
    await waitFor(() => expect(caret(first).line).toBe(2));
    act(() => app.controller.focus("main"));
    select(conversation, "見てください", "~/memo");
    key(conversation, "g", "f");
    await waitFor(() => expect(content).toHaveBeenCalledTimes(2));
    const side = () => lineView(screen.getByRole("region", { name: title }));
    await waitFor(() => expect(side()).not.toBe(first));

    await waitFor(() => expect(caret(side()).line).toBe(3));
    expect(document.activeElement).toBe(side().contentDOM);
  } finally {
    app.close();
  }
});

test("作業ディレクトリの外のファイルを画面いっぱいに開くと、見出しは ~/ のパスで、AI が変えると知らせる", async () => {
  const app = mount(
    {
      content: async () => ({ ...memo, kind: "text", size: 30, content: "メモ\n" }),
    },
    `/conversations/c1/file?path=${encodeURIComponent(memo.path)}&line=1`,
  );
  try {
    await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "メモ");
    app.record(memoDiff);
    app.setLastSeq(3);
    app.publish(memoDiff);

    expect(
      await screen.findByText("AI がこのファイルを変えました。:e で読み直します", { exact: true }),
    ).toHaveAttribute("role", "status");
  } finally {
    app.close();
  }
});

function stockApi(overrides: Partial<StockApi> = {}): StockApi {
  const unused = async () => {
    throw new Error("使いません");
  };
  return {
    list: async () => [],
    threads: async () => [],
    add: vi.fn<StockApi["add"]>(async (conversationId, body) => ({
      ...body,
      images: body.images ?? [],
      id: "s1",
      conversationId,
      state: "stocked",
      stale: false,
      sentAt: null,
      sentSeq: null,
      thread: null,
    })),
    edit: unused,
    cancel: unused,
    restore: unused,
    send: async () => ({ instructions: { count: 0, delivery: null }, questions: [] }),
    propose: async () => null,
    close: unused,
    finish: unused,
    ...overrides,
  };
}

test.each([
  {
    name: "作業ディレクトリの外のファイル",
    where: "絶対パス",
    text: "`~/memo/suite.markdown` を並べ替えました",
    at: "memo",
    title: "~/memo/suite.markdown 0.0 KB 読み取り専用",
    shown: "2 つ目の議題 (5 分)",
    quote: { path: "/home/me/memo/suite.markdown", line: 1, end: 13 },
  },
  {
    name: "Markdown でないファイル",
    where: "相対パス",
    text: "詳しくは (`src/order.ts:2`) です。",
    at: "src",
    title: sideTitle,
    shown: "const b = 2;",
    quote: { path: "src/order.ts", line: 2, end: 12 },
  },
])(
  "（US-049）会話の横に開いた $name で選んだ行を Space q で質問にすると、その会話のストックに入り、引用の位置が $where で書かれる",
  async ({ text, at, title, shown, quote }) => {
    const stock = stockApi();
    const content = vi.fn<FilesApi["content"]>(async (_id, path) =>
      path.startsWith("~/")
        ? { ...memo, kind: "text", size: 30, content: "2 つ目の議題 (5 分)\n" }
        : { path, kind: "text", size: 30, content: "const a = 1;\nconst b = 2;\n" },
    );
    const app = mount({ content }, "/conversations/c1", { mainWidth: 40, stock }, [
      { ...reply, payload: { text, parent_tool_use_id: null } },
    ]);
    try {
      const conversation = await buffer("予約", text);
      select(conversation, text, at);
      key(conversation, "g", "f");
      const side = await buffer(title, shown);
      key(side, "V", " ", "q");
      await act(async () => {
        app.controller.setPromptDraft("10 分にできますか");
        await app.controller.submitPrompt("10 分にできますか");
      });

      expect(stock.add).toHaveBeenCalledWith("c1", {
        kind: "question",
        text: "10 分にできますか",
        quote: {
          kind: "file",
          mode: "line",
          path: quote.path,
          text: shown,
          start: { line: quote.line, col: 0 },
          end: { line: quote.line, col: quote.end },
        },
      });
    } finally {
      app.close();
    }
  },
);

test("主のウィンドウが 40rem に満たないときに ~/ のパスで gf を押すと、ファイルの画面の URL は応答の絶対パスになり、中身を読み直さない", async () => {
  const memoReply: Event = {
    ...reply,
    payload: { text: "`~/memo/suite.markdown` を並べ替えました", parent_tool_use_id: null },
  };
  const content = vi.fn<FilesApi["content"]>(async () => ({
    ...memo,
    kind: "text",
    size: 30,
    content: "メモ\n",
  }));
  const app = mount({ content }, "/conversations/c1", { mainWidth: 0 }, [memoReply]);
  try {
    const conversation = await buffer("予約", "並べ替えました");
    select(conversation, "並べ替えました", "memo");
    key(conversation, "g", "f");
    await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "メモ");

    expect([app.url(), content.mock.calls.length]).toEqual([
      `/conversations/c1/file?${new URLSearchParams({ path: memo.path, line: "1" })}`,
      1,
    ]);
  } finally {
    app.close();
  }
});

test("（US-049）~/ のパスで開く横のファイルの読み込みを待つあいだに AI がそのファイルを変えると、開いた後に 1 回読み直す", async () => {
  let finish!: () => void;
  let text = "2 つ目の議題 (5 分)\n";
  const content = vi
    .fn<FilesApi["content"]>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...memo, kind: "text", size: 30, content: "2 つ目の議題 (5 分)\n" });
        }),
    )
    .mockImplementation(async () => ({ ...memo, kind: "text", size: 30, content: text }));
  const memoReply: Event = {
    ...reply,
    payload: { text: "`~/memo/suite.markdown` を並べ替えました", parent_tool_use_id: null },
  };
  const app = mount({ content }, "/conversations/c1", { mainWidth: 40 }, [memoReply]);
  try {
    const conversation = await buffer("予約", "並べ替えました");
    select(conversation, "並べ替えました", "memo");
    key(conversation, "g", "f");
    await waitFor(() => expect(content).toHaveBeenCalledTimes(1));
    text = "2 つ目の議題 (10 分)\n";
    app.record(memoDiff);
    app.setLastSeq(3);
    app.publish(memoDiff);
    await act(async () => finish());
    await buffer("~/memo/suite.markdown 0.0 KB 読み取り専用", "(10 分)");

    expect(content.mock.calls.map(([, path]) => path)).toEqual([
      "~/memo/suite.markdown",
      "/home/me/memo/suite.markdown",
    ]);
  } finally {
    app.close();
  }
});

test("引用した箇所のファイルを開くと、開いた行から引用の終わりの行までに 1.5 秒色が付く", async () => {
  const flash = new Set<() => void>();
  const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=1&end=2", { flash });
  try {
    const view = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    const flashed = () =>
      Array.from(view.contentDOM.querySelectorAll(".cm-quote-flash"), (line) => line.textContent);
    const opened = flashed();

    act(() => flash.forEach((clear) => clear()));

    expect({ opened, afterward: flashed() }).toEqual({
      opened: ["const a = 1;", "const b = 2;"],
      afterward: [],
    });
  } finally {
    app.close();
  }
});

test("引用した箇所のファイルを開いたまま、ストックの一覧の同じ引用で Enter を押すと、範囲にもう一度 1.5 秒色が付く", async () => {
  const stocked: StockItem = {
    id: "s3",
    conversationId: "c1",
    images: [],
    kind: "instruction",
    text: "定数をまとめて",
    quote: {
      kind: "file",
      mode: "line",
      text: "const a = 1;\nconst b = 2;",
      path: "src/order.ts",
      start: { line: 1, col: 0 },
      end: { line: 2, col: 12 },
    },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
  };
  const flash = new Set<() => void>();
  const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=1&end=2", {
    stock: stockApi({ list: async () => [stocked] }),
    flash,
  });
  try {
    const view = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    const flashed = () =>
      Array.from(view.contentDOM.querySelectorAll(".cm-quote-flash"), (line) => line.textContent);
    const first = [...flash];
    await act(async () => app.controller.run("stock.list"));
    const list = await screen.findByRole("region", { name: /^ストック: / });
    await within(list).findAllByText(/定数をまとめて/);
    await act(async () => {
      app.controller.focus("right");
      app.controller.place(
        "right",
        app.controller.windowLines("right").findIndex((line) => line.id === "s3"),
        0,
      );
    });

    await act(async () => app.controller.open());
    await waitFor(() =>
      expect(app.controller.right.current).toEqual({
        view: "stock-item",
        target: "s3",
        parent: "c1",
      }),
    );
    const detail = await screen.findByRole("region", { name: /^ストック: / });
    await within(detail).findByText("引用元");
    await act(async () => app.controller.open());
    await waitFor(() =>
      expect(app.controller.snapshot().notice?.message).toBe(
        "引用した箇所へ移りました。Ctrl+o で戻ります",
      ),
    );
    act(() => first.filter((clear) => flash.has(clear)).forEach((clear) => clear()));
    const again = await waitFor(() => {
      expect(flashed()).not.toEqual([]);
      return flashed();
    });
    act(() => [...flash].forEach((clear) => clear()));

    expect({ again, afterward: flashed() }).toEqual({
      again: ["const a = 1;", "const b = 2;"],
      afterward: [],
    });
  } finally {
    app.close();
  }
});

test("（US-093）タイムラインを開いたまま同じ会話のファイルの表示へ移っても、AI の作業が終わると概要の現状から「(作業中)」が外れる", async () => {
  let runState: RunState = "working";
  const progress: ProgressApi = async () => ({
    conversationId: "c1",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: null,
      trees: [],
      tasks: [],
      history: [],
      recap: {
        at: 1,
        purpose: "注文 CSV の文字化けを直す",
        status: "書き出しの正常系が終わった",
        decisions: [],
        pending: [],
        next: [],
      },
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  });
  const app = mount({}, "/conversations/c1", { progress, runState: () => runState });
  try {
    await buffer("予約", "詳しくは");
    act(() => app.controller.openRight({ view: "timeline", target: "c1" }));
    const status = () =>
      itemTexts(
        within(screen.getByRole("region", { name: "タイムライン" })).getByRole("listbox"),
      )[2];
    await waitFor(() => expect(status()).toBe("現状  (作業中) 書き出しの正常系が終わった"));
    await act(() => app.controller.navigate("/conversations/c1/file?path=src%2Forder.ts"));
    await buffer(/src\/order.ts.*読み取り専用/, "const a");
    await waitFor(() => expect(status()).toBe("現状  (作業中) 書き出しの正常系が終わった"));

    runState = "idle";
    app.receive({
      topic: "conversation:c1",
      seq: 3,
      type: "state",
      payload: { run_state: "idle", stop_reason: null, resets_at: null },
    });

    await waitFor(() => expect(status()).toBe("現状  書き出しの正常系が終わった"));
  } finally {
    app.close();
  }
});

const timelineProgress: ProgressApi = async () => ({
  conversationId: "c1",
  activity: null,
  readError: null,
  timeline: {
    defaultTreeId: null,
    trees: [],
    tasks: [],
    history: [],
    recap: null,
    reports: [{ at: 1, text: "c1 のタイムライン" }],
    comments: [],
    unresolvedComments: [],
  },
});

test("会話のファイルの画面で Space t を押すと、その会話のタイムラインが右のウィンドウに出て、開いたまま押し直しても消えない", async () => {
  const app = mount({}, "/conversations/c1", { progress: timelineProgress });
  try {
    await buffer("予約", "詳しくは");
    await act(() => app.controller.navigate("/conversations/c1/file?path=src%2Forder.ts"));
    await buffer(/src\/order\.ts.*読み取り専用/, "const a");
    await act(() => app.controller.run("timeline.open"));
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    const opened = app.controller.right.current;
    await act(() => app.controller.run("timeline.open"));
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    expect({ opened, again: app.controller.right.current }).toEqual({
      opened: { view: "timeline", target: "c1" },
      again: { view: "timeline", target: "c1" },
    });
  } finally {
    app.close();
  }
});

test.each([
  {
    name: "検索結果",
    open: async (app: ReturnType<typeof mount>) => {
      await act(() => app.controller.command(":rg  const  b "));
      await buffer("ファイルの中身を検索", "src/order.ts:2:  const b = 2;");
    },
  },
  {
    name: "名前検索の結果",
    open: async (app: ReturnType<typeof mount>) => {
      await act(() => app.controller.command(":files order"));
      await buffer("ファイルの名前を検索", "src/order.ts");
    },
  },
  {
    name: "差分",
    open: async (app: ReturnType<typeof mount>) => {
      await act(() => app.controller.command(":changes"));
      await buffer("AI が変えた箇所", "-before");
    },
  },
])(
  "会話の$nameの画面では右のタイムラインがその会話のまま出て、Space t を押すとその会話のタイムラインを開く",
  async ({ open }) => {
    const app = mount({}, "/conversations/c1", { progress: timelineProgress });
    try {
      await buffer("予約", "詳しくは");
      act(() => app.controller.openRight({ view: "timeline", target: "c1" }, { focus: false }));
      await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
      await open(app);
      await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
      expect(app.controller.right.current).toEqual({ view: "timeline", target: "c1" });
      act(() => app.controller.closeRight());
      await act(() => app.controller.run("timeline.open"));
      await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
      expect(app.controller.right.current).toEqual({ view: "timeline", target: "c1" });
    } finally {
      app.close();
    }
  },
);

test("タイムラインを開いたまま会話を開いていない画面へ移ると案内を出し、会話の画面へ戻ると同じタイムラインが再び出る", async () => {
  const app = mount({}, "/conversations/c1", { progress: timelineProgress });
  try {
    await buffer("予約", "詳しくは");
    act(() => app.controller.openRight({ view: "timeline", target: "c1" }, { focus: false }));
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
    await act(() => app.controller.navigate("/"));
    await waitFor(() =>
      expect(screen.getByText("会話を開くと、タイムラインを使えます。")).toBeVisible(),
    );
    expect({
      region: screen.getByRole("region", { name: "タイムライン" }) !== null,
      right: app.controller.right.current,
    }).toEqual({
      region: true,
      right: { view: "timeline", target: "c1" },
    });
    await act(() => app.controller.navigate("/conversations/c1"));
    await waitFor(() => expect(screen.getByText("c1 のタイムライン")).toBeVisible());
  } finally {
    app.close();
  }
});

test("ファイルツリーを開いたまま会話もプロジェクトも開いていない画面へ移ると案内を出し、会話の画面へ戻ると同じツリーが再び出る", async () => {
  const app = mount({}, "/conversations/c1");
  try {
    await buffer("予約", "詳しくは");
    act(() => app.controller.openRight({ view: "file-tree", target: "c1" }, { focus: false }));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "ファイル" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByText("README.md")).toBeVisible());
    await act(() => app.controller.navigate("/"));
    await waitFor(() =>
      expect(
        screen.getByText("会話かプロジェクトを開くと、ファイルツリーを使えます。"),
      ).toBeVisible(),
    );
    expect({
      region: screen.getByRole("region", { name: "ファイル" }) !== null,
      right: app.controller.right.current,
    }).toEqual({
      region: true,
      right: { view: "file-tree", target: "c1" },
    });
    await act(() => app.controller.navigate("/conversations/c1"));
    await waitFor(() => expect(screen.getByText("README.md")).toBeVisible());
  } finally {
    app.close();
  }
});

test("送った指示のファイルの引用の囲みで Enter を押すと、ファイルを開いて引用した行に色を付け、Ctrl+o で囲みの行へ戻る", async () => {
  const quote = {
    kind: "file" as const,
    mode: "line" as const,
    text: "const a = 1;\nconst b = 2;",
    path: "src/order.ts",
    start: { line: 1, col: 0 },
    end: { line: 2, col: 12 },
  };
  const sent: StockItem = {
    id: "s1",
    conversationId: "c1",
    images: [],
    kind: "instruction",
    text: "定数をまとめて",
    quote,
    state: "sent",
    stale: false,
    sentAt: 1,
    sentSeq: 2,
    thread: null,
  };
  const message: Event = {
    type: "user_message",
    seq: 2,
    createdAt: 5,
    payload: { text: formatStockInstructions([sent]), images: [], origin: "stock" },
  } as Event;
  const app = mount(
    {},
    "/conversations/c1",
    { stock: stockApi({ list: async () => [sent] }), flash: new Set() },
    [reply, message],
  );
  try {
    const main = await buffer("予約", "> const a = 1;");
    await waitFor(() =>
      expect(app.controller.windowLines("main").some((line) => line.quoteCard)).toBe(true),
    );
    const line = Array.from({ length: main.state.doc.lines }, (_, index) =>
      main.state.doc.line(index + 1),
    ).find((entry) => entry.text === "> const b = 2;")!;
    act(() => {
      main.focus();
      main.dispatch({ selection: { anchor: line.from } });
    });

    key(main, "Enter");
    const file = await buffer(/src\/order.ts.*読み取り専用/, "const b");
    const opened = {
      url: app.url(),
      flashed: Array.from(
        file.contentDOM.querySelectorAll(".cm-quote-flash"),
        (row) => row.textContent,
      ),
      notice: app.controller.snapshot().notice?.message,
    };
    await act(async () => {
      fireEvent.keyDown(file.contentDOM, { key: "o", ctrlKey: true });
    });

    await waitFor(() =>
      expect({ opened, back: app.controller.currentLine("main")?.text }).toEqual({
        opened: {
          url: "/conversations/c1/file?path=src%2Forder.ts&line=1&end=2",
          flashed: ["const a = 1;", "const b = 2;"],
          notice: "引用した箇所へ移りました。Ctrl+o で戻ります",
        },
        back: "> const b = 2;",
      }),
    );
  } finally {
    app.close();
  }
});

test("ファイルの画面からストックの一覧の会話の引用で Enter を押すと、会話を開いて引用の始まりから終わりまでの行に色が付く", async () => {
  const stocked: StockItem = {
    id: "s2",
    conversationId: "c1",
    images: [],
    kind: "instruction",
    text: "言い回しを揃えて",
    quote: {
      kind: "conversation",
      mode: "line",
      text: "最初の行です。\n詳しくは (`src/order.ts:2`) です。",
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 1, col: 3 },
    },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
  };
  const app = mount({}, "/conversations/c1/file?path=src%2Forder.ts&line=1", {
    stock: stockApi({ list: async () => [stocked] }),
    flash: new Set(),
  });
  try {
    await buffer(/src\/order.ts.*読み取り専用/, "const b");
    await act(async () => app.controller.run("stock.list"));
    const list = await screen.findByRole("region", { name: /^ストック: / });
    const [row] = await within(list).findAllByText(/言い回しを揃えて/);
    await act(async () => {
      app.controller.focus("right");
      app.controller.place(
        "right",
        app.controller.windowLines("right").findIndex((line) => line.id === "s2"),
        0,
      );
    });
    expect(row).toBeVisible();

    await act(async () => app.controller.open());
    await waitFor(() =>
      expect(app.controller.right.current).toEqual({
        view: "stock-item",
        target: "s2",
        parent: "c1",
      }),
    );
    const detail = await screen.findByRole("region", { name: /^ストック: / });
    await within(detail).findByText("引用元");
    await act(async () => app.controller.open());
    const main = await buffer("予約", "最後の行です。");

    await waitFor(() =>
      expect({
        flashed: Array.from(
          main.contentDOM.querySelectorAll(".cm-quote-flash"),
          (line) => line.textContent,
        ),
        notice: app.controller.snapshot().notice?.message,
      }).toEqual({
        flashed: ["最初の行です。", "詳しくは (src/order.ts:2) です。"],
        notice: "引用した箇所へ移りました。Ctrl+o で戻ります",
      }),
    );
  } finally {
    app.close();
  }
});

test("（US-093）タイムラインを開いたまま同じ会話のファイルの表示にいるあいだに配信が切れ、その間に AI の作業が終わっても、つながり直すと概要の現状から「(作業中)」が外れる", async () => {
  let runState: RunState = "working";
  const progress: ProgressApi = async () => ({
    conversationId: "c1",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: null,
      trees: [],
      tasks: [],
      history: [],
      recap: {
        at: 1,
        purpose: "注文 CSV の文字化けを直す",
        status: "書き出しの正常系が終わった",
        decisions: [],
        pending: [],
        next: [],
      },
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  });
  const app = mount({}, "/conversations/c1", { progress, runState: () => runState });
  try {
    await buffer("予約", "詳しくは");
    act(() => app.controller.openRight({ view: "timeline", target: "c1" }));
    const status = () =>
      itemTexts(
        within(screen.getByRole("region", { name: "タイムライン" })).getByRole("listbox"),
      )[2];
    await act(() => app.controller.navigate("/conversations/c1/file?path=src%2Forder.ts"));
    await buffer(/src\/order.ts.*読み取り専用/, "const a");
    await waitFor(() => expect(status()).toBe("現状  (作業中) 書き出しの正常系が終わった"));

    app.disconnect();
    runState = "idle";
    app.reconnect();

    await waitFor(() => expect(status()).toBe("現状  書き出しの正常系が終わった"));
  } finally {
    app.close();
  }
});

test("スレッドの会話を開いても、幅 40rem 以上で gf を押すと横のファイルが表示され、同じ positions で作り直しても表示される", async () => {
  const storage = new Map<string, string>();
  const threadReply: Event = {
    ...reply,
    payload: {
      text: "スレッドの行です。\n詳しくは (`src/order.ts:2`) です。\n最後の行です。",
      parent_tool_use_id: null,
    },
  };
  const openThread = async () => {
    const app = mount({}, "/conversations/c1", { child: "t1", mainWidth: 40, storage });
    app.record(threadReply, "t1");
    await buffer("予約", "詳しくは");
    await act(() => app.controller.navigate("/conversations/t1"));
    const conversation = await buffer("予約", "スレッドの行です");
    select(conversation, "詳しくは", "src");
    key(conversation, "g", "f");
    const side = await buffer(sideTitle, "const b");
    return { app, side };
  };
  const first = await openThread();
  try {
    expect({
      url: first.app.url(),
      path: first.side.state.doc.toString().includes("const b"),
      side: screen.getByRole("region", { name: sideTitle }) !== null,
      remembered: first.app.controller.positions.sideFile("t1"),
    }).toEqual({
      url: "/conversations/t1",
      path: true,
      side: true,
      remembered: { path: "src/order.ts" },
    });
  } finally {
    first.app.close();
  }
  const second = await openThread();
  try {
    expect({
      url: second.app.url(),
      side: screen.getByRole("region", { name: sideTitle }) !== null,
      active: second.app.controller.snapshot().active,
      text: second.side.state.doc.toString().includes("const b"),
    }).toEqual({
      url: "/conversations/t1",
      side: true,
      active: "side",
      text: true,
    });
  } finally {
    second.app.close();
  }
});
