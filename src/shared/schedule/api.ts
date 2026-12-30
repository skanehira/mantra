import { z } from "zod";
import { agentSchema, apiProviderSchema } from "../agent";
import { scheduleTargetInputSchema, taskStatuses, targetKinds } from "./task";
import { timingInputSchema } from "./timing-schema";

export const scheduleTimingViewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("once"), at: z.string() }),
  z.object({ kind: z.literal("every"), amount: z.number(), unit: z.enum(["minutes", "hours"]) }),
  z.object({ kind: z.literal("daily"), time: z.string() }),
  z.object({ kind: z.literal("weekly"), weekdays: z.array(z.number()), time: z.string() }),
  z.object({ kind: z.literal("monthly"), day: z.number(), time: z.string() }),
  z.object({ kind: z.literal("cron"), expression: z.string() }),
]);

export const scheduleTaskTargetViewSchema = z.object({
  kind: z.enum(targetKinds),
  conversationId: z.string().nullable(),
  projectId: z.string().nullable(),
  projectName: z.string(),
  conversationTitle: z.string().nullable(),
  conversationExists: z.boolean(),
  conversationEnded: z.boolean(),
  projectRemoved: z.boolean(),
});

export const scheduleLastDeliveryViewSchema = z.object({
  occurrenceAt: z.number(),
  deliveredAt: z.number(),
  conversationId: z.string(),
  conversationTitle: z.string().nullable(),
  conversationAvailable: z.boolean(),
});

export const scheduleTaskViewSchema = z.object({
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  timing: scheduleTimingViewSchema,
  target: scheduleTaskTargetViewSchema,
  agent: agentSchema.nullable(),
  apiProvider: apiProviderSchema.nullable(),
  model: z.string().nullable(),
  status: z.enum(taskStatuses),
  revision: z.number(),
  nextRunAt: z.number().nullable(),
  lastDeliveredAt: z.number().nullable(),
  lastError: z.string().nullable(),
  historyPruned: z.boolean(),
  editConversationId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastDelivery: scheduleLastDeliveryViewSchema.nullable(),
  runNowAvailableAt: z.number().nullable(),
});
export type ScheduleTaskView = z.infer<typeof scheduleTaskViewSchema>;

export const scheduleDeliveryViewSchema = z.object({
  seq: z.number(),
  occurrenceAt: z.number(),
  deliveredAt: z.number(),
  conversationId: z.string(),
  conversationTitle: z.string().nullable(),
  conversationAvailable: z.boolean(),
  prompt: z.string(),
});
export type ScheduleDeliveryView = z.infer<typeof scheduleDeliveryViewSchema>;

export const scheduleProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  resolvedAgent: agentSchema,
  resolvedApiProvider: apiProviderSchema.nullable(),
  resolvedModel: z.string().nullable(),
});
export type ScheduleProjectView = z.infer<typeof scheduleProjectSchema>;
export const scheduleProjectsResponseSchema = z.object({
  projects: z.array(scheduleProjectSchema),
});
export const scheduleListResponseSchema = z.object({ tasks: z.array(scheduleTaskViewSchema) });
export const scheduleDetailResponseSchema = z.object({ task: scheduleTaskViewSchema });
export const scheduleDeliveriesResponseSchema = z.object({
  deliveries: z.array(scheduleDeliveryViewSchema),
  hasMore: z.boolean(),
  historyPruned: z.boolean(),
});
export const scheduleRunResponseSchema = z.object({
  conversationId: z.string(),
  conversationTitle: z.string(),
  deliveredAt: z.number(),
});
export const scheduleDeleteResponseSchema = z.object({ id: z.string(), deleted: z.literal(true) });
export const scheduleClearEndedResponseSchema = z.object({ deleted: z.number() });
export const scheduleEditConversationResponseSchema = z.object({
  conversationId: z.string(),
  created: z.boolean(),
});
export const scheduleConversationTaskResponseSchema = z.object({ task: scheduleTaskViewSchema });
export const scheduleEditConversationBodySchema = z.strictObject({});

const revision = z.number().int().min(1);

export const createScheduleTaskBodySchema = z.strictObject({
  title: z.string(),
  prompt: z.string(),
  timing: timingInputSchema,
  target: scheduleTargetInputSchema,
  agent: agentSchema.nullable().optional(),
  apiProvider: apiProviderSchema.nullable().optional(),
  model: z.string().nullable().optional(),
  edit_conversation_id: z.string().min(1).optional(),
});
export type CreateScheduleTaskBody = z.infer<typeof createScheduleTaskBodySchema>;

export const patchScheduleTaskBodySchema = z
  .strictObject({
    expected_revision: revision,
    title: z.string().optional(),
    prompt: z.string().optional(),
    timing: timingInputSchema.optional(),
    target: scheduleTargetInputSchema.optional(),
    agent: agentSchema.nullable().optional(),
    apiProvider: apiProviderSchema.nullable().optional(),
    model: z.string().nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(
    ({ title, prompt, timing, target, active, agent, apiProvider, model }) =>
      title !== undefined ||
      prompt !== undefined ||
      timing !== undefined ||
      target !== undefined ||
      active !== undefined ||
      agent !== undefined ||
      apiProvider !== undefined ||
      model !== undefined,
    "変える項目を 1 つ以上指定してください。",
  );
export type PatchScheduleTaskBody = z.infer<typeof patchScheduleTaskBodySchema>;

export const runScheduleTaskBodySchema = z.strictObject({ expected_revision: revision });
export const deleteScheduleTaskBodySchema = z.strictObject({ expected_revision: revision });
export const clearEndedScheduleTasksBodySchema = z.preprocess(
  (input) => (input === undefined ? {} : input),
  z.strictObject({}),
);

export const scheduleDeliveriesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value) || Number(value) < 1) {
        ctx.addIssue({
          code: "custom",
          message: "before は正の整数で指定してください。",
        });
        return z.NEVER;
      }
      return Number(value);
    }),
});

export const scheduleRetryBodySchema = z.strictObject({ conversation_id: z.string().min(1) });

export const scheduleDetachBodySchema = z.strictObject({
  conversation_ids: z.array(z.string().min(1)),
});

export const scheduleMessages = {
  notFound: "定期タスクが見つかりません。",
  revisionMismatch: "ほかでタスクが変わりました。最新を読み込んでから、もう一度編集してください。",
  targetUnavailable: "配達先が使えません。配達先を確認してください。",
  noNextOccurrence: "次に実行する時刻がありません。時刻を変えてから再開してください。",
  stateActiveResume: "すでに有効です。",
  statePausedPause: "すでに一時停止しています。",
  stateEndedPause: "終了したタスクは一時停止できません。",
  stateEndedResume: "終了したタスクは再開できません。時刻を変えると有効に戻ります。",
  invalidInput: "入力を確認してください。",
  conversationNotFound: "配達先の会話が見つかりません。",
  conversationClosed: "配達先の会話が終了しています。",
  projectRemoved: "配達先のプロジェクトの登録が解除されています。",
  newOnceNoConversation: "まだ会話を作っていません。",
  editConflict: "ほかでタスクが変わりました。最新を読み込んでから、もう一度編集してください。",
  saveFailed: "保存できませんでした。もう一度お試しください。",
} as const;

export type ScheduleErrorDetails = {
  reason?: string;
  availableAt?: number;
};

export type ScheduleApiError = {
  code: "invalid_input" | "not_found" | "conflict" | "runner_unavailable" | "internal";
  message: string;
  details?: ScheduleErrorDetails;
};
