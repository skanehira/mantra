import { err, ok } from "neverthrow";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import type { Agent } from "../../../../shared/agent";
import type { AgentScript } from "../../../../shared/agent-script";
import type { ConversationStatusLine, UsageWindows } from "../../../../shared/status-line";
import { ConversationRuntime, type RuntimeSignal } from "../usecase/runtime";
import type { AgentPort } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { ClaudeAgentSdk } from "./claude-agent-sdk";
import { OllamaCloud } from "./ollama-cloud";
import { AsyncQueue } from "../../../../shared/async-queue";
import { CodexAppServer } from "./codex-app-server";
import type { CodexConnection, CodexRpcEvents } from "./codex-rpc";
import { CommandCache } from "./command-cache";
import { createIpcRoutes } from "./ipc-routes";
import { AgentRouter } from "./agent-router";
import { createImageStore } from "./image-store";
import { ScriptedAgent } from "./scripted-agent";
import { SqliteConversationStore } from "./sqlite-conversation-store";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const values = {
  apiDurationMs: 397_000,
  contextTokens: 152_000,
  contextWindow: 1_000_000,
  effort: "high",
};
const sevenDay = { percent: 78, resetsAt: 1_796_540_400_000 };

function fixture(script: AgentScript, previousWindows?: UsageWindows) {
  return runtimeFixture(new ScriptedAgent(script), previousWindows);
}

function runtimeFixture(
  agent: AgentPort,
  previousWindows?: UsageWindows,
  options?: Partial<Pick<ConstructorParameters<typeof ConversationRuntime>[0], "clock">>,
) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  if (previousWindows) store.saveUsageWindows(previousWindows, "claude");
  const setAgent = (agent: Agent, model: string | null = null) =>
    database.sqlite
      .prepare(
        "INSERT INTO projects (id,name,path,default_branch,agent,model,workspace_id) VALUES ('p','project','/tmp','main',?,?,'w') ON CONFLICT(id) DO UPDATE SET agent=excluded.agent, model=excluded.model",
      )
      .run(agent, model);
  const signals: RuntimeSignal[] = [];
  const windows: UsageWindows[] = [];
  const warnings: string[] = [];
  let n = 0;
  const runtime = new ConversationRuntime({
    store,
    agent,
    commands: new CommandCache(),
    images: createImageStore(database.sqlite),
    clock: options?.clock ?? { now: () => 5_000, setTimeout: () => () => {} },
    id: () => `id-${++n}`,
    uuid: () => `session-${++n}`,
    log: () => {},
    warn: (_context, message) => warnings.push(message),
    notice: () => {},
    usageWindowsChanged: (value) => windows.push(value),
  });
  runtime.subscribe((signal) => {
    signals.push(signal);
  });
  cleanups.push(async () => {
    await runtime.shutdown();
    database.close();
    removeTempHome(home);
  });
  const turnEnds = (id: string, count: number) =>
    new Promise<void>((resolve) => {
      const ended = () =>
        store.events(id).filter((event) => event.type === "turn_end").length >= count &&
        store.get(id)?.runState === "idle";
      if (ended()) {
        resolve();
        return;
      }
      const off = runtime.subscribe(() => {
        if (ended()) {
          off();
          resolve();
        }
      });
    });
  const start = async (message?: string) =>
    (
      await runtime.start({ projectId: "p", kind: "chat", cwd: "/tmp", title: "会話", message })
    )._unsafeUnwrap().conversationId;
  const setCloud = () => {
    setAgent("claude");
    database.sqlite.exec("UPDATE projects SET api_provider='ollama-cloud' WHERE id='p'");
  };
  const setFireworks = () => {
    setAgent("claude");
    database.sqlite.exec("UPDATE projects SET api_provider='fireworks' WHERE id='p'");
  };
  return {
    store,
    runtime,
    signals,
    windows,
    warnings,
    start,
    turnEnds,
    setAgent,
    setCloud,
    setFireworks,
  };
}

describe("会話の実行からステータスラインの値を集める", () => {
  it("番が終わると、init と番の終わりの値を会話に保存して status_line を知らせ、利用量を問い合わせて利用枠を知らせる", async () => {
    const f = fixture({
      session: {
        model: "claude-opus-5-5",
        modelDisplayName: "Opus 5.5",
        thinking: true,
        fast: false,
      },
      usage_windows: { available: true, fiveHour: null, sevenDay },
      rules: [],
      fallback: [{ text: "了解しました。" }, { end: "success", values }],
    });
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect({
      turnAgent: f.store.events(id).find((event) => event.type === "turn_end")?.payload.agent,
      statusLine: f.store.statusLine(id),
      parts: f.signals.filter(
        (signal) => signal.type === "parts" && signal.parts.includes("status_line"),
      ).length,
      windows: f.windows,
      saved: f.store.usageWindows("claude"),
    }).toEqual({
      turnAgent: {
        agent: "claude",
        apiProvider: "default",
        model: "claude-opus-5-5",
        effort: "high",
      },
      statusLine: {
        model: "Opus 5.5",
        effort: "high",
        thinking: true,
        fast: false,
        apiDurationMs: 397_000,
        contextPercent: 15.2,
        contextModel: "claude-opus-5-5",
      },
      parts: 2,
      windows: [{ fiveHour: null, sevenDay, observedAt: 5_000 }],
      saved: { fiveHour: null, sevenDay, observedAt: 5_000 },
    });
  });

  it("利用枠の問い合わせが失敗しても、会話は止まらずに次の指示を受け、利用枠は前の値のまま残る", async () => {
    const previous = { fiveHour: null, sevenDay: { percent: 50, resetsAt: null }, observedAt: 1 };
    const f = fixture(
      {
        usage_windows: "fail",
        rules: [],
        fallback: [{ text: "了解しました。" }, { end: "success", values }],
      },
      previous,
    );
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    const sent = await f.runtime.send(id, {
      text: "続けて",
      images: [],
      origin: "developer",
      clientId: "next",
    });
    await f.turnEnds(id, 2);
    expect({
      sent: sent.isOk(),
      runState: f.store.get(id)?.runState,
      stopped: f.store.events(id).filter((event) => event.type === "stopped").length,
      saved: f.store.usageWindows("claude"),
      windows: f.windows,
      warnings: f.warnings,
    }).toEqual({
      sent: true,
      runState: "idle",
      stopped: 0,
      saved: previous,
      windows: [],
      warnings: ["利用量を問い合わせられませんでした。"],
    });
  });

  it("利用枠のイベントの使用率で利用枠を替えて知らせる", async () => {
    const f = fixture({
      rules: [],
      fallback: [
        {
          rate_limit: {
            status: "allowed_warning",
            rateLimitType: "seven_day",
            utilization: 0.82,
            resetsAt: 1_796_540_400,
          },
        },
        { end: "success" },
      ],
    });
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    expect(f.windows).toEqual([
      { fiveHour: null, sevenDay: { percent: 82, resetsAt: 1_796_540_400_000 }, observedAt: 5_000 },
    ]);
  });
});

