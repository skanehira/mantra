import { z } from "zod";

export const backupRetentionDaysKey = "backup_retention_days";
export const defaultBackupRetentionDays = 3;
export const minBackupRetentionDays = 1;
export const maxBackupRetentionDays = 365;
export const backupRetentionDaysSchema = z
  .number()
  .int()
  .min(minBackupRetentionDays)
  .max(maxBackupRetentionDays);
export const backupSettingsInputSchema = z.strictObject({
  retentionDays: backupRetentionDaysSchema,
});
export type BackupSettingsInput = z.infer<typeof backupSettingsInputSchema>;
export const backupRetentionInvalidMessage = `保存する日数は ${minBackupRetentionDays}〜${maxBackupRetentionDays} の整数で指定してください。`;
export const backupRetentionSaveFailureMessage = "バックアップの設定を保存できませんでした。";

export function readBackupRetentionDays(value: unknown): number {
  return backupRetentionDaysSchema.safeParse(value).data ?? defaultBackupRetentionDays;
}
