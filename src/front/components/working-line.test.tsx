import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { BufferController } from "../buffer/controller";
import { ConversationSession } from "../lib/conversation/session";
import { WorkMonitor, WorkingActivity } from "../lib/conversation/work-monitor";
import type { ConversationApi, Event, Snapshot } from "../lib/conversation/types";
import type { ProgressResponse } from "../../shared/progress/schema";
import type { ServerMessage } from "../../shared/ws";
import { WorkingLine } from "./working-line";

const start = 1_764_000_000_000;
const schedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};
const disposals: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});
afterEach(() => {
  cleanup();
  disposals.splice(0).forEach((dispose) => dispose());
  vi.useRealTimers();
});
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

const message = (seq: number, at: number): Event => ({
  seq,
  createdAt: at,
  type: "user_message",
  payload: { text: "依頼", images: [], origin: "developer" },
});
const turnEnd = (seq: number, at: number): Event => ({
  seq,
  createdAt: at,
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
});
const toolUse = (seq: number, at: number): Event => ({
  seq,
  createdAt: at,
  type: "tool_use",
  payload: {
    tool_use_id: "call",
    name: "Bash",
    input: { command: "npm test" },
    parent_tool_use_id: null,
  },
});

async function open({
  events,
  issueStage,
  reducedMotion = false,
}: {
  events: Event[];
  issueStage?: boolean;
  reducedMotion?: boolean;
}) {
  const snapshot: Snapshot = {
    conversation: {
      id: "c",
      projectId: "p",
      projectName: "shop",
      title: "会話",
      kind: issueStage ? "impl" : "chat",
      apiProvider: null,
      agent: "claude",
      parentConversationId: null,
      cwd: "/work",
      worktree: null,
      runState: "working",
      stopReason: null,
      resetsAt: null,
      lastSeq: events.length,
      lastReadSeq: events.length,
      lastPosition: null,
      closedAt: null,
    },
    draft: null,
    queue: [],
    pendingAnswers: null,
    pendingPermission: null,
    backgroundWait: null,
  };
  const controller = new BufferController({ url: "/conversations/c" });
  const env = { clientId: "one", id: () => "one", now: () => Date.now(), schedule };
  const session = new ConversationSession(
    "c",
    {
      get: async () => snapshot,
      events: async () => ({ events, lastSeq: events.length, hasMore: false }),
    } as Partial<ConversationApi> as ConversationApi,
    controller,
    env,
  );
  await session.load();
  let progress: ProgressResponse = {
    conversationId: "c",
    activity: issueStage
      ? {
          stage: "implement",
          stageLabel: "実装",
          lastAction: "Bash(npm test)",
          lastActionAt: start,
        }
      : {
          stage: "reply",
          stageLabel: "応答",
          lastAction: "応答を作成中",
          lastActionAt: null,
        },
    timeline: null,
    readError: null,
  };
  const monitor = new WorkMonitor(
    session,
    {
      api: async () => progress,
      now: env.now,
      schedule,
      storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      motion: { subscribe: () => () => {}, snapshot: () => reducedMotion },
    },
    issueStage ? { kind: "conversation", id: "i" } : undefined,
  );
  disposals.push(monitor.connect());
  const view = render(<WorkingActivity monitor={monitor} session={session} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const receive = (value: Omit<ServerMessage, "topic">) =>
    act(() => session.receive({ topic: "conversation:c", ...value } as ServerMessage));
  const receiveEvent = (event: Event) =>
    receive({
      seq: event.seq,
      type: "event",
      payload: {
        conversation_id: "c",
        seq: event.seq,
        type: event.type,
        payload: event.payload,
        created_at: event.createdAt,
        sdk_uuid: null,
      } as never,
    });
  return {
    snapshot,
    session,
    receive,
    receiveEvent,
    monitor,
    answer(activity: ProgressResponse["activity"]) {
      progress = { ...progress, activity };
    },
    text: () => view.container.textContent,
  };
}

it("印を 120 ミリ秒ごとに替え、✽ まで進んだら同じ形を逆にたどって · に戻る", () => {
  const view = render(
    <WorkingLine
      status={{
        action: "考え中",
        turnStartedAt: start,
        outputTokens: null,
        decode: null,
        decodeReceivedAt: null,
        heldRate: null,
        online: true,
        runnerConnected: true,
        stage: null,
      }}
      still={false}
      now={() => Date.now()}
      schedule={schedule}
    />,
  );
  const marks = [view.container.firstElementChild?.textContent];
  for (let frame = 0; frame < 10; frame++) {
    advance(120);
    marks.push(view.container.firstElementChild?.textContent);
  }
  expect(marks).toEqual(["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢", "·"]);
});

it("番の経過もトークンの数も分からなければ、括弧ごと出さない", () => {
  const view = render(
    <WorkingLine
      status={{
        action: "考え中",
        turnStartedAt: null,
        outputTokens: null,
        decode: null,
        decodeReceivedAt: null,
        heldRate: null,
        online: true,
        runnerConnected: true,
        stage: null,
      }}
      still
      now={() => Date.now()}
      schedule={schedule}
    />,
  );
  expect(view.container.textContent).toBe("✻ 考え中…");
});

it("印を止めていても、番の経過を 1 秒ごとに計算し直す", () => {
  const view = render(
    <WorkingLine
      status={{
        action: "考え中",
        turnStartedAt: start - 59_000,
        outputTokens: null,
        decode: null,
        decodeReceivedAt: null,
        heldRate: null,
        online: true,
        runnerConnected: true,
        stage: null,
      }}
      still
      now={() => Date.now()}
      schedule={schedule}
    />,
  );
  expect(view.container.textContent).toBe("✻ 考え中… (59秒)");
  advance(1000);
  expect(view.container.textContent).toBe("✻ 考え中… (1分0秒)");
});

it("開発者が始めた会話では、動き・番の経過・トークンの数だけを出し、最後にしたことを出さない", async () => {
  const { receive, text } = await open({
    events: [message(1, start - 8000)],
    reducedMotion: true,
  });
  receive({ seq: 1, type: "output_tokens", payload: { tokens: 120, decode: null } });
  expect(text()).toBe("✻ 考え中… (8秒 · ↓ 120 トークン)");
});

it("（US-078）作業中の会話を開くと、工程が応答でなければ今の工程と作業時間が表示される", async () => {
  const { text } = await open({
    events: [
      message(1, start - 10 * 60_000),
      turnEnd(2, start - 7 * 60_000),
      message(3, start - 8000),
    ],
    issueStage: true,
    reducedMotion: true,
  });
  expect(text()).toBe("✻ 考え中… (8秒) / 実装 3分");
});

it("ランナーとつながっていないあいだは、作業時間に増えている区間を足さない", async () => {
  const { session, text } = await open({
    events: [message(1, start - 10 * 60_000), turnEnd(2, start - 7 * 60_000), message(3, start)],
    issueStage: true,
    reducedMotion: true,
  });
  expect(text()).toBe("✻ 考え中… (0秒) / 実装 3分");
  act(() =>
    session.receive({ topic: "app", seq: 1, type: "runner", payload: { connected: false } }),
  );
  advance(60_000);
  expect(text()).toBe("✻ 考え中… (1分0秒) / 実装 3分");
});

it("（US-078）開発者が始めた会話の AI が実装を始めたことを知らせると、作業中の表示に、工程「実装」と作業時間が表示され、工程が変わっても数え直さない", async () => {
  const { monitor, text, ...progress } = await open({
    events: [
      message(1, start - 10 * 60_000),
      turnEnd(2, start - 7 * 60_000),
      message(3, start - 8000),
    ],
    reducedMotion: true,
  });
  expect(text()).toBe("✻ 考え中… (8秒)");
  progress.answer({
    stage: "implement",
    stageLabel: "実装",
    lastAction: "応答を作成中",
    lastActionAt: null,
  });
  await act(async () => {
    monitor.receive({
      topic: "conversation:c",
      seq: 1,
      type: "changed",
      payload: { parts: ["stage"] },
    });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(text()).toBe("✻ 考え中… (8秒) / 実装 3分");
});

it("issue では工程と作業時間を続け、結果の届いていないツールの実行があるあいだはツールを実行中と出す", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start - 125_000), toolUse(2, start - 10_000)],
    issueStage: true,
    reducedMotion: true,
  });
  receive({ seq: 2, type: "output_tokens", payload: { tokens: 2149, decode: null } });
  expect(text()).toBe("✻ ツールを実行中… (2分5秒 · ↓ 2.1k トークン) / 実装 2分");
  receiveEvent({
    seq: 3,
    createdAt: start,
    type: "tool_result",
    payload: { tool_use_id: "call", is_error: false, content: "ok", truncated: false, bytes: 2 },
  });
  expect(text()).toBe("✻ 考え中… (2分5秒 · ↓ 2.1k トークン) / 実装 2分");
});

