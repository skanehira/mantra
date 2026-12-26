import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { removeUnreferencedChunks, readBackupIndex } from "./backup-chunks";
import {
  backupFileId,
  backupFileName,
  backupIndexFileName,
  legacyBackupFileName,
} from "./backup-paths";

export type BackupEntry = {
  kind: "daily" | "before_restore";
  id: string;
  name: string;
  path: string;
  createdAt: number;
  sizeBytes: number;
};

function filePriority(name: string): number {
  if (name.endsWith(".idx")) return 3;
  if (name.endsWith(".zst")) return 2;
  return 1;
}

export function listBackupEntries(directory: string): BackupEntry[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const best = new Map<string, string>();
  for (const name of names) {
    const backup = backupFileId(name);
    if (!backup) continue;
    const key = `${backup.kind}:${backup.id}`;
    const current = best.get(key);
    if (!current || filePriority(name) > filePriority(current)) best.set(key, name);
  }
  const entries: BackupEntry[] = [];
  for (const name of best.values()) {
    const backup = backupFileId(name);
    if (!backup) continue;
    const path = join(directory, name);
    const file = statSync(path);
    if (!file.isFile()) continue;
    let sizeBytes = file.size;
    if (name.endsWith(".idx")) {
      try {
        sizeBytes = readBackupIndex(path).sizeBytes;
      } catch {
        sizeBytes = 0;
      }
    }
    entries.push({
      ...backup,
      name,
      path,
      createdAt: Math.trunc(file.mtimeMs),
      sizeBytes,
    });
  }
  return entries.sort((a, b) => a.id.localeCompare(b.id));
}

export function removeBackupFiles(directory: string, id: string): void {
  for (const name of [backupIndexFileName(id), backupFileName(id), legacyBackupFileName(id)]) {
    if (name !== undefined) rmSync(join(directory, name), { force: true });
  }
}

export function trimBackups(directory: string, keepDaily: number): void {
  const daily = listBackupEntries(directory).filter((entry) => entry.kind === "daily");
  for (const entry of daily.slice(0, Math.max(0, daily.length - keepDaily)))
    removeBackupFiles(directory, entry.id);
  if (existsSync(directory)) removeUnreferencedChunks(directory);
}
