import { err, ok, type Result } from "neverthrow";
import { expect, it, vi } from "vite-plus/test";
import type { Agent, ApiProvider } from "../../../../shared/agent";
import { AsyncQueue } from "../../../../shared/async-queue";
import { ManualClock } from "../../../../test/manual-clock";
import type {
  AgentError,
  AgentOutput,
  AgentPort,
  AgentSession,
  OpenParams,
} from "../../conversation/domain/agent-port";
import {
  createImprovementSession,
  type ImprovementSessionRun,
  type SavedSession,
  type SessionUsage,
} from "./improvement-session";

type OpenPlan = {
  initialized?: () => Promise<Result<void, AgentError>>;
  onSend: (session: FakeSession, text: string, turn: number) => void;
};
type FakeSession = {
  params: OpenParams;
  sent: string[];
  closed: boolean;
  initializedCalls: number;
  emit: (...outputs: AgentOutput[]) => void;
  end: () => void;
};

function init(sessionId: string, model: string): AgentOutput {
  return {
    kind: "init",
    sessionId,
    model,
    modelDisplayName: model,
    thinking: null,
    fast: false,
    plugins: [],
    pluginErrors: [],
  };
}
const messageStart = (): AgentOutput => ({ kind: "message_start", parentToolUseId: null });
const assistantText = (text: string): AgentOutput => ({
  kind: "assistant_text",
  uuid: "assistant",
  text,
  parentToolUseId: null,
});
function turnEnd(model: string | null, subtype = "success"): AgentOutput {
  return {
    kind: "turn_end",
    subtype,
    usage: {
      inputTokens: 10,
      outputTokens: 2,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    model,
    durationMs: 0,
    apiDurationMs: 0,
    contextWindows: {},
    fast: false,
    permissionDenials: 0,
    terminalReason: null,
  };
}
function answer(
  session: FakeSession,
  sessionId: string,
  model: string,
  text: string,
  turnModel = model,
) {
  session.emit(init(sessionId, model), messageStart(), assistantText(text), turnEnd(turnModel));
}

function setup(
  plans: (params: OpenParams, index: number) => OpenPlan,
  settings: { agent: Agent; apiProvider: ApiProvider | null; selectedModel: string | null } = {
    agent: "claude",
    apiProvider: null,
    selectedModel: null,
  },
) {
  const clock = new ManualClock();
  const usage: SessionUsage[] = [];
  const sessions: FakeSession[] = [];
  let uuidCount = 0;
  const open = vi.fn<AgentPort["open"]>((params) => {
    const plan = plans(params, sessions.length);
    const queue = new AsyncQueue<AgentOutput>();
    const sent: string[] = [];
    const state: FakeSession = {
      params,
      sent,
      closed: false,
      initializedCalls: 0,
      emit: (...outputs) => {
        for (const output of outputs) queue.push(output);
      },
      end: () => queue.close(),
    };
    const raw = queue[Symbol.asyncIterator]();
    const output: AsyncIterable<AgentOutput> = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (sent.length === 0)
            return Promise.reject(new Error("最初の発言を送る前にセッションの出力を読みました。"));
          return raw.next();
        },
      }),
    };
    const session: AgentSession = {
      output,
      send: ({ text }) => {
        sent.push(text);
        plan.onSend(state, text, sent.length);
      },
      initialized: () => {
        state.initializedCalls += 1;
        return plan.initialized ? plan.initialized() : Promise.resolve(ok(undefined));
      },
      interrupt: async () => {},
      stopBackgroundTasks: async () => {},
      commands: async () => [],
      usageWindows: async () => ok({ available: false, fiveHour: null, sevenDay: null }),
      close: () => {
        state.closed = true;
        queue.close();
      },
    };
    sessions.push(state);
    return session;
  });
  const shutdown = new AbortController().signal;
  const runner = createImprovementSession({
    agent: { open },
    settings: () => settings,
    enabled: () => true,
    clock,
    shutdown,
    uuid: () => `uuid-${++uuidCount}`,
    recordUsage: (entry) => usage.push(entry),
  });
  return { runner, sessions, usage, open };
}