it.each([
  {
    type: "answer",
    payload: {
      request_id: "q",
      answers: { 方針: { choices: ["A"], text: null } },
      as_message: false,
    },
  },
  { type: "permission_decision", payload: { request_id: "q", behavior: "allow" } },
] as const)("$type を受けると、その時刻から番の経過とトークンの数を数え直す", async (answer) => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start - 600_000)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 120, decode: { tokens: 120, ms: 1000, streaming: true } },
  });
  receiveEvent({ seq: 2, createdAt: start, ...answer } as Event);
  advance(3000);
  expect(text()).toBe("✻ 考え中… (3秒)");
  receive({ seq: 2, type: "output_tokens", payload: { tokens: 0, decode: null } });
  expect(text()).toBe("✻ 考え中… (3秒)");
  receive({
    seq: 2,
    type: "output_tokens",
    payload: { tokens: 5, decode: { tokens: 5, ms: 1000, streaming: false } },
  });
  expect(text()).toBe("✻ 考え中… (3秒 · ↓ 5 トークン · 5 tok/s)");
});

it("（US-078）考え中のあいだは今のメッセージのデコードの速さを tok/s で出し、ツールを実行中のあいだは考え中の最後に求めた速さを出し続ける", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 0, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 100 トークン)");
  advance(1000);
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 100 トークン · 100 tok/s)");
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 200, decode: { tokens: 200, ms: 2000, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 200 トークン · 100 tok/s)");

  receiveEvent(toolUse(2, start + 1000));
  advance(10_000);

  expect(text()).toBe("✻ ツールを実行中… (11秒 · ↓ 200 トークン · 100 tok/s)");
});

