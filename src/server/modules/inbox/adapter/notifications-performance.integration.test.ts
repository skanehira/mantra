import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import * as schema from "../../../../shared/db/schema";
import { directoriesIn } from "../../../../test/directories";
import { WsHub } from "../../../ws-hub";
import type { InboxRepositoryPort } from "../domain/ports";
import { createInboxRepository } from "./inbox-repository";

const copyPath = process.env.MANTRA_STORAGE_COPY;
const fixedNow = 1_700_000_000_000;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function withCopy<T>(
  label: string,
  work: (opened: OpenedDatabase) => Promise<T>,
): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), `mantra-notifications-perf-${label}-`));
  const target = join(home, "mantra.db");
  copyFileSync(copyPath!, target);
  for (const suffix of ["-wal", "-shm"])
    if (existsSync(copyPath! + suffix)) copyFileSync(copyPath! + suffix, target + suffix);
  const opened = openDatabase(directoriesIn(home));
  try {
    return await work(opened);
  } finally {
    opened.close();
    rmSync(home, { recursive: true, force: true });
  }
}

function pickConversation(sqlite: OpenedDatabase["sqlite"]) {
  const row = sqlite
    .prepare(
      `SELECT c.id AS id, c.project_id AS projectId, c.last_seq AS lastSeq
       FROM conversations c
       JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL
       WHERE c.kind = 'chat'
         AND c.stage_manual = 0
         AND COALESCE(c.stage, '') NOT IN ('withdrawn', 'done', 'design_completed')
         AND c.background_tasks = 0
         AND NOT EXISTS (
           SELECT 1 FROM conversation_pull_requests pr
           WHERE pr.conversation_id = c.id
             AND pr.state IS NOT NULL AND pr.state NOT IN ('closed', 'not_found')
         )
         AND NOT EXISTS (
           SELECT 1 FROM questions q
           WHERE q.conversation_id = c.id AND q.answered = 0
             AND (q.kind <> 'text' OR NOT EXISTS (
               SELECT 1 FROM conversation_events reply
               WHERE reply.conversation_id = q.conversation_id AND reply.seq > q.seq
                 AND reply.type = 'user_message'
                 AND json_extract(reply.payload, '$.origin') IN ('developer', 'interrupt', 'stock', 'answer_text')
                 AND NOT EXISTS (
                   SELECT 1 FROM conversation_events retracted
                   WHERE retracted.conversation_id = reply.conversation_id AND retracted.type = 'retracted'
                     AND json_extract(retracted.payload, '$.seq') = reply.seq
                 )
             ))
         )
       ORDER BY (SELECT COUNT(*) FROM conversations x WHERE x.project_id = c.project_id), c.id
       LIMIT 1`,
    )
    .get() as { id: string; projectId: string; lastSeq: number } | undefined;
  if (!row) throw new Error("前提を満たす会話が複製にありません");
  return row;
}

function prepareConversation(sqlite: OpenedDatabase["sqlite"], id: string, projectId: string) {
  const deletedNotifications = sqlite
    .prepare("DELETE FROM notifications WHERE target_kind = 'conversation' AND target_id = ?")
    .run(id).changes;
  const markerKey = "inbox_notification_markers:" + projectId;
  const saved = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(markerKey) as
    | { value: string }
    | undefined;
  let removedMarker = false;
  if (saved) {
    const markers = JSON.parse(saved.value) as Record<string, string>;
    removedMarker = markers["conversation:" + id] !== undefined;
    delete markers["conversation:" + id];
    if (Object.keys(markers).length === 0)
      sqlite.prepare("DELETE FROM settings WHERE key = ?").run(markerKey);
    else
      sqlite
        .prepare("UPDATE settings SET value = ? WHERE key = ?")
        .run(JSON.stringify(markers), markerKey);
  }
  const current = sqlite
    .prepare("SELECT last_seq AS lastSeq FROM conversations WHERE id = ?")
    .get(id) as {
    lastSeq: number;
  };
  let lastSeq = current.lastSeq;
  const insertEvent = sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const addedEvents: string[] = [];
  const ensureEvent = (type: string, payload: unknown) => {
    const found = sqlite
      .prepare("SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = ? LIMIT 1")
      .get(id, type);
    if (found) return;
    lastSeq += 1;
    insertEvent.run(id, lastSeq, type, JSON.stringify(payload), fixedNow);
    addedEvents.push(type);
  };
  sqlite.transaction(() => {
    ensureEvent("user_message", { text: "指示", origin: "developer" });
    ensureEvent("assistant_text", { text: "応答", parent_tool_use_id: null });
    ensureEvent("turn_end", { subtype: "success" });
    sqlite
      .prepare(
        "UPDATE conversations SET last_read_seq = 0, last_seq = ?, run_state = 'working' WHERE id = ?",
      )
      .run(lastSeq, id);
  })();
  return {
    lastSeq,
    prepared: { deletedNotifications, removedMarker, addedEvents },
  };
}

