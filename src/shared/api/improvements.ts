import { z } from "zod";
import { designFileSchema } from "./design";
import { lessonsResponse } from "./lessons";

export const improvementKinds = z.enum(["add", "enforce", "strengthen", "praise", "revert"]);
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
export const improvementFileSelectionSchema = z.array(z.string());

export const watchResultSchema = z.object({
  judgedAt: z.number(),
  worsened: z.array(z.object({ metric: z.string(), before: z.number(), after: z.number() })),
  revertError: z.string().nullable(),
  note: z.string().nullable(),
});
export type WatchResult = z.infer<typeof watchResultSchema>;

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
  lessonStatement: z.string(),
  evidenceCount: z.number().int(),
  loosensVerification: z.boolean(),
  state: improvementStates,
  error: z.string().nullable(),
  revertError: z.string().nullable(),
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
  repository: z.string(),
  defaultBranch: z.string(),
  headCommit: z.string(),
  appliedCommit: z.string().nullable(),
  lesson: lessonsResponse.shape.lessons.element,
  files: z.array(designFileSchema),
  rejectReason: z.string().nullable(),
  revisionNote: z.string().nullable(),
  replacedBy: z.string().nullable(),
  watchResult: watchResultSchema.nullable(),
  reverts: z.object({ id: z.string(), title: z.string() }).nullable(),
});
export type ImprovementDetail = z.infer<typeof improvementDetailSchema>;

export const applyImprovementSchema = z.object({ headCommit: z.string().min(1) });
export const rejectImprovementSchema = z.object({
  reason: z
    .string()
    .refine((text) => Array.from(text).length <= 500)
    .nullable(),
});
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
