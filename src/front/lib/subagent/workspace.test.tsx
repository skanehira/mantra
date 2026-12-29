import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { ItemWindow } from "../../items/ItemWindow";
import { lineView } from "../../items/item-window.test-support";
import { ConversationPage } from "../../pages/conversation/ConversationPage";
import { createConversationApi } from "../conversation/api";
import { ConversationSession } from "../conversation/session";
import type { Event, Snapshot } from "../conversation/types";
import { createSubagentWorkspace } from "./workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const at = new Date(2026, 11, 1, 14, 2).getTime();
const events: Event[] = [
  {
    seq: 1,
    createdAt: at,
    type: "user_message",
    payload: { text: "調べて", images: [], origin: "developer" },
  },
  {
    seq: 2,
    createdAt: at,
    type: "tool_use",
    payload: {
      tool_use_id: "agent",
      name: "Agent",
      input: { description: "期限を調べる", prompt: "決済の期限を調べて" },
      parent_tool_use_id: null,
    },
  },
  {
    seq: 3,
    createdAt: at,
    type: "subagent_started",
    payload: {
      task_id: "a1",
      run_id: null,
      agent_tool_use_id: "agent",
      tool_use_id: "agent",
      background: true,
      description: "期限を調べる",
      subagent_type: null,
      prompt: "決済の期限を調べて",
      prompt_truncated: false,
    },
  },
  {
    seq: 4,
    createdAt: at,
    type: "tool_use",
    payload: {
      tool_use_id: "edit",
      name: "Edit",
      input: { file_path: "/p/a.ts" },
      parent_tool_use_id: "agent",
    },
  },
  {
    seq: 5,
    createdAt: at,
    type: "diff",
    payload: {
      tool_use_id: "edit",
      path: "a.ts",
      change: "edit",
      hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-a", "+b"] }],
      truncated: false,
      parent_tool_use_id: "agent",
    },
  },
];
const ended: Event = {
  seq: 6,
  createdAt: at,
  type: "subagent_ended",
  payload: {
    task_id: "a1",
    run_id: null,
    agent_tool_use_id: "agent",
    status: "completed",
    summary: "30 日です",
    truncated: false,
    usage: null,
  },
};
const snapshot: Snapshot = {
  conversation: {
    id: "c",
    projectId: "p",
    projectName: "p",
    title: "決済",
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
    lastReadSeq: 5,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};

function manualSchedule() {
  const timers = new Set<{ fn: () => void; ms: number }>();
  return {
    schedule: (fn: () => void, ms: number) => {
      const timer = { fn, ms };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    count: (ms: number) => [...timers].filter((timer) => timer.ms === ms).length,
    async advance(ms: number) {
      const due = [...timers].filter((timer) => timer.ms === ms);
      for (const timer of due) {
        timers.delete(timer);
        await act(async () => {
          timer.fn();
          await Promise.resolve();
        });
      }
    },
  };
}

async function mount(
  parent = "c",
  extra: Event[] = [],
  initial: Event[] = events,
  load: "all" | "snapshot" = "all",
  tree?: ReactNode,
  options: { contents?: Record<number, string> } = {},
) {
  const recorded = [...initial, ...extra];
  const lastSeq = recorded.at(-1)?.seq ?? 0;
  const requests: string[] = [];
  const controller = new BufferController({ url: "/conversations/c" });
  const scheduler = manualSchedule();
  let currentNow = at;
  const session = new ConversationSession(
    "c",
    createConversationApi(async (url) => {
      const requested = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      requests.push(requested);
      const contentPath = /\/conversations\/c\/events\/(\d+)\/content$/.exec(requested);
      if (contentPath) {
        const content = options.contents?.[Number(contentPath[1])];
        return content === undefined
          ? Response.json(
              { error: { code: "not_found", message: "結果が見つかりません。" } },
              { status: 404 },
            )
          : Response.json({ content });
      }
      return Response.json(
        requested.includes("/events")
          ? { events: recorded, hasMore: false, lastSeq }
          : {
              ...structuredClone(snapshot),
              conversation: { ...snapshot.conversation, lastSeq, lastReadSeq: lastSeq },
            },
      );
    }),
    controller,
    { clientId: "tab", id: () => "id", now: () => currentNow, schedule: scheduler.schedule },
  );
  if (load === "snapshot") await session.refresh();
  else await session.load();
  const workspace = createSubagentWorkspace({
    controller,
    now: () => currentNow,
    schedule: scheduler.schedule,
    session: (id) => (id === "c" ? session : undefined),
    mainSession: () => ({ session, parent }),
    follow: () => () => {},
  });
  workspace.attach(session, "c");
  stops.push(workspace.start());
  render(
    <Layout
      controller={controller}
      tree={tree}
      main={<ConversationPage session={session} />}
      renderRight={(view) => workspace.right(view)}
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  return {
    controller,
    session,
    requests,
    scheduler,
    setNow: (value: number) => {
      currentNow = value;
    },
  };
}
const text = (view: EditorView) => view.state.doc.toString().split("\n");

it("作業のない会話では見出しに 0 件と出し、列名を省いて案内を出す", async () => {
  const { controller } = await mount("c", [], [events[0]]);
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  expect(list.getByRole("heading").textContent).toBe("サブエージェント0件決済");
  expect(list.queryByText("作業内容")).toBeNull();
  expect(list.getAllByRole("option").map((row) => row.textContent)).toEqual([
    "この会話にサブエージェントはありません。",
    "AI が Agent ツールで作業を任せると、ここに並びます。",
  ]);
});

const stockStarted: Event = {
  seq: 7,
  createdAt: at,
  type: "subagent_started",
  payload: {
    task_id: "a2",
    run_id: null,
    agent_tool_use_id: "agent2",
    tool_use_id: "agent2",
    background: true,
    description: "在庫を調べる",
    subagent_type: null,
    prompt: null,
    prompt_truncated: false,
  },
};

it("（US-082）古い作業が動作中でも先頭を選び、表示中の一覧に Space a で戻ると選んだ行を保つ", async () => {
  const user = userEvent.setup();
  const { controller } = await mount("c", [
    { ...stockStarted, seq: 6 },
    { ...ended, seq: 7, payload: { ...ended.payload, task_id: "a2", agent_tool_use_id: "agent2" } },
  ]);
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  const selected = () => within(list).getByRole("option", { selected: true }).textContent;
  expect(selected()).toBe("在庫を調べる  \uEAB2完了  ツール \uEB6D0 回  14:02  1分未満");

  await user.keyboard("j{Control>}w{/Control}h");
  expect(lineView(screen.getByRole("region", { name: "決済" })).contentDOM).toHaveFocus();
  await user.keyboard(" a");

  expect(list).toHaveFocus();
  expect(selected()).toBe("期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  1分未満");
});

it("（US-082）読み込み後に先頭に作業が増えても、選んでいた作業を Enter で開ける", async () => {
  const { controller, session } = await mount("c", [ended]);
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });

  act(() => session.receiveEvent(stockStarted));

  expect(
    within(list)
      .getAllByRole("option")
      .map((row) => row.textContent),
  ).toEqual([
    "在庫を調べる  \uEB19動作中  ツール \uEB6D0 回  14:02  1分未満",
    "期限を調べる  \uEAB2完了  ツール \uEB6D1 回  14:02  1分未満",
  ]);
  fireEvent.keyDown(list, { key: "Enter" });
  await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
});

it("記録の受信中に一覧で作業を選んだ後、上の親に子が増えてもそのまま Enter で開ける", async () => {
  const firstBatch = [
    events[0],
    { ...stockStarted, seq: 2 },
    ...events.slice(1).map((event) => ({ ...event, seq: event.seq + 1 })),
  ];
  const lastBatch: Event[] = [
    {
      seq: 7,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "確認中", parent_tool_use_id: "agent2" },
    },
    {
      seq: 8,
      createdAt: at,
      type: "tool_use",
      payload: { tool_use_id: "child", name: "Agent", input: {}, parent_tool_use_id: "agent" },
    },
    {
      seq: 9,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "調べます", parent_tool_use_id: "child" },
    },
  ];
  const { controller, session } = await mount("c", lastBatch, firstBatch, "snapshot");
  await act(() => controller.run("subagent.list"));
  act(() => firstBatch.forEach((event) => session.receiveEvent(event)));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });

  fireEvent.keyDown(list, { key: "j" });
  act(() => lastBatch.forEach((event) => session.receiveEvent(event)));
  expect(within(list).getAllByRole("option")[1].textContent).toBe(
    "└ (説明なし)  \uEB32不明  ツール \uEB6D0 回  14:02  —",
  );
  expect(within(list).getByRole("option", { selected: true }).textContent).toBe(
    "在庫を調べる  \uEB19動作中  ツール \uEB6D0 回  14:02  1分未満",
  );
  fireEvent.keyDown(list, { key: "Enter" });

  await screen.findByRole("region", { name: "サブエージェント: 在庫を調べる" });
});