const noSteps = { rules: [], fallback: [] };
const requestStart = { project_id: "p", kind: "chat", cwd: "/tmp", title: "会話" };
const sendInput = {
  text: "指示",
  images: [],
  origin: "developer",
  interrupt: false,
  client_id: "first",
};

function post(f: ReturnType<typeof runtimeFixture>) {
  const app = createIpcRoutes(f.runtime, () => {});
  return async (path: string, body: object) => {
    const response = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

it("実行を開くときの予期しない例外は IPC に公開しない", async () => {
  const agent = new ScriptedAgent(noSteps);
  agent.open = () => {
    throw new Error("実行環境の内部情報");
  };
  const f = runtimeFixture(agent);

  const failed = await post(f)("/conversations", { ...requestStart, message: "指示" });

  expect(failed).toEqual({
    status: 500,
    body: {
      error: { code: "internal", message: "会話の操作に失敗しました。もう一度操作してください。" },
    },
  });
});

it("エージェントを変更したプロジェクトの会話を再開すると、保存済みのエージェントの既定で実行する", async () => {
  const claude = new ScriptedAgent({ rules: [], fallback: [{ end: "success" }] });
  const codex = new ScriptedAgent(noSteps);
  const f = runtimeFixture(new AgentRouter(claude, codex));
  f.setAgent("claude", "sonnet");
  const id = await f.start();
  f.store.session(id, "original-session");
  f.runtime.record(id, [{ type: "stopped", payload: { reason: "restarted" } }]);
  f.setAgent("codex", "sol");

  const response = await post(f)(`/conversations/${id}/resume`, {});

  expect(response.status).toBe(200);
  expect(
    claude.opened.map(({ agent, model, resume, sessionId }) => ({
      agent,
      model,
      resume,
      sessionId,
    })),
  ).toEqual([{ agent: "claude", model: null, resume: true, sessionId: "original-session" }]);
  expect(codex.opened).toEqual([]);
});

it("プロジェクトを切り替えても元の Codex セッションを分岐し、子を Codex の既定で開く", async () => {
  const claude = new ScriptedAgent(noSteps);
  const codex = new ScriptedAgent(noSteps);
  const forkClaude = vi.spyOn(claude, "fork");
  const forkCodex = vi.spyOn(codex, "fork").mockResolvedValue(ok({ sessionId: "codex-child" }));
  const f = runtimeFixture(new AgentRouter(claude, codex));
  f.setAgent("codex", "sol");
  const parent = await f.start();
  f.store.session(parent, "codex-parent");
  f.setAgent("claude", "sonnet");
  const request = post(f);

  const forked = await request(`/conversations/${parent}/fork`, { title: "分岐", kind: "thread" });
  expect(forked.status).toBe(200);
  const id = forked.body.conversation_id;
  const { agent, parentConversationId, sessionId } = f.store.get(id)!;
  expect({ agent, parentConversationId, sessionId }).toEqual({
    agent: "codex",
    parentConversationId: parent,
    sessionId: "codex-child",
  });
  expect((await request(`/conversations/${id}/messages`, sendInput)).status).toBe(200);

  expect(forkCodex.mock.calls).toEqual([
    ["codex-parent", { dir: "/tmp", agent: "codex", apiProvider: null }],
  ]);
  expect(forkClaude).not.toHaveBeenCalled();
  expect(
    codex.opened.map(({ agent, sessionId, resume, model }) => ({
      agent,
      sessionId,
      resume,
      model,
    })),
  ).toEqual([{ agent: "codex", sessionId: "codex-child", resume: true, model: null }]);
  expect(claude.opened).toEqual([]);
});

const claudeCommands = [{ name: "claude-command", description: "Claude Code のスキル" }];
const codexCommands = [{ name: "codex-command", description: "Codex のスキル" }];
const flushCommands = () => new Promise((resolve) => setImmediate(resolve));

it("同じプロジェクトでもエージェント別にスキルを読み込み、同じ組の会話でその一覧を再利用する", async () => {
  const claude = new ScriptedAgent(noSteps);
  let answer!: () => void;
  const readClaude = vi.fn<AgentPort["commands"]>(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(ok(claudeCommands));
      }),
  );
  claude.commands = readClaude;
  const codex = new ScriptedAgent({ ...noSteps, commands: codexCommands });
  const f = runtimeFixture(new AgentRouter(claude, codex));
  f.setAgent("claude");
  const claudeFirst = await f.start();
  const claudeSecond = await f.start();
  f.setAgent("codex");
  const codexFirst = await f.start();
  const codexSecond = await f.start();
  const read = async (id: string) => (await f.runtime.commands(id))._unsafeUnwrap();

  for (const id of [claudeFirst, claudeSecond, codexFirst]) {
    expect(await read(id)).toEqual({ commands: [], loading: true });
  }
  await flushCommands();
  expect(await read(codexSecond)).toEqual({ commands: codexCommands, loading: false });
  expect(readClaude).toHaveBeenCalledTimes(1);

  answer();
  await flushCommands();
  expect(await read(claudeSecond)).toEqual({ commands: claudeCommands, loading: false });
  expect(await read(codexFirst)).toEqual({ commands: codexCommands, loading: false });
});

