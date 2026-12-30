import { z } from "zod";
import { agentSchema, apiProviderSchema } from "../agent";
import { lessonsResponse } from "./lessons";

export const improvementSources = z.enum(["lessons", "criteria"]);
export type ImprovementSource = z.infer<typeof improvementSources>;
export const improvementTargets = z.enum(["harness", "personal", "project", "app"]);
export type ImprovementTarget = z.infer<typeof improvementTargets>;
export const improvementStates = z.enum(["open", "adopted", "applying", "applied", "rejected"]);
export type ImprovementState = z.infer<typeof improvementStates>;
export const improvementKinds = z.enum(["add", "enforce", "strengthen", "praise"]);
export type ImprovementKind = z.infer<typeof improvementKinds>;
export const improvementSkipReasons = z.enum(["duplicate", "project_specific", "rule_exists"]);
export type ImprovementSkipReason = z.infer<typeof improvementSkipReasons>;
export const commitTypes = z.enum([
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "test",
  "chore",
  "perf",
]);
export type CommitType = z.infer<typeof commitTypes>;
export const changeTypes = z.enum(["behavioral", "structural"]);
export type ChangeType = z.infer<typeof changeTypes>;
export const commentAuthors = z.enum(["developer", "ai"]);
export type CommentAuthor = z.infer<typeof commentAuthors>;
export const applyRunStates = z.enum(["applying", "done", "failed"]);
export type ApplyRunState = z.infer<typeof applyRunStates>;

const filePath = z.string().trim().min(1);
export const improvementEditSchema = z.discriminatedUnion("op", [
  z.strictObject({
    path: filePath,
    op: z.literal("replace"),
    old: z.string().min(1),
    new: z.string(),
  }),
  z.strictObject({ path: filePath, op: z.literal("create"), content: z.string() }),
  z.strictObject({ path: filePath, op: z.literal("delete") }),
]);
export type ImprovementEdit = z.infer<typeof improvementEditSchema>;

export const maxTitleLength = 72;
export const maxBodyLength = 1000;
export const maxRejectReasonLength = 500;
export const maxMessageLength = 2000;
export const maxQuoteLines = 200;
export const maxQuoteCharacters = 20_000;
export const quoteLimitMessage = "引用は 200 行、20,000 文字までにしてください";
export const quoteInvalidMessage = "引用の形を確認してください。";

const titleText = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= maxTitleLength, "題は 72 文字までにしてください。");
const bodyText = z
  .string()
  .trim()
  .min(1)
  .refine(
    (text) => Array.from(text).length <= maxBodyLength,
    "本文は 1,000 文字までにしてください。",
  );
const messageText = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= maxMessageLength, "2,000 文字までにしてください。");

export const improvementProposalSchema = z.strictObject({
  title: titleText,
  body: bodyText,
  commitType: commitTypes,
  changeType: changeTypes,
  loosensVerification: z.boolean(),
  justification: z.string().trim().min(1).nullable(),
  edits: z.array(improvementEditSchema).min(1),
});
export type ImprovementProposal = z.infer<typeof improvementProposalSchema>;

const skipReasonText = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= 300, "理由は 300 文字までにしてください。");

export const improvementSkipSchema = z.strictObject({
  skip: improvementSkipReasons,
  duplicateOf: z.string().nullable(),
  path: z.string().nullable(),
  reason: skipReasonText,
});
export type ImprovementSkip = z.infer<typeof improvementSkipSchema>;

export const ruleExistsSkipSchema = z.strictObject({
  skip: z.literal("rule_exists"),
  path: z.string().nullable(),
  reason: skipReasonText,
});

export const improvementGroupActionSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("attach"),
    lessons: z.array(z.string().min(1)).min(1),
    improvement: z.string().min(1),
  }),
  z.strictObject({ op: z.literal("create"), lessons: z.array(z.string().min(1)).min(1) }),
  improvementSkipSchema.extend({
    op: z.literal("skip"),
    lesson: z.string().min(1),
  }),
]);
export type ImprovementGroupAction = z.infer<typeof improvementGroupActionSchema>;

export const editOutcomeSchema = z.object({
  title: titleText.nullable(),
  body: bodyText.nullable(),
  loosensVerification: z.boolean(),
  justification: z.string().trim().min(1).nullable(),
  edits: z.array(improvementEditSchema).nullable(),
});
export type EditOutcome = z.infer<typeof editOutcomeSchema>;

