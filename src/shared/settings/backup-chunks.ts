import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { z } from "zod";

export const backupChunkSize = 256 * 1024;
export const backupCompressionLevel = 9;

export const backupIndexSchema = z.object({
  version: z.literal(1),
  chunkSize: z.literal(backupChunkSize),
  sizeBytes: z.number().int().nonnegative(),
  chunks: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
});
export type BackupIndex = z.infer<typeof backupIndexSchema>;

export function chunkHash(chunk: Uint8Array): string {
  return createHash("sha256").update(chunk).digest("hex");
}

export function compressChunk(chunk: Uint8Array): Buffer {
  return zlib.zstdCompressSync(chunk, {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: backupCompressionLevel },
  });
}

export function decompressChunk(data: Uint8Array): Buffer {
  return zlib.zstdDecompressSync(data);
}

export function encodeBackupIndex(index: BackupIndex): string {
  return JSON.stringify(index);
}

export function parseBackupIndex(text: string): BackupIndex {
  return backupIndexSchema.parse(JSON.parse(text));
}
