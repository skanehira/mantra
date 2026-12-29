import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { BackgroundCommandOutput } from "../../../shared/conversation/api";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { lineView } from "../../items/item-window.test-support";
import { ConversationPage } from "../../pages/conversation/ConversationPage";
import { createConversationApi } from "../conversation/api";
import { ConversationSession } from "../conversation/session";
import type { Event, Snapshot } from "../conversation/types";
import { createCommandWorkspace } from "./workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const at = new Date(2026, 11, 1, 14, 12).getTime();
const backgroundRecord = (seq: number, tasks: ("c1" | "c2")[]): Event => ({
  seq,
  createdAt: at,
  type: "background_tasks",
  payload: {
    tasks: tasks.map((taskId) => ({
      task_id: taskId,
      task_type: "local_bash",
      subagent_type: null,
      parent_task_id: null,
      description: taskId === "c1" ? "テストの監視" : "終わったコマンド",
      counted: "alive" as const,
      started_at: at,
      last_activity_at: null,
      tool_use_id: taskId === "c1" ? "bash-1" : "bash-2",
    })),
  },
});
const baseEvents: Event[] = [
  {
    seq: 1,
    createdAt: at,
    type: "user_message",
    payload: { text: "テストを裏で流して", images: [], origin: "developer" },
  },
  {
    seq: 2,
    createdAt: at,
    type: "tool_use",
    payload: {
      tool_use_id: "bash-1",
      name: "Bash",
      input: { command: "vp run test -- --watch\n二行目のコマンド" },
      parent_tool_use_id: null,
    },
  },
  {
    seq: 3,
    createdAt: at,
    type: "tool_use",
    payload: {
      tool_use_id: "bash-2",
      name: "Bash",
      input: { command: "echo done" },
      parent_tool_use_id: null,
    },
  },
  backgroundRecord(4, ["c1"]),
  backgroundRecord(5, ["c1", "c2"]),
  {
    seq: 6,
    createdAt: at + 60_000,
    type: "background_command_ended",
    payload: { task_id: "c2", status: "completed" },
  },
];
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
    lastSeq: 6,
    lastReadSeq: 6,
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

type MountOptions = {
  initial?: Event[];
  output?: (taskId: string) => Promise<BackgroundCommandOutput>;
  stop?: (taskId: string) => Promise<{ stopped: true }>;
  now?: () => number;
};

