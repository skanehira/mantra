import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createTempHome, removeTempHome } from "../db/test-helpers";
import { createBackupStore } from "./backup-store";

it("バックアップの書き出しと片付けは backups.lock で直列にし、取れなければ待ち時間で失敗する", async () => {
  const home = createTempHome();
  const directories = { data: join(home, "data"), state: join(home, "state") };
  mkdirSync(directories.data);
  mkdirSync(directories.state);
  const store = createBackupStore(directories);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const first = store.withLock(1000, () => held);
    await expect(store.withLock(0, () => {})).rejects.toThrow(
      "バックアップのロックを 0 秒待っても取れませんでした",
    );
    release();
    await first;
    await expect(store.withLock(0, () => "acquired")).resolves.toBe("acquired");
    expect(existsSync(join(directories.state, "backups.lock.guard"))).toBe(true);
    expect(existsSync(join(directories.state, "backups.lock"))).toBe(false);
  } finally {
    release();
    removeTempHome(home);
  }
});

it("バックアップのディレクトリは 0700、チャンクと索引は 0600 で作り、一時ファイルを片付ける", async () => {
  const home = createTempHome();
  const directories = { data: join(home, "data"), state: join(home, "state") };
  mkdirSync(directories.data);
  mkdirSync(directories.state);
  const store = createBackupStore(directories);
  const raw = join(home, "raw.db");
  writeFileSync(raw, Buffer.concat([Buffer.alloc(256 * 1024, 3), Buffer.from("tail")]));
  try {
    const index = await store.writeSnapshot(raw, "2026-11-25");
    expect(statSync(join(directories.data, "backups")).mode & 0o777).toBe(0o700);
    expect(statSync(join(directories.data, "backups", "chunks")).mode & 0o777).toBe(0o700);
    expect(
      statSync(join(directories.data, "backups", "mantra-2026-11-25.db.idx")).mode & 0o777,
    ).toBe(0o600);
    for (const hash of index.chunks)
      expect(
        statSync(join(directories.data, "backups", "chunks", `${hash}.zst`)).mode & 0o777,
      ).toBe(0o600);
    const temporaryIndex = join(directories.data, "backups", "mantra-2026-11-24.db.tmp");
    const temporaryChunk = join(
      directories.data,
      "backups",
      "chunks",
      `${index.chunks[0]}.zst.tmp`,
    );
    writeFileSync(temporaryIndex, "partial");
    writeFileSync(temporaryChunk, "partial");
    store.prepare();
    expect(existsSync(temporaryIndex)).toBe(false);
    expect(existsSync(temporaryChunk)).toBe(false);
    expect(existsSync(join(directories.data, "backups", "mantra-2026-11-25.db.idx"))).toBe(true);
  } finally {
    removeTempHome(home);
  }
});
