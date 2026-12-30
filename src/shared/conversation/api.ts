import {
  apiProviderSchema,
  type ApiProvider,
  agentRevisionSchema,
  agentSchema,
  type Agent,
  modelIdSchema,
} from "../agent";
import { mergeStatusSchema } from "./merge-status";
import { prMergeStatusSchema } from "./pr-merge-status";
import { backgroundWaitKinds, type WaitTaskView } from "../activity/background-wait";
import { publicStatusLineSchema, type PublicStatusLine } from "../status-line";
import { z } from "zod";
import {
  conversationStageEventStages,
  conversationStatuses,
  type ConversationStatus,
} from "../activity/stage";
import {
  answersSchema,
  eventSchema,
  runStateSchema,
  stopReasonSchema,
  type Answers,
  type RunState,
  type StopReason,
} from "../events";
import { timelineInputCommentSchema } from "../progress/schema";
import { queueDraftContent, timelineAnchorSchema, validTimelineAnchors } from "../progress/draft";
import {
  worktreePreparationSchema,
  type WorktreePreparation,
} from "../workspace/worktree-preparation";
import { scheduleTaskSummarySchema, type ScheduleTaskSummary } from "../schedule/task";

export const draftReceiptSchema = z
  .strictObject({
    text: z.string(),
    images: z.array(z.string()),
    timeline_anchors: z.array(timelineAnchorSchema).optional(),
    updatedAt: z.number().int().nonnegative(),
    updatedBy: z.string(),
  })
  .refine(validTimelineAnchors);
export const restoreConversationDraftSchema = z
  .strictObject({
    expected: draftReceiptSchema.nullable(),
    replacement: draftReceiptSchema,
  })
  .refine(
    ({ expected, replacement }) => expected === null || replacement.updatedAt > expected.updatedAt,
  );
export type RestoreConversationDraft = z.infer<typeof restoreConversationDraftSchema>;

export const conversationKindSchema = z.enum(["chat", "thread"]);
export type ConversationKind = z.infer<typeof conversationKindSchema>;

const modelOverrideSchema = modelIdSchema.nullable();
export const switchConversationAgentSchema = z
  .strictObject({
    agent: agentSchema,
    apiProvider: apiProviderSchema.nullable(),
    modelOverride: modelOverrideSchema,
    expectedRevision: agentRevisionSchema,
  })
  .refine(({ agent, apiProvider, modelOverride }) =>
    agent === "claude" ? apiProvider !== null : apiProvider === null && modelOverride === null,
  );
export const changeConversationTitleSchema = z.strictObject({ title: z.string() });
export const setConversationStatusSchema = z.strictObject({
  status: z.enum(conversationStatuses),
});
export const conversationStatusResultSchema = z.strictObject({
  status: z.enum(conversationStatuses),
});
export type ConversationStatusResult = { status: ConversationStatus };
export const mergeConversationResultSchema = z.strictObject({
  result: z.literal("queued"),
  position: z.number().int().positive(),
});
export type MergeConversationResult = z.infer<typeof mergeConversationResultSchema>;
export const prMergeConversationResultSchema = z.strictObject({
  result: z.enum(["started", "resumed"]),
});
export type PrMergeConversationResult = z.infer<typeof prMergeConversationResultSchema>;
export const worktreeRetryResultSchema = z.strictObject({
  result: z.literal("started"),
});
export type WorktreeRetryResult = z.infer<typeof worktreeRetryResultSchema>;
export type ConversationAgentChange = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride: string | null;
  agentRevision: number;
};

export const deliveredMessageSequenceHeader = "X-Mantra-Message-Seq";
export const deliveredMessageRetractableHeader = "X-Mantra-Message-Retractable";
export const messageRetractionWindowMs = 5_000;
export const deliveredMessageSeqSchema = z.coerce.number().int().positive();

