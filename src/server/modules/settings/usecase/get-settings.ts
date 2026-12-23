import { ok, type Result } from "neverthrow";
import type { unavailableRunnerError } from "../../../../shared/ipc";
import { defaultLeader } from "../../../../shared/settings/key-notation";
import { keymapSchema } from "../../../../shared/settings/keymap-schema";
import {
  backupStatusSchema,
  restoreStatusSchema,
  type Settings,
} from "../../../../shared/settings/settings-schema";
import {
  implementationSkillKey,
  readImplementationSkill,
} from "../../../../shared/settings/implementation-skill";
import { readImprovement } from "./improvement-settings";
import type { SettingsDependencies } from "../domain/ports";

export function readKeymap(value: unknown): Settings["keymap"] {
  const stored = keymapSchema.safeParse(value).data;
  return { version: 1, leader: stored?.leader ?? defaultLeader, entries: stored?.entries ?? [] };
}

export async function getSettings(
  deps: SettingsDependencies,
): Promise<Result<Settings, typeof unavailableRunnerError>> {
  const [items, vapidPublicKey] = await Promise.all([
    deps.listBackups(),
    deps.readVapidPublicKey(),
  ]);
  const values = deps.readValues();
  return ok({
    keymap: readKeymap(values.get("keymap")),
    runningAiCount: deps.countRunningAi(),
    backup: {
      ...(backupStatusSchema.safeParse(values.get("backup_status")).data ?? {
        lastAt: null,
        lastError: null,
      }),
      schedule: "03:00",
      items,
    },
    lastRestore: restoreStatusSchema.safeParse(values.get("last_restore")).data ?? null,
    push: { vapidPublicKey },
    defaultAgent: deps.defaultAgent(),
    implementationSkill: readImplementationSkill(values.get(implementationSkillKey)),
    improvement: readImprovement(deps),
  });
}
