import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { applyMigrations, migrations } from "./migrate";
import { isImprovementTarget, lessonStatus } from "../lessons/status";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  columnNames,
  createTempHome,
  indexesOf,
  openMigratedDatabase,
  removeTempHome,
  tableNames,
  type OpenedDatabase,
} from "./test-helpers";

const expectedColumns: Record<string, string[]> = {
  scheduled_tasks: [
    "id",
    "title",
    "prompt",
    "timing",
    "target_kind",
    "target_conversation_id",
    "target_project_id",
    "status",
    "next_run_at",
    "revision",
    "last_delivered_at",
    "last_occurrence_at",
    "last_delivery_conversation_id",
    "last_error",
    "history_pruned",
    "created_at",
    "updated_at",
    "agent",
    "api_provider",
    "model",
    "edit_conversation_id",
  ],
  scheduled_task_deliveries: [
    "seq",
    "task_id",
    "occurrence_at",
    "delivered_at",
    "conversation_id",
    "prompt",
  ],
  scheduled_task_involvements: ["task_id", "conversation_id"],
  scheduled_task_worktree_reservations: [
    "task_id",
    "project_id",
    "worktree_id",
    "creation",
    "notice",
    "created_at",
  ],
  image_blobs: ["hash", "media_type", "bytes", "data"],
  conversation_images: ["conversation_id", "image_id", "blob_hash", "created_at"],
  ime_learning: ["name", "content"],
  conversation_pull_requests: [
    "conversation_id",
    "url",
    "source",
    "number",
    "state",
    "is_draft",
    "review_decision",
    "review_requested",
    "checks",
    "merged_at",
    "head_commit",
    "fetched_at",
    "fetch_error",
    "created_at",
    "mergeable",
  ],
  conversation_merge_queue: ["conversation_id", "queued_at", "resolving_since", "auto_merges"],
  conversation_pr_merges: [
    "conversation_id",
    "url",
    "number",
    "state",
    "waiting_kind",
    "reason",
    "auto_fixes",
    "fix_head_commit",
    "ci_since",
    "created_at",
  ],
  conversation_stage_events: ["conversation_id", "seq", "stage", "trigger", "at"],
  conversation_merge_approvals: [
    "conversation_id",
    "worktree_id",
    "branch",
    "commit",
    "issues",
    "created_at",
    "merged_at",
    "merge_commit",
    "merging_started_at",
    "merge_phase",
    "merge_issue",
    "merge_error",
    "merge_failed_issues",
    "cleanup_requested_at",
  ],
  completion_usage: [
    "id",
    "agent",
    "model",
    "purpose",
    "conversation_id",
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "cost_usd",
    "created_at",
    "api_provider",
  ],
  lesson_scans: ["conversation_id", "through_seq", "scanned_at"],
  lesson_failures: [
    "conversation_id",
    "failures",
    "gave_up_at",
    "last_kind",
    "last_detail",
    "last_stop_reason",
    "last_output_tokens",
    "last_text_length",
    "last_attempts",
    "last_duration_ms",
    "last_seq",
    "last_failed_at",
  ],
  lesson_candidates: [
    "id",
    "conversation_id",
    "project_id",
    "conversation_started_at",
    "conversation_title",
    "seq_from",
    "seq_to",
    "occurred_at",
    "kind",
    "statement",
    "applies_when",
    "rule_status",
    "direction",
    "first_failed_stage",
    "target",
    "flagged",
    "urgency",
    "note",
    "agent",
    "lesson_id",
    "discard_reason",
    "created_at",
  ],
  lessons: [
    "id",
    "project_id",
    "kind",
    "statement",
    "applies_when",
    "rule_status",
    "direction",
    "first_failed_stage",
    "target",
    "strength",
    "applied_at",
    "dismissed_at",
    "created_at",
    "updated_at",
    "merged_into",
  ],
  improvements: [
    "id",
    "source",
    "target",
    "project_id",
    "repository_path",
    "default_branch",
    "branch",
    "base_commit",
    "head_commit",
    "title",
    "body",
    "loosens_verification",
    "justification",
    "judgments",
    "state",
    "applied_commit",
    "applied_at",
    "created_at",
    "updated_at",
    "reject_reason",
    "commit_type",
    "change_type",
  ],
  improvement_lessons: ["improvement_id", "lesson_id"],
  improvement_items: [
    "id",
    "improvement_id",
    "path",
    "replying_since",
    "conflict_resolved",
    "error",
    "created_at",
    "updated_at",
    "session",
    "before",
    "after",
  ],
  improvement_comments: [
    "id",
    "item_id",
    "author",
    "body",
    "changed_diff",
    "failed",
    "created_at",
    "quote",
  ],
  improvement_apply_runs: [
    "id",
    "thread_id",
    "state",
    "item_ids",
    "failures",
    "applied_count",
    "created_at",
    "finished_at",
    "session",
    "replying_since",
    "closed_at",
  ],
  improvement_failure_messages: [
    "id",
    "thread_id",
    "author",
    "body",
    "changed_diff",
    "failed",
    "created_at",
  ],
  improvement_round_events: [
    "id",
    "round_started_at",
    "at",
    "step",
    "kind",
    "ref_id",
    "subject",
    "detail",
    "count",
    "total",
  ],
  improvement_retry_items: ["kind", "ref_id"],
  improvement_events: ["id", "improvement_id", "at", "kind", "path", "detail", "count", "failures"],
  workspaces: ["id", "name", "created_at"],
  projects: [
    "id",
    "name",
    "path",
    "default_branch",
    "permission_mode",
    "agent",
    "api_provider",
    "model",
    "workspace_id",
    "settings_revision",
    "removed_at",
    "model_api_provider",
    "sort_order",
  ],
  conversations: [
    "id",
    "project_id",
    "kind",
    "parent_conversation_id",
    "title",
    "session_id",
    "cwd",
    "worktree_id",
    "run_state",
    "stop_reason",
    "resets_at",
    "last_seq",
    "last_read_seq",
    "last_position",
    "last_activity_at",
    "closed_at",
    "background_tasks",
    "background_wait",
    "status_line",
    "stage",
    "stage_changed_at",
    "removed_worktree_id",
    "agent",
    "timeline_seed",
    "codex_import_tools",
    "previous_import_cwd",
    "title_edited_at",
    "api_provider",
    "session_cwd",
    "model_override",
    "stage_manual",
  ],
  subagent_usage: [
    "conversation_id",
    "start_seq",
    "end_seq",
    "api_provider",
    "usage_by_model",
    "session_id",
    "cwd",
    "message_ids",
  ],
  design_completions: ["source_id", "approval_seq", "request_hash", "mode", "completed_at"],
  conversation_creations: [
    "source_id",
    "title",
    "request_hash",
    "base_commit",
    "worktree_id",
    "creation",
    "target_id",
    "source_seq",
    "completed_at",
  ],
  cli_session_imports: [
    "id",
    "project_id",
    "agent",
    "source_session_id",
    "fork_session_id",
    "conversation_id",
    "state",
    "fork_workspace",
  ],
  cli_session_workspaces: [
    "project_id",
    "agent",
    "source_session_id",
    "worktree_id",
    "branch",
    "existing_registration",
    "creation",
  ],
  conversation_events: [
    "conversation_id",
    "seq",
    "type",
    "payload",
    "sdk_uuid",
    "created_at",
    "content_z",
  ],
  conversation_work: ["conversation_id", "work_time_ms", "growing_since"],
  conversation_done_work: ["conversation_id", "completed_at", "work_duration_ms"],
  timeline_imports: ["conversation_id", "journal", "reports", "comments"],
  timeline_reports: ["conversation_id", "through_seq", "created_at", "text", "recap"],
  timeline_entries: ["conversation_id", "phase", "seq", "at", "tool_use_id", "agent_id", "ops"],
  timeline_summaries: ["conversation_id", "completed", "task", "started_at"],
  task_categories: ["conversation_id", "task_id", "title", "category", "failures", "classified_at"],
  stats_tasks: [
    "conversation_id",
    "task_id",
    "category",
    "title",
    "seq",
    "started_at",
    "ended_at",
    "duration_ms",
    "tokens",
    "think",
    "tool",
    "agent",
    "background",
    "calls",
  ],
  stats_subagent_rounds: [
    "conversation_id",
    "start_seq",
    "subagent_type",
    "description",
    "started_at",
    "ended_at",
    "duration_ms",
    "tokens",
    "think",
    "tool",
    "calls",
    "no_record",
  ],
  stats_conversations: [
    "conversation_id",
    "last_seq",
    "agent",
    "timeline_entries",
    "classified_at",
    "usage_rows",
    "usage_finalized",
  ],
  drafts: ["conversation_id", "text", "images", "updated_at", "updated_by", "timeline_anchors"],
  queued_instructions: [
    "id",
    "conversation_id",
    "text",
    "images",
    "position",
    "stock_item_id",
    "client_id",
    "created_at",
    "timeline_comments",
    "timeline_anchors",
    "delivery_context",
    "origin",
  ],
  pending_answers: ["conversation_id", "question_seq", "answers", "updated_at", "revision"],
  stock_items: [
    "id",
    "conversation_id",
    "kind",
    "text",
    "quote",
    "state",
    "sent_at",
    "sent_seq",
    "thread_conversation_id",
    "images",
  ],
  questions: ["id", "conversation_id", "seq", "kind", "text", "answered"],
  worktrees: [
    "id",
    "project_id",
    "path",
    "branch",
    "branch_created",
    "origin",
    "removed_at",
    "keep_after_conversation",
  ],
  worktree_preparations: [
    "conversation_id",
    "worktree_id",
    "state",
    "phase",
    "started_at",
    "finished_at",
    "error",
    "notice",
  ],
  notifications: [
    "id",
    "target_kind",
    "target_id",
    "reason",
    "title",
    "body",
    "created_at",
    "dismissed_at",
  ],
  push_subscriptions: ["id", "endpoint", "keys", "user_agent", "created_at"],
  settings: ["key", "value"],
};

