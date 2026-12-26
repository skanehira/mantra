import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import zlib from "node:zlib";
import { z } from "zod";
import { backupCompressionLevel } from "./backup-codec";

export const backupChunkSize = 256 * 1024;
export const backupChunkDirectory = "chunks";
const backupIndexVersion = 1;

export const backupIndexSchema = z.object({
  version: z.literal(backupIndexVersion),
  chunkSize: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  chunks: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
});
export type BackupIndex = z.infer<typeof backupIndexSchema>;

function chunkFileName(hash: string): string {
  return `${hash}.zst`;
}

function compressChunk(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.zstdCompress(
      data,
      { params: { [zlib.constants.ZSTD_c_compressionLevel]: backupCompressionLevel } },
      (error, result) => (error ? reject(error) : resolve(result)),
    );
  });
}

function decompressChunk(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.zstdDecompress(data, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

export function readBackupIndex(path: string): BackupIndex {
  return backupIndexSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export async function writeBackupChunks(
  rawPath: string,
  chunksDirectory: string,
): Promise<{ chunks: string[]; sizeBytes: number }> {
  mkdirSync(chunksDirectory, { recursive: true, mode: 0o700 });
  const handle = await open(rawPath, "r");
  try {
    const buffer = Buffer.alloc(backupChunkSize);
    const chunks: string[] = [];
    const sizes = new Map<string, number>();
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, backupChunkSize, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      const hash = createHash("sha256").update(chunk).digest("hex");
      chunks.push(hash);
      if (sizes.has(hash)) continue;
      const target = join(chunksDirectory, chunkFileName(hash));
      if (existsSync(target)) {
        sizes.set(hash, statSync(target).size);
        continue;
      }
      const compressed = await compressChunk(Buffer.from(chunk));
      const temporary = `${target}.${randomUUID()}.tmp`;
      writeFileSync(temporary, compressed, { mode: 0o600, flag: "wx" });
      chmodSync(temporary, 0o600);
      renameSync(temporary, target);
      sizes.set(hash, compressed.length);
    }
    const sizeBytes = [...sizes.values()].reduce((total, size) => total + size, 0);
    return { chunks, sizeBytes };
  } finally {
    await handle.close();
  }
}

export function backupIndexText(chunks: readonly string[], sizeBytes: number): string {
  return JSON.stringify({
    version: backupIndexVersion,
    chunkSize: backupChunkSize,
    sizeBytes,
    chunks: [...chunks],
  } satisfies BackupIndex);
}

export async function restoreBackupChunks(indexPath: string, targetPath: string): Promise<void> {
  const index = readBackupIndex(indexPath);
  const chunksDirectory = join(dirname(indexPath), backupChunkDirectory);
  const output = await open(targetPath, "w", 0o600);
  try {
    for (const hash of index.chunks) {
      const path = join(chunksDirectory, chunkFileName(hash));
      let compressed: Buffer;
      try {
        compressed = readFileSync(path);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT")
          throw new Error(`バックアップのチャンクが見つかりません: ${hash}`);
        throw error;
      }
      let raw: Buffer;
      try {
        raw = await decompressChunk(compressed);
      } catch {
        throw new Error("バックアップのチャンクが壊れています。");
      }
      if (createHash("sha256").update(raw).digest("hex") !== hash)
        throw new Error("バックアップのチャンクが壊れています。");
      await output.write(raw);
    }
  } finally {
    await output.close();
  }
}

export function removeUnreferencedChunks(backupsDirectory: string): void {
  const chunksDirectory = join(backupsDirectory, backupChunkDirectory);
  const referenced = new Set<string>();
  for (const name of readdirSync(backupsDirectory)) {
    if (!name.endsWith(".db.idx")) continue;
    try {
      for (const hash of readBackupIndex(join(backupsDirectory, name)).chunks) referenced.add(hash);
    } catch {
      // 読めない索引は片付けの対象にしない。
    }
  }
  if (!existsSync(chunksDirectory)) return;
  for (const name of readdirSync(chunksDirectory)) {
    const hash = name.endsWith(".zst") ? name.slice(0, -".zst".length) : null;
    if (hash !== null && referenced.has(hash)) continue;
    rmSync(join(chunksDirectory, name), { force: true });
  }
}
