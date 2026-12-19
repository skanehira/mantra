import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { App } from "../App";
import { BufferController } from "../buffer/controller";
import { createConversationApi } from "../lib/conversation/api";
import { ConversationSession } from "../lib/conversation/session";
import { WaitingActivity, WorkMonitor } from "../lib/conversation/work-monitor";
import { createConversationWorkspace } from "../lib/conversation/workspace";
import type { ConversationApi, Snapshot } from "../lib/conversation/types";
import type { RealtimeSocket } from "../lib/realtime";
import { createNavigation } from "../shell/navigation";
import type { BackgroundWaitView } from "../../shared/conversation/api";
import type { ServerMessage } from "../../shared/ws";

const now = 1_764_000_000_000;
const minute = 60_000;
const schedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};
const disposals: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  disposals.splice(0).forEach((dispose) => dispose());
  vi.useRealTimers();
});

function snapshotWith(backgroundWait: BackgroundWaitView | null): Snapshot {
  return {
    conversation: {
      id: "c",
      projectId: "p",
      projectName: "shop",
      title: "会話",
      kind: "impl",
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
    backgroundWait,
  };
}

async function open(backgroundWait: BackgroundWaitView | null) {
  const current = { snapshot: snapshotWith(backgroundWait) };
  const controller = new BufferController({ url: "/conversations/c" });
  const env = { clientId: "one", id: () => "one", now: () => Date.now(), schedule };
  const session = new ConversationSession(
    "c",
    {
      get: async () => structuredClone(current.snapshot),
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    env,
  );
  await session.load();
  const monitor = new WorkMonitor(session, {
    api: async () => ({ conversationId: "c", activity: null, timeline: null, readError: null }),
    now: env.now,
    schedule,
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  disposals.push(monitor.connect());
  const view = render(<WaitingActivity monitor={monitor} session={session} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  return {
    controller,
    current,
    receive: (message: Omit<ServerMessage, "topic">) =>
      act(async () => {
        session.receive({ topic: "conversation:c", ...message } as ServerMessage);
        await vi.advanceTimersByTimeAsync(0);
      }),
    strip: () => view.container.querySelector('[aria-label="裏の作業を待っている状況"]'),
  };
}

async function openInApp(backgroundWait: BackgroundWaitView | null) {
  vi.useRealTimers();
  const current = { snapshot: snapshotWith(backgroundWait) };
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return Response.json(
      url.includes("/events")
        ? { events: [], hasMore: false, lastSeq: 0 }
        : structuredClone(current.snapshot),
    );
  });
  const realtime: RealtimeSocket = {
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send() {},
    close() {},
  };
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "one", id: () => "one", now: () => Date.now(), schedule: () => () => {} },
    () => realtime,
    {
      progress: {
        api: async () => ({ conversationId: "c", activity: null, timeline: null, readError: null }),
        storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      },
    },
  );
  disposals.push(workspace.start());
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  await act(async () => realtime.onopen?.());
  await act(async () => controller.navigate("/conversations/c"));
  const conversation = await screen.findByRole("region", { name: "会話: 会話" });
  return {
    controller,
    current,
    receive: (message: Omit<ServerMessage, "topic">) =>
      act(() =>
        realtime.onmessage?.({ data: JSON.stringify({ topic: "conversation:c", ...message }) }),
      ),
    strip: () => conversation.querySelector('[aria-label="裏の作業を待っている状況"]'),
    shown: () => ({
      statusLine:
        within(screen.getByRole("status")).queryByLabelText("作業中の状況")?.textContent ?? null,
      conversation: conversation.querySelector('[aria-label="作業中の状況"]')?.textContent ?? null,
    }),
  };
}

const subagent = (alive: boolean, startedAt: number, lastActivityAt: number) => ({
  kind: "subagent" as const,
  alive,
  startedAt,
  lastActivityAt,
});
const command = (alive: boolean, startedAt: number) => ({
  kind: "command" as const,
  alive,
  startedAt,
  lastActivityAt: null,
});

it.each([
  {
    waiting: "サブエージェント 2 体",
    tasks: [
      subagent(true, now - 160 * minute, now - 5 * minute),
      subagent(true, now - 90 * minute, now - 30_000),
    ],
    text: "サブエージェント 2 体の終わりを待っています (起動から 2時間40分 · 最後の活動から 1分未満)",
  },
  {
    waiting: "生きている作業と反応の無い作業",
    tasks: [
      subagent(false, now - 50 * minute, now - 16 * minute),
      command(true, now - 12 * minute),
      subagent(true, now - 8 * minute, now - 3 * minute),
    ],
    text: "サブエージェント 1 体、コマンド 1 件の終わりを待っています (起動から 12分 · 最後の活動から 3分) / 反応なし: サブエージェント 1 体",
  },
  {
    waiting: "ワークフロー・Monitor・そのほかの作業",
    tasks: [
      { kind: "other" as const, alive: true, startedAt: now - 7 * minute, lastActivityAt: null },
      { kind: "monitor" as const, alive: true, startedAt: now - 6 * minute, lastActivityAt: null },
      {
        kind: "workflow" as const,
        alive: true,
        startedAt: now - 5 * minute,
        lastActivityAt: now - 2 * minute,
      },
    ],
    text: "ワークフロー 1 件、Monitor 1 件、そのほかの作業 1 件の終わりを待っています (起動から 7分 · 最後の活動から 2分)",
  },
  {
    waiting: "コマンドだけ",
    tasks: [command(true, now - 5 * minute)],
    text: "コマンド 1 件の終わりを待っています (起動から 5分)",
  },
])(
  "（US-078）AI が裏の作業 ($waiting) の終わりを待って番を終えると、下端に種類ごとの数と起動と最後の活動からの時間が出る",
  async ({ tasks, text }) => {
    const { strip } = await open({ tasks });
    const hint = tasks.some((task) => task.kind === "command") ? "Space jで一覧" : "";

    expect(strip()?.textContent).toBe(text + hint);
  },
);

it("（US-078）裏の作業がどれも反応しないときは、下端に「裏の作業が反応しません」と反応の無い作業の内訳を出す", async () => {
  const { strip } = await open({
    tasks: [subagent(false, now - 50 * minute, now - 16 * minute)],
  });

  expect(strip()?.textContent).toBe(
    "裏の作業が反応しません: サブエージェント 1 体 (起動から 50分 · 最後の活動から 16分)",
  );
});

it("経過を 30 秒ごとに計算し直す", async () => {
  const { strip } = await open({ tasks: [command(true, now - 4 * minute - 40_000)] });
  expect(strip()?.textContent).toBe(
    "コマンド 1 件の終わりを待っています (起動から 4分)Space jで一覧",
  );

  await act(() => vi.advanceTimersByTimeAsync(30_000));

  expect(strip()?.textContent).toBe(
    "コマンド 1 件の終わりを待っています (起動から 5分)Space jで一覧",
  );
});

it("待っている内訳の変わった知らせを受けると読み直し、内訳が無くなると消える", async () => {
  const { current, receive, strip } = await open(null);
  expect(strip()).toBeNull();
  current.snapshot = { ...current.snapshot, backgroundWait: { tasks: [command(true, now)] } };

  await receive({ seq: 0, type: "changed", payload: { parts: ["background_wait"] } });
  expect(strip()?.textContent).toBe(
    "コマンド 1 件の終わりを待っています (起動から 1分未満)Space jで一覧",
  );
  current.snapshot = { ...current.snapshot, backgroundWait: null };
  await receive({ seq: 0, type: "changed", payload: { parts: ["background_wait"] } });

  expect(strip()).toBeNull();
});

it("（US-078）待っている行の右に、コマンドの一覧を開く操作の今の割り当てとで一覧を出し、コマンドが無い内訳では出さない", async () => {
  const withCommand = await open({ tasks: [command(true, now)] });
  expect(within(withCommand.strip() as HTMLElement).getByText("Space j")).toHaveClass("font-mono");
  expect(within(withCommand.strip() as HTMLElement).getByText("で一覧")).toBeInTheDocument();

  const subagentOnly = await open({ tasks: [subagent(true, now, now)] });
  expect(subagentOnly.strip()?.textContent).toBe(
    "サブエージェント 1 体の終わりを待っています (起動から 1分未満 · 最後の活動から 1分未満)",
  );

  await act(async () => {
    withCommand.controller.options.keymap = {
      load: async () => ({ version: 1, entries: [] }),
      save: async () => {},
      subscribe: () => () => {},
    };
    withCommand.controller.actions.register({
      name: "command.list",
      label: "実行中のコマンドの一覧",
      group: "そのほか",
      where: "会話",
      run: () => {},
    });
    await withCommand.controller.command("unmap <Leader>j");
    await withCommand.controller.command("map Z command.list");
  });
  expect(withCommand.strip()?.textContent).toBe(
    "コマンド 1 件の終わりを待っています (起動から 1分未満)Zで一覧",
  );
});

it("AI が作業中に移ると、下端の待っている内訳の表示を消し、作業中の表示を会話の本文に出してステータス行には出さない", async () => {
  const { current, receive, strip, shown } = await openInApp({ tasks: [command(true, now)] });
  await waitFor(() => expect(strip()).not.toBeNull());
  current.snapshot = {
    ...current.snapshot,
    conversation: { ...current.snapshot.conversation, runState: "working" },
  };

  receive({
    seq: 0,
    type: "state",
    payload: { run_state: "working", stop_reason: null, resets_at: null },
  });

  await waitFor(() => expect(shown()).toEqual({ statusLine: null, conversation: "· 考え中…" }));
  expect(strip()).toBeNull();
});