const expectedIndexes: {
  table: string;
  columns: (string | null)[];
  unique: boolean;
  partial: boolean;
}[] = [
  { table: "completion_usage", columns: ["created_at"], unique: false, partial: false },
  { table: "conversations", columns: ["project_id", "closed_at"], unique: false, partial: false },
  { table: "conversations", columns: ["parent_conversation_id"], unique: false, partial: false },
  { table: "conversation_pull_requests", columns: ["state"], unique: false, partial: false },
  {
    table: "conversation_events",
    columns: ["conversation_id", "type", null, "seq"],
    unique: false,
    partial: true,
  },
  { table: "stock_items", columns: ["conversation_id", "state"], unique: false, partial: false },
  { table: "worktrees", columns: ["project_id", "path"], unique: false, partial: false },
  {
    table: "worktree_preparations",
    columns: ["worktree_id"],
    unique: true,
    partial: false,
  },
  {
    table: "scheduled_task_worktree_reservations",
    columns: ["worktree_id"],
    unique: true,
    partial: false,
  },
  { table: "questions", columns: ["conversation_id", "seq"], unique: false, partial: false },
  { table: "conversation_images", columns: ["blob_hash"], unique: false, partial: false },
  {
    table: "queued_instructions",
    columns: ["conversation_id", "position"],
    unique: false,
    partial: false,
  },
  {
    table: "notifications",
    columns: ["target_kind", "target_id", "created_at"],
    unique: false,
    partial: false,
  },
  { table: "notifications", columns: ["created_at", "id"], unique: false, partial: true },
  { table: "stats_tasks", columns: ["ended_at"], unique: false, partial: false },
  { table: "stats_subagent_rounds", columns: ["ended_at"], unique: false, partial: false },
  {
    table: "improvement_round_events",
    columns: ["round_started_at", "at", "id"],
    unique: false,
    partial: false,
  },
  { table: "improvement_events", columns: ["at", "id"], unique: false, partial: false },
];

