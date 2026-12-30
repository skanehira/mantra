import {
  apiProviderKeyMissingMessage,
  apiProviderNames,
  claudeModelList,
  fireworksDefaultModel,
  isCloudApiProvider,
  type Agent,
  type AgentModels,
  type ApiProvider,
  type CloudApiProvider,
} from "../../../../shared/agent";
import type { Result } from "neverthrow";
import { ollamaCloudEnvironment } from "../../../../shared/env";
import { contextWindow } from "../usecase/status-line";
import { OllamaCloud } from "./ollama-cloud";
import { Fireworks } from "./fireworks";
import type { SubagentHistory, SavedSubagentMessage } from "../../../../shared/agent-port";
import {
  query,
  forkSession,
  getSessionInfo,
  getSessionMessages,
  getSubagentMessages,
  listSessions,
  createSdkMcpServer,
  resolveSettings,
  tool,
  type HookCallback,
  type HookJSONOutput,
  type McpServerStatus,
  type McpSdkServerConfigWithInstance,
  type ModelInfo,
  type Options,
  type SDKControlGetUsageResponse,
  type SDKUserMessage,
  type SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { z } from "zod";
import { err, ok } from "neverthrow";
import { AsyncQueue } from "../../../../shared/async-queue";
import type {
  AgentError,
  AgentOutput,
  AgentPort,
  AgentSession,
  Command,
  OpenParams,
  CompleteParams,
  Completion,
  UsageWindowAnswer,
} from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { classifyStop, type RateLimit } from "../../../../shared/conversation/stop-reason";
import { systemClock } from "./system-clock";
import { createTurnUsageTracker, mapSdkMessage, sdkResultDetails } from "./sdk-message-mapping";
import type { CliMessage } from "../../../../shared/conversation/cli-session";
import {
  CliForkOutcomeUnknown,
  CliHistoryNotFound,
  type CliHistoryPort,
} from "../usecase/cli-history-port";
import { isTimelineTool } from "./timeline-tools";
import { historyInstructions } from "../domain/history-instructions";
import { historyToolSchema } from "./history-tools";
import { scheduleSubagentRefusal, scheduleToolNames } from "../../../../shared/schedule/task";
import {
  improvementSubagentRefusal,
  improvementToolNames,
} from "../../../../shared/improvements/tools";

export interface QueryLike extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>;
  stopTask(id: string): Promise<void>;
  getTaskOutput?(id: string): Promise<unknown>;
  supportedCommands(): Promise<SlashCommand[]>;
  initializationResult?(): Promise<unknown>;
  mcpServerStatus?(): Promise<McpServerStatus[]>;
  supportedModels?(): Promise<ModelInfo[]>;
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(opts?: {
    skipBehaviors?: boolean;
  }): Promise<SDKControlGetUsageResponse>;
  close(): void;
}
export type SdkApi = {
  query(params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }): QueryLike;
  forkSession(id: string, options?: { dir: string }): Promise<{ sessionId: string }>;
  getSessionInfo?: typeof getSessionInfo;
  getSessionMessages?: typeof getSessionMessages;
  getSubagentMessages?: typeof getSubagentMessages;
  listSessions?: typeof listSessions;
  resolveSettings?(options: { cwd: string; settingSources?: Options["settingSources"] }): Promise<{
    effective: { alwaysThinkingEnabled?: boolean; enabledPlugins?: Record<string, unknown> };
  }>;
};
export type AgentWarning = (
  context: { conversationId: string },
  message: string,
  error: unknown,
) => void;
type RateLimitWindow = { utilization: number | null; resets_at: string | null } | null | undefined;
const completionFrame = z.object({ type: z.string(), parent_tool_use_id: z.unknown().optional() });
const completionAssistant = z.object({
  error: z.string().min(1).optional(),
  message: z
    .object({
      id: z.string().optional(),
      model: z.string().optional(),
      stop_reason: z.unknown().optional(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
    })
    .nullable()
    .catch(null),
});
const unreadableReply = {
  kind: "execution",
  message: "Claude の応答を読めませんでした。",
} as const;
const finishReasonOf = (stopReason: string | null) =>
  stopReason === "stop" || stopReason === "end_turn" || stopReason === "stop_sequence"
    ? ("stop" as const)
    : stopReason === "max_tokens"
      ? ("length" as const)
      : null;
const commandsTimeoutMs = 30_000;
const timelineStartupTimeoutMs = 10_000;
const builtInPlanTools = ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"];
const taskOutputResponseSchema = z.object({
  output: z.string(),
  total_bytes: z.number(),
  truncated: z.boolean(),
});
const pluginPresent = (server: McpServerStatus) =>
  server.status !== "disabled" &&
  (server.name === "plugin:timeline:timeline" ||
    (server.name === "timeline" && server.source === "plugin"));
const toolUnavailableNote =
  "この呼び出しではツールを使えない。ファイルの読み書きやコマンドの実行を試さず、渡された資料だけから答える";
const readableOutsideReason = "読める範囲の外のファイルは読めません。";
const readOnlyDeny = (): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: readableOutsideReason,
  },
});
const insideRoots = (target: string, roots: readonly string[]) =>
  roots.some(
    (root) => target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`),
  );
async function realPath(path: string, cwd: string) {
  try {
    return await realpath(isAbsolute(path) ? path : resolve(cwd, path));
  } catch {
    return null;
  }
}
function readOnlyPathHook(roots: readonly string[], cwd: string): HookCallback {
  return async (event) => {
    if (event.hook_event_name !== "PreToolUse") return {};
    const name = event.tool_name;
    if (name !== "Read" && name !== "Grep" && name !== "Glob") return {};
    const input = event.tool_input;
    if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
    const fields = input as Record<string, unknown>;
    const canonical = await Promise.all(
      roots.map(async (root) => (await realPath(root, cwd)) ?? resolve(cwd, root)),
    );
    if (name === "Read") {
      if (typeof fields.file_path !== "string") return {};
      const target = await realPath(fields.file_path, cwd);
      return target !== null && insideRoots(target, canonical) ? {} : readOnlyDeny();
    }
    if (fields.path !== undefined && typeof fields.path !== "string") return readOnlyDeny();
    const base = typeof fields.path === "string" ? fields.path : cwd;
    const target = await realPath(base, cwd);
    if (target === null || !insideRoots(target, canonical)) return readOnlyDeny();
    if (typeof fields.pattern === "string") {
      const pattern = fields.pattern;
      if (isAbsolute(pattern) || pattern.includes("..")) return readOnlyDeny();
    }
    return {};
  };
}
const subagentToolRefusals = new Map<string, string>([
  ...scheduleToolNames.map((name) => [`mcp__mantra__${name}`, scheduleSubagentRefusal] as const),
  ...improvementToolNames.map(
    (name) => [`mcp__mantra__${name}`, improvementSubagentRefusal] as const,
  ),
]);
const subagentToolRefusalHook: HookCallback = async (event) => {
  if (event.hook_event_name !== "PreToolUse") return {};
  if (event.agent_id === undefined) return {};
  const reason = subagentToolRefusals.get(event.tool_name);
  if (reason === undefined) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  } satisfies HookJSONOutput;
};
const forceBackgroundHook: HookCallback = async (event) => {
  if (event.hook_event_name !== "PreToolUse") return {};
  if (event.tool_name !== "Agent" && event.tool_name !== "Task") return {};
  const input = event.tool_input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
  const fields = input as Record<string, unknown>;
  if (fields.isolation === "remote" || fields.run_in_background === true) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      updatedInput: { ...fields, run_in_background: true },
    },
  } satisfies HookJSONOutput;
};

const usageTimeoutMs = 10_000;
const usageWindow = (window: RateLimitWindow): UsageWindowAnswer => {
  if (!window) return null;
  const resetsAt = window.resets_at === null ? NaN : Date.parse(window.resets_at);
  return { percent: window.utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt };
};
const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;
const harnessPlugins = (harness: OpenParams["harness"]) =>
  harness ? [{ type: "local" as const, path: harness.path }] : null;
const toCommands = (listed: SlashCommand[]): Command[] =>
  listed.map(({ name, description }) => ({ name, description }));
const questions = z.array(
  z.object({
    question: z.string(),
    header: z.string(),
    options: z.array(
      z.object({
        label: z.string(),
        description: z.string(),
        recommended: z.boolean().optional(),
      }),
    ),
    multiSelect: z.boolean().default(false),
  }),
);

function validateHistoryCalls({ instance }: McpSdkServerConfigWithInstance) {
  const connect = instance.connect.bind(instance);
  instance.connect = async (transport) => {
    await connect(transport);
    const receive = transport.onmessage!;
    transport.onmessage = (message, extra) => {
      if (!("method" in message) || message.method !== "tools/call" || !("id" in message))
        return receive(message, extra);
      const params = message.params;
      const schema = typeof params?.name === "string" && historyToolSchema(params.name);
      if (!schema) return receive(message, extra);
      const parsed = schema.safeParse(params.arguments === undefined ? {} : params.arguments);
      if (parsed.success)
        return receive({ ...message, params: { ...params, arguments: parsed.data } }, extra);
      const text = parsed.error.issues[0]!.message;
      const result = { isError: true, content: [{ type: "text", text }] };
      void transport
        .send({ jsonrpc: "2.0", id: message.id, result })
        .catch((error) => transport.onerror?.(error));
    };
  };
}

const subagentHistoryEntry = z.looseObject({
  type: z.string(),
  parent_tool_use_id: z.string().nullable().optional(),
  message: z
    .looseObject({
      id: z.string().optional(),
      model: z.string().optional(),
      stop_reason: z.string().nullable().optional(),
      usage: z
        .looseObject({
          input_tokens: z.number().optional(),
          output_tokens: z.number().optional(),
          cache_creation_input_tokens: z.number().nullable().optional(),
          cache_read_input_tokens: z.number().nullable().optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
});
const cliPageSize = 100;
const historyMessage = z.object({ content: z.union([z.string(), z.array(z.unknown())]) });
const historyText = z.object({ type: z.literal("text"), text: z.string() });
const internalUserText =
  /^<(?:local-command-(?:stdout|stderr|caveat)|command-name|command-message|command-args|system-reminder|task-notification|teammate-message)(?:>|\s)/;

export function sanitizeOllamaError(message: string): string {
  if (/401|403|unauthor|forbidden|auth|api key|invalid token/i.test(message))
    return "Ollama Cloud の認証に失敗しました。ランナーの OLLAMA_API_KEY を確認してください。";
  if (/404|not found|no such model|unknown model|does not exist/i.test(message))
    return "Ollama Cloud で選んだモデルを使えません。モデルを選び直してください。";
  if (/timeout|timed out|deadline|abort/i.test(message))
    return "Ollama Cloud の応答が時間切れになりました。もう一度試してください。";
  if (/tool|function call/i.test(message))
    return "Ollama Cloud のモデルはこのツールに対応していません。別のモデルを選んでください。";
  return "Ollama Cloud の実行に失敗しました。もう一度試してください。";
}

export function sanitizeFireworksError(message: string): string {
  if (/401|403|unauthor|forbidden|auth|api key|invalid token/i.test(message))
    return "Fireworks の認証に失敗しました。ランナーの FIREWORKS_API_KEY を確認してください。";
  if (/404|not found|no such model|unknown model|does not exist/i.test(message))
    return `Fireworks のモデル ${fireworksDefaultModel} を使えません。別の API プロバイダーを選んでください。`;
  if (/timeout|timed out|deadline|abort/i.test(message))
    return "Fireworks の応答が時間切れになりました。もう一度試してください。";
  if (/tool|function call/i.test(message))
    return "Fireworks のモデルはこのツールに対応していません。別の API プロバイダーを選んでください。";
  return "Fireworks の実行に失敗しました。もう一度試してください。";
}

const sanitizeCloudError: Record<CloudApiProvider, (message: string) => string> = {
  "ollama-cloud": sanitizeOllamaError,
  fireworks: sanitizeFireworksError,
};

function sanitizeCloudOutput(output: AgentOutput, sanitize: (message: string) => string) {
  if (output.kind === "assistant_error")
    return { ...output, error: sanitize(output.error), errorDetail: undefined };
  if (output.kind === "turn_end" && output.errorDetail)
    return { ...output, errorDetail: sanitize(output.errorDetail) };
  return output;
}

export class ClaudeAgentSdk implements AgentPort {
  private sdk: SdkApi;
  private spawnProcess: Options["spawnClaudeCodeProcess"];
  private clock: Clock;
  private warn: AgentWarning;
  private ollama: OllamaCloud;
  private fireworks: Fireworks;
  private environment: () => Record<string, string | undefined>;
  constructor(
    sdk: SdkApi = {
      query,
      forkSession,
      resolveSettings,
      getSessionInfo,
      getSessionMessages,
      getSubagentMessages,
      listSessions,
    },
    spawnProcess?: Options["spawnClaudeCodeProcess"],
    clock: Clock = systemClock,
    warn: AgentWarning = () => {},
    options: {
      ollama?: OllamaCloud;
      fireworks?: Fireworks;
      environment?: () => Record<string, string | undefined>;
    } = {},
  ) {
    this.sdk = sdk;
    this.spawnProcess = spawnProcess;
    this.clock = clock;
    this.warn = warn;
    this.ollama = options.ollama ?? new OllamaCloud({ apiKey: () => null });
    this.fireworks = options.fireworks ?? new Fireworks({ apiKey: () => null, clock });
    this.environment = options.environment ?? (() => process.env);
  }
  private cloudEnv(
    provider: CloudApiProvider,
    model: string,
  ): Record<string, string | undefined> | null {
    if (provider === "fireworks") return this.fireworks.environment(this.environment(), model);
    const key = this.ollama.apiKey();
    if (key === null) return null;
    return ollamaCloudEnvironment(this.environment(), key, model);
  }
  private async withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
    let cancel = () => {};
    const timedOut = new Promise<never>((_resolve, reject) => {
      cancel = this.clock.setTimeout(() => reject(new Error(message)), ms);
    });
    try {
      return await Promise.race([work, timedOut]);
    } finally {
      cancel();
    }
  }
  private async displayName(
    run: QueryLike,
    model: string,
    context: Parameters<AgentWarning>[0],
  ): Promise<string | null> {
    try {
      if (!run.supportedModels) throw new Error("モデルの一覧を返す関数がありません。");
      const row = (await run.supportedModels()).find(
        (value) => value.value !== "default" && (value.resolvedModel ?? value.value) === model,
      );
      return row?.displayName ?? model;
    } catch (error) {
      this.warn(context, "モデルの一覧を読めませんでした。", error);
      return null;
    }
  }
  private async thinking(
    cwd: string,
    context: Parameters<AgentWarning>[0],
  ): Promise<boolean | null> {
    try {
      if (!this.sdk.resolveSettings) throw new Error("設定を読む関数がありません。");
      const { effective } = await this.sdk.resolveSettings({ cwd });
      return effective.alwaysThinkingEnabled !== false;
    } catch (error) {
      this.warn(context, "Claude Code の設定を読めませんでした。", error);
      return null;
    }
  }
  private async timelineSettings(cwd: string): Promise<Record<string, false>> {
    if (!this.sdk.resolveSettings) throw new Error("Claude Code の設定を確認できません。");
    const { effective } = await this.sdk.resolveSettings({ cwd });
    return Object.fromEntries(
      ["timeline@claude-timeline", ...Object.keys(effective.enabledPlugins ?? {})]
        .filter((name) => /^timeline@.+/.test(name))
        .map((name) => [name, false as const]),
    );
  }
  private async verifyTimelineSettings(run: QueryLike) {
    if (!run.mcpServerStatus) throw new Error("Claude Code の MCP サーバーを確認できません。");
    if ((await run.mcpServerStatus()).some(pluginPresent))
      throw new Error("端末用のタイムラインプラグインが Claude Code の実行に残っています。");
  }
  private async readOnlySettings(
    cwd: string,
    settingSources: Options["settingSources"],
  ): Promise<{ enabledPlugins: Record<string, false>; disableAllHooks: true }> {
    if (!this.sdk.resolveSettings) throw new Error("Claude Code の設定を確認できません。");
    const { effective } = await this.sdk.resolveSettings({ cwd, settingSources });
    return {
      enabledPlugins: Object.fromEntries(
        ["timeline@claude-timeline", ...Object.keys(effective.enabledPlugins ?? {})].map((name) => [
          name,
          false as const,
        ]),
      ),
      disableAllHooks: true,
    };
  }
  private async verifyNoMcpServers(run: QueryLike) {
    if (!run.mcpServerStatus) throw new Error("Claude Code の MCP サーバーを確認できません。");
    if ((await run.mcpServerStatus()).length > 0)
      throw new Error("改善案の AI のセッションに MCP サーバーが残っています。");
  }
  supportsTimelineReminders() {
    return true;
  }
  open(params: OpenParams): AgentSession {
    const cloud = isCloudApiProvider(params.apiProvider) ? params.apiProvider : null;
    const cloudModel = cloud ? params.model : null;
    const cloudEnv = cloud && cloudModel ? this.cloudEnv(cloud, cloudModel) : null;
    const ollamaModel = cloud === "ollama-cloud" ? cloudModel : null;
    const keyMissing = cloud !== null && cloudEnv === null;
    const keyMissingMessage = cloud ? apiProviderKeyMissingMessage[cloud] : "";
    const sanitize = cloud ? sanitizeCloudError[cloud] : (message: string) => message;
    const input = new AsyncQueue<SDKUserMessage>();
    const additionalContexts = new Map<string, string>();
    const tasks = new Set<string>();
    let backgroundTasks: { taskId: string; ambient: boolean }[] = [];
    const efforts: AgentOutput[] = [];
    const turnUsage = createTurnUsageTracker(params.apiProvider);
    const context = { conversationId: params.context.conversationId };
    let cloudLimit: { value?: number } | undefined;
    const startLimit = () => {
      if (!ollamaModel || cloudLimit) return;
      const current: { value?: number } = {};
      cloudLimit = current;
      void this.ollama.contextLimit(ollamaModel).then((result) => {
        if (result.isOk()) current.value = result.value;
        else
          this.warn(
            context,
            "Ollama Cloud のモデル上限を取得できませんでした。",
            result.error.message,
          );
      });
    };
    const readOnly = params.readOnlyTools !== undefined;
    const server = readOnly
      ? null
      : createSdkMcpServer({
          name: "mantra",
          tools: params.appTools.map((appTool) => {
            const handler = async (value: unknown) => {
              const result = await appTool.handler(value, params.context);
              return {
                content: result.content
                  ? result.content.map((block) =>
                      block.type === "text"
                        ? { type: "text" as const, text: block.text }
                        : {
                            type: "image" as const,
                            data: block.data.toString("base64"),
                            mimeType: block.mediaType,
                          },
                    )
                  : [{ type: "text" as const, text: result.text }],
                isError: result.isError,
              };
            };
            return {
              ...tool(appTool.name, appTool.description, appTool.input, handler, {
                alwaysLoad: appTool.alwaysLoad,
              }),
              inputSchema: historyToolSchema(appTool.name) ?? z.strictObject(appTool.input),
              handler,
            };
          }),
        });
    if (server) validateHistoryCalls(server);
    const plugins = readOnly ? null : harnessPlugins(params.harness);
    let resumeHistory =
      !readOnly && params.resume && params.appTools.some(({ name }) => name === "history_read")
        ? historyInstructions
        : undefined;
    const timeline = !readOnly && params.appTools.some(({ name }) => isTimelineTool(name));
    const readOnlyHook = readOnly
      ? readOnlyPathHook(params.readOnlyTools!.roots, params.cwd)
      : null;
    const hook: HookCallback = async (event) => {
      if (
        event.agent_id !== undefined ||
        (event.hook_event_name !== "PostToolUse" && event.hook_event_name !== "PostToolUseFailure")
      )
        return {};
      const additionalContext = params.timeline?.toolFinished({
        name: event.tool_name,
        callId: event.tool_use_id,
        succeeded: event.hook_event_name === "PostToolUse",
      });
      return additionalContext === undefined
        ? {}
        : ({
            hookSpecificOutput: { hookEventName: event.hook_event_name, additionalContext },
          } satisfies HookJSONOutput);
    };
    const start = (
      disabled: Record<string, false> = {},
      readOnlySettings?: { enabledPlugins: Record<string, false>; disableAllHooks: true },
    ) =>
      this.sdk.query({
        prompt: input,
        options: {
          cwd: params.cwd,
          ...(cloudEnv
            ? {
                env: cloudEnv,
                ...(readOnly
                  ? params.effort !== undefined && params.effort !== null
                    ? { effort: params.effort as Options["effort"] }
                    : {}
                  : { effort: "max" as const }),
              }
            : {}),
          ...(timeline ? { disallowedTools: builtInPlanTools } : {}),
          ...(readOnly
            ? { tools: ["Read", "Grep", "Glob"], settingSources: cloud ? [] : ["user"] }
            : {}),
          ...(plugins ? { plugins } : {}),
          ...(params.additionalDirectories
            ? { additionalDirectories: params.additionalDirectories }
            : {}),
          ...(params.resume ? { resume: params.sessionId } : { sessionId: params.sessionId }),
          ...(params.resumeAt
            ? {
                resumeSessionAt: params.resumeAt.sessionAt,
                resumeDropsTurn: params.resumeAt.dropsTurn,
              }
            : {}),
          ...(params.model === null ? {} : { model: params.model }),
          permissionMode: params.permissionMode,
          allowDangerouslySkipPermissions: params.permissionMode === "bypassPermissions",
          includePartialMessages: true,
          forwardSubagentText: true,
          systemPrompt: {
            type: "preset",
            preset: "claude_code",
            append: params.appendSystemPrompt,
            ...(params.systemPromptSnapshot === false && { snapshot: false }),
          },
          settings: readOnly
            ? {
                cleanupPeriodDays: 36500,
                enabledPlugins: readOnlySettings!.enabledPlugins,
                disableAllHooks: true,
              }
            : {
                cleanupPeriodDays: 36500,
                ...(timeline ? { enabledPlugins: disabled } : {}),
              },
          ...(readOnly ? { strictMcpConfig: true } : { mcpServers: { mantra: server! } }),
          hooks: readOnly
            ? { PreToolUse: [{ hooks: [readOnlyHook!] }] }
            : {
                PreToolUse: [{ hooks: [forceBackgroundHook, subagentToolRefusalHook] }],
                UserPromptSubmit: [
                  {
                    hooks: [
                      async (event) => {
                        if (
                          event.hook_event_name !== "UserPromptSubmit" ||
                          event.agent_id !== undefined ||
                          (event.source !== undefined &&
                            event.source !== "sdk" &&
                            event.source !== "user")
                        )
                          return {};
                        const prompt = event.prompt.trim();
                        const additionalContext = [additionalContexts.get(prompt), resumeHistory]
                          .filter(Boolean)
                          .join("\n\n");
                        resumeHistory = undefined;
                        additionalContexts.delete(prompt);
                        return additionalContext
                          ? {
                              hookSpecificOutput: {
                                hookEventName: "UserPromptSubmit",
                                additionalContext,
                              },
                            }
                          : {};
                      },
                    ],
                  },
                ],
                ...(timeline && params.timeline
                  ? {
                      PostToolUse: [{ hooks: [hook] }],
                      PostToolUseFailure: [{ hooks: [hook] }],
                    }
                  : {}),
                Stop: [
                  {
                    hooks: [
                      (hookInput) => {
                        if (hookInput.agent_id === undefined)
                          efforts.push({ kind: "effort", level: hookInput.effort?.level ?? null });
                        return Promise.resolve({});
                      },
                    ],
                  },
                ],
              },
          ...(readOnly
            ? {}
            : {
                allowedTools: params.appTools
                  .filter((appTool) => appTool.autoAllow)
                  .map((appTool) => `mcp__mantra__${appTool.name}`),
              }),
          spawnClaudeCodeProcess: this.spawnProcess,
          canUseTool: async (name, value, options) => {
            const agent = options.agentID === undefined ? {} : { fromSubagent: true };
            if (name === "AskUserQuestion") {
              const raw = questions.parse(value.questions);
              try {
                const answers = await params.onQuestion({
                  requestId: options.requestId,
                  questions: raw.map((q) => ({
                    question: q.question,
                    header: q.header,
                    options: q.options.map((option) => ({
                      label: option.label,
                      description: option.description,
                      ...(option.recommended === true ? { recommended: true } : {}),
                    })),
                    multi_select: q.multiSelect,
                  })),
                  ...agent,
                });
                return { behavior: "allow", updatedInput: { ...value, answers } };
              } catch (error) {
                return {
                  behavior: "deny",
                  message: error instanceof Error ? error.message : "開発者が割り込んだ",
                };
              }
            }
            const result = await params.onPermission({
              requestId: options.requestId,
              toolName: name,
              input: value,
              ...(options.title === undefined ? {} : { title: options.title }),
              ...(options.decisionReason === undefined ? {} : { reason: options.decisionReason }),
              ...(options.blockedPath === undefined ? {} : { blockedPath: options.blockedPath }),
              ...agent,
            });
            return result.behavior === "allow"
              ? { behavior: "allow", updatedInput: value }
              : result;
          },
        },
      });
    let run: QueryLike | undefined = timeline || readOnly || keyMissing ? undefined : start();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      input.close();
      run?.close();
    };
    const target = async () => {
      if (keyMissing) throw new Error(keyMissingMessage);
      if (run) return run;
      const disabled = timeline ? await this.timelineSettings(params.cwd) : {};
      const readOnlySettings = readOnly
        ? await this.readOnlySettings(params.cwd, cloud ? [] : ["user"])
        : undefined;
      if (closed) throw new Error("Claude Code の実行は終了しました。");
      run = start(disabled, readOnlySettings);
      if (timeline) await this.verifyTimelineSettings(run);
      if (readOnly) await this.verifyNoMcpServers(run);
      return run;
    };
    const prepared = timeline || readOnly;
    const ready = keyMissing
      ? Promise.reject(new Error(keyMissingMessage))
      : prepared
        ? this.withTimeout(
            target(),
            timelineStartupTimeoutMs,
            "Claude Code の設定の確認に 10 秒かかりました。",
          ).catch((error: unknown) => {
            close();
            throw error;
          })
        : Promise.resolve(run!);
    void ready.catch(() => {});
    const displayName = (query: QueryLike, model: string) =>
      this.displayName(query, model, context);
    const thinking = () => this.thinking(params.cwd, context);
    const stopTaskLoggingFailure = async (run: QueryLike, taskId: string) => {
      try {
        await run.stopTask(taskId);
      } catch (error) {
        this.warn(context, "バックグラウンドのタスクを止められませんでした。", error);
      }
    };
    return {
      output: {
        async *[Symbol.asyncIterator]() {
          if (keyMissing) throw new Error(keyMissingMessage);
          let query: QueryLike;
          try {
            query = await ready;
          } catch (error) {
            throw new Error(
              cloudModel
                ? sanitize(errorMessage(error, ""))
                : errorMessage(error, "AI の実行を開けませんでした。"),
            );
          }
          const run = query;
          try {
            for await (const raw of run) {
              yield* efforts.splice(0);
              const outputs = mapSdkMessage(raw, tasks, turnUsage);
              if (cloudModel) {
                if (ollamaModel && turnUsage.reply) startLimit();
                const end = outputs.find((o) => o.kind === "turn_end");
                if (end) {
                  const reply = outputs.find((o) => o.kind === "context_usage");
                  const sdkLimit = reply && contextWindow(end.contextWindows, reply.model);
                  const providerLimit = ollamaModel ? cloudLimit?.value : sdkLimit;
                  end.contextWindows =
                    reply?.model === cloudModel &&
                    sdkLimit !== undefined &&
                    Number.isInteger(sdkLimit) &&
                    sdkLimit > 0 &&
                    providerLimit !== undefined
                      ? { [reply.model]: Math.min(sdkLimit, providerLimit) }
                      : {};
                  cloudLimit = undefined;
                }
              }
              for (const mapped of outputs) {
                if (cloudModel && mapped.kind === "rate_limit") continue;
                if (cloudModel && mapped.kind === "assistant_text" && mapped.apiError) {
                  yield { kind: "assistant_error", error: sanitize(mapped.text) };
                  continue;
                }
                const output: AgentOutput =
                  mapped.kind === "init"
                    ? {
                        ...mapped,
                        ...(readOnly
                          ? {
                              modelDisplayName: cloudModel
                                ? mapped.model || cloudModel
                                : mapped.model,
                              thinking: null,
                            }
                          : await Promise.all([
                              cloudModel
                                ? Promise.resolve(mapped.model || cloudModel)
                                : displayName(run, mapped.model),
                              thinking(),
                            ]).then(([modelDisplayName, enabled]) => ({
                              modelDisplayName,
                              thinking: enabled,
                            }))),
                      }
                    : cloudModel
                      ? sanitizeCloudOutput(mapped, sanitize)
                      : mapped;
                if (output.kind === "message_start" && output.parentToolUseId === null)
                  params.timeline?.requestStarted();
                if (output.kind === "background_task") {
                  if (output.running) tasks.add(output.taskId);
                  else tasks.delete(output.taskId);
                }
                if (output.kind === "background_tasks")
                  backgroundTasks = output.tasks.map(({ taskId, ambient }) => ({
                    taskId,
                    ambient,
                  }));
                yield output;
              }
            }
          } catch (error) {
            throw new Error(
              cloudModel
                ? sanitize(errorMessage(error, ""))
                : errorMessage(error, "AI の実行に失敗しました。"),
            );
          }
        },
      },
      send: (message) => {
        const send = () => {
          const prompt = message.text.trim();
          if (message.additionalContext) additionalContexts.set(prompt, message.additionalContext);
          else additionalContexts.delete(prompt);
          input.push({
            type: "user",
            message: {
              role: "user",
              content: [
                { type: "text", text: message.text },
                ...message.images.map((img) => ({
                  type: "image" as const,
                  source: {
                    type: "base64" as const,
                    media_type: img.mediaType as
                      | "image/png"
                      | "image/jpeg"
                      | "image/gif"
                      | "image/webp",
                    data: img.data.toString("base64"),
                  },
                })),
              ],
            },
            parent_tool_use_id: null,
            session_id: params.sessionId,
            origin: { kind: "human" },
            ...(message.uuid === undefined ? {} : { uuid: message.uuid }),
          } as SDKUserMessage);
        };
        if (timeline || readOnly) void ready.then(send, () => {});
        else send();
      },
      initialized: async () => {
        try {
          const run = await ready;
          if (!run.initializationResult) throw new Error("初期化の結果を返す関数がありません。");
          await run.initializationResult();
          return ok(undefined);
        } catch (error) {
          return err({ message: errorMessage(error, "AI の実行を開けませんでした。") });
        }
      },
      interrupt: async () => {
        const run = await ready;
        await run.interrupt();
        await Promise.all(backgroundTasks.map(({ taskId }) => stopTaskLoggingFailure(run, taskId)));
      },
      stopBackgroundTasks: async () => {
        const run = await ready;
        await Promise.all(
          backgroundTasks
            .filter(({ ambient }) => !ambient)
            .map(({ taskId }) => stopTaskLoggingFailure(run, taskId)),
        );
      },
      stopBackgroundTask: async (taskId) => {
        try {
          const run = await ready;
          await run.stopTask(taskId);
          return ok(undefined);
        } catch (error) {
          return err({ message: errorMessage(error, "コマンドを止められませんでした。") });
        }
      },
      taskOutput: async (taskId) => {
        try {
          const run = await ready;
          if (typeof run.getTaskOutput !== "function")
            throw new Error("コマンドの出力を読むメソッドがありません。");
          const parsed = taskOutputResponseSchema.safeParse(await run.getTaskOutput(taskId));
          if (!parsed.success) throw new Error("コマンドの出力の形を確認できませんでした。");
          return ok({
            output: parsed.data.output,
            totalBytes: parsed.data.total_bytes,
            truncated: parsed.data.truncated,
          });
        } catch (error) {
          return err({ message: errorMessage(error, "コマンドの出力を読み取れませんでした。") });
        }
      },
      commands: async () => toCommands(await (await ready).supportedCommands()),
      usageWindows: async () => {
        if (params.apiProvider === "ollama-cloud") return this.ollama.usageWindows();
        if (params.apiProvider === "fireworks") return this.fireworks.usageWindows();
        try {
          const run = await ready;
          if (!run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET)
            throw new Error("利用量を問い合わせる関数がありません。");
          const answer = await this.withTimeout(
            run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
            usageTimeoutMs,
            "10 秒たっても届きませんでした",
          );
          return ok({
            available: answer.rate_limits_available,
            fiveHour: usageWindow(answer.rate_limits?.five_hour),
            sevenDay: usageWindow(answer.rate_limits?.seven_day),
          });
        } catch (error) {
          return err({ message: errorMessage(error, "利用量を問い合わせられませんでした。") });
        }
      },
      close,
    };
  }
  async models(_agent: Agent, apiProvider?: ApiProvider): Promise<Result<AgentModels, AgentError>> {
    const apiProviders: AgentModels["apiProviders"] = [
      { id: "default", available: true },
      { id: "ollama-cloud", available: this.ollama.hasKey() },
      { id: "fireworks", available: this.fireworks.hasKey() },
    ];
    if (apiProvider === "fireworks") return ok({ models: this.fireworks.models(), apiProviders });
    if (apiProvider === "ollama-cloud") {
      const models = await this.ollama.models();
      if (models.isErr()) return err(models.error);
      return ok({ models: models.value, apiProviders });
    }
    return ok({ models: claudeModelList, apiProviders });
  }
  async commands(params: Pick<OpenParams, "cwd" | "harness" | "agent" | "apiProvider" | "model">) {
    const cloud = isCloudApiProvider(params.apiProvider) ? params.apiProvider : null;
    const cloudEnv = cloud && params.model ? this.cloudEnv(cloud, params.model) : null;
    if (cloud && !cloudEnv) return err({ message: apiProviderKeyMissingMessage[cloud] });
    const input = new AsyncQueue<SDKUserMessage>();
    const plugins = harnessPlugins(params.harness);
    let run: QueryLike | undefined;
    let closed = false;
    try {
      const start = async () => {
        const disabled = this.sdk.resolveSettings
          ? await this.timelineSettings(params.cwd)
          : undefined;
        if (closed) throw new Error("Claude Code の実行は終了しました。");
        run = this.sdk.query({
          prompt: input,
          options: {
            cwd: params.cwd,
            ...(cloudEnv ? { env: cloudEnv, model: params.model! } : {}),
            ...(plugins ? { plugins } : {}),
            ...(disabled ? { settings: { enabledPlugins: disabled } } : {}),
            permissionMode: "bypassPermissions",
            allowDangerouslySkipPermissions: true,
            spawnClaudeCodeProcess: this.spawnProcess,
          },
        });
        if (disabled) await this.verifyTimelineSettings(run);
        return run;
      };
      const query = this.sdk.resolveSettings
        ? await this.withTimeout(
            start(),
            timelineStartupTimeoutMs,
            "Claude Code の設定の確認に 10 秒かかりました。",
          )
        : await start();
      const listed = await this.withTimeout(
        query.supportedCommands(),
        commandsTimeoutMs,
        "30 秒たっても届きませんでした",
      );
      return ok(toCommands(listed));
    } catch (error) {
      return err({
        message: error instanceof Error ? error.message : "スキルの一覧を取れませんでした。",
      });
    } finally {
      closed = true;
      input.close();
      run?.close();
    }
  }
  readonly subagentHistory: SubagentHistory = {
    read: async (sessionId, taskId, cwd) => {
      if (!this.sdk.getSubagentMessages)
        return err({ message: "Claude Code の履歴を取得できませんでした。" });
      let entries;
      try {
        entries = await this.sdk.getSubagentMessages(
          sessionId,
          taskId,
          cwd === undefined || cwd === null ? undefined : { dir: cwd },
        );
      } catch (error) {
        return err({ message: errorMessage(error, "Claude Code の履歴を取得できませんでした。") });
      }
      const byId = new Map<string, SavedSubagentMessage>();
      for (const entry of entries) {
        const parsed = subagentHistoryEntry.safeParse(entry);
        if (!parsed.success) continue;
        const { type, message } = parsed.data;
        if (type !== "assistant" || !message?.id) continue;
        const usage = message.usage;
        const inputTokens = usage?.input_tokens;
        const outputTokens = usage?.output_tokens;
        const confirmed =
          message.stop_reason !== undefined &&
          message.stop_reason !== null &&
          typeof inputTokens === "number" &&
          typeof outputTokens === "number";
        byId.set(message.id, {
          messageId: message.id,
          model: message.model ?? null,
          usage: confirmed
            ? {
                inputTokens,
                outputTokens,
                cacheCreationInputTokens: usage?.cache_creation_input_tokens ?? 0,
                cacheReadInputTokens: usage?.cache_read_input_tokens ?? 0,
              }
            : null,
        });
      }
      return ok([...byId.values()]);
    },
  };

  readonly cliHistory: CliHistoryPort = {
    list: async (cursor) => {
      const offset = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isSafeInteger(offset) || offset < 0 || !this.sdk.listSessions)
        throw new Error("Claude Code の履歴一覧を取得できませんでした。");
      const page = await this.sdk.listSessions({
        includeProgrammatic: false,
        limit: cliPageSize,
        offset,
      });
      return {
        sessions: page.flatMap(({ sessionId, summary, createdAt, lastModified, cwd, archived }) =>
          !archived && cwd
            ? [
                {
                  id: sessionId,
                  title: summary,
                  lastActivityAt: lastModified,
                  cwd,
                  ...(createdAt === undefined
                    ? {}
                    : { startedAt: { unixMilliseconds: createdAt } }),
                },
              ]
            : [],
        ),
        nextCursor: page.length === cliPageSize ? String(offset + cliPageSize) : null,
      };
    },
    messages: async (session) => {
      const location = await this.cliLocation(session.id, session.cwd);
      if (!this.sdk.getSessionMessages)
        throw new Error("Claude Code の履歴を取得できませんでした。");
      const entries = await this.sdk.getSessionMessages(session.id, location);
      if (!entries.length) await this.cliLocation(session.id, session.cwd);
      return entries.flatMap<CliMessage>((entry) => {
        const { type, message, parent_tool_use_id, parent_agent_id } = entry;
        if (
          type === "system" ||
          parent_tool_use_id ||
          parent_agent_id ||
          ("is_meta" in entry && entry.is_meta === true)
        )
          return [];
        const parsed = historyMessage.safeParse(message);
        if (!parsed.success) return [];
        const { content } = parsed.data;
        const text =
          typeof content === "string"
            ? content
            : content
                .flatMap((part) => {
                  const parsed = historyText.safeParse(part);
                  return parsed.success ? [parsed.data.text] : [];
                })
                .join("\n");
        return text.trim() && !(type === "user" && internalUserText.test(text.trimStart()))
          ? [{ role: type, text }]
          : [];
      });
    },
    fork: async (session, _cwd, recordFork) => {
      const location = await this.cliLocation(session.id, session.cwd);
      const { sessionId } = await this.sdk.forkSession(session.id, location).catch((error) => {
        const missing = location
          ? `Session ${session.id} not found in project directory for ${location.dir}`
          : `Session ${session.id} not found`;
        if (error instanceof Error && error.message === missing) throw new CliHistoryNotFound();
        throw new CliForkOutcomeUnknown(undefined, { cause: error });
      });
      recordFork(sessionId);
      return sessionId;
    },
  };

  private async cliLocation(id: string, cwd: string) {
    if (!this.sdk.getSessionInfo) throw new Error("Claude Code の履歴を取得できませんでした。");
    if (await this.sdk.getSessionInfo(id, { dir: cwd })) return { dir: cwd };
    if (await this.sdk.getSessionInfo(id)) return undefined;
    throw new CliHistoryNotFound();
  }

  async fork(sessionId: string, { dir }: { dir: string }) {
    try {
      return ok(await this.sdk.forkSession(sessionId, { dir }));
    } catch {
      return this.forkAnywhere(sessionId);
    }
  }
  private async forkAnywhere(sessionId: string) {
    try {
      return ok(await this.sdk.forkSession(sessionId));
    } catch (error) {
      return err({
        message: error instanceof Error ? error.message : "会話の分岐に失敗しました。",
      });
    }
  }
  async complete(params: CompleteParams): ReturnType<AgentPort["complete"]> {
    const cloud = isCloudApiProvider(params.apiProvider) ? params.apiProvider : null;
    const selectedModel = cloud ? params.selectedModel : null;
    const cloudEnv = cloud && selectedModel ? this.cloudEnv(cloud, selectedModel) : null;
    if (cloud && !cloudEnv)
      return err({ message: apiProviderKeyMissingMessage[cloud], kind: "execution" });
    if (cloud && !selectedModel)
      return err({
        message: `${apiProviderNames[cloud]} のモデルを選んでください。`,
        kind: "execution",
      });
    const sanitize = cloud ? sanitizeCloudError[cloud] : (message: string) => message;
    let run: QueryLike | undefined;
    let lines: Interface | undefined;
    let unreadableLine = false;
    const spawn = this.spawnProcess;
    const spawnClaudeCodeProcess: Options["spawnClaudeCodeProcess"] =
      spawn &&
      ((options) => {
        const child = spawn(options);
        lines = createInterface({ input: child.stdout });
        lines.on("line", (line) => {
          if (!line.trim()) return;
          try {
            JSON.parse(line);
          } catch {
            unreadableLine = true;
          }
        });
        lines.on("error", () => {
          unreadableLine = true;
        });
        return child;
      });
    let messageId: string | undefined;
    let text: string | undefined;
    let stopReason: string | null = null;
    let completion: Completion | undefined;
    const turnUsage = createTurnUsageTracker();
    let model: string | null = null;
    let rate: RateLimit | null = null;
    let assistantError: string | null = null;
    const controller = new AbortController();
    const abort = () => controller.abort(params.signal?.reason);
    params.signal?.addEventListener("abort", abort, { once: true });
    try {
      params.signal?.throwIfAborted();
      run = this.sdk.query({
        prompt: params.prompt,
        options: {
          ...(cloud ? { model: selectedModel! } : {}),
          systemPrompt: `${params.system}\n\n${toolUnavailableNote}`,
          title: params.title,
          tools: [],
          settingSources: cloud ? [] : ["user"],
          persistSession: false,
          maxTurns: 2,
          ...(cloud
            ? {
                env: cloudEnv!,
                effort: params.purpose === "title" ? ("medium" as const) : ("max" as const),
              }
            : {}),
          sessionId: randomUUID(),
          ...(params.signal ? { abortController: controller } : {}),
          spawnClaudeCodeProcess,
        },
      });
      for await (const raw of run) {
        const { data: frame } = completionFrame.safeParse(raw);
        if (!frame) return err(unreadableReply);
        if (frame.type === "assistant") {
          const parent = frame.parent_tool_use_id;
          if (typeof parent === "string" && parent.trim()) continue;
          if (parent != null) return err(unreadableReply);
          completion = undefined;
          const { data: assistant } = completionAssistant.safeParse(raw);
          if (!assistant) return err(unreadableReply);
          if (assistant.error) {
            text = undefined;
            assistantError = assistant.error;
            continue;
          }
          const { message } = assistant;
          if (!message) return err(unreadableReply);
          if (!message.id || message.id !== messageId) {
            text = undefined;
            stopReason = null;
          }
          messageId = message.id;
          model = message.model ?? null;
          if (typeof message.stop_reason === "string") stopReason = message.stop_reason;
          for (const block of message.content) {
            if (block.type !== "text") continue;
            if (block.text === undefined) return err(unreadableReply);
            text = (text ?? "") + block.text;
          }
          continue;
        }
        if (frame.type === "result") completion = undefined;
        for (const output of mapSdkMessage(raw, new Set(), turnUsage)) {
          if (output.kind === "rate_limit") rate = output;
          if (output.kind === "turn_end") {
            const { stopped } = classifyStop(output, rate, assistantError, null);
            const limited =
              stopped?.reason === "usage_limit" ||
              stopped?.reason === "credits_required" ||
              (rate === null && assistantError === "rate_limit");
            const { data: result } = sdkResultDetails.safeParse(raw);
            if (output.subtype !== "success" || result?.is_error || stopped || limited) {
              const rawMessage = result?.errors?.length
                ? result.errors.join("\n")
                : "AI の要約に失敗しました。";
              return err({
                message: sanitize(rawMessage),
                ...(params.signal?.aborted ? {} : { kind: limited ? "usage_limit" : "execution" }),
              });
            }
            if (result?.is_error === false) {
              if (text === undefined) return err(unreadableReply);
              completion = {
                text,
                model,
                usage: output.usage,
                finishReason: finishReasonOf(stopReason),
              };
            }
          }
        }
      }
      if (unreadableLine) return err(unreadableReply);
      if (!completion || params.signal?.aborted)
        return err({
          message: "Claude の正常終了を確認できませんでした。",
          ...(params.signal?.aborted ? {} : { kind: "execution" }),
        });
      return ok(completion);
    } catch (error) {
      const message = error instanceof Error ? error.message : "AI の要約に失敗しました。";
      return err({
        message: sanitize(message),
        ...(params.signal?.aborted ? {} : { kind: "connection" }),
      });
    } finally {
      params.signal?.removeEventListener("abort", abort);
      lines?.close();
      run?.close();
    }
  }
}
