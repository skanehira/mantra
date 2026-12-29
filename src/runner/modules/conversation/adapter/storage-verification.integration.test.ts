import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { createSettingsDependencies } from "../../../../server/modules/settings/adapter/dependencies";
import { createSettingsRoutes } from "../../../../server/modules/settings/adapter/routes";
import { decompressEventContent } from "../../../../shared/conversation/event-storage";
import { openDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { writeBackupRetentionDays } from "../../../../shared/settings/backup-retention";
import { parseBackupIndex } from "../../../../shared/settings/backup-chunks";
import { createBackupStore } from "../../../../shared/settings/backup-store";
import { separateDirectoriesIn } from "../../../../test/directories";
import { createBackupFiles } from "../../settings/adapter/backup-files";
import {
  cleanupConsumedConversations,
  selectCleanupConversationIds,
} from "./cleanup-conversations";
import {
  compactConversationEvents,
  conversationEventsStorageCompactedKey,
} from "./compact-conversation-events";

function fixture() {
  const home = createTempHome();
  const directories = separateDirectoriesIn(home);
  const database = openMigratedDatabase(directories.data);
  const { sqlite } = database;
  sqlite.exec("INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0)");
  sqlite.exec(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'P', '/p', 'main', 'w')",
  );
  const insertConversation = sqlite.prepare(
    `INSERT INTO conversations (id, project_id, kind, cwd, run_state, last_seq, stage, stage_changed_at, stage_manual)
     VALUES (?, 'p', 'chat', '/p', 'idle', ?, CASE WHEN ? IS NULL THEN NULL ELSE 'done' END, ?, CASE WHEN ? IS NULL THEN 0 ELSE 1 END)`,
  );
  const insertEvent = sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const insertScan = sqlite.prepare(
    "INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at) VALUES (?, ?, 10)",
  );
  const insertCandidate = sqlite.prepare(
    `INSERT INTO lesson_candidates
       (id, conversation_id, project_id, conversation_started_at, seq_from, seq_to, occurred_at,
        kind, statement, applies_when, rule_status, direction, first_failed_stage, target,
        flagged, urgency, note, discard_reason, created_at)
     VALUES (?, ?, 'p', 1, 1, 1, 10, 'scope', '範囲を確かめる', '着手時', 'absent', 'short',
             'design', 'harness', 0, 'normal', 'メモ', ?, 10)`,
  );
  const notices: unknown[] = [];
  return {
    directories,
    database,
    sqlite,
    notices,
    insertConversation,
    insertEvent,
    insertScan,
    insertCandidate,
    cleanup() {
      return cleanupConsumedConversations({
        sqlite,
        notice: (notice) => notices.push(notice),
        detach: () => {},
        log: () => {},
      });
    },
    close() {
      database.close();
      removeTempHome(home);
    },
  };
}

function tempFiles(directory: string): string[] {
  try {
    return readdirSync(directory).filter((name) => name.endsWith(".tmp"));
  } catch {
    return [];
  }
}