it("（US-078）メッセージが確定すると、出力の速さは API が数えた出力トークン数と最初のトークンから確定までの時間で計算し直す", async () => {
  const { receive, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 50, decode: { tokens: 50, ms: 1000, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 50 トークン · 50 tok/s)");
  advance(1000);
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 50 トークン · 25 tok/s)");
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 2000, streaming: false } },
  });
  advance(5000);
  expect(text()).toBe("✻ 考え中… (6秒 · ↓ 100 トークン · 50 tok/s)");
});

it("ツールを実行中から考え中に戻ると、新しい速さを求められるまではツールの前の速さを出し、求められたら置き換える", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 200, decode: { tokens: 200, ms: 1000, streaming: false } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 200 トークン · 200 tok/s)");
  receiveEvent(toolUse(2, start));
  advance(1000);
  receiveEvent({
    seq: 3,
    createdAt: start + 1000,
    type: "tool_result",
    payload: { tool_use_id: "call", is_error: false, content: "ok", truncated: false, bytes: 2 },
  });
  receive({
    seq: 3,
    type: "output_tokens",
    payload: { tokens: 600, decode: { tokens: 600, ms: 500, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 600 トークン · 200 tok/s)");
  advance(500);
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 600 トークン · 200 tok/s)");
  advance(500);
  expect(text()).toBe("✻ 考え中… (2秒 · ↓ 600 トークン · 400 tok/s)");
});

