import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createTempHome, removeTempHome } from "../db/test-helpers";
import { backupChunkDirectory, backupIndexText, writeBackupChunks } from "./backup-chunks";
import { listBackupEntries, trimBackups } from "./backup-store";

let home: string;
let backups: string;
beforeEach(() => {
  home = createTempHome();
  backups = join(home, "backups");
  mkdirSync(backups, { recursive: true });
});
afterEach(() => {
  removeTempHome(home);
});

function writeIndex(id: string, chunks: string[], sizeBytes: number) {
  writeFileSync(join(backups, `mantra-${id}.db.idx`), backupIndexText(chunks, sizeBytes));
}

it("同じ日の写しは索引を優先し、索引には大きさを書いた値を使う", () => {
  writeFileSync(join(backups, "mantra-2026-12-01.db.zst"), "legacy");
  writeIndex("2026-12-01", ["a".repeat(64)], 123);
  writeFileSync(join(backups, "mantra-2026-11-30.db.zst"), "legacy");
  writeFileSync(join(backups, "before-restore-20261201-030000.db.zst"), "snapshot");
  const entries = listBackupEntries(backups);
  expect(entries.map(({ kind, id, name, sizeBytes }) => ({ kind, id, name, sizeBytes }))).toEqual([
    { kind: "daily", id: "2026-11-30", name: "mantra-2026-11-30.db.zst", sizeBytes: 6 },
    {
      kind: "daily",
      id: "2026-12-01",
      name: "mantra-2026-12-01.db.idx",
      sizeBytes: 123,
    },
    {
      kind: "before_restore",
      id: "before-restore-20261201-030000",
      name: "before-restore-20261201-030000.db.zst",
      sizeBytes: 8,
    },
  ]);
});

it("古い日ごとの写しを消し、残した写しから参照されないチャンクを片付ける", async () => {
  const chunksDir = join(backups, backupChunkDirectory);
  const raw = join(home, "raw.db");
  writeFileSync(raw, randomBytes(100));
  const written = await writeBackupChunks(raw, chunksDir);
  for (const id of ["2026-12-01", "2026-12-02", "2026-12-03"])
    writeIndex(id, written.chunks, written.sizeBytes);
  writeFileSync(join(backups, "before-restore-20261203-030000.db.zst"), "snapshot");
  trimBackups(backups, 2);
  expect(listBackupEntries(backups).map(({ kind, id }) => `${kind}:${id}`)).toEqual([
    "daily:2026-12-02",
    "daily:2026-12-03",
    "before_restore:before-restore-20261203-030000",
  ]);
  expect(readdirSync(chunksDir)).toHaveLength(new Set(written.chunks).size);
  trimBackups(backups, 0);
  expect(readdirSync(chunksDir)).toEqual([]);
});
