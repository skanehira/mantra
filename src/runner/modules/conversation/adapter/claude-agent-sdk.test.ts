import { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { historyInstructions } from "../domain/history-instructions";
import { ScriptedAgent } from "./scripted-agent";
import { startRunnerApp } from "../../../app";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { testEnvironment } from "../../../../test/directories";
import { expectTimelineGuidance } from "../../../../test/timeline-guidance";
import type { LogEntry } from "../../../../shared/log";
import { ManualClock } from "../../../../test/manual-clock";
import { replayTimeline } from "../../../../shared/progress/timeline-replay";
import { TimelineReminders } from "../usecase/timeline-reminders";
import { describe, expect, it } from "vite-plus/test";
import {
  ClaudeAgentSdk,
  sanitizeFireworksError,
  sanitizeOllamaError,
  type QueryLike,
  type SdkApi,
} from "./claude-agent-sdk";
import { OllamaCloud } from "./ollama-cloud";
import { Fireworks } from "./fireworks";
import { CliForkOutcomeUnknown, CliHistoryNotFound } from "../usecase/cli-history-port";
import { AsyncQueue } from "../../../../shared/async-queue";
import type {
  McpSdkServerConfigWithInstance,
  McpServerStatus,
  Options,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { OpenParams } from "../../../../shared/agent-port";

type Transport = Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0];

it.each([
  { assistantError: {}, result: "Model unavailable", expected: "Model unavailable" },
  { assistantError: { error: "server_error" }, result: "", expected: "server_error" },
])(
  "ClaudeのHTTPエラーを $expected として警告ログに残す",
  async ({ assistantError, result, expected }) => {
    const home = createTempHome();
    const database = openMigratedDatabase(home);
    const output = new AsyncQueue<unknown>();
    const logs: LogEntry[] = [];
    const agent = new ClaudeAgentSdk({
      resolveSettings: async () => ({ effective: {} }),
      query: () => ({
        [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
        mcpServerStatus: async () => [],
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        close: () => output.close(),
      }),
      forkSession: async () => ({ sessionId: "fork" }),
    });
    const runner = await startRunnerApp({
      database,
      agent,
      titleAgent: new ScriptedAgent({ rules: [] }),
      environment: testEnvironment(home),
      log: (entry) => logs.push(entry),
    });
    try {
      const { conversationId } = (
        await runner.runtime.start({
          projectId: "p",
          kind: "chat",
          title: "会話",
          cwd: home,
          message: "開始",
        })
      )._unsafeUnwrap();
      const conversationText = "会話の記録だけに残す本文";
      output.push({
        type: "assistant",
        uuid: "a",
        ...assistantError,
        message: { content: [{ type: "text", text: conversationText }] },
      });
      output.push({
        type: "result",
        subtype: "success",
        is_error: true,
        result,
        api_error_status: 503,
      });

      const detail = `${expected}\nHTTP 503`;
      await expect
        .poll(() =>
          runner.runtime.store.events(conversationId).some((event) => event.type === "turn_end"),
        )
        .toBe(true);
      expect(runner.runtime.store.get(conversationId)?.runState).toBe("failed");
      expect(runner.runtime.store.events(conversationId).at(-1)).toMatchObject({
        type: "stopped",
        payload: { reason: "api_error", detail },
      });
      expect(logs).toContainEqual(
        expect.objectContaining({
          conversation_id: conversationId,
          level: "warn",
          error: detail,
        }),
      );
      expect(JSON.stringify(logs)).not.toContain(conversationText);
    } finally {
      await runner.shutdown();
      database.close();
      removeTempHome(home);
    }
  },
);

it.each(["success", "startup", "stream", "result", "result-flag", "usage-limit"] as const)(
  "complete の %s をResultで返し作成済み実行を閉じる",
  async (mode) => {
    let closed = 0;
    const sdk = new ClaudeAgentSdk({
      query: () => {
        if (mode === "startup") throw new Error("起動失敗");
        return {
          async *[Symbol.asyncIterator]() {
            if (mode === "stream") throw new Error("受信失敗");
            if (mode === "usage-limit")
              yield { type: "rate_limit_event", rate_limit_info: { status: "rejected" } };
            yield {
              type: "assistant",
              uuid: "a",
              message: { model: "haiku-4", content: [{ type: "text", text: "要約" }] },
            };
            yield {
              type: "result",
              subtype:
                mode === "result" || mode === "usage-limit" ? "error_during_execution" : "success",
              is_error: mode === "result" || mode === "result-flag" || mode === "usage-limit",
              usage: {
                input_tokens: 12,
                output_tokens: 34,
                cache_creation_input_tokens: 56,
                cache_read_input_tokens: 78,
              },
              total_cost_usd: 0.05,
              errors: ["API失敗"],
            };
          },
          interrupt: () => Promise.resolve(),
          stopTask: () => Promise.resolve(),
          supportedCommands: () => Promise.resolve([]),
          close: () => {
            closed++;
          },
        };
      },
      forkSession: () => Promise.resolve({ sessionId: "fork" }),
    });
    const result = await sdk.complete({
      selectedModel: null,
      purpose: "summary",
      apiProvider: null,
      agent: "claude",
      model: "small",
      prompt: "要約して",
      system: "system",
      title: "題名",
    });
    expect({ result: result.isOk() ? result.value : result.error, closed }).toEqual({
      result:
        mode === "success"
          ? {
              text: "要約",
              model: "haiku-4",
              finishReason: null,
              usage: {
                inputTokens: 12,
                outputTokens: 34,
                cacheCreationInputTokens: 56,
                cacheReadInputTokens: 78,
              },
            }
          : {
              message: mode === "startup" ? "起動失敗" : mode === "stream" ? "受信失敗" : "API失敗",
              kind:
                mode === "startup" || mode === "stream"
                  ? "connection"
                  : mode === "usage-limit"
                    ? "usage_limit"
                    : "execution",
            },
      closed: mode === "startup" ? 0 : 1,
    });
  },
);

function completeClaude(messages: unknown[]) {
  const agent = new ClaudeAgentSdk({
    query: () => ({
      async *[Symbol.asyncIterator]() {
        yield* messages;
      },
      interrupt: async () => {},
      stopTask: async () => {},
      supportedCommands: async () => [],
      close: () => {},
    }),
    forkSession: async () => ({ sessionId: "unused" }),
  });
  return agent.complete({
    selectedModel: null,
    apiProvider: null,
    agent: "claude",
    model: "large",
    purpose: "harness_diff",
    prompt: "差分",
    system: "検査する",
    title: "検査",
  });
}

const clearVerdict = '["credentials_clear","project_clear"]';
const successResult = {
  type: "result",
  subtype: "success",
  is_error: false,
  usage: { input_tokens: 12, output_tokens: 34 },
};

it("Claude の最後の発言は同じ ID の本文だけを届いた順に連結する", async () => {
  const result = await completeClaude([
    { type: "assistant", message: { id: "note", content: [{ type: "text", text: "検査中" }] } },
    {
      type: "assistant",
      message: {
        id: "answer",
        content: [
          { type: "thinking", thinking: "検討" },
          { type: "text", text: '["credentials_' },
          { type: "text", text: 'clear",' },
        ],
      },
    },
    {
      type: "assistant",
      message: { id: "answer", content: [{ type: "text", text: '"project_clear"]' }] },
    },
    { type: "assistant", parent_tool_use_id: "child", error: null, message: null },
    successResult,
  ]);
  expect(result._unsafeUnwrap()).toEqual({
    text: clearVerdict,
    model: null,
    finishReason: null,
    usage: {
      inputTokens: 12,
      outputTokens: 34,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
  });
});

it.each([
  ["stop", "stop"],
  ["end_turn", "stop"],
  ["stop_sequence", "stop"],
  ["max_tokens", "length"],
  ["tool_use", null],
  [null, null],
] as const)(
  "Claude の単発の呼び出しは stop_reason が %s のとき終了理由 %s を返す",
  async (reason, expected) => {
    const result = await completeClaude([
      {
        type: "assistant",
        message: {
          id: "answer",
          stop_reason: reason,
          content: [{ type: "text", text: clearVerdict }],
        },
      },
      successResult,
    ]);
    expect(result._unsafeUnwrap().finishReason).toBe(expected);
  },
);

const clearAssistant = {
  type: "assistant",
  message: { id: "answer", content: [{ type: "text", text: clearVerdict }] },
};

it("Claude の標準出力で最後の発言の JSON が途切れたら成功の終了通知があっても失敗する", async () => {
  const child = Object.assign(new ChildProcess(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const agent = new ClaudeAgentSdk(undefined, () => child);
  createInterface({ input: child.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.type === "control_request") {
      const response = { subtype: "success", request_id: request.request_id, response: {} };
      child.stdout.write(JSON.stringify({ type: "control_response", response }) + "\n");
    }
    if (request.type === "user") {
      child.stdout.write(JSON.stringify(clearAssistant) + "\n");
      child.stdout.write('{"type":"assistant","message":{\n');
      child.stdout.end(JSON.stringify(successResult) + "\n");
      Object.assign(child, { exitCode: 0 });
      child.emit("exit", 0, null);
    }
  });

  const result = await agent.complete({
    selectedModel: null,
    apiProvider: null,
    agent: "claude",
    model: "large",
    purpose: "harness_diff",
    prompt: "差分",
    system: "検査する",
    title: "検査",
  });
  expect(result._unsafeUnwrapErr()).toEqual({
    kind: "execution",
    message: "Claude の応答を読めませんでした。",
  });
});

it.each([
  {
    condition: "本文を読めない",
    last: { message: { id: "answer", content: [{ type: "text", text: null }] } },
  },
  { condition: "メッセージの種類を読めない", last: { type: null } },
  { condition: "エラーの種類を読めない", last: { error: null } },
  { condition: "親の識別子を読めない", last: { parent_tool_use_id: 42 } },
])("Claude の最後の発言の $condition ときは途中までの判定を返さず失敗する", async ({ last }) => {
  const result = await completeClaude([
    clearAssistant,
    {
      type: "assistant",
      message: { id: "answer", content: [{ type: "text", text: "追記" }] },
      ...last,
    },
    successResult,
  ]);
  expect(result._unsafeUnwrapErr()).toEqual({
    kind: "execution",
    message: "Claude の応答を読めませんでした。",
  });
});

it("Claude の利用枠の通知が許可でも最後の発言が利用枠エラーなら前の判定を返さない", async () => {
  const result = await completeClaude([
    clearAssistant,
    { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
    { type: "assistant", error: "rate_limit" },
    successResult,
  ]);
  expect(result._unsafeUnwrapErr()).toEqual({
    kind: "execution",
    message: "Claude の応答を読めませんでした。",
  });
});

it.each([
  { condition: "終了通知がない", results: [] },
  { condition: "終了通知の後に発言が続いた", results: [successResult, clearAssistant] },
  {
    condition: "最後の終了通知を解析できない",
    results: [successResult, { ...successResult, usage: {} }],
  },
  {
    condition: "終了通知のエラーの有無を読めない",
    results: [{ ...successResult, is_error: "false" }],
  },
])("Claude の単発呼び出しで $condition ときは発言があっても失敗する", async ({ results }) => {
  const result = await completeClaude([clearAssistant, ...results]);
  expect(result._unsafeUnwrapErr()).toEqual({
    kind: "execution",
    message: "Claude の正常終了を確認できませんでした。",
  });
});

it("complete は会話から独立した記録なしの 1 番の呼び出しで行い、ユーザーの設定だけを読み、モデルと effort を渡さず中断できる", async () => {
  let captured: Options | undefined;
  const source = new AbortController();
  let closed = false;
  const sdk = new ClaudeAgentSdk({
    query: ({ options }) => {
      captured = options;
      const messages = new AsyncQueue<unknown>();
      options?.abortController?.signal.addEventListener(
        "abort",
        () => {
          messages.push({
            type: "result",
            subtype: "error_during_execution",
            errors: ["中断した要約"],
          });
          messages.close();
        },
        { once: true },
      );
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        close: () => {
          closed = true;
        },
      };
    },
    forkSession: async () => ({ sessionId: "unused" }),
  });
  const result = sdk.complete({
    selectedModel: null,
    purpose: "title",
    model: "large",
    apiProvider: null,
    agent: "claude",
    prompt: "題名を付けて",
    system: "system",
    title: "会話の題名を要約",
    signal: source.signal,
  });
  expect(captured).toMatchObject({
    title: "会話の題名を要約",
    tools: [],
    settingSources: ["user"],
    persistSession: false,
    maxTurns: 2,
    systemPrompt:
      "system\n\nこの呼び出しではツールを使えない。ファイルの読み書きやコマンドの実行を試さず、渡された資料だけから答える",
  });
  expect(captured?.model).toBeUndefined();
  expect(captured?.effort).toBeUndefined();
  source.abort();
  const settled = await result;
  expect({ error: settled.isErr() ? settled.error : undefined, closed }).toEqual({
    error: { message: "中断した要約" },
    closed: true,
  });
});

it("systemPromptSnapshot が false のときは、記録したシステムプロンプトを使わず要求ごとに作り直すよう SDK に渡す", () => {
  const captured: Options[] = [];
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      if (args.options) captured.push(args.options);
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        mcpServerStatus: async () => [],
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const params: OpenParams = {
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: true,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "追加",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  };
  sdk.open({ ...params, systemPromptSnapshot: false }).close();
  sdk.open(params).close();

  expect(captured.map((options) => options.systemPrompt)).toEqual([
    { type: "preset", preset: "claude_code", append: "追加", snapshot: false },
    { type: "preset", preset: "claude_code", append: "追加" },
  ]);
});

it("SDK の実行で再開設定と保存期間を渡し、入力・質問・許可・バックグラウンド停止を通す", async () => {
  const captured: { prompt?: AsyncIterable<SDKUserMessage>; options?: Options } = {};
  const messages = new AsyncQueue<unknown>();
  const actions: string[] = [];
  const requests: unknown[] = [];
  const query: QueryLike = {
    [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
    interrupt: () => {
      actions.push("interrupt");
      return Promise.resolve();
    },
    stopTask: (id) => {
      actions.push(id);
      return Promise.resolve();
    },
    supportedCommands: () =>
      Promise.resolve([
        { name: "dev-spec", description: "設計", argumentHint: "<file>", aliases: ["spec"] },
      ]),
    close: () => messages.close(),
  };
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      captured.prompt = args.prompt as AsyncIterable<SDKUserMessage>;
      captured.options = args.options;
      return query;
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const params: OpenParams = {
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: true,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "追加",
    additionalDirectories: ["/project"],
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({ 方針: "A" }),
    onPermission: (request) => {
      requests.push(request);
      return Promise.resolve({ behavior: "deny", message: "不要" });
    },
  };
  const session = sdk.open(params);
  session.send({ text: "hello", images: [] });
  expect(await captured.prompt?.[Symbol.asyncIterator]().next()).toEqual({
    done: false,
    value: {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "hello" }] },
      parent_tool_use_id: null,
      session_id: "session",
      origin: { kind: "human" },
    },
  });
  session.send({ text: "/context-probe", images: [], additionalContext: "Use the new worktree" });
  expect((await captured.prompt?.[Symbol.asyncIterator]().next())?.value).toMatchObject({
    message: { content: [{ type: "text", text: "/context-probe" }] },
  });
  const submit = captured.options?.hooks?.UserPromptSubmit?.[0]?.hooks[0];
  const onSubmit = (prompt: string) =>
    submit?.(
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "session",
        transcript_path: "/transcript",
        cwd: "/repo",
        prompt,
      },
      undefined,
      { signal: new AbortController().signal },
    );
  expect(await onSubmit("hello")).toEqual({});
  expect(await onSubmit("/context-probe")).toEqual({
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: "Use the new worktree",
    },
  });
  expect(await onSubmit("/context-probe")).toEqual({});
  expect({
    resume: captured.options?.resume,
    cwd: captured.options?.cwd,
    additionalDirectories: captured.options?.additionalDirectories,
    settings: captured.options?.settings,
    plugins: captured.options?.plugins,
    settingSources: captured.options?.settingSources,
    systemPrompt: captured.options?.systemPrompt,
    forwardSubagentText: captured.options?.forwardSubagentText,
  }).toEqual({
    resume: "session",
    cwd: "/repo",
    additionalDirectories: ["/project"],
    settings: { cleanupPeriodDays: 36500 },
    plugins: undefined,
    settingSources: undefined,
    systemPrompt: { type: "preset", preset: "claude_code", append: "追加" },
    forwardSubagentText: true,
  });
  const canUseTool = captured.options?.canUseTool;
  if (!canUseTool) throw new Error("許可の受け口なし");
  const requestOptions = {
    signal: new AbortController().signal,
    toolUseID: "request",
    requestId: "request",
  };
  expect(
    await canUseTool(
      "AskUserQuestion",
      { questions: [{ question: "方針", header: "方針", options: [], multiSelect: false }] },
      requestOptions,
    ),
  ).toEqual({
    behavior: "allow",
    updatedInput: {
      questions: [{ question: "方針", header: "方針", options: [], multiSelect: false }],
      answers: { 方針: "A" },
    },
  });
  expect(
    await canUseTool(
      "Bash",
      { command: "ls" },
      {
        ...requestOptions,
        requestId: "control-id",
        title: "コマンドの実行",
        decisionReason: "確認のルール",
        blockedPath: "/repo",
      },
    ),
  ).toEqual({
    behavior: "deny",
    message: "不要",
  });
  expect(requests).toEqual([
    {
      requestId: "control-id",
      toolName: "Bash",
      input: { command: "ls" },
      title: "コマンドの実行",
      reason: "確認のルール",
      blockedPath: "/repo",
    },
  ]);
  messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ task_id: "task", task_type: "local_bash", description: "作業" }],
  });
  messages.push({
    type: "assistant",
    uuid: "a",
    message: { content: [{ type: "text", text: "done" }] },
  });
  const iterator = session.output[Symbol.asyncIterator]();
  await iterator.next();
  await iterator.next();
  await iterator.next();
  await session.interrupt();
  expect(actions).toEqual(["interrupt", "task"]);
  expect(await session.commands()).toEqual([{ name: "dev-spec", description: "設計" }]);
  session.close();
});

