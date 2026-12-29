import { z } from "zod";
import { runStateSchema } from "./events";
import { conversationStageEventStages } from "./activity/stage";

export const completeWhileWorkingMessage = "AI が作業中です。止めて完了にするか、やめてください";
export const withdrawWhileWorkingMessage = "AI が作業中です。止めて取り下げるか、やめてください";
export const endConversationSchema = z.object({ stopIfWorking: z.boolean().default(false) });
export const searchLifecycleQuerySchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const listedBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  runState: runStateSchema,
  lastActivityAt: z.number(),
});
const stageSchema = z.enum(conversationStageEventStages);
export const listedConversationSchema = listedBaseSchema.extend({ stage: stageSchema });
export const listedThreadSchema = listedBaseSchema.extend({ closedAt: z.number().nullable() });
export const projectConversationsSchema = z.object({
  conversations: listedConversationSchema.extend({ threads: z.array(listedThreadSchema) }).array(),
});
const searchConversation = z.object({
  type: z.literal("conversation"),
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  runState: runStateSchema,
  lastActivityAt: z.number(),
  scheduleTaskCount: z.number().optional(),
});
export const lifecycleSearchResponseSchema = z.object({
  results: z
    .union([
      searchConversation.extend({ kind: z.literal("chat"), stage: stageSchema }),
      searchConversation.extend({
        kind: z.literal("thread"),
        parentId: z.string(),
        closedAt: z.number().nullable(),
      }),
    ])
    .array(),
  truncated: z.boolean(),
});
const failureSchema = z.object({ ok: z.literal(false), error: z.string() });
const available = <S extends z.ZodRawShape>(fields: S) =>
  z.union([z.object({ ...fields, ok: z.literal(true) }), failureSchema]);
export const remainingSummarySchema = z.object({
  runState: runStateSchema,
  remaining: z.object({
    uncommitted: available({ items: z.array(z.string()), more: z.number() }).optional(),
    unpushed: available({ count: z.number(), upstream: z.boolean() }).optional(),
    stock: z.object({ questions: z.number(), instructions: z.number() }),
    runningThreads: listedBaseSchema.pick({ id: true, title: true, runState: true }).array(),
  }),
  git: z.boolean(),
});
export const endedWorktreeSchema = z.object({
  name: z.string(),
  result: z.enum(["removed", "shared", "blocked", "unknown"]),
  message: z.string().nullable(),
  keptBranch: z.object({ name: z.string(), message: z.string() }).nullable(),
});
export const endedConversationSchema = z.object({
  stageChangedAt: z.number(),
  worktree: endedWorktreeSchema.nullable(),
});
export type ListedConversation = z.infer<typeof listedConversationSchema>;
export type ListedThread = z.infer<typeof listedThreadSchema>;
export type ProjectConversations = z.infer<typeof projectConversationsSchema>;
export type LifecycleSearchResponse = z.infer<typeof lifecycleSearchResponseSchema>;
export type SearchResult = LifecycleSearchResponse["results"][number];
export type RemainingSummary = z.infer<typeof remainingSummarySchema>;
export type EndedWorktree = z.infer<typeof endedWorktreeSchema>;
export type EndedConversation = z.infer<typeof endedConversationSchema>;
