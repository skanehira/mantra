import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { directoriesIn } from "../../../../test/directories";
import { createBackupFiles } from "./backup-files";
import { startBackup } from "../usecase/backup";
import { parseBackupIndex } from "../../../../shared/settings/backup-chunks";
import { writeBackupRetentionDays } from "../../../../shared/settings/backup-retention";

const day = 24 * 60 * 60 * 1_000;

function backupEntries(home: string) {
  return readdirSync(join(home, "backups")).sort();
}

it("24時間を超えた写しを起動時に補い、毎日03:00の新しい3つを残す", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const files = createBackupFiles(directoriesIn(home), database.sqlite);
  let now = new Date(2026, 10, 20, 8).getTime();
  let callback: (() => void | Promise<void>) | undefined;
  let next = 0;
  const clock = {
    now: () => now,
    setTimeout: (task: () => void | Promise<void>, ms: number) => {
      callback = task;
      next = now + ms;
      return () => {
        callback = undefined;
      };
    },
  };
  await files.write("2026-11-18");
  utimesSync(
    join(home, "backups", "mantra-2026-11-18.db.idx"),
    new Date(now - 2 * day),
    new Date(now - 2 * day),
  );
  const runner = startBackup(files, clock);
  try {
    await runner.ready;
    expect(backupEntries(home)).toEqual([
      "chunks",
      "mantra-2026-11-18.db.idx",
      "mantra-2026-11-20.db.idx",
    ]);
    expect(next).toBe(new Date(2026, 10, 21, 3).getTime());
    for (let count = 0; count < 8; count++) {
      now = next;
      await callback?.();
    }
    expect(backupEntries(home)).toEqual([
      "chunks",
      "mantra-2026-11-26.db.idx",
      "mantra-2026-11-27.db.idx",
      "mantra-2026-11-28.db.idx",
    ]);
    expect(
      database.sqlite.prepare("SELECT value FROM settings WHERE key='backup_status'").get(),
    ).toEqual({
      value: JSON.stringify({ lastAt: now, lastError: null }),
    });
  } finally {
    await runner.stop();
    database.close();
    removeTempHome(home);
  }
});

it.each([100])("03:00ちょうどに起動した日も採取する (既存のmtime差 %d ms)", async (offset) => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const files = createBackupFiles(directoriesIn(home), database.sqlite);
  const at = new Date(2026, 10, 21, 3).getTime();
  try {
    await files.write("2026-11-20");
    const yesterday = new Date(at - day + offset);
    utimesSync(join(home, "backups", "mantra-2026-11-20.db.idx"), yesterday, yesterday);
    const schedule = vi.fn(() => () => {});
    const task = startBackup(files, { now: () => at, setTimeout: schedule });
    await task.ready;
    await task.stop();
    expect(backupEntries(home)).toEqual([
      "chunks",
      "mantra-2026-11-20.db.idx",
      "mantra-2026-11-21.db.idx",
    ]);
    expect(schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), day);
  } finally {
    database.close();
    removeTempHome(home);
  }
});

it.each([
  [0, 1, true],
  [-1, 2, true],
  [-3, 1, false],
] as const)(
  "準備の間に到来した日次予定を記憶する (開始差 %dms・準備 %dms)",
  async (offset, preparation, completed) => {
    const home = createTempHome();
    const database = openMigratedDatabase(home);
    const files = createBackupFiles(directoriesIn(home), database.sqlite);
    const at = new Date(2026, 10, 21, 3).getTime();
    let now = at + offset;
    try {
      await files.write("2026-11-20");
      const yesterday = new Date(at - day + 100);
      utimesSync(join(home, "backups", "mantra-2026-11-20.db.idx"), yesterday, yesterday);
      const schedule = vi.fn(() => () => {});
      const task = startBackup(
        {
          ...files,
          prepare() {
            files.prepare();
            now += preparation;
          },
        },
        { now: () => now, setTimeout: schedule },
      );
      await task.ready;
      await task.stop();
      expect(backupEntries(home)).toEqual(
        completed
          ? ["chunks", "mantra-2026-11-20.db.idx", "mantra-2026-11-21.db.idx"]
          : ["chunks", "mantra-2026-11-20.db.idx"],
      );
      expect(schedule).toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        (completed ? at + day : at) - now,
      );
    } finally {
      database.close();
      removeTempHome(home);
    }
  },
);