it("スキル一覧の読み込み失敗は同じプロジェクトの別エージェントに渡さない", async () => {
  const claude = new ScriptedAgent(noSteps);
  claude.commands = async () => err({ message: "Claude Code の失敗" });
  const codex = new ScriptedAgent({ ...noSteps, commands: codexCommands });
  const f = runtimeFixture(new AgentRouter(claude, codex));
  f.setAgent("claude");
  const claudeId = await f.start();
  f.setAgent("codex");
  const codexId = await f.start();

  await f.runtime.commands(claudeId);
  await flushCommands();
  expect((await f.runtime.commands(codexId))._unsafeUnwrap()).toEqual({
    commands: [],
    loading: true,
  });
  expect((await f.runtime.commands(claudeId))._unsafeUnwrapErr()).toEqual({
    code: "commands_failed",
    message: "スキルの一覧を読み込めませんでした: Claude Code の失敗",
  });
  await flushCommands();
  expect((await f.runtime.commands(codexId))._unsafeUnwrap()).toEqual({
    commands: codexCommands,
    loading: false,
  });
});

function codexFixture(
  clock?: Clock,
  skillPath = "/tmp/fixture/SKILL.md",
  options?: { holdStart?: Promise<unknown>; previousUsageWindows?: () => UsageWindows | null },
) {
  const model = {
    id: "test-model",
    model: "test-model",
    displayName: "Test Model",
    isDefault: true,
    supportedReasoningEfforts: [],
  };
  let handlers!: CodexRpcEvents;
  const turns: string[] = [];
  const openings: { method: string; params: unknown }[] = [];
  const agent = new CodexAppServer({
    stateDir: "/tmp",
    clock,
    previousUsageWindows: options?.previousUsageWindows,
    spawn: (_cwd, _flags, events): CodexConnection => {
      handlers = events;
      return {
        request: async (method, params, schema) => {
          if (method === "thread/start" || method === "thread/resume")
            openings.push({ method, params });
          if (method === "turn/start") {
            const turn = { id: `turn-${turns.length + 1}` };
            turns.push(turn.id);
            events.notification("turn/started", { threadId: "thread", turn });
            await options?.holdStart;
            return schema.parse({ turn });
          }
          return schema.parse(
            {
              initialize: {},
              "thread/start": { thread: { id: "thread" }, model: model.id },
              "thread/resume": { thread: { id: "thread" }, model: model.id },
              "account/read": { account: { type: "chatgpt" }, requiresOpenaiAuth: true },
              "model/list": { data: [model], nextCursor: null },
              "skills/list": {
                data: [
                  {
                    skills: [
                      { name: "fixture", description: "skill", enabled: true, path: skillPath },
                    ],
                    errors: [],
                  },
                ],
              },
              "skills/extraRoots/set": {},
              "thread/backgroundTerminals/list": { data: [], nextCursor: null },
              "turn/interrupt": {},
              "account/rateLimits/read": { rateLimits: null },
            }[method],
          );
        },
        notify: () => {},
        close: () => {},
      };
    },
    tools: () => [],
    listHarnessFiles: () => [],
    warn: () => {},
  });
  const complete = (error?: string) =>
    handlers.notification("turn/completed", {
      threadId: "thread",
      turn: {
        id: turns.at(-1),
        status: error ? "failed" : "completed",
        ...(error ? { error: { message: "利用枠", codexErrorInfo: error } } : {}),
      },
    });
  const notifyLimits = (rateLimits: unknown) =>
    handlers.notification("account/rateLimits/updated", { rateLimits });
  return {
    agent,
    turns,
    openings,
    complete,
    notifyLimits,
    get events() {
      return handlers;
    },
  };
}

it("利用枠イベントの窓をエージェント別に保存し、利用量画面には Claude Code の状態を残す", async () => {
  const claude = new ScriptedAgent({
    rules: [],
    fallback: [
      {
        rate_limit: {
          status: "allowed_warning",
          rateLimitType: "seven_day",
          utilization: 0.75,
          resetsAt: 1_796_540_400,
        },
      },
      { end: "success" },
    ],
  });
  const codex = codexFixture();
  const f = runtimeFixture(new AgentRouter(claude, codex.agent));
  f.setAgent("claude");
  await f.turnEnds(await f.start("Claude Code へ依頼"), 1);
  f.setAgent("codex");
  const id = await f.start("Codex へ依頼");
  await expect.poll(() => codex.turns.length).toBe(1);
  codex.notifyLimits({
    secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: 1_796_540_400 },
  });
  codex.complete();
  await f.turnEnds(id, 1);

  expect({
    claude: f.store.usageWindows("claude"),
    codex: f.store.usageWindows("codex"),
    rateLimit: f.store.rateLimit(),
    notifications: f.windows,
  }).toEqual({
    claude: { fiveHour: null, sevenDay: { ...sevenDay, percent: 75 }, observedAt: 5_000 },
    codex: { fiveHour: null, sevenDay: { ...sevenDay, percent: 50 }, observedAt: 5_000 },
    rateLimit: {
      status: "allowed_warning",
      resetsAt: sevenDay.resetsAt,
      observedAt: 5_000,
      overageStatus: null,
    },
    notifications: [
      { fiveHour: null, sevenDay: { ...sevenDay, percent: 75 }, observedAt: 5_000 },
      { fiveHour: null, sevenDay: { ...sevenDay, percent: 50 }, observedAt: 5_000 },
    ],
  });
});