it("ハーネスを渡す実行と一覧だけを取る呼び出しには、ハーネスのディレクトリをプラグインとして渡す", async () => {
  const options: (Options | undefined)[] = [];
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options.push(args.options);
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const harness = { path: "/repo/harness" };
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    harness,
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  session.close();
  await sdk.commands({
    agent: "claude",
    apiProvider: "default",
    model: null,
    cwd: "/repo",
    harness,
  });

  const plugins = [{ type: "local", path: "/repo/harness" }];
  expect(
    options.map((option) => ({ plugins: option?.plugins, settings: option?.settings })),
  ).toEqual([
    { plugins, settings: { cleanupPeriodDays: 36500 } },
    { plugins, settings: undefined },
  ]);
});

it("1 回きりの呼び出しにはハーネスのプラグインを渡さない", async () => {
  let captured: Options | undefined;
  const sdk = new ClaudeAgentSdk({
    query: ({ options }) => {
      captured = options;
      return {
        async *[Symbol.asyncIterator]() {
          yield {
            type: "assistant",
            uuid: "a",
            message: { model: "haiku-4", content: [{ type: "text", text: "回答" }] },
          };
          yield successResult;
        },
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        close: () => {},
      };
    },
    forkSession: async () => ({ sessionId: "unused" }),
  });
  await sdk.complete({
    selectedModel: null,
    apiProvider: null,
    agent: "claude",
    model: "small",
    purpose: "summary",
    prompt: "要約",
    system: "system",
    title: "題名",
  });
  expect(captured?.plugins).toBeUndefined();
});

it("確認なしで使わせるアプリのツールだけを options.allowedTools に渡す", () => {
  let options: Options | undefined;
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    appTools: [
      {
        name: "example_read",
        description: "確認の要らない架空のツール",
        input: {},
        alwaysLoad: true,
        autoAllow: true,
        handler: () => Promise.resolve({ text: "", isError: false }),
      },
      {
        name: "issue_get",
        description: "issue を読む",
        input: {},
        alwaysLoad: false,
        handler: () => Promise.resolve({ text: "", isError: false }),
      },
    ],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  expect(options?.allowedTools).toEqual(["mcp__mantra__example_read"]);
  session.close();
});

it("アプリのツールは最上位に余分なキーを付けた呼び出しを断ってハンドラを呼ばず、キーの揃った呼び出しはハンドラに渡す", async () => {
  let options: Options | undefined;
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const received: unknown[] = [];
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    appTools: [
      {
        name: "example_ask",
        description: "質問を渡す架空のツール",
        input: { text: z.string() },
        alwaysLoad: true,
        handler: (input) => {
          received.push(input);
          return Promise.resolve({ text: "渡しました", isError: false });
        },
      },
    ],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  const server = options?.mcpServers?.mantra;
  if (server?.type !== "sdk") throw new Error("アプリのツールのサーバーがありません。");
  const sent: { id?: unknown; result?: { isError?: boolean } }[] = [];
  const transport: Transport = {
    start: () => Promise.resolve(),
    send: (message) => {
      sent.push(message as (typeof sent)[number]);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
  await server.instance.connect(transport);
  const call = async (id: number, args: unknown) => {
    transport.onmessage?.({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "example_ask", arguments: args },
    });
    await expect.poll(() => sent.find((message) => message.id === id)).toBeDefined();
    return sent.find((message) => message.id === id)?.result?.isError;
  };

  const results = [await call(1, { text: "a" }), await call(2, { text: "b", note: "x" })];

  expect({ results, received }).toEqual({ results: [false, true], received: [{ text: "a" }] });
  await server.instance.close();
  session.close();
});

it("アプリのツールが返す内容ブロックを、文字と画像の内容ブロックのまま MCP の結果に並べる", async () => {
  let options: Options | undefined;
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const image = Buffer.from("image-bytes");
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    appTools: [
      {
        name: "ask_developer",
        description: "質問を渡す",
        input: {},
        alwaysLoad: true,
        handler: () =>
          Promise.resolve({
            text: "開発者の回答:\nQ: 画面は?\nA: (画像 1 枚)",
            isError: false,
            content: [
              { type: "text", text: "開発者の回答:\nQ: 画面は?\nA: (画像 1 枚)" },
              { type: "image", mediaType: "image/png", data: image },
            ],
          }),
      },
    ],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  const server = options?.mcpServers?.mantra;
  if (server?.type !== "sdk") throw new Error("アプリのツールのサーバーがありません。");
  const sent: { id?: unknown; result?: { content?: unknown } }[] = [];
  const transport: Transport = {
    start: () => Promise.resolve(),
    send: (message) => {
      sent.push(message as (typeof sent)[number]);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
  await server.instance.connect(transport);
  transport.onmessage?.({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "ask_developer", arguments: {} },
  });
  await expect.poll(() => sent.find((message) => message.id === 1)).toBeDefined();
  expect(sent.find((message) => message.id === 1)?.result?.content).toEqual([
    { type: "text", text: "開発者の回答:\nQ: 画面は?\nA: (画像 1 枚)" },
    { type: "image", data: image.toString("base64"), mimeType: "image/png" },
  ]);
  await server.instance.close();
  session.close();
});

it("canUseTool に agentID があると、質問と許可の確認の要求の fromSubagent が真になる", async () => {
  let options: Options | undefined;
  const messages = new AsyncQueue<unknown>();
  const requests: unknown[] = [];
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: (request) => {
      requests.push(request);
      return Promise.resolve({});
    },
    onPermission: (request) => {
      requests.push(request);
      return Promise.resolve({ behavior: "allow" });
    },
  });
  const canUseTool = options?.canUseTool;
  if (!canUseTool) throw new Error("許可の受け口なし");
  const fromAgent = {
    signal: new AbortController().signal,
    toolUseID: "tool",
    agentID: "agent-1",
  };

  await canUseTool(
    "AskUserQuestion",
    { questions: [{ question: "方針", header: "方針", options: [], multiSelect: false }] },
    { ...fromAgent, requestId: "question" },
  );
  await canUseTool("Bash", { command: "ls" }, { ...fromAgent, requestId: "permission" });

  expect(requests).toEqual([
    {
      requestId: "question",
      questions: [{ question: "方針", header: "方針", options: [], multi_select: false }],
      fromSubagent: true,
    },
    { requestId: "permission", toolName: "Bash", input: { command: "ls" }, fromSubagent: true },
  ]);
  session.close();
});

it("バックグラウンドのタスクだけを止める操作は、番を止めずに活動のタスクごとに stopTask を呼ぶ", async () => {
  const messages = new AsyncQueue<unknown>();
  const actions: string[] = [];
  const sdk = new ClaudeAgentSdk({
    query: () => ({
      [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
      interrupt: () => {
        actions.push("interrupt");
        return Promise.resolve();
      },
      stopTask: (id) => {
        actions.push(id);
        return Promise.resolve();
      },
      supportedCommands: () => Promise.resolve([]),
      close: () => messages.close(),
    }),
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      { task_id: "agent", task_type: "local_agent", description: "レビュー" },
      { task_id: "watch", task_type: "local_bash", description: "監視", ambient: true },
    ],
  });
  const iterator = session.output[Symbol.asyncIterator]();
  for (let index = 0; index < 3; index++) await iterator.next();

  await session.stopBackgroundTasks();

  expect(actions).toEqual(["agent"]);
  session.close();
});

function stopSession(options: {
  interrupt: () => Promise<unknown>;
  stopTask: (id: string) => Promise<void>;
}) {
  const messages = new AsyncQueue<unknown>();
  const actions: string[] = [];
  const warnings: { context: { conversationId: string }; message: string; error: unknown }[] = [];
  const sdk = new ClaudeAgentSdk(
    {
      query: () => ({
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => {
          actions.push("interrupt");
          return options.interrupt();
        },
        stopTask: (id) => {
          actions.push(`stop:${id}`);
          return options.stopTask(id);
        },
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      }),
      forkSession: () => Promise.resolve({ sessionId: "fork" }),
    },
    undefined,
    undefined,
    (context, message, error) => warnings.push({ context, message, error }),
  );
  const session = sdk.open(openParams());
  const iterator = session.output[Symbol.asyncIterator]();
  return {
    session,
    messages,
    actions,
    warnings,
    iterator,
    drain: async (count: number) => {
      for (let index = 0; index < count; index++) await iterator.next();
    },
  };
}

it("停止は task_started だけの前景のタスクに stopTask を呼ばず、Query.interrupt() を呼ぶ", async () => {
  const h = stopSession({
    interrupt: () => Promise.resolve(),
    stopTask: () => Promise.resolve(),
  });
  h.messages.push({ type: "system", subtype: "task_started", task_id: "foreground" });
  await h.drain(1);

  await h.session.interrupt();

  expect(h.actions).toEqual(["interrupt"]);
  h.session.close();
});

