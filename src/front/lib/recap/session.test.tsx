import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { lineView } from "../../items/item-window.test-support";
import { expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { ConversationSession } from "../../lib/conversation/session";
import { createConversationApi } from "../../lib/conversation/api";
import { RecapSession } from "./session";
import type { RecapApi } from "./api";
import type { ConversationApi, Event, Snapshot } from "../../lib/conversation/types";
import { ConversationPage } from "../../pages/conversation/ConversationPage";
import type { EditorView } from "@codemirror/view";

vi.setConfig({ testTimeout: 15_000 });

const events: Event[] = [
  {
    seq: 1,
    createdAt: 1,
    type: "user_message",
    payload: { text: "前の指示", images: [], origin: "developer" },
  },
  {
    seq: 2,
    createdAt: 2,
    type: "assistant_text",
    payload: { text: "前の回答", parent_tool_use_id: null },
  },
  {
    seq: 3,
    createdAt: 3,
    type: "user_message",
    payload: { text: "最後の指示", images: [], origin: "developer" },
  },
  {
    seq: 4,
    createdAt: 4,
    type: "assistant_text",
    payload: { text: "APIを使います。\nどうしますか?", parent_tool_use_id: null },
  },
  {
    seq: 5,
    createdAt: 5,
    type: "assistant_text",
    payload: { text: "保留の根拠", parent_tool_use_id: null },
  },
];
const snapshot: Snapshot = {
  conversation: {
    id: "c",
    projectId: "p",
    projectName: "p",
    title: "再開",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    cwd: "/p",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 5,
    lastReadSeq: 3,
    lastPosition: 2,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};
async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}
function editor(name: string) {
  return lineView(screen.getByRole("region", { name }));
}
function selected(view: EditorView) {
  return view.state.doc.lineAt(view.state.selection.main.head).text;
}
function key(view: EditorView, key: string, extra = {}) {
  act(() => {
    fireEvent.keyDown(view.contentDOM, { key, ...extra });
  });
}
async function openToolGroups(view: EditorView) {
  let line = view.state.doc
    .toString()
    .split("\n")
    .find((text) => text.startsWith("▸ ツールの実行を表示"));
  while (line !== undefined) {
    select(view, line);
    key(view, "Enter");
    await flush();
    line = view.state.doc
      .toString()
      .split("\n")
      .find((text) => text.startsWith("▸ ツールの実行を表示"));
  }
}
function select(view: EditorView, text: string) {
  const line = Array.from({ length: view.state.doc.lines }, (_, i) =>
    view.state.doc.line(i + 1),
  ).find((line) => line.text === text)!;
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: line.from } });
  });
}
async function mount(
  options: {
    lastReadSeq?: number;
    lastPosition?: number;
    working?: boolean;
    memory?: Map<string, string>;
    api?: Partial<RecapApi>;
    events?: Event[];
    apiEvents?: ConversationApi["events"];
    pendingPermission?: Snapshot["pendingPermission"];
    schedule?: (fn: () => void, ms: number) => () => void;
  } = {},
) {
  const data = structuredClone(snapshot);
  const loadedEvents = options.events ?? events;
  data.conversation.lastSeq = loadedEvents.at(-1)?.seq ?? 0;
  data.conversation.lastReadSeq = options.lastReadSeq ?? 3;
  if (options.lastPosition !== undefined) data.conversation.lastPosition = options.lastPosition;
  data.conversation.runState = options.working ? "working" : "idle";
  if (options.pendingPermission) {
    data.pendingPermission = options.pendingPermission;
    data.conversation.runState = "waiting_permission";
  }
  const requests: unknown[] = [];
  const api: RecapApi = {
    read: async (id, body, keepalive) => {
      requests.push({ id, body, keepalive });
    },
    ...options.api,
  };
  const controller = new BufferController({ url: "/conversations/c" });
  const conversationApi = createConversationApi(async (url) =>
    Response.json(
      (typeof url === "string" ? url : url instanceof URL ? url.href : url.url).includes("/events")
        ? { events: loadedEvents, hasMore: false, lastSeq: data.conversation.lastSeq }
        : data,
    ),
  );
  if (options.apiEvents) conversationApi.events = options.apiEvents;
  const session = new ConversationSession("c", conversationApi, controller, {
    clientId: "tab",
    id: () => "id",
    now: () => 1,
    schedule: () => () => {},
  });
  const memory = options.memory ?? new Map<string, string>();
  const recap = new RecapSession(
    session,
    api,
    {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
      removeItem: (key) => {
        memory.delete(key);
      },
    },
    options.schedule ?? (() => () => {}),
  );
  session.recap = recap;
  await session.load();
  const rendered = render(
    <StrictMode>
      <Layout
        controller={controller}
        main={<ConversationPage session={session} openAtTail />}
        renderRight={() => null}
      />
    </StrictMode>,
  );
  await flush();
  return { controller, session, recap, requests, api, memory, data, unmount: rendered.unmount };
}
it.each([
  { lastReadSeq: 3, working: false, text: "APIを使います。", marker: true },
  { lastReadSeq: 5, working: false, text: "最後の指示", marker: false },
  { lastReadSeq: 3, working: true, text: "保留の根拠", marker: true },
])(
  "開く条件を実Bufferのカーソルで確かめる $lastReadSeq/$working",
  async ({ lastReadSeq, working, text, marker }) => {
    const { controller } = await mount({ lastReadSeq, working });
    const view = editor("再開");
    expect(selected(view)).toBe(text);
    expect(
      view.state.doc
        .toString()
        .split("\n")
        .filter((line) => line === "ここから未読"),
    ).toEqual(marker ? ["ここから未読"] : []);
    await act(() => controller.jumpBack());
    expect(selected(view)).toBe("前の回答");
  },
);
it("前回読んでいた位置が読み込んだ範囲より前のときは、開いたときのカーソルには使わず、Ctrl+o でその記録を含むページまで読み込んでから移る", async () => {
  const calls: string[] = [];
  const apiEvents: ConversationApi["events"] = async (_id, range) => {
    calls.push("before" in range ? `before:${range.before}` : `after:${range.after}`);
    if ("before" in range) {
      const older = events.filter((event) => event.seq < range.before);
      const page = older.slice(-2);
      return { events: page, lastSeq: 5, hasMore: older.length > page.length };
    }
    return { events: [], lastSeq: 5, hasMore: false };
  };
  const { controller } = await mount({ lastReadSeq: 5, lastPosition: 2, apiEvents });
  const view = editor("再開");
  expect(selected(view)).toBe("保留の根拠");

  await act(() => controller.jumpBack());
  await flush();

  expect({ selected: selected(view), calls }).toEqual({
    selected: "前の回答",
    calls: ["before:6", "before:4"],
  });
});
it("（US-082）裏で動くサブエージェントの記録だけが既読の位置より後に届いても、「ここから未読」を出さず、開いた位置も変わらない", async () => {
  const subagentEvents: Event[] = [
    ...events,
    {
      seq: 6,
      createdAt: 6,
      type: "subagent_started",
      payload: {
        task_id: "t1",
        run_id: null,
        agent_tool_use_id: "agent",
        tool_use_id: "agent",
        background: true,
        description: "調べる",
        subagent_type: null,
        prompt: null,
        prompt_truncated: false,
      },
    },
    {
      seq: 7,
      createdAt: 7,
      type: "tool_use",
      payload: { tool_use_id: "r", name: "Read", input: {}, parent_tool_use_id: "agent" },
    },
    {
      seq: 8,
      createdAt: 8,
      type: "assistant_text",
      payload: { text: "子の応答", parent_tool_use_id: "agent" },
    },
  ];
  await mount({ lastReadSeq: 5, events: subagentEvents });
  const view = editor("再開");
  expect({
    cursor: selected(view),
    markers: view.state.doc
      .toString()
      .split("\n")
      .filter((line) => line === "ここから未読"),
  }).toEqual({ cursor: "最後の指示", markers: [] });
});
it("（US-073）既読が質問を渡したツールの呼び出しの記録までのとき、受け付けた結果の記録を未読に数えず、最後の発言にカーソルを置く", async () => {
  await mount({
    lastReadSeq: 4,
    events: [
      ...events.slice(0, 3),
      {
        seq: 4,
        createdAt: 4,
        type: "tool_use",
        payload: {
          tool_use_id: "ask",
          name: "mcp__mantra__ask_developer",
          input: { questions: [{ text: "コミットしてよいですか?" }] },
          parent_tool_use_id: null,
        },
      },
      {
        seq: 5,
        createdAt: 5,
        type: "tool_result",
        payload: {
          tool_use_id: "ask",
          is_error: false,
          content: "渡しました",
          truncated: false,
          bytes: 0,
        },
      },
    ],
  });
  const view = editor("再開");
  expect({
    cursor: selected(view),
    markers: view.state.doc
      .toString()
      .split("\n")
      .filter((line) => line === "ここから未読"),
  }).toEqual({ cursor: "最後の指示", markers: [] });
});
it("前回読んでいた位置がサブエージェントの記録を指すと、その後で会話の本文に並ぶ最初の記録の行へ戻る", async () => {
  const subagentEvents: Event[] = [
    ...events,
    {
      seq: 6,
      createdAt: 6,
      type: "assistant_text",
      payload: { text: "子の応答", parent_tool_use_id: "agent" },
    },
    {
      seq: 7,
      createdAt: 7,
      type: "assistant_text",
      payload: { text: "親の続き", parent_tool_use_id: null },
    },
  ];
  const { controller } = await mount({ lastReadSeq: 7, lastPosition: 6, events: subagentEvents });
  const view = editor("再開");
  await act(() => controller.jumpBack());
  expect(selected(view)).toBe("親の続き");
});
it("再読込は区切りを保ち、画面から離れてから開き直すと最後の発言に移り区切りが消える", async () => {
  const first = await mount();
  const memory = first.memory;
  first.unmount();
  const reload = await mount({ lastReadSeq: 5, memory });
  expect(selected(editor("再開"))).toBe("APIを使います。");
  expect(
    editor("再開")
      .state.doc.toString()
      .split("\n")
      .filter((line) => line === "ここから未読"),
  ).toEqual(["ここから未読"]);
  act(() => reload.recap.leave());
  reload.unmount();
  await mount({ lastReadSeq: 5, memory });
  expect(selected(editor("再開"))).toBe("最後の指示");
  expect(
    editor("再開")
      .state.doc.toString()
      .split("\n")
      .filter((line) => line === "ここから未読"),
  ).toEqual([]);
});