describe("データベースのスキーマ", () => {
  let home: string;
  let opened: OpenedDatabase;

  beforeEach(() => {
    home = createTempHome();
    opened = openMigratedDatabase(home);
  });

  afterEach(() => {
    opened.close();
    removeTempHome(home);
  });

  it("空のデータベースに当てると、DESIGN.md のテーブルと主な列ができる", () => {
    expect(tableNames(opened.sqlite)).toEqual(Object.keys(expectedColumns).sort());
    for (const [table, columns] of Object.entries(expectedColumns)) {
      expect(columnNames(opened.sqlite, table)).toEqual(columns);
    }
    expect(existsSync(join(home, "mantra.db"))).toBe(true);
  });

  it("会話を削除しても、アプリの AI 呼び出しは会話のない行として残る", () => {
    const { sqlite } = opened;
    sqlite.exec(`
      INSERT INTO conversations(id,project_id,kind,cwd) VALUES('chat','p','chat','/');
      INSERT INTO completion_usage(id,agent,purpose,conversation_id,input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens,created_at)
      VALUES('a','codex','title','chat',1,2,0,3,1);
      DELETE FROM conversations WHERE id='chat';
    `);
    expect(sqlite.prepare("SELECT id,conversation_id FROM completion_usage").all()).toEqual([
      { id: "a", conversation_id: null },
    ]);
  });

  it("教訓の行を削除しても根拠の候補は参照先の番号を保って残る", () => {
    const { sqlite } = opened;
    sqlite.exec(`
      INSERT INTO lessons(id,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,created_at,updated_at)
      VALUES ('l','scope','範囲を確認','着手時','absent','short','design','harness',1,1);
      INSERT INTO lesson_candidates(id,conversation_id,project_id,conversation_started_at,seq_from,seq_to,occurred_at,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,flagged,urgency,note,lesson_id,created_at)
      SELECT 'c','chat','p',1,1,1,1,kind,statement,applies_when,rule_status,direction,first_failed_stage,target,0,'normal','範囲がずれた',id,1 FROM lessons;
      DELETE FROM lessons;
    `);
    expect(sqlite.prepare("SELECT id,lesson_id FROM lesson_candidates").all()).toEqual([
      { id: "c", lesson_id: "l" },
    ]);
  });

  it("改善案を削除すると、改善案のできごとも消える", () => {
    const { sqlite } = opened;
    sqlite.exec(`
      INSERT INTO improvements(id, source, target, title, body, loosens_verification, state, created_at, updated_at)
      VALUES ('i', 'lessons', 'harness', '題', '本文', 0, 'open', 1, 1);
      INSERT INTO improvement_events(id, improvement_id, at, kind, count)
      VALUES ('e1', 'i', 1, 'created', 1), ('e2', 'i', 2, 'apply_succeeded', 1);
      DELETE FROM improvements WHERE id = 'i';
    `);
    expect(sqlite.prepare("SELECT id FROM improvement_events").all()).toEqual([]);
  });

  it("DESIGN.md に挙げたインデックスがすべてある", () => {
    for (const expected of expectedIndexes) {
      const matches = indexesOf(opened.sqlite, expected.table).filter(
        (index) =>
          index.unique === expected.unique &&
          index.partial === expected.partial &&
          index.columns.join(",") === expected.columns.join(","),
      );
      expect(matches, `${expected.table} (${expected.columns.join(", ")})`).toHaveLength(1);
    }
    const primary = indexesOf(opened.sqlite, "conversation_events").find(
      (index) => index.origin === "pk",
    );
    expect(primary?.columns).toEqual(["conversation_id", "seq"]);
  });
});

