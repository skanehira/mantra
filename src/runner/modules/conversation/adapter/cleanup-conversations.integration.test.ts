import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { readLessons } from "../../../../shared/lessons/lesson-read-repository";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { endWithdrawalKeyPrefix, retiredUsageTimerKey } from "../../../../shared/ipc";
import { FakeGit } from "../../../../test/fake-git";
import {
  cleanupConsumedConversations,
  selectCleanupConversationIds,
} from "./cleanup-conversations";
import { startCleanupSchedule } from "../usecase/cleanup-schedule";
import type { Clock } from "../../../../shared/clock";

function fixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const sqlite = database.sqlite;
  sqlite.exec("INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0)");
  sqlite.exec(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'P', '/p', 'main', 'w')",
  );
  const deletedNotices: Extract<
    Parameters<Parameters<typeof cleanupConsumedConversations>[0]["notice"]>[0],
    { kind: "conversations_deleted" }
  >[] = [];
  const logs: { message: string; error?: unknown }[] = [];
  const detached: string[][] = [];
  return {
    home,
    database,
    sqlite,
    notices: deletedNotices,
    logs,
    detached,
    cleanup() {
      return cleanupConsumedConversations({
        sqlite,
        notice: (notice) => deletedNotices.push(notice),
        detach: (ids) => {
          detached.push(ids);
        },
        log: (message, error) => logs.push({ message, error }),
      });
    },
    close() {
      database.close();
      removeTempHome(home);
    },
  };
}