it("停止は最後に受けた background_tasks_changed の集合のタスクに stopTask を呼び、ambient が真のタスクも止める", async () => {
  const h = stopSession({
    interrupt: () => Promise.resolve(),
    stopTask: () => Promise.resolve(),
  });
  h.messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      { task_id: "agent", task_type: "local_agent", description: "レビュー" },
      { task_id: "watch", task_type: "local_bash", description: "監視", ambient: true },
    ],
  });
  await h.drain(3);

  await h.session.interrupt();

  expect(h.actions).toEqual(["interrupt", "stop:agent", "stop:watch"]);
  h.session.close();
});

it("停止で stopTask が失敗しても止める操作は成功し、失敗がログに残る", async () => {
  const error = new Error("止められません");
  const h = stopSession({
    interrupt: () => Promise.resolve(),
    stopTask: () => Promise.reject(error),
  });
  h.messages.push({ type: "system", subtype: "task_started", task_id: "foreground" });
  h.messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ task_id: "agent", task_type: "local_agent", description: "レビュー" }],
  });
  await h.drain(4);

  await expect(h.session.interrupt()).resolves.toBeUndefined();

  expect({ actions: h.actions, warnings: h.warnings }).toEqual({
    actions: ["interrupt", "stop:agent"],
    warnings: [
      {
        context: { conversationId: "c" },
        message: "バックグラウンドのタスクを止められませんでした。",
        error,
      },
    ],
  });
  h.session.close();
});

it("停止で Query.interrupt() が失敗すると、止める操作は失敗する", async () => {
  const h = stopSession({
    interrupt: () => Promise.reject(new Error("割り込めません")),
    stopTask: () => Promise.resolve(),
  });
  h.messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ task_id: "agent", task_type: "local_agent", description: "レビュー" }],
  });
  await h.drain(2);

  await expect(h.session.interrupt()).rejects.toThrow("割り込めません");
  h.session.close();
});

it("バックグラウンドのタスクだけを止める操作で stopTask が失敗しても、操作は成功し、失敗がログに残る", async () => {
  const error = new Error("止められません");
  const h = stopSession({
    interrupt: () => Promise.resolve(),
    stopTask: () => Promise.reject(error),
  });
  h.messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      { task_id: "agent", task_type: "local_agent", description: "レビュー" },
      { task_id: "watch", task_type: "local_bash", description: "監視", ambient: true },
    ],
  });
  await h.drain(3);

  await expect(h.session.stopBackgroundTasks()).resolves.toBeUndefined();

  expect({ actions: h.actions, warnings: h.warnings }).toEqual({
    actions: ["stop:agent"],
    warnings: [
      {
        context: { conversationId: "c" },
        message: "バックグラウンドのタスクを止められませんでした。",
        error,
      },
    ],
  });
  h.session.close();
});

it("停止のあとも写しの差分に渡す前回の集合を保ち、集合から外れたタスクを止まったとして流す", async () => {
  const h = stopSession({
    interrupt: () => Promise.resolve(),
    stopTask: () => Promise.resolve(),
  });
  h.messages.push({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ task_id: "agent", task_type: "local_agent", description: "レビュー" }],
  });
  await h.drain(2);
  await h.session.interrupt();

  h.messages.push({ type: "system", subtype: "background_tasks_changed", tasks: [] });

  expect((await h.iterator.next()).value).toEqual({
    kind: "background_task",
    taskId: "agent",
    running: false,
    toolUseId: null,
    parentTaskId: null,
  });
  expect((await h.iterator.next()).value).toEqual({ kind: "background_tasks", tasks: [] });
  h.session.close();
});

it.each(["listed", "failed", "timeout"] as const)(
  "一覧だけを取る呼び出しは、cwd で開いた query の supportedCommands() を名前と説明で返し、%s でも close() する",
  async (mode) => {
    const captured: { prompt?: unknown; options?: Options } = {};
    const timers: { ms: number; fire: () => void | Promise<void> }[] = [];
    let closed = 0;
    const sdk = new ClaudeAgentSdk(
      {
        query: (args) => {
          captured.prompt = args.prompt;
          captured.options = args.options;
          return {
            [Symbol.asyncIterator]: () => new AsyncQueue<unknown>()[Symbol.asyncIterator](),
            interrupt: () => Promise.resolve(),
            stopTask: () => Promise.resolve(),
            supportedCommands: () =>
              mode === "listed"
                ? Promise.resolve([
                    { name: "dev-spec", description: "設計ループ (user)", argumentHint: "" },
                  ])
                : mode === "failed"
                  ? Promise.reject(new Error("起動に失敗しました"))
                  : new Promise(() => {}),
            close: () => {
              closed++;
            },
          };
        },
        forkSession: () => Promise.resolve({ sessionId: "fork" }),
      },
      undefined,
      {
        now: () => 0,
        setTimeout: (fire, ms) => {
          timers.push({ ms, fire });
          return () => {};
        },
      },
    );
    const pending = sdk.commands({
      agent: "claude",
      apiProvider: "default",
      model: null,
      cwd: "/repo",
    });
    await Promise.resolve();
    if (mode === "timeout") await timers[0]?.fire();
    const result = await pending;
    expect({
      result: result.isOk() ? result.value : result.error,
      cwd: captured.options?.cwd,
      permissionMode: captured.options?.permissionMode,
      skip: captured.options?.allowDangerouslySkipPermissions,
      streamed: typeof captured.prompt === "object",
      timeout: timers.map(({ ms }) => ms),
      closed,
    }).toEqual({
      result:
        mode === "listed"
          ? [{ name: "dev-spec", description: "設計ループ (user)" }]
          : { message: mode === "failed" ? "起動に失敗しました" : "30 秒たっても届きませんでした" },
      cwd: "/repo",
      permissionMode: "bypassPermissions",
      skip: true,
      streamed: true,
      timeout: [30_000],
      closed: 1,
    });
  },
);

describe("ステータスラインの値", () => {
  const params: OpenParams = {
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  };
  const timers: { ms: number; fire: () => void | Promise<void> }[] = [];
  const clock = {
    now: () => 0,
    setTimeout: (fire: () => void | Promise<void>, ms: number) => {
      timers.push({ ms, fire });
      return () => {};
    },
  };
  type Extras = Partial<
    Pick<QueryLike, "supportedModels" | "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET">
  >;
  function start(
    extras: Extras,
    resolveSettings?: (options: { cwd: string }) => Promise<{
      effective: { alwaysThinkingEnabled?: boolean };
    }>,
  ) {
    const messages = new AsyncQueue<unknown>();
    const warnings: unknown[] = [];
    let options: Options | undefined;
    const sdk = new ClaudeAgentSdk(
      {
        query: (args) => {
          options = args.options;
          return {
            [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
            interrupt: () => Promise.resolve(),
            stopTask: () => Promise.resolve(),
            supportedCommands: () => Promise.resolve([]),
            close: () => messages.close(),
            ...extras,
          };
        },
        forkSession: () => Promise.resolve({ sessionId: "fork" }),
        ...(resolveSettings ? { resolveSettings } : {}),
      },
      undefined,
      clock,
      (context, message, error) => warnings.push({ context, message, error }),
    );
    const session = sdk.open(params);
    return {
      session,
      messages,
      warnings,
      iterator: session.output[Symbol.asyncIterator](),
      hook: (input: Record<string, unknown>) => {
        const matchers = options?.hooks?.Stop ?? [];
        return Promise.all(
          matchers.flatMap((matcher) =>
            matcher.hooks.map((hook) =>
              hook(input as never, undefined, { signal: new AbortController().signal }),
            ),
          ),
        );
      },
    };
  }
  const init = {
    type: "system",
    subtype: "init",
    session_id: "session",
    model: "claude-opus-5-5",
    fast_mode_state: "off",
  };

  it("init のモデルの ID を、default でない最初の一致する行の表示名に直し、思考を有効な設定から決める", async () => {
    const run = start(
      {
        supportedModels: () =>
          Promise.resolve([
            {
              value: "default",
              resolvedModel: "claude-opus-5-5",
              displayName: "Default (recommended)",
              description: "",
            },
            {
              value: "opus",
              resolvedModel: "claude-opus-5-5",
              displayName: "Opus 5.5",
              description: "",
            },
            {
              value: "opus-2",
              resolvedModel: "claude-opus-5-5",
              displayName: "別名",
              description: "",
            },
          ]),
      },
      ({ cwd }) =>
        Promise.resolve({ effective: cwd === "/repo" ? { alwaysThinkingEnabled: false } : {} }),
    );
    run.messages.push(init);
    expect((await run.iterator.next()).value).toEqual({
      kind: "init",
      sessionId: "session",
      model: "claude-opus-5-5",
      modelDisplayName: "Opus 5.5",
      thinking: false,
      fast: false,
      plugins: [],
      pluginErrors: [],
    });
    expect(run.warnings).toEqual([]);
    run.session.close();
  });

  it("一覧に無いモデルは ID のまま出し、思考の設定が無ければ有効とする", async () => {
    const run = start(
      {
        supportedModels: () =>
          Promise.resolve([
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5",
              displayName: "Sonnet 5",
              description: "",
            },
          ]),
      },
      () => Promise.resolve({ effective: {} }),
    );
    run.messages.push(init);
    expect((await run.iterator.next()).value).toMatchObject({
      modelDisplayName: "claude-opus-5-5",
      thinking: true,
    });
    run.session.close();
  });

  it("モデルの一覧と設定の読み取りに失敗したら null にし、warn を 1 行ずつ出して実行を続ける", async () => {
    const run = start({ supportedModels: () => Promise.reject(new Error("一覧の失敗")) }, () =>
      Promise.reject(new Error("設定の失敗")),
    );
    run.messages.push(init);
    expect((await run.iterator.next()).value).toMatchObject({
      modelDisplayName: null,
      thinking: null,
    });
    expect(run.warnings).toEqual([
      {
        context: { conversationId: "c" },
        message: "モデルの一覧を読めませんでした。",
        error: new Error("一覧の失敗"),
      },
      {
        context: { conversationId: "c" },
        message: "Claude Code の設定を読めませんでした。",
        error: new Error("設定の失敗"),
      },
    ]);
    run.session.close();
  });

  it("会話の AI の Stop のフックの effort を番の終わりの前に流し、サブエージェントのフックは使わない", async () => {
    const run = start({});
    expect(
      await run.hook({ hook_event_name: "Stop", agent_id: "sub", effort: { level: "low" } }),
    ).toEqual([{}]);
    await run.hook({ hook_event_name: "Stop", effort: { level: "high" } });
    await run.hook({ hook_event_name: "Stop" });
    run.messages.push({ type: "result", subtype: "success" });
    const outputs = [
      (await run.iterator.next()).value,
      (await run.iterator.next()).value,
      (await run.iterator.next()).value,
    ];
    expect(outputs.map((output) => (output.kind === "effort" ? output : output.kind))).toEqual([
      { kind: "effort", level: "high" },
      { kind: "effort", level: null },
      "turn_end",
    ]);
    run.session.close();
  });

  it.each([
    {
      name: "使用率と ISO 8601 の戻る時刻を写し、null の窓は null、使用率が null の窓は使用率を null にする",
      answer: {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: null, resets_at: "2026-12-01T09:00:00Z" },
          seven_day: { utilization: 78.5, resets_at: "2026-12-06T07:00:00Z" },
        },
      },
      expected: {
        value: {
          available: true,
          fiveHour: { percent: null, resetsAt: Date.parse("2026-12-01T09:00:00Z") },
          sevenDay: { percent: 78.5, resetsAt: Date.parse("2026-12-06T07:00:00Z") },
        },
      },
    },
    {
      name: "窓のキーが無ければ null、利用枠が使えなければ available を偽にする",
      answer: { rate_limits_available: false, rate_limits: null },
      expected: { value: { available: false, fiveHour: null, sevenDay: null } },
    },
    {
      name: "戻る時刻が無い窓は resetsAt を null にする",
      answer: {
        rate_limits_available: true,
        rate_limits: { five_hour: null, seven_day: { utilization: 1, resets_at: null } },
      },
      expected: {
        value: { available: true, fiveHour: null, sevenDay: { percent: 1, resetsAt: null } },
      },
    },
  ])("利用量の問い合わせは、$name", async ({ answer, expected }) => {
    const calls: unknown[] = [];
    const run = start({
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: (options) => {
        calls.push(options);
        return Promise.resolve(answer as never);
      },
    });
    expect(await run.session.usageWindows()).toEqual(expected);
    expect(calls).toEqual([{ skipBehaviors: true }]);
    run.session.close();
  });

  it.each([
    { name: "関数が無い", extras: {}, message: "利用量を問い合わせる関数がありません。" },
    {
      name: "例外を投げた",
      extras: {
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
          Promise.reject(new Error("問い合わせの失敗")),
      },
      message: "問い合わせの失敗",
    },
    {
      name: "10 秒で返らない",
      extras: {
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
          new Promise<never>(() => {}),
      },
      message: "10 秒たっても届きませんでした",
    },
  ])("利用量の問い合わせは、$name ときに失敗を返す", async ({ extras, message }) => {
    timers.length = 0;
    const run = start(extras as Extras);
    const pending = run.session.usageWindows();
    await Promise.resolve();
    for (const timer of timers.filter(({ ms }) => ms === 10_000)) await timer.fire();
    expect(await pending).toEqual({ error: { message } });
    run.session.close();
  });
});