it("CLI の引き継ぎを足す移行後も、既存の会話と worktree は元の値と新しい偽の既定値を持つ", () => {
  const sqlite = new Database(":memory:");
  try {
    applyMigrations(sqlite, migrations.slice(0, 17))._unsafeUnwrap();
    sqlite
      .prepare(
        "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w','p','/work','work','user')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO conversations (id, project_id, kind, cwd, worktree_id, provider, session_id) VALUES ('c','p','chat','/work','w','codex','old-session')",
      )
      .run();
    applyMigrations(sqlite, migrations)._unsafeUnwrap();

    expect(
      sqlite
        .prepare(
          "SELECT agent, session_id, worktree_id, codex_import_tools, previous_import_cwd FROM conversations WHERE id='c'",
        )
        .get(),
    ).toEqual({
      agent: "codex",
      session_id: "old-session",
      worktree_id: "w",
      codex_import_tools: 0,
      previous_import_cwd: null,
    });
    expect(
      sqlite
        .prepare("SELECT path, branch, keep_after_conversation FROM worktrees WHERE id='w'")
        .get(),
    ).toEqual({
      path: "/work",
      branch: "work",
      keep_after_conversation: 0,
    });
  } finally {
    sqlite.close();
  }
});

it("改善案を変更セットとコメントに合わせる移行で、AI が除外した行と作り直した行を消し、教訓の対応を写して古い列を消す", () => {
  const sqlite = new Database(":memory:");
  try {
    applyMigrations(sqlite, migrations.slice(0, 28))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO lessons (id, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, created_at, updated_at)
      VALUES ('l', 'scope', 's', 'w', 'absent', 'short', 'design', 'harness', 1, 1);
    `);
    const insert = sqlite.prepare(
      "INSERT INTO improvements (id, lesson_id, kind, target, repository_path, default_branch, branch, base_commit, head_commit, title, body, loosens_verification, state, rejected_by, created_at, updated_at) VALUES (?, 'l', 'add', 'project', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, ?, ?, 1, 1)",
    );
    insert.run("open", "open", null);
    insert.run("rejected", "rejected", "developer");
    insert.run("ai-rejected", "rejected", "ai");
    insert.run("superseded", "superseded", null);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite
        .prepare("SELECT id, source, target, state, head_commit FROM improvements ORDER BY id")
        .all(),
    ).toEqual([
      { id: "open", source: "lessons", target: "project", state: "open", head_commit: "c2" },
      {
        id: "rejected",
        source: "lessons",
        target: "project",
        state: "open",
        head_commit: "c2",
      },
    ]);
    expect(
      sqlite
        .prepare(
          "SELECT improvement_id, lesson_id FROM improvement_lessons ORDER BY improvement_id",
        )
        .all(),
    ).toEqual([
      { improvement_id: "open", lesson_id: "l" },
      { improvement_id: "rejected", lesson_id: "l" },
    ]);
    expect(
      sqlite
        .prepare("SELECT name FROM pragma_table_info('improvements')")
        .all()
        .map((row) => (row as { name: string }).name),
    ).not.toEqual(expect.arrayContaining(["lesson_id", "kind", "checked", "rejected_by"]));
  } finally {
    sqlite.close();
  }
});

it("ハーネスの設定と取得物の片付けの移行で、旧設定とレビュー待ちのハーネスの改善案を消し、結びついた教訓を改善案の対象に戻す", () => {
  const home = createTempHome();
  const sqlite = new Database(join(home, "migrate.db"));
  try {
    sqlite.pragma("foreign_keys = ON");
    applyMigrations(sqlite, migrations.slice(0, 44))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO settings (key, value) VALUES ('harness_repository', '"me/harness"'), ('harness_state', '{}'), ('implementation_skill', '"dev-impl"'), ('vapid_key', '{"publicKey":"p","privateKey":"q"}');
      INSERT INTO lessons (id, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, created_at, updated_at)
      VALUES ('l', 'scope', 's', 'w', 'absent', 'short', 'design', 'harness', 1, 1);
      INSERT INTO improvements (id, source, target, repository_path, default_branch, branch, base_commit, head_commit, title, body, loosens_verification, state, created_at, updated_at)
      VALUES ('open', 'lessons', 'harness', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, 'open', 1, 1),
             ('applying', 'lessons', 'harness', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, 'applying', 1, 1),
             ('applied', 'lessons', 'harness', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, 'applied', 1, 1),
             ('rejected', 'lessons', 'harness', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, 'rejected', 1, 1);
      INSERT INTO improvement_lessons (improvement_id, lesson_id) VALUES ('open', 'l'), ('applied', 'l');
      INSERT INTO improvement_items (id, improvement_id, path, state, conflict_resolved, created_at, updated_at)
      VALUES ('item-open', 'open', 'harness/a.md', 'open', 0, 1, 1), ('item-applied', 'applied', 'harness/a.md', 'applied', 0, 1, 1);
      INSERT INTO improvement_comments (id, item_id, author, body, changed_diff, failed, created_at)
      VALUES ('comment-open', 'item-open', 'developer', 'b', 0, 0, 1), ('comment-applied', 'item-applied', 'developer', 'b', 0, 0, 1);
      INSERT INTO lesson_candidates(id, conversation_id, project_id, conversation_started_at, seq_from, seq_to, occurred_at, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, flagged, urgency, note, harness, lesson_id, created_at)
      VALUES ('c1', 'a', 'p', 1, 1, 1, 10, 'scope', 's', 'w', 'absent', 'short', 'design', 'harness', 0, 'normal', 'n', '{}', 'l', 10),
             ('c2', 'b', 'p', 1, 1, 1, 20, 'scope', 's', 'w', 'absent', 'short', 'design', 'harness', 0, 'normal', 'n', '{}', 'l', 20);
    `);
    const proposals = () =>
      sqlite
        .prepare(
          "SELECT i.state AS state FROM improvement_lessons l JOIN improvements i ON i.id = l.improvement_id WHERE l.lesson_id = 'l'",
        )
        .all() as { state: string }[];
    const evidence = () =>
      (
        sqlite
          .prepare(
            "SELECT conversation_id AS conversationId, flagged, occurred_at AS occurredAt, conversation_started_at AS conversationStartedAt FROM lesson_candidates WHERE lesson_id = 'l' ORDER BY occurred_at",
          )
          .all() as {
          conversationId: string;
          flagged: number;
          occurredAt: number;
          conversationStartedAt: number;
        }[]
      ).map((item) => ({ ...item, flagged: item.flagged === 1 }));
    const lesson = { kind: "scope" as const, appliedAt: null, dismissedAt: null, mergedInto: null };
    expect(lessonStatus(lesson, evidence(), proposals())).toBe("proposed");
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    const keys = sqlite
      .prepare("SELECT key FROM settings ORDER BY key")
      .all()
      .map((row) => (row as { key: string }).key);
    expect(keys).not.toContain("implementation_skill");
    expect(keys).toContain("vapid_key");
    expect(keys).not.toEqual(expect.arrayContaining(["harness_repository", "harness_state"]));
    expect(
      sqlite
        .prepare("SELECT id FROM improvements ORDER BY id")
        .all()
        .map((row) => (row as { id: string }).id),
    ).toEqual(["applied", "rejected"]);
    expect(
      sqlite
        .prepare("SELECT improvement_id FROM improvement_lessons ORDER BY improvement_id")
        .all()
        .map((row) => (row as { improvement_id: string }).improvement_id),
    ).toEqual(["applied"]);
    expect(
      sqlite
        .prepare("SELECT id FROM improvement_items ORDER BY id")
        .all()
        .map((row) => (row as { id: string }).id),
    ).toEqual(["item-applied"]);
    expect(
      sqlite
        .prepare("SELECT id FROM improvement_comments ORDER BY id")
        .all()
        .map((row) => (row as { id: string }).id),
    ).toEqual(["comment-applied"]);
    expect(
      sqlite
        .prepare("SELECT name FROM pragma_table_info('lesson_candidates')")
        .all()
        .map((row) => (row as { name: string }).name),
    ).not.toContain("harness");
    const status = lessonStatus(lesson, evidence(), proposals());
    expect(status).toBe("ready");
    expect(isImprovementTarget({ status, target: "harness", removed: false })).toBe(true);
  } finally {
    sqlite.close();
    removeTempHome(home);
  }
});