it("行を選択して検索中に見出しを押しても、入力を続けて Esc で行選択に戻れる", async () => {
  const user = userEvent.setup();
  const { controller } = await mount("c", [{ ...stockStarted, seq: 6 }]);
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  await user.keyboard("jV?在");
  const input = screen.getByRole("textbox", { name: "検索" });

  await user.click(list.getByRole("heading"));
  await user.keyboard("庫");

  expect(input).toHaveValue("在庫");
  expect(screen.getByRole("status").textContent).toBe("COMMAND");
  await user.keyboard("{Escape}");
  expect(list.getByRole("listbox")).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("VISUAL LINE");
  expect(list.getByRole("option", { selected: true }).textContent).toBe(
    "期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  1分未満",
  );
});

it("0 件の案内を押しても検索欄の入力を続けて取り消せる", async () => {
  const user = userEvent.setup();
  const { controller } = await mount("c", [], [events[0]]);
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  await user.keyboard("/");

  await user.click(within(list).getByText("この会話にサブエージェントはありません。"));

  expect(screen.getByRole("textbox", { name: "検索" })).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("COMMAND");
  await user.keyboard("j{Escape}");
  expect(list).toHaveFocus();
});

it("ツリーを検索中に作業行を押して戻ると、前の表示を開き、検索をツリーで確定できる", async () => {
  const user = userEvent.setup();
  const { controller, session } = await mount(
    "c",
    [],
    events,
    "all",
    <ItemWindow
      side="tree"
      name="ツリー"
      lines={[
        { kind: "text", text: "一" },
        { kind: "text", text: "二番" },
      ]}
      onReady={() => {}}
    />,
  );
  act(() => session.openSubagent?.("agent"));
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  const tree = screen.getByRole("listbox", { name: "ツリー" });
  await user.click(within(tree).getByText("一"));
  await user.keyboard("/二");
  const input = screen.getByRole("textbox", { name: "検索" });

  await user.click(list.getByText("期限を調べる"));
  expect(screen.getByRole("status").textContent).toBe("COMMAND");
  expect(input).toHaveFocus();
  await user.click(list.getByRole("button", { name: /戻る$/ }));

  await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  await user.keyboard("番");
  expect(input).toHaveValue("二番");
  expect(screen.getByRole("status").textContent).toBe("COMMAND");
  await user.keyboard("{Enter}");
  expect(tree).toHaveFocus();
  expect(within(tree).getByRole("option", { selected: true }).textContent).toBe("二番");
});

