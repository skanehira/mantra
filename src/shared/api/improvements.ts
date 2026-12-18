import { z } from "zod";
import { lessonsResponse } from "./lessons";

export const improvementKinds = z.enum(["add", "enforce", "strengthen", "praise"]);
export type ImprovementKind = z.infer<typeof improvementKinds>;
export const improvementStates = z.enum([
  "open",
  "applying",
  "applied",
  "failed",
  "rejected",
  "superseded",
]);
export type ImprovementState = z.infer<typeof improvementStates>;
export const improvementTargets = z.enum(["harness", "personal", "project"]);
export type ImprovementTarget = z.infer<typeof improvementTargets>;
export const improvementStages = z.enum(["extract", "consolidate", "propose"]);
export type ImprovementStage = z.infer<typeof improvementStages>;
export const rejectCategories = z.enum(["duplicate", "project_specific", "rule_exists"]);
export type RejectCategory = z.infer<typeof rejectCategories>;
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
export const improvementProposalSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .refine((text) => Array.from(text).length <= 72, "題は 72 文字までにしてください。"),
  body: z
    .string()
    .trim()
    .min(1)
    .refine((text) => Array.from(text).length <= 1000, "本文は 1,000 文字までにしてください。"),
  loosensVerification: z.boolean(),
  justification: z.string().trim().min(1).nullable(),
  edits: z.array(improvementEditSchema).min(1),
});
export type ImprovementProposal = z.infer<typeof improvementProposalSchema>;
export const improvementSkipSchema = z.strictObject({
  skip: rejectCategories,
  duplicateOf: z.string().nullable(),
  path: z.string().nullable(),
  reason: z
    .string()
    .trim()
    .min(1)
    .refine((text) => Array.from(text).length <= 300, "理由は 300 文字までにしてください。"),
});
export type ImprovementSkip = z.infer<typeof improvementSkipSchema>;
export const improvementCheckSchema = z.union([
  z.strictObject({ keep: z.literal(true) }),
  improvementSkipSchema,
]);
export const improvementFileSelectionSchema = z.array(z.string());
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

export const improvementsQuerySchema = z.object({
  state: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(improvementStates))
    .optional(),
});

export const improvementItemSchema = z.object({
  id: z.string(),
  kind: improvementKinds,
  target: improvementTargets,
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  title: z.string(),
  repository: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  headCommit: z.string().nullable(),
  lessonStatement: z.string().nullable(),
  evidenceCount: z.number().int(),
  loosensVerification: z.boolean(),
  state: improvementStates,
  error: z.string().nullable(),
  regenerating: z.boolean(),
  createdAt: z.number(),
});
export type ImprovementItem = z.infer<typeof improvementItemSchema>;
export const improvementsResponseSchema = z.object({
  improvements: z.array(improvementItemSchema),
});

export const improvementDetailSchema = improvementItemSchema.extend({
  body: z.string(),
  justification: z.string().nullable(),
  appliedCommit: z.string().nullable(),
  lesson: lessonsResponse.shape.lessons.element.nullable(),
  files: z.array(diffFileSchema),
  rejectReason: z.string().nullable(),
  rejectCategory: rejectCategories.nullable(),
  rejectedBy: z.enum(["developer", "ai"]).nullable(),
  duplicateOf: z.object({ id: z.string(), title: z.string() }).nullable(),
  revisionNote: z.string().nullable(),
  replacedBy: z.string().nullable(),
});
export type ImprovementDetail = z.infer<typeof improvementDetailSchema>;

export const applyImprovementSchema = z.object({ headCommit: z.string().min(1).nullable() });
export const maxApplyItems = 100;
export const applyImprovementsSchema = z.object({
  items: z
    .array(z.object({ id: z.string().min(1), headCommit: z.string().min(1) }))
    .min(1)
    .max(maxApplyItems)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
});
export const rejectImprovementSchema = z.object({ reason: z.string().nullable() });

export function rejectReasonFor(body: unknown): { reason: string } | { error: string } {
  const parsed = rejectImprovementSchema.safeParse(body);
  if (!parsed.success) return { error: "却下の理由を文で書いてください。" };
  const { reason } = parsed.data;
  if (reason !== null && Array.from(reason).length > 500)
    return { error: "却下の理由は 500 文字までにしてください。" };
  if (reason === null || reason.trim() === "") return { error: "却下の理由を書いてください。" };
  return { reason };
}
export const regenerateImprovementSchema = z.object({
  note: z.string().refine((text) => text.trim().length > 0 && Array.from(text).length <= 2000),
});

export const improvementErrors = {
  notFound: { code: "not_found", message: "改善案が見つかりません。" },
  changed: {
    code: "conflict",
    message: "改善案が変わりました。読み直して、もう一度確かめてください。",
  },
  regenerating: { code: "conflict", message: "作り直しています。できるまで待ってください" },
  roundRunning: {
    code: "conflict",
    message: "回が動いています。終わってから、もう一度始めてください",
  },
  disabled: {
    code: "conflict",
    message: "改善を止めています。設定の画面で動かしてから始めてください",
  },
} as const;

export function duplicateOfReason(reason: string | null) {
  return reason?.match(/\(重複の相手: ([^)]+)\)$/)?.[1] ?? null;
}
