import { z } from "zod";
import { runStateSchema } from "./events";

export const closeWhileWorkingMessage = "AI が作業中です。止めて閉じるか、やめてください";
export const closeConversationSchema = z.object({ stopIfWorking: z.boolean().default(false) });
export const searchLifecycleQuerySchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
export const listedConversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  runState: runStateSchema,
  closedAt: z.number().nullable(),
  lastActivityAt: z.number(),
});
export const projectConversationsSchema = z.object({
  conversations: listedConversationSchema
    .extend({ threads: z.array(listedConversationSchema) })
    .array(),
});
const searchConversation = listedConversationSchema.extend({
  type: z.literal("conversation"),
  projectId: z.string(),
  scheduleTaskCount: z.number().optional(),
});
export const lifecycleSearchResponseSchema = z.object({
  results: z
    .union([
      searchConversation.extend({ kind: z.literal("chat") }),
      searchConversation.extend({ kind: z.literal("thread"), parentId: z.string() }),
    ])
    .array(),
  truncated: z.boolean(),
});
const failureSchema = z.object({ ok: z.literal(false), error: z.string() });
const available = <S extends z.ZodRawShape>(fields: S) =>
  z.union([z.object({ ...fields, ok: z.literal(true) }), failureSchema]);
export const closingSummarySchema = z.object({
  runState: runStateSchema,
  remaining: z.object({
    uncommitted: available({ items: z.array(z.string()), more: z.number() }).optional(),
    unpushed: available({ count: z.number(), upstream: z.boolean() }).optional(),
    stock: z.object({ questions: z.number(), instructions: z.number() }),
    runningThreads: listedConversationSchema
      .pick({ id: true, title: true, runState: true })
      .array(),
  }),
  git: z.boolean(),
});
export const closedWorktreeSchema = z.object({
  name: z.string(),
  result: z.enum(["removed", "shared", "blocked", "unknown"]),
  message: z.string().nullable(),
  keptBranch: z.object({ name: z.string(), message: z.string() }).nullable(),
});
export const closedConversationSchema = z.object({
  closedAt: z.number(),
  worktree: closedWorktreeSchema.nullable(),
});
export type ListedConversation = z.infer<typeof listedConversationSchema>;
export type ProjectConversations = z.infer<typeof projectConversationsSchema>;
export type LifecycleSearchResponse = z.infer<typeof lifecycleSearchResponseSchema>;
export type SearchResult = LifecycleSearchResponse["results"][number];
export type ClosingSummary = z.infer<typeof closingSummarySchema>;
export type ClosedWorktree = z.infer<typeof closedWorktreeSchema>;
export type ClosedConversation = z.infer<typeof closedConversationSchema>;
