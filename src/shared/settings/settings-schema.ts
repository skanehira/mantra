import { z } from "zod";
import { keymapSchema } from "./keymap-schema";
import { restoreStatusSchema } from "./restore-schema";
import { harnessViewSchema } from "./harness";
import { improvementViewSchema } from "./improvement";
import { defaultAgentSchema } from "./default-agent";
export {
  defaultAgentSchema,
  defaultAgentInputSchema,
  type DefaultAgent,
  type DefaultAgentInput,
} from "./default-agent";

export { restoreStatusSchema } from "./restore-schema";

export const backupStatusSchema = z.object({
  lastAt: z.number().nullable(),
  lastError: z.string().nullable(),
});
const backupItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["daily", "before_restore"]),
  createdAt: z.number(),
  sizeBytes: z.number().int().nonnegative(),
});
export const flowPausedSchema = z.strictObject({ paused: z.boolean() });
export const dshStatusSchema = z.object({
  path: z.string().nullable(),
  status: z.enum(["none", "ready", "not_built", "missing"]),
  version: z.string().nullable(),
});
export type DshStatus = z.infer<typeof dshStatusSchema>;
export const noDsh: DshStatus = { path: null, status: "none", version: null };
export const dshInputSchema = z.strictObject({ path: z.string().nullable() });
export const settingsSchema = z.object({
  keymap: keymapSchema,
  flowPaused: z.boolean(),
  runningAiCount: z.number().int().nonnegative(),
  backup: backupStatusSchema.extend({
    schedule: z.literal("03:00"),
    items: z.array(backupItemSchema),
  }),
  lastRestore: restoreStatusSchema.nullable(),
  push: z.object({ vapidPublicKey: z.string().nullable() }),
  defaultAgent: defaultAgentSchema,
  harness: harnessViewSchema,
  dsh: dshStatusSchema,
  improvement: improvementViewSchema,
});
export const harnessInputSchema = z.object({ repository: z.string().nullable() });

export type BackupItem = z.infer<typeof backupItemSchema>;
export type Settings = z.infer<typeof settingsSchema>;
