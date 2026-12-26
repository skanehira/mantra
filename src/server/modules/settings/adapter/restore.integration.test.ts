import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { startDatabase } from "../../../../shared/db/startup";
import { createRestoreFiles } from "./restore-files";
import { createSettingsDependencies } from "./dependencies";
import { createSettingsRoutes } from "./routes";
import { runRestore } from "../usecase/run-restore";
import type { RestoreSupervisor } from "../domain/ports";
import { separateDirectoriesIn } from "../../../../test/directories";
import { compressBackupFile } from "../../../../shared/settings/backup-codec";
import {
  backupChunkSize,
  chunkHash,
  compressChunk,
  encodeBackupIndex,
} from "../../../../shared/settings/backup-chunks";
import { createBackupStore } from "../../../../shared/settings/backup-store";

const at = new Date(2026, 10, 28, 10, 15).getTime();
const outsideProd = {
  error: { code: "conflict", message: "復元は vp run prod で起動したときだけできます。" },
};
const supervised = (): RestoreSupervisor => ({ request: async () => "accepted" });
const backupPath = (home: string) => join(home, "backups", "mantra-2026-11-25.db.zst");

async function writeBackup(
  home: string,
  sqlite: ReturnType<typeof openMigratedDatabase>["sqlite"],
) {
  const raw = join(home, "backups", "raw.tmp");
  await sqlite.backup(raw);
  await compressBackupFile(raw, backupPath(home));
  rmSync(raw, { force: true });
}

function setValue(db: ReturnType<typeof openMigratedDatabase>["sqlite"], value: string) {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sample', ?)").run(
    JSON.stringify(value),
  );
}
function values(db: ReturnType<typeof openMigratedDatabase>["sqlite"]) {
  return Object.fromEntries(
    db
      .prepare("SELECT key, value FROM settings")
      .all()
      .map((row) => {
        const { key, value } = row as { key: string; value: string };
        return [key, JSON.parse(value)];
      }),
  );
}

it.each([false, true])(
  "復元がSQLiteを検査した結果だけを採用する (壊れた写し=%s)",
  async (corrupt) => {
    const root = createTempHome();
    const directories = separateDirectoriesIn(root);
    const home = directories.data;
    const database = openMigratedDatabase(home);
    const files = createRestoreFiles(directories);
    try {
      mkdirSync(join(home, "backups"));
      setValue(database.sqlite, "before");
      if (corrupt) writeFileSync(backupPath(home), "invalid backup");
      else {
        const raw = join(home, "backups", "raw.tmp");
        await database.sqlite.backup(raw);
        await compressBackupFile(raw, backupPath(home));
        rmSync(raw, { force: true });
      }
      setValue(database.sqlite, "current");
      database.close();
      files.createRequest({ backupId: "2026-11-25", requestedAt: at });
      const result = await runRestore({ files, now: () => at });
      const opened = openMigratedDatabase(home);
      try {
        expect(values(opened.sqlite)).toMatchObject(
          corrupt
            ? {
                sample: "current",
                last_restore: {
                  backupId: "2026-11-25",
                  at,
                  status: "failed",
                  message: expect.any(String),
                },
              }
            : {
                sample: "before",
                last_restore: { backupId: "2026-11-25", at, status: "done", message: null },
              },
        );
        expect(result.status).toBe(corrupt ? "failed" : "done");
        expect(values(opened.sqlite).restore_generation).toEqual(
          corrupt ? undefined : { id: expect.any(String) },
        );
        expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
        expect(readdirSync(join(home, "backups")).sort()).toEqual([
          "before-restore-20261128-101500.db.zst",
          "mantra-2026-11-25.db.zst",
        ]);
        expect({
          data: readdirSync(home).sort(),
          state: readdirSync(directories.state).sort(),
        }).toEqual({
          data: ["backups", "mantra.db", "mantra.db-shm", "mantra.db-wal"],
          state: ["db.lock.guard", "restore-worker.lock.guard"],
        });
      } finally {
        opened.close();
      }
    } finally {
      if (database.sqlite.open) database.close();
      removeTempHome(root);
    }
  },
);