describe.skipIf(!copyPath)("実データの写しでの通知の再計算の回数", () => {
  it("指示の送信・応答の終わり・ステータス行の更新の 3 つの知らせで、通知を 2 回だけ再計算し、通知と照合用の記録を変えない", async () => {
    const result = await withCopy("notifications", async (opened) => {
      const target = pickConversation(opened.sqlite);
      const { lastSeq, prepared } = prepareConversation(opened.sqlite, target.id, target.projectId);
      const db = drizzle(opened.sqlite, { schema });
      const base = createInboxRepository(() => db);
      let loadCalls = 0;
      const repository: InboxRepositoryPort = {
        load: (projectId, options) => {
          loadCalls += 1;
          return base.load(projectId, options);
        },
        loadSwitcher: () => base.loadSwitcher(),
        loadDoneWork: (ids) => base.loadDoneWork(ids),
      };
      let nextId = 0;
      const hub = new WsHub(opened.sqlite, {
        inbox: { repository, resetTime: () => "12:34" },
        now: () => fixedNow,
        id: () => "perf-" + ++nextId,
      });
      hub.notice({
        kind: "conversation",
        conversation_id: target.id,
        project_id: target.projectId,
        seq: lastSeq,
        type: "user_message",
        run_state: "working",
      });
      opened.sqlite
        .prepare("UPDATE conversations SET run_state = 'idle' WHERE id = ?")
        .run(target.id);
      hub.notice({
        kind: "conversation",
        conversation_id: target.id,
        project_id: target.projectId,
        seq: lastSeq,
        type: "turn_end",
        run_state: "idle",
      });
      hub.notice({
        kind: "conversation_parts",
        conversation_id: target.id,
        parts: ["status_line"],
      });
      const notifications = opened.sqlite
        .prepare(
          "SELECT id, target_kind AS targetKind, target_id AS targetId, reason, title, body, created_at AS createdAt, dismissed_at AS dismissedAt FROM notifications ORDER BY id",
        )
        .all();
      const markers = opened.sqlite
        .prepare(
          "SELECT key, value FROM settings WHERE key LIKE 'inbox_notification_markers:%' ORDER BY key",
        )
        .all();
      const targetNotifications = (
        notifications as {
          id: string;
          targetKind: string;
          targetId: string;
          reason: string;
          title: string;
          createdAt: number;
          dismissedAt: number | null;
        }[]
      )
        .filter((row) => row.targetId === target.id)
        .map(({ id, targetKind, targetId, reason, title, createdAt, dismissedAt }) => ({
          id,
          targetKind,
          targetId,
          reason,
          title,
          createdAt,
          dismissedAt,
        }));
      return {
        conversationId: target.id,
        projectId: target.projectId,
        prepared,
        loadCalls,
        notificationCount: notifications.length,
        notificationsHash: sha256(JSON.stringify(notifications)),
        markersHash: sha256(JSON.stringify(markers)),
        targetNotifications,
      };
    });
    console.log(`NOTIFICATIONS_PERFORMANCE ${JSON.stringify(result)}`);
    expect(result.loadCalls).toBe(2);
    expect(
      result.targetNotifications.map(({ id, reason, createdAt, dismissedAt }) => ({
        id,
        reason,
        createdAt,
        dismissedAt,
      })),
    ).toEqual([{ id: "perf-1", reason: "turn_ended", createdAt: fixedNow, dismissedAt: null }]);
  }, 300_000);
});
