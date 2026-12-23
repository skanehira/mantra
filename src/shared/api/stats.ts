import { z } from "zod";

export const statsGroups = ["category", "agent"] as const;
export const statsDays = [1, 7, 30, 90] as const;
export type StatsGroup = (typeof statsGroups)[number];
export type StatsDays = (typeof statsDays)[number];

export const statsQuerySchema = z.object({
  group: z.enum(statsGroups).default("category"),
  days: z
    .enum(["1", "7", "30", "90"])
    .default("7")
    .transform((value) => Number(value) as StatsDays),
  project: z.string().min(1).optional(),
  workspaces: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(z.string().min(1)).min(1).max(100))
    .optional(),
});
export type StatsQuery = z.infer<typeof statsQuerySchema>;

const percentilesSchema = z.strictObject({
  p25: z.number(),
  p50: z.number(),
  p75: z.number(),
  p90: z.number(),
});
const partsSchema = z.strictObject({
  think: z.number(),
  tool: z.number(),
  agent: z.number().optional(),
  developer: z.number().optional(),
  background: z.number().optional(),
  stopped: z.number().optional(),
});
const conversationRef = {
  conversationId: z.string(),
  conversationTitle: z.string(),
  seq: z.number().nullable(),
};
export const statsCallSchema = z.strictObject({
  ...conversationRef,
  seq: z.number(),
  tool: z.string(),
  text: z.string(),
  count: z.number(),
  durationMs: z.number(),
});
export const statsItemSchema = z.strictObject({
  ...conversationRef,
  title: z.string(),
  durationMs: z.number(),
  tokens: z.number(),
  endedAt: z.number(),
  parts: partsSchema,
});
export const statsRowSchema = z.strictObject({
  key: z.string(),
  name: z.string(),
  count: z.number(),
  durationMs: z.number(),
  tokens: z.number(),
  percentiles: percentilesSchema,
  previous: z
    .strictObject({ count: z.number(), percentiles: percentilesSchema.nullable() })
    .nullable(),
  maxMs: z.number(),
  parts: partsSchema,
  calls: z.array(statsCallSchema),
  items: z.array(statsItemSchema),
});
export const statsResponseSchema = z.strictObject({
  group: z.enum(statsGroups),
  from: z.number(),
  to: z.number(),
  aggregatedAt: z.number().nullable(),
  total: z.strictObject({
    count: z.number(),
    durationMs: z.number(),
    previousDurationMs: z.number().nullable(),
    tokens: z.number(),
  }),
  unknownCount: z.number(),
  noRecordCount: z.number(),
  rows: z.array(statsRowSchema),
});
export const statsAggregateResponseSchema = z.strictObject({});
export type Percentiles = z.infer<typeof percentilesSchema>;
export type StatsParts = z.infer<typeof partsSchema>;
export type StatsCall = z.infer<typeof statsCallSchema>;
export type StatsItem = z.infer<typeof statsItemSchema>;
export type StatsRow = z.infer<typeof statsRowSchema>;
export type StatsResponse = z.infer<typeof statsResponseSchema>;