it("通常のコマンドを入力中に作業行をダブルクリックしても、一覧でコマンド入力を続けられる", async () => {
  const user = userEvent.setup();
  const { controller } = await mount();
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  await user.keyboard(":he");

  await user.dblClick(within(list).getByText("期限を調べる"));
  await user.keyboard("lp");

  expect(screen.getByRole("textbox", { name: "コマンド" })).toHaveValue("help");
  expect(screen.getByRole("status").textContent).toBe("COMMAND");
  await user.keyboard("{Escape}");
  expect(list).toHaveFocus();
});

it.each(["/", "?"])(
  "会話本文を %s で検索中に別の作業をクリックすると、一覧に移って Enter でその作業を開ける",
  async (key) => {
    const user = userEvent.setup();
    const { controller } = await mount("c", [{ ...stockStarted, seq: 6 }]);
    await act(() => controller.run("subagent.list"));
    const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
    const conversation = within(screen.getByRole("region", { name: "決済" }));
    await user.keyboard(`j{Control>}w{/Control}hG${key}abc`);
    const search = conversation.getByRole("textbox", { name: "" });
    expect(search).toHaveFocus();
    expect(search).toHaveValue("abc");

    await user.click(within(list).getByText("在庫を調べる"));

    expect(list).toHaveFocus();
    expect(search).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    const detail = await screen.findByRole("region", { name: "サブエージェント: 在庫を調べる" });
    expect(lineView(detail).contentDOM).toHaveFocus();
  },
);

it("一覧の検索中に作業をクリックすると、検索が閉じて一覧に戻り、Enter でその作業を開ける", async () => {
  const { controller } = await mount("c", [{ ...stockStarted, seq: 6 }]);
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  fireEvent.keyDown(list, { key: "j" });
  fireEvent.keyDown(list, { key: "/" });
  const search = screen.getByRole("textbox", { name: "検索" });
  fireEvent.change(search, { target: { value: "配送" } });

  fireEvent.mouseDown(within(list).getByText("在庫を調べる"));

  expect(list).toHaveFocus();
  expect(search).not.toBeInTheDocument();
  fireEvent.keyDown(list, { key: "Enter" });
  await screen.findByRole("region", { name: "サブエージェント: 在庫を調べる" });
});

it.each([
  ["戻る", "サブエージェント: 期限を調べる"],
  ["閉じる", "決済"],
])("一覧を検索中に「%s」を押すと、検索を終了して「%s」にフォーカスする", async (button, title) => {
  const { controller, session } = await mount("c", [{ ...stockStarted, seq: 6 }]);
  act(() => session.openSubagent?.("agent"));
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  fireEvent.keyDown(list.getByRole("listbox"), { key: "/" });
  const search = screen.getByRole("textbox", { name: "検索" });
  fireEvent.change(search, { target: { value: "在庫" } });

  fireEvent.click(list.getByRole("button", { name: new RegExp(`${button}$`) }));

  const destination = await screen.findByRole("region", { name: title });
  expect(lineView(destination).contentDOM).toHaveFocus();
  expect(search).not.toBeInTheDocument();
});

it("通常のコマンド入力中に一覧を閉じると、右のウィンドウの下の行のコマンド行を閉じて会話にフォーカスが戻る", async () => {
  const { controller } = await mount();
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  fireEvent.keyDown(list.getByRole("listbox"), { key: ":" });
  const input = screen.getByRole("textbox", { name: "コマンド" });
  fireEvent.change(input, { target: { value: "help" } });
  const close = list.getByRole("button", { name: /閉じる$/ });

  fireEvent.mouseDown(close);
  fireEvent.click(close);

  expect({
    command: controller.snapshot().command,
    input: screen.queryByRole("textbox", { name: "コマンド" }),
    mode: controller.snapshot().mode,
    focused:
      lineView(screen.getByRole("region", { name: "決済" })).contentDOM === document.activeElement,
  }).toEqual({ command: null, input: null, mode: "NORMAL", focused: true });
});