it("本文を移動した後の再検証はカーソルとジャンプの履歴を変えない", async () => {
  const { controller, session } = await mount();
  const view = editor("再開");
  select(view, "最後の指示");
  await act(() => session.load());
  await flush();
  expect(selected(view)).toBe("最後の指示");
  await act(() => controller.jumpBack());
  expect(selected(view)).toBe("前の回答");
});
it("（US-014）前回読んでいた行が畳んだまとまりの中にあると、開いた直後の Ctrl+o でまとまりを開いてその行に戻る", async () => {
  const { controller } = await mount({
    events: [
      ...events,
      bashUse(6),
      bashResult(7, "a.ts"),
      {
        seq: 8,
        createdAt: 8,
        type: "assistant_text",
        payload: { text: "後の回答", parent_tool_use_id: null },
      },
    ],
    lastReadSeq: 8,
    lastPosition: 7,
  });
  const view = editor("再開");
  expect(view.state.doc.toString().split("\n").slice(-2)).toEqual([
    "▸ ツールの実行を表示 (1 件)",
    "後の回答",
  ]);
  await act(() => controller.jumpBack());
  await flush();
  expect(selected(view)).toBe("  ▸ 結果を表示 (1 行)");
  expect(view.state.doc.toString().split("\n").slice(-4)).toEqual([
    "▾ ツールの実行を隠す (1 件)",
    "● Bash(ls)",
    "  ▸ 結果を表示 (1 行)",
    "後の回答",
  ]);
});
it("開いた直後の前回位置はStrictModeでも履歴に1回だけ積まれる", async () => {
  const { controller } = await mount();
  await act(() => controller.jumpBack());
  expect(selected(editor("再開"))).toBe("前の回答");
  expect(controller.positions.jumps()).toEqual([]);
});