it("開始の応答が来なくても、Codex が番の終了を知らせると停止が完了する", async () => {
  const codex = codexFixture(undefined, undefined, { holdStart: new Promise(() => {}) });
  const f = runtimeFixture(codex.agent);
  f.setAgent("codex");
  const id = await f.start("指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  const stopped = f.runtime.stop(id);
  await expect.poll(() => f.runtime.executions.get(id)?.intent).toBe("user");
  codex.events.notification("turn/completed", {
    threadId: "thread",
    turn: { id: codex.turns[0], status: "interrupted" },
  });

  await expect(stopped).resolves.toMatchObject({ value: { runState: "stopped" } });
  expect(f.store.events(id).filter(({ type }) => type === "stopped")).toHaveLength(1);
});

it("互いに開いた Codex の実行で疎な知らせが交互に来ても、アカウントの窓が残る", async () => {
  const codex = codexFixture();
  const f = runtimeFixture(codex.agent);
  f.setAgent("codex");
  await f.start("最初の指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  const first = codex.events;
  const secondId = await f.start("別の指示");
  await expect.poll(() => codex.turns.length).toBe(2);
  const next = codex.events;
  try {
    const reset = 1_796_540_400;
    first.notification("account/rateLimits/updated", {
      rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset } },
    });
    next.notification("account/rateLimits/updated", {
      rateLimits: { secondary: { usedPercent: 13, windowDurationMins: 10080 } },
    });
    first.notification("account/rateLimits/updated", {
      rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } },
    });
    codex.complete("usageLimitExceeded");

    await expect.poll(() => f.store.get(secondId)?.resetsAt).toBe(reset * 1000);
    expect(f.store.usageWindows("codex")).toMatchObject({
      fiveHour: { percent: 100, resetsAt: reset * 1000 },
      sevenDay: { percent: 13, resetsAt: null },
    });
  } finally {
    first.notification("turn/completed", {
      threadId: "thread",
      turn: { id: codex.turns[0], status: "completed" },
    });
  }
});