it("改善案を改善案単位の状態に移す移行で、変更の単位の状態から改善案の状態と最新の却下理由を決め、反映の回の反映件数を数え直し、できごとの種類を写す", () => {
  const sqlite = new Database(":memory:");
  try {
    applyMigrations(sqlite, migrations.slice(0, 59))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO improvements (id, source, target, title, body, loosens_verification, state, created_at, updated_at) VALUES
        ('applied', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1),
        ('rejected', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1),
        ('mixed', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1),
        ('applying', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1),
        ('adopted', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1),
        ('empty', 'lessons', 'project', '題', '本文', 0, 'rejected', 1, 1);
      INSERT INTO improvement_items (id, improvement_id, path, state, reject_reason, replying_since, conflict_resolved, error, session, created_at, updated_at) VALUES
        ('i-a1', 'applied', 'a.md', 'applied', NULL, NULL, 0, NULL, NULL, 1, 1),
        ('i-a2', 'applied', 'b.md', 'applied', NULL, NULL, 0, NULL, NULL, 1, 1),
        ('i-r1', 'rejected', 'a.md', 'rejected', '古い理由', NULL, 0, NULL, NULL, 1, 10),
        ('i-r2', 'rejected', 'b.md', 'rejected', '同じ時刻の理由', NULL, 0, NULL, NULL, 1, 20),
        ('i-r3', 'rejected', 'c.md', 'rejected', '同じ時刻で id が大きい理由', NULL, 0, NULL, NULL, 1, 20),
        ('i-m1', 'mixed', 'a.md', 'rejected', '消される理由', NULL, 0, NULL, NULL, 1, 5),
        ('i-m2', 'mixed', 'b.md', 'open', NULL, NULL, 0, NULL, NULL, 1, 5),
        ('i-p1', 'applying', 'a.md', 'applying', NULL, NULL, 0, NULL, NULL, 1, 1),
        ('i-p2', 'applying', 'b.md', 'adopted', NULL, NULL, 0, NULL, NULL, 1, 1),
        ('i-d1', 'adopted', 'a.md', 'adopted', NULL, NULL, 0, NULL, NULL, 1, 1);
      INSERT INTO improvement_events (id, improvement_id, at, kind, path, detail, count, failures) VALUES
        ('e-adopted', 'applied', 1, 'item_adopted', NULL, NULL, NULL, NULL),
        ('e-unadopted', 'applied', 2, 'item_unadopted', NULL, NULL, NULL, NULL),
        ('e-rejected', 'rejected', 3, 'item_rejected', 'a.md', '理由', NULL, NULL),
        ('e-created', 'applied', 4, 'created', NULL, NULL, 1, NULL);
      INSERT INTO improvement_apply_runs (id, thread_id, state, item_ids, failures, applied_count, session, replying_since, created_at, finished_at) VALUES
        ('run-done', NULL, 'done', '["i-a1","i-r1","i-d1"]', '[]', 0, NULL, NULL, 1, 2),
        ('run-applying', NULL, 'applying', '["i-a1","i-r1"]', '[]', 0, NULL, NULL, 1, NULL),
        ('run-failed', NULL, 'failed', '["i-a1"]', '[]', 1, NULL, NULL, 1, 2);
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite.prepare("SELECT id, state, reject_reason FROM improvements ORDER BY id").all(),
    ).toEqual([
      { id: "adopted", state: "adopted", reject_reason: null },
      { id: "applied", state: "applied", reject_reason: null },
      { id: "applying", state: "applying", reject_reason: null },
      { id: "empty", state: "open", reject_reason: null },
      { id: "mixed", state: "open", reject_reason: null },
      { id: "rejected", state: "rejected", reject_reason: "同じ時刻で id が大きい理由" },
    ]);
    expect(
      sqlite
        .prepare("SELECT id, kind, path, detail, count FROM improvement_events ORDER BY id")
        .all(),
    ).toEqual([
      { id: "e-adopted", kind: "adopted", path: null, detail: null, count: null },
      { id: "e-created", kind: "created", path: null, detail: null, count: 1 },
      { id: "e-rejected", kind: "rejected", path: "a.md", detail: "理由", count: null },
      { id: "e-unadopted", kind: "unadopted", path: null, detail: null, count: null },
    ]);
    expect(
      sqlite
        .prepare("SELECT id, applied_count, closed_at FROM improvement_apply_runs ORDER BY id")
        .all(),
    ).toEqual([
      { id: "run-applying", applied_count: 0, closed_at: null },
      { id: "run-done", applied_count: 3, closed_at: null },
      { id: "run-failed", applied_count: 1, closed_at: null },
    ]);
    const columns = sqlite
      .prepare("SELECT name FROM pragma_table_info('improvement_items')")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(columns).not.toEqual(expect.arrayContaining(["state", "reject_reason"]));
  } finally {
    sqlite.close();
  }
});