function params(
  overrides: Partial<ImprovementSessionRun<string>> = {},
): ImprovementSessionRun<string> {
  return {
    purpose: "improvement_group",
    cwd: "/work",
    roots: ["/work"],
    context: { improvementId: "", projectId: "" },
    saved: null,
    freshPrompt: "最初の発言",
    resumePrompt: "再開の発言",
    validate: (text) => ok(text),
    ...overrides,
  };
}

const savedSession: SavedSession = {
  id: "saved-session",
  agent: "claude",
  apiProvider: null,
  model: "saved-model",
};

it("新規セッションは最初の発言を init より先に送り、後から届く init の後に応答を受け取る", async () => {
  const onSession = vi.fn<NonNullable<ImprovementSessionRun<string>["onSession"]>>();
  const f = setup(() => ({
    onSend: (session) => answer(session, "session-1", "init-model", "回答", "turn-model"),
  }));
  const result = await f.runner.run(params({ onSession }));
  expect(result).toEqual(ok("回答"));
  expect(f.sessions).toHaveLength(1);
  expect(f.sessions[0]!.params).toMatchObject({ resume: false, sessionId: "uuid-1" });
  expect(f.sessions[0]!.sent).toEqual(["最初の発言"]);
  expect(f.sessions[0]!.closed).toBe(true);
  expect(onSession.mock.calls).toEqual([
    [{ id: "session-1", model: "init-model", agent: "claude", apiProvider: null }],
  ]);
  expect(f.usage).toEqual([
    {
      agent: "claude",
      apiProvider: null,
      model: "turn-model",
      purpose: "improvement_group",
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      },
      createdAt: 0,
    },
  ]);
});

it("再開するセッションは最初の発言を送ってから届く init で再開できたかと保存したモデルとの一致を確かめ、応答を受け取る", async () => {
  const onSession = vi.fn<NonNullable<ImprovementSessionRun<string>["onSession"]>>();
  const f = setup((_params, index) =>
    index === 0
      ? {
          initialized: async () => ok(undefined),
          onSend: (session) => answer(session, "saved-session", "saved-model", "再開の回答"),
        }
      : { onSend: (session) => answer(session, "fresh-session", "fresh-model", "新しい回答") },
  );
  const result = await f.runner.run(params({ saved: savedSession, onSession }));
  expect(result).toEqual(ok("再開の回答"));
  expect(f.sessions).toHaveLength(1);
  expect(f.sessions[0]!.params).toMatchObject({ resume: true, sessionId: "saved-session" });
  expect(f.sessions[0]!.sent).toEqual(["再開の発言"]);
  expect(f.sessions[0]!.initializedCalls).toBe(1);
  expect(f.sessions[0]!.closed).toBe(true);
  expect(onSession.mock.calls).toEqual([
    [{ id: "saved-session", model: "saved-model", agent: "claude", apiProvider: null }],
  ]);
  expect(f.usage.map((entry) => entry.model)).toEqual(["saved-model"]);
});