export const commentReplySchema = z.strictObject({
  reply: messageText,
  edits: z.array(improvementEditSchema).nullable(),
  title: titleText.nullable(),
  body: bodyText.nullable(),
  loosensVerification: z.boolean(),
  justification: z.string().trim().min(1).nullable(),
});
export type CommentReply = z.infer<typeof commentReplySchema>;

export const reapplyOutcomeSchema = z.strictObject({
  comment: messageText,
  loosensVerification: z.boolean(),
  justification: z.string().trim().min(1).nullable(),
  edits: z.array(improvementEditSchema).min(1),
});
export type ReapplyOutcome = z.infer<typeof reapplyOutcomeSchema>;

export const criteriaOutcomeSchema = z.union([
  z.strictObject({ change: z.literal(false) }),
  z.strictObject({
    change: z.literal(true),
    title: titleText,
    body: bodyText,
    commitType: commitTypes,
    changeType: changeTypes,
    edits: z.array(improvementEditSchema).min(1),
  }),
]);
export type CriteriaOutcome = z.infer<typeof criteriaOutcomeSchema>;

export const diffFileSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  binary: z.boolean(),
  hunks: z.array(
    z.object({
      oldStart: z.number().int().nonnegative(),
      oldLines: z.number().int().nonnegative(),
      newStart: z.number().int().nonnegative(),
      newLines: z.number().int().nonnegative(),
      lines: z.array(
        z.object({
          kind: z.enum(["add", "del", "ctx"]),
          oldNo: z.number().int().positive().nullable(),
          newNo: z.number().int().positive().nullable(),
          text: z.string(),
        }),
      ),
    }),
  ),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

export function quoteCharacterCount(lines: readonly string[]): number {
  return Array.from(lines.join("\n")).length;
}

const quotePath = z.string().trim().min(1);
const quoteLineNumber = z.number().int().min(1);
const quoteShapeLines = z.array(z.string()).min(1);

const quoteShapeSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("diff"),
    path: quotePath,
    start: quoteLineNumber,
    end: quoteLineNumber,
    lines: quoteShapeLines,
  }),
  z.strictObject({
    source: z.literal("file"),
    path: quotePath,
    start: quoteLineNumber,
    end: quoteLineNumber,
    lines: quoteShapeLines,
  }),
  z.strictObject({ source: z.literal("background"), lines: quoteShapeLines }),
]);
export type ImprovementQuote = z.infer<typeof quoteShapeSchema>;
export type ImprovementQuoteSource = ImprovementQuote["source"];

export const improvementQuoteSchema = quoteShapeSchema.superRefine((quote, context) => {
  if (quote.lines.length > maxQuoteLines || quoteCharacterCount(quote.lines) > maxQuoteCharacters)
    context.addIssue({ code: "custom", message: quoteLimitMessage });
});

export const improvementCommentSchema = z.object({
  id: z.string(),
  author: commentAuthors,
  body: z.string(),
  quote: improvementQuoteSchema.nullable(),
  changedDiff: z.boolean(),
  failed: z.boolean(),
  createdAt: z.number(),
});
export type ImprovementComment = z.infer<typeof improvementCommentSchema>;

export const improvementFailureMessageSchema = z.object({
  id: z.string(),
  author: commentAuthors,
  body: z.string(),
  changedDiff: z.boolean(),
  failed: z.boolean(),
  createdAt: z.number(),
});
export type ImprovementFailureMessage = z.infer<typeof improvementFailureMessageSchema>;

export const improvementFileLineSchema = z.object({
  kind: z.enum(["add", "del", "ctx"]),
  lineNo: z.number().int().positive(),
  text: z.string(),
});
export type ImprovementFileLine = z.infer<typeof improvementFileLineSchema>;

export const improvementFileSchema = z.object({
  path: z.string(),
  binary: z.boolean(),
  tooLarge: z.boolean(),
  lines: z.array(improvementFileLineSchema),
});
export type ImprovementFile = z.infer<typeof improvementFileSchema>;

export const improvementJudgmentSchema = z.object({
  improvementId: z.string(),
  title: z.string(),
  reason: z.string(),
  rejectedAt: z.number(),
});
export type ImprovementJudgment = z.infer<typeof improvementJudgmentSchema>;

export const lineRangeSchema = z.object({ start: z.number().int(), end: z.number().int() });
export type LineRange = z.infer<typeof lineRangeSchema>;

