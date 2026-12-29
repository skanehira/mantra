import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { BufferController, BufferControllerContext } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import { deferred } from "../deferred.test-support";
import { createConversationApi } from "../lib/conversation/api";
import { ConversationSession } from "../lib/conversation/session";
import { MonitorPane, WorkMonitor } from "../lib/conversation/work-monitor";
import type { ConversationApi, MessageResult, Snapshot } from "../lib/conversation/types";
import type { ProgressResponse, Timeline } from "../../shared/progress/schema";
import type { ServerMessage } from "../../shared/ws";
import { itemRows, itemTexts, lineView, press } from "../items/item-window.test-support";
import { TimelinePane, timelineLines } from "./timeline-pane";

const state: Snapshot = {
  conversation: {
    id: "chat",
    projectId: "p",
    projectName: "shop",
    title: "会話",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    cwd: "/work",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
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
const root = (id: string, title: string): Timeline["trees"][number] => ({
  id,
  title,
  status: "pending",
  completed: 0,
  startedAt: null,
  parts: { pending: 1, in_progress: 0, blocked: 0, completed: 0 },
  leaves: { pending: 1, in_progress: 0, blocked: 0, completed: 0, total: 1 },
});
const task = (id: string, parent: string | null, title: string): Timeline["tasks"][number] => ({
  id,
  parent,
  title,
  status: "pending",
  completed: 0,
  weight: 1,
  units: "0 / 1",
  firstInProgressAt: null,
  lastCompletedAt: null,
  workTimeMs: null,
  growingSince: null,
});

function renderTimeline(trees: Timeline["trees"], defaultTreeId: string) {
  const controller = new BufferController();
  controller.openRight({ view: "timeline", target: "chat" });
  const lines = timelineLines(
    {
      defaultTreeId,
      trees,
      tasks: trees.map(({ id, title }) => task(id, null, title)),
      history: [],
      recap: null,
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
    null,
    false,
    new Date(0),
    false,
  );
  const { unmount } = render(
    <Layout
      controller={controller}
      main={null}
      right={<TimelinePane posKey="chat" lines={lines} />}
    />,
  );
  return { pane: screen.getByRole("listbox", { name: "タイムライン" }), unmount };
}

it("タスク名は改行以降を次の行に出し、題名の先頭行の末尾まで検索で強調できる", () => {
  const title = "注文 CSV を Excel で開いたときに文字化けを防ぐ\r\n出荷の確認";
  const { pane, unmount } = renderTimeline([root("A", title)], "A");
  press(pane, "/");
  fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
    target: { value: "文字化けを防ぐ" },
  });

  expect(itemTexts(pane).slice(3, 6)).toEqual([
    "タスク名  1 / 1  注文 CSV を Excel で開いたときに文字化けを防ぐ",
    "出荷の確認",
    "状態  未着手",
  ]);
  expect(itemRows(pane)[3].querySelector("mark")?.textContent).toBe("文字化けを防ぐ");
  unmount();
});

it("空白 2 文字で上へ検索すると、タスク名の行に移り、2 桁の番号の前後の空白を強調する", () => {
  const trees = Array.from({ length: 10 }, (_, index) => root(String(index + 1), "注文 CSV"));
  const { pane, unmount } = renderTimeline(trees, "10");
  press(pane, "jj?");
  fireEvent.change(screen.getByRole("textbox", { name: "検索" }), { target: { value: "  " } });

  const selected = within(pane).getByRole("option", { selected: true });
  expect(selected.textContent).toBe("タスク名  10 / 10  注文 CSV");
  const marks = selected.querySelectorAll("mark");
  expect([...marks].map((mark) => mark.textContent)).toEqual(["  ", "  "]);
  unmount();
});

it("報告の本文を報告ごとに Markdown として整え、閉じていないコードの囲みは隣の報告と時刻の行に及ばない", async () => {
  const controller = new BufferController({ url: "/conversations/chat" });
  const session = new ConversationSession(
    "chat",
    {
      get: async () => state,
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    { clientId: "one", id: () => "one", now: () => 1000, schedule: () => () => {} },
  );
  await session.load();
  const monitor = new WorkMonitor(session, {
    api: async () => ({
      conversationId: "chat",
      activity: null,
      readError: null,
      timeline: {
        defaultTreeId: null,
        trees: [],
        tasks: [],
        history: [],
        recap: null,
        reports: [
          { at: 2000, text: "新しい報告\n```ts\nconst a = 1;" },
          {
            at: 1000,
            text: [
              "## 古い報告",
              "- 正常系のテストが通った",
              "- 次は BOM 付きのとき",
              "",
              "**太字** と `origin/main`",
              "| 列 | 値 |",
              "| --- | --- |",
              "| 行 | 1 |",
            ].join("\n"),
          },
        ],
        comments: [],
        unresolvedComments: [],
      },
    }),
    now: () => 1000,
    schedule: () => () => {},
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  const disconnect = monitor.connect();
  try {
    monitor.open();
    const { unmount } = render(
      <BufferControllerContext value={controller}>
        <MonitorPane monitor={monitor} view="timeline" />
      </BufferControllerContext>,
    );
    const frame = screen.getByRole("region", { name: "タイムライン" });
    const window = await within(frame).findByRole("listbox");
    const texts = (selector: string) =>
      [...window.querySelectorAll(selector)].map((element) => element.textContent);
    await waitFor(() => expect(window).toHaveTextContent("古い報告"));

    expect(texts("pre")).toEqual(["const a = 1;"]);
    expect(texts("h2")).toEqual(["古い報告"]);
    expect(texts("li")).toEqual(["正常系のテストが通った", "次は BOM 付きのとき"]);
    expect(texts("strong")).toEqual(["太字"]);
    expect(texts(":not(pre) > code")).toEqual(["origin/main"]);
    expect(texts("th, td")).toEqual(["列", "値", "行", "1"]);
    expect(window.textContent).not.toMatch(/```|\*\*|\||##/);
    expect(window.querySelectorAll(".cm-editor")).toHaveLength(0);
    unmount();
  } finally {
    disconnect();
  }
});
it("次と前の木に移り、配信で行が増えても同じタスクを選び続ける", async () => {
  const controller = new BufferController({ url: "/conversations/chat" });
  const session = new ConversationSession(
    "chat",
    {
      get: async () => state,
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    {
      clientId: "one",
      id: () => "one",
      now: () => 1000,
      schedule: () => () => {},
    },
  );
  await session.load();
  const values = new Map<string, string>();
  let online: ProgressResponse = {
    conversationId: "chat",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: "A",
      trees: [root("A", "木 A"), root("B", "木 B")],
      tasks: [task("A", null, "木 A"), task("a", "A", "維持する行"), task("B", null, "木 B")],
      history: [],
      recap: null,
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  };
  const api = vi.fn(async () => online);
  const monitor = new WorkMonitor(session, {
    api,
    now: () => 1000,
    schedule: () => () => {},
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  });
  const disconnect = monitor.connect();
  try {
    monitor.open();
    const { unmount } = render(
      <BufferControllerContext value={controller}>
        <MonitorPane monitor={monitor} view="timeline" />
      </BufferControllerContext>,
    );
    const frame = screen.getByRole("region", { name: "タイムライン" });
    await within(frame).findByRole("listbox");
    const view = lineView(frame);
    await waitFor(() => expect(view.state.doc.toString()).toContain("維持する行"));
    await act(() =>
      controller.run("timeline.next", { window: "right", view: "timeline", line: 0 }),
    );
    await waitFor(() => expect(view.state.doc.toString()).toContain("2 / 2  木 B"));
    await act(() =>
      controller.run("timeline.prev", { window: "right", view: "timeline", line: 0 }),
    );
    await waitFor(() => expect(view.state.doc.toString()).toContain("維持する行"));
    const previous = view.state.doc.lineAt(view.state.doc.toString().indexOf("維持する行"));
    act(() => view.dispatch({ selection: { anchor: previous.from } }));
    online = {
      ...online,
      timeline: {
        ...online.timeline!,
        defaultTreeId: "B",
        tasks: [
          task("A", null, "木 A"),
          task("new", "A", "追加の行"),
          task("a", "A", "維持する行"),
          task("B", null, "木 B"),
        ],
      },
    };
    await act(async () =>
      monitor.receive({
        type: "changed",
        topic: "conversation:chat",
        seq: 1,
        payload: { parts: ["timeline"] },
      }),
    );
    await waitFor(() => {
      expect(view.state.doc.toString()).toContain("追加の行");
      expect(view.state.doc.lineAt(view.state.selection.main.head).text).toContain("維持する行");
    });
    online = { ...online, timeline: null, readError: "読めません" };
    await act(async () =>
      monitor.receive({
        type: "changed",
        topic: "conversation:chat",
        seq: 1,
        payload: { parts: ["timeline"] },
      }),
    );
    await waitFor(() => {
      expect(view.state.doc.toString()).toContain("前に読めた内容を出しています");
      expect(view.state.doc.toString()).toContain("維持する行");
    });
    const beforeRestore = api.mock.calls.length;
    act(() => controller.openRight({ view: "toc", target: "chat" }));
    online = {
      ...online,
      readError: null,
      timeline: {
        defaultTreeId: "A",
        trees: [root("A", "木 A")],
        tasks: [task("A", null, "隠れている間に変わったタスク")],
        history: [],
        recap: null,
        reports: [],
        comments: [],
        unresolvedComments: [],
      },
    };
    act(() =>
      monitor.receive({
        type: "changed",
        topic: "conversation:chat",
        seq: 2,
        payload: { parts: ["timeline"] },
      }),
    );
    expect(api).toHaveBeenCalledTimes(beforeRestore);
    await act(() => controller.run("view.prev"));
    await waitFor(() =>
      expect(view.state.doc.toString()).toContain("隠れている間に変わったタスク"),
    );
    expect(api).toHaveBeenCalledTimes(beforeRestore + 1);
    unmount();
  } finally {
    disconnect();
  }
});

it("タイムラインの続きは割り当てたキーとメニューで二重に送らず、失敗後も成功後も再び依頼できる", async () => {
  const controller = new BufferController({
    url: "/conversations/chat",
    keymap: {
      load: async () => ({
        version: 1,
        entries: [
          { context: "normal", keys: "Q", to: { action: "timeline.continue" } },
          { context: "normal", keys: "<Leader>C", to: { action: "timeline.continue" } },
        ],
      }),
      subscribe: () => () => {},
      save: vi.fn(),
    },
  });
  const user = userEvent.setup();
  const first = deferred<MessageResult>();
  const second = deferred<MessageResult>();
  const delivered = { result: "delivered", queueItem: null } as const;
  const send = vi
    .fn<ConversationApi["send"]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(delivered);
  const clock = { now: () => 1000, schedule: () => () => {} };
  let messageId = 0;
  const session = new ConversationSession(
    "chat",
    {
      ...createConversationApi(async () => new Response(null, { status: 404 })),
      get: async () => state,
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
      send,
    },
    controller,
    { ...clock, clientId: "one", id: () => String(++messageId) },
  );
  await session.load();
  const monitor = new WorkMonitor(session, {
    ...clock,
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    api: async () => ({
      conversationId: "chat",
      activity: null,
      readError: null,
      timeline: {
        defaultTreeId: "A",
        trees: [root("A", "会計")],
        tasks: [task("A", null, "会計")],
        history: [],
        recap: null,
        reports: [],
        comments: [],
        unresolvedComments: [],
      },
    }),
  });
  const disconnect = monitor.connect();
  monitor.open();
  const { unmount } = render(
    <Layout
      controller={controller}
      main={null}
      right={<MonitorPane monitor={monitor} view="timeline" />}
    />,
  );
  try {
    const pane = await screen.findByRole("listbox");
    press(pane, "GQ");
    expect(send).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText("続きを依頼する"));
    press(pane, "<Space>C1<CR>");
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => first.reject(new Error("送信できませんでした")));
    expect(controller.snapshot().notice?.message).toBe("送信できませんでした");
    press(pane, "1<CR>");
    expect(send).toHaveBeenCalledTimes(2);
    press(pane, "Q");
    expect(send).toHaveBeenCalledTimes(2);

    await act(async () => second.resolve(delivered));
    await act(async () => press(pane, "<Space>C"));
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    disconnect();
  }
});
it("（US-093）会話の作業が終わると、進捗を読み直さずに概要の現状から「(作業中)」が外れる", async () => {
  const controller = new BufferController({ url: "/conversations/chat" });
  let runState: Snapshot["conversation"]["runState"] = "working";
  const session = new ConversationSession(
    "chat",
    {
      get: async () => ({ ...state, conversation: { ...state.conversation, runState } }),
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    { clientId: "one", id: () => "one", now: () => 1000, schedule: () => () => {} },
  );
  await session.load();
  const api = vi.fn(async (): Promise<ProgressResponse> => ({
    conversationId: "chat",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: null,
      trees: [],
      tasks: [],
      history: [],
      recap: {
        at: 1000,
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
  }));
  const monitor = new WorkMonitor(session, {
    api,
    now: () => 1000,
    schedule: () => () => {},
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  const disconnect = monitor.connect();
  try {
    monitor.open();
    const { unmount } = render(
      <BufferControllerContext value={controller}>
        <MonitorPane monitor={monitor} view="timeline" />
      </BufferControllerContext>,
    );
    const window = await within(screen.getByRole("region", { name: "タイムライン" })).findByRole(
      "listbox",
    );
    await waitFor(() =>
      expect(itemTexts(window)[2]).toBe("現状  (作業中) 書き出しの正常系が終わった"),
    );
    const calls = api.mock.calls.length;

    runState = "idle";
    act(() =>
      session.receive({
        topic: "conversation:chat",
        seq: 1,
        type: "state",
        payload: { run_state: "idle", stop_reason: null, resets_at: null },
      }),
    );

    await waitFor(() => expect(itemTexts(window)[2]).toBe("現状  書き出しの正常系が終わった"));
    expect(api).toHaveBeenCalledTimes(calls);
    unmount();
  } finally {
    disconnect();
  }
});

it("タイムラインを表示しているあいだ、番の始まりの記録で進捗の API を読み直し、番の中の普通のツールの呼び出しでは読み直さない", async () => {
  const controller = new BufferController({ url: "/conversations/chat" });
  const session = new ConversationSession(
    "chat",
    {
      get: async () => state,
      events: async () => ({
        events: [
          {
            seq: 1,
            type: "user_message",
            payload: { text: "依頼", images: [], origin: "developer" },
            createdAt: 1000,
          },
        ],
        lastSeq: 1,
        hasMore: false,
      }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    { clientId: "one", id: () => "one", now: () => 1000, schedule: () => () => {} },
  );
  await session.load();
  const api = vi.fn(async (): Promise<ProgressResponse> => ({
    conversationId: "chat",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: null,
      trees: [],
      tasks: [],
      history: [],
      recap: null,
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  }));
  const monitor = new WorkMonitor(session, {
    api,
    now: () => 1000,
    schedule: () => () => {},
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  const disconnect = monitor.connect();
  try {
    monitor.open();
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    api.mockClear();
    act(() =>
      monitor.receive({
        topic: "conversation:chat",
        seq: 2,
        type: "event",
        payload: {
          type: "tool_use",
          conversation_id: "chat",
          seq: 2,
          created_at: 2000,
          sdk_uuid: null,
          payload: { tool_use_id: "b1", name: "Bash", input: {}, parent_tool_use_id: null },
        },
      } as unknown as ServerMessage),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(api).not.toHaveBeenCalled();
    act(() =>
      monitor.receive({
        topic: "conversation:chat",
        seq: 3,
        type: "event",
        payload: {
          type: "user_message",
          conversation_id: "chat",
          seq: 3,
          created_at: 3000,
          sdk_uuid: null,
          payload: { text: "続き", images: [], origin: "developer" },
        },
      } as unknown as ServerMessage),
    );
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
  } finally {
    disconnect();
  }
});
