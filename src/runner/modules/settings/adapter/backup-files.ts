import type Database from "better-sqlite3";
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { compressBackupFile } from "../../../../shared/settings/backup-codec";
import {
  backupFileId,
  backupFileName,
  isCompressedBackup,
  legacyBackupFileName,
} from "../../../../shared/settings/backup-paths";

const temporaryFile = /^mantra-\d{4}-\d{2}-\d{2}\.db(?:\.zst)?\.tmp(?:-journal|-wal|-shm)?$/;

export function createBackupFiles(home: string, sqlite: Database.Database) {
  const dir = join(home, "backups");
  const dailyEntries = () => {
    const byId = new Map<string, string>();
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const backup = backupFileId(file.name);
      if (backup?.kind !== "daily") continue;
      const current = byId.get(backup.id);
      if (!current || isCompressedBackup(file.name)) byId.set(backup.id, file.name);
    }
    return [...byId].sort(([a], [b]) => a.localeCompare(b)).map(([id, name]) => ({ id, name }));
  };
  const removeId = (id: string) => {
    for (const name of [backupFileName(id), legacyBackupFileName(id)]) {
      if (name) rmSync(join(dir, name), { force: true });
    }
  };
  return {
    prepare() {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isFile() && temporaryFile.test(file.name)) rmSync(join(dir, file.name));
      }
    },
    newest() {
      const newest = dailyEntries().at(-1);
      return newest === undefined
        ? undefined
        : { id: newest.id, name: newest.name, writtenAt: statSync(join(dir, newest.name)).mtimeMs };
    },
    async write(day: string) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const output = join(dir, `mantra-${day}.db.zst`);
      const raw = join(dir, `mantra-${day}.db.tmp`);
      const temporary = output + ".tmp";
      try {
        await sqlite.backup(raw);
        chmodSync(raw, 0o600);
        await compressBackupFile(raw, temporary);
        chmodSync(temporary, 0o600);
        renameSync(temporary, output);
        rmSync(join(dir, `mantra-${day}.db`), { force: true });
      } finally {
        for (const suffix of ["", "-journal", "-wal", "-shm"])
          rmSync(raw + suffix, { force: true });
        rmSync(temporary, { force: true });
      }
    },
    keepLatest(count: number) {
      for (const { id } of dailyEntries().slice(0, -count)) removeId(id);
    },
    record(at: number, lastError: string | null) {
      sqlite
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('backup_status', ?)")
        .run(JSON.stringify({ lastAt: at, lastError }));
    },
  };
}
