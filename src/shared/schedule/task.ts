import { z } from "zod";
import {
  claudeModels,
  fireworksDefaultModel,
  modelIdSchema,
  type Agent,
  type ApiProvider,
  type ResolvedAgent,
} from "../agent";
import {
  formatLocalDateTime,
  formatOffsetIso,
  publicTiming,
  type StoredTiming,
  type Timing,
} from "./timing";

export const maxTitleLength = 120;
export const maxPromptLength = 8000;
export const maxDeliveries = 200;
export const deliveryRetentionMs = 30 * 24 * 60 * 60 * 1000;
export const deliveryIntervalMs = 60_000;

export const taskStatuses = ["active", "paused", "ended"] as const;
export type TaskStatus = (typeof taskStatuses)[number];
export const targetKinds = ["conversation", "new_once", "new"] as const;
export type TargetKind = (typeof targetKinds)[number];

export type TaskAgentGroup = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
};

export type TaskAgentInput = {
  agent?: Agent | null;
  apiProvider?: ApiProvider | null;
  model?: string | null;
};

export type TaskAgentGroupCheck =
  | { ok: true; group: TaskAgentGroup }
  | { ok: false; message: string };

export const emptyAgentGroup: TaskAgentGroup = { agent: null, apiProvider: null, model: null };

export const agentGroupMessages = {
  conversationSpecified:
    "既存の会話に届けるタスクでは、エージェントと API プロバイダーとモデルを指定できません。",
  incomplete:
    "エージェントと API プロバイダーとモデルは 3 つとも指定するか、3 つとも省略してください。",
  followWithProvider: "プロジェクトの設定に従うときは、API プロバイダーとモデルを指定できません。",
  claudeWithoutProvider: "Claude Code を選んだときは、API プロバイダーを指定してください。",
  claudeDefaultModel:
    "Claude Code のデフォルトでは、モデルは opus・sonnet・haiku から選んでください。",
  fireworksModel: "Fireworks で使えるモデルは deepseek-v4p1-flash-1214-ultrafast だけです。",
  codexWithProvider: "Codex を選んだときは、API プロバイダーを指定できません。",
  invalidModel: "モデル ID は 1〜100 文字の英数字と . _ : - で指定してください。",
} as const;

export function checkTaskAgentGroup(
  targetKind: TargetKind,
  input: TaskAgentInput,
): TaskAgentGroupCheck {
  if (targetKind === "conversation") {
    if (
      (input.agent ?? null) !== null ||
      (input.apiProvider ?? null) !== null ||
      (input.model ?? null) !== null
    )
      return { ok: false, message: agentGroupMessages.conversationSpecified };
    return { ok: true, group: { ...emptyAgentGroup } };
  }
  const anyDefined =
    input.agent !== undefined || input.apiProvider !== undefined || input.model !== undefined;
  if (!anyDefined) return { ok: true, group: { ...emptyAgentGroup } };
  const allDefined =
    input.agent !== undefined && input.apiProvider !== undefined && input.model !== undefined;
  if (!allDefined) return { ok: false, message: agentGroupMessages.incomplete };
  const agent = input.agent ?? null;
  const apiProvider = input.apiProvider ?? null;
  const model = input.model ?? null;
  if (agent === null) {
    if (apiProvider !== null || model !== null)
      return { ok: false, message: agentGroupMessages.followWithProvider };
    return { ok: true, group: { ...emptyAgentGroup } };
  }
  if (agent === "claude") {
    if (apiProvider === null)
      return { ok: false, message: agentGroupMessages.claudeWithoutProvider };
    if (apiProvider === "default") {
      if (model !== null && !(claudeModels as readonly string[]).includes(model))
        return { ok: false, message: agentGroupMessages.claudeDefaultModel };
    } else if (apiProvider === "fireworks") {
      if (model !== null && model !== fireworksDefaultModel)
        return { ok: false, message: agentGroupMessages.fireworksModel };
    } else if (model !== null && !modelIdSchema.safeParse(model).success) {
      return { ok: false, message: agentGroupMessages.invalidModel };
    }
    return { ok: true, group: { agent, apiProvider, model } };
  }
  if (apiProvider !== null) return { ok: false, message: agentGroupMessages.codexWithProvider };
  if (model !== null && !modelIdSchema.safeParse(model).success)
    return { ok: false, message: agentGroupMessages.invalidModel };
  return { ok: true, group: { agent, apiProvider: null, model } };
}

export function newConversationAgentGroup(
  task: Pick<TaskAgentGroup, "agent" | "apiProvider" | "model">,
  project: ResolvedAgent,
): { agent: Agent; apiProvider: ApiProvider | null; modelOverride: string | null } {
  if (task.agent !== null)
    return {
      agent: task.agent,
      apiProvider: task.agent === "claude" ? (task.apiProvider ?? "default") : null,
      modelOverride: task.model,
    };
  return {
    agent: project.agent,
    apiProvider: project.agent === "claude" ? (project.apiProvider ?? "default") : null,
    modelOverride: null,
  };
}

export function deliveryAgentProvider(
  task: Pick<TaskAgentGroup, "agent" | "apiProvider">,
  project: ResolvedAgent,
): { agent: Agent; apiProvider: ApiProvider | null } {
  if (task.agent !== null)
    return {
      agent: task.agent,
      apiProvider: task.agent === "claude" ? (task.apiProvider ?? "default") : null,
    };
  return {
    agent: project.agent,
    apiProvider: project.agent === "claude" ? (project.apiProvider ?? "default") : null,
  };
}

