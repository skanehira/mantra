import { join } from "node:path";
import { expect } from "vite-plus/test";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { directoriesIn } from "./directories";
import { ManualClock } from "./manual-clock";
import { FakeGit } from "./fake-git";
import { getDatabase, getRunnerLink, initializeRuntime } from "../server/runtime";
import { createWorktreeDependencies } from "../server/modules/workspace/adapter/worktree-dependencies";
import { createMergeCleanup } from "../server/modules/workspace/usecase/merge-cleanup";

export function mergeCleanupFixture() {
  const home = createTempHome();
  const projectPath = join(home, "project");
  const worktreePath = join(projectPath, ".claude", "worktrees", "chat-1");
  const fake = new FakeGit();
  fake.init(projectPath, { message: "Initial" });
  fake.addWorktree(projectPath, worktreePath, { branch: "chat-1", start: "refs/heads/main" });
  const database = openMigratedDatabase(home);
  database.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','project',?,'main','w')",
    )
    .run(projectPath);
  database.sqlite
    .prepare(
      "INSERT INTO worktrees (id,project_id,path,branch,branch_created,origin) VALUES ('w','p',?,'chat-1',1,'user')",
    )
    .run(worktreePath);
  const clock = new ManualClock(0);
  const inboxChanges: string[][] = [];
  const logs: { conversationId: string; message: string }[] = [];
  const changed: { projectId: string; conversationIds: string[] }[] = [];
  const worktrees = createWorktreeDependencies(() => database, {
    git: fake.worktreePort(),
    now: () => 12_345,
    id: () => "new-worktree",
    inboxChanged: (projectIds) => inboxChanges.push(projectIds),
    log: (message) => logs.push({ conversationId: "", message }),
  });
  const cleanup = createMergeCleanup({
    worktrees,
    serial: (_id, run) => run(),
    now: clock.now,
    setTimeout: clock.setTimeout,
    log: (conversationId, message) => logs.push({ conversationId, message }),
    changed: (projectId, conversationIds) => changed.push({ projectId, conversationIds }),
  });
  function conversation(
    id: string,
    values: {
      stage?: string | null;
      closedAt?: number | null;
      cwd?: string;
      worktreeId?: string | null;
      parentId?: string | null;
      kind?: "chat" | "thread";
      runState?: string;
      backgroundWait?: string | null;
    } = {},
  ) {
    database.sqlite
      .prepare(
        `INSERT INTO conversations
           (id,project_id,kind,parent_conversation_id,title,cwd,worktree_id,run_state,stage,closed_at,background_wait,last_seq,last_read_seq,last_activity_at)
         VALUES (?, 'p', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1000)`,
      )
      .run(
        id,
        values.kind ?? "chat",
        values.parentId ?? null,
        `会話 ${id}`,
        values.cwd ?? worktreePath,
        values.worktreeId === undefined ? "w" : values.worktreeId,
        values.runState ?? "idle",
        values.stage === undefined ? "done" : values.stage,
        values.closedAt ?? null,
        values.backgroundWait ?? null,
      );
  }
  function approval(
    conversationId: string,
    values: {
      worktreeId?: string;
      branch?: string;
      commit?: string;
      mergedAt?: number | null;
      cleanupRequestedAt?: number | null;
    } = {},
  ) {
    database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals
           (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at,cleanup_requested_at)
         VALUES (?, ?, ?, ?, '[]', 100, ?, ?)`,
      )
      .run(
        conversationId,
        values.worktreeId ?? "w",
        values.branch ?? "chat-1",
        values.commit ?? fake.branchHead(projectPath, "chat-1")!,
        values.mergedAt === undefined ? 500 : values.mergedAt,
        values.cleanupRequestedAt === undefined ? 600 : values.cleanupRequestedAt,
      );
  }
  const requestAt = (id: string) =>
    (
      database.sqlite
        .prepare(
          "SELECT cleanup_requested_at AS at FROM conversation_merge_approvals WHERE conversation_id = ?",
        )
        .get(id) as { at: number | null } | undefined
    )?.at ?? null;
  const row = (id: string) =>
    database.sqlite
      .prepare(
        "SELECT cwd, worktree_id, removed_worktree_id, stage FROM conversations WHERE id = ?",
      )
      .get(id) as {
      cwd: string;
      worktree_id: string | null;
      removed_worktree_id: string | null;
      stage: string | null;
    };
  return {
    home,
    projectPath,
    worktreePath,
    fake,
    database,
    clock,
    cleanup,
    worktrees,
    inboxChanges,
    logs,
    changed,
    conversation,
    approval,
    requestAt,
    row,
    close() {
      database.close();
      removeTempHome(home);
    },
  };
}

export type MergeCleanupFixture = ReturnType<typeof mergeCleanupFixture>;

export function startupMergeCleanupFixture() {
  const home = createTempHome();
  const projectPath = join(home, "project");
  const worktreePath = join(projectPath, ".claude", "worktrees", "chat-1");
  const fake = new FakeGit();
  fake.init(projectPath, { message: "Initial" });
  fake.addWorktree(projectPath, worktreePath, { branch: "chat-1", start: "refs/heads/main" });
  const prepared = openMigratedDatabase(home);
  prepared.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  prepared.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','project',?,'main','w')",
    )
    .run(projectPath);
  prepared.sqlite
    .prepare(
      "INSERT INTO worktrees (id,project_id,path,branch,branch_created,origin) VALUES ('w','p',?,'chat-1',1,'user')",
    )
    .run(worktreePath);
  prepared.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,title,cwd,worktree_id,run_state,stage) VALUES ('c','p','chat','会話',?,'w','idle','done')",
    )
    .run(worktreePath);
  prepared.sqlite
    .prepare(
      `INSERT INTO conversation_merge_approvals
         (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at,cleanup_requested_at)
       VALUES ('c','w','chat-1',?, '[]', 100, 500, 600)`,
    )
    .run(fake.branchHead(projectPath, "chat-1")!);
  prepared.close();
  return {
    projectPath,
    worktreePath,
    async start() {
      return initializeRuntime(
        { directories: directoriesIn(home) },
        { socket: join(home, "runner.sock"), log: () => {}, worktreeGit: fake.worktreePort() },
      );
    },
    async waitForCleanup() {
      await expect
        .poll(
          () =>
            (
              getDatabase()
                .sqlite.prepare("SELECT worktree_id AS worktreeId FROM conversations WHERE id='c'")
                .get() as { worktreeId: string | null }
            ).worktreeId,
        )
        .toBeNull();
    },
    result() {
      const { sqlite } = getDatabase();
      return {
        worktrees: fake.worktreePaths(projectPath),
        branches: fake.branches(projectPath),
        request: (
          sqlite
            .prepare(
              "SELECT cleanup_requested_at AS at FROM conversation_merge_approvals WHERE conversation_id='c'",
            )
            .get() as { at: number | null }
        ).at,
        stage: (
          sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get() as {
            stage: string;
          }
        ).stage,
      };
    },
    close() {
      try {
        getRunnerLink().stop();
      } catch {}
      try {
        getDatabase().close();
      } catch {}
      removeTempHome(home);
    },
  };
}
