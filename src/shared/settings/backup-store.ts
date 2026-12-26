import { randomUUID } from "node:crypto";
import { chmod, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { acquireLock } from "../db/startup";
import { backupFileId, backupFileNames } from "./backup-paths";
import {
  backupChunkSize,
  chunkHash,
  compressChunk,
  decompressChunk,
  encodeBackupIndex,
  parseBackupIndex,
  type BackupIndex,
} from "./backup-chunks";

export type BackupFormat = "index" | "zstd" | "raw";
export type BackupFileEntry = {
  kind: "daily" | "before_restore";
  id: string;
  format: BackupFormat;
  name: string;
  path: string;
};
export type BackupListItem = {
  id: string;
  kind: "daily" | "before_restore";
  createdAt: number;
  sizeBytes: number;
};

const formatPriority: Record<BackupFormat, number> = { index: 0, zstd: 1, raw: 2 };
const temporaryName = /\.tmp(?:-journal|-wal|-shm)?$/;

function formatOf(name: string): BackupFormat {
  if (name.endsWith(".idx")) return "index";
  if (name.endsWith(".zst")) return "zstd";
  return "raw";
}

function regularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function createBackupStore(directories: { data: string; state: string }) {
  const dir = join(directories.data, "backups");
  const chunksDir = join(dir, "chunks");
  const lockPath = join(directories.state, "backups.lock");
  const ensureDirectories = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    mkdirSync(chunksDir, { recursive: true, mode: 0o700 });
    chmodSync(chunksDir, 0o700);
  };
  const listFiles = (): BackupFileEntry[] => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
    const byId = new Map<string, BackupFileEntry>();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const backup = backupFileId(entry.name);
      if (!backup) continue;
      const key = `${backup.kind}:${backup.id}`;
      const candidate: BackupFileEntry = {
        ...backup,
        format: formatOf(entry.name),
        name: entry.name,
        path: join(dir, entry.name),
      };
      const current = byId.get(key);
      if (!current || formatPriority[candidate.format] < formatPriority[current.format])
        byId.set(key, candidate);
    }
    return [...byId.values()];
  };
  const dailyFiles = () =>
    listFiles()
      .filter((entry) => entry.kind === "daily")
      .sort((a, b) => a.id.localeCompare(b.id));

  const store = {
    directory: dir,
    chunksDirectory: chunksDir,
    prepare() {
      ensureDirectories();
      for (const directory of [dir, chunksDir])
        for (const entry of readdirSync(directory, { withFileTypes: true }))
          if (entry.isFile() && temporaryName.test(entry.name))
            rmSync(join(directory, entry.name), { force: true });
    },
    newestDaily() {
      const newest = dailyFiles().at(-1);
      if (!newest) return undefined;
      return { id: newest.id, name: newest.name, writtenAt: statSync(newest.path).mtimeMs };
    },
    source(id: string): BackupFileEntry | undefined {
      for (const name of backupFileNames(id)) {
        const path = join(dir, name);
        if (regularFile(path)) {
          const backup = backupFileId(name)!;
          return { ...backup, format: formatOf(name), name, path };
        }
      }
      return undefined;
    },
    async writeSnapshot(rawPath: string, day: string): Promise<BackupIndex> {
      ensureDirectories();
      const chunks: string[] = [];
      const unique = new Set<string>();
      const handle = await open(rawPath, "r");
      try {
        const buffer = Buffer.allocUnsafe(backupChunkSize);
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, backupChunkSize, null);
          if (bytesRead === 0) break;
          const chunk = Buffer.from(buffer.subarray(0, bytesRead));
          const hash = chunkHash(chunk);
          chunks.push(hash);
          if (unique.has(hash)) continue;
          unique.add(hash);
          const chunkPath = join(chunksDir, `${hash}.zst`);
          if (existsSync(chunkPath)) continue;
          const temp = `${chunkPath}.${randomUUID()}.tmp`;
          await writeFile(temp, compressChunk(chunk), { mode: 0o600 });
          try {
            await chmod(temp, 0o600);
            await rename(temp, chunkPath);
          } catch (error) {
            await rm(temp, { force: true });
            throw error;
          }
        }
      } finally {
        await handle.close();
      }
      let sizeBytes = 0;
      for (const hash of unique) sizeBytes += (await stat(join(chunksDir, `${hash}.zst`))).size;
      const index: BackupIndex = {
        version: 1,
        chunkSize: backupChunkSize,
        sizeBytes,
        chunks,
      };
      const indexPath = join(dir, `mantra-${day}.db.idx`);
      const tempIndex = `${indexPath}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tempIndex, encodeBackupIndex(index), { mode: 0o600 });
        chmodSync(tempIndex, 0o600);
        renameSync(tempIndex, indexPath);
      } finally {
        rmSync(tempIndex, { force: true });
      }
      for (const legacy of [`mantra-${day}.db.zst`, `mantra-${day}.db`])
        rmSync(join(dir, legacy), { force: true });
      return index;
    },
    readIndex(path: string): BackupIndex {
      return parseBackupIndex(readFileSync(path, "utf8"));
    },
    async expandIndex(indexPath: string, destination: string): Promise<void> {
      const index = store.readIndex(indexPath);
      const out = await open(destination, "w", 0o600);
      try {
        for (const [position, hash] of index.chunks.entries()) {
          const chunkPath = join(chunksDir, `${hash}.zst`);
          let compressed: Buffer;
          try {
            compressed = await readFile(chunkPath);
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT")
              throw new Error("バックアップのチャンクが見つかりません。");
            throw error;
          }
          let raw: Buffer;
          try {
            raw = decompressChunk(compressed);
          } catch {
            throw new Error("バックアップのチャンクが壊れています。");
          }
          if (chunkHash(raw) !== hash) throw new Error("バックアップのチャンクが壊れています。");
          if (position < index.chunks.length - 1 && raw.length !== backupChunkSize)
            throw new Error("バックアップのチャンクが壊れています。");
          await out.write(raw);
        }
      } finally {
        await out.close();
      }
      await chmod(destination, 0o600);
    },
    prune(retentionDays: number): void {
      ensureDirectories();
      const dailies = dailyFiles();
      const removeCount = Math.max(0, dailies.length - retentionDays);
      for (const entry of dailies.slice(0, removeCount))
        for (const name of backupFileNames(entry.id)) rmSync(join(dir, name), { force: true });
      const referenced = new Set<string>();
      let unreadable = false;
      for (const entry of dailyFiles()) {
        if (entry.format !== "index") continue;
        try {
          for (const hash of store.readIndex(entry.path).chunks) referenced.add(hash);
        } catch {
          unreadable = true;
        }
      }
      for (const entry of readdirSync(chunksDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(chunksDir, entry.name);
        if (entry.name.endsWith(".tmp")) {
          rmSync(path, { force: true });
          continue;
        }
        if (unreadable || !entry.name.endsWith(".zst")) continue;
        const hash = entry.name.slice(0, -4);
        if (!referenced.has(hash)) rmSync(path, { force: true });
      }
    },
    list(): BackupListItem[] {
      const items: BackupListItem[] = [];
      for (const entry of listFiles()) {
        try {
          const file = statSync(entry.path);
          const sizeBytes =
            entry.format === "index" ? store.readIndex(entry.path).sizeBytes : file.size;
          items.push({
            kind: entry.kind,
            id: entry.id,
            createdAt: Math.trunc(file.mtimeMs),
            sizeBytes,
          });
        } catch {
          continue;
        }
      }
      return items.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    },
    async withLock<T>(timeoutMs: number, run: () => Promise<T> | T): Promise<T> {
      mkdirSync(directories.state, { recursive: true, mode: 0o700 });
      const result = await acquireLock({ lockPath, timeoutMs });
      if (result.isErr()) {
        if (result.error.type === "lock_timeout")
          throw new Error(`バックアップのロックを ${timeoutMs / 1000} 秒待っても取れませんでした`);
        throw new Error(result.error.message);
      }
      try {
        return await run();
      } finally {
        result.value.release();
      }
    },
  };
  return store;
}

export type BackupStore = ReturnType<typeof createBackupStore>;