it("（US-021）作業場所が変わった会話でも、作業ディレクトリのフォルダに記録が無ければ、フォルダを指定せずに探し直して分岐する", async () => {
  const calls: { id: string; options: { dir?: string } | undefined }[] = [];
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("使わない");
    },
    forkSession: async (id, options) => {
      calls.push({ id, options });
      if (options?.dir) throw new Error("Session session not found");
      return { sessionId: "forked" };
    },
  });

  const forked = await sdk.fork("session", { dir: "/repo" });

  expect({ forked: forked._unsafeUnwrap(), calls }).toEqual({
    forked: { sessionId: "forked" },
    calls: [
      { id: "session", options: { dir: "/repo" } },
      { id: "session", options: undefined },
    ],
  });
});

it("フォルダを指定せずに探し直しても分岐できなければ、探し直したときの文で失敗を返す", async () => {
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("使わない");
    },
    forkSession: async (_id, options) => {
      throw new Error(options?.dir ? "フォルダに無い" : "どこにも無い");
    },
  });

  expect((await sdk.fork("session", { dir: "/repo" }))._unsafeUnwrapErr()).toEqual({
    message: "どこにも無い",
  });
});

it.each([
  { source: "plugin", name: "timeline", status: "connected" as const, rejected: true },
  {
    source: undefined,
    name: "plugin:timeline:timeline",
    status: "pending" as const,
    rejected: true,
  },
  { source: "plugin", name: "timeline", status: "disabled" as const, rejected: false },
  { source: "project", name: "timeline", status: "connected" as const, rejected: false },
])(
  "端末の MCP サーバー $name ($source / $status) を初回入力より前に確認する",
  async ({ source, name, status, rejected }) => {
    const seen: { cwd?: string; settings?: Options["settings"]; disallowed?: string[] }[] = [];
    const sdk: SdkApi = {
      resolveSettings: async () => ({
        effective: { enabledPlugins: { "timeline@alternate": true, "other@market": true } },
      }),
      forkSession: async () => ({ sessionId: "fork" }),
      query: ({ options }) => {
        seen.push({
          cwd: options?.cwd,
          settings: options?.settings,
          disallowed: options?.disallowedTools,
        });
        return {
          async *[Symbol.asyncIterator]() {},
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [
            { name: "timeline", description: "自作コマンド", argumentHint: "" },
          ],
          mcpServerStatus: async () => [{ source, name, status }],
          initializationResult: async () => ({}),
          close: () => {},
        };
      },
    };
    const adapter = new ClaudeAgentSdk(sdk);
    const result = await adapter.commands({
      agent: "claude",
      apiProvider: "default",
      model: null,
      cwd: "/repo",
      harness: { path: "/harness" },
    });
    const session = adapter.open({
      apiProvider: null,
      agent: "claude",
      sessionId: "session",
      resume: true,
      cwd: "/repo",
      model: null,
      permissionMode: "default",
      appendSystemPrompt: "",
      harness: { path: "/harness" },
      appTools: [
        {
          name: "timeline_tasks",
          description: "計画を書く",
          input: {},
          alwaysLoad: true,
          handler: async () => ({ text: "成功", isError: false }),
        },
      ],
      context: { conversationId: "chat", projectId: "p" },
      onQuestion: async () => ({}),
      onPermission: async () => ({ behavior: "allow" }),
    });
    try {
      const disabled = {
        "timeline@claude-timeline": false,
        "timeline@alternate": false,
      };
      expect({
        commands: result.isOk() ? result.value : result.error.message,
        ready: (await session.initialized?.())?.isOk(),
        seen,
      }).toEqual({
        commands: rejected
          ? "端末用のタイムラインプラグインが Claude Code の実行に残っています。"
          : [{ name: "timeline", description: "自作コマンド" }],
        ready: !rejected,
        seen: [
          { cwd: "/repo", settings: { enabledPlugins: disabled }, disallowed: undefined },
          {
            cwd: "/repo",
            settings: { enabledPlugins: disabled, cleanupPeriodDays: 36500 },
            disallowed: ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"],
          },
        ],
      });
    } finally {
      session.close();
    }
  },
);

it("計画の催促は空の番に一度、計画がある番は主の要求 8 回の後にだけ返す", () => {
  const reminders = new TimelineReminders();
  const tool = { name: "Read", callId: "a", succeeded: true };
  const write = { name: "mcp__mantra__timeline_tasks", callId: "plan", succeeded: true };
  reminders.startTurn();
  reminders.requestStarted();
  expect([
    reminders.toolFinished(tool, true, () => false),
    reminders.toolFinished(tool, true, () => false),
  ]).toEqual([
    "この会話には mantra の計画がまだありません。複数の手順がある作業では計画を書いてください。",
    undefined,
  ]);
  reminders.toolFinished(write, true, () => false);
  expect(reminders.toolFinished(tool, true, () => false)).toBeUndefined();
  reminders.startTurn();
  for (let i = 0; i < 7; i++) reminders.requestStarted();
  expect(reminders.toolFinished(tool, true, () => true)).toBeUndefined();
  reminders.requestStarted();
  expect([
    reminders.toolFinished(tool, false, () => true),
    reminders.toolFinished(tool, true, () => true),
    reminders.toolFinished({ ...tool, callId: "parallel" }, true, () => true),
  ]).toEqual([
    undefined,
    "mantra の計画がしばらく更新されていません。作業の進み具合を計画に反映してください。",
    undefined,
  ]);
});

async function claudeRunner() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const messages = new AsyncQueue<unknown>();
  let options: Options | undefined;
  const agent = new ClaudeAgentSdk({
    resolveSettings: async () => ({ effective: { enabledPlugins: { "timeline@local": true } } }),
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        mcpServerStatus: async () => [
          { name: "timeline", source: "plugin", status: "disabled" },
          { name: "mantra", status: "connected" },
        ],
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        initializationResult: async () => ({}),
        close: () => messages.close(),
      };
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  const runner = await startRunnerApp({
    database,
    agent,
    titleAgent: new ScriptedAgent({ rules: [] }),
    environment: testEnvironment(home),
    clock: new ManualClock(1000),
    log: () => {},
  });
  return {
    home,
    runner,
    messages,
    options: () => options,
    close: async () => {
      messages.close();
      const server = options?.mcpServers?.mantra;
      if (server?.type === "sdk") await server.instance.close();
      await runner.shutdown();
      database.close();
      removeTempHome(home);
    },
  };
}

function appendedInstructions(options?: Options) {
  const prompt = options?.systemPrompt;
  return typeof prompt === "object" && "append" in prompt ? prompt.append : undefined;
}

function expectHistoryTools(options?: Options) {
  const guidance = appendedInstructions(options)
    ?.split("\n\n")
    .filter((text) => text.includes("履歴の引用です"));
  expect(guidance).toEqual([historyInstructions]);
  expect(options?.allowedTools?.filter((tool) => tool.startsWith("mcp__mantra__history_"))).toEqual(
    ["mcp__mantra__history_search", "mcp__mantra__history_read"],
  );
}

async function connectTools(server: McpSdkServerConfigWithInstance) {
  const responses = new AsyncQueue<{
    id?: unknown;
    result?: { isError?: boolean; content?: unknown };
  }>();
  const transport: Transport = {
    start: async () => {},
    send: async (message) => {
      responses.push(message as { id?: unknown });
    },
    close: async () => {
      responses.close();
    },
  };
  await server.instance.connect(transport);
  let id = 0;
  transport.onmessage?.({ jsonrpc: "2.0", id: ++id, method: "tools/list" });
  const list = (await responses[Symbol.asyncIterator]().next()).value?.result;
  const { tools } = z
    .object({
      tools: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          inputSchema: z.object({ properties: z.record(z.string(), z.unknown()) }),
          _meta: z.object({ "anthropic/alwaysLoad": z.boolean() }).optional(),
        }),
      ),
    })
    .parse(list);
  expect(
    tools
      .filter(({ name }) => name.startsWith("history_"))
      .map(({ name, inputSchema, _meta }) => ({
        name,
        keys: Object.keys(inputSchema.properties),
        alwaysLoad: _meta?.["anthropic/alwaysLoad"],
      })),
  ).toEqual([
    { name: "history_search", keys: ["query", "before"], alwaysLoad: true },
    { name: "history_read", keys: ["seq", "offset"], alwaysLoad: true },
  ]);
  const call = async (name: string, args?: unknown) => {
    transport.onmessage?.({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: args === undefined ? { name } : { name, arguments: args },
    });
    return (await responses[Symbol.asyncIterator]().next()).value?.result;
  };
  return { call, tools };
}

it("Claude の会話の開始時に目標ごとの計画の書き方が届き、履歴の検索と条件の修正ができる", async () => {
  const f = await claudeRunner();
  try {
    (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "検索",
        cwd: f.home,
        message: "作業を始める",
      })
    )._unsafeUnwrap();
    const options = f.options();
    expectHistoryTools(options);
    const server = options?.mcpServers?.mantra;
    if (server?.type !== "sdk") throw new Error("アプリの MCP サーバーがありません。");
    const { call, tools } = await connectTools(server);
    expectTimelineGuidance("mcp__mantra__", appendedInstructions(options), tools);
    expect(await call("history_search", { query: "作業を始める" })).toEqual({
      content: [
        { type: "text", text: '{"matches":[{"seq":1,"speaker":"開発者","text":"作業を始める"}]}' },
      ],
      isError: false,
    });
    const invalidRead = {
      content: [
        {
          type: "text",
          text: "seq と offset 以外の引数を取り除いてください。取得対象はこの会話に限ります。",
        },
      ],
      isError: true,
    };
    expect(await call("history_read", { seq: 1, conversationId: "other" })).toEqual(invalidRead);
    expect(await call("history_read", null)).toEqual(invalidRead);
    expect(await call("history_search")).toEqual({
      content: [
        {
          type: "text",
          text: "query には空白だけでない検索語を UTF-16 で 200 コード単位以内にして指定してください。",
        },
      ],
      isError: true,
    });
    expect(
      await call("history_search", { query: "作業", before: -1, conversationId: "other" }),
    ).toEqual({
      content: [
        {
          type: "text",
          text: "before には検索結果の nextBefore を指定するか、指定を省いてください。",
        },
      ],
      isError: true,
    });
  } finally {
    await f.close();
  }
});

it("アプリのツールの入力の JSON Schema は、Fireworks が受け付けないタプル形式の items を使わない", async () => {
  const f = await claudeRunner();
  try {
    (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "スキーマ",
        cwd: f.home,
        message: "作業を始める",
      })
    )._unsafeUnwrap();
    const server = f.options()?.mcpServers?.mantra;
    if (server?.type !== "sdk") throw new Error("アプリの MCP サーバーがありません。");
    const { tools } = await connectTools(server);
    const ops = tools.find(({ name }) => name === "timeline_tasks")?.inputSchema.properties.ops as {
      items?: { properties?: Record<string, unknown> };
    };
    expect(ops?.items?.properties?.done).toEqual({
      minItems: 2,
      maxItems: 2,
      type: "array",
      items: { type: "number" },
    });
  } finally {
    await f.close();
  }
});

it("Claude の再開時に目標ごとの計画の書き方が届き、最初の送信でも履歴の調べ方を伝える", async () => {
  const f = await claudeRunner();
  try {
    const { conversationId: id } = (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "再開",
        cwd: f.home,
        sessionId: "previous",
      })
    )._unsafeUnwrap();
    (
      await f.runner.runtime.send(id, { text: "/context", images: [], origin: "developer" })
    )._unsafeUnwrap();
    const options = f.options();
    expect(options?.resume).toBe("previous");
    expectHistoryTools(options);
    const server = options?.mcpServers?.mantra;
    if (server?.type !== "sdk") throw new Error("アプリの MCP サーバーがありません。");
    const { call, tools } = await connectTools(server);
    expectTimelineGuidance("mcp__mantra__", appendedInstructions(options), tools);
    const latest = {
      content: [
        { type: "text", text: '{"messages":[{"seq":1,"speaker":"開発者","text":"/context"}]}' },
      ],
      isError: false,
    };
    expect(await call("history_read")).toEqual(latest);
    expect(await call("history_read", {})).toEqual(latest);

    const submit = options?.hooks?.UserPromptSubmit?.[0]?.hooks[0];
    const prompt = () =>
      submit?.(
        {
          hook_event_name: "UserPromptSubmit",
          session_id: "previous",
          transcript_path: "/transcript",
          cwd: f.home,
          prompt: "/context",
        },
        undefined,
        { signal: new AbortController().signal },
      );
    expect(await prompt()).toEqual({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: historyInstructions,
      },
    });
    expect(await prompt()).toEqual({});
  } finally {
    await f.close();
  }
});

