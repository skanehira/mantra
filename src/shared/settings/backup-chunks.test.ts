import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createTempHome, removeTempHome } from "../db/test-helpers";
import {
  backupChunkDirectory,
  backupChunkSize,
  backupIndexText,
  removeUnreferencedChunks,
  restoreBackupChunks,
  writeBackupChunks,
} from "./backup-chunks";

let home: string;
beforeEach(() => {
  home = createTempHome();
});
afterEach(() => {
  removeTempHome(home);
});

it("ファイルを分けて保存し、索引どおりに戻す", async () => {
  const raw = join(home, "raw.db");
  const target = join(home, "restored.db");
  const chunks = join(home, backupChunkDirectory);
  const bytes = randomBytes(backupChunkSize * 2 + 1000);
  writeFileSync(raw, bytes);
  const written = await writeBackupChunks(raw, chunks);
  expect(written.chunks).toHaveLength(3);
  expect(written.chunks[0]).toBe(
    createHash("sha256").update(bytes.subarray(0, backupChunkSize)).digest("hex"),
  );
  const index = join(home, "backup.db.idx");
  writeFileSync(index, backupIndexText(written.chunks, written.sizeBytes));
  await restoreBackupChunks(index, target);
  expect(readFileSync(target).equals(bytes)).toBe(true);
});

it("変わらない部分は同じチャンクを使い回し、変わった部分だけを足す", async () => {
  const chunks = join(home, backupChunkDirectory);
  const first = join(home, "first.db");
  const second = join(home, "second.db");
  const head = randomBytes(backupChunkSize);
  const changed = randomBytes(backupChunkSize);
  writeFileSync(first, Buffer.concat([head, randomBytes(backupChunkSize)]));
  writeFileSync(second, Buffer.concat([head, changed]));
  const firstWritten = await writeBackupChunks(first, chunks);
  const firstFiles = readdirSync(chunks).sort();
  const secondWritten = await writeBackupChunks(second, chunks);
  expect(secondWritten.chunks[0]).toBe(firstWritten.chunks[0]);
  expect(secondWritten.chunks[1]).not.toBe(firstWritten.chunks[1]);
  expect(readdirSync(chunks)).toHaveLength(3);
  expect(readdirSync(chunks).sort()).toContain(firstFiles[0]!);
});

it("壊れたチャンクや欠けたチャンクでは戻さない", async () => {
  const raw = join(home, "raw.db");
  const chunks = join(home, backupChunkDirectory);
  writeFileSync(raw, randomBytes(backupChunkSize + 10));
  const written = await writeBackupChunks(raw, chunks);
  const index = join(home, "backup.db.idx");
  writeFileSync(index, backupIndexText(written.chunks, written.sizeBytes));
  const chunkPath = join(chunks, `${written.chunks[0]}.zst`);
  const saved = readFileSync(chunkPath);
  writeFileSync(chunkPath, Buffer.from("broken"));
  await expect(restoreBackupChunks(index, join(home, "broken.db"))).rejects.toThrow(
    "バックアップのチャンクが壊れています。",
  );
  rmSync(chunkPath);
  await expect(restoreBackupChunks(index, join(home, "missing.db"))).rejects.toThrow(
    `バックアップのチャンクが見つかりません: ${written.chunks[0]}`,
  );
  writeFileSync(chunkPath, saved);
  await restoreBackupChunks(index, join(home, "ok.db"));
  expect(readFileSync(join(home, "ok.db")).equals(readFileSync(raw))).toBe(true);
});

it("残っている索引から参照されないチャンクだけを消す", async () => {
  const backups = join(home, "backups");
  const chunks = join(backups, backupChunkDirectory);
  mkdirSync(backups, { recursive: true });
  const first = join(home, "first.db");
  const second = join(home, "second.db");
  const shared = randomBytes(backupChunkSize);
  writeFileSync(first, Buffer.concat([shared, randomBytes(100)]));
  writeFileSync(second, Buffer.concat([shared, randomBytes(200)]));
  const firstWritten = await writeBackupChunks(first, chunks);
  const secondWritten = await writeBackupChunks(second, chunks);
  writeFileSync(
    join(backups, "mantra-2026-12-01.db.idx"),
    backupIndexText(firstWritten.chunks, firstWritten.sizeBytes),
  );
  writeFileSync(
    join(backups, "mantra-2026-12-02.db.idx"),
    backupIndexText(secondWritten.chunks, secondWritten.sizeBytes),
  );
  rmSync(join(backups, "mantra-2026-12-01.db.idx"));
  removeUnreferencedChunks(backups);
  expect(readdirSync(chunks).sort()).toEqual(
    [...new Set(secondWritten.chunks)].map((hash) => `${hash}.zst`).sort(),
  );
});
