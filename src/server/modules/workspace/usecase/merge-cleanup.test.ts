import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import {
  mergeCleanupFixture,
  startupMergeCleanupFixture,
  type MergeCleanupFixture,
} from "../../../../test/merge-cleanup-fixture";

let f: MergeCleanupFixture;
beforeEach(() => {
  f = mergeCleanupFixture();
});
afterEach(() => {
  f.close();
});

describe("マージが済んだときの片付け", () => {
  it("依頼の行があれば worktree とアプリが作ったブランチを消し、依頼を空にして移した会話を知らせる", async () => {
    const head = f.fake.commit(f.worktreePath, "変更", { "a.txt": "a\n" });
    f.conversation("c");
    f.approval("c", { commit: head });

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      removed: f.database.sqlite
        .prepare("SELECT removed_at AS at FROM worktrees WHERE id = 'w'")
        .get(),
      row: f.row("c"),
      request: f.requestAt("c"),
      changed: f.changed,
      inbox: f.inboxChanges,
    }).toEqual({
      worktrees: [f.projectPath],
      branches: ["main"],
      removed: { at: 12_345 },
      row: { cwd: f.projectPath, worktree_id: null, removed_worktree_id: "w", stage: "done" },
      request: null,
      changed: [{ projectId: "p", conversationIds: ["c"] }],
      inbox: [["p"]],
    });
  });

  it("設計完了の工程で開いている会話とそのスレッドは共有に数えず、worktree を消す", async () => {
    f.conversation("c");
    f.conversation("design", { stage: "design_completed" });
    f.conversation("thread", { kind: "thread", parentId: "design", stage: null });
    f.approval("c");

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      c: f.row("c"),
      design: f.row("design"),
      thread: f.row("thread"),
      request: f.requestAt("c"),
    }).toEqual({
      worktrees: [f.projectPath],
      branches: ["main"],
      c: { cwd: f.projectPath, worktree_id: null, removed_worktree_id: "w", stage: "done" },
      design: {
        cwd: f.projectPath,
        worktree_id: null,
        removed_worktree_id: "w",
        stage: "design_completed",
      },
      thread: { cwd: f.projectPath, worktree_id: null, removed_worktree_id: "w", stage: null },
      request: null,
    });
  });

  it("閉じていないほかの会話が同じ worktree を使っていれば、worktree を残して依頼を空にする", async () => {
    f.conversation("c");
    f.conversation("other", { stage: "implement" });
    f.approval("c");

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      request: f.requestAt("c"),
      changed: f.changed,
      logs: f.logs.map(({ conversationId, message }) => ({ conversationId, message })),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      branches: ["chat-1", "main"],
      request: null,
      changed: [],
      logs: [
        {
          conversationId: "c",
          message: "マージが済んだときの片付けで worktree を残しました: ほかの会話が使っています",
        },
      ],
    });
  });

  it("生きている裏のタスクがある会話がいれば、worktree を残して依頼を空にする", async () => {
    f.conversation("c", {
      backgroundWait: JSON.stringify({
        tasks: [{ kind: "command", alive: true, started_at: 1, last_activity_at: null }],
      }),
    });
    f.approval("c");

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
      logs: f.logs.map(({ message }) => message),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      request: null,
      logs: [
        "マージが済んだときの片付けで worktree を残しました: 裏の作業が動いているため消していません",
      ],
    });
  });

  it("worktree に未コミットの変更があれば、worktree を残して依頼を空にする", async () => {
    f.fake.edit(f.worktreePath, "a.ts");
    f.conversation("c");
    f.approval("c");

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
      logs: f.logs.map(({ message }) => message),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      request: null,
      logs: [
        "マージが済んだときの片付けで worktree を残しました: 未コミットの変更があるため消していません (a.ts)",
      ],
    });
  });

  it.each([
    { label: "会話が取り下げになっている", patch: { stage: "withdrawn" } },
    { label: "工程が完了でない", patch: { stage: "implement" } },
    { label: "会話の worktree_id が承認の行と違う", patch: { worktreeId: "other" } },
  ])("$label ときは、何もせずに依頼を空にする", async ({ patch }) => {
    f.conversation("c", patch);
    f.approval("c");

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      request: f.requestAt("c"),
      changed: f.changed,
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      branches: ["chat-1", "main"],
      request: null,
      changed: [],
    });
  });

  it("承認の行に merged_at が無いときは、何もせずに依頼を空にする", async () => {
    f.conversation("c");
    f.approval("c", { mergedAt: null });

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      request: null,
    });
  });

  it("worktree の記録に removed_at が入っていれば、何もせずに依頼を空にする", async () => {
    f.conversation("c");
    f.approval("c");
    f.database.sqlite.prepare("UPDATE worktrees SET removed_at = 100 WHERE id = 'w'").run();

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      request: null,
    });
  });

  it("排他を取れないときは unknown として依頼を残し、30 秒後に試し直して消す", async () => {
    f.conversation("c");
    f.approval("c");
    const lease = createWorktreeActivity(f.database.directories.state)
      .acquire(["w"])
      ._unsafeUnwrap();

    const pending = f.cleanup.processPending();
    await f.clock.advance(5_000);
    await pending;
    const afterTimeout = {
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
      logs: f.logs.map(({ message }) => message),
    };
    lease.release();
    await f.clock.advance(30_000);

    expect({
      afterTimeout,
      afterRetry: {
        worktrees: f.fake.worktreePaths(f.projectPath),
        branches: f.fake.branches(f.projectPath),
        request: f.requestAt("c"),
        logs: f.logs.map(({ message }) => message),
      },
    }).toEqual({
      afterTimeout: {
        worktrees: [f.projectPath, f.worktreePath],
        request: 600,
        logs: [
          "マージが済んだときの片付けで worktree を消せるか確かめられませんでした: worktree の排他を取れませんでした。",
        ],
      },
      afterRetry: {
        worktrees: [f.projectPath],
        branches: ["main"],
        request: null,
        logs: [
          "マージが済んだときの片付けで worktree を消せるか確かめられませんでした: worktree の排他を取れませんでした。",
          "マージが済んだときの片付けで worktree を消しました。",
        ],
      },
    });
  });

  it("起動したときに、片付けの依頼が残っていれば worktree とブランチを消す", async () => {
    const startup = startupMergeCleanupFixture();
    try {
      const started = await startup.start();
      expect(started.isOk()).toBe(true);
      await startup.waitForCleanup();
      expect(startup.result()).toEqual({
        worktrees: [startup.projectPath],
        branches: ["main"],
        request: null,
        stage: "done",
      });
    } finally {
      startup.close();
    }
  });

  it("CLI の履歴から会話を引き継いで保護を付けた worktree は残し、依頼を空にする", async () => {
    f.conversation("c");
    f.approval("c");
    f.database.sqlite
      .prepare("UPDATE worktrees SET keep_after_conversation = 1 WHERE id = 'w'")
      .run();

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      request: f.requestAt("c"),
      logs: f.logs.map(({ message }) => message),
    }).toEqual({
      worktrees: [f.projectPath, f.worktreePath],
      branches: ["chat-1", "main"],
      request: null,
      logs: [
        "マージが済んだときの片付けで worktree を残しました: CLI の履歴から引き継いだ worktree です",
      ],
    });
  });

  it("処理の前に読んだ依頼の時刻と変わっていれば、依頼を空にしない", async () => {
    f.conversation("c");
    f.approval("c");
    f.fake.after("list", () => {
      f.database.sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET cleanup_requested_at = 700 WHERE conversation_id = 'c'",
        )
        .run();
    });

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      request: f.requestAt("c"),
    }).toEqual({
      worktrees: [f.projectPath],
      request: 700,
    });
  });

  it("worktree を消したあとにブランチを残したときは、画面に出さずにログに理由を残す", async () => {
    const head = f.fake.commit(f.worktreePath, "未マージの作業", { "work.ts": "work\n" });
    f.fake.branch(f.projectPath, "other", f.fake.branchHead(f.projectPath, "main")!);
    f.fake.checkout(f.worktreePath, { branch: "other" });
    f.conversation("c");
    f.approval("c", { commit: f.fake.branchHead(f.projectPath, "main")! });

    await f.cleanup.processPending();

    expect({
      worktrees: f.fake.worktreePaths(f.projectPath),
      branches: f.fake.branches(f.projectPath),
      head: f.fake.branchHead(f.projectPath, "chat-1"),
      request: f.requestAt("c"),
      logs: f.logs.map(({ message }) => message),
    }).toEqual({
      worktrees: [f.projectPath],
      branches: ["chat-1", "main", "other"],
      head,
      request: null,
      logs: [
        "マージが済んだときの片付けでブランチ chat-1 は残しました: マージされていない変更があるため残しました",
        "マージが済んだときの片付けで worktree を消しました。",
      ],
    });
  });
});