function conversation(
  sqlite: Database.Database,
  id: string,
  values: {
    kind?: "chat" | "thread";
    parent?: string | null;
    closedAt?: number | null;
    lastSeq?: number;
    stage?: string | null;
    worktreeId?: string | null;
    cwd?: string;
    title?: string;
  } = {},
) {
  const kind = values.kind ?? "chat";
  const closedAt =
    values.closedAt === undefined ? (kind === "thread" ? 100 : null) : values.closedAt;
  const stage =
    kind === "chat" ? (values.stage ?? (values.closedAt === null ? null : "done")) : null;
  sqlite
    .prepare(
      `INSERT INTO conversations
         (id, project_id, kind, parent_conversation_id, title, cwd, worktree_id, run_state, last_seq, closed_at, stage, stage_changed_at, stage_manual)
       VALUES (?, 'p', ?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      kind,
      values.parent ?? null,
      values.title ?? `会話 ${id}`,
      values.cwd ?? "/p",
      values.worktreeId ?? null,
      values.lastSeq ?? 1,
      closedAt,
      stage,
      stage === null ? null : (values.closedAt ?? 100),
      stage === null ? 0 : 1,
    );
}

function scan(sqlite: Database.Database, conversationId: string, throughSeq = 1) {
  sqlite
    .prepare(
      "INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at) VALUES (?, ?, 10)",
    )
    .run(conversationId, throughSeq);
}

function candidate(
  sqlite: Database.Database,
  id: string,
  conversationId: string,
  values: {
    lessonId?: string | null;
    discardReason?: string | null;
    flagged?: boolean;
    startedAt?: number;
    occurredAt?: number;
    title?: string | null;
  } = {},
) {
  sqlite
    .prepare(
      `INSERT INTO lesson_candidates
         (id, conversation_id, project_id, conversation_started_at, conversation_title,
          seq_from, seq_to, occurred_at, kind, statement, applies_when, rule_status,
          direction, first_failed_stage, target, flagged, urgency, note, lesson_id,
          discard_reason, created_at)
       VALUES (?, ?, 'p', ?, ?, 1, 1, ?, 'scope', '範囲を確かめる', '着手時', 'absent',
               'short', 'design', 'harness', ?, 'normal', 'メモ', ?, ?, 10)`,
    )
    .run(
      id,
      conversationId,
      values.startedAt ?? 1,
      values.title ?? `題名 ${conversationId}`,
      values.occurredAt ?? 10,
      values.flagged ? 1 : 0,
      values.lessonId ?? null,
      values.discardReason ?? null,
    );
}

function lesson(
  sqlite: Database.Database,
  id: string,
  values: {
    appliedAt?: number | null;
    dismissedAt?: number | null;
    mergedInto?: string | null;
    target?: string;
    kind?: string;
  } = {},
) {
  sqlite
    .prepare(
      `INSERT INTO lessons
         (id, project_id, kind, statement, applies_when, rule_status, direction,
          first_failed_stage, target, applied_at, dismissed_at, merged_into, created_at, updated_at)
       VALUES (?, 'p', ?, '範囲を確かめる', '着手時', 'absent', 'short', 'design', ?, ?, ?, ?, 10, 10)`,
    )
    .run(
      id,
      values.kind ?? "scope",
      values.target ?? "harness",
      values.appliedAt ?? null,
      values.dismissedAt ?? null,
      values.mergedInto ?? null,
    );
}

function notification(
  sqlite: Database.Database,
  id: string,
  conversationId: string,
  dismissedAt: number | null = null,
) {
  sqlite
    .prepare(
      `INSERT INTO notifications
         (id, target_kind, target_id, reason, title, body, created_at, dismissed_at)
       VALUES (?, 'conversation', ?, 'question', '題名', '本文', 10, ?)`,
    )
    .run(id, conversationId, dismissedAt);
}

class TestClock implements Clock {
  time: number;
  timers = new Map<number, { at: number; callback: () => void | Promise<void> }>();
  private seq = 0;
  constructor(time: number) {
    this.time = time;
  }
  now = () => this.time;
  setTimeout(callback: () => void | Promise<void>, ms: number): () => void {
    const id = ++this.seq;
    this.timers.set(id, { at: this.time + ms, callback });
    return () => {
      this.timers.delete(id);
    };
  }
  async advance(ms: number): Promise<void> {
    this.time += ms;
    for (const id of Array.from(this.timers.keys())) {
      const timer = this.timers.get(id)!;
      if (timer.at <= this.time) {
        this.timers.delete(id);
        await timer.callback();
      }
    }
  }
}

describe("過去の会話の削除", () => {
  it("消費済みの閉じた会話を削除し、通知・画像・ストック・引き継ぎ・設定を片付け、知らせを出す", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "a");
      conversation(sqlite, "b", { closedAt: null, lastSeq: 0 });
      scan(sqlite, "a");
      candidate(sqlite, "ca", "a", { discardReason: "duplicate" });
      sqlite
        .prepare(
          "INSERT INTO lesson_failures (conversation_id, failures, last_kind, last_detail, last_attempts, last_duration_ms, last_seq, last_failed_at) VALUES ('a', 1, 'parse', '理由', 1, 10, 1, 10)",
        )
        .run();
      notification(sqlite, "n1", "a");
      notification(sqlite, "n2", "b");
      sqlite
        .prepare(
          "INSERT INTO image_blobs (hash, media_type, bytes, data) VALUES ('shared', 'image/png', 1, ?), ('only-a', 'image/png', 1, ?)",
        )
        .run(Buffer.from([1]), Buffer.from([2]));
      sqlite
        .prepare(
          "INSERT INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES ('a', 'i1', 'shared', 10), ('a', 'i3', 'only-a', 10), ('b', 'i2', 'shared', 10)",
        )
        .run();
      sqlite
        .prepare(
          "INSERT INTO stock_items (id, conversation_id, kind, text, state, thread_conversation_id) VALUES ('s1', 'b', 'question', '質問', 'stocked', 'a')",
        )
        .run();
      sqlite
        .prepare(
          "INSERT INTO cli_session_imports (id, project_id, agent, source_session_id, conversation_id, state) VALUES ('i1', 'p', 'claude', 'src', 'a', 'imported')",
        )
        .run();
      sqlite
        .prepare(
          "INSERT INTO settings (key, value) VALUES (?, '{}'), (?, '1'), (?, '{}'), (?, '1')",
        )
        .run(
          endWithdrawalKeyPrefix + "a",
          retiredUsageTimerKey("a"),
          endWithdrawalKeyPrefix + "b",
          retiredUsageTimerKey("b"),
        );
      sqlite
        .prepare(
          "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w1', 'p', '/tmp/wt', 'feature/x', 'user')",
        )
        .run();
      sqlite.prepare("UPDATE conversations SET worktree_id = 'w1' WHERE id = 'a'").run();

      expect(f.cleanup()).toEqual({ deleted: ["a"] });
      expect(f.detached).toEqual([["a"]]);
      expect(f.notices).toEqual([
        {
          kind: "conversations_deleted",
          conversations: [{ conversation_id: "a", project_id: "p" }],
          notifications: [{ conversation_id: "a", ids: ["n1"] }],
        },
      ]);
      expect(sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
        { id: "b" },
      ]);
      expect(sqlite.prepare("SELECT id FROM notifications ORDER BY id").all()).toEqual([
        { id: "n2" },
      ]);
      expect(
        sqlite
          .prepare(
            "SELECT conversation_id AS conversationId, image_id AS imageId FROM conversation_images ORDER BY image_id",
          )
          .all(),
      ).toEqual([{ conversationId: "b", imageId: "i2" }]);
      expect(sqlite.prepare("SELECT hash FROM image_blobs ORDER BY hash").all()).toEqual([
        { hash: "shared" },
      ]);
      expect(
        sqlite
          .prepare("SELECT thread_conversation_id AS thread FROM stock_items WHERE id = 's1'")
          .get(),
      ).toEqual({ thread: null });
      expect(
        sqlite
          .prepare(
            "SELECT conversation_id AS conversationId, state FROM cli_session_imports WHERE id = 'i1'",
          )
          .get(),
      ).toEqual({ conversationId: null, state: "detached" });
      expect(
        sqlite
          .prepare("SELECT key FROM settings WHERE key IN (?, ?, ?, ?) ORDER BY key")
          .all(
            endWithdrawalKeyPrefix + "a",
            retiredUsageTimerKey("a"),
            endWithdrawalKeyPrefix + "b",
            retiredUsageTimerKey("b"),
          ),
      ).toEqual([{ key: endWithdrawalKeyPrefix + "b" }, { key: retiredUsageTimerKey("b") }]);
      expect(
        sqlite.prepare("SELECT 1 FROM lesson_scans WHERE conversation_id = 'a'").get(),
      ).toBeUndefined();
      expect(
        sqlite.prepare("SELECT 1 FROM lesson_failures WHERE conversation_id = 'a'").get(),
      ).toBeUndefined();
      expect(sqlite.prepare("SELECT id FROM worktrees WHERE id = 'w1'").get()).toEqual({
        id: "w1",
      });
    } finally {
      f.close();
    }
  });

  it("教訓の抽出がまだの会話、未消費の教訓がある会話、終了していない会話と取り下げの会話は削除しない", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "not-extracted", { lastSeq: 2 });
      scan(sqlite, "not-extracted", 1);
      conversation(sqlite, "no-scan", { lastSeq: 1 });
      conversation(sqlite, "pending");
      scan(sqlite, "pending");
      candidate(sqlite, "c-pending", "pending");
      lesson(sqlite, "ready-lesson");
      conversation(sqlite, "not-consumed");
      scan(sqlite, "not-consumed");
      candidate(sqlite, "c-ready", "not-consumed", { lessonId: "ready-lesson", flagged: true });
      conversation(sqlite, "open", { closedAt: null, lastSeq: 0 });
      conversation(sqlite, "withdrawn", { closedAt: null, lastSeq: 0, stage: "withdrawn" });
      lesson(sqlite, "applied", { appliedAt: 50 });
      conversation(sqlite, "consumed");
      scan(sqlite, "consumed");
      candidate(sqlite, "c-applied", "consumed", { lessonId: "applied", startedAt: 1 });

      expect(f.cleanup()).toEqual({ deleted: ["consumed"] });
      expect(f.notices.map((notice) => notice.conversations)).toEqual([
        [{ conversation_id: "consumed", project_id: "p" }],
      ]);
    } finally {
      f.close();
    }
  });

  it("スレッドに未消費の教訓が残るあいだは親を残し、自分で閉じて消費済みのスレッドは消える", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "p");
      scan(sqlite, "p");
      conversation(sqlite, "t1", { kind: "thread", parent: "p", closedAt: null });
      scan(sqlite, "t1");
      candidate(sqlite, "c-t1", "t1");
      conversation(sqlite, "t2", { kind: "thread", parent: "p", closedAt: 100 });
      scan(sqlite, "t2");
      conversation(sqlite, "t3", { kind: "thread", parent: "p", closedAt: null });
      scan(sqlite, "t3");
      conversation(sqlite, "q");
      scan(sqlite, "q");
      conversation(sqlite, "u1", { kind: "thread", parent: "q", closedAt: null });
      scan(sqlite, "u1");

      expect(f.cleanup()).toEqual({ deleted: ["q", "t2", "u1"] });
      expect(sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
        { id: "p" },
        { id: "t1" },
        { id: "t3" },
      ]);
    } finally {
      f.close();
    }
  });

  it("会話を自動で削除しても候補と教訓は台帳に残り、再発の判定と教訓の一覧に使える", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      lesson(sqlite, "l1", { appliedAt: 100 });
      conversation(sqlite, "a", { title: "消す会話" });
      scan(sqlite, "a");
      candidate(sqlite, "c1", "a", { lessonId: "l1", startedAt: 50, title: "消す会話" });

      expect(f.cleanup()).toEqual({ deleted: ["a"] });
      expect(
        sqlite
          .prepare(
            "SELECT conversation_id AS conversationId, project_id AS projectId, conversation_title AS title FROM lesson_candidates WHERE id = 'c1'",
          )
          .get(),
      ).toEqual({ conversationId: "a", projectId: "p", title: "消す会話" });
      const before = readLessons(f.database);
      expect(before).toMatchObject([
        { id: "l1", status: "applied", evidence: [{ id: "c1", conversationId: "a" }] },
      ]);
      candidate(sqlite, "c2", "other", { lessonId: "l1", startedAt: 200, title: "別の会話" });
      const after = readLessons(f.database);
      expect(after).toMatchObject([
        {
          id: "l1",
          status: "recurred",
          evidence: [
            { id: "c1", conversationId: "a" },
            { id: "c2", conversationId: "other" },
          ],
        },
      ]);
    } finally {
      f.close();
    }
  });

  it("会話を自動で削除したあと、データベースのファイルの空き領域が片付けられ、ファイルの大きさが縮む", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "a");
      scan(sqlite, "a");
      candidate(sqlite, "c1", "a", { discardReason: "duplicate" });
      sqlite
        .prepare(
          "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('a', 1, 'assistant_text', ?, 10)",
        )
        .run(JSON.stringify({ text: "あ".repeat(1_000_000), parent_tool_use_id: null }));
      sqlite.pragma("wal_checkpoint(TRUNCATE)");
      const before = statSync(join(f.home, "mantra.db")).size;
      expect(f.cleanup()).toEqual({ deleted: ["a"] });
      const after = statSync(join(f.home, "mantra.db")).size;
      expect(after).toBeLessThan(before - 1_000_000);
      expect(sqlite.pragma("auto_vacuum", { simple: true })).toBe(2);
    } finally {
      f.close();
    }
  });

  it("会話を自動で削除しても、worktree とブランチは消えない", () => {
    const f = fixture();
    const root = mkdtempSync(join(tmpdir(), "mantra-cleanup-git-"));
    try {
      const { sqlite } = f;
      const cwd = join(root, "repo");
      const worktreePath = join(cwd, ".claude/worktrees/keep-me");
      const fake = new FakeGit();
      fake.init(cwd);
      fake.addWorktree(cwd, worktreePath, {
        branch: "feature/keep",
        start: "refs/heads/main",
      });
      sqlite
        .prepare(
          "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w1', 'p', ?, 'feature/keep', 'user')",
        )
        .run(worktreePath);
      conversation(sqlite, "a", { cwd: worktreePath, worktreeId: "w1" });
      scan(sqlite, "a");
      expect(f.cleanup()).toEqual({ deleted: ["a"] });
      expect(existsSync(worktreePath)).toBe(true);
      expect(fake.branches(cwd)).toContain("feature/keep");
      expect(sqlite.prepare("SELECT id FROM worktrees WHERE id = 'w1'").get()).toEqual({
        id: "w1",
      });
    } finally {
      f.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("削除の対象に選ばれた会話が削除の直前に応答に戻されていたら削除しない", () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "a");
      scan(sqlite, "a");
      candidate(sqlite, "ca", "a", { discardReason: "duplicate" });
      expect(selectCleanupConversationIds(sqlite)).toEqual(["a"]);
      sqlite.prepare("UPDATE conversations SET stage='reply', stage_manual=0 WHERE id='a'").run();
      expect(f.cleanup()).toEqual({ deleted: [] });
      expect(f.notices).toEqual([]);
      expect(sqlite.prepare("SELECT id FROM conversations").all()).toEqual([{ id: "a" }]);
    } finally {
      f.close();
    }
  });

  it("削除のトランザクションに失敗したときは知らせを出さず、次の 03:30 まで取り直さない", async () => {
    const f = fixture();
    try {
      const { sqlite } = f;
      conversation(sqlite, "a");
      scan(sqlite, "a");
      sqlite.exec(
        "CREATE TRIGGER reject_delete BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'fail'); END;",
      );
      expect(() => f.cleanup()).toThrow("fail");
      expect(f.notices).toEqual([]);
      expect(sqlite.prepare("SELECT id FROM conversations").all()).toEqual([{ id: "a" }]);

      const clock = new TestClock(new Date(2026, 10, 26, 10).getTime());
      const failures: unknown[] = [];
      let calls = 0;
      const schedule = startCleanupSchedule(
        () => {
          calls++;
          if (calls === 1) throw new Error("一時的な失敗");
          f.cleanup();
        },
        clock,
        { failure: (error) => failures.push(error) },
      );
      try {
        expect([...clock.timers.values()].map((timer) => timer.at)).toEqual([
          new Date(2026, 10, 27, 3, 30).getTime(),
        ]);
        await clock.advance(new Date(2026, 10, 27, 3, 30).getTime() - clock.time);
        expect(failures).toEqual([new Error("一時的な失敗")]);
        expect(calls).toBe(1);
        expect([...clock.timers.values()].map((timer) => timer.at)).toEqual([
          new Date(2026, 10, 28, 3, 30).getTime(),
        ]);
        sqlite.exec("DROP TRIGGER reject_delete");
        await clock.advance(24 * 60 * 60 * 1_000);
        expect(calls).toBe(2);
        expect(sqlite.prepare("SELECT id FROM conversations").all()).toEqual([]);
      } finally {
        await schedule.stop();
      }
    } finally {
      f.close();
    }
  });

  it("紐付けの解除に失敗したときは理由をログに残し、削除は成功する", () => {
    const f = fixture();
    try {
      conversation(f.sqlite, "a");
      scan(f.sqlite, "a");
      const result = cleanupConsumedConversations({
        sqlite: f.sqlite,
        notice: () => {},
        detach: () => {
          throw new Error("解除の失敗");
        },
        log: (message, error) => f.logs.push({ message, error }),
      });
      expect(result).toEqual({ deleted: ["a"] });
      expect(f.logs).toEqual([
        { message: "定期タスクの紐付けを解除できませんでした。", error: new Error("解除の失敗") },
      ]);
      expect(f.sqlite.prepare("SELECT id FROM conversations").all()).toEqual([]);
    } finally {
      f.close();
    }
  });
});