export const sendConversationMessageSchema = z
  .object({
    text: z.string().max(100000),
    images: z.array(z.string()).max(20),
    mode: z.enum(["send", "interrupt"]),
    clientMessageId: z.string().min(1),
    timeline_comments: z.array(timelineInputCommentSchema).optional(),
    timeline_anchors: z.array(timelineAnchorSchema).optional(),
    preserveDraft: z.literal(true).optional(),
    stockIds: z.array(z.string().min(1)).min(1).optional(),
    restoreDraft: restoreConversationDraftSchema.optional(),
    expectedAgentRevision: agentRevisionSchema.optional(),
  })
  .refine(validTimelineAnchors)
  .refine(
    ({ restoreDraft, preserveDraft, mode }) =>
      !restoreDraft || (preserveDraft === true && mode === "send"),
  );

export const conversationContentSchema = z.object({
  text: z.string().max(100000),
  images: z.array(z.string().min(1)).max(20),
});
export const startPublicConversationSchema = z.object({
  projectId: z.string().min(1),
  workspace: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("project") }),
    z.object({ kind: z.literal("new_worktree"), name: z.string().optional() }),
    z.object({ kind: z.literal("worktree"), worktreeId: z.string().min(1) }),
  ]),
});
export type ConversationWorkspaceChoice = z.infer<
  typeof startPublicConversationSchema
>["workspace"];
export const editableConversationContentSchema = conversationContentSchema.extend({
  timeline_anchors: z.array(timelineAnchorSchema).optional(),
});
export const saveConversationDraftSchema = editableConversationContentSchema
  .extend({
    clientId: z.string().min(1),
    editedAt: z.number().int().nonnegative(),
    expectedDraft: draftReceiptSchema.optional(),
  })
  .refine(validTimelineAnchors);
export const saveConversationAnswersSchema = z.object({
  questionSeq: z.number().int().positive(),
  answers: answersSchema,
});
export const sendConversationAnswersSchema = z.object({
  questionSeq: z.number().int().positive().optional(),
  confirmUnanswered: z.boolean(),
  confirmedAnswers: answersSchema.optional(),
});
export type SendConversationAnswers = z.infer<typeof sendConversationAnswersSchema>;
export const permissionDecisionSchema = z.object({ decision: z.enum(["allow", "deny"]) });
const queryNumber = (valid: (value: number) => boolean) =>
  z.string().transform((raw, ctx) => {
    if (!/^-?\d+$/.test(raw)) {
      ctx.addIssue({ code: "custom" });
      return z.NEVER;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || !valid(value)) {
      ctx.addIssue({ code: "custom" });
      return z.NEVER;
    }
    return value;
  });
export const eventPageSchema = z
  .object({
    after: queryNumber((value) => value >= 0).optional(),
    before: queryNumber((value) => value >= 1).optional(),
    limit: queryNumber((value) => value >= 1 && value <= 2000).optional(),
  })
  .refine(({ after, before }) => after === undefined || before === undefined)
  .transform(({ after, before, limit }) => ({ after, before, limit: limit ?? 2000 }));
export type ConversationContent = z.infer<typeof editableConversationContentSchema>;
export type ConversationMessage = z.infer<typeof sendConversationMessageSchema>;
export type ConversationDraft = z.infer<typeof draftReceiptSchema>;
export type ConversationDraftRequest = z.infer<typeof saveConversationDraftSchema>;

export function draftReceipt({
  text,
  images,
  timeline_anchors,
  clientId,
  editedAt,
}: ConversationDraftRequest): ConversationDraft {
  return {
    text,
    images,
    ...(timeline_anchors === undefined ? {} : { timeline_anchors }),
    updatedAt: editedAt,
    updatedBy: clientId,
  };
}

export function sameDraftReceipt(
  left: ConversationDraft | null,
  right: ConversationDraft | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.updatedAt === right.updatedAt &&
    left.updatedBy === right.updatedBy &&
    left.text === right.text &&
    left.images.length === right.images.length &&
    left.images.every((id, index) => id === right.images[index]) &&
    JSON.stringify(left.timeline_anchors) === JSON.stringify(right.timeline_anchors)
  );
}
export type PendingAnswers = { questionSeq: number; answers: Answers };
export type PublicConversation = {
  id: string;
  projectId: string;
  projectName: string;
  kind: string;
  parentConversationId: string | null;
  title: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride: string | null;
  resolvedModel?: string | null;
  inheritedModel?: string | null;
  inheritsProjectModel?: boolean;
  agentRevision: number;
  agentSwitchBlocked: string | null;
  cwd: string;
  worktree: { id: string; name: string; branch: string } | null;
  runState: RunState;
  stopReason: StopReason | null;
  resetsAt: number | null;
  lastSeq: number;
  lastReadSeq: number;
  lastPosition: number | null;
  closedAt: number | null;
  ended?: boolean;
  firstEventOrigin?: string | null;
};