export const improvementFailureSchema = z.object({
  repository: z.string(),
  path: z.string().nullable(),
  range: lineRangeSchema.nullable(),
  itemId: z.string().nullable(),
  reason: z.string(),
});
export type ImprovementFailure = z.infer<typeof improvementFailureSchema>;

export const improvementSessionRecordSchema = z.object({
  id: z.string(),
  agent: agentSchema,
  apiProvider: apiProviderSchema.nullable(),
  model: z.string(),
  criteriaTip: z.string(),
  diffHash: z.string(),
});
export type ImprovementSessionRecord = z.infer<typeof improvementSessionRecordSchema>;

export const improvementFailureSessionRecordSchema = z.object({
  id: z.string(),
  agent: agentSchema,
  apiProvider: apiProviderSchema.nullable(),
  model: z.string(),
  criteriaTip: z.string(),
  diffHashes: z.array(z.object({ improvementId: z.string(), diffHash: z.string() })),
});
export type ImprovementFailureSessionRecord = z.infer<typeof improvementFailureSessionRecordSchema>;

export const improvementItemViewSchema = z.object({
  id: z.string(),
  path: z.string(),
  conflictResolved: z.boolean(),
  replying: z.boolean(),
  error: z.string().nullable(),
  range: lineRangeSchema,
  diff: diffFileSchema,
  comments: z.array(improvementCommentSchema),
});
export type ImprovementItemView = z.infer<typeof improvementItemViewSchema>;

export const improvementLessonSchema = lessonsResponse.shape.lessons.element.extend({
  improvementKind: improvementKinds,
});
export type ImprovementLesson = z.infer<typeof improvementLessonSchema>;

export const improvementSchema = z.object({
  id: z.string(),
  source: improvementSources,
  target: improvementTargets,
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  title: z.string(),
  body: z.string(),
  justification: z.string().nullable(),
  repository: z.string(),
  repositoryPath: z.string(),
  defaultBranch: z.string(),
  diffHash: z.string(),
  state: improvementStates,
  rejectReason: z.string().nullable(),
  loosensVerification: z.boolean(),
  why: z.string(),
  cautions: z.array(z.tuple([z.string(), z.string()])),
  createdAt: z.number(),
  appliedCommit: z.string().nullable(),
  lessons: z.array(improvementLessonSchema),
  judgments: z.array(improvementJudgmentSchema),
  items: z.array(improvementItemViewSchema),
});
export type Improvement = z.infer<typeof improvementSchema>;
export type ImprovementDetail = Improvement;

export const lastApplySchema = z.object({
  id: z.string(),
  state: applyRunStates,
  appliedCount: z.number().int(),
  failures: z.array(improvementFailureSchema),
  messages: z.array(improvementFailureMessageSchema),
  replying: z.boolean(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  closedAt: z.number().nullable(),
});
export type LastApply = z.infer<typeof lastApplySchema>;

export const closeApplyResponseSchema = z.object({ closedAt: z.number() });
export type CloseApplyResponse = z.infer<typeof closeApplyResponseSchema>;

export const unconsumedConversationsSchema = z.strictObject({
  count: z.number().int().nonnegative(),
});
export type UnconsumedConversations = z.infer<typeof unconsumedConversationsSchema>;

export const improvementsResponseSchema = z.object({
  improvements: z.array(improvementSchema),
  lastApply: lastApplySchema.nullable(),
});
export type ImprovementsResponse = z.infer<typeof improvementsResponseSchema>;

export const improvementsQuerySchema = z.object({
  state: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(improvementStates))
    .optional(),
});

export const adoptImprovementSchema = z.strictObject({ adopted: z.boolean() });
export const rejectImprovementSchema = z.strictObject({ reason: z.string() });
export const commentImprovementItemSchema = z.strictObject({
  body: z.string(),
  quote: improvementQuoteSchema.nullable().optional(),
});
export type CommentImprovementInput = z.infer<typeof commentImprovementItemSchema>;
export const failureMessageSchema = z.strictObject({ body: z.string() });
export const applyImprovementsSchema = z.strictObject({
  improvements: z
    .array(z.strictObject({ improvementId: z.string().min(1), diffHash: z.string().min(1) }))
    .min(1),
  retryRunId: z.string().min(1).optional(),
});
export type ApplyImprovementsInput = z.infer<typeof applyImprovementsSchema>;