it("途中で止まった復元を起動時に記録して依頼を取り除く", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  database.close();
  try {
    writeFileSync(
      join(directories.state, "restore.json"),
      JSON.stringify({ backupId: "2026-11-25", requestedAt: at }),
    );
    writeFileSync(join(home, "restore-db.tmp"), "staged");
    const result = (
      await startDatabase({ directories, lock: { now: () => at + 1 } })
    )._unsafeUnwrap();
    try {
      expect(values(result.sqlite).last_restore).toEqual({
        backupId: "2026-11-25",
        at: at + 1,
        status: "failed",
        message: "復元の途中で止まりました",
      });
      expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
      expect(existsSync(join(home, "restore-db.tmp"))).toBe(false);
    } finally {
      result.close();
    }
  } finally {
    removeTempHome(root);
  }
});

it("親との IPC が無い画面のサーバーに復元を依頼すると、409 と vp run prod の文を返し、依頼を残さない", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const database = openMigratedDatabase(directories.data);
  try {
    mkdirSync(join(directories.data, "backups"));
    await writeBackup(directories.data, database.sqlite);
    const app = createSettingsRoutes(
      createSettingsDependencies(
        () => database.db,
        directories,
        () => {},
      ),
    );

    const response = await app.request("/backup/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ backupId: "2026-11-25" }),
    });

    expect([response.status, await response.json()]).toEqual([409, outsideProd]);
    expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
  } finally {
    database.close();
    removeTempHome(root);
  }
});

it("復元の公開APIが対象なし・親へ送れない依頼・二重依頼を区別する", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  const request = vi.fn(async (): Promise<"accepted" | "unavailable"> => "unavailable");
  try {
    mkdirSync(join(home, "backups"));
    const deps = createSettingsDependencies(
      () => database.db,
      directories,
      () => {},
      { supervisor: { request }, now: () => at },
    );
    const app = createSettingsRoutes(deps);
    const post = (backupId: string) =>
      app.request("/backup/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupId }),
      });
    expect((await post("2026-11-25")).status).toBe(404);
    await writeBackup(home, database.sqlite);
    const unsent = await post("2026-11-25");
    expect([unsent.status, await unsent.json()]).toEqual([409, outsideProd]);
    expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
    request.mockImplementation(async () => "accepted" as const);
    const [response, duplicate] = await Promise.all([post("2026-11-25"), post("2026-11-25")]);
    expect([response.status, duplicate.status]).toEqual([202, 409]);
    const accepted = (await response.json()) as { requestId: string };
    expect(accepted).toEqual({ restarting: true, requestId: expect.any(String) });
    expect(await (await app.request(`/backup/restore/${accepted.requestId}`)).json()).toEqual({
      status: "pending",
    });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    database.close();
    removeTempHome(root);
  }
});

it("復元の処理が置き換えの前に止まっているあいだに起動し直しても、依頼を保って一つの復元を追跡する", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const files = createRestoreFiles(directories);
  const wait = () => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { resolve, promise };
  };
  const reached = wait();
  const resume = wait();
  const request = vi.fn(async (): Promise<"accepted" | "unavailable"> => "accepted");
  let database = openMigratedDatabase(home);
  try {
    mkdirSync(join(home, "backups"));
    setValue(database.sqlite, "restored");
    await writeBackup(home, database.sqlite);
    setValue(database.sqlite, "current");
    const deps = createSettingsDependencies(
      () => database.db,
      directories,
      () => {},
      { supervisor: { request }, now: () => at },
    );
    const app = createSettingsRoutes(deps);
    const post = () =>
      app.request("/backup/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupId: "2026-11-25" }),
      });
    const accepted = (await (await post()).json()) as { requestId?: string };
    database.close();
    const pending = runRestore({
      files: {
        ...files,
        async replace(...args) {
          reached.resolve();
          await resume.promise;
          return files.replace(...args);
        },
      },
      now: () => at,
    });
    await reached.promise;
    let duplicate: number;
    try {
      database = (await startDatabase({ directories }))._unsafeUnwrap();
      duplicate = (await post()).status;
      database.close();
    } finally {
      resume.resolve();
      await pending;
    }
    database = openMigratedDatabase(home);
    expect(duplicate).toBe(409);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await (await app.request(`/backup/restore/${accepted.requestId}`)).json()).toMatchObject(
      { status: "done", backupId: "2026-11-25" },
    );
    expect(values(database.sqlite).sample).toBe("restored");
  } finally {
    if (database.sqlite.open) database.close();
    removeTempHome(root);
  }
});