it("端末用プラグインのある Claude の自動開始の番にも催促が届き、応答なしでアプリの計画を書ける", async () => {
  const f = await claudeRunner();
  const { home, runner, messages } = f;
  try {
    const { conversationId: id } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "計画の催促",
        cwd: home,
      })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "作業を始める", images: [], origin: "developer" })
    )._unsafeUnwrap();
    const options = f.options();
    const server = options?.mcpServers?.mantra;
    if (server?.type !== "sdk") throw new Error("アプリの MCP サーバーがありません。");
    expect(options?.settings).toMatchObject({ enabledPlugins: { "timeline@local": false } });
    const hook = options?.hooks?.PostToolUse?.[0]?.hooks[0];
    if (!hook) throw new Error("PostToolUse が登録されていません。");
    const finishedRead = (agentId?: string) =>
      hook(
        {
          hook_event_name: "PostToolUse",
          session_id: "session",
          transcript_path: "/transcript",
          cwd: home,
          tool_name: "Read",
          tool_input: {},
          tool_response: "確認",
          tool_use_id: "read",
          ...(agentId === undefined ? {} : { agent_id: agentId }),
        },
        "read",
        { signal: new AbortController().signal },
      );
    const turnResult = (uuid: string) => ({
      type: "result",
      subtype: "success",
      uuid,
      duration_ms: 0,
      duration_api_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
      permission_denials: [],
    });
    messages.push({
      type: "assistant",
      uuid: "initial-reply",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: "裏の作業を待ちます。" }] },
    });
    messages.push(turnResult("first"));
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    expect(await finishedRead()).toEqual({});
    const reminder = {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext:
          "この会話には mantra の計画がまだありません。複数の手順がある作業では計画を書いてください。",
      },
    };
    const canUseTool = options?.canUseTool;
    if (!canUseTool) throw new Error("許可の受け口なし");
    for (const request of [
      {
        id: "permission",
        tool: "Bash",
        input: { command: "ls" },
        state: "waiting_permission",
        resolve: () => runner.runtime.permission(id, "permission", { behavior: "allow" }),
      },
      {
        id: "question",
        tool: "AskUserQuestion",
        input: {
          questions: [{ header: "方針", question: "方針", options: [], multiSelect: false }],
        },
        state: "waiting_answer",
        resolve: () =>
          runner.runtime.answer(id, "question", { "0": { choices: [], text: "続行" } }),
      },
    ]) {
      messages.push({
        type: "assistant",
        uuid: request.id,
        parent_tool_use_id: null,
        message: {
          content: [{ type: "tool_use", id: request.id, name: request.tool, input: request.input }],
        },
      });
      const pending = canUseTool(request.tool, request.input, {
        signal: new AbortController().signal,
        toolUseID: request.id,
        requestId: request.id,
      });
      await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe(request.state);
      expect(await finishedRead()).toEqual({});
      (await request.resolve())._unsafeUnwrap();
      expect((await pending)?.behavior).toBe("allow");
      expect(runner.runtime.store.get(id)?.runState).toBe("working");
      expect(await finishedRead("child")).toEqual({});
      expect(await finishedRead(), request.state).toEqual(reminder);
      messages.push(turnResult(`end-${request.id}`));
      await expect.poll(() => runner.runtime.activeTurnSeq(id)).toBeUndefined();
      expect(await finishedRead()).toEqual({});
    }
    messages.push({
      type: "assistant",
      uuid: "automatic",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "read", name: "Read", input: {} }] },
    });
    await expect.poll(() => runner.runtime.activeTurnSeq(id)).toBeDefined();
    expect(runner.runtime.store.get(id)?.runState).toBe("idle");
    expect(await finishedRead()).toEqual(reminder);
    expect(await finishedRead()).toEqual({});

    const input = { ops: [{ op: "add", id: "plan", title: "Claude の計画" }] };
    const { call } = await connectTools(server);
    const toolResult = await call("timeline_tasks", input);
    expect(toolResult).toMatchObject({ isError: false });
    messages.push({
      type: "assistant",
      uuid: "plan-request",
      parent_tool_use_id: null,
      message: {
        content: [{ type: "tool_use", id: "write", name: "mcp__mantra__timeline_tasks", input }],
      },
    });
    messages.push({
      type: "user",
      uuid: "plan-response",
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "write",
            is_error: toolResult?.isError,
            content: toolResult?.content,
          },
        ],
      },
    });
    await expect
      .poll(() =>
        replayTimeline({
          journal: runner.runtime.store.readTimelineSnapshot((reader) => reader.timelinePlan(id)),
        }).tasks.map(({ title }) => title),
      )
      .toEqual(["Claude の計画"]);
    messages.push(turnResult("automatic-end"));
    await expect.poll(() => runner.runtime.activeTurnSeq(id)).toBeUndefined();
    expect(await finishedRead()).toEqual({});
  } finally {
    await f.close();
  }
});

it("Claude Code の実行に渡す PreToolUse フックは Agent と Task の前景の起動を裏に書き換え、ほかの入力は変えない", async () => {
  const f = await claudeRunner();
  try {
    const { conversationId: id } = (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "裏で動かす",
        cwd: f.home,
      })
    )._unsafeUnwrap();
    (
      await f.runner.runtime.send(id, { text: "開始", images: [], origin: "developer" })
    )._unsafeUnwrap();
    const hook = f.options()?.hooks?.PreToolUse?.[0]?.hooks[0];
    if (!hook) throw new Error("PreToolUse が登録されていません。");
    const run = (toolName: string, toolInput: unknown, agentId?: string) =>
      hook(
        {
          hook_event_name: "PreToolUse",
          session_id: "session",
          transcript_path: "/transcript",
          cwd: f.home,
          tool_name: toolName,
          tool_input: toolInput,
          tool_use_id: "tool",
          ...(agentId === undefined ? {} : { agent_id: agentId }),
        },
        "tool",
        { signal: new AbortController().signal },
      );
    const forced = (toolInput: Record<string, unknown>) => ({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...toolInput, run_in_background: true },
      },
    });
    for (const toolName of ["Agent", "Task"]) {
      const foreground = {
        description: "調査",
        prompt: "調べる",
        subagent_type: "general-purpose",
        run_in_background: false,
      };
      expect(await run(toolName, foreground)).toEqual(forced(foreground));
      const omitted = { description: "調査", prompt: "調べる" };
      expect(await run(toolName, omitted)).toEqual(forced(omitted));
      const nested = { description: "子", prompt: "子を調べる", run_in_background: false };
      expect(await run(toolName, nested, "agent-1")).toEqual(forced(nested));
      expect(await run(toolName, { prompt: "そのまま", run_in_background: true })).toEqual({});
      expect(
        await run(toolName, { prompt: "遠隔", isolation: "remote", run_in_background: false }),
      ).toEqual({});
      expect(await run(toolName, "文字列")).toEqual({});
      expect(await run(toolName, null)).toEqual({});
      expect(await run(toolName, ["配列"])).toEqual({});
    }
    expect(await run("Read", { file_path: "/tmp/x", run_in_background: false })).toEqual({});
    const result = await run("Agent", { prompt: "調べる", run_in_background: false });
    expect(result).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { prompt: "調べる", run_in_background: true },
      },
    });
  } finally {
    await f.close();
  }
});

it("Claude の PreToolUse フックはサブエージェントからの定期タスクと改善案のツールを断り、主の AI の呼び出しは通す", async () => {
  let options: Options | undefined;
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
        close: () => messages.close(),
      };
    },
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    appTools: [
      {
        name: "schedule_create",
        description: "定期タスクを作る",
        input: {},
        alwaysLoad: true,
        autoAllow: true,
        handler: () => Promise.resolve({ text: "", isError: false }),
      },
    ],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  const hooks = options?.hooks?.PreToolUse?.[0]?.hooks ?? [];
  const run = async (toolName: string, agentId?: string) => {
    const results: unknown[] = [];
    for (const hook of hooks)
      results.push(
        await hook(
          {
            hook_event_name: "PreToolUse",
            session_id: "session",
            transcript_path: "/transcript",
            cwd: "/repo",
            tool_name: toolName,
            tool_input: {},
            tool_use_id: "tool",
            ...(agentId === undefined ? {} : { agent_id: agentId }),
          },
          "tool",
          { signal: new AbortController().signal },
        ),
      );
    return results;
  };
  const denied = (reason: string) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
  const scheduleDenied = denied(
    "サブエージェントからは定期タスクを扱えません。この会話の主の AI から呼んでください。",
  );
  const improvementDenied = denied(
    "サブエージェントからは改善案を扱えません。この会話の主の AI から呼んでください。",
  );
  for (const name of ["schedule_create", "schedule_list", "schedule_view", "schedule_edit"]) {
    const toolName = `mcp__mantra__${name}`;
    expect(await run(toolName, "agent-1")).toEqual([{}, scheduleDenied]);
    expect(await run(toolName)).toEqual([{}, {}]);
  }
  for (const name of [
    "improvement_list",
    "improvement_view",
    "improvement_adopt",
    "improvement_reject",
    "improvement_round",
  ]) {
    const toolName = `mcp__mantra__${name}`;
    expect(await run(toolName, "agent-1")).toEqual([{}, improvementDenied]);
    expect(await run(toolName)).toEqual([{}, {}]);
  }
  expect(await run("mcp__mantra__history_read", "agent-1")).toEqual([{}, {}]);
  session.close();
});
it("Claude の候補を全ディレクトリから読み、アーカイブを除いて利用者と AI のテキストだけ表示する", async () => {
  const calls: unknown[] = [];
  const metadata = { summary: "題名", createdAt: 21, lastModified: 45, cwd: "/project/src" };
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("履歴の読み取りでは起動しない");
    },
    forkSession: async () => ({ sessionId: "fork" }),
    listSessions: async (options) => {
      calls.push(options);
      return [
        { ...metadata, sessionId: "source" },
        { ...metadata, sessionId: "archived", archived: true },
      ];
    },
    getSessionInfo: async () => ({ ...metadata, sessionId: "source" }),
    getSessionMessages: async (_session, options) => {
      calls.push(options);
      const message = (
        type: "user" | "assistant" | "system",
        content: unknown,
        parent_agent_id: string | null = null,
      ) => ({
        type,
        uuid: "event",
        session_id: "source",
        parent_tool_use_id: null,
        parent_agent_id,
        message: { content },
      });
      return [
        message("user", "指示"),
        { ...message("user", "コンパクションの要約"), isCompactSummary: true, is_meta: true },
        { ...message("user", "本文のタグがない内部の指示"), is_meta: true },
        { ...message("assistant", "内部の応答"), is_meta: true },
        message("user", [{ type: "tool_result", content: "内部" }]),
        message("assistant", [{ type: "text", text: "子の応答" }], "subagent"),
        message("assistant", [
          { type: "thinking", thinking: "内部" },
          { type: "text", text: "親の応答" },
        ]),
        message("user", "<local-command-stdout>内部</local-command-stdout>"),
        message("system", "内部"),
      ];
    },
  });
  const listed = await sdk.cliHistory.list();
  expect(listed).toEqual({
    sessions: [
      {
        id: "source",
        title: "題名",
        cwd: "/project/src",
        lastActivityAt: 45,
        startedAt: { unixMilliseconds: 21 },
      },
    ],
    nextCursor: null,
  });
  expect(await sdk.cliHistory.messages(listed.sessions[0]!)).toEqual([
    { role: "user", text: "指示" },
    { role: "assistant", text: "親の応答" },
  ]);
  expect(calls).toEqual([
    { includeProgrammatic: false, limit: 100, offset: 0 },
    { dir: "/project/src" },
  ]);
});

it("Claude の読み取り時に消えた履歴は見つからない扱いにし、残っている空の履歴は空のまま返す", async () => {
  const session = { id: "source", title: "題名", cwd: "/project", lastActivityAt: 45 };
  let exists = true;
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("履歴の読み取りでは起動しない");
    },
    getSessionInfo: async () =>
      exists
        ? { sessionId: session.id, cwd: session.cwd, lastModified: 45, summary: "題名" }
        : undefined,
    getSessionMessages: async () => {
      exists = false;
      return [];
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  await expect(sdk.cliHistory.messages(session)).rejects.toBeInstanceOf(CliHistoryNotFound);
  const empty = new ClaudeAgentSdk({
    query: () => {
      throw new Error("履歴の読み取りでは起動しない");
    },
    getSessionInfo: async () => ({
      sessionId: session.id,
      cwd: session.cwd,
      lastModified: 45,
      summary: "題名",
    }),
    getSessionMessages: async () => [],
    forkSession: async () => ({ sessionId: "fork" }),
  });
  await expect(empty.cliHistory.messages(session)).resolves.toEqual([]);
});

it.each([
  {
    name: "指定ディレクトリで履歴が見つからない",
    global: false,
    error: "Session source not found in project directory for /project",
    expected: CliHistoryNotFound,
  },
  {
    name: "全ディレクトリで履歴が見つからない",
    global: true,
    error: "Session source not found",
    expected: CliHistoryNotFound,
  },
  {
    name: "分岐の結果が分からない",
    global: false,
    error: "Session source not found in transport reply after write",
    expected: CliForkOutcomeUnknown,
  },
])("Claude の分岐で $name 場合を区別する", async ({ global, error, expected }) => {
  const session = { id: "source", title: "題名", cwd: "/project", lastActivityAt: 45 };
  const forkIds: string[] = [];
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("履歴の分岐では起動しない");
    },
    getSessionInfo: async (_id, options) =>
      global && options?.dir
        ? undefined
        : { sessionId: session.id, cwd: session.cwd, lastModified: 45, summary: "題名" },
    forkSession: async () => {
      throw new Error(error);
    },
  });
  await expect(
    sdk.cliHistory.fork(session, "/other", (id) => forkIds.push(id)),
  ).rejects.toBeInstanceOf(expected);
  expect(forkIds).toEqual([]);
});

function openParams(overrides: Partial<OpenParams> = {}): OpenParams {
  return {
    agent: "claude",
    apiProvider: "default",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
    ...overrides,
  };
}

