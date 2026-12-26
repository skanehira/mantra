import type { SettingsDependencies } from "../domain/ports";

type SaveBackupDependencies = Pick<
  SettingsDependencies,
  "putBackupRetention" | "changed" | "cleanupBackups" | "logBackupCleanupFailure"
>;

export async function saveBackup(
  input: { retentionDays: number },
  deps: SaveBackupDependencies,
): Promise<{ retentionDays: number }> {
  deps.putBackupRetention(input.retentionDays);
  deps.changed();
  try {
    await deps.cleanupBackups(input.retentionDays);
  } catch (error) {
    deps.logBackupCleanupFailure(error);
  }
  return { retentionDays: input.retentionDays };
}