export type StoredTask = {
  id: string;
  title: string;
  prompt: string;
  timing: StoredTiming;
  targetKind: TargetKind;
  targetConversationId: string | null;
  targetProjectId: string | null;
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
  status: TaskStatus;
  nextRunAt: number | null;
  revision: number;
  lastDeliveredAt: number | null;
  lastOccurrenceAt: number | null;
  lastDeliveryConversationId: string | null;
  lastError: string | null;
  historyPruned: boolean;
  createdAt: number;
  updatedAt: number;
};

export type TaskValidation = { ok: true; value: string } | { ok: false; message: string };

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x7f) return true;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
  }
  return false;
}

export function validateTitle(input: unknown): TaskValidation {
  if (typeof input !== "string") return { ok: false, message: "題名を入力してください。" };
  if (/[\r\n]/.test(input) || hasControlChar(input))
    return { ok: false, message: "題名は改行や制御文字を含まない 1 行で入力してください。" };
  const value = input.trim();
  if (value.length === 0) return { ok: false, message: "題名を入力してください。" };
  if (Array.from(value).length > maxTitleLength)
    return { ok: false, message: `題名は ${maxTitleLength} 文字までにしてください。` };
  return { ok: true, value };
}

export function validatePrompt(input: unknown): TaskValidation {
  if (typeof input !== "string") return { ok: false, message: "指示を入力してください。" };
  if (hasControlChar(input))
    return { ok: false, message: "指示に使えない制御文字が含まれています。" };
  const value = input.trim();
  if (value.length === 0) return { ok: false, message: "指示を入力してください。" };
  if (Array.from(value).length > maxPromptLength)
    return { ok: false, message: `指示は ${maxPromptLength} 文字までにしてください。` };
  return { ok: true, value };
}

export type ScheduleTargetInput =
  | { kind: "conversation"; conversationId: string }
  | { kind: "new_once"; projectId: string }
  | { kind: "new"; projectId: string };

export const scheduleTargetInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("conversation"), conversationId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("new_once"), projectId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("new"), projectId: z.string().min(1) }),
]);

export const scheduleToolTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("this_conversation") }),
  z.strictObject({ kind: z.literal("new_once") }),
  z.strictObject({ kind: z.literal("new") }),
]);

export type ScheduleToolTarget = z.infer<typeof scheduleToolTargetSchema>;

export const scheduleTaskSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  frequency: z.string(),
  nextRunAt: z.number().nullable(),
});
export type ScheduleTaskSummary = z.infer<typeof scheduleTaskSummarySchema>;

export type ToolTaskTarget =
  | { kind: "conversation"; conversation_id: string }
  | { kind: "new_once"; project_id: string; conversation_id?: string }
  | { kind: "new"; project_id: string };

export type ToolTask = {
  id: string;
  title: string;
  prompt: string;
  timing: Timing;
  target: ToolTaskTarget;
  agent: Agent | null;
  api_provider: ApiProvider | null;
  model: string | null;
  status: TaskStatus;
  next_run_at: string | null;
  next_run_local: string | null;
  revision: number;
  updated_at: string;
  last_delivery: {
    occurrence_at: string;
    delivered_at: string;
    conversation_id: string;
  } | null;
};

export function toolTask(task: StoredTask, timeZone: string): ToolTask {
  const nextRunAt = task.status === "active" ? task.nextRunAt : null;
  const target: ToolTaskTarget =
    task.targetKind === "conversation"
      ? { kind: "conversation", conversation_id: task.targetConversationId ?? "" }
      : task.targetKind === "new_once"
        ? {
            kind: "new_once",
            project_id: task.targetProjectId ?? "",
            ...(task.targetConversationId ? { conversation_id: task.targetConversationId } : {}),
          }
        : { kind: "new", project_id: task.targetProjectId ?? "" };
  return {
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    timing: publicTiming(task.timing),
    target,
    agent: task.agent,
    api_provider: task.apiProvider,
    model: task.model,
    status: task.status,
    next_run_at: nextRunAt === null ? null : formatOffsetIso(nextRunAt, timeZone),
    next_run_local: nextRunAt === null ? null : formatLocalDateTime(nextRunAt, timeZone),
    revision: task.revision,
    updated_at: formatOffsetIso(task.updatedAt, timeZone),
    last_delivery:
      task.lastDeliveredAt !== null &&
      task.lastOccurrenceAt !== null &&
      task.lastDeliveryConversationId
        ? {
            occurrence_at: formatOffsetIso(task.lastOccurrenceAt, timeZone),
            delivered_at: formatOffsetIso(task.lastDeliveredAt, timeZone),
            conversation_id: task.lastDeliveryConversationId,
          }
        : null,
  };
}

export const scheduleToolNames = [
  "schedule_create",
  "schedule_list",
  "schedule_view",
  "schedule_edit",
] as const;

export const scheduleSubagentRefusal =
  "サブエージェントからは定期タスクを扱えません。この会話の主の AI から呼んでください。";

export function deliveryMessage(title: string, taskId: string, prompt: string): string {
  return `定期タスク「${title}」(id: ${taskId}) から届いた指示です。次の指示を実行してください。\n\n${prompt}`;
}

export function sortTasksForList(tasks: readonly StoredTask[]): StoredTask[] {
  const active = tasks
    .filter((task) => task.status === "active")
    .sort(
      (a, b) =>
        (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
  const rest = tasks
    .filter((task) => task.status !== "active")
    .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
  return [...active, ...rest];
}

export function sortSummaries(summaries: readonly ScheduleTaskSummary[]): ScheduleTaskSummary[] {
  return [...summaries].sort(
    (a, b) =>
      (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
}