function readOnlyQuery(
  onOptions: (options: Options) => void,
  options: { servers?: McpServerStatus[]; close?: () => void } = {},
) {
  return ({ options: queryOptions }: { options?: Options }) => {
    onOptions(queryOptions!);
    const messages = new AsyncQueue<unknown>();
    return {
      [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
      mcpServerStatus: async () => options.servers ?? [],
      interrupt: async () => {},
      stopTask: async () => {},
      supportedCommands: async () => [],
      initializationResult: async () => ({}),
      close: () => {
        options.close?.();
        messages.close();
      },
    };
  };
}

it("改善案の AI のセッションは読み取りと検索のツールだけを渡し、roots の外の読み取りと検索を断る", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "claude-readonly-")));
  try {
    const work = join(root, "work");
    const agents = join(work, "agents");
    const single = join(work, "single.md");
    const outside = join(root, "outside.md");
    mkdirSync(agents, { recursive: true });
    mkdirSync(join(work, "agents2"));
    writeFileSync(join(agents, "a.md"), "中\n");
    writeFileSync(join(work, "agents2", "b.md"), "境界\n");
    writeFileSync(single, "単一\n");
    writeFileSync(outside, "外\n");
    symlinkSync(outside, join(agents, "link.md"));
    let captured: Options | undefined;
    const settingsCalls: { cwd: string; settingSources?: unknown }[] = [];
    const sdk = new ClaudeAgentSdk({
      query: readOnlyQuery((options) => {
        captured = options;
      }),
      forkSession: async () => ({ sessionId: "unused" }),
      resolveSettings: async (options) => {
        settingsCalls.push(options);
        return { effective: { enabledPlugins: { "foo@bar": true } } };
      },
    });
    const session = sdk.open(
      openParams({
        cwd: work,
        readOnlyTools: { roots: [agents, single] },
        appendSystemPrompt: "追加",
        appTools: [
          {
            name: "x",
            description: "x",
            input: {},
            alwaysLoad: true,
            handler: async () => ({ text: "", isError: false }),
          },
        ],
        harness: { path: "/harness" },
      }),
    );
    expect((await session.initialized?.())?.isOk()).toBe(true);
    session.close();
    expect(settingsCalls).toEqual([{ cwd: work, settingSources: ["user"] }]);
    expect(captured).toMatchObject({
      cwd: work,
      tools: ["Read", "Grep", "Glob"],
      settingSources: ["user"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      strictMcpConfig: true,
      settings: {
        cleanupPeriodDays: 36500,
        disableAllHooks: true,
        enabledPlugins: { "timeline@claude-timeline": false, "foo@bar": false },
      },
    });
    expect(captured?.mcpServers).toBeUndefined();
    expect(captured?.plugins).toBeUndefined();
    expect(captured?.allowedTools).toBeUndefined();
    expect(captured?.model).toBeUndefined();
    expect(captured?.effort).toBeUndefined();
    const hook = captured?.hooks?.PreToolUse?.[0]?.hooks[0];
    if (!hook) throw new Error("PreToolUse が登録されていません。");
    const run = (toolName: string, toolInput: unknown) =>
      hook(
        {
          hook_event_name: "PreToolUse",
          session_id: "session",
          transcript_path: "/transcript",
          cwd: work,
          tool_name: toolName,
          tool_input: toolInput,
          tool_use_id: "tool",
        },
        "tool",
        { signal: new AbortController().signal },
      );
    const deny = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "読める範囲の外のファイルは読めません。",
      },
    };
    expect(await run("Read", { file_path: join(agents, "a.md") })).toEqual({});
    expect(await run("Read", { file_path: "agents/a.md" })).toEqual({});
    expect(await run("Read", { file_path: single })).toEqual({});
    expect(await run("Read", { file_path: outside })).toEqual(deny);
    expect(await run("Read", { file_path: join(agents, "link.md") })).toEqual(deny);
    expect(await run("Read", { file_path: join(work, "agents2", "b.md") })).toEqual(deny);
    expect(await run("Grep", { path: agents, pattern: "中" })).toEqual({});
    expect(await run("Grep", { pattern: "中" })).toEqual(deny);
    expect(await run("Grep", { path: agents, pattern: "../outside.md" })).toEqual(deny);
    expect(await run("Grep", { path: agents, pattern: "/etc/passwd" })).toEqual(deny);
    expect(await run("Glob", { path: agents, pattern: "*.md" })).toEqual({});
    expect(await run("Bash", { command: "ls" })).toEqual({});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("改善案の AI のセッションは MCP サーバーが残っていれば指示を送る前に閉じて失敗にする", async () => {
  let closed = false;
  const sdk = new ClaudeAgentSdk({
    query: readOnlyQuery(() => {}, {
      servers: [{ name: "mantle", status: "connected" }],
      close: () => {
        closed = true;
      },
    }),
    forkSession: async () => ({ sessionId: "unused" }),
    resolveSettings: async () => ({ effective: {} }),
  });
  const session = sdk.open(openParams({ cwd: "/work", readOnlyTools: { roots: ["/work"] } }));
  const result = await session.initialized?.();
  expect({ error: result?.isErr(), closed }).toEqual({ error: true, closed: true });
});

it("改善案の AI のセッションは、Ollama Cloud では選んだモデルと effort max を渡し、デフォルトではモデルと effort を渡さない", async () => {
  const seen: { options: Options; settingSources: unknown }[] = [];
  const resolvedSources: unknown[] = [];
  const sdk = new ClaudeAgentSdk(
    {
      query: (args) => {
        seen.push({
          options: args.options!,
          settingSources: undefined,
        });
        const messages = new AsyncQueue<unknown>();
        return {
          [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
          mcpServerStatus: async () => [],
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          initializationResult: async () => ({}),
          close: () => messages.close(),
        };
      },
      forkSession: async () => ({ sessionId: "unused" }),
      resolveSettings: async (options) => {
        resolvedSources.push(options.settingSources);
        return { effective: {} };
      },
    },
    undefined,
    undefined,
    undefined,
    {
      ollama: new OllamaCloud({ apiKey: () => "secret" }),
      environment: () => ({ PATH: "/usr/bin" }),
    },
  );
  const plain = sdk.open(openParams({ cwd: "/work", readOnlyTools: { roots: ["/work"] } }));
  await plain.initialized?.();
  plain.close();
  const cloud = sdk.open(
    openParams({
      cwd: "/work",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
      effort: "max",
      readOnlyTools: { roots: ["/work"] },
    }),
  );
  await cloud.initialized?.();
  cloud.close();
  expect(seen).toHaveLength(2);
  expect({
    model: seen[0]!.options.model,
    effort: seen[0]!.options.effort,
    settingSources: seen[0]!.options.settingSources,
  }).toEqual({
    model: undefined,
    effort: undefined,
    settingSources: ["user"],
  });
  expect(resolvedSources[0]).toEqual(["user"]);
  expect({
    model: seen[1]!.options.model,
    effort: seen[1]!.options.effort,
    settingSources: seen[1]!.options.settingSources,
  }).toEqual({
    model: "deepseek-v4.1-flash:1214",
    effort: "max",
    settingSources: [],
  });
  expect(resolvedSources[1]).toEqual([]);
});

it("Ollama Cloud とデフォルトの実行で接続先と認証の環境変数が混ざらず、子のモデルにも選んだモデルを渡し、Ollama Cloud の会話にだけ effort max を渡す", () => {
  const seen: Options[] = [];
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk(
    {
      query: (args) => {
        seen.push(args.options!);
        return {
          [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => messages.close(),
        };
      },
      forkSession: async () => ({ sessionId: "fork" }),
    },
    undefined,
    undefined,
    undefined,
    {
      ollama: new OllamaCloud({ apiKey: () => "ollama-secret" }),
      environment: () => ({
        PATH: "/usr/bin",
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        ANTHROPIC_AUTH_TOKEN: "anthropic-secret",
        CLAUDE_CODE_EFFORT_LEVEL: "low",
        OLLAMA_API_KEY: "ollama-secret",
      }),
    },
  );
  const plain = sdk.open(openParams({ apiProvider: "default", sessionId: "plain" }));
  const cloud = sdk.open(
    openParams({
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
      sessionId: "cloud",
    }),
  );
  plain.close();
  cloud.close();
  expect(seen).toHaveLength(2);
  expect(seen[0]?.env).toBeUndefined();
  expect(seen[0]?.effort).toBeUndefined();
  expect(seen[1]?.effort).toBe("max");
  expect(seen[1]?.env).toEqual({
    PATH: "/usr/bin",
    ANTHROPIC_BASE_URL: "https://ollama.com",
    ANTHROPIC_AUTH_TOKEN: "ollama-secret",
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4.1-flash:1214",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-v4.1-flash:1214",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-v4.1-flash:1214",
    CLAUDE_CODE_SUBAGENT_MODEL: "deepseek-v4.1-flash:1214",
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
  });
});

it.each([
  ["title", "medium"],
  ["lesson_extract", "max"],
  ["lesson_consolidate", "max"],
  ["improvement_group", "max"],
  ["improvement_edits", "max"],
  ["harness_diff", "max"],
  ["timeline_report", "max"],
  ["task_category", "max"],
] as const)(
  "Ollama Cloud の単発生成は purpose が %s のとき effort %s を渡す",
  async (purpose, effort) => {
    let captured: Options | undefined;
    const sdk = new ClaudeAgentSdk(
      {
        query: ({ options }) => {
          captured = options;
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                type: "assistant",
                message: {
                  id: "m",
                  model: "deepseek-v4.1-flash:1214",
                  content: [{ type: "text", text: "応答" }],
                },
              };
              yield {
                type: "result",
                subtype: "success",
                is_error: false,
                usage: { input_tokens: 1, output_tokens: 2 },
              };
            },
            interrupt: async () => {},
            stopTask: async () => {},
            supportedCommands: async () => [],
            close: () => {},
          };
        },
        forkSession: async () => ({ sessionId: "unused" }),
      },
      undefined,
      undefined,
      undefined,
      {
        ollama: new OllamaCloud({ apiKey: () => "secret" }),
        environment: () => ({ PATH: "/usr/bin", CLAUDE_CODE_EFFORT_LEVEL: "low" }),
      },
    );
    const result = await sdk.complete({
      selectedModel: "deepseek-v4.1-flash:1214",
      apiProvider: "ollama-cloud",
      agent: "claude",
      model: "small",
      purpose,
      prompt: "指示",
      system: "system",
      title: "題名",
    });
    expect(result.isOk()).toBe(true);
    expect(captured).toMatchObject({
      model: "deepseek-v4.1-flash:1214",
      effort,
      settingSources: [],
    });
    expect(captured?.env).not.toHaveProperty("CLAUDE_CODE_EFFORT_LEVEL");
  },
);

