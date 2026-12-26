import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { closeWithdrawalKeyPrefix, retiredUsageTimerKey } from "../../../../shared/ipc";
import {
  deletableConversationIds,
  deleteConversations,
  runConversationCleanup,
} from "./cleanup-conversations";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test','/p','main','w')",
    )
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function insertConversation(
  id: string,
  options: { closedAt?: number | null; kind?: string; parent?: string } = {},
) {
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,cwd,closed_at,last_seq) VALUES (?, 'p', ?, ?, '/p', ?, 1)",
    )
    .run(id, options.kind ?? "chat", options.parent ?? null, options.closedAt ?? 100);
  database.sqlite
    .prepare("INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at) VALUES (?, 1, 1)")
    .run(id);
}

function insertLesson(id: string, options: { appliedAt?: number | null; state?: string } = {}) {
  database.sqlite
    .prepare(
      `INSERT INTO lessons (id, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, strength, applied_at, created_at, updated_at)
       VALUES (?, 'scope', '文', '条件', 'absent', 'short', 'none', 'harness', 'none', ?, 1, 1)`,
    )
    .run(id, options.appliedAt ?? null);
  if (options.state !== undefined) {
    database.sqlite
      .prepare(
        `INSERT INTO improvements (id, source, target, title, body, loosens_verification, state, created_at, updated_at)
         VALUES (?, 'lessons', 'harness', '題', '本文', 0, ?, 1, 1)`,
      )
      .run(`i-${id}`, options.state);
    database.sqlite
      .prepare("INSERT INTO improvement_lessons (improvement_id, lesson_id) VALUES (?, ?)")
      .run(`i-${id}`, id);
  }
}

function insertCandidate(conversationId: string, lessonId: string) {
  database.sqlite
    .prepare(
      `INSERT INTO lesson_candidates (id, conversation_id, project_id, conversation_started_at, seq_from, seq_to, occurred_at, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, flagged, urgency, note, created_at, lesson_id)
       VALUES (?, ?, 'p', 1, 1, 1, 1, 'scope', '文', '条件', 'absent', 'short', 'none', 'harness', 0, 'normal', '文', 1, ?)`,
    )
    .run(`${conversationId}:${lessonId}`, conversationId, lessonId);
}

it("消費済みの会話とその画像・通知・スレッドの参照を消し、未消費の会話は残す", () => {
  insertConversation("applied");
  insertConversation("active");
  insertLesson("applied", { state: "applied" });
  insertLesson("active", { state: "open" });
  insertCandidate("applied", "applied");
  insertCandidate("active", "active");
  database.sqlite
    .prepare(
      "INSERT INTO image_blobs (hash, media_type, bytes, data) VALUES ('h', 'image/png', 1, x'00')",
    )
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES ('applied', 'img', 'h', 1)",
    )
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO notifications (id, target_kind, target_id, reason, title, body, created_at) VALUES ('n', 'conversation', 'applied', 'r', 't', 'b', 1)",
    )
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO stock_items (id, conversation_id, kind, text, images, state) VALUES ('s', 'active', 'question', 'q', '[]', 'stocked')",
    )
    .run();
  database.sqlite
    .prepare("UPDATE stock_items SET thread_conversation_id='applied' WHERE id='s'")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO cli_session_imports (id, project_id, agent, source_session_id, conversation_id, state) VALUES ('imp', 'p', 'claude', 'src', 'applied', 'imported')",
    )
    .run();
  database.sqlite
    .prepare("INSERT INTO settings (key, value) VALUES (?, 'true')")
    .run(closeWithdrawalKeyPrefix + "applied");
  database.sqlite
    .prepare("INSERT INTO settings (key, value) VALUES (?, '1')")
    .run(retiredUsageTimerKey("applied"));

  expect(deletableConversationIds(database.sqlite)).toEqual(["applied"]);
  expect(deleteConversations(database.sqlite, ["applied"])).toEqual({
    conversations: 1,
    images: 1,
  });
  expect(database.sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
    { id: "active" },
  ]);
  expect(database.sqlite.prepare("SELECT count(*) AS c FROM image_blobs").get()).toEqual({ c: 0 });
  expect(database.sqlite.prepare("SELECT count(*) AS c FROM notifications").get()).toEqual({
    c: 0,
  });
  expect(database.sqlite.prepare("SELECT thread_conversation_id FROM stock_items").get()).toEqual({
    thread_conversation_id: null,
  });
  expect(
    database.sqlite.prepare("SELECT conversation_id, state FROM cli_session_imports").get(),
  ).toEqual({ conversation_id: null, state: "detached" });
  expect(
    database.sqlite
      .prepare("SELECT count(*) AS c FROM settings WHERE key LIKE 'conversation-%'")
      .get(),
  ).toEqual({ c: 0 });
  expect(deletableConversationIds(database.sqlite)).toEqual([]);
});

it("消費済みの会話を消したあと、空き領域を片付けて次も同じように動く", () => {
  insertConversation("old");
  insertConversation("thread", { kind: "thread", parent: "old", closedAt: null });
  expect(runConversationCleanup(database.sqlite)).toEqual({ conversations: 2, images: 0 });
  expect(database.sqlite.pragma("auto_vacuum", { simple: true })).toBe(2);
  expect(runConversationCleanup(database.sqlite)).toEqual({ conversations: 0, images: 0 });
});