it("置き換えに失敗しても接続中のHTTPから同じ依頼の結果を読める", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  const files = createRestoreFiles(directories);
  try {
    mkdirSync(join(home, "backups"));
    await writeBackup(home, database.sqlite);
    const app = createSettingsRoutes(
      createSettingsDependencies(
        () => database.db,
        directories,
        () => {},
        { supervisor: supervised(), now: () => at },
      ),
    );
    const post = () =>
      app.request("/backup/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupId: "2026-11-25" }),
      });
    const accepted = (await (await post()).json()) as { requestId: string };
    await runRestore({
      files: {
        ...files,
        replace: async () => {
          throw new Error("データベースに接続中の処理があります。");
        },
      },
      now: () => at,
    });
    const lookup = await app.request(`/backup/restore/${accepted.requestId}`);
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toEqual({
      requestId: accepted.requestId,
      at,
      backupId: "2026-11-25",
      status: "failed",
      message: "データベースに接続中の処理があります。",
    });
    const another = (await (await post()).json()) as { requestId: string };
    expect(another.requestId).not.toBe(accepted.requestId);
    expect(await (await app.request(`/backup/restore/${another.requestId}`)).json()).toEqual({
      status: "pending",
    });
    expect((await app.request(`/backup/restore/${accepted.requestId}`)).status).toBe(200);
    expect(database.sqlite.open).toBe(true);
    expect((await app.request("/backup/restore/22222222-2222-4222-8222-222222222222")).status).toBe(
      404,
    );
  } finally {
    database.close();
    removeTempHome(root);
  }
});

it("補助の結果ファイルを置き換えられなくても置き換えの失敗を照会し次の依頼を受けられる", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const db = openMigratedDatabase(home);
  const files = createRestoreFiles(directories);
  try {
    mkdirSync(join(home, "backups"));
    await writeBackup(home, db.sqlite);
    mkdirSync(join(directories.state, "restore-result.json"));
    const app = createSettingsRoutes(
      createSettingsDependencies(
        () => db.db,
        directories,
        () => {},
        { supervisor: supervised(), now: () => at },
      ),
    );
    const post = () =>
      app.request("/backup/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupId: "2026-11-25" }),
      });
    const accepted = (await (await post()).json()) as { requestId: string };
    await runRestore({
      files: {
        ...files,
        replace: async () => {
          throw new Error("データベースに接続中の処理があります。");
        },
      },
      now: () => at,
    });
    expect(await (await app.request(`/backup/restore/${accepted.requestId}`)).json()).toEqual({
      requestId: accepted.requestId,
      at,
      backupId: "2026-11-25",
      status: "failed",
      message: "データベースに接続中の処理があります。",
    });
    const second = await post();
    expect(second.status).toBe(202);
    const another = (await second.json()) as { requestId: string };
    expect(await (await app.request(`/backup/restore/${another.requestId}`)).json()).toEqual({
      status: "pending",
    });
  } finally {
    db.close();
    removeTempHome(root);
  }
});

it("中断からの起動は、補助結果を読めなくても同じ受付の失敗を維持して後始末する", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const db = openMigratedDatabase(home);
  const requestId = "11111111-1111-4111-8111-111111111111";
  const outcome = {
    requestId,
    at,
    backupId: "2026-11-25",
    status: "failed",
    message: "ランナーを停止できませんでした。",
  };
  try {
    db.sqlite
      .prepare("INSERT INTO settings (key,value) VALUES ('last_restore',?)")
      .run(JSON.stringify(outcome));
    db.close();
    mkdirSync(join(directories.state, "restore-result.json"));
    createRestoreFiles(directories).createRequest({
      requestId,
      backupId: "2026-11-25",
      requestedAt: at,
    });
    const reopened = (await startDatabase({ directories }))._unsafeUnwrap();
    try {
      expect(values(reopened.sqlite).last_restore).toEqual(outcome);
      expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
    } finally {
      reopened.close();
    }
  } finally {
    if (db.sqlite.open) db.close();
    removeTempHome(root);
  }
});