describe("同時実行・二重実行", () => {
  it("圧縮を途中で止めても再開すると、記録が欠けずにすべて縮む", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      f.insertConversation.run("c", 3, 100, 100, 100);
      sqlite.transaction(() => {
        for (let seq = 1; seq <= 3; seq++)
          f.insertEvent.run(
            "c",
            seq,
            "tool_result",
            JSON.stringify({
              tool_use_id: `t${seq}`,
              is_error: false,
              content: `本文 ${seq}\n二行目`,
              truncated: false,
              bytes: 10,
            }),
            10,
          );
      })();
      sqlite.exec(
        "CREATE TRIGGER fail_3 BEFORE UPDATE ON conversation_events WHEN OLD.seq = 3 BEGIN SELECT RAISE(ABORT, 'fail'); END;",
      );
      expect(() => compactConversationEvents(sqlite, { batchSize: 2 })).toThrow("fail");
      expect(
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM conversation_events WHERE seq <= 2 AND content_z IS NOT NULL",
          )
          .get(),
      ).toEqual({ count: 2 });
      expect(
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM conversation_events WHERE seq = 3 AND content_z IS NULL",
          )
          .get(),
      ).toEqual({ count: 1 });
      expect(
        sqlite
          .prepare("SELECT 1 FROM settings WHERE key = ?")
          .get(conversationEventsStorageCompactedKey),
      ).toBeUndefined();
      sqlite.exec("DROP TRIGGER fail_3");
      expect(compactConversationEvents(sqlite, { batchSize: 2 })).toBe(true);
      const rows = sqlite
        .prepare("SELECT seq, payload, content_z AS contentZ FROM conversation_events ORDER BY seq")
        .all() as { seq: number; payload: string; contentZ: Buffer }[];
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(JSON.parse(row.payload)).toMatchObject({ lines: 2 });
        expect(JSON.parse(row.payload)).not.toHaveProperty("content");
        expect(decompressEventContent(row.contentZ)).toBe(`本文 ${row.seq}\n二行目`);
      }
    } finally {
      f.close();
    }
  });

  it("削除とバックアップを続けて 2 回動かしても、記録が欠けず、2 回目は同じ結果になり、壊れたバックアップを残さない", async () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      f.insertConversation.run("a", 1, 100, 100, 100);
      f.insertScan.run("a", 1);
      f.insertCandidate.run("ca", "a", "duplicate");
      f.insertEvent.run(
        "a",
        1,
        "assistant_text",
        JSON.stringify({ text: "消す会話の記録", parent_tool_use_id: null }),
        10,
      );
      f.insertConversation.run("b", 1, null, null, null);
      f.insertEvent.run(
        "b",
        1,
        "tool_result",
        JSON.stringify({
          tool_use_id: "t1",
          is_error: false,
          content: "残す会話の本文",
          truncated: false,
          bytes: 10,
        }),
        10,
      );
      expect(compactConversationEvents(sqlite)).toBe(true);
      const files = createBackupFiles(f.directories, sqlite);
      const store = createBackupStore(f.directories);

      expect(f.cleanup()).toEqual({ deleted: ["a"] });
      expect(f.cleanup()).toEqual({ deleted: [] });
      expect(f.notices).toHaveLength(1);
      expect(sqlite.prepare("SELECT id FROM conversations").all()).toEqual([{ id: "b" }]);
      const kept = sqlite
        .prepare(
          "SELECT payload, content_z AS contentZ FROM conversation_events WHERE conversation_id = 'b'",
        )
        .get() as { payload: string; contentZ: Buffer };
      expect(decompressEventContent(kept.contentZ)).toBe("残す会話の本文");
      expect(JSON.parse(kept.payload)).toMatchObject({ lines: 1 });

      await files.write("2026-11-25");
      const first = parseBackupIndex(
        readFileSync(join(f.directories.data, "backups", "mantra-2026-11-25.db.idx"), "utf8"),
      );
      await files.write("2026-11-25");
      const second = parseBackupIndex(
        readFileSync(join(f.directories.data, "backups", "mantra-2026-11-25.db.idx"), "utf8"),
      );
      expect(second).toEqual(first);
      expect(tempFiles(join(f.directories.data, "backups"))).toEqual([]);
      expect(tempFiles(join(f.directories.data, "backups", "chunks"))).toEqual([]);
      const output = join(f.directories.data, "expanded.db");
      await store.expandIndex(
        join(f.directories.data, "backups", "mantra-2026-11-25.db.idx"),
        output,
      );
      expect(statSync(output).size).toBeGreaterThan(0);
    } finally {
      f.close();
    }
  });

  it("バックアップ中に設定を保存すると、片付けは書き出しのあとに直列に動き、壊れたバックアップを残さない", async () => {
    const f = fixture();
    try {
      const { sqlite, directories } = f;
      f.insertConversation.run("b", 1, null, null, null);
      const store = createBackupStore(directories);
      const rawDir = join(directories.data, "raw");
      mkdirSync(rawDir);
      for (const day of ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"]) {
        const raw = join(rawDir, `${day}.db`);
        writeFileSync(raw, Buffer.concat([Buffer.alloc(256 * 1024, 7), Buffer.from(day)]));
        await store.writeSnapshot(raw, day);
      }
      let releaseBackup!: () => void;
      const backupGate = new Promise<void>((resolve) => {
        releaseBackup = resolve;
      });
      let backupEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        backupEntered = resolve;
      });
      const gated = new Proxy(sqlite, {
        get(target, property) {
          if (property === "backup")
            return async (destination: string) => {
              await target.backup(destination);
              backupEntered();
              await backupGate;
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as unknown as Database.Database;
      const files = createBackupFiles(directories, gated);
      const write = files.write("2026-11-24");
      await entered;

      const app = createSettingsRoutes(
        createSettingsDependencies(
          () => f.database.db,
          directories,
          () => {},
          undefined,
          undefined,
          () => {},
        ),
      );
      const responsePromise = app.request("/settings/backup", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ retentionDays: 2 }),
      });
      await expect
        .poll(
          () =>
            (
              sqlite
                .prepare("SELECT value FROM settings WHERE key = 'backup_retention_days'")
                .get() as { value: string } | undefined
            )?.value,
        )
        .toBe("2");
      expect(existsSync(join(directories.state, "backups.lock"))).toBe(true);
      releaseBackup();
      await write;
      const response = await responsePromise;
      expect([response.status, await response.json()]).toEqual([200, { retentionDays: 2 }]);
      expect(
        readdirSync(join(directories.data, "backups"))
          .filter((name) => name.endsWith(".idx"))
          .sort(),
      ).toEqual(["mantra-2026-11-23.db.idx", "mantra-2026-11-24.db.idx"]);
      const referenced = new Set(
        ["2026-11-23", "2026-11-24"].flatMap(
          (day) =>
            parseBackupIndex(
              readFileSync(join(directories.data, "backups", `mantra-${day}.db.idx`), "utf8"),
            ).chunks,
        ),
      );
      expect(
        readdirSync(join(directories.data, "backups", "chunks"))
          .filter((name) => name.endsWith(".zst"))
          .sort(),
      ).toEqual([...referenced].sort().map((hash) => `${hash}.zst`));
      expect(tempFiles(join(directories.data, "backups"))).toEqual([]);
      expect(tempFiles(join(directories.data, "backups", "chunks"))).toEqual([]);
      const output = join(directories.data, "expanded.db");
      await store.expandIndex(
        join(directories.data, "backups", "mantra-2026-11-24.db.idx"),
        output,
      );
      expect(statSync(output).size).toBeGreaterThan(0);
      expect(existsSync(join(directories.state, "backups.lock"))).toBe(false);
      expect(existsSync(join(directories.state, "backups.lock.guard"))).toBe(true);
    } finally {
      f.close();
    }
  });
});