it("最初のタイマーを登録する間に03:00を迎えても、その日の予定を実行する", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const files = createBackupFiles(directoriesIn(home), database.sqlite);
  const at = new Date(2026, 10, 21, 3).getTime();
  let now = at - 1;
  let callback: (() => void | Promise<void>) | undefined;
  const schedule = vi.fn((task: () => void | Promise<void>) => {
    callback = task;
    return () => {};
  });
  try {
    await files.write("2026-11-20");
    const yesterday = new Date(at - day + 100);
    utimesSync(join(home, "backups", "mantra-2026-11-20.db.idx"), yesterday, yesterday);
    const runner = startBackup(
      files,
      {
        now() {
          const observed = now;
          now = at;
          return observed;
        },
        setTimeout: schedule,
      },
      { startedAt: now },
    );
    try {
      await runner.ready;
      expect(schedule).toHaveBeenNthCalledWith(1, expect.any(Function), 0);
      await callback?.();
      expect(backupEntries(home)).toEqual([
        "chunks",
        "mantra-2026-11-20.db.idx",
        "mantra-2026-11-21.db.idx",
      ]);
      expect(schedule).toHaveBeenNthCalledWith(2, expect.any(Function), day);
    } finally {
      await runner.stop();
    }
  } finally {
    database.close();
    removeTempHome(home);
  }
});

it("同じ内容のチャンクを共有して保存し、設定した日数を超えた写しと参照されないチャンクを消す", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const files = createBackupFiles(directoriesIn(home), database.sqlite);
  const chunksDir = join(home, "backups", "chunks");
  const chunkNames = () => readdirSync(chunksDir).filter((name) => name.endsWith(".zst"));
  try {
    await files.write("2026-11-20");
    await files.write("2026-11-21");
    const first = parseBackupIndex(
      readFileSync(join(home, "backups", "mantra-2026-11-20.db.idx"), "utf8"),
    );
    const second = parseBackupIndex(
      readFileSync(join(home, "backups", "mantra-2026-11-21.db.idx"), "utf8"),
    );
    expect(second.chunks).toEqual(first.chunks);
    expect(chunkNames().sort()).toEqual(
      [...new Set(first.chunks)].sort().map((hash) => `${hash}.zst`),
    );
    expect(first.sizeBytes).toBe(
      [...new Set(first.chunks)].reduce(
        (total, hash) => total + statSync(join(chunksDir, `${hash}.zst`)).size,
        0,
      ),
    );

    writeBackupRetentionDays(database.sqlite, 2);
    database.sqlite
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('large', ?)")
      .run(JSON.stringify("a".repeat(400_000)));
    await files.write("2026-11-22");
    database.sqlite
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('large', ?)")
      .run(JSON.stringify("b".repeat(400_000)));
    await files.write("2026-11-23");
    expect(backupEntries(home)).toEqual([
      "chunks",
      "mantra-2026-11-22.db.idx",
      "mantra-2026-11-23.db.idx",
    ]);
    const referenced = new Set(
      ["2026-11-22", "2026-11-23"].flatMap(
        (day) =>
          parseBackupIndex(readFileSync(join(home, "backups", `mantra-${day}.db.idx`), "utf8"))
            .chunks,
      ),
    );
    expect(chunkNames().sort()).toEqual([...referenced].sort().map((hash) => `${hash}.zst`));
  } finally {
    database.close();
    removeTempHome(home);
  }
});