it("0 件の案内で始めた検索を取り消すと、最初に届いた一覧の先頭の作業を開ける", async () => {
  const recorded = [...events, ended, stockStarted];
  const { controller, session } = await mount("c", [], recorded, "snapshot");
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  fireEvent.keyDown(list, { key: "?" });
  const search = screen.getByRole("textbox", { name: "検索" });
  fireEvent.change(search, { target: { value: "配送" } });

  act(() => recorded.forEach((event) => session.receiveEvent(event)));
  fireEvent.keyDown(search, { key: "Escape" });
  fireEvent.keyDown(list, { key: "Enter" });

  await screen.findByRole("region", { name: "サブエージェント: 在庫を調べる" });
});

it("一覧を読み込み中に開くと、全記録が届いたときに先頭の作業を選び、その後の更新では選び直さない", async () => {
  const { controller, session } = await mount("c", [ended, stockStarted], events, "snapshot");
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  act(() => events.forEach((event) => session.receiveEvent(event)));
  act(() => {
    session.receiveEvent(ended);
    session.receiveEvent(stockStarted);
  });
  const selected = () => list.getByRole("option", { selected: true }).textContent;
  expect(selected()).toBe("在庫を調べる  \uEB19動作中  ツール \uEB6D0 回  14:02  1分未満");
  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  act(() =>
    session.receiveEvent({
      ...ended,
      seq: 8,
      payload: { ...ended.payload, task_id: "a2", agent_tool_use_id: "agent2" },
    }),
  );
  expect(selected()).toBe("期限を調べる  \uEAB2完了  ツール \uEB6D1 回  14:02  1分未満");
});

it("（US-082）失敗した作業と止まった作業の状態のアイコンは Nerd Font のグリフで描かれる", async () => {
  const { controller } = await mount("c", [
    { ...stockStarted, seq: 6 },
    { ...ended, seq: 7, payload: { ...ended.payload, status: "failed" } },
    {
      ...ended,
      seq: 8,
      payload: { ...ended.payload, task_id: "a2", agent_tool_use_id: "agent2", status: "stopped" },
    },
  ]);
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  const icon = (name: string) =>
    list
      .getAllByRole("option")
      .find((option) => option.textContent?.includes(name))!
      .querySelector(".subagent-status .nf")?.textContent;
  expect({ failed: icon("期限を調べる"), stopped: icon("在庫を調べる") }).toEqual({
    failed: "\uEA76",
    stopped: "\uEAD7",
  });
});

it("一覧の見出しに件数と会話の題名を出し、一覧を閉じると会話に戻る", async () => {
  const { controller } = await mount();
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  expect(list.getByRole("heading").textContent).toBe("サブエージェント1件決済");
  expect(list.getByText("作業内容").parentElement!.textContent).toBe(
    "状態作業内容ツール開始時刻作業時間",
  );
  expect(list.getAllByRole("button").map((button) => button.textContent)).toEqual(["q閉じる"]);
  await act(async () => {
    fireEvent.click(list.getByRole("button"));
  });
  expect(controller.right.current).toBeNull();
  expect(controller.snapshot().active).toBe("main");
});

it("別の表示から一覧を開いたときは、戻るボタンで前の表示に戻れる", async () => {
  const { controller, session } = await mount();
  act(() => session.openSubagent?.("agent"));
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  const buttons = list.getAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual(["Ctrl+h戻る", "q閉じる"]);
  await act(async () => {
    fireEvent.click(buttons[0]);
  });
  await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
});

