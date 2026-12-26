import type { BackupSettingsInput } from "../../../../shared/settings/backup-retention";
import type { SettingsDependencies } from "../domain/ports";

export function saveBackup(
  input: BackupSettingsInput,
  deps: Pick<SettingsDependencies, "putBackup" | "changed">,
): { retentionDays: number } {
  deps.putBackup(input);
  deps.changed();
  return { retentionDays: input.retentionDays };
}
