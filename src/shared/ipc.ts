import { apiProviderSchema, agentRevisionSchema, agentSchema } from "./agent";
import { stockSendSchema } from "./stock";
import { applyImprovementsSchema, type ApplyImprovementsInput } from "./api/improvements";
import { z } from "zod";
import { answersSchema, originSchema, runStateSchema } from "./events";
import { timelineInputCommentSchema } from "./progress/schema";
import { timelineAnchorSchema, validTimelineAnchors } from "./progress/draft";
import {
  mergeConversationResultSchema,
  prMergeConversationResultSchema,
  restoreConversationDraftSchema,
} from "./conversation/api";
import { usageWindowsSchema } from "./status-line";
import { outputDecodeSchema } from "./ws";
import {
  clearEndedScheduleTasksBodySchema,
  createScheduleTaskBodySchema,
  deleteScheduleTaskBodySchema,
  patchScheduleTaskBodySchema,
  runScheduleTaskBodySchema,
  scheduleDetachBodySchema,
  scheduleEditConversationBodySchema,
  scheduleRetryBodySchema,
} from "./schedule/api";

export const agentModelsPath = (agent: string, apiProvider?: string) =>
  `/agents/${encodeURIComponent(agent)}/models${apiProvider === undefined ? "" : `?apiProvider=${encodeURIComponent(apiProvider)}`}`;

export const RUNNER_IPC_TIMEOUT_MS = 10_000;
export const RUNNER_IPC_DEADLINE_HEADER = "x-mantra-ipc-deadline";

export const unavailableRunnerError = {
  code: "runner_unavailable",
  message: "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
} as const;

export const statsAggregateInput = z.preprocess(
  (input) => (input === undefined ? {} : input),
  z.strictObject({}),
);

export function runnerCallerCancelled(request: Request, now: () => number) {
  const deadline = Number(request.headers.get(RUNNER_IPC_DEADLINE_HEADER) ?? NaN);
  return () => request.signal.aborted || (Number.isSafeInteger(deadline) && now() >= deadline);
}

export const mergeConversationIpcResponseSchema = mergeConversationResultSchema;
export const prMergeConversationIpcResponseSchema = prMergeConversationResultSchema;
export const runnerApplyImprovementsInput = applyImprovementsSchema;
export type RunnerApplyImprovementsInput = ApplyImprovementsInput;
export type RunnerApplyImprovementsOutput = { runId: string; state: "applying" };

export const startConversationSchema = z.object({
  project_id: z.string().min(1),
  kind: z.enum(["chat", "thread"]),
  cwd: z.string().min(1),
  title: z.string(),
  message: z.string().optional(),
  worktree_id: z.string().nullable().optional(),
  parent_conversation_id: z.string().nullable().optional(),
  worktree_preparing: z.boolean().optional(),
});
export const switchAgentIpcSchema = z
  .strictObject({
    agent: agentSchema,
    api_provider: apiProviderSchema.nullable(),
    model_override: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,100}$/)
      .nullable(),
    expected_revision: agentRevisionSchema,
  })
  .refine(({ agent, api_provider, model_override }) =>
    agent === "claude" ? api_provider !== null : api_provider === null && model_override === null,
  );
export const renameTitleIpcSchema = z.strictObject({ title: z.string() });
export const agentChangeReplySchema = z.object({
  agent: agentSchema,
  api_provider: apiProviderSchema.nullable(),
  model_override: z.string().nullable(),
  agent_revision: agentRevisionSchema,
});

export const sendMessageSchema = z
  .object({
    expected_agent_revision: agentRevisionSchema.optional(),
    receipt_metadata: z.boolean().optional(),
    restore_draft: restoreConversationDraftSchema.optional(),
    stock_ids: z.array(z.string().min(1)).min(1).optional(),
    text: z.string(),
    images: z.array(z.string()),
    interrupt: z.boolean(),
    client_id: z.string().min(1),
    origin: originSchema,
    timeline_comments: z.array(timelineInputCommentSchema).optional(),
    timeline_anchors: z.array(timelineAnchorSchema).optional(),
  })
  .refine(validTimelineAnchors)
  .refine(
    ({ restore_draft, origin, interrupt }) =>
      !restore_draft || (origin === "developer" && !interrupt),
  );
