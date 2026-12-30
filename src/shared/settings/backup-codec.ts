import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { backupCompressionLevel } from "./backup-chunks";

export async function compressBackupFile(source: string, destination: string): Promise<void> {
  await pipeline(
    createReadStream(source),
    zlib.createZstdCompress({
      params: { [zlib.constants.ZSTD_c_compressionLevel]: backupCompressionLevel },
    }),
    createWriteStream(destination, { mode: 0o600 }),
  );
}

export async function decompressBackupFile(source: string, destination: string): Promise<void> {
  await pipeline(
    createReadStream(source),
    zlib.createZstdDecompress(),
    createWriteStream(destination, { mode: 0o600 }),
  );
}