it("ツールを実行中から考え中に戻ると材料を捨て、戻った後に最初に受けた材料から速さを求める", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 1000, streaming: true } },
  });
  receiveEvent(toolUse(2, start));
  advance(1000);
  receiveEvent({
    seq: 3,
    createdAt: start + 1000,
    type: "tool_result",
    payload: { tool_use_id: "call", is_error: false, content: "ok", truncated: false, bytes: 2 },
  });
  advance(5000);
  expect(text()).toBe("✻ 考え中… (6秒 · ↓ 100 トークン · 100 tok/s)");
  receive({
    seq: 3,
    type: "output_tokens",
    payload: { tokens: 50, decode: { tokens: 50, ms: 0, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (6秒 · ↓ 50 トークン · 100 tok/s)");
  advance(1000);
  expect(text()).toBe("✻ 考え中… (7秒 · ↓ 50 トークン · 50 tok/s)");
});

it("ツールを実行中のあいだに確定した材料の知らせが届くと、止めた速さが確定した値に替わる", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 500, streaming: true } },
  });
  receiveEvent(toolUse(2, start));
  advance(1000);
  expect(text()).toBe("✻ ツールを実行中… (1秒 · ↓ 100 トークン)");
  receive({
    seq: 2,
    type: "output_tokens",
    payload: { tokens: 220, decode: { tokens: 220, ms: 500, streaming: true } },
  });
  expect(text()).toBe("✻ ツールを実行中… (1秒 · ↓ 220 トークン)");
  receive({
    seq: 2,
    type: "output_tokens",
    payload: { tokens: 200, decode: { tokens: 200, ms: 1000, streaming: false } },
  });
  expect(text()).toBe("✻ ツールを実行中… (1秒 · ↓ 200 トークン · 200 tok/s)");
});

it("新しい番が始まると、前の番で求めた速さを出さない", async () => {
  const { receive, receiveEvent, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 1000, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 100 トークン · 100 tok/s)");
  receiveEvent(message(2, start));
  expect(text()).toBe("✻ 考え中… (0秒)");
  receive({
    seq: 2,
    type: "output_tokens",
    payload: { tokens: 50, decode: { tokens: 50, ms: 0, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 50 トークン)");
});

it("つながらないあいだは出力の速さを出さず、つなぎ直した後は次の材料が届くまでトークンの数と速さを出さない", async () => {
  const { session, receive, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 100, decode: { tokens: 100, ms: 1000, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 100 トークン · 100 tok/s)");

  act(() => session.connection(false));
  expect(text()).toBe("✻ 考え中… (0秒 · ↓ 100 トークン)");
  advance(1000);
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 100 トークン)");

  act(() => session.connection(true));
  expect(text()).toBe("✻ 考え中… (1秒)");
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 50, decode: { tokens: 50, ms: 0, streaming: true } },
  });
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 50 トークン)");
  advance(1000);
  expect(text()).toBe("✻ 考え中… (2秒 · ↓ 50 トークン · 50 tok/s)");
});

it("動きを減らす設定のときは、タイマーを進めても印を ✻ で止め、経過だけを進める", async () => {
  const { text } = await open({ events: [message(1, start)], reducedMotion: true });
  expect(text()).toBe("✻ 考え中… (0秒)");
  advance(1200);
  expect(text()).toBe("✻ 考え中… (1秒)");
});

it("つながらないあいだは印を ✻ で止め、つなぎ直すと次の知らせまでトークンの数を出さない", async () => {
  const { session, receive, text } = await open({ events: [message(1, start)] });
  receive({
    seq: 1,
    type: "output_tokens",
    payload: { tokens: 120, decode: { tokens: 120, ms: 1000, streaming: false } },
  });
  expect(text()).toBe("· 考え中… (0秒 · ↓ 120 トークン · 120 tok/s)");
  act(() => session.connection(false));
  advance(1200);
  expect(text()).toBe("✻ 考え中… (1秒 · ↓ 120 トークン)");
  act(() => session.connection(true));
  advance(120);
  expect(text()).toBe("✢ 考え中… (1秒)");
});

it("AI が作業中でなくなると、作業中の表示を消す", async () => {
  const { snapshot, receive, text } = await open({
    events: [message(1, start)],
    reducedMotion: true,
  });
  expect(text()).toBe("✻ 考え中… (0秒)");
  snapshot.conversation.runState = "stopped";
  receive({
    seq: 1,
    type: "state",
    payload: { run_state: "stopped", stop_reason: "user", resets_at: null },
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(text()).toBe("");
});