it("キーが無ければ Ollama Cloud の実行を開かず、デフォルトへ切り替えずに失敗する", async () => {
  let queries = 0;
  const sdk = new ClaudeAgentSdk({
    query: () => {
      queries++;
      throw new Error("起動しない");
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  const session = sdk.open(
    openParams({ apiProvider: "ollama-cloud", model: "deepseek-v4.1-flash:1214" }),
  );
  await expect(session.output[Symbol.asyncIterator]().next()).rejects.toThrow(/OLLAMA_API_KEY/);
  const result = await sdk.complete({
    selectedModel: "deepseek-v4.1-flash:1214",
    apiProvider: "ollama-cloud",
    agent: "claude",
    model: "small",
    purpose: "title",
    prompt: "題名",
    system: "system",
    title: "題名",
  });
  expect(queries).toBe(0);
  expect(result._unsafeUnwrapErr()).toMatchObject({
    message: expect.stringContaining("OLLAMA_API_KEY"),
  });
});

it("Ollama Cloud では Anthropic に問い合わせず、月枠とモデル一覧をそれぞれの取得先から読む", async () => {
  const key = { value: "secret" as string | null };
  const requests: unknown[] = [];
  const fetchMock: typeof fetch = async (url, options) => {
    if (url !== "https://ollama.com/api/tags") {
      requests.push({
        url,
        method: options?.method,
        redirect: options?.redirect,
        headers: options?.headers,
      });
      return Response.json({
        included: {
          allowance_usd: 100,
          balance_usd: 72.5,
          period: { from: "2026-11-15T09:30:00Z", until: "2026-12-15T09:30:00Z" },
        },
        purchased: { balance_usd: 25 },
      });
    }
    return Response.json({
      models: [
        { model: "deepseek-v4.1-flash:1214", capabilities: ["tools", "thinking"] },
        { model: "qwen3:cloud", capabilities: ["tools"] },
        { model: "no-tools", capabilities: ["thinking"] },
        { model: "bad id!", capabilities: ["tools"] },
      ],
    });
  };
  let usageQueried = 0;
  const sdk = new ClaudeAgentSdk(
    {
      query: () => ({
        [Symbol.asyncIterator]: () => new AsyncQueue<unknown>()[Symbol.asyncIterator](),
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
          usageQueried++;
          return { rate_limits_available: true, rate_limits: null } as never;
        },
        close: () => {},
      }),
      forkSession: async () => ({ sessionId: "fork" }),
    },
    undefined,
    undefined,
    undefined,
    {
      ollama: new OllamaCloud({
        apiKey: () => key.value,
        fetch: fetchMock,
        now: () => Date.parse("2026-12-01T00:00:00Z"),
      }),
      environment: () => ({ PATH: "/usr/bin" }),
    },
  );
  const session = sdk.open(
    openParams({ apiProvider: "ollama-cloud", model: "deepseek-v4.1-flash:1214" }),
  );
  expect((await session.usageWindows())._unsafeUnwrap()).toEqual({
    available: true,
    fiveHour: null,
    sevenDay: null,
    monthly: { percent: 27.5, resetsAt: Date.parse("2026-12-15T09:30:00Z") },
  });
  expect(requests).toEqual([
    {
      url: "https://ollama.com/api/balance",
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer secret" },
    },
  ]);
  expect(usageQueried).toBe(0);
  session.close();
  expect((await sdk.models("claude", "ollama-cloud"))._unsafeUnwrap()).toEqual({
    models: [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud",
      },
      {
        id: "qwen3:cloud",
        displayName: "qwen3:cloud",
        isDefault: false,
        apiProvider: "ollama-cloud",
      },
    ],
    apiProviders: [
      { id: "default", available: true },
      { id: "ollama-cloud", available: true },
      { id: "fireworks", available: false },
    ],
  });
  expect((await sdk.models("claude"))._unsafeUnwrap().apiProviders).toEqual([
    { id: "default", available: true },
    { id: "ollama-cloud", available: true },
    { id: "fireworks", available: false },
  ]);
  key.value = null;
  expect((await sdk.models("claude", "ollama-cloud"))._unsafeUnwrap()).toEqual({
    models: [],
    apiProviders: [
      { id: "default", available: true },
      { id: "ollama-cloud", available: false },
      { id: "fireworks", available: false },
    ],
  });
  const broken = new ClaudeAgentSdk(
    {
      query: () => {
        throw new Error("使わない");
      },
      forkSession: async () => ({ sessionId: "fork" }),
    },
    undefined,
    undefined,
    undefined,
    {
      ollama: new OllamaCloud({
        apiKey: () => "secret",
        fetch: (async () => new Response(null, { status: 500 })) as typeof fetch,
      }),
      environment: () => ({ PATH: "/usr/bin" }),
    },
  );
  expect((await broken.models("claude", "ollama-cloud"))._unsafeUnwrapErr()).toEqual({
    message: "Ollama Cloud のモデルの一覧を取得できませんでした。",
  });
});

it("Ollama Cloud のエラーは認証・モデル・時間切れ・ツール非対応・その他に分け、元の文を残さない", () => {
  expect(sanitizeOllamaError("401 unauthorized: invalid token sk-secret")).toBe(
    "Ollama Cloud の認証に失敗しました。ランナーの OLLAMA_API_KEY を確認してください。",
  );
  expect(sanitizeOllamaError("404 model not found")).toBe(
    "Ollama Cloud で選んだモデルを使えません。モデルを選び直してください。",
  );
  expect(sanitizeOllamaError("request timed out")).toBe(
    "Ollama Cloud の応答が時間切れになりました。もう一度試してください。",
  );
  expect(sanitizeOllamaError("tool calling failed")).toBe(
    "Ollama Cloud のモデルはこのツールに対応していません。別のモデルを選んでください。",
  );
  expect(sanitizeOllamaError("boom sk-secret")).toBe(
    "Ollama Cloud の実行に失敗しました。もう一度試してください。",
  );
});

it("サブエージェントの履歴は同じ発言 ID を 1 度だけ数え、応答が確定した発言だけトークンとモデルを返す", async () => {
  const calls: unknown[] = [];
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("使わない");
    },
    getSubagentMessages: async (sessionId, taskId, options) => {
      calls.push([sessionId, taskId, options]);
      return [
        {
          type: "assistant",
          message: {
            id: "msg1",
            model: "claude-sonnet-4-6",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 2 },
          },
        },
        {
          type: "assistant",
          message: {
            id: "msg1",
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            usage: {
              input_tokens: 10,
              output_tokens: 20,
              cache_creation_input_tokens: 3,
              cache_read_input_tokens: 4,
            },
          },
        },
        {
          type: "assistant",
          message: {
            id: "msg2",
            model: "claude-haiku-4-5",
            stop_reason: null,
            usage: { input_tokens: 5, output_tokens: 6 },
          },
        },
        { type: "user", message: { id: "u1" } },
        { type: "assistant", message: { model: "no-id" } },
      ] as never;
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  const result = await sdk.subagentHistory.read("session", "task", "/repo");
  expect(result._unsafeUnwrap()).toEqual([
    {
      messageId: "msg1",
      model: "claude-sonnet-4-6",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 4,
      },
    },
    { messageId: "msg2", model: "claude-haiku-4-5", usage: null },
  ]);
  expect(calls[0]).toEqual(["session", "task", { dir: "/repo" }]);
});