it("（US-082）設定行の後の作業名で一覧を検索して開くと、見出しは同じ作業名で依頼には設定行も残る", async () => {
  const name = "在庫の引き当て処理と期限を過ぎたときの予約の取り消しを確認する";
  const { controller } = await mount("c", [
    {
      seq: 6,
      createdAt: at,
      type: "subagent_started",
      payload: {
        task_id: "a2",
        run_id: null,
        agent_tool_use_id: "agent2",
        tool_use_id: "agent2",
        background: true,
        description: "ROOT=/work",
        subagent_type: null,
        prompt: `ROOT=/work\n${name}\n詳細を報告してください`,
        prompt_truncated: false,
      },
    },
  ]);
  await act(() => controller.run("subagent.list"));
  const list = within(screen.getByRole("region", { name: "サブエージェント: 決済" }));
  const window = list.getByRole("listbox");
  fireEvent.keyDown(window, { key: "j" });
  fireEvent.keyDown(window, { key: "/" });
  const search = screen.getByRole("textbox", { name: "検索" });
  fireEvent.change(search, { target: { value: "取り消し" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(list.getByRole("option", { selected: true }).textContent).toBe(
    `${name}  \uEB19動作中  ツール \uEB6D0 回  14:02  1分未満`,
  );
  fireEvent.keyDown(window, { key: "Enter" });
  const shown = await screen.findByRole("region", { name: `サブエージェント: ${name}` });
  expect(text(lineView(shown)).slice(5)).toEqual([
    "依頼",
    "ROOT=/work",
    name,
    "詳細を報告してください",
    "動作中…",
  ]);
});

it("（US-082）動いているあいだは一覧の状況が動作中で、終わると完了に変わり、表示の末尾に報告と区切りの行が並ぶ", async () => {
  const { controller, session } = await mount();
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("region", { name: "サブエージェント: 決済" });
  expect(text(lineView(list))).toEqual(["期限を調べる  動作中  ツール 1 回  14:02  1分未満"]);
  fireEvent.keyDown(lineView(list).contentDOM, { key: "Enter" });
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  expect(text(lineView(shown)).slice(-2)).toEqual(["▸ ツールの実行を表示 (1 件)", "動作中…"]);

  act(() => session.receiveEvent(ended));

  await waitFor(() =>
    expect(text(lineView(shown)).slice(-4)).toEqual([
      "▸ ツールの実行を表示 (1 件)",
      "報告",
      "30 日です",
      "完了しました",
    ]),
  );
  await act(() => controller.run("back"));
  expect(text(lineView(screen.getByRole("region", { name: "サブエージェント: 決済" })))).toEqual([
    "期限を調べる  完了  ツール 1 回  14:02  1分未満",
  ]);
});

it("（US-082）一覧と詳細の先頭の作業時間は 30 秒ごとに計算し直し、動いている回が終わると止まる", async () => {
  const { controller, session, scheduler, setNow } = await mount();
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  expect(within(list).getByRole("option").textContent).toBe(
    "期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  1分未満",
  );
  expect(scheduler.count(30_000)).toBe(1);
  setNow(at + 3 * 60_000);
  await scheduler.advance(30_000);
  expect(within(list).getByRole("option").textContent).toBe(
    "期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  3分",
  );
  fireEvent.keyDown(list, { key: "Enter" });
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  expect(text(lineView(shown))[3]).toBe("作業時間  3分");
  setNow(at + 5 * 60_000);
  await scheduler.advance(30_000);
  await waitFor(() => expect(text(lineView(shown))[3]).toBe("作業時間  5分"));

  act(() => session.receiveEvent(ended));

  await waitFor(() =>
    expect(text(lineView(shown)).slice(-4)).toEqual([
      "▸ ツールの実行を表示 (1 件)",
      "報告",
      "30 日です",
      "完了しました",
    ]),
  );
  expect(text(lineView(shown))[3]).toBe("作業時間  1分未満");
  expect(scheduler.count(30_000)).toBe(0);

  await act(() => controller.run("back"));
  expect(text(lineView(screen.getByRole("region", { name: "サブエージェント: 決済" })))).toEqual([
    "期限を調べる  完了  ツール 1 回  14:02  1分未満",
  ]);
  expect(scheduler.count(30_000)).toBe(0);
});

it("（US-082）完了した作業と動いている作業が一覧に混ざっていても 30 秒ごとに計算し直し、動いている回が終わると止まる", async () => {
  const { controller, session, scheduler, setNow } = await mount("c", [
    { ...stockStarted, seq: 6 },
    { ...ended, seq: 7, payload: { ...ended.payload, task_id: "a2", agent_tool_use_id: "agent2" } },
  ]);
  await act(() => controller.run("subagent.list"));
  const list = screen.getByRole("listbox", { name: "サブエージェント: 決済" });
  const rows = () =>
    within(list)
      .getAllByRole("option")
      .map((row) => row.textContent);
  expect(rows()).toEqual([
    "在庫を調べる  \uEAB2完了  ツール \uEB6D0 回  14:02  1分未満",
    "期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  1分未満",
  ]);
  expect(scheduler.count(30_000)).toBe(1);
  setNow(at + 3 * 60_000);
  await scheduler.advance(30_000);
  expect(rows()).toEqual([
    "在庫を調べる  \uEAB2完了  ツール \uEB6D0 回  14:02  1分未満",
    "期限を調べる  \uEB19動作中  ツール \uEB6D1 回  14:02  3分",
  ]);

  act(() => session.receiveEvent({ ...ended, seq: 8 }));

  await waitFor(() =>
    expect(rows()).toEqual([
      "在庫を調べる  \uEAB2完了  ツール \uEB6D0 回  14:02  1分未満",
      "期限を調べる  \uEAB2完了  ツール \uEB6D1 回  14:02  1分未満",
    ]),
  );
  expect(scheduler.count(30_000)).toBe(0);
});

it("（US-082）完了した回に続く動いている回がある詳細でも 30 秒ごとに作業時間を計算し直す", async () => {
  const secondRun: Event = {
    seq: 7,
    createdAt: at + 60_000,
    type: "subagent_started",
    payload: {
      task_id: "a2",
      run_id: null,
      agent_tool_use_id: "agent",
      tool_use_id: "agent",
      background: true,
      description: "期限を調べる",
      subagent_type: null,
      prompt: "決済の期限を調べて",
      prompt_truncated: false,
    },
  };
  const { session, scheduler, setNow } = await mount("c", [
    { ...ended, seq: 6, createdAt: at + 60_000 },
    secondRun,
  ]);
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  expect(text(lineView(shown))[3]).toBe("作業時間  1分");
  expect(scheduler.count(30_000)).toBe(1);
  setNow(at + 3 * 60_000);
  await scheduler.advance(30_000);
  await waitFor(() => expect(text(lineView(shown))[3]).toBe("作業時間  3分"));
});

it("（US-082）サブエージェントの差分へ移ると、右にそのサブエージェントの表示を開いて差分の行に置く", async () => {
  const { session } = await mount();
  act(() => {
    void session.openRecord(5, 1);
  });
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  await waitFor(() => {
    const view = lineView(shown);
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("1 +b");
  });
});

it("サブエージェントの表示で i を押すと入力欄を開かずにエラーのメッセージを出す", async () => {
  const { controller, session } = await mount();
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  fireEvent.keyDown(lineView(shown).contentDOM, { key: "i" });
  expect({
    notice: controller.snapshot().notice,
    prompt: controller.snapshot().prompt,
  }).toEqual({
    notice: {
      message: "サブエージェントの表示からは送れません。会話の AI に指示を送ってください",
      kind: "error",
    },
    prompt: null,
  });
});

it("右のスレッドで Space a を押すと、スレッドの会話のサブエージェントの一覧を開く", async () => {
  const { controller } = await mount();
  act(() => controller.openRight({ view: "stock-thread", target: "t1", parent: "c" }));
  await act(() => controller.run("subagent.list"));
  expect(controller.right.current).toEqual({ view: "subagents", target: "t1", parent: "c" });
});

it("表示のカーソルが末尾の行にあると、記録が届いたとき新しい末尾の行へ動く", async () => {
  const { session } = await mount();
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(shown);
  const last = view.state.doc.line(view.state.doc.lines);
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: last.from } });
  });

  act(() =>
    session.receiveEvent({
      seq: 6,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "続けます", parent_tool_use_id: "agent" },
    }),
  );

  await waitFor(() => expect(text(view).slice(-2)).toEqual(["続けます", "動作中…"]));
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("動作中…");
});

