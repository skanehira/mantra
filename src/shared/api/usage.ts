import { z } from "zod";
import { legacyAgentSchema } from "../agent";

export const usagePurposeSchema = z.enum([
  "title",
  "task_category",
  "timeline_report",
  "lesson_extract",
  "lesson_consolidate",
  "improvement",
  "harness_diff",
  "other",
]);
export type UsagePurpose = z.infer<typeof usagePurposeSchema>;

const totals = z.object({
  tokens5h: z.number(),
  tokens7d: z.number(),
});
export const usageModelProviderSchema = z
  .enum(["default", "ollama-cloud", "fireworks", "openai"])
  .nullable();
export const rateLimitReadingSchema = z.object({
  status: z.enum(["allowed", "allowed_warning", "rejected"]),
  resetsAt: z.number().nullable(),
  overageStatus: z.string().nullable(),
  observedAt: z.number(),
});
export const usageResponseSchema = z.object({
  rateLimit: rateLimitReadingSchema
    .omit({ overageStatus: true })
    .extend({
      usingOverage: z.boolean(),
    })
    .nullable(),
  now: z.number(),
  models: z.array(
    totals.extend({
      provider: usageModelProviderSchema,
      model: z.string().nullable(),
    }),
  ),
  agents: z.array(
    z.object({
      agent: legacyAgentSchema.nullable(),
      total: totals,
      conversations: totals,
      subagents: totals,
      appCalls: totals.extend({
        purposes: z.array(totals.extend({ purpose: usagePurposeSchema })),
      }),
    }),
  ),
  projects: z.array(
    z.object({
      projectId: z.string(),
      name: z.string(),
      total: totals,
      conversations: z.array(totals.extend({ conversationId: z.string(), title: z.string() })),
    }),
  ),
});
export type UsageReport = z.infer<typeof usageResponseSchema>;
export type UsageTotals = z.infer<typeof totals>;
export type UsageRateLimit = NonNullable<UsageReport["rateLimit"]>;
