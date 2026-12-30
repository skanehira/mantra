import { z } from "zod";
import { runStateSchema } from "../events";
export const worktreeItemSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  origin: z.enum(["main", "user"]),
  conversations: z.array(
    z.object({
      id: z.string(),
      title: z.string().nullable(),
      runState: runStateSchema,
    }),
  ),
  uncommittedCount: z.number().int().nonnegative(),
  uncommittedSample: z.array(z.string()).max(5),
  unpushedCount: z.number().int().nonnegative(),
  locked: z.string().nullable(),
  missing: z.boolean(),
  terminalId: z.string().nullable(),
});
export const worktreeListSchema = z.object({ worktrees: z.array(worktreeItemSchema) });
export type WorktreeItem = z.infer<typeof worktreeItemSchema>;