it("（US-082）表示で末尾の行が見えていないときは記録が届いても表示は末尾へ戻らず、末尾が見える位置に戻ると次の記録から末尾について行く", async () => {
  const { session } = await mount();
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(shown);
  const last = () => view.state.doc.line(view.state.doc.lines);
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: last().from } });
  });
  let top = 800;
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
    if (this.classList.contains("cm-line") && this.textContent === last().text)
      return new DOMRect(0, top, 0, 24);
    return new DOMRect(0, 0, 0, 0);
  });
  const frames = async () => {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  try {
    act(() =>
      session.receiveEvent({
        seq: 6,
        createdAt: at,
        type: "assistant_text",
        payload: { text: "続けます", parent_tool_use_id: "agent" },
      }),
    );
    await waitFor(() => expect(text(view).slice(-2)).toEqual(["続けます", "動作中…"]));
    await frames();
    expect({
      cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({ cursor: "動作中…", scrollTop: 0 });

    top = 396;
    act(() =>
      session.receiveEvent({
        seq: 7,
        createdAt: at,
        type: "assistant_text",
        payload: { text: "さらに続けます", parent_tool_use_id: "agent" },
      }),
    );
    await waitFor(() => expect(text(view)).toContain("さらに続けます"));
    await frames();
    expect({
      cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({ cursor: "動作中…", scrollTop: 20 });
  } finally {
    spy.mockRestore();
  }
});

it("issue の会話の表示から開いたサブエージェントの表示は、issue に結びつけて右に開く", async () => {
  const { controller, session } = await mount("i1");
  act(() => session.openSubagent?.("agent"));
  expect(controller.right.current).toEqual({ view: "subagent", target: "c/agent", parent: "i1" });
});

it("表示のカーソルが末尾以外の行にあると、記録が届いてもカーソルは同じ行に残る", async () => {
  const { session } = await mount();
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(shown);
  act(() => {
    view.focus();
    view.dispatch({
      selection: { anchor: view.state.doc.line(text(view).indexOf("決済の期限を調べて") + 1).from },
    });
  });

  act(() =>
    session.receiveEvent({
      seq: 6,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "続けます", parent_tool_use_id: "agent" },
    }),
  );

  await waitFor(() => expect(text(view).slice(-2)).toEqual(["続けます", "動作中…"]));
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("決済の期限を調べて");
});

it("本文を API から取得する結果を末尾の要約の行で開いても、カーソルは要約の行に残る", async () => {
  const records: Event[] = [
    {
      seq: 1,
      createdAt: at,
      type: "user_message",
      payload: { text: "調べて", images: [], origin: "developer" },
    },
    {
      seq: 2,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "agent",
        name: "Agent",
        input: { description: "期限を調べる", prompt: "決済の期限を調べて" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      createdAt: at,
      type: "subagent_started",
      payload: {
        task_id: "a1",
        run_id: null,
        agent_tool_use_id: "agent",
        tool_use_id: "agent",
        background: true,
        description: "期限を調べる",
        subagent_type: null,
        prompt: "決済の期限を調べて",
        prompt_truncated: false,
      },
    },
    {
      seq: 4,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "読みます", parent_tool_use_id: "agent" },
    },
    {
      seq: 5,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "read",
        name: "Read",
        input: { file_path: "a.ts" },
        parent_tool_use_id: "agent",
      },
    },
    {
      seq: 6,
      createdAt: at,
      type: "tool_result",
      payload: {
        tool_use_id: "read",
        is_error: false,
        lines: 2,
        truncated: false,
        bytes: 10,
        parent_tool_use_id: "agent",
      },
    },
    {
      seq: 7,
      createdAt: at,
      type: "subagent_ended",
      payload: {
        task_id: "a1",
        run_id: null,
        agent_tool_use_id: "agent",
        status: "completed",
        summary: "完了",
        truncated: false,
        usage: null,
      },
    },
  ];
  const { session } = await mount("c", [], records, "all", undefined, {
    contents: { 6: "一行目\n二行目" },
  });
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(shown);
  const select = (line: string) => {
    act(() => {
      view.focus();
      view.dispatch({
        selection: {
          anchor: view.state.doc.line(text(view).findIndex((value) => value.includes(line)) + 1)
            .from,
        },
      });
    });
  };
  select("▸ ツールの実行を表示 (1 件)");
  fireEvent.keyDown(view.contentDOM, { key: "Enter" });
  await waitFor(() => expect(text(view).join("\n")).toContain("▸ 結果を表示 (2 行"));
  select("▸ 結果を表示 (2 行");
  fireEvent.keyDown(view.contentDOM, { key: "Enter" });
  await waitFor(() => expect(text(view).join("\n")).toContain("二行目"));
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toContain("結果を隠す");
});

it("サブエージェントの表示で、ツールの実行のまとまり・ツールの結果・差分の残りの行で Enter を押すと、それぞれを開く", async () => {
  const written = Array.from({ length: 26 }, (_, index) => `+行 ${index + 1}`);
  const { session } = await mount("c", [
    {
      seq: 6,
      createdAt: at,
      type: "tool_result",
      payload: {
        tool_use_id: "edit",
        is_error: false,
        content: "書き換えました\n2 行目",
        truncated: false,
        bytes: 0,
        parent_tool_use_id: "agent",
      },
    },
    {
      seq: 7,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "write",
        name: "Write",
        input: { file_path: "/p/b.ts" },
        parent_tool_use_id: "agent",
      },
    },
    {
      seq: 8,
      createdAt: at,
      type: "diff",
      payload: {
        tool_use_id: "write",
        path: "b.ts",
        change: "edit",
        hunks: [{ old_start: 1, old_lines: 0, new_start: 1, new_lines: 26, lines: written }],
        truncated: false,
        parent_tool_use_id: "agent",
      },
    },
  ]);
  act(() => session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(shown);
  const enterOn = (line: string) => {
    act(() => {
      view.focus();
      view.dispatch({
        selection: { anchor: view.state.doc.line(text(view).indexOf(line) + 1).from },
      });
    });
    fireEvent.keyDown(view.contentDOM, { key: "Enter" });
  };
  const body = () => {
    const lines = text(view);
    return lines.slice(lines.findIndex((line) => /^[▸▾] ツールの実行/.test(line)));
  };

  const diffLines = written.map((line, index) => `${index + 1} ${line}`);
  const edited = ["● Edit(a.ts)", "1 -a", "1 +b"];
  const resultShown = ["  ▾ 結果を隠す (2 行・Edit(a.ts))", "  ⎿  書き換えました", "     2 行目"];

  enterOn("▸ ツールの実行を表示 (2 件)");
  await waitFor(() =>
    expect(body()).toEqual([
      "▾ ツールの実行を隠す (2 件)",
      ...edited,
      "  ▸ 結果を表示 (2 行・Edit(a.ts))",
      "● Write(b.ts)",
      ...diffLines.slice(0, 10),
      "1  残り 16 行 (Enter で開く)  ",
      "動作中…",
    ]),
  );
  enterOn("  ▸ 結果を表示 (2 行・Edit(a.ts))");
  await waitFor(() =>
    expect(body()).toEqual([
      "▾ ツールの実行を隠す (2 件)",
      ...edited,
      ...resultShown,
      "● Write(b.ts)",
      ...diffLines.slice(0, 10),
      "1  残り 16 行 (Enter で開く)  ",
      "動作中…",
    ]),
  );
  const { controller } = session;
  controller.options.keymap = {
    load: async () => ({ version: 1, entries: [] }),
    save: async () => {},
    subscribe: () => () => {},
  };
  await act(() => controller.command("unmap <CR>"));
  await waitFor(() => expect(body().at(-2)).toBe("1  残り 16 行  "));
  await act(() => controller.command("map O open"));
  await waitFor(() => expect(body().at(-2)).toBe("1  残り 16 行 (O で開く)  "));
  await act(() => controller.command("map <CR> open"));
  await act(() => controller.command("unmap O"));
  await waitFor(() => expect(body().at(-2)).toBe("1  残り 16 行 (Enter で開く)  "));
  enterOn("1  残り 16 行 (Enter で開く)  ");
  await waitFor(() =>
    expect(body()).toEqual([
      "▾ ツールの実行を隠す (2 件)",
      ...edited,
      ...resultShown,
      "● Write(b.ts)",
      ...diffLines,
      "動作中…",
    ]),
  );
});

it("（US-082）途中までを出した依頼の閉じていないコードの囲みは、切れたことを出す行と後ろの記録の行に及ばない", async () => {
  const { session } = await mount("c", [
    {
      seq: 6,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "agent2",
        name: "Agent",
        input: { description: "在庫を調べる", prompt: "" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 7,
      createdAt: at,
      type: "subagent_started",
      payload: {
        task_id: "a2",
        run_id: null,
        agent_tool_use_id: "agent2",
        tool_use_id: "agent2",
        background: true,
        description: "在庫を調べる",
        subagent_type: null,
        prompt: "## 依頼\n```ts\nconst a = 1;",
        prompt_truncated: true,
      },
    },
    {
      seq: 8,
      createdAt: at,
      type: "assistant_text",
      payload: { text: "**読みます**", parent_tool_use_id: "agent2" },
    },
  ]);
  act(() => session.openSubagent?.("agent2"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 在庫を調べる" });
  const parts = (selector: string) =>
    [...lineView(shown).contentDOM.querySelectorAll(selector)].map((part) => part.textContent);

  expect(parts(".cm-file-code-line")).toEqual(["const a = 1;"]);
  expect(parts(".cm-file-strong")).toEqual(["読みます"]);
  expect(text(lineView(shown)).slice(5, 11)).toEqual([
    "依頼",
    "## 依頼",
    "```ts",
    "const a = 1;",
    "(長いため途中までを出しています)",
    "**読みます**",
  ]);
});

it("終了の記録が無い回の報告と、サブエージェントの結果の本文を API から取得して表示する", async () => {
  const started: Event = {
    seq: 3,
    createdAt: at,
    type: "subagent_started",
    payload: {
      task_id: "a1",
      run_id: null,
      agent_tool_use_id: "agent",
      tool_use_id: "agent",
      background: false,
      description: "期限を調べる",
      subagent_type: null,
      prompt: "決済の期限を調べて",
      prompt_truncated: false,
    },
  };
  const reportEvents: Event[] = [
    {
      seq: 1,
      createdAt: at,
      type: "user_message",
      payload: { text: "調べて", images: [], origin: "developer" },
    },
    {
      seq: 2,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "agent",
        name: "Agent",
        input: { description: "期限を調べる", prompt: "決済の期限を調べて" },
        parent_tool_use_id: null,
      },
    },
    started,
    {
      seq: 4,
      createdAt: at,
      type: "tool_result",
      payload: {
        tool_use_id: "agent",
        is_error: false,
        lines: 1,
        truncated: false,
        bytes: 24,
      },
    },
  ];
  const first = await mount("c", [], reportEvents, "all", undefined, {
    contents: { 4: "期限は 30 日です。" },
  });
  act(() => first.session.openSubagent?.("agent"));
  const shown = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  await waitFor(() => expect(text(lineView(shown)).join("\n")).toContain("期限は 30 日です。"));
  expect(first.requests).toContain("/api/conversations/c/events/4/content");

  cleanup();
  const resultEvents: Event[] = [
    reportEvents[0]!,
    reportEvents[1]!,
    started.type === "subagent_started"
      ? { ...started, payload: { ...started.payload, background: true } }
      : started,
    {
      seq: 4,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "read",
        name: "Read",
        input: { file_path: "a.ts" },
        parent_tool_use_id: "agent",
      },
    },
    {
      seq: 5,
      createdAt: at,
      type: "tool_result",
      payload: {
        tool_use_id: "read",
        is_error: false,
        lines: 2,
        truncated: false,
        bytes: 10,
        parent_tool_use_id: "agent",
      },
    },
  ];
  const second = await mount("c", [], resultEvents, "all", undefined, {
    contents: { 5: "一行目\n二行目" },
  });
  act(() => second.session.openSubagent?.("agent"));
  const window = await screen.findByRole("region", { name: "サブエージェント: 期限を調べる" });
  const view = lineView(window);
  const enterOn = (line: string) => {
    act(() => {
      view.focus();
      view.dispatch({
        selection: {
          anchor: view.state.doc.line(text(view).findIndex((value) => value.includes(line)) + 1)
            .from,
        },
      });
    });
    fireEvent.keyDown(view.contentDOM, { key: "Enter" });
  };
  enterOn("▸ ツールの実行を表示 (1 件)");
  await waitFor(() => expect(text(view).join("\n")).toContain("▸ 結果を表示 (2 行"));
  enterOn("▸ 結果を表示 (2 行");
  await waitFor(() => expect(text(view).join("\n")).toContain("二行目"));
  expect(second.requests).toContain("/api/conversations/c/events/5/content");
});

it("subagent.list は会話を開いているときだけ使える動作として登録される", async () => {
  const { controller } = await mount("c", [], [events[0]]);
  expect(controller.actions.describe("subagent.list")?.requiresConversation).toBe(true);
});