export type RelatedConversation = {
  id: string;
  title: string;
  anchorSeq: number;
};
export type ConversationSnapshot = {
  conversation: PublicConversation;
  currentStage: import("../activity/stage").ConversationStageEventStage | null;
  merge: import("./merge-status").MergeStatus | null;
  prMerge: import("./pr-merge-status").PrMergeStatus | null;
  relatedConversations: RelatedConversation[];
  agentSwitchPreview?: { handoff: boolean; discardsAnswers: boolean };
  draft: ConversationDraft | null;
  queue: ConversationQueueItem[];
  pendingAnswers: PendingAnswers | null;
  pendingPermission: { requestId: string; seq: number; toolName: string; summary: string } | null;
  backgroundWait: BackgroundWaitView | null;
  statusLine: PublicStatusLine;
  worktreePreparation: WorktreePreparation | null;
  scheduleTasks?: ScheduleTaskSummary[];
};
export type BackgroundWaitView = { tasks: WaitTaskView[] };
export const backgroundCommandOutputSchema = z.object({
  output: z.string(),
  total_bytes: z.number(),
  truncated: z.boolean(),
});
export type BackgroundCommandOutput = z.infer<typeof backgroundCommandOutputSchema>;
export const backgroundCommandStopSchema = z.object({ stopped: z.literal(true) });
export const conversationCommandsSchema = z.object({
  commands: z.array(z.object({ name: z.string(), description: z.string() })),
  loading: z.boolean(),
});
export type ConversationCommands = z.infer<typeof conversationCommandsSchema>;
export const conversationDirectorySchema = z.object({
  entries: z.array(z.object({ name: z.string(), directory: z.boolean() })),
  truncated: z.boolean(),
  status: z.enum(["listed", "missing", "unreadable"]),
});
export type ConversationDirectory = z.infer<typeof conversationDirectorySchema>;
export type ConversationEventsPage = {
  events: (import("../events").ConversationEvent & {
    seq: number;
    createdAt: number;
  })[];
  lastSeq: number;
  hasMore: boolean;
};

export const scheduleDeliveryContextSchema = z.object({
  task_id: z.string(),
  title: z.string(),
  occurrence_at: z.number(),
});