it("置き換えたデータベースに受付番号と成功を書き、置き換えのあとに SQLite へ結果を保存できなくても成功を返す", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const db = openMigratedDatabase(home);
  const files = createRestoreFiles(directories);
  const requestId = "11111111-1111-4111-8111-111111111111";
  const warning = vi.fn();
  try {
    mkdirSync(join(home, "backups"));
    setValue(db.sqlite, "saved");
    await writeBackup(home, db.sqlite);
    setValue(db.sqlite, "current");
    db.close();
    files.createRequest({ requestId, backupId: "2026-11-25", requestedAt: at });

    const result = await runRestore({
      files: {
        ...files,
        recordDatabaseResult: async () => {
          throw new Error("データベースに書けませんでした。");
        },
      },
      now: () => at,
      warning,
    });

    const done = { requestId, backupId: "2026-11-25", at, status: "done", message: null };
    expect(result).toEqual(done);
    expect(warning).toHaveBeenCalledExactlyOnceWith("database", expect.any(Error));
    const reopened = openMigratedDatabase(home);
    try {
      expect(values(reopened.sqlite)).toMatchObject({
        sample: "saved",
        last_restore: done,
        restore_generation: { id: expect.any(String), requestId },
      });
    } finally {
      reopened.close();
    }
    expect(files.lookup(requestId)).toEqual(done);
    expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
  } finally {
    if (db.sqlite.open) db.close();
    removeTempHome(root);
  }
});

it("旧い .db の写しからも復元でき、復元直前の写しは圧縮して残す", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  const files = createRestoreFiles(directories);
  try {
    mkdirSync(join(home, "backups"), { recursive: true });
    setValue(database.sqlite, "before");
    await database.sqlite.backup(join(home, "backups", "mantra-2026-11-25.db"));
    setValue(database.sqlite, "current");
    database.close();
    files.createRequest({ backupId: "2026-11-25", requestedAt: at });
    const result = await runRestore({ files, now: () => at });
    expect(result.status).toBe("done");
    expect(readdirSync(join(home, "backups")).sort()).toEqual([
      "before-restore-20261128-101500.db.zst",
      "mantra-2026-11-25.db",
    ]);
    const opened = openMigratedDatabase(home);
    try {
      expect(values(opened.sqlite).sample).toBe("before");
    } finally {
      opened.close();
    }
  } finally {
    if (database.sqlite.open) database.close();
    removeTempHome(root);
  }
});

async function writeChunkedBackup(
  directories: ReturnType<typeof separateDirectoriesIn>,
  sqlite: ReturnType<typeof openMigratedDatabase>["sqlite"],
  day = "2026-11-25",
) {
  mkdirSync(join(directories.data, "backups"), { recursive: true });
  const raw = join(directories.data, "backups", "raw.tmp");
  await sqlite.backup(raw);
  const store = createBackupStore(directories);
  const index = await store.writeSnapshot(raw, day);
  rmSync(raw, { force: true });
  return index;
}

it("チャンクの写しから復元でき、途中の一時ファイルは次の起動の準備で消える", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  const files = createRestoreFiles(directories);
  try {
    setValue(database.sqlite, "before");
    const index = await writeChunkedBackup(directories, database.sqlite);
    setValue(database.sqlite, "current");
    database.close();
    const leftoverIndex = join(home, "backups", "mantra-2026-11-24.db.tmp");
    const leftoverChunk = join(home, "backups", "chunks", `${index.chunks[0]}.zst.tmp`);
    writeFileSync(leftoverIndex, "partial");
    writeFileSync(leftoverChunk, "partial");
    files.createRequest({ backupId: "2026-11-25", requestedAt: at });
    const result = await runRestore({ files, now: () => at });
    expect(result).toEqual({
      backupId: "2026-11-25",
      at,
      status: "done",
      message: null,
    });
    const opened = openMigratedDatabase(home);
    try {
      expect(values(opened.sqlite)).toMatchObject({
        sample: "before",
        last_restore: { backupId: "2026-11-25", at, status: "done", message: null },
        restore_generation: { id: expect.any(String) },
      });
    } finally {
      opened.close();
    }
    expect(readdirSync(join(home, "backups")).sort()).toEqual([
      "before-restore-20261128-101500.db.zst",
      "chunks",
      "mantra-2026-11-24.db.tmp",
      "mantra-2026-11-25.db.idx",
    ]);
    createBackupStore(directories).prepare();
    expect(existsSync(leftoverIndex)).toBe(false);
    expect(existsSync(leftoverChunk)).toBe(false);
  } finally {
    if (database.sqlite.open) database.close();
    removeTempHome(root);
  }
});

