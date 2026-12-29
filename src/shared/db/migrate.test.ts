import type Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { applyMigrations, migrations, type Migration } from "./migrate";
import { openDatabase } from "./open";
import {
  columnNames,
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  tableNames,
} from "./test-helpers";
import { directoriesIn } from "../../test/directories";

function countMigrations(sqlite: Database.Database): number {
  const row = sqlite.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get() as {
    count: number;
  };
  return row.count;
}

describe("マイグレーション", () => {
  function migrateDefaultWorkspace(rows: string) {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    const at = migrations.findIndex(({ tag }) => tag.startsWith("0019_"));
    applyMigrations(opened.sqlite, migrations.slice(0, at))._unsafeUnwrap();
    opened.sqlite.exec(
      "INSERT INTO projects (id,name,path,default_branch,removed_at) VALUES " + rows,
    );
    opened.sqlite.exec("DELETE FROM projects WHERE id='gap'");
    applyMigrations(opened.sqlite, migrations)._unsafeUnwrap();
    return {
      sqlite: opened.sqlite,
      close: () => {
        opened.close();
        removeTempHome(home);
      },
    };
  }
  it("登録中のプロジェクトがある「デフォルト」は、解除済みも含めて所属と登録順を保ったまま、ふつうのワークスペースとして残る", () => {
    const { sqlite, close } = migrateDefaultWorkspace(
      "('z','z','/z','main',NULL), ('gap','gap','/gap','main',1), ('b','b','/b','main',1), ('a','a','/a','main',NULL)",
    );
    try {
      const workspace = { id: "00000000000000000000000000", name: "デフォルト" };
      expect(sqlite.prepare("SELECT id,name FROM workspaces").all()).toEqual([workspace]);
      expect(
        sqlite
          .prepare("SELECT rowid,id,path,removed_at,workspace_id FROM projects ORDER BY rowid")
          .all(),
      ).toEqual([
        { rowid: 1, id: "z", path: "/z", removed_at: null, workspace_id: workspace.id },
        { rowid: 3, id: "b", path: "/b", removed_at: 1, workspace_id: workspace.id },
        { rowid: 4, id: "a", path: "/a", removed_at: null, workspace_id: workspace.id },
      ]);
    } finally {
      close();
    }
  });
  it("登録中のプロジェクトが無い「デフォルト」は移行で消え、解除済みのプロジェクトは所属を空にして残る", () => {
    const { sqlite, close } = migrateDefaultWorkspace("('b','b','/b','main',1)");
    try {
      expect(sqlite.prepare("SELECT id FROM workspaces").all()).toEqual([]);
      expect(sqlite.prepare("SELECT id,path,removed_at,workspace_id FROM projects").all()).toEqual([
        { id: "b", path: "/b", removed_at: 1, workspace_id: null },
      ]);
    } finally {
      close();
    }
  });
  it("移行の後は、所属先の無い登録中のプロジェクトを保存できない", () => {
    const { sqlite, close } = migrateDefaultWorkspace("('b','b','/b','main',1)");
    try {
      expect(() =>
        sqlite.exec(
          "INSERT INTO projects (id,name,path,default_branch) VALUES ('c','c','/c','main')",
        ),
      ).toThrow("CHECK constraint failed: projects_registered_workspace");
    } finally {
      close();
    }
  });
  it("projects.sort_order を足す移行は、既存の行を登録順 (rowid) の値で埋める", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    try {
      const at = migrations.findIndex(({ tag }) => tag.startsWith("0046_"));
      expect(at).toBeGreaterThan(0);
      expect(applyMigrations(opened.sqlite, migrations.slice(0, at)).isOk()).toBe(true);
      opened.sqlite.exec("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)");
      opened.sqlite.exec(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id,removed_at) VALUES ('z','z','/z','main','w',NULL), ('gap','gap','/gap','main','w',1), ('b','b','/b','main','w',1)",
      );
      opened.sqlite.exec("DELETE FROM projects WHERE id='gap'");
      expect(applyMigrations(opened.sqlite, migrations).isOk()).toBe(true);
      expect(
        opened.sqlite.prepare("SELECT id, rowid, sort_order FROM projects ORDER BY rowid").all(),
      ).toEqual([
        { id: "z", rowid: 1, sort_order: 1 },
        { id: "b", rowid: 3, sort_order: 3 },
      ]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });
  it("SQLiteが解析できない深さのツール入力があっても索引を追加し、その入力を保存できる", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    const payload = `{"tool_use_id":"deep","name":"Read","input":${"[".repeat(1100)}0${"]".repeat(1100)}}`;
    try {
      const queryIndexes = migrations.findIndex(({ tag }) => tag === "0017_query_indexes");
      expect(queryIndexes).toBeGreaterThan(0);
      applyMigrations(opened.sqlite, migrations.slice(0, queryIndexes))._unsafeUnwrap();
      opened.sqlite.exec(
        "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', '/work')",
      );
      const insert = opened.sqlite.prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('c', ?, 'tool_use', ?, 10)",
      );
      insert.run(1, payload);

      applyMigrations(opened.sqlite, migrations)._unsafeUnwrap();
      insert.run(2, payload);

      expect(
        opened.sqlite.prepare("SELECT seq, payload FROM conversation_events ORDER BY seq").all(),
      ).toEqual([
        { seq: 1, payload },
        { seq: 2, payload },
      ]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("構造化コメントの列を足しても既存のキューと会話イベントをそのまま読める", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    try {
      expect(applyMigrations(opened.sqlite, migrations.slice(0, 1)).isOk()).toBe(true);
      opened.sqlite.exec(
        "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', '/work')",
      );
      opened.sqlite.exec(
        "INSERT INTO queued_instructions (id, conversation_id, text, images, position, client_id, created_at) VALUES ('q', 'c', '旧入力', '[\"image\"]', 1, 'client', 10)",
      );
      opened.sqlite
        .prepare(
          "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('c', 1, 'user_message', ?, 10)",
        )
        .run(JSON.stringify({ text: "旧発言", images: [], origin: "developer" }));
      expect(applyMigrations(opened.sqlite, migrations).isOk()).toBe(true);
      expect(
        opened.sqlite
          .prepare(
            "SELECT id, conversation_id, text, images, position, client_id, created_at, timeline_comments FROM queued_instructions",
          )
          .all(),
      ).toEqual([
        {
          id: "q",
          conversation_id: "c",
          text: "旧入力",
          images: '["image"]',
          position: 1,
          client_id: "client",
          created_at: 10,
          timeline_comments: null,
        },
      ]);
      expect(opened.sqlite.prepare("SELECT payload FROM conversation_events").all()).toEqual([
        { payload: JSON.stringify({ text: "旧発言", images: [], origin: "developer" }) },
      ]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });
  it("相談の範囲を保存する列を追加しても、以前の下書きと預けた相談コメントを保つ", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    const comments = JSON.stringify([{ task_id: "task", text: "相談本文" }]);
    try {
      expect(applyMigrations(opened.sqlite, migrations.slice(0, 2)).isOk()).toBe(true);
      opened.sqlite.exec(
        "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', '/work')",
      );
      opened.sqlite
        .prepare(
          "INSERT INTO drafts (conversation_id, text, images, updated_at, updated_by) VALUES ('c', '下書き', ?, 20, 'tab')",
        )
        .run(JSON.stringify(["image"]));
      opened.sqlite
        .prepare(
          "INSERT INTO queued_instructions (id, conversation_id, text, images, position, client_id, created_at, timeline_comments) VALUES ('q', 'c', '相談の指示', '[]', 1, 'client', 21, ?)",
        )
        .run(comments);
      expect(applyMigrations(opened.sqlite, migrations).isOk()).toBe(true);
      expect(
        opened.sqlite
          .prepare("SELECT text, images, updated_at, updated_by, timeline_anchors FROM drafts")
          .all(),
      ).toEqual([
        {
          text: "下書き",
          images: '["image"]',
          updated_at: 20,
          updated_by: "tab",
          timeline_anchors: null,
        },
      ]);
      expect(
        opened.sqlite
          .prepare("SELECT text, timeline_comments, timeline_anchors FROM queued_instructions")
          .all(),
      ).toEqual([{ text: "相談の指示", timeline_comments: comments, timeline_anchors: null }]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("複数のストック対応を追加しても既存の単数の対応を保つ", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    try {
      const deliveryContext = migrations.findIndex(({ statements }) =>
        statements.some((statement) => statement.includes("ADD `delivery_context`")),
      );
      expect(deliveryContext).toBeGreaterThan(0);
      expect(applyMigrations(opened.sqlite, migrations.slice(0, deliveryContext)).isOk()).toBe(
        true,
      );
      opened.sqlite.exec(
        "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c','p','chat','/work');" +
          "INSERT INTO queued_instructions (id, conversation_id, text, position, stock_item_id, created_at) VALUES ('q','c','確認する',1,'stock',10)",
      );
      expect(applyMigrations(opened.sqlite, migrations).isOk()).toBe(true);
      expect(
        opened.sqlite
          .prepare("SELECT text, stock_item_id, delivery_context FROM queued_instructions")
          .get(),
      ).toEqual({
        text: "確認する",
        stock_item_id: "stock",
        delivery_context: null,
      });
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("会話の工程と PR の表を足す移行は、review を impl_review に、pr・ci・merge を implement に書き換える", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    try {
      const before = migrations.findIndex(({ tag }) => tag.startsWith("0034_"));
      expect(before).toBeGreaterThan(0);
      expect(applyMigrations(opened.sqlite, migrations.slice(0, before)).isOk()).toBe(true);
      opened.sqlite.exec(
        "INSERT INTO conversations (id, project_id, kind, cwd, stage) VALUES ('d','p','chat','/work','design'), ('r','p','chat','/work','review'), ('p','p','chat','/work','pr'), ('c','p','chat','/work','ci'), ('m','p','chat','/work','merge'), ('s','p','chat','/work',NULL)",
      );
      expect(applyMigrations(opened.sqlite, migrations).isOk()).toBe(true);
      expect(
        opened.sqlite.prepare("SELECT id, stage FROM conversations ORDER BY id").all(),
      ).toEqual([
        { id: "c", stage: "implement" },
        { id: "d", stage: "design" },
        { id: "m", stage: "implement" },
        { id: "p", stage: "implement" },
        { id: "r", stage: "impl_review" },
        { id: "s", stage: null },
      ]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("issue と自動フローの表と列を消す移行は、精査・設計・実装の会話を閉じて対象の行を消し、残す行を保つ", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    const { sqlite } = opened;
    try {
      const before = migrations.findIndex(({ tag }) => tag.startsWith("0035_"));
      const end = migrations.findIndex(({ tag }) => tag.startsWith("0066_"));
      expect(before).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(before);
      applyMigrations(sqlite, migrations.slice(0, before))._unsafeUnwrap();
      sqlite.exec(`
        INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0);
        INSERT INTO projects (id, name, path, uses_github, default_branch, design_merge_mode, auto_stages, impl_concurrency, confirm_before_merge_default, flow_paused, workspace_id)
          VALUES ('p1', 'one', '/one', 1, 'main', 'pr', '["impl"]', 3, 1, 1, 'w'),
                 ('p2', 'two', '/two', 0, 'main', 'direct', '[]', 5, 0, 0, 'w');
        INSERT INTO issues (id, project_id, number, title, state, created_at, updated_at)
          VALUES ('iss1', 'p1', 1, '題名', 'open', 1, 1), ('iss2', 'p1', 2, '依存先', 'open', 1, 1);
        INSERT INTO issue_dependencies (issue_id, depends_on_id) VALUES ('iss1', 'iss2');
        INSERT INTO issue_events (issue_id, seq, type, payload, created_at) VALUES ('iss1', 1, 'created', '{}', 1);
        INSERT INTO pr_snapshots (issue_id, pr_url, payload, fetched_at) VALUES ('iss1', 'https://github.com/o/r/pull/1', '{}', 1);
        INSERT INTO worktrees (id, project_id, path, branch, origin, issue_id, port_slot)
          VALUES ('wt1', 'p1', '/wt1', 'b1', 'flow', 'iss1', 4),
                 ('wt2', 'p1', '/wt2', 'b2', 'user', NULL, NULL);
        INSERT INTO conversations (id, project_id, kind, issue_id, parent_conversation_id, cwd, last_seq, stage, stage_changed_at, closed_at, no_question_turn_at)
          VALUES ('t1', 'p1', 'triage', 'iss1', NULL, '/one', 5, 'design', 10, NULL, 7),
                 ('d1', 'p1', 'design', NULL, NULL, '/one', 7, 'design', 20, 200, 8),
                 ('i1', 'p1', 'impl', NULL, NULL, '/one', 3, 'implement', 30, NULL, 9),
                 ('ts1', 'p1', 'thread', NULL, 't1', '/one', 2, NULL, NULL, NULL, NULL),
                 ('c1', 'p1', 'chat', NULL, NULL, '/one', 4, 'pr', 40, NULL, 10),
                 ('c2', 'p1', 'chat', NULL, NULL, '/one', 6, NULL, NULL, NULL, NULL),
                 ('c3', 'p1', 'chat', NULL, NULL, '/one', 8, 'design_completed', 50, 300, 11),
                 ('ts2', 'p1', 'thread', NULL, 'c1', '/one', 2, NULL, NULL, 300, NULL);
        INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at)
          VALUES ('d1', 1, 5), ('c1', 4, 6);
        INSERT INTO lessons (id, kind, statement, applies_when, rule_status, direction, first_failed_stage, target, created_at, updated_at)
          VALUES ('l1', 'rule', 's', '', '', '', '', 'sukuna', 1, 1),
                 ('l2', 'rule', 's', '', '', '', '', 'project', 1, 1);
        INSERT INTO improvements (id, kind, target, title, body, loosens_verification, state, reverts_id, issue_id, issue_kind, issue_body, criteria_id, watch_result, created_at, updated_at)
          VALUES ('im1', 'revert', 'project', 'a', '', 0, 'proposed', 'x', NULL, NULL, NULL, NULL, NULL, 1, 1),
                 ('im2', 'criteria', 'project', 'b', '', 0, 'proposed', NULL, NULL, NULL, NULL, 'c', NULL, 1, 1),
                 ('im3', 'improvement', 'sukuna', 'c', '', 0, 'proposed', NULL, NULL, NULL, NULL, NULL, NULL, 1, 1),
                 ('im4', 'improvement', 'project', 'd', '', 0, 'proposed', NULL, NULL, NULL, NULL, NULL, NULL, 1, 1);
        INSERT INTO stock_items (id, conversation_id, kind, text, quote, state, github_comment_url)
          VALUES ('s1', 'c1', 'instruction', 'a', '{"kind":"design_diff"}', 'stocked', 'https://example.test/1'),
                 ('s2', 'c1', 'question', 'b', '{"kind":"pr_diff"}', 'stocked', NULL),
                 ('s3', 'c1', 'question', 'c', '{"kind":"conversation"}', 'stocked', NULL);
        INSERT INTO queued_instructions (id, conversation_id, text, position, stock_item_id, created_at)
          VALUES ('q1', 'c1', 'a', 1, 's1', 1), ('q2', 'c1', 'c', 2, 's3', 1);
        INSERT INTO notifications (id, target_kind, target_id, reason, title, body, created_at, dismissed_at)
          VALUES ('n1', 'issue', 'iss1', 'r', 't', 'b', 1, NULL),
                 ('n2', 'conversation', 't1', 'r', 't', 'b', 1, NULL),
                 ('n3', 'conversation', 'ts1', 'r', 't', 'b', 1, NULL),
                 ('n4', 'conversation', 'd1', 'r', 't', 'b', 1, 10),
                 ('n5', 'conversation', 'c1', 'r', 't', 'b', 1, NULL);
        INSERT INTO settings (key, value) VALUES ('flow_paused', '1'), ('sukuna_project', '"p1"'), ('theme', 'dark'), ('conversation-close-withdraw:c1', '1');
      `);
      const start = Math.floor(Date.now() / 1000) * 1000;
      applyMigrations(sqlite, migrations.slice(before, end))._unsafeUnwrap();
      sqlite.exec(`
        INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at)
          VALUES ('d1', 1, 'design', 'report', 100), ('d1', 2, 'done', 'report', 150),
                 ('i1', 1, 'implement', 'report', 10), ('i1', 2, 'impl_review', 'report', 20);
        INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, "commit", issues, created_at, merged_at, merge_commit)
          VALUES ('c3', 'wt2', 'b', 'sha', '[]', 1, 400, 'merge-sha'),
                 ('d1', 'wt2', 'b', 'sha', '[]', 1, NULL, NULL);
        INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges)
          VALUES ('d1', 1, NULL, 0), ('c1', 1, NULL, 0);
        INSERT INTO conversation_pr_merges (conversation_id, url, number, state, auto_fixes, created_at)
          VALUES ('c3', 'https://github.com/o/r/pull/1', 1, 'waiting_ci', 0, 1),
                 ('c1', 'https://github.com/o/r/pull/2', 2, 'waiting_ci', 0, 1);
      `);
      applyMigrations(sqlite, migrations.slice(end))._unsafeUnwrap();
      const finish = Date.now();
      const now = (value: number | null) =>
        value !== null && value >= start && value <= finish ? "now" : value;

      expect(
        (
          sqlite
            .prepare(
              "SELECT id, kind, stage, stage_changed_at, stage_manual, closed_at FROM conversations ORDER BY id",
            )
            .all() as {
            id: string;
            kind: string;
            stage: string | null;
            stage_changed_at: number | null;
            stage_manual: number;
            closed_at: number | null;
          }[]
        ).map((row) => ({
          ...row,
          stage_changed_at: now(row.stage_changed_at),
          closed_at: now(row.closed_at),
        })),
      ).toEqual([
        {
          id: "c1",
          kind: "chat",
          stage: "pr",
          stage_changed_at: 40,
          stage_manual: 0,
          closed_at: null,
        },
        {
          id: "c2",
          kind: "chat",
          stage: null,
          stage_changed_at: null,
          stage_manual: 0,
          closed_at: null,
        },
        {
          id: "c3",
          kind: "chat",
          stage: "design_completed",
          stage_changed_at: 300,
          stage_manual: 1,
          closed_at: null,
        },
        {
          id: "d1",
          kind: "chat",
          stage: "done",
          stage_changed_at: 200,
          stage_manual: 1,
          closed_at: null,
        },
        {
          id: "i1",
          kind: "chat",
          stage: "done",
          stage_changed_at: "now",
          stage_manual: 1,
          closed_at: null,
        },
        {
          id: "t1",
          kind: "chat",
          stage: "done",
          stage_changed_at: "now",
          stage_manual: 1,
          closed_at: null,
        },
        {
          id: "ts1",
          kind: "thread",
          stage: null,
          stage_changed_at: null,
          stage_manual: 0,
          closed_at: null,
        },
        {
          id: "ts2",
          kind: "thread",
          stage: null,
          stage_changed_at: null,
          stage_manual: 0,
          closed_at: 300,
        },
      ]);
      expect(
        (
          sqlite
            .prepare(
              "SELECT conversation_id, seq, stage, trigger, at FROM conversation_stage_events ORDER BY conversation_id, seq",
            )
            .all() as {
            conversation_id: string;
            seq: number;
            stage: string;
            trigger: string;
            at: number;
          }[]
        ).map((row) => ({ ...row, at: now(row.at) })),
      ).toEqual([
        { conversation_id: "c3", seq: 1, stage: "design_completed", trigger: "manual", at: 300 },
        { conversation_id: "d1", seq: 1, stage: "design", trigger: "report", at: 100 },
        { conversation_id: "d1", seq: 2, stage: "done", trigger: "report", at: 150 },
        { conversation_id: "i1", seq: 1, stage: "implement", trigger: "report", at: 10 },
        { conversation_id: "i1", seq: 2, stage: "impl_review", trigger: "report", at: 20 },
        { conversation_id: "i1", seq: 3, stage: "done", trigger: "manual", at: "now" },
        { conversation_id: "t1", seq: 1, stage: "done", trigger: "manual", at: "now" },
      ]);
      expect(
        sqlite
          .prepare(
            "SELECT conversation_id, merged_at FROM conversation_merge_approvals ORDER BY conversation_id",
          )
          .all(),
      ).toEqual([{ conversation_id: "c3", merged_at: 400 }]);
      expect(
        sqlite
          .prepare("SELECT conversation_id FROM conversation_merge_queue ORDER BY conversation_id")
          .all(),
      ).toEqual([{ conversation_id: "c1" }]);
      expect(
        sqlite
          .prepare("SELECT conversation_id FROM conversation_pr_merges ORDER BY conversation_id")
          .all(),
      ).toEqual([{ conversation_id: "c1" }]);
      expect(
        (
          sqlite
            .prepare(
              "SELECT conversation_id, through_seq, scanned_at FROM lesson_scans ORDER BY conversation_id",
            )
            .all() as { conversation_id: string; through_seq: number; scanned_at: number }[]
        ).map((row) => ({ ...row, scanned_at: now(row.scanned_at) })),
      ).toEqual([
        { conversation_id: "c1", through_seq: 4, scanned_at: 6 },
        { conversation_id: "d1", through_seq: 7, scanned_at: "now" },
        { conversation_id: "i1", through_seq: 3, scanned_at: "now" },
        { conversation_id: "t1", through_seq: 5, scanned_at: "now" },
        { conversation_id: "ts1", through_seq: 2, scanned_at: "now" },
      ]);
      expect(sqlite.prepare("SELECT id, origin FROM worktrees ORDER BY id").all()).toEqual([
        { id: "wt1", origin: "user" },
        { id: "wt2", origin: "user" },
      ]);
      expect(sqlite.prepare("SELECT id FROM improvements ORDER BY id").all()).toEqual([
        { id: "im4" },
      ]);
      expect(sqlite.prepare("SELECT id, target FROM lessons ORDER BY id").all()).toEqual([
        { id: "l1", target: "none" },
        { id: "l2", target: "project" },
      ]);
      expect(sqlite.prepare("SELECT id FROM stock_items ORDER BY id").all()).toEqual([
        { id: "s3" },
      ]);
      expect(
        sqlite.prepare("SELECT id, stock_item_id FROM queued_instructions ORDER BY id").all(),
      ).toEqual([
        { id: "q1", stock_item_id: null },
        { id: "q2", stock_item_id: "s3" },
      ]);
      expect(
        (
          sqlite.prepare("SELECT id, dismissed_at FROM notifications ORDER BY id").all() as {
            id: string;
            dismissed_at: number | null;
          }[]
        ).map((row) => ({ ...row, dismissed_at: now(row.dismissed_at) })),
      ).toEqual([
        { id: "n2", dismissed_at: "now" },
        { id: "n3", dismissed_at: "now" },
        { id: "n4", dismissed_at: 10 },
        { id: "n5", dismissed_at: null },
      ]);
      expect(sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all()).toEqual([
        { key: "default_agent", value: '"claude"' },
        { key: "default_api_provider", value: '"default"' },
        { key: "theme", value: "dark" },
      ]);
      expect(
        tableNames(sqlite).filter((name) =>
          ["issue_dependencies", "issue_events", "issues", "pr_snapshots"].includes(name),
        ),
      ).toEqual([]);
      expect(
        Object.fromEntries(
          Object.entries({
            projects: [
              "uses_github",
              "design_merge_mode",
              "auto_stages",
              "impl_concurrency",
              "confirm_before_merge_default",
              "flow_paused",
            ],
            conversations: ["issue_id", "no_question_turn_at"],
            worktrees: ["issue_id", "port_slot"],
            stock_items: ["github_comment_url"],
            improvements: [
              "reverts_id",
              "watch_result",
              "issue_id",
              "issue_kind",
              "issue_body",
              "criteria_id",
            ],
          }).map(([table, dropped]) => [
            table,
            columnNames(sqlite, table).filter((name) => dropped.includes(name)),
          ]),
        ),
      ).toEqual({
        projects: [],
        conversations: [],
        worktrees: [],
        stock_items: [],
        improvements: [],
      });
      expect(
        sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'conversations' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "conversations_parent_conversation_id_index" },
        { name: "conversations_project_id_closed_at_index" },
      ]);
      expect(sqlite.prepare("SELECT rowid, id FROM projects ORDER BY rowid").all()).toEqual([
        { rowid: 1, id: "p1" },
        { rowid: 2, id: "p2" },
      ]);
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("当て済みのデータベースにもう一度当てても、何も変わらない", () => {
    const home = createTempHome();
    const opened = openMigratedDatabase(home);

    try {
      opened.sqlite
        .prepare(
          "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, ?)",
        )
        .run("p1", "プロジェクト", "/repo", "main", "w");
      const before = {
        tables: tableNames(opened.sqlite),
        migrations: countMigrations(opened.sqlite),
      };

      const result = applyMigrations(opened.sqlite, migrations);

      expect(result.isOk()).toBe(true);
      expect({
        tables: tableNames(opened.sqlite),
        migrations: countMigrations(opened.sqlite),
      }).toEqual(before);
      expect(opened.sqlite.prepare("SELECT COUNT(*) AS count FROM projects").get()).toEqual({
        count: 1,
      });
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });

  it("わざと失敗するマイグレーションを当てると、ロールバックされる", () => {
    const home = createTempHome();
    const opened = openDatabase(directoriesIn(home));
    const broken: Migration[] = [
      {
        tag: "0000_broken",
        when: 1,
        statements: ["CREATE TABLE broken (id text)", "CREATE TABLE broken (id text)"],
        hash: "broken",
      },
    ];

    try {
      const result = applyMigrations(opened.sqlite, broken);

      expect(result.isErr()).toBe(true);
      expect(tableNames(opened.sqlite)).toEqual([]);
      expect(
        opened.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .get(),
      ).toEqual({ count: 0 });
    } finally {
      opened.close();
      removeTempHome(home);
    }
  });
});

it("エージェントの列を足すと既存のプロジェクトと会話が Claude Code になり、保存済みモデルを保つ", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  try {
    const agentMigration = migrations.findIndex(({ statements }) =>
      statements.some((statement) => statement.includes("ADD `provider`")),
    );
    expect(agentMigration).toBeGreaterThan(0);
    applyMigrations(opened.sqlite, migrations.slice(0, agentMigration))._unsafeUnwrap();
    opened.sqlite.exec(
      "INSERT INTO projects (id, name, path, default_branch, model) VALUES ('p', 'old', '/work', 'main', 'sonnet')",
    );
    opened.sqlite.exec(
      "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', '/work')",
    );

    applyMigrations(opened.sqlite, migrations)._unsafeUnwrap();

    expect(
      opened.sqlite
        .prepare("SELECT agent, model, settings_revision,api_provider FROM projects WHERE id = 'p'")
        .get(),
    ).toEqual({
      agent: "claude",
      api_provider: null,
      model: "sonnet",
      settings_revision: 0,
    });
    expect(
      opened.sqlite
        .prepare("SELECT agent,api_provider,session_cwd FROM conversations WHERE id = 'c'")
        .get(),
    ).toEqual({
      agent: "claude",
      api_provider: null,
      session_cwd: null,
    });
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("回答下書きに版を追加しても、保存済みの通常の回答を保つ", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  try {
    const draftRevision = migrations.findIndex(({ statements }) =>
      statements.some((statement) =>
        statement.includes("ALTER TABLE `pending_answers` ADD `revision`"),
      ),
    );
    expect(draftRevision).toBeGreaterThan(0);
    applyMigrations(opened.sqlite, migrations.slice(0, draftRevision))._unsafeUnwrap();
    opened.sqlite.exec(
      "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c','p','chat','/work')",
    );
    const ordinary = JSON.stringify({ "0": { choices: ["A"], text: null } });
    opened.sqlite
      .prepare(
        "INSERT INTO pending_answers (conversation_id, question_seq, answers, updated_at) VALUES ('c',1,?,123)",
      )
      .run(ordinary);

    applyMigrations(opened.sqlite, migrations)._unsafeUnwrap();
    expect(
      opened.sqlite.prepare("SELECT answers, updated_at, revision FROM pending_answers").get(),
    ).toEqual({ answers: ordinary, updated_at: 123, revision: 0 });
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("エージェントへの改名で、プロジェクト・会話・CLI 履歴・改善の設定と切り替え前の番の根拠を保つ", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const { sqlite } = opened;
  try {
    applyMigrations(sqlite, migrations.slice(0, 29))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO projects (id, name, path, default_branch, workspace_id, provider)
        VALUES ('p', 'old', '/work', 'main', 'w', 'codex');
      INSERT INTO conversations (id, project_id, kind, cwd, provider)
        VALUES ('c', 'p', 'chat', '/work', 'codex');
      INSERT INTO cli_session_imports (id, project_id, provider, source_session_id, state)
        VALUES ('i', 'p', 'codex', 's', 'preparing');
      INSERT INTO cli_session_workspaces (project_id, provider, source_session_id, worktree_id, branch, existing_registration)
        VALUES ('p', 'codex', 's', 'w', 'topic', 0);
      INSERT INTO settings (key, value) VALUES
        ('improvement_provider', '"claude"'),
        ('runner-stock-send:operation:selection', '{"attemptId":"a","expectedProviderRevision":3,"expiresAt":100}');
      INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES
        ('c', 1, 'turn_end', '{"subtype":"success"}', 10),
        ('c', 2, 'turn_end', '{"input_seq":1,"agent":{"provider":"claude","model":"opus","effort":null}}', 20),
        ('c', 3, 'provider_changed', '{"from":"claude","to":"codex"}', 30);
      INSERT INTO lesson_candidates (id, conversation_id, project_id, conversation_started_at,
        seq_from, seq_to, occurred_at, kind, statement, applies_when, rule_status, direction,
        first_failed_stage, target, flagged, urgency, note, agent, created_at)
        VALUES ('l','c','p',1,1,2,20,'rule','text','','','','','project',0,'normal','',
                '{"provider":"claude","model":"opus","effort":null}',30);
    `);

    applyMigrations(sqlite, migrations)._unsafeUnwrap();

    for (const table of [
      "projects",
      "conversations",
      "cli_session_imports",
      "cli_session_workspaces",
    ]) {
      expect(sqlite.prepare(`SELECT agent FROM ${table}`).all(), table).toEqual([
        { agent: "codex" },
      ]);
    }
    expect(
      sqlite.prepare("SELECT key, value FROM settings WHERE key = 'improvement_agent'").get(),
    ).toEqual({
      key: "improvement_agent",
      value: '"claude"',
    });
    const selection = sqlite
      .prepare("SELECT value FROM settings WHERE key = 'runner-stock-send:operation:selection'")
      .pluck()
      .get();
    expect(JSON.parse(String(selection))).toEqual({
      attemptId: "a",
      expectedAgentRevision: 3,
      expiresAt: 100,
    });
    const agent = { agent: "claude", model: "opus", effort: null };
    const events = sqlite
      .prepare("SELECT seq, type, payload FROM conversation_events ORDER BY seq")
      .all() as { seq: number; type: string; payload: string }[];
    expect(events.map((row) => ({ ...row, payload: JSON.parse(row.payload) }))).toEqual([
      { seq: 1, type: "turn_end", payload: { subtype: "success" } },
      { seq: 2, type: "turn_end", payload: { input_seq: 1, agent } },
      { seq: 3, type: "agent_changed", payload: { from: "claude", to: "codex" } },
    ]);
    expect(
      JSON.parse(String(sqlite.prepare("SELECT agent FROM lesson_candidates").pluck().get())),
    ).toEqual(agent);
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("プロジェクトのエージェントを null にできるようにしても、既存の値と登録順を保ち、新しく登録したプロジェクトは「全体の設定と同じ」になる", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  try {
    const agentNullable = migrations.findIndex(({ tag }) => tag.startsWith("0032_"));
    expect(agentNullable).toBeGreaterThan(0);
    applyMigrations(opened.sqlite, migrations.slice(0, agentNullable))._unsafeUnwrap();
    opened.sqlite.exec("INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0)");
    opened.sqlite.exec(
      "INSERT INTO projects (id, name, path, default_branch, agent, workspace_id) VALUES " +
        "('a', 'a', '/a', 'main', 'codex', 'w'), ('b', 'b', '/b', 'main', 'dsh', 'w')",
    );

    applyMigrations(opened.sqlite, migrations)._unsafeUnwrap();

    expect(
      opened.sqlite
        .prepare("SELECT rowid, id, agent, api_provider FROM projects ORDER BY rowid")
        .all(),
    ).toEqual([
      { rowid: 1, id: "a", agent: "codex", api_provider: null },
      { rowid: 2, id: "b", agent: "claude", api_provider: "default" },
    ]);
    opened.sqlite.exec(
      "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('c', 'c', '/c', 'main', 'w')",
    );
    expect(opened.sqlite.prepare("SELECT agent FROM projects WHERE id = 'c'").get()).toEqual({
      agent: null,
    });
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("Claude の接続先とモデルの移行は、dsh の設定を Claude のデフォルトに移し、dsh 用の接続先とモデルを消し、有効なモデルを保つ", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const { sqlite } = opened;
  try {
    const before = migrations.findIndex(({ tag }) => tag.startsWith("0036_"));
    expect(before).toBeGreaterThan(0);
    applyMigrations(sqlite, migrations.slice(0, before))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0);
      INSERT INTO projects (id, name, path, default_branch, agent, api_provider, model, workspace_id, settings_revision, removed_at) VALUES
        ('p1', 'one', '/one', 'main', 'dsh', 'spark', 'deepseek-v4', 'w', 2, NULL),
        ('p2', 'two', '/two', 'main', NULL, 'ollama-cloud', 'deepseek-v4', 'w', 0, NULL),
        ('p3', 'three', '/three', 'main', 'claude', NULL, 'sonnet', 'w', 1, NULL),
        ('p4', 'four', '/four', 'main', 'codex', NULL, 'gpt-6.2', 'w', 4, NULL),
        ('p5', 'five', '/five', 'main', 'dsh', 'spark', 'old', 'w', 5, 10),
        ('p6', 'six', '/six', 'main', NULL, NULL, 'sonnet', 'w', 6, NULL);
      INSERT INTO settings (key, value) VALUES ('dsh.path', '"/tmp/dsh"'), ('default_agent', '"claude"'), ('default_api_provider', 'null'), ('default_model', '"opus"');
      INSERT INTO conversations (id, project_id, kind, cwd, agent, api_provider) VALUES
        ('c1', 'p1', 'chat', '/one', 'dsh', 'spark'),
        ('c2', 'p1', 'chat', '/one', 'codex', NULL);
      INSERT INTO completion_usage (id, agent, model, purpose, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cost_usd, created_at)
        VALUES ('u1', 'claude', 'claude-x', 'title', 1, 2, 0, 0, 0.5, 10);
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();

    expect(
      sqlite
        .prepare(
          "SELECT id, agent, api_provider, model, model_api_provider, settings_revision FROM projects ORDER BY rowid",
        )
        .all(),
    ).toEqual([
      {
        id: "p1",
        agent: "claude",
        api_provider: "default",
        model: null,
        model_api_provider: null,
        settings_revision: 3,
      },
      {
        id: "p2",
        agent: null,
        api_provider: null,
        model: null,
        model_api_provider: null,
        settings_revision: 1,
      },
      {
        id: "p3",
        agent: "claude",
        api_provider: null,
        model: "sonnet",
        model_api_provider: "default",
        settings_revision: 1,
      },
      {
        id: "p4",
        agent: "codex",
        api_provider: null,
        model: "gpt-6.2",
        model_api_provider: null,
        settings_revision: 4,
      },
      {
        id: "p5",
        agent: "claude",
        api_provider: "default",
        model: null,
        model_api_provider: null,
        settings_revision: 6,
      },
      {
        id: "p6",
        agent: null,
        api_provider: null,
        model: "sonnet",
        model_api_provider: "default",
        settings_revision: 6,
      },
    ]);
    expect(sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all()).toEqual([
      { key: "default_agent", value: '"claude"' },
      { key: "default_api_provider", value: '"default"' },
      { key: "default_model", value: '"opus"' },
    ]);
    expect(
      sqlite
        .prepare("SELECT id, agent, api_provider, model_override FROM conversations ORDER BY id")
        .all(),
    ).toEqual([
      { id: "c1", agent: "dsh", api_provider: "spark", model_override: null },
      { id: "c2", agent: "codex", api_provider: null, model_override: null },
    ]);
    expect(sqlite.prepare("SELECT id, api_provider, cost_usd FROM completion_usage").all()).toEqual(
      [{ id: "u1", api_provider: null, cost_usd: 0.5 }],
    );
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM subagent_usage").get()).toEqual({
      count: 0,
    });
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("全体のエージェントが未設定の移行では、登録中のプロジェクトの明示値の最多を選び、dsh なら Claude のデフォルトにする", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const { sqlite } = opened;
  try {
    const before = migrations.findIndex(({ tag }) => tag.startsWith("0036_"));
    applyMigrations(sqlite, migrations.slice(0, before))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0);
      INSERT INTO projects (id, name, path, default_branch, agent, api_provider, model, workspace_id) VALUES
        ('a', 'a', '/a', 'main', 'dsh', 'spark', 'm', 'w'),
        ('b', 'b', '/b', 'main', 'dsh', 'deepseek-cloud', 'm2', 'w'),
        ('c', 'c', '/c', 'main', 'codex', NULL, 'gpt', 'w'),
        ('d', 'd', '/d', 'main', 'claude', NULL, 'haiku', 'w');
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite
        .prepare("SELECT key, value FROM settings WHERE key LIKE 'default_%' ORDER BY key")
        .all(),
    ).toEqual([
      { key: "default_agent", value: '"claude"' },
      { key: "default_api_provider", value: '"default"' },
    ]);
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("scheduled_tasks に agent・api_provider・model を足す移行は、既存のタスクを空にしてプロジェクトの設定に従うままにする", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const { sqlite } = opened;
  try {
    const before = migrations.findIndex(({ tag }) => tag.startsWith("0062_"));
    expect(before).toBeGreaterThan(0);
    applyMigrations(sqlite, migrations.slice(0, before))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO scheduled_tasks
        (id, title, prompt, timing, target_kind, target_project_id, status, next_run_at, revision, history_pruned, created_at, updated_at)
      VALUES
        ('t', '題名', '指示', '{"kind":"daily","time":"09:00"}', 'new', 'p', 'active', 1000, 1, 0, 10, 10)
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite.prepare("SELECT id, agent, api_provider, model FROM scheduled_tasks").all(),
    ).toEqual([{ id: "t", agent: null, api_provider: null, model: null }]);
  } finally {
    opened.close();
    removeTempHome(home);
  }
});

it("配達先が既存の会話だったタスクを new_once に変える移行は、その会話のプロジェクトを配達先にし、会話が無ければ空にし、組を空にする", () => {
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const { sqlite } = opened;
  try {
    const before = migrations.findIndex(({ tag }) => tag.startsWith("0064_"));
    expect(before).toBeGreaterThan(0);
    applyMigrations(sqlite, migrations.slice(0, before))._unsafeUnwrap();
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('w', '仕事', 0);
      INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'p', '/p', 'main', 'w');
      INSERT INTO conversations (id, project_id, kind, cwd, title, last_seq) VALUES ('c1', 'p', 'chat', '/p', '会話', 1);
      INSERT INTO scheduled_tasks
        (id, title, prompt, timing, target_kind, target_conversation_id, target_project_id, agent, api_provider, model, status, next_run_at, revision, history_pruned, created_at, updated_at)
      VALUES
        ('t1', '題名', '指示', '{"kind":"daily","time":"09:00"}', 'conversation', 'c1', NULL, 'claude', 'default', 'opus', 'active', 1000, 1, 0, 10, 10),
        ('t2', '題名', '指示', '{"kind":"daily","time":"09:00"}', 'conversation', 'missing', NULL, NULL, NULL, NULL, 'active', 1000, 1, 0, 10, 10),
        ('t3', '題名', '指示', '{"kind":"daily","time":"09:00"}', 'new_once', NULL, 'p', 'claude', 'default', 'opus', 'active', 1000, 1, 0, 10, 10)
    `);
    applyMigrations(sqlite, migrations)._unsafeUnwrap();
    expect(
      sqlite
        .prepare(
          "SELECT id, target_kind, target_project_id, target_conversation_id, agent, api_provider, model FROM scheduled_tasks ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "t1",
        target_kind: "new_once",
        target_project_id: "p",
        target_conversation_id: null,
        agent: null,
        api_provider: null,
        model: null,
      },
      {
        id: "t2",
        target_kind: "new_once",
        target_project_id: null,
        target_conversation_id: null,
        agent: null,
        api_provider: null,
        model: null,
      },
      {
        id: "t3",
        target_kind: "new_once",
        target_project_id: "p",
        target_conversation_id: null,
        agent: "claude",
        api_provider: "default",
        model: "opus",
      },
    ]);
  } finally {
    opened.close();
    removeTempHome(home);
  }
});
