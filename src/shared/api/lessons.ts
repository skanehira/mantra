import { z } from "zod";
import { turnAgentSchema } from "../events";

export const lessonKinds = z.enum([
  "misunderstood",
  "stop_position",
  "false_done",
  "excess",
  "ignored_fact",
  "scope",
  "skipped_procedure",
  "missing_viewpoint",
  "lost_context",
  "mechanical",
  "side_effect",
  "praised",
  "review_finding",
]);
export const lessonTargets = z.enum(["harness", "personal", "project", "app", "none"]);

export const reviewFindingToolName = "mcp__mantra__report_review_findings";
export const reviewFindingSchema = z.object({
  severity: z.enum(["high", "medium", "decision", "preexisting"]),
  category: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().min(0).optional(),
  summary: z.string().min(1),
  impact: z.string().min(1),
  evidence: z.string().optional(),
  fix_hint: z.object({ approach: z.string().min(1) }).optional(),
  origin: z.string().optional(),
  recurrence_of: z.string().optional(),
});
const statuses = z.enum([
  "merged",
  "proposed",
  "dismissed",
  "recurred",
  "applied",
  "ready",
  "collecting",
]);
const strengths = z.enum(["none", "text", "review", "check"]);
export type LessonStrength = z.infer<typeof strengths>;
export type LessonStatus = z.infer<typeof statuses>;

export const lessonFailureKinds = z.enum([
  "truncated",
  "parse",
  "schema",
  "timeout",
  "connection",
  "execution",
  "request_rejected",
]);
export type LessonFailureKind = z.infer<typeof lessonFailureKinds>;
export const completionFinishReasons = z.enum(["stop", "length"]);
export type CompletionFinishReason = z.infer<typeof completionFinishReasons>;
export const lessonFailureSchema = z.object({
  conversationId: z.string(),
  failures: z.number().int(),
  gaveUpAt: z.number().nullable(),
  lastKind: lessonFailureKinds,
  lastDetail: z.string(),
  lastStopReason: completionFinishReasons.nullable(),
  lastOutputTokens: z.number().int().nullable(),
  lastTextLength: z.number().int().nullable(),
  lastAttempts: z.number().int(),
  lastDurationMs: z.number().int(),
  lastSeq: z.number().int(),
  lastFailedAt: z.number().int(),
});
export type LessonFailure = z.infer<typeof lessonFailureSchema>;

export function redactLessonText(value: string) {
  return value
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[非公開]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非公開]")
    .replace(
      /(?<![A-Za-z0-9])(?:(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})/g,
      "[非公開]",
    );
}

const sentence = z
  .string()
  .trim()
  .min(1)
  .refine((text) => Array.from(text).length <= 200);
const fields = z.strictObject({
  kind: lessonKinds,
  statement: sentence,
  appliesWhen: sentence,
  direction: z.enum(["short", "excess", "none"]),
  ruleStatus: z.enum(["absent", "not_followed", "wrong", "none"]),
  firstFailedStage: z.enum([
    "requirements",
    "design",
    "implementation",
    "test",
    "review",
    "verification",
    "report",
    "question",
    "environment",
    "none",
  ]),
  target: lessonTargets,
});
export type LessonFields = z.infer<typeof fields>;
const validDirection = (row: Pick<LessonFields, "kind" | "direction" | "ruleStatus">) =>
  row.kind === "praised"
    ? row.direction === "none" && row.ruleStatus === "none"
    : row.direction !== "none" && row.ruleStatus !== "none";
export const candidateSchema = fields
  .extend({
    statement: z.string(),
    appliesWhen: z.string().trim().min(1),
    seqFrom: z.number().int(),
    seqTo: z.number().int(),
    flagged: z.boolean(),
    urgency: z.enum(["high", "normal"]),
    note: z.string().trim().min(1),
  })
  .refine(validDirection);
export type LessonCandidate = z.infer<typeof candidateSchema>;

const aiSentence = sentence.transform(redactLessonText);
export const consolidationSchema = z.array(
  z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("attach"), candidate: z.string(), lesson: z.string() }),
    fields
      .extend({
        op: z.literal("create"),
        candidates: z.array(z.string()).min(1),
        statement: aiSentence,
        appliesWhen: aiSentence,
      })
      .refine(validDirection),
    z
      .strictObject({
        op: z.literal("revise"),
        lesson: z.string(),
        statement: aiSentence.optional(),
        appliesWhen: aiSentence.optional(),
      })
      .refine((row) => !!(row.statement || row.appliesWhen)),
    z.strictObject({
      op: z.literal("discard"),
      candidate: z.string(),
      reason: z.string().trim().min(1).transform(redactLessonText),
    }),
  ]),
);
export type LessonAction = z.infer<typeof consolidationSchema>[number];

export const lessonQuerySchema = z.object({
  status: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(statuses))
    .optional(),
  target: lessonTargets.optional(),
  project: z.string().optional(),
});
export type LessonQuery = z.infer<typeof lessonQuerySchema>;
const evidence = z.object({
  id: z.string(),
  conversationId: z.string(),
  conversationTitle: z.string().nullable(),
  seqFrom: z.number().int(),
  seqTo: z.number().int(),
  occurredAt: z.number(),
  flagged: z.boolean(),
  note: z.string(),
  agent: turnAgentSchema.nullable(),
});
export const lessonsResponse = z.object({
  lessons: z.array(
    fields.extend({
      id: z.string(),
      project: z.object({ id: z.string(), name: z.string() }).nullable(),
      status: statuses,
      strength: strengths,
      appliedAt: z.number().nullable(),
      dismissedAt: z.number().nullable(),
      evidence: z.array(evidence),
    }),
  ),
});
export type Lesson = z.infer<typeof lessonsResponse>["lessons"][number];