it("まだ通知を受けていない Codex の実行も、保存済みの窓の戻り時刻を使う", async () => {
  const reset = 1_796_540_400_000;
  const windows = { fiveHour: { percent: 100, resetsAt: reset }, sevenDay: null, observedAt: 1 };
  const codex = codexFixture(undefined, undefined, {
    previousUsageWindows: () => f.store.usageWindows("codex"),
  });
  const f: ReturnType<typeof runtimeFixture> = runtimeFixture(codex.agent);
  f.setAgent("codex");
  f.store.saveUsageWindows(windows, "codex");
  const id = await f.start("指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  codex.complete("usageLimitExceeded");

  await expect.poll(() => f.store.get(id)?.resetsAt).toBe(reset);
});

it("停止した Codex の実行は閉じ、次のスキル一覧を取り直す", async () => {
  const codex = codexFixture(undefined, "/synthetic/harness/SKILL.md");
  const f = runtimeFixture(codex.agent);
  f.setAgent("codex");
  const id = await f.start("指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  const consuming = f.runtime.executions.get(id)?.consuming;
  await expect.poll(() => f.runtime.executions.get(id)?.initialized).toBe(true);
  expect((await f.runtime.commands(id))._unsafeUnwrap().loading).toBe(false);
  codex.events.closed(new Error("合成の切断"));
  await consuming;
  expect(f.store.get(id)?.runState).toBe("failed");
  expect(f.store.events(id).filter(({ type }) => type === "stopped")).toHaveLength(1);
  expect(f.runtime.executions.has(id)).toBe(false);
});

it("Codex が同じスレッドを利用枠から再開するとき、続きから動く", async () => {
  let now = 5_000;
  const timers = new Map<symbol, { callback: () => void | Promise<void>; at: number }>();
  const clock: Clock = {
    now: () => now,
    setTimeout: (callback, duration) => {
      const key = Symbol();
      timers.set(key, { callback, at: now + duration });
      return () => {
        timers.delete(key);
      };
    },
  };
  const codex = codexFixture(clock);
  const open = vi.spyOn(codex.agent, "open");
  const f = runtimeFixture(codex.agent, undefined, { clock });
  f.setAgent("codex");
  const id = await f.start("指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  codex.notifyLimits({ primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 100 } });
  codex.complete("usageLimitExceeded");
  await expect.poll(() => f.store.get(id)?.runState).toBe("usage_limited");
  const next = [...timers.values()].find(({ at }) => at === 160_000);
  expect(next?.at).toBe(160_000);
  now = 160_000;
  await next?.callback();
  await expect.poll(() => codex.turns.length).toBe(2);
  expect(open).toHaveBeenCalledTimes(1);
  expect(codex.openings.at(-1)).toMatchObject({ method: "thread/start" });
  codex.complete();
  await f.turnEnds(id, 2);
});

it("同じ文面の Codex の質問に対する秘密の回答を、対応する ID にだけ返す", async () => {
  const codex = codexFixture();
  const f = runtimeFixture(codex.agent);
  f.setAgent("codex");
  const id = await f.start("指示");
  await expect.poll(() => codex.turns.length).toBe(1);
  const response = codex.events.request(19, "item/tool/requestUserInput", {
    threadId: "thread",
    turnId: "turn-1",
    itemId: "item",
    questions: [
      { id: "public", question: "確認", header: "Public", options: null },
      { id: "secret", question: "確認", header: "Secret", options: null, isSecret: true },
    ],
  });
  void response.catch(() => {});
  await expect.poll(() => f.store.get(id)?.runState).toBe("waiting_answer");
  (
    await f.runtime.answer(id, "19", {
      0: { choices: [], text: "通常の回答" },
      1: { choices: [], text: "架空の非公開値" },
    })
  )._unsafeUnwrap();
  expect(await response).toEqual({
    answers: { public: { answers: ["通常の回答"] }, secret: { answers: ["架空の非公開値"] } },
  });
  const answer = f.store.events(id).find((event) => event.type === "answer");
  expect(answer?.payload).toMatchObject({
    answers: {
      "0": { text: "通常の回答" },
      "1": { choices: [], text: "(秘密の回答)" },
    },
  });
  codex.complete();
  await f.turnEnds(id, 1);
});

describe("接続先を替えた会話の番", () => {
  it("Ollama Cloud の番は Anthropic の利用枠を変えず月枠を使い、プロバイダーとモデルを番に記録する", async () => {
    const f = fixture({
      session: {
        model: "claude-opus-5-5",
        modelDisplayName: "Opus 5.5",
        thinking: true,
        fast: false,
      },
      usage_windows: {
        available: true,
        fiveHour: null,
        sevenDay,
        monthly: { percent: 27.5, resetsAt: 60000 },
      },
      models: [
        {
          id: "qwen3:cloud",
          displayName: "qwen3:cloud",
          isDefault: false,
          apiProvider: "ollama-cloud",
        },
      ],
      rules: [
        {
          match: "こんにちは",
          steps: [{ text: "了解しました。" }, { end: "success", values }],
        },
        {
          match: "続けて",
          steps: [
            {
              rate_limit: {
                status: "rejected",
                rateLimitType: "seven_day",
                utilization: 0.9,
                resetsAt: 1_796_540_400,
              },
            },
            { text: "続けました。" },
            { end: "success", values },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    const sessionId = f.store.get(id)?.sessionId;
    const switched = await f.runtime.switchAgent(
      id,
      "claude",
      0,
      () => false,
      "ollama-cloud",
      "qwen3:cloud",
    );
    if (switched.isErr()) throw new Error("SWITCH:" + JSON.stringify(switched.error));
    expect(
      f.store
        .events(id)
        .filter((event) => event.type === "api_provider_changed")
        .map((event) => event.payload),
    ).toEqual([
      {
        from: "default",
        to: "ollama-cloud",
        from_model_override: null,
        to_model_override: "qwen3:cloud",
      },
    ]);
    expect({ status: f.store.statusLine(id), session: f.store.get(id)?.sessionId }).toEqual({
      status: {
        apiDurationMs: 397000,
        contextPercent: null,
        contextModel: null,
        model: null,
        fast: null,
        thinking: null,
        effort: null,
      },
      session: sessionId,
    });
    const sent = await f.runtime.send(id, {
      text: "続けて",
      images: [],
      origin: "developer",
      clientId: "next",
      expectedAgentRevision: switched.value.agent_revision,
    });
    if (sent.isErr()) throw new Error("SEND:" + JSON.stringify(sent.error));
    await f.turnEnds(id, 2);
    await new Promise((resolve) => setImmediate(resolve));
    const turnEnds = f.store
      .events(id)
      .filter((event) => event.type === "turn_end")
      .map((event) => (event.payload as { agent?: unknown }).agent);
    expect(turnEnds).toEqual([
      { agent: "claude", apiProvider: "default", model: "claude-opus-5-5", effort: "high" },
      { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:cloud", effort: "high" },
    ]);
    const cloud = {
      fiveHour: null,
      sevenDay: null,
      monthly: { percent: 27.5, resetsAt: 60000 },
      observedAt: 5000,
    };
    expect({
      context: f.store.statusLine(id)?.contextPercent,
      cloud: f.store.usageWindows("ollama-cloud"),
      windows: f.windows,
      saved: f.store.usageWindows("claude"),
      rateLimit: f.store.rateLimit(),
    }).toEqual({
      context: 15.2,
      cloud,
      windows: [{ fiveHour: null, sevenDay, observedAt: 5_000 }, cloud],
      saved: { fiveHour: null, sevenDay, observedAt: 5_000 },
      rateLimit: null,
    });
  });

  it("（US-083）Fireworks の番は Nexus のプランの利用枠を問い合わせて保存し、Anthropic の利用枠と確認時刻を変えず、確定した入力と Claude Code の上限で使用率を出す", async () => {
    const fireworksModel = "deepseek-v4p1-flash-1214-ultrafast";
    const fireworksAnswer = {
      available: true,
      fiveHour: { percent: 2.9637631725, resetsAt: Date.parse("2026-12-25T18:07:44Z") },
      sevenDay: null,
      monthly: { percent: 43.505420118, resetsAt: Date.parse("2027-01-21T00:00:00Z") },
    };
    let now = 5_000;
    const queried: (string | null)[] = [];
    const agent = new ScriptedAgent({
      session: {
        model: "claude-opus-5-5",
        modelDisplayName: "Opus 5.5",
        thinking: true,
        fast: false,
      },
      usage_windows: { available: true, fiveHour: null, sevenDay },
      rules: [
        { match: "こんにちは", steps: [{ text: "了解しました。" }, { end: "success", values }] },
        {
          match: "続けて",
          steps: [
            {
              rate_limit: {
                status: "rejected",
                rateLimitType: "seven_day",
                utilization: 0.9,
                resetsAt: 1_796_540_400,
              },
            },
            { text: "続けました。" },
            { end: "success", values },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const open = agent.open.bind(agent);
    agent.open = (params) => {
      const session = open(params);
      return {
        ...session,
        usageWindows: () => {
          queried.push(params.apiProvider);
          return params.apiProvider === "fireworks"
            ? Promise.resolve(ok(fireworksAnswer))
            : session.usageWindows();
        },
      };
    };
    const f = runtimeFixture(agent, undefined, {
      clock: { now: () => now, setTimeout: () => () => {} },
    });
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    await new Promise((resolve) => setImmediate(resolve));
    now += 10 * 60_000;
    const switched = await f.runtime.switchAgent(
      id,
      "claude",
      0,
      () => false,
      "fireworks",
      fireworksModel,
    );
    if (switched.isErr()) throw new Error("SWITCH:" + JSON.stringify(switched.error));
    const sent = await f.runtime.send(id, {
      text: "続けて",
      images: [],
      origin: "developer",
      clientId: "next",
      expectedAgentRevision: switched.value.agent_revision,
    });
    if (sent.isErr()) throw new Error("SEND:" + JSON.stringify(sent.error));
    await f.turnEnds(id, 2);
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      f.store
        .events(id)
        .filter((event) => event.type === "turn_end")
        .map((event) => (event.payload as { agent?: unknown }).agent)
        .at(-1),
    ).toEqual({ agent: "claude", apiProvider: "fireworks", model: fireworksModel, effort: "high" });
    const fireworks = {
      fiveHour: fireworksAnswer.fiveHour,
      sevenDay: null,
      monthly: fireworksAnswer.monthly,
      observedAt: now,
    };
    expect({
      queried,
      context: f.store.statusLine(id)?.contextPercent,
      model: f.store.statusLine(id)?.model,
      saved: f.store.usageWindows("claude"),
      cloud: f.store.usageWindows("ollama-cloud"),
      fireworks: f.store.usageWindows("fireworks"),
      windows: f.windows,
      rateLimit: f.store.rateLimit(),
    }).toEqual({
      queried: ["default", "fireworks"],
      context: 15.2,
      model: fireworksModel,
      saved: { fiveHour: null, sevenDay, observedAt: 5_000 },
      cloud: null,
      fireworks,
      windows: [{ fiveHour: null, sevenDay, observedAt: 5_000 }, fireworks],
      rateLimit: null,
    });
  });

  it("（US-083）Fireworks の会話で Nexus のプランがないアカウントでは、利用枠を保存せず利用枠の要素も出さない", async () => {
    const f = fixture({
      usage_windows: { available: true, fiveHour: null, sevenDay: null, monthly: null },
      rules: [],
      fallback: [{ text: "了解しました。" }, { end: "success", values }],
    });
    f.setFireworks();
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect({
      saved: f.store.usageWindows("fireworks"),
      windows: f.windows,
      warnings: f.warnings,
      model: f.store.statusLine(id)?.model,
    }).toEqual({
      saved: null,
      windows: [],
      warnings: [],
      model: "deepseek-v4p1-flash-1214-ultrafast",
    });
  });

  it("（US-083）Fireworks の利用枠の取得に失敗しても、会話は止まらずに次の指示を受け、利用枠は前の値のまま残る", async () => {
    const previous = {
      fiveHour: { percent: 2, resetsAt: 1000 },
      sevenDay: null,
      monthly: { percent: 43, resetsAt: 2000 },
      observedAt: 1,
    };
    const f = fixture({
      usage_windows: "fail",
      rules: [],
      fallback: [{ text: "了解しました。" }, { end: "success", values }],
    });
    f.setFireworks();
    f.store.saveUsageWindows(previous, "fireworks");
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    const sent = await f.runtime.send(id, {
      text: "続けて",
      images: [],
      origin: "developer",
      clientId: "next",
    });
    await f.turnEnds(id, 2);
    expect({
      sent: sent.isOk(),
      runState: f.store.get(id)?.runState,
      saved: f.store.usageWindows("fireworks"),
      windows: f.windows,
      warnings: f.warnings,
    }).toEqual({
      sent: true,
      runState: "idle",
      saved: previous,
      windows: [],
      warnings: ["Fireworks の利用枠を取得できませんでした。"],
    });
  });

  it("接続先だけやモデルだけを替えると api_provider_changed と model_changed を記録する", async () => {
    const models = [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud" as const,
      },
      {
        id: "qwen3:cloud",
        displayName: "qwen3:cloud",
        isDefault: false,
        apiProvider: "ollama-cloud" as const,
      },
    ];
    const f = fixture({
      models,
      rules: [],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("こんにちは");
    await f.turnEnds(id, 1);
    const changes = () =>
      f.store
        .events(id)
        .filter(
          (event) =>
            event.type === "agent_changed" ||
            event.type === "api_provider_changed" ||
            event.type === "model_changed",
        )
        .map((event) => ({ type: event.type, payload: event.payload }));

    const toCloud = await f.runtime.switchAgent(
      id,
      "claude",
      0,
      () => false,
      "ollama-cloud",
      "qwen3:cloud",
    );
    if (toCloud.isErr()) throw new Error("SWITCH:" + JSON.stringify(toCloud.error));
    expect(changes()).toEqual([
      {
        type: "api_provider_changed",
        payload: {
          from: "default",
          to: "ollama-cloud",
          from_model_override: null,
          to_model_override: "qwen3:cloud",
        },
      },
    ]);

    const atChange: (ConversationStatusLine | null)[] = [];
    const stop = f.runtime.subscribe((signal) => {
      if (
        signal.type === "event" &&
        (signal.event.type === "model_changed" || signal.event.type === "api_provider_changed")
      )
        atChange.push(f.store.statusLine(id));
    });
    const prior = {
      model: "qwen3:cloud",
      effort: "low",
      apiDurationMs: 100,
      thinking: true,
      fast: false,
      contextPercent: 60,
      contextModel: "qwen3:cloud",
    };
    f.store.saveStatusLine(id, prior);
    const toModel = await f.runtime.switchAgent(
      id,
      "claude",
      toCloud.value.agent_revision,
      () => false,
      "ollama-cloud",
      "deepseek-v4.1-flash:1214",
    );
    const cleared = {
      model: null,
      effort: null,
      apiDurationMs: 100,
      thinking: null,
      fast: null,
      contextPercent: null,
      contextModel: null,
    };
    expect(f.store.statusLine(id)).toEqual(cleared);
    if (toModel.isErr()) throw new Error("SWITCH:" + JSON.stringify(toModel.error));
    expect(changes().at(-1)).toEqual({
      type: "model_changed",
      payload: { from: "qwen3:cloud", to: "deepseek-v4.1-flash:1214" },
    });

    f.store.saveStatusLine(id, {
      ...prior,
      model: "deepseek-v4.1-flash:1214",
      contextModel: "deepseek-v4.1-flash:1214",
    });
    const toDefault = await f.runtime.switchAgent(
      id,
      "claude",
      toModel.value.agent_revision,
      () => false,
      "default",
      null,
    );
    if (toDefault.isErr()) throw new Error("SWITCH:" + JSON.stringify(toDefault.error));
    stop();
    expect(atChange).toEqual([cleared, cleared]);
    expect(changes().at(-1)).toEqual({
      type: "api_provider_changed",
      payload: {
        from: "ollama-cloud",
        to: "default",
        from_model_override: "deepseek-v4.1-flash:1214",
        to_model_override: null,
      },
    });
  });
});

function claudeMessages(messages: AsyncQueue<unknown>) {
  return {
    resolveSettings: async () => ({ effective: {} }),
    query: () => ({
      [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
      mcpServerStatus: async () => [],
      interrupt: async () => {},
      stopTask: async () => {},
      supportedCommands: async () => [],
      supportedModels: async () => [],
      close: () => messages.close(),
    }),
    forkSession: async () => ({ sessionId: "fork" }),
  };
}

describe("デフォルト接続の最後の主の発言", () => {
  const assistant = (id: string, model: string, input?: number) => ({
    type: "assistant",
    message: {
      id,
      model,
      content: [],
      usage: input === undefined ? undefined : { input_tokens: input, output_tokens: 1 },
    },
  });
  const start = (id: string, model: string) => ({
    type: "stream_event",
    event: { type: "message_start", message: { id, model } },
  });
  const delta = (input_tokens: number) => ({
    type: "stream_event",
    event: { type: "message_delta", usage: { input_tokens, output_tokens: 1 } },
  });
  async function run(events: unknown[]) {
    const messages = new AsyncQueue<unknown>();
    const f = runtimeFixture(new ClaudeAgentSdk(claudeMessages(messages)));
    f.setAgent("claude", "opus");
    const id = await f.start("開始");
    f.store.saveStatusLine(id, {
      model: "opus",
      contextPercent: 37,
      contextModel: "opus",
      effort: null,
      thinking: true,
      fast: false,
      apiDurationMs: 300,
    });
    messages.push({ type: "system", subtype: "init", session_id: "session", model: "opus" });
    for (const event of events) messages.push(event);
    messages.push({
      type: "result",
      subtype: "success",
      duration_api_ms: 400,
      usage: { input_tokens: 30, output_tokens: 2 },
      modelUsage: { opus: { contextWindow: 200 }, sonnet: { contextWindow: 500 } },
    });
    await f.turnEnds(id, 1);
    return {
      f,
      id,
      messages,
      percent: f.store.statusLine(id)?.contextPercent,
      turn: f.store.events(id).find((event) => event.type === "turn_end")?.payload,
    };
  }
  it.each([
    {
      name: "Opus の入力数がない",
      reply: [start("b", "opus"), assistant("b", "opus")],
      result: { modelUsage: { opus: { contextWindow: 200 } } },
    },
    {
      name: "Opus の上限がない",
      reply: [assistant("b", "opus", 10)],
      result: { modelUsage: {} },
    },
    {
      name: "ローカルコマンドだけを実行する",
      reply: [],
      result: { modelUsage: {}, duration_api_ms: 0, usage: { input_tokens: 0, output_tokens: 0 } },
    },
  ])(
    "初期モデルが Opus で次の番に $name 場合、前の番の Sonnet の使用率を消す",
    async ({ reply, result }) => {
      const { f, id, messages, percent } = await run([assistant("a", "sonnet", 20)]);
      expect(percent).toBe(4);
      (
        await f.runtime.send(id, {
          text: "次",
          images: [],
          origin: "developer",
          clientId: "next",
        })
      )._unsafeUnwrap();
      for (const event of reply) messages.push(event);
      messages.push({ type: "result", subtype: "success", ...result });
      await f.turnEnds(id, 2);
      expect(f.store.statusLine(id)?.contextPercent).toBeNull();
    },
  );
  it("最後のモデルに発言の測定がなければ前の使用率を消し、通知から作るモデル別の内訳を保つ", async () => {
    const { percent, turn } = await run([
      start("a", "opus"),
      delta(10),
      assistant("a", "opus", 10),
      start("b", "sonnet"),
      delta(20),
    ]);
    const tokens = { output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    expect({ percent, model: turn?.agent?.model, byModel: turn?.usage_by_model }).toEqual({
      percent: null,
      model: null,
      byModel: [
        { model: "opus", input_tokens: 10, ...tokens },
        { model: "sonnet", input_tokens: 20, ...tokens },
      ],
    });
  });
  it.each([
    {
      name: "どの発言にも測定がなく開始通知もないときは最後が別モデルなら前の使用率を消す",
      events: [assistant("a", "opus"), assistant("b", "sonnet")],
      expected: null,
    },
    {
      name: "ストリームなしで別の発言に移り初期モデルに戻れば途中の測定を使わず前の番の使用率を残す",
      events: [assistant("a", "opus", 10), assistant("b", "sonnet", 20), assistant("c", "opus")],
      expected: 37,
    },
    {
      name: "同じモデルで最後の発言に出力数しかなければ前の番の使用率を残す",
      events: [
        assistant("a", "opus", 10),
        start("b", "opus"),
        { type: "assistant", message: { id: "b", content: [], usage: { output_tokens: 1 } } },
      ],
      expected: 37,
    },
    {
      name: "同じ発言の開始で分かったモデルを使い、後から届いた子の開始や発言を除く",
      events: [
        start("b", "sonnet"),
        { type: "assistant", message: { id: "b", content: [], usage: { input_tokens: 20 } } },
        { type: "assistant", message: { id: "b", content: [] } },
        { ...start("c", "opus"), parent_tool_use_id: "tool" },
        { ...assistant("c", "opus", 30), parent_tool_use_id: "tool" },
      ],
      expected: 4,
    },
  ])("$name", async ({ events, expected }) => {
    expect((await run(events)).percent).toBe(expected);
  });
});

it("主の最後の入力と両方の上限で使用率を求め、同じ実行でも上限を取り直し、入力・上限の欠損時は使用率を消す", async () => {
  const model = "deepseek-v4.1-flash:1214";
  let now = 5000;
  let show = 0;
  const messages = new AsyncQueue<unknown>();
  const fetchCloud: typeof fetch = async (url) => {
    if (url === "https://ollama.com/api/balance") throw new Error("offline");
    show++;
    if (show === 3) return new Response(null, { status: 503 });
    return Response.json({
      model_info: {
        "general.architecture": "deepseek",
        "deepseek.context_length": show === 1 ? 1048576 : 131072,
      },
    });
  };
  const agent = new ClaudeAgentSdk(claudeMessages(messages), undefined, undefined, undefined, {
    ollama: new OllamaCloud({ apiKey: () => "test", now: () => now, fetch: fetchCloud }),
    environment: () => ({}),
  });
  const f = runtimeFixture(agent, undefined, {
    clock: { now: () => now, setTimeout: () => () => {} },
  });
  f.setCloud();
  const monthly = {
    fiveHour: null,
    sevenDay: null,
    monthly: { percent: 27.5, resetsAt: 900000 },
    observedAt: 1,
  };
  f.store.saveUsageWindows(monthly, "ollama-cloud");
  const id = await f.start("開始");
  messages.push({ type: "system", subtype: "init", session_id: "session", model });
  const firstStart = { type: "stream_event", event: { type: "message_start", message: { model } } };
  messages.push({ ...firstStart, parent_tool_use_id: "tool" });
  await new Promise((resolve) => setImmediate(resolve));
  const afterChild = show;
  messages.push(firstStart);
  await new Promise((resolve) => setImmediate(resolve));
  const afterMainWithoutId = show;
  const next = async (count: number, usage: Record<string, number>, replyModel = model) => {
    if (count > 1)
      (
        await f.runtime.send(id, {
          text: "次",
          images: [],
          origin: "developer",
          clientId: String(count),
        })
      )._unsafeUnwrap();
    const message = { id: String(count), model: replyModel, content: [] };
    messages.push({ type: "stream_event", event: { type: "message_start", message } });
    messages.push({
      type: "assistant",
      message: { ...message, usage: { input_tokens: 1250970, cache_read_input_tokens: 936064 } },
    });
    messages.push({ type: "stream_event", event: { type: "message_delta", usage } });
    await new Promise((resolve) => setImmediate(resolve));
    messages.push({
      type: "result",
      subtype: "success",
      duration_api_ms: 300,
      modelUsage: { [replyModel + "[1m]"]: { contextWindow: 1000000 } },
    });
    await f.turnEnds(id, count);
    return f.store.statusLine(id)?.contextPercent;
  };
  const input = { input_tokens: 65536, cache_read_input_tokens: 0 };
  const first = await next(1, {
    input_tokens: 3112,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 936064,
    output_tokens: 80000,
  });
  now += 60000;
  const second = await next(2, input);
  const missing = await next(3, { output_tokens: 3 });
  const tag = await next(4, input, "deepseek-v4.1-flash:1017");
  const cached = await next(5, input);
  now += 60000;
  const failed = await next(6, input);
  const retry = await next(7, input);
  expect({
    afterChild,
    afterMainWithoutId,
    first,
    second,
    missing,
    tag,
    cached,
    failed,
    retry,
    show,
    monthly: f.store.usageWindows("ollama-cloud"),
    warnings: f.warnings,
  }).toEqual({
    afterChild: 0,
    afterMainWithoutId: 1,
    first: 93.9176,
    second: 50,
    missing: null,
    tag: null,
    cached: 50,
    failed: null,
    retry: 50,
    show: 4,
    warnings: Array(3).fill("Ollama Cloud の月枠を取得できませんでした。"),
    monthly,
  });
});