export const queueDeliveryContextSchema = z.object({
  answerDerived: z.boolean().optional(),
  schedule: scheduleDeliveryContextSchema.optional(),
  stockIds: z.array(z.string()).optional(),
  original: z
    .object({
      text: z.string(),
      images: z.array(z.string()),
      timeline_anchors: z.array(timelineAnchorSchema).optional(),
    })
    .refine(validTimelineAnchors)
    .optional(),
  receipts: z
    .array(
      z.object({
        clientId: z.string(),
        queuedId: z.string(),
        createdAt: z.number().int(),
      }),
    )
    .optional(),
  legacyTexts: z.array(z.string()).optional(),
  queuedIds: z.array(z.string()).optional(),
  guidanceFor: z.array(z.string()).optional(),
  originalRanges: z
    .array(
      z.object({
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export type QueueDeliveryContext = z.infer<typeof queueDeliveryContextSchema>;

export function queuedStockIds(item: {
  deliveryContext?: QueueDeliveryContext;
  stockItemId?: string | null;
}): readonly string[] {
  return item.deliveryContext?.stockIds ?? (item.stockItemId ? [item.stockItemId] : []);
}

export function queuedDraftContent(item: ConversationQueueItem): ConversationContent | null {
  const draft =
    item.deliveryContext && !item.deliveryContext.answerDerived
      ? item.deliveryContext.original
      : item.stockItemId
        ? undefined
        : queueDraftContent(item);
  return draft && (draft.text || draft.images.length) ? draft : null;
}

export type ConversationQueueItem = ConversationContent & {
  id: string;
  position: number;
  stockItemId: string | null;
  deliveryContext?: QueueDeliveryContext;
  clientId: string | null;
  createdAt: number;
  timeline_comments?: import("../progress/schema").TimelineInputComment[];
};

export const publicConversationSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    projectName: z.string(),
    kind: z.string(),
    parentConversationId: z.string().nullable(),
    title: z.string(),
    agent: agentSchema,
    apiProvider: apiProviderSchema.nullable(),
    modelOverride: z.string().nullable().optional(),
    resolvedModel: z.string().nullable().optional(),
    inheritedModel: z.string().nullable().optional(),
    inheritsProjectModel: z.boolean().optional(),
    agentRevision: z.number().optional(),
    agentSwitchBlocked: z.string().nullable().optional(),
    cwd: z.string(),
    worktree: z.object({ id: z.string(), name: z.string(), branch: z.string() }).nullable(),
    runState: runStateSchema,
    stopReason: stopReasonSchema.nullable(),
    resetsAt: z.number().nullable(),
    lastSeq: z.number(),
    lastReadSeq: z.number(),
    lastPosition: z.number().nullable(),
    closedAt: z.number().nullable(),
    ended: z.boolean().optional(),
    firstEventOrigin: z.string().nullable().optional(),
  })
  .passthrough();

const relatedConversationSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    anchorSeq: z.number(),
  })
  .passthrough();

const conversationQueueItemSchema = z
  .object({
    id: z.string(),
    position: z.number(),
    text: z.string(),
    images: z.array(z.string()),
    timeline_anchors: z.array(timelineAnchorSchema).optional(),
    stockItemId: z.string().nullable(),
    deliveryContext: queueDeliveryContextSchema.optional(),
    clientId: z.string().nullable(),
    createdAt: z.number(),
    timeline_comments: z.array(timelineInputCommentSchema).optional(),
  })
  .passthrough();

export const conversationSnapshotSchema = z
  .object({
    conversation: publicConversationSchema,
    currentStage: z.enum(conversationStageEventStages).nullable().optional(),
    merge: mergeStatusSchema.nullable().catch(null),
    prMerge: prMergeStatusSchema.nullable().catch(null),
    relatedConversations: z.array(relatedConversationSchema).optional(),
    agentSwitchPreview: z.object({ handoff: z.boolean(), discardsAnswers: z.boolean() }).optional(),
    draft: draftReceiptSchema.nullable(),
    queue: z.array(conversationQueueItemSchema),
    pendingAnswers: z.object({ questionSeq: z.number(), answers: answersSchema }).nullable(),
    pendingPermission: z
      .object({
        requestId: z.string(),
        seq: z.number(),
        toolName: z.string(),
        summary: z.string(),
      })
      .nullable(),
    backgroundWait: z
      .object({
        tasks: z.array(
          z.object({
            kind: z.enum(backgroundWaitKinds),
            alive: z.boolean(),
            startedAt: z.number(),
            lastActivityAt: z.number().nullable(),
          }),
        ),
      })
      .nullable(),
    statusLine: publicStatusLineSchema.optional(),
    worktreePreparation: worktreePreparationSchema.nullable().optional(),
    scheduleTasks: z.array(scheduleTaskSummarySchema).optional(),
  })
  .passthrough();

export const conversationEventsPageSchema = z
  .object({
    events: z.array(
      z.intersection(eventSchema, z.object({ seq: z.number(), createdAt: z.number() })),
    ),
    lastSeq: z.number(),
    hasMore: z.boolean(),
  })
  .passthrough();

export const sendMessageResponseSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("delivered"), queueItem: z.null() }),
  z.object({ result: z.literal("queued"), queueItem: conversationQueueItemSchema.nullable() }),
]);
export type SendMessageResponse = z.infer<typeof sendMessageResponseSchema>;