async function mount(
  extra: Event[] = [],
  {
    initial = baseEvents,
    output = async () => ({
      output: "切れた行\n\u001b[32m緑\u001b[0m\n末尾\n",
      total_bytes: 12_345,
      truncated: true,
    }),
    stop = async () => ({ stopped: true as const }),
    now,
  }: MountOptions = {},
) {
  const recorded = [...initial, ...extra];
  const lastSeq = recorded.at(-1)?.seq ?? 0;
  const controller = new BufferController({ url: "/conversations/c" });
  const scheduler = manualSchedule();
  let currentNow = at + 60_000;
  const env = {
    clientId: "tab",
    id: () => "id",
    now: now ?? (() => currentNow),
    schedule: scheduler.schedule,
  };
  const session = new ConversationSession(
    "c",
    createConversationApi(async (url) =>
      Response.json(
        (typeof url === "string" ? url : url instanceof URL ? url.href : url.url).includes(
          "/events",
        )
          ? { events: recorded, hasMore: false, lastSeq }
          : {
              ...structuredClone(snapshot),
              conversation: { ...snapshot.conversation, lastSeq, lastReadSeq: lastSeq },
            },
      ),
    ),
    controller,
    env,
  );
  await session.load();
  const calls = {
    stop: [] as string[],
    output: [] as string[],
  };
  const workspace = createCommandWorkspace({
    controller,
    now: env.now,
    schedule: scheduler.schedule,
    session: (id) => (id === "c" ? session : undefined),
    mainSession: () => ({ session, parent: "c" }),
    follow: () => () => {},
    api: {
      stopBackgroundTask: async (_id, taskId) => {
        calls.stop.push(taskId);
        return stop(taskId);
      },
      backgroundTaskOutput: async (_id, taskId) => {
        calls.output.push(taskId);
        return output(taskId);
      },
    },
  });
  stops.push(workspace.start());
  render(
    <Layout
      controller={controller}
      main={<ConversationPage session={session} />}
      renderRight={(view) => workspace.right(view)}
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  return { controller, session, scheduler, calls, setNow: (value: number) => (currentNow = value) };
}
const text = (view: EditorView) => view.state.doc.toString().split("\n");

async function openDetail(controller: BufferController, row: number) {
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  for (let index = 0; index < row; index += 1)
    fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  await act(async () => {
    fireEvent.keyDown(list.getByRole("listbox"), { key: "Enter" });
    await Promise.resolve();
  });
}

it("コマンドが無い会話では見出しに 0 件と出し、列名を省いて案内の 2 行を出す", async () => {
  const { controller } = await mount([], { initial: [baseEvents[0]] });
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  expect(list.getByRole("heading").textContent).toBe("コマンド0件決済");
  expect(list.queryByText("開始時刻")).toBeNull();
  expect(list.getAllByRole("option").map((row) => row.textContent)).toEqual([
    "この会話にバックグラウンドのコマンドはありません。",
    "AI が Bash を裏で動かすと、ここに並びます。",
  ]);
});

it("（US-078）一覧には新しい順に状態と表示名と開始時刻が並び、Enter で選んだコマンドの実際のコマンドの全文と出力の末尾が出る", async () => {
  const { controller } = await mount();
  await act(() => controller.run("command.list"));
  const region = screen.getByRole("region", { name: "コマンド: 決済" });
  const list = within(region);
  expect(list.getByRole("heading").textContent).toBe("コマンド2件決済");
  expect(list.getByText("開始時刻").parentElement!.textContent).toBe("状態コマンド開始時刻");
  expect(list.getAllByRole("option").map((row) => row.textContent)).toEqual([
    "\uEAB2完了  終わったコマンド  14:12",
    "\uEB19実行中  テストの監視  14:12",
    "Enter 開く",
  ]);

  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  expect(list.getByRole("option", { selected: true }).textContent).toBe(
    "\uEB19実行中  テストの監視  14:12",
  );
  expect(list.getAllByRole("option").at(-1)!.textContent).toBe("Enter 開く · x 止める");
  fireEvent.keyDown(list.getByRole("listbox"), { key: "Enter" });

  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() =>
    expect(text(lineView(detail))).toEqual([
      "状態  実行中",
      "開始  14:12",
      "経過  1分",
      "1  このコマンドを止める  ",
      "コマンド",
      "vp run test -- --watch",
      "二行目のコマンド",
      "出力",
      "末尾 8 KiB を出しています (全体 12345 バイト)。",
      "緑",
      "末尾",
    ]),
  );
  const view = lineView(detail);
  expect(view.contentDOM.querySelector(".cm-kind-output")?.textContent).toBe("緑");
  expect(
    [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-kind-output")]
      .flatMap((line) => [...line.querySelectorAll<HTMLElement>("span")])
      .some((span) => span.textContent === "緑" && span.style.color === "rgb(23, 107, 67)"),
  ).toBe(true);
});

it("（US-078）説明が無いコマンドの詳細の見出しには、実際に実行しているコマンドの 1 行目が出る", async () => {
  const events: Event[] = [
    baseEvents[0]!,
    {
      seq: 2,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "bash-1",
        name: "Bash",
        input: { command: "\n  vp run test -- --watch  \n二行目のコマンド" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      createdAt: at,
      type: "background_tasks",
      payload: {
        tasks: [
          {
            task_id: "c1",
            task_type: "local_bash",
            subagent_type: null,
            parent_task_id: null,
            description: "",
            counted: "alive",
            started_at: at,
            last_activity_at: null,
            tool_use_id: "bash-1",
          },
        ],
      },
    },
  ];
  const { controller } = await mount([], { initial: events });
  await openDetail(controller, 0);
  await screen.findByRole("region", { name: "コマンド: vp run test -- --watch" });
});

it("（US-078）すでに保存された会話のコマンドでも、同じ説明のコマンドの実行が 1 つに決まるときは、詳細に実際に実行しているコマンドの全文が出る", async () => {
  const events: Event[] = [
    baseEvents[0]!,
    {
      seq: 2,
      createdAt: at,
      type: "tool_use",
      payload: {
        tool_use_id: "saved-bash",
        name: "Bash",
        input: {
          command: "vp run test -- --watch\n二行目のコマンド",
          description: "テストの監視",
        },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      createdAt: at,
      type: "background_tasks",
      payload: {
        tasks: [
          {
            task_id: "c1",
            task_type: "local_bash",
            subagent_type: null,
            parent_task_id: null,
            description: "テストの監視",
            counted: "alive",
            started_at: at,
            last_activity_at: null,
            tool_use_id: null,
          },
        ],
      },
    },
  ];
  const { controller } = await mount([], { initial: events });
  await openDetail(controller, 0);
  const detail = await screen.findByRole("region", { name: "コマンド: テストの監視" });
  await waitFor(() => {
    const lines = text(lineView(detail));
    expect(lines).toContain("vp run test -- --watch");
    expect(lines).toContain("二行目のコマンド");
  });
});

it("（US-078）実行中のコマンドの出力は 2 秒ごとに読み直して新しいものに替わり、詳細を閉じると止める", async () => {
  let current = "最初の出力\n";
  const { controller, scheduler, calls } = await mount([], {
    output: async () => ({
      output: current,
      total_bytes: Buffer.byteLength(current),
      truncated: false,
    }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("最初の出力"));
  expect(calls.output).toEqual(["c1"]);
  expect(scheduler.count(2_000)).toBe(1);

  current = "次の出力\n";
  await scheduler.advance(2_000);
  await waitFor(() => {
    expect(text(lineView(detail))).toContain("次の出力");
    expect(text(lineView(detail))).not.toContain("最初の出力");
  });
  expect(calls.output).toEqual(["c1", "c1"]);
  expect(scheduler.count(2_000)).toBe(1);

  act(() => controller.closeRight());
  expect(scheduler.count(2_000)).toBe(0);
  expect(calls.output).toEqual(["c1", "c1"]);
});

it("（US-078）終わりの記録を受けると 1 回だけ読み直し、読み直しのあいだは前の出力を残す", async () => {
  let current = "前の出力\n";
  const { controller, session, scheduler, calls } = await mount([], {
    output: async () => ({
      output: current,
      total_bytes: Buffer.byteLength(current),
      truncated: false,
    }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("前の出力"));
  expect(calls.output).toEqual(["c1"]);

  current = "終わりのあとの出力\n";
  act(() =>
    session.receiveEvent({
      seq: 7,
      createdAt: at + 70_000,
      type: "background_command_ended",
      payload: { task_id: "c1", status: "completed" },
    }),
  );
  await waitFor(() => expect(text(lineView(detail))).toContain("終わりのあとの出力"));
  expect(calls.output).toEqual(["c1", "c1"]);
  expect(scheduler.count(2_000)).toBe(0);
  await scheduler.advance(2_000);
  expect(calls.output).toEqual(["c1", "c1"]);
});

it("（US-078）出力を読み取れないときはエラーと API のメッセージを出し、前に読めた出力を下に残して次の成功で消す", async () => {
  let fail = false;
  let current = "前の出力\n";
  const { controller, scheduler } = await mount([], {
    output: async () => {
      if (fail) throw new Error("コマンドの出力を読み取れませんでした");
      return {
        output: current,
        total_bytes: Buffer.byteLength(current),
        truncated: false,
      };
    },
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("前の出力"));

  fail = true;
  await scheduler.advance(2_000);
  await waitFor(() => {
    const lines = text(lineView(detail));
    expect(lines).toContain("出力を読み取れませんでした。");
    expect(lines).toContain("コマンドの出力を読み取れませんでした");
    expect(lines).toContain("前の出力");
    expect(lines.indexOf("出力を読み取れませんでした。")).toBeLessThan(lines.indexOf("前の出力"));
  });

  fail = false;
  current = "次の出力\n";
  await scheduler.advance(2_000);
  await waitFor(() => {
    const lines = text(lineView(detail));
    expect(lines).not.toContain("出力を読み取れませんでした。");
    expect(lines).toContain("次の出力");
  });
});

it("出力を読み込んでいるあいだは読み込み中と出し、状況が不明のコマンドでは読み取りを試さず出力は分かりません。と出す", async () => {
  let resolveFirst = (_value: BackgroundCommandOutput) => {};
  const pending = new Promise<BackgroundCommandOutput>((resolve) => {
    resolveFirst = resolve;
  });
  const loading = await mount([], { output: () => pending });
  await openDetail(loading.controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("出力を読み込み中…"));
  await act(async () => {
    resolveFirst({ output: "読めた\n", total_bytes: 8, truncated: false });
    await Promise.resolve();
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("読めた"));
  act(() => loading.controller.closeRight());
});

it("状況が不明のコマンドの詳細では読み取りを試さず、出力は分かりません。と出す", async () => {
  const events: Event[] = [
    baseEvents[0]!,
    baseEvents[1]!,
    backgroundRecord(3, []),
    backgroundRecord(4, ["c1"]),
    backgroundRecord(5, []),
  ];
  const { controller, calls, scheduler } = await mount([], { initial: events });
  await openDetail(controller, 0);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("出力は分かりません。"));
  expect(calls.output).toEqual([]);
  expect(scheduler.count(2_000)).toBe(0);
});

it("（US-078）一覧で x を押すと選んだ実行中のコマンドだけを止め、状態が止まったに変わって操作の案内も変わる", async () => {
  const user = userEvent.setup();
  const { controller, session, calls } = await mount();
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  await user.keyboard("x");
  await waitFor(() => expect(calls.stop).toEqual(["c1"]));
  expect(controller.snapshot().notice).toBeNull();

  act(() =>
    session.receiveEvent({
      seq: 7,
      createdAt: at + 70_000,
      type: "background_command_ended",
      payload: { task_id: "c1", status: "stopped" },
    }),
  );
  await waitFor(() =>
    expect(list.getByRole("option", { selected: true }).textContent).toBe(
      "\uEAD7止まった  テストの監視  14:12",
    ),
  );
  expect(list.getAllByRole("option").at(-1)!.textContent).toBe("Enter 開く");
});

it("実行中でも反応なしでもないコマンドを止めようとすると何もせずメッセージを出し、詳細のメニューからも 1 件止められる", async () => {
  const user = userEvent.setup();
  const { controller, calls } = await mount();
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  await user.keyboard("x");
  expect(calls.stop).toEqual([]);
  expect(controller.snapshot().notice).toEqual({
    message: "このコマンドは止められません",
    kind: "error",
  });

  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  fireEvent.keyDown(list.getByRole("listbox"), { key: "Enter" });
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() =>
    expect(text(lineView(detail)).some((line) => line.includes("このコマンドを止める"))).toBe(true),
  );
  const view = lineView(detail);
  const menuLine = text(view).findIndex((line) => line.includes("このコマンドを止める")) + 1;
  act(() => {
    view.focus();
    view.dispatch({
      selection: { anchor: view.state.doc.line(menuLine).from },
    });
  });
  fireEvent.keyDown(view.contentDOM, { key: "Enter" });
  await waitFor(() => expect(calls.stop).toEqual(["c1"]));
});

it("止める API が失敗したら API のメッセージをエラーのメッセージに出し、状態は変えない", async () => {
  const user = userEvent.setup();
  const { controller, calls } = await mount([], {
    stop: async () => {
      throw new Error("このコマンドはもう終わっています");
    },
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() =>
    expect(text(lineView(detail)).some((line) => line.includes("このコマンドを止める"))).toBe(true),
  );
  await user.keyboard("x");
  await waitFor(() =>
    expect(controller.snapshot().notice).toEqual({
      message: "このコマンドはもう終わっています",
      kind: "error",
    }),
  );
  expect(calls.stop).toEqual(["c1"]);
  expect(text(lineView(detail))).toContain("状態  実行中");
});

it("コマンドの表示で i を押すと入力欄を開かずにエラーのメッセージを出し、右のスレッドで Space j を押すとスレッドのコマンドの一覧を開く", async () => {
  const { controller } = await mount();
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  fireEvent.keyDown(lineView(detail).contentDOM, { key: "i" });
  expect({
    notice: controller.snapshot().notice,
    prompt: controller.snapshot().prompt,
  }).toEqual({
    notice: {
      message: "コマンドの表示からは送れません。会話の AI に指示を送ってください",
      kind: "error",
    },
    prompt: null,
  });

  act(() => controller.openRight({ view: "stock-thread", target: "t1", parent: "c" }));
  await act(() => controller.run("command.list"));
  expect(controller.right.current).toEqual({ view: "commands", target: "t1", parent: "c" });
});

it("経過は 30 秒ごとに計算し直す", async () => {
  const { controller, scheduler, setNow } = await mount();
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("経過  1分"));
  setNow(at + 4 * 60_000);
  await scheduler.advance(30_000);
  await waitFor(() => expect(text(lineView(detail))).toContain("経過  4分"));
});

it("反応なしのコマンドは一覧で止められ、詳細に止めるメニューと空の出力の案内を出して 2 秒ごとに読み直す", async () => {
  const user = userEvent.setup();
  const unresponsiveEvents: Event[] = [
    baseEvents[0]!,
    baseEvents[1]!,
    {
      seq: 3,
      createdAt: at,
      type: "background_tasks",
      payload: {
        tasks: [
          {
            task_id: "c1",
            task_type: "local_bash",
            subagent_type: null,
            parent_task_id: null,
            description: "テストの監視",
            counted: "unresponsive",
            started_at: at,
            last_activity_at: null,
            tool_use_id: "bash-1",
          },
        ],
      },
    },
  ];
  const { controller, calls, scheduler } = await mount([], {
    initial: unresponsiveEvents,
    output: async () => ({ output: "", total_bytes: 0, truncated: false }),
  });
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  expect(list.getAllByRole("option").map((row) => row.textContent)).toEqual([
    "\uEA6C反応なし  テストの監視  14:12",
    "Enter 開く · x 止める",
  ]);
  await user.keyboard("x");
  await waitFor(() => expect(calls.stop).toEqual(["c1"]));

  await openDetail(controller, 0);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => {
    const lines = text(lineView(detail));
    expect(lines).toContain("状態  反応なし");
    expect(lines.some((line) => line.includes("このコマンドを止める"))).toBe(true);
    expect(lines).toContain("まだ出力はありません。");
  });
  expect(scheduler.count(2_000)).toBe(1);
});

it("（US-078）失敗したコマンドと状態が不明なコマンドの状態のアイコンは Nerd Font のグリフで描かれる", async () => {
  const failedEvents: Event[] = [
    baseEvents[0],
    baseEvents[1],
    baseEvents[2],
    backgroundRecord(4, ["c1", "c2"]),
    {
      seq: 5,
      createdAt: at + 60_000,
      type: "background_command_ended",
      payload: { task_id: "c1", status: "failed" },
    },
    backgroundRecord(6, ["c1"]),
  ];
  const { controller } = await mount([], { initial: failedEvents });
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  const icon = (name: string) =>
    list
      .getAllByRole("option")
      .find((option) => option.textContent?.includes(name))!
      .querySelector(".command-status .nf")?.textContent;
  expect({ failed: icon("テストの監視"), unknown: icon("終わったコマンド") }).toEqual({
    failed: "\uEA76",
    unknown: "\uEB32",
  });
});

it("詳細の出力が替わっても、カーソルが末尾に無ければ同じ行に留まる", async () => {
  let current = "最初の出力\n";
  const { controller, scheduler } = await mount([], {
    output: async () => ({
      output: current,
      total_bytes: Buffer.byteLength(current),
      truncated: false,
    }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("最初の出力"));
  act(() => controller.place("right", 1, 0));
  expect(controller.windowPosition("right")?.line).toBe(1);

  current = "次の出力\n";
  await scheduler.advance(2_000);
  await waitFor(() => expect(text(lineView(detail))).toContain("次の出力"));
  expect(controller.windowPosition("right")?.line).toBe(1);
});

it("詳細の出力が増えたとき、カーソルが末尾にあれば新しい末尾の行へ移る", async () => {
  let current = "最初の出力\n";
  const { controller, scheduler } = await mount([], {
    output: async () => ({
      output: current,
      total_bytes: Buffer.byteLength(current),
      truncated: false,
    }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("最初の出力"));
  const last = text(lineView(detail)).length - 1;
  act(() => controller.place("right", last, 0));
  expect(controller.windowPosition("right")?.line).toBe(last);

  current = "最初の出力\n新しい行\n";
  await scheduler.advance(2_000);
  await waitFor(() => expect(text(lineView(detail))).toContain("新しい行"));
  expect(controller.windowPosition("right")?.line).toBe(last + 1);
});

it("（US-078）詳細で末尾の行が見えていないときは出力が新しくなっても表示は末尾へ戻らず、末尾が見える位置に戻ると次の出力から末尾について行く", async () => {
  let current = "最初の出力\n";
  const { controller, scheduler } = await mount([], {
    output: async () => ({
      output: current,
      total_bytes: Buffer.byteLength(current),
      truncated: false,
    }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", { name: "コマンド: テストの監視" });
  await waitFor(() => expect(text(lineView(detail))).toContain("最初の出力"));
  const view = lineView(detail);
  act(() => controller.place("right", text(view).length - 1, 0));
  const rects: Record<string, { top: number; bottom: number }> = {
    最初の出力: { top: 800, bottom: 824 },
  };
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
    const box = this.classList.contains("cm-line") ? rects[this.textContent ?? ""] : undefined;
    return box ? new DOMRect(0, box.top, 0, box.bottom - box.top) : new DOMRect(0, 0, 0, 0);
  });
  const frames = async () => {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  const shown = () => ({
    cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
    scrollTop: view.scrollDOM.scrollTop,
  });
  try {
    current = "最初の出力\n新しい行\n";
    await scheduler.advance(2_000);
    await waitFor(() => expect(text(view)).toContain("新しい行"));
    await frames();
    expect(shown()).toEqual({ cursor: "新しい行", scrollTop: 0 });

    rects["新しい行"] = { top: 396, bottom: 420 };
    rects["次の行"] = { top: 416, bottom: 440 };
    current = "最初の出力\n新しい行\n次の行\n";
    await scheduler.advance(2_000);
    await waitFor(() => expect(text(view)).toContain("次の行"));
    await frames();
    expect(shown()).toEqual({ cursor: "次の行", scrollTop: 40 });
  } finally {
    spy.mockRestore();
  }
});

it("（US-078）詳細で経過を計算し直したときは、末尾の行が見えていても表示を末尾へ合わせない", async () => {
  let clock = at + 60_000;
  const { controller, scheduler } = await mount([], {
    now: () => clock,
    output: async () => ({ output: "最初の出力\n", total_bytes: 16, truncated: false }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", { name: "コマンド: テストの監視" });
  await waitFor(() => expect(text(lineView(detail))).toContain("最初の出力"));
  const view = lineView(detail);
  act(() => controller.place("right", text(view).length - 1, 0));
  const elapsed = () => text(view).find((line) => line.startsWith("経過")) ?? "";
  const before = elapsed();
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
    if (this.classList.contains("cm-line") && this.textContent === "最初の出力")
      return new DOMRect(0, 396, 0, 24);
    return new DOMRect(0, 0, 0, 0);
  });
  try {
    clock = at + 120_000;
    await scheduler.advance(30_000);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect({
      elapsedChanged: elapsed() !== before,
      cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({ elapsedChanged: true, cursor: "最初の出力", scrollTop: 0 });
  } finally {
    spy.mockRestore();
  }
});

it("一覧の末尾の案内は、開くと止める操作の今の割り当てのキーを出す", async () => {
  const { controller } = await mount();
  await act(async () => {
    controller.options.keymap = {
      load: async () => ({ version: 1, entries: [] }),
      save: async () => {},
      subscribe: () => () => {},
    };
    await controller.command("unmap <CR>");
    await controller.command("map Z open");
    await controller.command("unmap x");
    await controller.command("map Y command.stop");
  });
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  expect(list.getAllByRole("option").at(-1)!.textContent).toBe("Z 開く · Y 止める");
});

it("一覧の末尾の案内向けに j を押しても最後のコマンドに留まり、先頭のコマンドの状態にフォールバックしない", async () => {
  const { controller } = await mount();
  await act(() => controller.run("command.list"));
  const list = within(screen.getByRole("region", { name: "コマンド: 決済" }));
  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  fireEvent.keyDown(list.getByRole("listbox"), { key: "j" });
  expect(controller.currentLine("right")?.id).toBe("command:c1");
  expect(list.getByRole("option", { selected: true }).textContent).toBe(
    "\uEB19実行中  テストの監視  14:12",
  );
  expect(list.getAllByRole("option").at(-1)!.textContent).toBe("Enter 開く · x 止める");
});

it("詳細でカーソルが末尾にあるとき、上へ移した位置が描画を重ねても保たれる", async () => {
  let clock = at + 60_000;
  const { controller } = await mount([], {
    now: () => clock++,
    output: async () => ({ output: "", total_bytes: 0, truncated: false }),
  });
  await openDetail(controller, 1);
  const detail = await screen.findByRole("region", {
    name: "コマンド: テストの監視",
  });
  await waitFor(() => expect(text(lineView(detail))).toContain("まだ出力はありません。"));
  const last = text(lineView(detail)).length - 1;
  const frame = () =>
    act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

  act(() => controller.place("right", last, 0));
  await frame();
  expect(controller.windowPosition("right")?.line).toBe(last);

  act(() => controller.place("right", last - 2, 0));
  await frame();
  await frame();
  expect(controller.windowPosition("right")?.line).toBe(last - 2);
});

it("command.list は会話を開いているときだけ使える動作として登録される", async () => {
  const { controller } = await mount([], { initial: [baseEvents[0]] });
  expect(controller.actions.describe("command.list")?.requiresConversation).toBe(true);
});