it.each([
  {
    beforeWorking: false,
    beforeRead: 5,
    working: true,
    lastReadSeq: 5,
    expected: "保留の根拠",
    marker: false,
  },
  {
    beforeWorking: true,
    beforeRead: 5,
    working: false,
    lastReadSeq: 3,
    expected: "APIを使います。",
    marker: true,
  },
])(
  "cached画面が最新loadより先にbindしても、最新の状態で一度だけ位置を決める $working/$lastReadSeq",
  async ({ beforeWorking, beforeRead, working, lastReadSeq, expected, marker }) => {
    const f = await mount({ working: beforeWorking, lastReadSeq: beforeRead });
    act(() => f.recap.leave());
    f.unmount();
    f.data.conversation.runState = working ? "working" : "idle";
    f.data.conversation.lastReadSeq = lastReadSeq;
    render(
      <StrictMode>
        <Layout
          controller={f.controller}
          main={<ConversationPage session={f.session} openAtTail />}
          renderRight={() => null}
        />
      </StrictMode>,
    );
    await act(() => f.session.load());
    await flush();
    const main = editor("再開");
    expect(selected(main)).toBe(expected);
    expect(
      main.state.doc
        .toString()
        .split("\n")
        .filter((line) => line === "ここから未読"),
    ).toEqual(marker ? ["ここから未読"] : []);
    select(main, "前の回答");
    await act(() => f.session.load());
    await flush();
    expect(selected(main)).toBe("前の回答");
  },
);

