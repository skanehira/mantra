import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).trim();
}

export function seedMergeApprovalConversation(
  home: string,
  options: {
    projectId: string;
    projectName: string;
    conversationId: string;
    title: string;
    issues?: number[];
  },
) {
  const root = realpathSync(home);
  const projectPath = join(root, `${options.projectId}-repo`);
  rmSync(projectPath, { recursive: true, force: true });
  mkdirSync(join(projectPath, ".git", "info"), { recursive: true });
  git(projectPath, "init", "-q", "-b", "main");
  git(projectPath, "config", "user.name", "E2E");
  git(projectPath, "config", "user.email", "e2e@example.invalid");
  writeFileSync(join(projectPath, ".git", "info", "exclude"), ".claude/worktrees/\n");
  writeFileSync(join(projectPath, "app.txt"), "最初の内容\n");
  git(projectPath, "add", "app.txt");
  git(
    projectPath,
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-qm",
    "最初のコミット",
  );
  const worktreePath = join(projectPath, ".claude", "worktrees", "chat-merge");
  mkdirSync(join(projectPath, ".claude", "worktrees"), { recursive: true });
  git(
    projectPath,
    "worktree",
    "add",
    "-q",
    "-b",
    "feature/merge-e2e",
    worktreePath,
    "refs/heads/main",
  );
  writeFileSync(join(worktreePath, "app.txt"), "文字コードの判定を直した内容\n");
  git(worktreePath, "add", "app.txt");
  git(
    worktreePath,
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-qm",
    "注文 CSV の文字化けを直す",
  );
  const head = git(worktreePath, "rev-parse", "HEAD");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  const at = Date.now() - 180_000;
  try {
    db.prepare("INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").run(
      "01J0000000000000000000000W",
      "仕事",
      0,
    );
    db.prepare(
      "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, 'main', ?)",
    ).run(options.projectId, options.projectName, projectPath, "01J0000000000000000000000W");
    db.prepare(
      "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES (?, ?, ?, 'feature/merge-e2e', 'user')",
    ).run(`${options.conversationId}-wt`, options.projectId, worktreePath);
    db.prepare(
      `INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, stage, stage_changed_at, worktree_id, last_seq, last_read_seq, last_activity_at)
       VALUES (?, ?, 'chat', ?, ?, 'idle', 'merge_approval', ?, ?, 1, 0, ?)`,
    ).run(
      options.conversationId,
      options.projectId,
      worktreePath,
      options.title,
      at,
      `${options.conversationId}-wt`,
      at,
    );
    db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    ).run(
      options.conversationId,
      JSON.stringify({
        text: "文字コードの判定を直しました。証跡を並べたので、マージを承認してください。",
        parent_tool_use_id: null,
      }),
      at,
    );
    db.prepare(
      `INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, "commit", issues, created_at)
       VALUES (?, ?, 'feature/merge-e2e', ?, ?, ?)`,
    ).run(
      options.conversationId,
      `${options.conversationId}-wt`,
      head,
      JSON.stringify(options.issues ?? []),
      at,
    );
    db.prepare(
      "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, 1, 'merge_approval', 'report', ?)",
    ).run(options.conversationId, at);
  } finally {
    db.close();
  }
  return { projectPath, worktreePath, head };
}

export function cleanupMergeApprovalConversation(
  home: string,
  projectId: string,
  conversationId: string,
) {
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  try {
    db.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId);
    db.prepare("DELETE FROM worktrees WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  } finally {
    db.close();
  }
}