it.each([
  ["missing", "バックアップのチャンクが見つかりません。"],
  ["corrupt", "バックアップのチャンクが壊れています。"],
  ["hash_mismatch", "バックアップのチャンクが壊れています。"],
  ["short_chunk", "バックアップのチャンクが壊れています。"],
] as const)(
  "チャンクが%sなら復元に失敗し、last_restore 以外は元のデータベースと設定を変えない",
  async (kind, message) => {
    const root = createTempHome();
    const directories = separateDirectoriesIn(root);
    const home = directories.data;
    const database = openMigratedDatabase(home);
    const files = createRestoreFiles(directories);
    try {
      if (kind === "short_chunk")
        database.sqlite
          .prepare("INSERT INTO settings (key, value) VALUES ('padding', ?)")
          .run(JSON.stringify("x".repeat(backupChunkSize + 100)));
      setValue(database.sqlite, "before");
      const index = await writeChunkedBackup(directories, database.sqlite);
      setValue(database.sqlite, "current");
      const before = values(database.sqlite);
      database.close();
      const chunkPath = join(home, "backups", "chunks", `${index.chunks[0]}.zst`);
      if (kind === "missing") rmSync(chunkPath);
      else if (kind === "corrupt") writeFileSync(chunkPath, "broken");
      else if (kind === "hash_mismatch")
        writeFileSync(chunkPath, compressChunk(Buffer.from("別の本文")));
      else {
        expect(index.chunks.length).toBeGreaterThan(1);
        const short = Buffer.from("short");
        const hash = chunkHash(short);
        writeFileSync(
          join(home, "backups", "mantra-2026-11-25.db.idx"),
          encodeBackupIndex({ ...index, chunks: [hash, ...index.chunks.slice(1)] }),
        );
        writeFileSync(join(home, "backups", "chunks", `${hash}.zst`), compressChunk(short));
      }
      files.createRequest({ backupId: "2026-11-25", requestedAt: at });
      const result = await runRestore({ files, now: () => at });
      expect(result).toEqual({
        backupId: "2026-11-25",
        at,
        status: "failed",
        message,
      });
      const opened = openMigratedDatabase(home);
      try {
        const after = values(opened.sqlite);
        expect(after.last_restore).toEqual({
          backupId: "2026-11-25",
          at,
          status: "failed",
          message,
        });
        expect(after.restore_generation).toBeUndefined();
        const { last_restore: _restored, ...unchanged } = after;
        expect(unchanged).toEqual(before);
      } finally {
        opened.close();
      }
      expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
      expect(existsSync(join(home, "restore-db.tmp"))).toBe(false);
      expect(existsSync(join(home, "backups", "before-restore-20261128-101500.db.zst"))).toBe(true);
    } finally {
      if (database.sqlite.open) database.close();
      removeTempHome(root);
    }
  },
);

it("更新の途中で親が復元を断ったら restore.json を消し、409 と更新中の文を返す", async () => {
  const root = createTempHome();
  const directories = separateDirectoriesIn(root);
  const home = directories.data;
  const database = openMigratedDatabase(home);
  try {
    mkdirSync(join(home, "backups"));
    await writeBackup(home, database.sqlite);
    const app = createSettingsRoutes(
      createSettingsDependencies(
        () => database.db,
        directories,
        () => {},
        {
          supervisor: { request: async () => "denied" },
          now: () => at,
        },
      ),
    );

    const response = await app.request("/backup/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ backupId: "2026-11-25" }),
    });

    expect([response.status, await response.json()]).toEqual([
      409,
      {
        error: {
          code: "conflict",
          message: "更新中です。終わってから、もう一度操作してください。",
        },
      },
    ]);
    expect(existsSync(join(directories.state, "restore.json"))).toBe(false);
  } finally {
    database.close();
    removeTempHome(root);
  }
});