it.each<[string, OpenPlan]>([
  [
    "init より前に turn_end が届く",
    {
      onSend: (session) => {
        session.emit(messageStart(), assistantText("使わない回答"), turnEnd("saved-model"));
      },
    },
  ],
  ["init より前にセッションが終わる", { onSend: (session) => session.end() }],
  [
    "initialized() が失敗する",
    {
      initialized: async () => err({ message: "セッションを再開できませんでした。" }),
      onSend: (session) => {
        session.emit(
          init("saved-session", "saved-model"),
          messageStart(),
          assistantText("使わない回答"),
          turnEnd("saved-model"),
        );
      },
    },
  ],
  [
    "init のモデルが保存したモデルと違う",
    {
      initialized: async () => ok(undefined),
      onSend: (session) => {
        session.emit(
          init("saved-session", "changed-model"),
          messageStart(),
          assistantText("使わない回答"),
          turnEnd("changed-model"),
        );
      },
    },
  ],
  [
    "最初の発言を送った直後に失敗する",
    {
      onSend: () => {
        throw new Error("セッションが失敗しました");
      },
    },
  ],
])(
  "再開したセッションで%sときは、最初の発言を送った後に閉じて新しいセッションで 1 回だけやり直す",
  async (_label, plan) => {
    const onSession = vi.fn<NonNullable<ImprovementSessionRun<string>["onSession"]>>();
    const f = setup((_params, index) =>
      index === 0
        ? plan
        : { onSend: (session) => answer(session, "fresh-session", "fresh-model", "新しい回答") },
    );
    const result = await f.runner.run(params({ saved: savedSession, onSession }));
    expect(result).toEqual(ok("新しい回答"));
    expect(f.sessions.map((session) => session.params.resume)).toEqual([true, false]);
    expect(f.sessions[0]!.sent).toEqual(["再開の発言"]);
    expect(f.sessions[0]!.closed).toBe(true);
    expect(f.sessions[1]!.sent).toEqual(["最初の発言"]);
    expect(onSession.mock.calls).toEqual([
      [{ id: "fresh-session", model: "fresh-model", agent: "claude", apiProvider: null }],
    ]);
    expect(f.usage).toEqual([
      {
        agent: "claude",
        apiProvider: null,
        model: "fresh-model",
        purpose: "improvement_group",
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        },
        createdAt: 0,
      },
    ]);
  },
);

it("新規セッションで最初の init より前にターンが終わったら接続の失敗にし、応答も利用量もセッションの記録も使わない", async () => {
  const onSession = vi.fn<NonNullable<ImprovementSessionRun<string>["onSession"]>>();
  const f = setup(() => ({
    onSend: (session) => {
      session.emit(messageStart(), assistantText("使わない回答"), turnEnd("saved-model"));
    },
  }));
  const result = await f.runner.run(params({ onSession }));
  expect(result).toEqual(
    err({ message: "エージェントに接続できませんでした。", kind: "connection" }),
  );
  expect(f.sessions).toHaveLength(1);
  expect(f.sessions[0]!.sent).toEqual(["最初の発言"]);
  expect(f.sessions[0]!.closed).toBe(true);
  expect(onSession).not.toHaveBeenCalled();
  expect(f.usage).toEqual([]);
});

it("2 回目以降の init は再開の判定とセッションの記録に使わず、利用量のモデルは turn_end の model を使う", async () => {
  const onSession = vi.fn<NonNullable<ImprovementSessionRun<string>["onSession"]>>();
  const f = setup(() => ({
    initialized: async () => ok(undefined),
    onSend: (session, _text, turn) => {
      if (turn === 1) {
        session.emit(
          init("saved-session", "saved-model"),
          messageStart(),
          assistantText("形が違う回答"),
          turnEnd("turn-model-1"),
        );
      } else {
        session.emit(
          init("saved-session", "changed-model"),
          messageStart(),
          assistantText("やり直した回答"),
          turnEnd("turn-model-2"),
        );
      }
    },
  }));
  const result = await f.runner.run(
    params({
      saved: savedSession,
      onSession,
      validate: (text, attempt) => (attempt === 0 ? err("形が違う") : ok(text)),
    }),
  );
  expect(result).toEqual(ok("やり直した回答"));
  expect(f.sessions).toHaveLength(1);
  expect(f.sessions[0]!.sent).toEqual(["再開の発言", "前の回答の修正点\n形が違う"]);
  expect(f.sessions[0]!.initializedCalls).toBe(1);
  expect(onSession.mock.calls).toEqual([
    [{ id: "saved-session", model: "saved-model", agent: "claude", apiProvider: null }],
  ]);
  expect(f.usage.map((entry) => entry.model)).toEqual(["turn-model-1", "turn-model-2"]);
  expect(f.sessions[0]!.closed).toBe(true);
});