export function validatedItemText(
  body: unknown,
  field: "reason" | "body",
): { value: string } | { error: string } {
  const parsed = (
    field === "reason" ? rejectImprovementSchema : commentImprovementItemSchema
  ).safeParse(body);
  if (!parsed.success) return { error: "本文を文で書いてください。" };
  const raw = "reason" in parsed.data ? parsed.data.reason : parsed.data.body;
  const max = field === "reason" ? maxRejectReasonLength : maxMessageLength;
  if (raw.trim() === "")
    return {
      error: field === "reason" ? "却下の理由を書いてください。" : "コメントを書いてください。",
    };
  if (Array.from(raw).length > max)
    return {
      error:
        field === "reason"
          ? "却下の理由は 500 文字までにしてください。"
          : "コメントは 2,000 文字までにしてください。",
    };
  return { value: raw };
}

export function validatedCommentInput(
  body: unknown,
): { value: { body: string; quote: ImprovementQuote | null } } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return { error: "コメントを書いてください。" };
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "body" && key !== "quote"))
    return { error: "コメントを書いてください。" };
  if (typeof record.body !== "string") return { error: "コメントを書いてください。" };
  if (record.body.trim() === "") return { error: "コメントを書いてください。" };
  if (Array.from(record.body).length > maxMessageLength)
    return { error: "コメントは 2,000 文字までにしてください。" };
  const rawQuote = record.quote ?? null;
  if (rawQuote === null) return { value: { body: record.body, quote: null } };
  const shape = quoteShapeSchema.safeParse(rawQuote);
  if (!shape.success) return { error: quoteInvalidMessage };
  if (
    shape.data.lines.length > maxQuoteLines ||
    quoteCharacterCount(shape.data.lines) > maxQuoteCharacters
  )
    return { error: quoteLimitMessage };
  return { value: { body: record.body, quote: shape.data } };
}

export const manualRoundRequestSchema = z.strictObject({
  pickLimit: z.number().int().min(1).optional(),
});
export type ManualRoundRequest = z.infer<typeof manualRoundRequestSchema>;
export const manualRoundInvalidMessage = "拾う会話の件数は 1 以上の整数で指定してください";

export const retryRoundRequestSchema = z.strictObject({});
export type RetryRoundRequest = z.infer<typeof retryRoundRequestSchema>;
export const retryRoundInvalidMessage = "やり直しの回の要求は本文を空にするか `{}` にしてください";

export const roundKinds = z.enum(["daily", "urgent", "manual", "retry"]);
export type RoundKindName = z.infer<typeof roundKinds>;
export const roundSteps = z.enum(["pick", "summarize", "propose"]);
export type RoundStepName = z.infer<typeof roundSteps>;
export const roundStepStates = z.enum(["done", "doing", "interrupted", "pending", "skipped"]);
export type RoundStepState = z.infer<typeof roundStepStates>;

export const improvementRoundEventKinds = z.enum([
  "step_started",
  "step_finished",
  "picked",
  "pick_failed",
  "summarized",
  "summarize_failed",
  "proposal_created",
  "proposal_attached",
  "lesson_skipped",
  "proposal_failed",
  "criteria_changed",
  "criteria_unchanged",
  "criteria_failed",
]);
export type ImprovementRoundEventKind = z.infer<typeof improvementRoundEventKinds>;

export const improvementEventKinds = z.enum([
  "created",
  "lessons_added",
  "adopted",
  "unadopted",
  "rejected",
  "apply_started",
  "apply_succeeded",
  "apply_failed",
  "conflict_resolved",
  "diff_fixed",
]);
export type ImprovementEventKind = z.infer<typeof improvementEventKinds>;