it("サブエージェントの履歴が読めないときは失敗を返す", async () => {
  const sdk = new ClaudeAgentSdk({
    query: () => {
      throw new Error("使わない");
    },
    getSubagentMessages: async () => {
      throw new Error("読めません");
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  expect((await sdk.subagentHistory.read("session", "task"))._unsafeUnwrapErr()).toEqual({
    message: "読めません",
  });
  const none = new ClaudeAgentSdk({
    query: () => {
      throw new Error("使わない");
    },
    forkSession: async () => ({ sessionId: "fork" }),
  });
  expect((await none.subagentHistory.read("session", "task"))._unsafeUnwrapErr()).toEqual({
    message: "Claude Code の履歴を取得できませんでした。",
  });
});

it("番の終了をモデル情報で待たせず、次の実行で別タグの遅い応答を使わない", async () => {
  const responses = new Map<string, (response: Response) => void>();
  const cloud = new OllamaCloud({
    apiKey: () => "example",
    fetch: async (_, init) => {
      if (typeof init?.body !== "string") throw new Error("モデル ID がありません");
      const { model } = z.object({ model: z.string() }).parse(JSON.parse(init.body));
      return new Promise<Response>((resolve) => responses.set(model, resolve));
    },
  });
  const session = (model: string) => {
    const output = new AsyncQueue<unknown>();
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
          stopTask: async () => {},
          interrupt: async () => {},
          supportedCommands: async () => [],
          close: () => output.close(),
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      { ollama: cloud, environment: () => ({}) },
    );
    const opened = sdk.open(openParams({ apiProvider: "ollama-cloud", model }));
    const iter = opened.output[Symbol.asyncIterator]();
    output.push({
      type: "stream_event",
      event: { type: "message_start", message: { model, id: "msg" } },
    });
    const end = async () => {
      output.push({
        type: "stream_event",
        event: { type: "message_delta", usage: { input_tokens: 10 } },
      });
      output.push({
        type: "result",
        subtype: "success",
        modelUsage: { [model]: { contextWindow: 1000 } },
      });
      for (;;) {
        const result = await iter.next();
        if (result.done) throw new Error("番の終わりがない");
        if (result.value.kind === "turn_end") return result.value.contextWindows;
      }
    };
    return { opened, started: iter.next(), end };
  };
  const info = (limit: number) =>
    Response.json({ model_info: { "general.architecture": "demo", "demo.context_length": limit } });
  const first = session("m:1");
  await first.started;
  const unknown = await first.end();
  first.opened.close();
  const second = session("m:2");
  await second.started;
  responses.get("m:2")?.(info(200));
  responses.get("m:1")?.(info(500));
  await new Promise((resolve) => setImmediate(resolve));
  const next = await second.end();
  second.opened.close();
  expect({ unknown, next }).toEqual({ unknown: {}, next: { "m:2": 200 } });
});

it("バックグラウンドのタスクを 1 件止める操作は stopTask を呼び、interrupt は呼ばず、失敗は Result で返す", async () => {
  const actions: string[] = [];
  const messages = new AsyncQueue<unknown>();
  let fail = false;
  const sdk = new ClaudeAgentSdk({
    query: () => ({
      [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
      interrupt: () => {
        actions.push("interrupt");
        return Promise.resolve();
      },
      stopTask: (id) => {
        actions.push(`stop:${id}`);
        return fail ? Promise.reject(new Error("止められません")) : Promise.resolve();
      },
      supportedCommands: () => Promise.resolve([]),
      close: () => messages.close(),
    }),
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  try {
    expect((await session.stopBackgroundTask?.("watch"))?.isOk()).toBe(true);
    fail = true;
    expect((await session.stopBackgroundTask?.("watch"))?._unsafeUnwrapErr()).toEqual({
      message: "止められません",
    });
    expect(actions).toEqual(["stop:watch", "stop:watch"]);
  } finally {
    session.close();
  }
});

it.each([
  {
    name: "実行時の getTaskOutput が末尾と全体のバイト数と切り詰めを返す",
    method: () => Promise.resolve({ output: "末尾", total_bytes: 12, truncated: true }),
    expected: { output: "末尾", totalBytes: 12, truncated: true },
  },
  {
    name: "getTaskOutput が無い",
    method: undefined,
    expected: { message: "コマンドの出力を読むメソッドがありません。" },
  },
  {
    name: "getTaskOutput の戻り値の形が違う",
    method: () => Promise.resolve({ output: "末尾" }),
    expected: { message: "コマンドの出力の形を確認できませんでした。" },
  },
  {
    name: "getTaskOutput が断る",
    method: () => Promise.reject(new Error("読めません")),
    expected: { message: "読めません" },
  },
])("コマンドの出力を読む操作は $name とき、$expected を返す", async ({ method, expected }) => {
  const messages = new AsyncQueue<unknown>();
  const sdk = new ClaudeAgentSdk({
    query: () => ({
      [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
      interrupt: () => Promise.resolve(),
      stopTask: () => Promise.resolve(),
      ...(method ? { getTaskOutput: method } : {}),
      supportedCommands: () => Promise.resolve([]),
      close: () => messages.close(),
    }),
    forkSession: () => Promise.resolve({ sessionId: "fork" }),
  });
  const session = sdk.open({
    apiProvider: null,
    agent: "claude",
    sessionId: "session",
    resume: false,
    cwd: "/repo",
    model: null,
    permissionMode: "bypassPermissions",
    appendSystemPrompt: "",
    appTools: [],
    context: { conversationId: "c", projectId: "p" },
    onQuestion: () => Promise.resolve({}),
    onPermission: () => Promise.resolve({ behavior: "allow" }),
  });
  try {
    const result = await session.taskOutput?.("watch");
    expect(result?.isOk() ? result.value : result?._unsafeUnwrapErr()).toEqual(expected);
  } finally {
    session.close();
  }
});

describe("Fireworks", () => {
  const model = "deepseek-v4p1-flash-1214-ultrafast";
  const idleQuery = (seen: Options[], extra: Partial<QueryLike> = {}) => {
    const messages = new AsyncQueue<unknown>();
    return {
      query: ({ options }: { options?: Options }) => {
        seen.push(options!);
        return {
          [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => messages.close(),
          ...extra,
        };
      },
      forkSession: async () => ({ sessionId: "fork" }),
    } as SdkApi;
  };

  it("（US-097）Fireworks の会話では、Fireworks の接続先とキー、ツール検索の有効化、選んだモデル、effort max を渡し、デフォルトや Ollama Cloud の会話と接続先も認証情報も混ざらない", () => {
    const seen: Options[] = [];
    const sdk = new ClaudeAgentSdk(idleQuery(seen), undefined, undefined, undefined, {
      ollama: new OllamaCloud({ apiKey: () => "ollama-secret" }),
      fireworks: new Fireworks({ apiKey: () => "fw-secret" }),
      environment: () => ({
        PATH: "/usr/bin",
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        ANTHROPIC_AUTH_TOKEN: "anthropic-secret",
        CLAUDE_CODE_EFFORT_LEVEL: "low",
        OLLAMA_API_KEY: "ollama-secret",
        FIREWORKS_API_KEY: "fw-secret",
      }),
    });
    const sessions = [
      sdk.open(openParams({ apiProvider: "default", sessionId: "plain" })),
      sdk.open(
        openParams({
          apiProvider: "ollama-cloud",
          model: "deepseek-v4.1-flash:1214",
          sessionId: "ollama",
        }),
      ),
      sdk.open(openParams({ apiProvider: "fireworks", model, sessionId: "fireworks" })),
    ];
    for (const session of sessions) session.close();
    expect(seen).toHaveLength(3);
    expect(seen[0]?.env).toBeUndefined();
    expect(seen[1]?.env).toMatchObject({
      ANTHROPIC_BASE_URL: "https://ollama.com",
      ANTHROPIC_AUTH_TOKEN: "ollama-secret",
    });
    expect(seen[1]?.env).not.toHaveProperty("FIREWORKS_API_KEY");
    expect(seen[1]?.env).not.toHaveProperty("ENABLE_TOOL_SEARCH");
    expect(seen[2]).toMatchObject({ model, effort: "max" });
    expect(seen[2]?.env).toEqual({
      PATH: "/usr/bin",
      ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
      ANTHROPIC_AUTH_TOKEN: "fw-secret",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
      ENABLE_TOOL_SEARCH: "true",
    });
  });

  it.each([["title", "medium"]] as const)(
    "（US-097）Fireworks の単発生成は Ollama Cloud と同じく、purpose が %s のとき effort %s と選んだモデルを渡し、設定を読まない",
    async (purpose, effort) => {
      let captured: Options | undefined;
      const sdk = new ClaudeAgentSdk(
        {
          query: ({ options }) => {
            captured = options;
            return {
              async *[Symbol.asyncIterator]() {
                yield {
                  type: "assistant",
                  message: { id: "m", model, content: [{ type: "text", text: "応答" }] },
                };
                yield {
                  type: "result",
                  subtype: "success",
                  is_error: false,
                  usage: { input_tokens: 1, output_tokens: 2 },
                };
              },
              interrupt: async () => {},
              stopTask: async () => {},
              supportedCommands: async () => [],
              close: () => {},
            };
          },
          forkSession: async () => ({ sessionId: "unused" }),
        },
        undefined,
        undefined,
        undefined,
        {
          fireworks: new Fireworks({ apiKey: () => "fw-secret" }),
          environment: () => ({ PATH: "/usr/bin", CLAUDE_CODE_EFFORT_LEVEL: "low" }),
        },
      );
      const result = await sdk.complete({
        selectedModel: model,
        apiProvider: "fireworks",
        agent: "claude",
        model: "small",
        purpose,
        prompt: "指示",
        system: "system",
        title: "題名",
      });
      expect(result._unsafeUnwrap().model).toBe(model);
      expect(captured).toMatchObject({ model, effort, settingSources: [] });
      expect(captured?.env).toMatchObject({
        ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
        ANTHROPIC_AUTH_TOKEN: "fw-secret",
      });
      expect(captured?.env).not.toHaveProperty("CLAUDE_CODE_EFFORT_LEVEL");
    },
  );

  it("（US-097）キーが無ければ Fireworks の実行を開かず、ほかの接続先に送らずに Fireworks のキーの案内で失敗する", async () => {
    let queries = 0;
    const sdk = new ClaudeAgentSdk(
      {
        query: () => {
          queries++;
          throw new Error("起動しない");
        },
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      {
        ollama: new OllamaCloud({ apiKey: () => "ollama-secret" }),
        fireworks: new Fireworks({ apiKey: () => null }),
      },
    );
    const keyMissing =
      "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。";
    const session = sdk.open(openParams({ apiProvider: "fireworks", model }));
    await expect(session.output[Symbol.asyncIterator]().next()).rejects.toThrow(keyMissing);
    const result = await sdk.complete({
      selectedModel: model,
      apiProvider: "fireworks",
      agent: "claude",
      model: "small",
      purpose: "title",
      prompt: "題名",
      system: "system",
      title: "題名",
    });
    expect(queries).toBe(0);
    expect(result._unsafeUnwrapErr()).toMatchObject({ message: keyMissing });
  });

  it("（US-097）モデルの一覧は外部に問い合わせず固定の 1 件を返し、キーが無ければ候補を空にして利用不可を返す", async () => {
    const key = { value: "fw-secret" as string | null };
    const sdk = new ClaudeAgentSdk(idleQuery([]), undefined, undefined, undefined, {
      ollama: new OllamaCloud({
        apiKey: () => null,
        fetch: (async () => {
          throw new Error("問い合わせない");
        }) as typeof fetch,
      }),
      fireworks: new Fireworks({ apiKey: () => key.value }),
    });
    expect((await sdk.models("claude", "fireworks"))._unsafeUnwrap()).toEqual({
      models: [
        {
          id: model,
          displayName: `${model} (既定)`,
          isDefault: true,
          apiProvider: "fireworks",
        },
      ],
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: false },
        { id: "fireworks", available: true },
      ],
    });
    key.value = "";
    expect((await sdk.models("claude", "fireworks"))._unsafeUnwrap()).toEqual({
      models: [],
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: false },
        { id: "fireworks", available: false },
      ],
    });
  });

  it("（US-083）Fireworks の会話では、Nexus のプランの利用枠を問い合わせて返し、SDK の利用量の問い合わせと利用枠のイベントを使わず、上限は応答のモデルの Claude Code の値だけを使い、モデルの表示名は実行中のモデル ID にする", async () => {
    const output = new AsyncQueue<unknown>();
    let usageQueried = 0;
    const responses = [
      () =>
        new Response(null, {
          status: 200,
          headers: {
            "x-fireworks-account-id": "acct",
            "x-fireworks-developer-email": "dev@example.com",
          },
        }),
      () => Response.json({ users: [{ name: "accounts/acct/users/u1" }] }),
      () =>
        Response.json({
          rollingWindow: { usedPercent: 2.9637631725, endTime: "2026-12-25T18:07:44Z" },
          monthly: { usedPercent: 43.505420118, endTime: "2027-01-21T00:00:00Z" },
        }),
    ];
    let fetches = 0;
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          supportedModels: async () => [],
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
            usageQueried++;
            return { rate_limits_available: true, rate_limits: null } as never;
          },
          close: () => output.close(),
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      {
        ollama: new OllamaCloud({
          apiKey: () => "ollama-secret",
          fetch: (async () => {
            throw new Error("問い合わせない");
          }) as typeof fetch,
        }),
        fireworks: new Fireworks({
          apiKey: () => "fw-secret",
          fetch: (async () => responses[fetches++]!()) as typeof fetch,
        }),
        environment: () => ({}),
      },
    );
    const session = sdk.open(openParams({ apiProvider: "fireworks", model }));
    expect((await session.usageWindows())._unsafeUnwrap()).toEqual({
      available: true,
      fiveHour: {
        percent: 2.9637631725,
        resetsAt: Date.parse("2026-12-25T18:07:44Z"),
      },
      sevenDay: null,
      monthly: {
        percent: 43.505420118,
        resetsAt: Date.parse("2027-01-21T00:00:00Z"),
      },
    });
    expect({ usageQueried, fetches }).toEqual({ usageQueried: 0, fetches: 3 });
    output.push({ type: "system", subtype: "init", model, session_id: "s", tools: [] });
    output.push({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
    output.push({
      type: "stream_event",
      event: { type: "message_start", message: { model, id: "msg" } },
    });
    output.push({
      type: "stream_event",
      event: { type: "message_delta", usage: { input_tokens: 10 } },
    });
    output.push({
      type: "result",
      subtype: "success",
      modelUsage: { [model]: { contextWindow: 1_000_000 } },
    });
    output.close();
    const kinds: string[] = [];
    let contextWindows: unknown;
    let modelDisplayName: unknown;
    for await (const value of session.output) {
      kinds.push(value.kind);
      if (value.kind === "turn_end") contextWindows = value.contextWindows;
      if (value.kind === "init") modelDisplayName = value.modelDisplayName;
    }
    expect(kinds).not.toContain("rate_limit");
    expect(kinds).toContain("context_usage");
    expect(contextWindows).toEqual({ [model]: 1_000_000 });
    expect(modelDisplayName).toBe(model);
  });

  it("（US-097）Fireworks の実行の失敗は、認証・モデル名・時間切れ・ツール非対応・そのほかを区別した Fireworks の文で返し、キーや上流の応答本文を含まない", () => {
    expect(sanitizeFireworksError("401 unauthorized: invalid token fw-secret")).toBe(
      "Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。",
    );
    expect(sanitizeFireworksError("404 model not found")).toBe(
      "Fireworks のモデル deepseek-v4p1-flash-1214-ultrafast を使えません。別の API プロバイダーを選んでください。",
    );
    expect(sanitizeFireworksError("request timed out")).toBe(
      "Fireworks の応答が時間切れになりました。もう一度試してください。",
    );
    expect(sanitizeFireworksError("tool calling failed")).toBe(
      "Fireworks のモデルはこのツールに対応していません。別の API プロバイダーを選んでください。",
    );
    expect(sanitizeFireworksError('boom fw-secret {"error":"upstream"}')).toBe(
      "Fireworks の実行に失敗しました。もう一度試してください。",
    );
  });

  it("（US-097）Fireworks の会話の応答の失敗と番の終わりの失敗の詳細は、Fireworks の文に置き換え、キーや上流の本文を残さない", async () => {
    const output = new AsyncQueue<unknown>();
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => output.close(),
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      { fireworks: new Fireworks({ apiKey: () => "fw-secret" }), environment: () => ({}) },
    );
    const session = sdk.open(openParams({ apiProvider: "fireworks", model }));
    output.push({
      type: "assistant",
      error: "401 unauthorized fw-secret",
      message: { id: "m", model, content: [] },
    });
    output.push({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ['401 {"error":"invalid api key fw-secret"}'],
    });
    output.close();
    const failures: unknown[] = [];
    for await (const value of session.output) {
      if (value.kind === "assistant_error") failures.push({ error: value.error });
      if (value.kind === "turn_end") failures.push({ errorDetail: value.errorDetail });
    }
    const auth =
      "Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。";
    expect(failures).toEqual([{ error: auth }, { errorDetail: auth }]);
  });

  it("（US-097）Fireworks の会話では、Claude Code が作る API エラーの合成メッセージを流さず、Fireworks の文のエラーとして扱う", async () => {
    const output = new AsyncQueue<unknown>();
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => output.close(),
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      { fireworks: new Fireworks({ apiKey: () => "fw-secret" }), environment: () => ({}) },
    );
    const session = sdk.open(openParams({ apiProvider: "fireworks", model }));
    output.push({
      type: "assistant",
      error: "unknown",
      is_api_error_message: true,
      message: {
        id: "m",
        model: "<synthetic>",
        content: [{ type: "text", text: "API Error: 401 unauthorized fw-secret" }],
      },
    });
    output.push({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "API Error: 401 unauthorized fw-secret",
      terminal_reason: "api_error",
      api_error_status: 401,
    });
    output.close();
    const texts: string[] = [];
    const errors: string[] = [];
    let detail: string | undefined;
    for await (const value of session.output) {
      if (value.kind === "assistant_text") texts.push(value.text);
      if (value.kind === "assistant_error") errors.push(value.error);
      if (value.kind === "turn_end") detail = value.errorDetail;
    }
    const auth =
      "Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。";
    expect(texts).toEqual([]);
    expect(errors.at(-1)).toBe(auth);
    expect(detail).toBe(auth);
    expect(JSON.stringify({ texts, errors, detail })).not.toContain("fw-secret");
  });

  it("（US-097）Fireworks の単発生成の失敗は Fireworks の文で返し、上流の本文を残さない", async () => {
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              type: "result",
              subtype: "error_during_execution",
              is_error: true,
              errors: ['401 {"error":"invalid api key fw-secret"}'],
            };
          },
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => {},
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      { fireworks: new Fireworks({ apiKey: () => "fw-secret" }), environment: () => ({}) },
    );
    const result = await sdk.complete({
      selectedModel: model,
      apiProvider: "fireworks",
      agent: "claude",
      model: "small",
      purpose: "title",
      prompt: "題名",
      system: "system",
      title: "題名",
    });
    expect(result._unsafeUnwrapErr().message).toBe(
      "Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。",
    );
  });

  it("（US-097）Fireworks の会話の失敗は Fireworks の文に置き換え、元の文を残さない", async () => {
    const sdk = new ClaudeAgentSdk(
      {
        query: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(new Error("401 unauthorized fw-secret")),
          }),
          interrupt: async () => {},
          stopTask: async () => {},
          supportedCommands: async () => [],
          close: () => {},
        }),
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      { fireworks: new Fireworks({ apiKey: () => "fw-secret" }), environment: () => ({}) },
    );
    const session = sdk.open(openParams({ apiProvider: "fireworks", model }));
    await expect(session.output[Symbol.asyncIterator]().next()).rejects.toThrow(
      /^Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。$/,
    );
  });
});

it("スキルの一覧を取る呼び出しも、Ollama Cloud と Fireworks では接続先と認証とモデルをその子にだけ渡し、キーが無ければ子を起動しない", async () => {
  const seen: Options[] = [];
  const make = (fireworksKey: string | null) =>
    new ClaudeAgentSdk(
      {
        query: ({ options }) => {
          seen.push(options!);
          return {
            [Symbol.asyncIterator]: () => new AsyncQueue<unknown>()[Symbol.asyncIterator](),
            interrupt: async () => {},
            stopTask: async () => {},
            supportedCommands: async () => [],
            close: () => {},
          };
        },
        forkSession: async () => ({ sessionId: "fork" }),
      },
      undefined,
      undefined,
      undefined,
      {
        ollama: new OllamaCloud({ apiKey: () => "ollama-secret" }),
        fireworks: new Fireworks({ apiKey: () => fireworksKey }),
        environment: () => ({ PATH: "/usr/bin" }),
      },
    );
  const sdk = make("fw-secret");
  const base = { cwd: "/repo", agent: "claude" as const };
  expect((await sdk.commands({ ...base, apiProvider: "default", model: null })).isOk()).toBe(true);
  expect(
    (
      await sdk.commands({
        ...base,
        apiProvider: "ollama-cloud",
        model: "deepseek-v4.1-flash:1214",
      })
    ).isOk(),
  ).toBe(true);
  expect(
    (
      await sdk.commands({
        ...base,
        apiProvider: "fireworks",
        model: "deepseek-v4p1-flash-1214-ultrafast",
      })
    ).isOk(),
  ).toBe(true);
  expect(seen.map((options) => [options.env?.ANTHROPIC_BASE_URL, options.model])).toEqual([
    [undefined, undefined],
    ["https://ollama.com", "deepseek-v4.1-flash:1214"],
    ["https://api.fireworks.ai/inference", "deepseek-v4p1-flash-1214-ultrafast"],
  ]);
  expect(seen[2]?.env?.ANTHROPIC_AUTH_TOKEN).toBe("fw-secret");
  const missing = await make(null).commands({
    ...base,
    apiProvider: "fireworks",
    model: "deepseek-v4p1-flash-1214-ultrafast",
  });
  expect(missing._unsafeUnwrapErr().message).toBe(
    "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
  );
  expect(seen).toHaveLength(3);
});