const choices: Event = {
  seq: 6,
  createdAt: 6,
  type: "question",
  payload: {
    request_id: "choice",
    questions: ["どちらにしますか?", "どちらにしますか?"].map((question) => ({
      question,
      header: question,
      multi_select: false,
      options: [{ label: "はい", description: "使います" }],
    })),
  },
};

const pending: NonNullable<Snapshot["pendingPermission"]> = {
  requestId: "permission",
  seq: 6,
  toolName: "Write",
  summary: "docs/a.md",
};
const permission: Event = {
  seq: pending.seq,
  createdAt: 6,
  type: "permission_request",
  payload: {
    request_id: pending.requestId,
    tool_name: pending.toolName,
    input: {},
    title: pending.summary,
  },
};
it("未読の許可の確認から開く", async () => {
  await mount({
    lastReadSeq: 5,
    events: [...events, permission],
    pendingPermission: pending,
  });
  const main = editor("再開");
  const expected = "許可の確認: Write(docs/a.md)";
  expect(main.state.doc.toString()).toContain(expected);
  expect({
    selected: selected(main),
    marker: main.state.doc.toString().includes("ここから未読"),
  }).toEqual({ selected: expected, marker: true });
});

it.each([
  { operation: "同じ発言内の改行", row: 2, column: 0, text: "2行目" },
  { operation: "同じ行の1文字先", row: 1, column: 1, text: "1行目" },
])("$operation に移動してから2秒止まって位置を保存する", async ({ row, column, text }) => {
  const { requests } = await mount({
    lastReadSeq: 1,
    events: [
      {
        seq: 1,
        createdAt: 1,
        type: "user_message",
        payload: { text: "1行目\n2行目", images: [], origin: "developer" },
      },
    ],
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  vi.useFakeTimers();
  try {
    const main = editor("再開");
    act(() => {
      main.dispatch({ selection: { anchor: main.state.doc.line(1).from + 2 } });
    });
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    const line = main.state.doc.line(row);
    act(() => {
      main.dispatch({ selection: { anchor: line.from + column } });
    });
    expect(selected(main)).toBe(text);
    expect(main.state.selection.main.head - line.from).toBe(column);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const positions = () =>
      requests.filter(
        (request) =>
          request &&
          typeof request === "object" &&
          "body" in request &&
          request.body &&
          typeof request.body === "object" &&
          "position" in request.body,
      );
    expect(positions()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(positions()).toEqual([{ id: "c", body: { position: 1 }, keepalive: false }]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { heading: "許可の確認: Write(docs/a.md)", target: "許可する", event: permission },
  {
    heading: "Q1. どちらにしますか?",
    target: "回答をまとめて送る",
    event: choices,
  },
])("$target に移動してから2秒で、対応するイベントの位置を保存する", async (item) => {
  const positions: unknown[] = [];
  await mount({
    events: [...events, item.event],
    pendingPermission: item.event.type === "permission_request" ? pending : undefined,
    api: {
      read: async (_id, body, keepalive) => {
        if (body.position !== undefined) positions.push({ position: body.position, keepalive });
      },
    },
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  vi.useFakeTimers();
  try {
    const main = editor("再開");
    select(main, "最後の指示");
    select(main, item.heading);
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    const menu = main.state.doc
      .toString()
      .split("\n")
      .find((line) => line.includes(item.target))!;
    select(main, menu);
    expect(selected(main)).toContain(item.target);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(positions).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(positions).toEqual([{ position: item.event.seq, keepalive: false }]);
  } finally {
    vi.useRealTimers();
  }
});

it("未記録の応答に移動したら位置送信を止め、記録の行に戻ると再開する", async () => {
  const positions: unknown[] = [];
  const { recap, session } = await mount({
    api: {
      read: async (_id, body, keepalive) => {
        if (body.position !== undefined) positions.push({ position: body.position, keepalive });
      },
    },
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  vi.useFakeTimers();
  try {
    const main = editor("再開");
    act(() => session.delta("入力中の回答"));
    select(main, "保留の根拠");
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    select(main, "入力中の回答");
    expect(selected(main)).toBe("入力中の回答");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(positions).toEqual([]);

    select(main, "最後の指示");
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    act(() => session.delta("の続き"));
    expect(selected(main)).toBe("最後の指示");
    act(() => {
      vi.advanceTimersByTime(200);
    });
    select(main, "保留の根拠");
    act(() => recap.leave());
    expect(positions).toEqual([
      { position: 3, keepalive: false },
      { position: 5, keepalive: true },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("再取得を待つ間に選んだ行と列を、未読区切りが挿入されても保つ", async () => {
  const f = await mount({ lastReadSeq: 5 });
  act(() => f.recap.leave());
  f.unmount();
  f.data.conversation.lastReadSeq = 3;
  render(
    <Layout
      controller={f.controller}
      main={<ConversationPage session={f.session} openAtTail />}
      renderRight={() => null}
    />,
  );
  await flush();
  const main = editor("再開");
  select(main, "保留の根拠");
  act(() => {
    main.dispatch({ selection: { anchor: main.state.selection.main.head + 1 } });
  });
  await act(() => f.session.load());
  await flush();
  const selection = main.state.selection.main.head;
  const line = main.state.doc.lineAt(selection);
  const lines = main.state.doc.toString().split("\n");
  expect({
    text: line.text,
    column: selection - line.from,
    unread: lines[lines.indexOf("ここから未読") + 1],
  }).toEqual({ text: "保留の根拠", column: 1, unread: "APIを使います。" });
});

const bashUse = (seq: number): Event => ({
  seq,
  createdAt: seq,
  type: "tool_use",
  payload: {
    tool_use_id: "bash",
    name: "Bash",
    input: { command: "ls" },
    parent_tool_use_id: null,
  },
});
const bashResult = (
  seq: number,
  content: string,
  extra: Partial<Extract<Event, { type: "tool_result" }>["payload"]> = {},
): Event => ({
  seq,
  createdAt: seq,
  type: "tool_result",
  payload: { tool_use_id: "bash", is_error: false, content, truncated: false, bytes: 0, ...extra },
});
it.each([
  {
    name: "ツールの実行",
    events: [...events.slice(0, 3), bashUse(4), bashResult(5, "a.ts")],
    lastReadSeq: 3,
    folded: ["最後の指示", "ここから未読", "▸ ツールの実行を表示 (1 件)"],
    expected: [
      "最後の指示",
      "ここから未読",
      "▾ ツールの実行を隠す (1 件)",
      "● Bash(ls)",
      "  ▸ 結果を表示 (1 行)",
    ],
  },
  {
    name: "AI の帯の中のツールの実行のあとの結果",
    events: [
      ...events.slice(0, 3),
      { ...events[3], payload: { text: "調べます", parent_tool_use_id: null } },
      bashUse(5),
      bashResult(6, "a.ts"),
    ],
    lastReadSeq: 5,
    folded: [
      "調べます",
      "▸ ツールの実行を表示 (1 件)",
      "ここから未読",
      "▸ ツールの実行を表示 (1 件)",
    ],
    expected: [
      "調べます",
      "▾ ツールの実行を隠す (1 件)",
      "● Bash(ls)",
      "ここから未読",
      "▾ ツールの実行を隠す (1 件)",
      "  ▸ 結果を表示 (1 行)",
    ],
  },
] as Array<{
  name: string;
  events: Event[];
  lastReadSeq: number;
  folded: string[];
  expected: string[];
}>)(
  "（US-014）未読の最初が$nameのとき、「ここから未読」のあとに「AI」の札とツールの実行のまとまりの要約の行が続く",
  async ({ events, lastReadSeq, folded, expected }) => {
    await mount({ events, lastReadSeq });
    const view = editor("再開");
    expect(view.state.doc.toString().split("\n").slice(-folded.length)).toEqual(folded);
    await openToolGroups(view);
    expect(view.state.doc.toString().split("\n").slice(-expected.length)).toEqual(expected);
  },
);
