import { ok, err, type Result } from "neverthrow";
import type { unavailableRunnerError } from "../../../../shared/ipc";
import { defaultLeader } from "../../../../shared/settings/key-notation";
import { keymapSchema } from "../../../../shared/settings/keymap-schema";
import {
  backupStatusSchema,
  restoreStatusSchema,
  type Settings,
} from "../../../../shared/settings/settings-schema";
import { harnessView } from "../../../../shared/settings/harness";
import { readImprovement } from "./improvement-settings";
import type { SettingsDependencies } from "../domain/ports";

export function readKeymap(value: unknown): Settings["keymap"] {
  const stored = keymapSchema.safeParse(value).data;
  return { version: 1, leader: stored?.leader ?? defaultLeader, entries: stored?.entries ?? [] };
}

export function readHarness(values: Map<string, unknown>): Settings["harness"] {
  const repository = values.get("harness_repository");
  return harnessView(
    typeof repository === "string" ? repository : null,
    values.get("harness_state"),
  );
}

export async function getSettings(
  deps: SettingsDependencies,
): Promise<Result<Settings, typeof unavailableRunnerError>> {
  const [items, vapidPublicKey, dsh] = await Promise.all([
    deps.listBackups(),
    deps.readVapidPublicKey(),
    deps.dshStatus(),
  ]);
  if (dsh.isErr()) return err(dsh.error);
  const values = deps.readValues();
  return ok({
    keymap: readKeymap(values.get("keymap")),
    flowPaused: values.get("flow_paused") === true,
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
    harness: readHarness(values),
    dsh: dsh.value,
    improvement: readImprovement(deps),
  });
}