export const forkConversationSchema = z.object({ title: z.string(), kind: z.literal("thread") });
export const answerSchema = z.object({
  request_id: z.string(),
  question_seq: z.number().int().positive().optional(),
  draft_revision: z.number().int().nonnegative().optional(),
  answers: answersSchema,
});
export const checkedAnswerSchema = answerSchema.required({ question_seq: true });
export const permissionSchema = z.object({
  behavior: z.enum(["allow", "deny"]),
  message: z.string().optional(),
});
export const projectStopResponseSchema = z.object({
  stopped_conversation_ids: z.array(z.string()),
});
export const runnerNoticeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("conversation"),
    conversation_id: z.string(),
    seq: z.number().int().nonnegative(),
    type: z.string().optional(),
    run_state: runStateSchema,
    project_id: z.string(),
  }),
  z.object({ kind: z.literal("delta"), conversation_id: z.string(), text: z.string() }),
  z.object({
    kind: z.literal("output_tokens"),
    conversation_id: z.string(),
    tokens: z.number().int().nonnegative(),
    decode: outputDecodeSchema.nullable(),
  }),
  z.object({
    kind: z.literal("conversation_parts"),
    conversation_id: z.string(),
    parts: z.array(
      z.enum([
        "queue",
        "answers",
        "draft",
        "stock",
        "threads",
        "background_tasks",
        "background_wait",
        "status_line",
        "title",
        "stage",
        "pull_requests",
        "merge",
        "timeline",
        "workspace",
      ]),
    ),
  }),
  z.object({ kind: z.literal("usage_windows"), windows: usageWindowsSchema }),
  z.object({ kind: z.literal("project"), project_id: z.string() }),
  z.object({ kind: z.literal("improvement_state") }),
  z.object({ kind: z.literal("improvement"), improvement_id: z.string() }),
  z.object({ kind: z.literal("improvement_apply") }),
  z.object({ kind: z.literal("schedule") }),
  z.object({
    kind: z.literal("conversations_deleted"),
    conversations: z.array(z.object({ conversation_id: z.string(), project_id: z.string() })),
    notifications: z.array(z.object({ conversation_id: z.string(), ids: z.array(z.string()) })),
  }),
  z.object({ kind: z.literal("merge_completed"), conversation_id: z.string() }),
  z.object({
    kind: z.literal("notice"),
    level: z.enum(["info", "error"]),
    message: z.string(),
    conversation_id: z.string().optional(),
  }),
]);
export type RunnerNotice = z.infer<typeof runnerNoticeSchema>;

export const STOCK_SEND_SETTLEMENT_TIMEOUT_MS = 20_000;
export const sendStockIpcSchema = stockSendSchema.omit({ clientRequestId: true }).extend({
  attempt_id: z.uuid().optional(),
});
export type StockSendIpcInput = z.infer<typeof sendStockIpcSchema>;
export const threadProposalIpcResponseSchema = z.strictObject({
  run_state: z.literal("working"),
  proposal_seq: z.number().int().positive().optional(),
});
export const reserveReleaseSchema = z.preprocess(
  (input) => (input === undefined ? {} : input),
  z.strictObject({
    idle_only: z.boolean().optional(),
    only_idle: z.boolean().optional(),
    working_message: z.string().optional(),
  }),
);
export const releaseReservationSchema = z.object({ token: z.string().min(1) });
export const completeReleaseSchema = z.object({ token: z.string().min(1) });
export const scheduleCreateIpcSchema = createScheduleTaskBodySchema.extend({
  actor_conversation_id: z.string().min(1).optional(),
});
export const scheduleEditIpcSchema = patchScheduleTaskBodySchema.extend({
  actor_conversation_id: z.string().min(1).optional(),
});
export const scheduleRunIpcSchema = runScheduleTaskBodySchema;
export const scheduleDeleteIpcSchema = deleteScheduleTaskBodySchema;
export const scheduleClearEndedIpcSchema = clearEndedScheduleTasksBodySchema;
export const scheduleEditConversationIpcSchema = scheduleEditConversationBodySchema;
export const scheduleRetryIpcSchema = scheduleRetryBodySchema;
export const scheduleDetachIpcSchema = scheduleDetachBodySchema;
export const RELEASE_RESERVATION_PREFIX = "runner-release:";
export const endWithdrawalKeyPrefix = "conversation-end-withdraw:";
export const releaseReservationKey = (id: string) => `${RELEASE_RESERVATION_PREFIX}${id}`;
export const retiredUsageTimerKey = (id: string) => `conversation-usage-retired:${id}`;
