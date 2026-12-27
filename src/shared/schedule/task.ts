import { z } from "zod";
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

export type StoredTask = {
  id: string;
  title: string;
  prompt: string;
  timing: StoredTiming;
  targetKind: TargetKind;
  targetConversationId: string | null;
  targetProjectId: string | null;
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