const copyPath = process.env.MANTRA_STORAGE_COPY;
describe.skipIf(!copyPath)("実データの写しでのデータ量・境界の検証", () => {
  it("旧い記録の圧縮・日ごとの削除・3日分のバックアップで、DBとチャンクが目標以下になり、対象の会話がすべて消える", async () => {
    const home = createTempHome();
    const directories = separateDirectoriesIn(home);
    try {
      copyFileSync(copyPath!, join(directories.data, "mantra.db"));
      for (const suffix of ["-wal", "-shm"])
        if (existsSync(copyPath! + suffix))
          copyFileSync(copyPath! + suffix, join(directories.data, "mantra.db" + suffix));
      const original = openDatabase({
        data: directories.data,
        state: join(home, "state"),
        runtime: join(home, "runtime"),
      });
      let closedChatIds: string[] = [];
      try {
        closedChatIds = (
          original.sqlite
            .prepare("SELECT id FROM conversations WHERE kind = 'chat' AND closed_at IS NOT NULL")
            .all() as { id: string }[]
        ).map(({ id }) => id);
      } finally {
        original.close();
      }
      const opened = openMigratedDatabase(directories.data);
      try {
        const db = opened.sqlite;
        const eventsBefore = (
          db.prepare("SELECT COUNT(*) AS count FROM conversation_events").get() as {
            count: number;
          }
        ).count;
        expect(
          (
            db
              .prepare(
                "SELECT COUNT(*) AS count FROM conversations WHERE kind = 'chat' AND closed_at IS NOT NULL",
              )
              .get() as { count: number }
          ).count,
        ).toBe(0);
        if (closedChatIds.length > 0) {
          const migrated = db
            .prepare(
              `SELECT id, stage FROM conversations WHERE id IN (${closedChatIds.map(() => "?").join(", ")})`,
            )
            .all(...closedChatIds) as { id: string; stage: string | null }[];
          expect(migrated).toHaveLength(closedChatIds.length);
          for (const row of migrated) expect(["done", "design_completed"]).toContain(row.stage);
        }
        const compacted = db
          .prepare("SELECT 1 FROM settings WHERE key = ?")
          .get(conversationEventsStorageCompactedKey);
        expect(compactConversationEvents(db)).toBe(compacted === undefined);
        const targets = selectCleanupConversationIds(db);
        const cleaned = cleanupConsumedConversations({
          sqlite: db,
          notice: () => {},
          detach: () => {},
          log: (message, error) => console.error(message, error),
        });
        expect(cleaned.deleted).toEqual(targets);
        if (targets.length > 0) {
          const remaining = db
            .prepare(
              `SELECT COUNT(*) AS count FROM conversations WHERE id IN (${targets.map(() => "?").join(", ")})`,
            )
            .get(...targets) as { count: number };
          expect(remaining.count).toBe(0);
        }
        const withdrawnIds = (
          db
            .prepare("SELECT id FROM conversations WHERE kind = 'chat' AND stage = 'withdrawn'")
            .all() as {
            id: string;
          }[]
        ).map(({ id }) => id);
        for (const id of withdrawnIds) expect(targets).not.toContain(id);
        writeBackupRetentionDays(db, 3);
        const files = createBackupFiles(directories, db);
        for (const day of ["2026-11-24", "2026-11-25", "2026-11-26"]) await files.write(day);
        db.pragma("wal_checkpoint(TRUNCATE)");
        const dbSize = statSync(join(directories.data, "mantra.db")).size;
        const chunksDir = join(directories.data, "backups", "chunks");
        const chunkBytes = readdirSync(chunksDir)
          .filter((name) => name.endsWith(".zst"))
          .reduce((total, name) => total + statSync(join(chunksDir, name)).size, 0);
        const uncompacted = (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM conversation_events WHERE type = 'tool_result' AND (content_z IS NULL OR length(content_z) = 0)",
            )
            .get() as { count: number }
        ).count;
        console.log(
          `MANTRA_STORAGE_VERIFICATION db=${dbSize} chunks=${chunkBytes} events=${eventsBefore} deleted=${targets.length}`,
        );
        expect(uncompacted).toBe(0);
        expect(dbSize).toBeLessThanOrEqual(1.2 * 1024 ** 3);
        expect(chunkBytes).toBeLessThanOrEqual(1024 ** 3);
        expect(
          readdirSync(join(directories.data, "backups")).filter((name) => name.endsWith(".idx")),
        ).toHaveLength(3);
      } finally {
        opened.close();
      }
    } finally {
      removeTempHome(home);
    }
  }, 600_000);
});
