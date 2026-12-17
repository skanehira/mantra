import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { applyMigrations, migrations } from "./migrate";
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
  ],
  conversation_stage_events: ["conversation_id", "seq", "stage", "trigger", "at"],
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
  ],
  lesson_scans: ["conversation_id", "through_seq", "scanned_at"],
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
    "harness",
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
    "lesson_id",
    "reverts_id",
    "kind",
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
    "issue_kind",
    "issue_body",
    "issue_id",
    "stage",
    "state",
    "applied_commit",
    "applied_at",
    "strength",
    "reject_reason",
    "reject_category",
    "rejected_by",
    "checked",
    "revision_note",
    "replaced_by",
    "criteria_id",
    "error",
    "watch_result",
    "regenerating_since",
    "created_at",
    "updated_at",
  ],
  workspaces: ["id", "name", "created_at"],
  projects: [
    "id",
    "name",
    "path",
    "uses_github",
    "default_branch",
    "permission_mode",
    "agent",
    "api_provider",
    "model",
    "design_merge_mode",
    "auto_stages",
    "impl_concurrency",
    "confirm_before_merge_default",
    "flow_paused",
    "workspace_id",
    "settings_revision",
    "removed_at",
  ],
  conversations: [
    "id",
    "project_id",
    "kind",
    "issue_id",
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
    "no_question_turn_at",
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
  conversation_events: ["conversation_id", "seq", "type", "payload", "sdk_uuid", "created_at"],
  timeline_imports: ["conversation_id", "journal", "reports", "comments"],
  timeline_reports: ["conversation_id", "through_seq", "created_at", "text", "recap"],
  timeline_entries: ["conversation_id", "phase", "seq", "at", "tool_use_id", "agent_id", "ops"],
  timeline_summaries: ["conversation_id", "completed", "task", "started_at"],
  task_categories: ["conversation_id", "task_id", "title", "category", "failures", "classified_at"],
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
    "github_comment_url",
    "images",
  ],
  questions: ["id", "conversation_id", "seq", "kind", "text", "answered"],
  issues: [
    "id",
    "project_id",
    "number",
    "title",
    "body",
    "kind",
    "state",
    "stop_reason",
    "parent_id",
    "priority",
    "designed",
    "confirm_before_merge",
    "pr_url",
    "github_number",
    "created_conversation_id",
    "created_at",
    "updated_at",
    "closed_at",
  ],
  issue_dependencies: ["issue_id", "depends_on_id"],
  issue_events: ["issue_id", "seq", "type", "payload", "created_at"],
  worktrees: [
    "id",
    "project_id",
    "path",
    "branch",
    "branch_created",
    "origin",
    "issue_id",
    "port_slot",
    "removed_at",
    "keep_after_conversation",
  ],
  pr_snapshots: ["issue_id", "pr_url", "payload", "fetched_at"],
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
  { table: "conversations", columns: ["issue_id"], unique: false, partial: false },
  { table: "conversations", columns: ["parent_conversation_id"], unique: false, partial: false },
  { table: "conversation_pull_requests", columns: ["state"], unique: false, partial: false },
  {
    table: "conversation_events",
    columns: ["conversation_id", "type", null, "seq"],
    unique: false,
    partial: true,
  },
  { table: "issues", columns: ["project_id", "state"], unique: false, partial: false },
  { table: "issues", columns: ["parent_id"], unique: false, partial: true },
  { table: "issues", columns: ["created_conversation_id"], unique: false, partial: true },
  {
    table: "issue_dependencies",
    columns: ["depends_on_id", "issue_id"],
    unique: false,
    partial: false,
  },
  { table: "stock_items", columns: ["conversation_id", "state"], unique: false, partial: false },
  { table: "worktrees", columns: ["project_id", "path"], unique: false, partial: false },
  { table: "questions", columns: ["conversation_id", "seq"], unique: false, partial: false },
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
    expect(existsSync(join(home, "sukuna.db"))).toBe(true);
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

it("issue の下書きの列を足す移行後、既存の改善案は見直しの対象になり、却下の行は開発者の却下になって、新しい行は確かめ済みで入る", () => {
  const sqlite = new Database(":memory:");
  try {
    applyMigrations(sqlite, migrations.slice(0, 27))._unsafeUnwrap();
    const insert = sqlite.prepare(
      "INSERT INTO improvements (id, lesson_id, kind, target, repository_path, default_branch, branch, base_commit, head_commit, title, body, loosens_verification, state, created_at, updated_at) VALUES (?, 'l', 'add', 'harness', '/r', 'main', 'b', 'c1', 'c2', 't', 'b', 0, ?, 1, 1)",
    );
    insert.run("open", "open");
    insert.run("rejected", "rejected");
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    sqlite
      .prepare(
        "INSERT INTO improvements (id, kind, target, title, body, loosens_verification, state, created_at, updated_at) VALUES ('new', 'criteria', 'sukuna', 't', 'b', 0, 'open', 2, 2)",
      )
      .run();

    expect(
      sqlite
        .prepare("SELECT id, checked, rejected_by, head_commit FROM improvements ORDER BY id")
        .all(),
    ).toEqual([
      { id: "new", checked: 1, rejected_by: null, head_commit: null },
      { id: "open", checked: 0, rejected_by: null, head_commit: "c2" },
      { id: "rejected", checked: 0, rejected_by: "developer", head_commit: "c2" },
    ]);
  } finally {
    sqlite.close();
  }
});
