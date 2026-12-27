import type { MonthlyWindow } from "../../../../shared/status-line";
import type { FinishedTool } from "./timeline-reminders";
import type { Result } from "neverthrow";
import type { z } from "zod";
import type { questionsSchema } from "../../../../shared/events";

import type { Agent, AgentModels, ApiProvider } from "../../../../shared/agent";
import type { CompletionFinishReason } from "../../../../shared/api/lessons";

export type AgentError = { message: string };
export type CompleteError = AgentError & {
  kind?: "usage_limit" | "connection" | "execution" | "request_rejected";
};
export type QuestionRequest = {
  requestId: string;
  questions: z.infer<typeof questionsSchema>;
  secret?: number[];
  answerKey?: "index";
  fromSubagent?: boolean;
  source?: "ask_developer";
};
export type AppToolContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: Buffer };
export type AppToolResult = {
  text: string;
  isError: boolean;
  content?: AppToolContent[];
};
export type PermissionRequest = {
  requestId: string;
  toolName: string;
  input: unknown;
  title?: string;
  reason?: string;
  blockedPath?: string;
  fromSubagent?: boolean;
};
export type PermissionDecision = { behavior: "allow" } | { behavior: "deny"; message: string };
export type AppTool = {
  name: string;
  description: string;
  input: z.ZodRawShape;
  alwaysLoad: boolean;
  autoAllow?: boolean;
  handler(
    input: unknown,
    ctx: { conversationId: string; projectId: string; subagent?: boolean },
  ): Promise<AppToolResult>;
};
export type AgentHarness = { path: string };
export type OpenParams = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  sessionId: string;
  resume: boolean;
  codexImportTools?: boolean;
  resumeAt?: { sessionAt: string; dropsTurn: string; turnId?: string };
  cwd: string;
  model: string | null;
  permissionMode: "bypassPermissions" | "default" | "acceptEdits" | "plan";
  appendSystemPrompt: string;
  systemPromptSnapshot?: boolean;
  readOnlyTools?: { roots: readonly string[] };
  effort?: string | null;
  additionalDirectories?: string[];
  harness?: AgentHarness;
  appTools: AppTool[];
  timeline?: {
    requestStarted(): void;
    toolFinished(tool: FinishedTool): string | undefined;
  };
  context: { conversationId: string; projectId: string };
  onQuestion(req: QuestionRequest): Promise<Record<string, string>>;
  onPermission(req: PermissionRequest): Promise<PermissionDecision>;
};
export type CompleteParams = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: "small" | "medium" | "large";
  selectedModel: string | null;
  system: string;
  prompt: string;
  title: string;
  purpose: string;
  conversationId?: string;
  signal?: AbortSignal;
};
export type Completion = {
  text: string;
  model: string | null;
  usage: TokenUsage;
  finishReason: CompletionFinishReason | null;
};
export type SavedSubagentMessage = {
  messageId: string;
  model: string | null;
  usage: TokenUsage | null;
};
export interface SubagentHistory {
  read(
    sessionId: string,
    taskId: string,
    cwd?: string | null,
  ): Promise<Result<SavedSubagentMessage[], AgentError>>;
}
export type Command = { name: string; description: string };
export interface AgentPort {
  supportsTimelineReminders?(agent: Agent): boolean;
  open(params: OpenParams): AgentSession;
  fork(
    sessionId: string,
    opts: {
      dir: string;
      agent: Agent;
      apiProvider: ApiProvider | null;
      codexImportTools?: boolean;
    },
  ): Promise<Result<{ sessionId: string }, AgentError>>;
  complete(params: CompleteParams): Promise<Result<Completion, CompleteError>>;
  commands(params: {
    cwd: string;
    agent: Agent;
    apiProvider: ApiProvider | null;
    model: string | null;
    harness?: AgentHarness;
  }): Promise<Result<Command[], AgentError>>;
  models(agent: Agent, apiProvider?: ApiProvider): Promise<Result<AgentModels, AgentError>>;
  subagentHistory?: SubagentHistory;
}
export interface AgentSession {
  readonly output: AsyncIterable<AgentOutput>;
  send(msg: {
    text: string;
    instructionOffset?: number;
    images: { data: Buffer; mediaType: string }[];
    uuid?: string;
    additionalContext?: string;
  }): void;
  initialized?(): Promise<Result<void, AgentError>>;
  backgroundTerminals?(): Promise<Result<boolean, AgentError>>;
  hasActiveWork?(): boolean;
  interrupt(): Promise<void>;
  stopBackgroundTasks(): Promise<void>;
  stopBackgroundTask?(taskId: string): Promise<Result<void, AgentError>>;
  taskOutput?(taskId: string): Promise<Result<BackgroundCommandOutput, AgentError>>;
  commands(): Promise<Command[]>;
  usageWindows(): Promise<Result<UsageWindowsAnswer, UsageWindowsError>>;
  close(): void;
}
export type UsageWindowAnswer = { percent: number | null; resetsAt: number | null } | null;
type ObservedUsageWindows = {
  fiveHour: UsageWindowAnswer;
  sevenDay: UsageWindowAnswer;
  observation?: number;
};
export type UsageWindowsAnswer = ObservedUsageWindows & {
  available: boolean;
  monthly?: MonthlyWindow | null;
};
export type UsageWindowsError = AgentError & {
  retryAfterMs?: number;
  clearMonthly?: boolean;
  clearWindows?: boolean;
};
export type SubagentTokens = TokenUsage & {
  agent: "codex";
  apiProvider: null;
  model: string | null;
};
export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
};
export type DiffOutput = {
  path: string;
  change: "edit" | "create" | "update";
  hunks: {
    old_start: number;
    old_lines: number;
    new_start: number;
    new_lines: number;
    lines: string[];
  }[];
  content?: string;
};
export type BackgroundCommandOutput = {
  output: string;
  totalBytes: number;
  truncated: boolean;
};
export type BackgroundTaskEntry = {
  taskId: string;
  taskType: string;
  subagentType: string | null;
  parentTaskId: string | null;
  description: string;
  ambient: boolean;
};
export type AgentOutput =
  | {
      kind: "init";
      sessionId: string;
      model: string;
      modelDisplayName: string | null;
      thinking: boolean | null;
      fast: boolean;
      plugins: { name: string; path: string; version: string | null }[];
      pluginErrors: { path: string | null; message: string }[];
    }
  | { kind: "text_delta"; text: string; parentToolUseId: string | null }
  | {
      kind: "message_start";
      parentToolUseId: string | null;
      messageId?: string;
      model?: string | null;
    }
  | { kind: "output_chars"; characters: number; parentToolUseId: string | null }
  | {
      kind: "message_usage";
      outputTokens: number;
      parentToolUseId: string | null;
      usage?: TokenUsage;
    }
  | {
      kind: "assistant_text";
      uuid: string;
      text: string;
      parentToolUseId: string | null;
      apiError?: true;
    }
  | { kind: "context_usage"; model: string; tokens: number | null }
  | { kind: "effort"; level: string | null }
  | ({ kind: "usage_windows" } & ObservedUsageWindows)
  | {
      kind: "tool_use";
      uuid: string;
      toolUseId: string;
      name: string;
      input: unknown;
      parentToolUseId: string | null;
    }
  | {
      kind: "tool_result";
      uuid: string;
      toolUseId: string;
      isError: boolean;
      content: string;
      images: { mediaType: string; data: Buffer }[];
      omittedImages: number;
      diff: DiffOutput | null;
      parentToolUseId: string | null;
    }
  | { kind: "assistant_error"; error: string; errorDetail?: string }
  | { kind: "prompt_started"; uuid: string; turnId?: string }
  | {
      kind: "rate_limit";
      status: "allowed" | "allowed_warning" | "rejected";
      resetsAt: number | null;
      overageStatus: string | null;
      errorCode: string | null;
      rateLimitType: string | null;
      utilization: number | null;
      raw: unknown;
    }
  | {
      kind: "background_task";
      taskId: string;
      running: boolean;
      toolUseId: string | null;
      parentTaskId: string | null;
    }
  | { kind: "background_tasks"; tasks: BackgroundTaskEntry[] }
  | { kind: "task_activity"; taskId: string | null; parentToolUseId: string | null }
  | {
      kind: "subagent_started";
      uuid: string;
      taskId: string;
      runId: string | null;
      toolUseId: string | null;
      background: boolean;
      description: string;
      subagentType: string | null;
      prompt: string | null;
    }
  | { kind: "subagent_message"; parentToolUseId: string; messageId: string | null }
  | {
      kind: "subagent_ended";
      tokens?: SubagentTokens;
      uuid: string;
      taskId: string;
      runId: string | null;
      status: "completed" | "failed" | "stopped";
      summary: string;
      usage: { toolUses: number; durationMs: number } | null;
    }
  | {
      kind: "turn_end";
      subtype: string;
      localOnly?: true;
      usage: TokenUsage;
      model: string | null;
      usageByModel?: (TokenUsage & { model: string | null })[];
      durationMs: number;
      apiDurationMs: number;
      contextWindows: Record<string, number | undefined>;
      fast: boolean;
      permissionDenials: number;
      terminalReason: string | null;
      errorDetail?: string;
      apiErrorStatus?: number;
    };

export interface CommandCache {
  remember(
    conversationId: string,
    key: { projectId: string; agent: Agent; apiProvider: ApiProvider | null; model: string | null },
    commands: Command[],
  ): void;
  clear(): void;
  forget(conversationId: string): void;
  read(
    conversationId: string,
    key: { projectId: string; agent: Agent; apiProvider: ApiProvider | null; model: string | null },
  ): Command[] | undefined;
}
