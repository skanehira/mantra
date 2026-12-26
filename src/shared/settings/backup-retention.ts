import type Database from "better-sqlite3";
import { z } from "zod";

export const backupRetentionDaysKey = "backup_retention_days";
export const defaultBackupRetentionDays = 3;

export const backupRetentionDaysSchema = z.number().int().min(1).max(365);
export const backupRetentionInputSchema = z.strictObject({
  retentionDays: backupRetentionDaysSchema,
});

export function parseBackupRetentionDays(value: unknown): number {
  return backupRetentionDaysSchema.safeParse(value).data ?? defaultBackupRetentionDays;
}

export function readBackupRetentionDays(sqlite: Database.Database): number {
  const row = sqlite
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(backupRetentionDaysKey) as { value: string } | undefined;
  if (!row) return defaultBackupRetentionDays;
  try {
    return parseBackupRetentionDays(JSON.parse(row.value));
  } catch {
    return defaultBackupRetentionDays;
  }
}

export function writeBackupRetentionDays(sqlite: Database.Database, days: number): void {
  const value = backupRetentionDaysSchema.parse(days);
  sqlite
    .prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(backupRetentionDaysKey, JSON.stringify(value));
}
