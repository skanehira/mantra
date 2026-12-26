import { z } from "zod";
import { keymapSchema } from "./keymap-schema";
import { restoreStatusSchema } from "./restore-schema";
import { improvementViewSchema } from "./improvement";
import { defaultAgentSchema } from "./default-agent";
import { autoUpdateViewSchema } from "./auto-update";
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
export const settingsSchema = z.object({
  keymap: keymapSchema,
  runningAiCount: z.number().int().nonnegative(),
  backup: backupStatusSchema.extend({
    schedule: z.literal("03:00"),
    retentionDays: z.number().int().min(1).max(365),
    items: z.array(backupItemSchema),
  }),
  lastRestore: restoreStatusSchema.nullable(),
  push: z.object({ vapidPublicKey: z.string().nullable() }),
  defaultAgent: defaultAgentSchema,
  improvement: improvementViewSchema,
  autoUpdate: autoUpdateViewSchema,
});

export type BackupItem = z.infer<typeof backupItemSchema>;
export type Settings = z.infer<typeof settingsSchema>;
