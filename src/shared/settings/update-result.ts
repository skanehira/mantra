import { z } from "zod";

export const commitIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const updateResultSchema = z.object({
  target: commitIdSchema,
  from: commitIdSchema,
  at: z.number().int().nonnegative(),
  reason: z.string(),
});

export type UpdateResult = z.infer<typeof updateResultSchema>;

export const updateResultFileName = "update-result.json";