it("改善案にコミットの type と変更タイプを足す移行で、保存済みの改善案を docs と behavioral として読む", () => {
  const sqlite = new Database(":memory:");
  try {
    applyMigrations(sqlite, migrations.slice(0, 63))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO improvements (id, source, target, title, body, loosens_verification, state, created_at, updated_at)
      VALUES ('i', 'lessons', 'project', '題', '本文', 0, 'open', 1, 1);
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(sqlite.prepare("SELECT commit_type FROM improvements WHERE id = 'i'").get()).toEqual({
      commit_type: "docs",
    });
    expect(sqlite.prepare("SELECT change_type FROM improvements WHERE id = 'i'").get()).toEqual({
      change_type: "behavioral",
    });
  } finally {
    sqlite.close();
  }
});

it("設計から実装への引き渡しを同じ会話に移す移行で、終わっていない旧い予約の行と使わない列と索引を消し、確定済みの行と worktree の行は残す", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    applyMigrations(sqlite, migrations.slice(0, 70))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'p', '/repo', 'main', 'w');
      INSERT INTO conversations (id, project_id, kind, cwd, title) VALUES ('c', 'p', 'chat', '/repo', '設計');
      INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w1', 'p', '/repo/.claude/worktrees/chat-1', 'chat-1', 'user');
      INSERT INTO design_completions (source_id, approval_seq, request_hash, mode, base_commit, worktree_id, creation, target_id, source_seq, completed_at) VALUES
        ('c', 1, 'h1', 'implement', 'abc', 'w1', '{"directory":"d","startCommit":"abc"}', 'target', 4, 500),
        ('c', 2, 'h2', 'implement', 'def', NULL, NULL, NULL, NULL, NULL);
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite
        .prepare(
          "SELECT source_id, approval_seq, request_hash, mode, completed_at FROM design_completions",
        )
        .all(),
    ).toEqual([
      { source_id: "c", approval_seq: 1, request_hash: "h1", mode: "implement", completed_at: 500 },
    ]);
    expect(
      sqlite
        .prepare("SELECT name FROM pragma_table_info('design_completions')")
        .all()
        .map((row) => (row as { name: string }).name),
    ).toEqual(["source_id", "approval_seq", "request_hash", "mode", "completed_at"]);
    expect(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'design_completions' AND name NOT LIKE 'sqlite_%'",
        )
        .all(),
    ).toEqual([]);
    expect(sqlite.prepare("SELECT id, removed_at FROM worktrees").all()).toEqual([
      { id: "w1", removed_at: null },
    ]);
  } finally {
    sqlite.close();
  }
});
