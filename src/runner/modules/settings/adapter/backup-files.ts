import type Database from "better-sqlite3";
import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Directories } from "../../../../shared/env";
import { readBackupRetentionDays } from "../../../../shared/settings/backup-retention";
import { createBackupStore } from "../../../../shared/settings/backup-store";

const lockTimeoutMs = 60_000;

export function createBackupFiles(directories: Directories, sqlite: Database.Database) {
  const store = createBackupStore(directories);
  return {
    prepare() {
      store.prepare();
    },
    newest() {
      return store.newestDaily();
    },
    retentionDays() {
      return readBackupRetentionDays(sqlite);
    },
    async write(day: string) {
      const raw = join(store.directory, `mantra-${day}.db.tmp`);
      try {
        await store.withLock(lockTimeoutMs, async () => {
          store.prepare();
          await sqlite.backup(raw);
          chmodSync(raw, 0o600);
          await store.writeSnapshot(raw, day);
          store.prune(readBackupRetentionDays(sqlite));
        });
      } finally {
        for (const suffix of ["", "-journal", "-wal", "-shm"])
          rmSync(raw + suffix, { force: true });
      }
    },
    async prune(retentionDays: number) {
      await store.withLock(lockTimeoutMs, () => store.prune(retentionDays));
    },
    record(at: number, lastError: string | null) {
      sqlite
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('backup_status', ?)")
        .run(JSON.stringify({ lastAt: at, lastError }));
    },
  };
}