const roundEventFields = { id: z.string(), at: z.number() };
export const roundEventSchema = z.discriminatedUnion("kind", [
  z.object({
    ...roundEventFields,
    kind: z.literal("picked"),
    conversationId: z.string(),
    title: z.string().nullable(),
    candidates: z.number().int(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("pick_failed"),
    conversationId: z.string(),
    title: z.string().nullable(),
    reason: z.string(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("summarized"),
    candidates: z.number().int(),
    lessons: z.number().int(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("summarize_failed"),
    candidates: z.number().int(),
    reason: z.string(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("proposal_created"),
    improvementId: z.string(),
    title: z.string(),
    lessons: z.number().int(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("proposal_attached"),
    improvementId: z.string(),
    title: z.string(),
    lessons: z.number().int(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("lesson_skipped"),
    lessonId: z.string(),
    statement: z.string(),
    reason: z.string(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("proposal_failed"),
    lesson: z.string().nullable(),
    lessons: z.number().int().nullable(),
    reason: z.string(),
  }),
  z.object({
    ...roundEventFields,
    kind: z.literal("criteria_changed"),
    improvementId: z.string(),
    title: z.string(),
  }),
  z.object({ ...roundEventFields, kind: z.literal("criteria_unchanged") }),
  z.object({
    ...roundEventFields,
    kind: z.literal("criteria_failed"),
    reason: z.string(),
  }),
]);
export type RoundEvent = z.infer<typeof roundEventSchema>;

export const roundProgressStepSchema = z.object({
  step: roundSteps,
  state: roundStepStates,
  done: z.number().int(),
  total: z.number().int(),
});
export type RoundProgressStep = z.infer<typeof roundProgressStepSchema>;

export const improvementRoundProgressSchema = z.object({
  kind: roundKinds,
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  running: z.boolean(),
  error: z.string().nullable(),
  steps: z.array(roundProgressStepSchema),
  events: z.array(roundEventSchema),
});
export type ImprovementRoundProgress = z.infer<typeof improvementRoundProgressSchema>;

export const improvementSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  source: improvementSources,
  target: improvementTargets,
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  repository: z.string(),
  state: improvementStates,
});
export type ImprovementSummary = z.infer<typeof improvementSummarySchema>;

export const improvementEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("created"), lessons: z.number().int().nullable() }),
  z.object({ kind: z.literal("lessons_added"), lessons: z.number().int() }),
  z.object({ kind: z.literal("adopted") }),
  z.object({ kind: z.literal("unadopted") }),
  z.object({ kind: z.literal("rejected"), reason: z.string() }),
  z.object({ kind: z.literal("apply_started"), count: z.number().int() }),
  z.object({ kind: z.literal("apply_succeeded"), count: z.number().int() }),
  z.object({ kind: z.literal("apply_failed"), failures: z.array(improvementFailureSchema) }),
  z.object({ kind: z.literal("conflict_resolved"), path: z.string() }),
  z.object({ kind: z.literal("diff_fixed"), path: z.string() }),
]);
export type ImprovementEvent = z.infer<typeof improvementEventSchema>;

export const proposalEventSchema = z.object({
  id: z.string(),
  at: z.number(),
  improvement: improvementSummarySchema,
  event: improvementEventSchema,
});
export type ProposalEvent = z.infer<typeof proposalEventSchema>;

export const improvementsProgressSchema = z.object({
  round: improvementRoundProgressSchema.nullable(),
  proposalEvents: z.array(proposalEventSchema),
  proposalEventsMore: z.boolean(),
});
export type ImprovementsProgress = z.infer<typeof improvementsProgressSchema>;

export const improvementErrors = {
  notFound: { code: "not_found", message: "改善案が見つかりません。" },
  itemNotFound: { code: "not_found", message: "変更の単位が見つかりません。" },
  runNotFound: { code: "not_found", message: "反映の回が見つかりません。" },
  changed: {
    code: "conflict",
    message: "改善案が変わりました。読み直して、もう一度確かめてください",
  },
  replying: {
    code: "conflict",
    message: "AI が返信しています。終わるまで待ってください",
  },
  applying: {
    code: "conflict",
    message: "変更を反映しています。終わるまで待ってください",
  },
  rebasing: {
    code: "conflict",
    message: "改善案を最新の内容に合わせています。終わるまで待ってください",
  },
  migrating: {
    code: "conflict",
    message: "改善案を新しい形に移行しています。終わるまで待ってください",
  },
  pending: {
    code: "conflict",
    message: "反映していない改善案があります。すべて反映するか却下してから、もう一度始めてください",
  },
  applyRunning: {
    code: "conflict",
    message: "反映しています。終わるまで待ってください",
  },
  removedProject: {
    code: "conflict",
    message: "直す先のプロジェクトの登録を解除しています。",
  },
  roundRunning: {
    code: "conflict",
    message: "回が動いています。終わってから、もう一度始めてください",
  },
  disabled: {
    code: "conflict",
    message: "改善を止めているときは、拾う会話の件数を入れてください",
  },
  retryNothing: {
    code: "conflict",
    message: "作れなかった改善案はありません",
  },
  itemUnavailable: { code: "conflict", message: "この改善案は操作できません。" },
  runNotFailed: { code: "conflict", message: "失敗した反映ではありません。" },
} as const;
