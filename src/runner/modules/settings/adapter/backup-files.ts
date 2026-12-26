import type Database from "better-sqlite3";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { backupIndexText, writeBackupChunks } from "../../../../shared/settings/backup-chunks";
import {
  backupRetentionDaysKey,
  readBackupRetentionDays,
} from "../../../../shared/settings/backup-retention";
import { listBackupEntries, trimBackups } from "../../../../shared/settings/backup-store";

const temporaryFile = /^mantra-\d{4}-\d{2}-\d{2}\.db(?:\.zst|\.idx)?\.tmp(?:-journal|-wal|-shm)?$/;

export function createBackupFiles(home: string, sqlite: Database.Database) {
  const dir = join(home, "backups");
  const chunks = join(dir, "chunks");
  const dailyEntries = () => listBackupEntries(dir).filter((entry) => entry.kind === "daily");
  const retentionDays = () => {
    const row = sqlite
      .prepare("SELECT value FROM settings WHERE key=?")
      .get(backupRetentionDaysKey) as { value: string } | undefined;
    if (!row) return readBackupRetentionDays(undefined);
    try {
      return readBackupRetentionDays(JSON.parse(row.value));
    } catch {
      return readBackupRetentionDays(undefined);
    }
  };
  return {
    prepare() {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      mkdirSync(chunks, { recursive: true, mode: 0o700 });
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isFile() && temporaryFile.test(file.name)) rmSync(join(dir, file.name));
      }
      for (const file of readdirSync(chunks, { withFileTypes: true })) {
        if (file.isFile() && file.name.endsWith(".tmp")) rmSync(join(chunks, file.name));
      }
    },
    newest() {
      const newest = dailyEntries().at(-1);
      return newest === undefined
        ? undefined
        : {
            id: newest.id,
            name: newest.name,
            writtenAt: statSync(newest.path).mtimeMs,
          };
    },
    async write(day: string) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      mkdirSync(chunks, { recursive: true, mode: 0o700 });
      const output = join(dir, `mantra-${day}.db.idx`);
      const raw = join(dir, `mantra-${day}.db.tmp`);
      const temporary = output + ".tmp";
      try {
        await sqlite.backup(raw);
        chmodSync(raw, 0o600);
        const written = await writeBackupChunks(raw, chunks);
        writeFileSync(temporary, backupIndexText(written.chunks, written.sizeBytes), {
          mode: 0o600,
          flag: "wx",
        });
        chmodSync(temporary, 0o600);
        renameSync(temporary, output);
        for (const name of [`mantra-${day}.db`, `mantra-${day}.db.zst`])
          rmSync(join(dir, name), { force: true });
      } finally {
        for (const suffix of ["", "-journal", "-wal", "-shm"])
          rmSync(raw + suffix, { force: true });
        rmSync(temporary, { force: true });
      }
    },
    keepLatest() {
      trimBackups(dir, retentionDays());
    },
    record(at: number, lastError: string | null) {
      sqlite
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('backup_status', ?)")
        .run(JSON.stringify({ lastAt: at, lastError }));
    },
  };
}
