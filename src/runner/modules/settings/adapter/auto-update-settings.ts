import type Database from "better-sqlite3";
import {
  autoUpdateIntervalSettingKey,
  readAutoUpdateInterval,
} from "../../../../shared/settings/auto-update";

export function createAutoUpdateSettings(sqlite: Database.Database) {
  return {
    intervalMinutes(): number {
      const row = sqlite
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(autoUpdateIntervalSettingKey) as { value: string } | undefined;
      if (!row) return readAutoUpdateInterval(undefined);
      try {
        return readAutoUpdateInterval(JSON.parse(row.value));
      } catch {
        return readAutoUpdateInterval(undefined);
      }
    },
  };
}
