import { z } from "zod";
import { progressResponseSchema } from "../progress/schema";
import { agentSchema } from "../agent";
import { workTimeSchema } from "../activity/work-time";
import { mergeStatusSchema } from "../conversation/merge-status";
import { prMergeStatusSchema } from "../conversation/pr-merge-status";
import { scheduleTaskSummarySchema } from "../schedule/task";

export const sectionNames = ["decision", "instruction", "working"] as const;
export const reasonSchema = z.enum([
  "working",
  "question",
  "permission",
  "failed",
  "usage_limited",
  "usage_limit",
  "turn_ended",
  "stopped_by_user",
  "restarted",
  "thread",
  "background_waiting",
  "background_finished",
  "pr_waiting",
]);
const projectSchema = z.strictObject({ id: z.string(), name: z.string() });
export const inboxRowSchema = z.strictObject({
  key: z.string(),
  id: z.string(),
  project: projectSchema,
  title: z.string(),
  section: z.enum(sectionNames),
  reason: reasonSchema,
  status: z.string(),
  notice: z.string(),
  unread: z.boolean(),
  lastActivityAt: z.number(),
  threadAnswers: z.number(),
  activity: progressResponseSchema.shape.activity,
  pullRequests: z.string().nullable(),
  doneAt: z.number().nullable(),
});
export const columnNames = [
  "urgent",
  "reply",
  "design",
  "implement",
  "merge",
  "pr",
  "pending",
  "done",
] as const;
export const signNames = ["decision", "instruction", "working", "waiting", "done"] as const;
const signSchema = z.enum(signNames);
export const treeSignNames = [...signNames, "merge_approval"] as const;
const treeSignSchema = z.enum(treeSignNames);
export const inboxCardSchema = z.strictObject({
  key: z.string(),
  id: z.string(),
  project: projectSchema,
  title: z.string(),
  sign: signSchema,
  section: z.enum(sectionNames).nullable(),
  reason: reasonSchema.nullable(),
  status: z.string(),
  statusDetail: z.string(),
  notice: z.string(),
  stage: z.string().nullable(),
  pullRequests: z.string().nullable(),
  unread: z.boolean(),
  lastActivityAt: z.number(),
  closedAt: z.number().nullable(),
  designCompletedAt: z.number().nullable(),
  doneAt: z.number().nullable(),
  stageLabel: z.string().nullable(),
  stageChangedAt: z.number().nullable(),
  workDurationMs: z.number().nullable(),
  workTime: workTimeSchema.nullable(),
  threadAnswers: z.number(),
  activity: progressResponseSchema.shape.activity,
  progress: z.number().nullable(),
  tree: z
    .strictObject({ task: z.string().nullable(), startedAt: z.number().nullable() })
    .nullable(),
  merge: mergeStatusSchema.nullable(),
  prMerge: prMergeStatusSchema.nullable(),
  scheduleTasks: z.array(scheduleTaskSummarySchema).optional(),
  scheduleTaskCount: z.number().optional(),
});
export const inboxResponseSchema = z.strictObject({
  columns: z.array(
    z.strictObject({
      name: z.enum(columnNames),
      total: z.number(),
      cards: z.array(inboxCardSchema),
    }),
  ),
});
const treeItem = { sign: signSchema, unread: z.boolean() };
const treeConversationItem = { sign: treeSignSchema, unread: z.boolean() };
export const projectsResponseSchema = z.strictObject({
  urgent: z.array(
    z.strictObject({
      key: z.string(),
      id: z.string(),
      project: projectSchema,
      title: z.string(),
      ...treeItem,
      lastActivityAt: z.number(),
      scheduleTasks: z.array(scheduleTaskSummarySchema).optional(),
      scheduleTaskCount: z.number().optional(),
    }),
  ),
  projects: z.array(
    projectSchema.extend({
      colorIndex: z.number(),
      counts: z.strictObject({
        decision: z.number(),
        instruction: z.number(),
        working: z.number(),
      }),
      conversationTotal: z.number(),
      conversations: z.array(
        z.strictObject({
          id: z.string(),
          title: z.string(),
          ...treeConversationItem,
          scheduleTasks: z.array(scheduleTaskSummarySchema).optional(),
          scheduleTaskCount: z.number().optional(),
        }),
      ),
      terminals: z.array(
        z.strictObject({ id: z.string(), worktreeId: z.string().nullable(), name: z.string() }),
      ),
    }),
  ),
  homeTerminals: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});
const countsSchema = z.strictObject({
  decision: z.number(),
  instruction: z.number(),
  working: z.number(),
});
const switcherTarget = {
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  sign: treeSignSchema,
  unread: z.boolean(),
  status: z.string(),
  lastActivityAt: z.number(),
};
export const switcherResponseSchema = z.strictObject({
  workspaces: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      projectIds: z.array(z.string()),
      counts: countsSchema,
    }),
  ),
  projects: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      workspaceId: z.string(),
      colorIndex: z.number(),
      counts: countsSchema,
      conversationCount: z.number(),
    }),
  ),
  conversations: z.array(
    z.strictObject({
      ...switcherTarget,
      worktreeName: z.string().nullable(),
      agent: agentSchema,
      scheduleTaskCount: z.number().optional(),
    }),
  ),
});
export type SwitcherResponse = z.infer<typeof switcherResponseSchema>;
export type InboxRow = z.infer<typeof inboxRowSchema>;
export type InboxResponse = z.infer<typeof inboxResponseSchema>;
export type ProjectsResponse = z.infer<typeof projectsResponseSchema>;
export type InboxCard = z.infer<typeof inboxCardSchema>;
export type ColumnName = (typeof columnNames)[number];
export type CardSign = (typeof signNames)[number];
export type TreeConversationSign = (typeof treeSignNames)[number];
export type RowPlacement = Pick<InboxRow, "section" | "reason">;
