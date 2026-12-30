import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { err, ok } from "neverthrow";
import { startRunnerApp } from "../../../app";
import { createApp } from "../../../../server/app";
import { WsHub } from "../../../../server/ws-hub";
import { incomingWith } from "../../../../server/modules/identity/test-support";
import { createInboxRepository } from "../../../../server/modules/inbox/adapter/inbox-repository";
import { createConversationDependencies } from "../../../../server/modules/conversation/adapter/dependencies";
import { RunnerLink } from "../../../../server/runner-link";
import { inboxResponseSchema } from "../../../../shared/inbox/schema";
import type { ConversationSnapshot } from "../../../../shared/conversation/api";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { testEnvironment } from "../../../../test/directories";
import { ScriptedAgent } from "./scripted-agent";
import { createMergeGit } from "./merge-git";
import { createMergeApprovalStore } from "./merge-approval-store";
import { createMergeApproval } from "../usecase/merge-approval";
import type { ConversationRuntime } from "../usecase/runtime";
import type { GhIssues, MergeGit } from "../../../../shared/conversation/merge-approval";
import { createGitCli } from "../../../../shared/workspace/git-cli";
import { createRunnerGitPorts } from "../../../git-ports";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const scheduleInput = {
  type: "user_message" as const,
  payload: {
    text: "定期タスク「デプロイの確認」(id: task-1) から届いた指示です。次の指示を実行してください。\n\n状態を確認してください。",
    images: [],
    origin: "schedule" as const,
    schedule: { task_id: "task-1", title: "デプロイの確認", occurrence_at: 1000 },
  },
};

function directMerge(
  f: Awaited<ReturnType<typeof setup>>,
  options: {
    git?: (real: MergeGit) => MergeGit;
    gh?: GhIssues;
    now?: () => number;
    parts?: (id: string, parts: string[]) => void;
  } = {},
) {
  const real = createMergeGit(createGitCli());
  const store = createMergeApprovalStore(f.database.sqlite);
  const runtime = {
    partsChanged: (id: string, parts: string[]) => options.parts?.(id, parts),
    conversationCompleted: () => {},
    sendApplicationMessage: async () => ok({ result: "delivered" } as never),
    notifyChildMerged: async () => {},
  } as unknown as ConversationRuntime;
  return createMergeApproval({
    runtime,
    store,
    git: options.git ? options.git(real) : real,
    ghIssues: options.gh ?? {
      close: async (numbers) => ({ closed: [...numbers], failed: [] }),
    },
    now: options.now ?? (() => 5000),
    log: () => {},
  });
}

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

function commit(cwd: string, message: string, files: Record<string, string>): string {
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(cwd, name), contents);
  git(cwd, "add", ".");
  git(
    cwd,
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
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
}

async function setup(
  options: {
    issues?: number[];
    baseFiles?: Record<string, string>;
    files?: Record<string, string>;
    mainChange?: Record<string, string>;
    extraBranchCommits?: { message: string; files: Record<string, string> }[];
    agentRules?: unknown[];
    origin?: boolean;
    beforeRunner?: (context: {
      database: ReturnType<typeof openMigratedDatabase>;
      head: string;
      worktreePath: string;
      projectPath: string;
    }) => void;
    wrapMergeGit?: (git: MergeGit) => MergeGit;
  } = {},
) {
  const home = realpathSync(createTempHome());
  const projectPath = join(home, "project");
  mkdirSync(projectPath, { recursive: true });
  git(projectPath, "init", "-q", "-b", "main");
  git(projectPath, "config", "user.name", "E2E");
  git(projectPath, "config", "user.email", "e2e@example.invalid");
  mkdirSync(join(projectPath, ".git", "info"), { recursive: true });
  writeFileSync(join(projectPath, ".git", "info", "exclude"), ".claude/worktrees/\n");
  const base = commit(projectPath, "最初のコミット", {
    "app.txt": "最初の内容\n",
    "other.txt": "そのまま\n",
    ...options.baseFiles,
  });
  let originPath: string | null = null;
  if (options.origin) {
    originPath = join(home, "origin.git");
    git(home, "init", "-q", "--bare", "-b", "main", originPath);
    git(projectPath, "remote", "add", "origin", originPath);
    git(projectPath, "push", "-q", "origin", "main");
  }
  const advanceOrigin = (files: Record<string, string>, message = "origin の変更") => {
    if (!originPath) throw new Error("origin がありません");
    const other = join(home, "other-clone");
    if (!existsSync(other)) git(home, "clone", "-q", originPath, other);
    else {
      git(other, "fetch", "-q", "origin");
      git(other, "reset", "--hard", "origin/main");
    }
    const advanced = commit(other, message, files);
    git(other, "push", "-q", "origin", "main");
    return advanced;
  };
  const worktreePath = join(projectPath, ".claude", "worktrees", "chat-test");
  mkdirSync(join(projectPath, ".claude", "worktrees"), { recursive: true });
  git(projectPath, "worktree", "add", "-q", "-b", "feature/x", worktreePath, "refs/heads/main");
  let head = commit(worktreePath, "最初の変更", options.files ?? { "app.txt": "変更した内容\n" });
  for (const extra of options.extraBranchCommits ?? []) {
    head = commit(worktreePath, extra.message, extra.files);
  }
  if (options.mainChange) commit(projectPath, "main の変更", options.mainChange);
  const ghPath = join(home, "gh.json");
  writeFileSync(
    ghPath,
    JSON.stringify({
      responses: [
        { match: "^issue close 12$", stdout: "", stderr: "", exit_code: 0 },
        { match: "^issue close 13$", stdout: "", stderr: "not found", exit_code: 1 },
      ],
      fallback: { stdout: "", stderr: "unexpected gh call", exit_code: 1 },
    }),
  );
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
      "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt1','p',?,'feature/x','user')",
    )
    .run(worktreePath);
  const conversation = (
    id: string,
    values: {
      stage?: string | null;
      stageChangedAt?: number | null;
      runState?: string;
      closedAt?: number | null;
      cwd?: string;
      worktreeId?: string | null;
      title?: string;
      projectId?: string;
    } = {},
  ) => {
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,closed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES (?, ?, 'chat', ?, ?, ?, ?, ?, ?, ?, 0, 0, 1000)",
      )
      .run(
        id,
        values.projectId ?? "p",
        values.cwd ?? worktreePath,
        values.title ?? "注文 CSV を直す",
        values.runState ?? "idle",
        values.stage === undefined ? "implement" : values.stage,
        values.stageChangedAt === undefined ? 100 : values.stageChangedAt,
        values.closedAt ?? null,
        values.worktreeId === undefined ? "wt1" : values.worktreeId,
      );
  };
  const approval = (conversationId: string, issues: number[] = options.issues ?? []) => {
    database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at) VALUES (?,?,?,?,?,100)`,
      )
      .run(conversationId, "wt1", "feature/x", head, JSON.stringify(issues));
  };
  options.beforeRunner?.({ database, head, worktreePath, projectPath });
  const agent = new ScriptedAgent({
    rules: [
      {
        match: "コンフリクトを解いてください",
        steps: [{ text: "コンフリクトを解きます。" }, { end: "success" }],
      },
      {
        match: "の実装がマージされて完了しました",
        steps: [{ text: "了解しました。" }, { end: "success" }],
      },
      {
        match: "^直して$",
        steps: [{ text: "直します。" }, { end: "success" }],
      },
      ...((options.agentRules as never[]) ?? []),
    ],
    fallback: [{ hold: true }],
  });
  const realMergeGit = createMergeGit(createGitCli());
  const mergeGit = options.wrapMergeGit ? options.wrapMergeGit(realMergeGit) : realMergeGit;
  const runner = await startRunnerApp({
    database,
    environment: testEnvironment(home, { MANTRA_GH: ghPath }),
    agent,
    log: () => {},
    git: () => ({ ...createRunnerGitPorts(), merge: mergeGit }),
  });
  cleanups.push(async () => {
    await runner.shutdown();
    database.close();
    removeTempHome(home);
  });
  const app = createApp({
    build: "test",
    inbox: {
      repository: createInboxRepository(() => database.db),
      resetTime: () => "12:34",
    },
    conversations: createConversationDependencies({
      sqlite: database.sqlite,
      runner: { call: async () => ok({ status: 200, body: {} }) },
      id: () => "01J00000000000000000000001",
      now: () => 1000,
      changed: () => {},
      reopened: () => {},
    }),
  });
  const tool = runner.runtime.tools
    .all("chat")
    .find((entry) => entry.name === "report_conversation_stage")!;
  const report = (id: string, input: Record<string, unknown>) =>
    tool.handler(input, { conversationId: id, projectId: "p" });
  const card = async (column: string, id: string) => {
    const board = inboxResponseSchema.parse(
      await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 5000))).json(),
    );
    return (
      board.columns.find((entry) => entry.name === column)?.cards.find((c) => c.id === id) ?? null
    );
  };
  const snapshot = async (id: string) => {
    const response = await app.request(
      `/api/conversations/${id}`,
      {},
      incomingWith("127.0.0.1", 5000),
    );
    return { status: response.status, body: (await response.json()) as ConversationSnapshot };
  };
  const merge = async (id: string) => {
    const result = await runner.mergeApproval.enqueue(id);
    await runner.mergeApproval.idle();
    return result;
  };
  const events = (conversationId: string) =>
    database.sqlite
      .prepare(
        "SELECT seq, stage, trigger, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
      )
      .all(conversationId);
  const messages = (conversationId: string) =>
    database.sqlite
      .prepare(
        "SELECT seq, payload FROM conversation_events WHERE conversation_id = ? AND type = 'user_message' ORDER BY seq",
      )
      .all(conversationId) as { seq: number; payload: string }[];
  return {
    home,
    projectPath,
    originPath,
    advanceOrigin,
    worktreePath,
    base,
    head,
    database,
    runner,
    agent,
    conversation,
    report,
    approval,
    merge,
    app,
    card,
    snapshot,
    events,
    messages,
  };
}

describe("マージ承認とローカルでのマージの結合テスト", () => {
  it("（US-093）AI が merge_approval を知らせると、会話の工程がマージ承認になり、一覧のカードがマージ承認のカラムへ移る", async () => {
    const f = await setup();
    f.conversation("c");
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_changed_at AS changedAt FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ stage: "merge_approval", changedAt: expect.any(Number) });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "merge_approval", trigger: "report", at: expect.any(Number) },
    ]);
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "waiting",
      stageLabel: "マージ承認",
      stageChangedAt: expect.any(Number),
    });
  });

  it("（US-093）AI が merge_approval を issue の番号つきで知らせると、承認の記録にその番号と worktree の HEAD が保存される", async () => {
    const f = await setup();
    f.conversation("c");
    expect(await f.report("c", { stage: "merge_approval", issues: [12, 13] })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare(
          `SELECT worktree_id AS worktreeId, branch, "commit", issues FROM conversation_merge_approvals WHERE conversation_id='c'`,
        )
        .get(),
    ).toEqual({
      worktreeId: "wt1",
      branch: "feature/x",
      commit: f.head,
      issues: JSON.stringify([12, 13]),
    });
  });

  it("（US-093）会話の worktree に未コミットの変更が残っているあいだに AI が merge_approval を知らせると、ツールの失敗が返り、工程は変わらない", async () => {
    const f = await setup();
    f.conversation("c");
    writeFileSync(join(f.worktreePath, "draft.txt"), "書きかけ\n");
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "作業場所に未コミットの変更が 1 件あるので、マージ承認を記録しませんでした (例: draft.txt)。変更をコミットしてから、もう一度 merge_approval を知らせてください。",
      isError: true,
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "implement" },
    );
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("AI がマージ承認から別の工程を知らせると、承認の記録を消す", async () => {
    const f = await setup();
    f.conversation("c");
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 1 });
    expect(await f.report("c", { stage: "implement" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "implement" },
    );
  });

  it("（US-093）merge_approval 以外で issues を指定すると失敗し、PR がある会話でもマージ承認を受け付けない", async () => {
    const f = await setup();
    f.conversation("c");
    expect(await f.report("c", { stage: "implement", issues: [12] })).toEqual({
      text: "issues は merge_approval を知らせるときだけ指定できます。",
      isError: true,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,checks,fetched_at,fetch_error,created_at) VALUES ('c','https://github.com/o/r/pull/1','reported',1,'open',0,'',0,'none',100,'',100)",
      )
      .run();
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "PR がある会話ではマージ承認を使えません。PR を merge するか閉じてから、もう一度お知らせください。",
      isError: true,
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "implement" },
    );
  });

  it.each<[string, unknown]>([
    ["0", [0]],
    ["負の整数", [-1]],
    ["小数", [1.5]],
    ["文字列", ["12"]],
    ["重複", [12, 12]],
  ])(
    "（US-093）merge_approval の issues に %s を渡すと失敗し、承認の記録も工程も変わらない",
    async (_case, issues) => {
      const f = await setup();
      f.conversation("c");
      expect(await f.report("c", { stage: "merge_approval", issues })).toEqual({
        text: "issues は正の整数の配列で、重複なく指定してください。",
        isError: true,
      });
      expect(
        f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get(),
      ).toEqual({ stage: "implement" });
      expect(
        f.database.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
          )
          .get(),
      ).toEqual({ count: 0 });
    },
  );

  it("（US-093）マージ承認の会話で開発者がマージすると、会話のブランチが手元の既定ブランチへ squash merge され、issue が閉じられ、工程が完了になる", async () => {
    const f = await setup({
      extraBranchCommits: [{ message: "次の変更", files: { "other.txt": "変更 2\n" } }],
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const mainHead = git(f.projectPath, "rev-parse", "refs/heads/main");
    const mergeCommit = f.database.sqlite
      .prepare(
        "SELECT merged_at AS mergedAt, merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
      )
      .get() as { mergedAt: number | null; mergeCommit: string | null };
    expect(mergeCommit.mergedAt).toEqual(expect.any(Number));
    expect(mergeCommit.mergeCommit).toBe(mainHead);
    expect(git(f.projectPath, "rev-parse", "refs/heads/main^")).toBe(f.base);
    expect(git(f.projectPath, "show", `${mainHead}:app.txt`)).toBe("変更した内容");
    expect(git(f.projectPath, "show", `${mainHead}:other.txt`)).toBe("変更 2");
    expect(git(f.projectPath, "log", "-1", "--format=%B", mainHead)).toBe("最初の変更\n\n次の変更");
    expect(git(f.projectPath, "status", "--porcelain")).toBe("");
    expect(
      f.database.sqlite
        .prepare(
          "SELECT stage, stage_changed_at AS changedAt, stage_manual AS manual FROM conversations WHERE id='c'",
        )
        .get(),
    ).toEqual({ stage: "done", changedAt: expect.any(Number), manual: 0 });
    const changedAt = (
      f.database.sqlite
        .prepare("SELECT stage_changed_at AS at FROM conversations WHERE id='c'")
        .get() as { at: number }
    ).at;
    expect(
      f.database.sqlite
        .prepare(
          "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ completedAt: changedAt, workDurationMs: null });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "done", trigger: "merge", at: expect.any(Number) },
    ]);
    const ghCalls = (f.runner.gh as unknown as { calls: { args: string[] }[] }).calls.map((call) =>
      call.args.join(" "),
    );
    expect(ghCalls).toEqual(["issue close 12"]);
  });

  it("（US-076）マージで会話が完了になると、作業中のスレッドを止めて完了の合図を出す", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const thread = (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "thread",
        parentConversationId: "c",
        cwd: f.worktreePath,
        worktreeId: "wt1",
        title: "スレッド",
      })
    )._unsafeUnwrap().conversationId;
    expect(
      (
        await f.runner.runtime.send(thread, {
          text: "作業中",
          images: [],
          origin: "developer",
        })
      ).isOk(),
    ).toBe(true);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("working");
    const completed: string[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "conversationCompleted") completed.push(signal.conversationId);
    });
    expect((await f.merge("c"))._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(completed).toEqual(["c"]);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("stopped");
  });

  it("（US-093）マージが済むと片付けの依頼の時刻を記録して知らせを出し、そのあと開発者の入力が届くと工程を応答に戻して依頼を空にする", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const notices: unknown[] = [];
    f.runner.changes.subscribe((notice) => notices.push(notice));

    expect((await f.merge("c"))._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });

    const merged = f.database.sqlite
      .prepare(
        "SELECT merged_at AS mergedAt, cleanup_requested_at AS cleanupRequestedAt FROM conversation_merge_approvals WHERE conversation_id='c'",
      )
      .get() as { mergedAt: number; cleanupRequestedAt: number | null };
    expect(merged.cleanupRequestedAt).toBe(merged.mergedAt);
    expect(notices).toContainEqual({ kind: "merge_completed", conversation_id: "c" });

    const sent = await f.runner.runtime.send("c", {
      text: "直して",
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "reply" },
    );
    expect(
      f.database.sqlite
        .prepare(
          "SELECT cleanup_requested_at AS cleanupRequestedAt FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ cleanupRequestedAt: null });
  });

  it("（US-093）origin があるときは、マージした既定ブランチを origin へ push する", async () => {
    const f = await setup({ origin: true });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const mainHead = git(f.projectPath, "rev-parse", "refs/heads/main");
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(mainHead);
    expect(git(f.originPath!, "show", `${mainHead}:app.txt`)).toBe("変更した内容");
  });

  it("（US-093）origin の既定ブランチが進んでいるときは、取り込んでマージをやり直し、push する", async () => {
    const f = await setup({ origin: true });
    const originCommit = f.advanceOrigin({ "other.txt": "origin の変更\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const mainHead = git(f.projectPath, "rev-parse", "refs/heads/main");
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(mainHead);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergeCommit: mainHead });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main^")).toBe(originCommit);
    expect(git(f.projectPath, "show", `${mainHead}:app.txt`)).toBe("変更した内容");
    expect(git(f.projectPath, "show", `${mainHead}:other.txt`)).toBe("origin の変更");
  });

  it("（US-093）origin の既定ブランチが進んでいて取り込むとコンフリクトするときは、マージを中止し、既定ブランチを origin の先端に進めて実装に戻す", async () => {
    const f = await setup({ origin: true });
    const originCommit = f.advanceOrigin({ "app.txt": "origin の内容\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(originCommit);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(originCommit);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ stage: "implement", manual: 0 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
    await expect
      .poll(() =>
        f.messages("c").map((row) => {
          const payload = JSON.parse(row.payload) as { origin: string; text: string };
          return { origin: payload.origin, text: payload.text };
        }),
      )
      .toEqual([
        {
          origin: "merge_conflict",
          text: "既定ブランチ main へのマージでコンフリクトしたため、マージを中止しました。既定ブランチの変更を取り込み、コンフリクトを解いてください。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直してください。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書いてください。機械的に並べただけで振る舞いやテストを変えておらず、証跡も取り直さないときは、merge_approval を auto_merge: true で知らせてください。開発者の承認を待たずに列の後ろに並べ直して、マージし直します。振る舞いやテストを変えたときや証跡を取り直したときは、auto_merge を付けずに merge_approval を知らせてください。開発者の承認を待ちます。",
        },
      ]);
  });

  it("（US-093）origin と手元の既定ブランチが分かれていて push できないときは、マージを失敗として返し、手元の既定ブランチを戻して承認を残す", async () => {
    const f = await setup({ origin: true });
    const originCommit = f.advanceOrigin({ "other.txt": "origin の変更\n" });
    const localCommit = commit(f.projectPath, "手元だけの変更", { "local.txt": "手元\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "マージできませんでした。既定ブランチ main が origin と分かれているので push できませんでした。手元で状態を確認してください。",
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(localCommit);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(originCommit);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merged_at AS mergedAt, merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergedAt: null, mergeCommit: null });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）origin から既定ブランチを取得できないときは、マージを失敗として返し、手元の既定ブランチを戻す", async () => {
    const f = await setup({ origin: true });
    git(f.projectPath, "remote", "set-url", "origin", join(f.home, "missing.git"));
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError: expect.stringContaining("既定ブランチ main を origin へ push できませんでした"),
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merged_at AS mergedAt, merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergedAt: null, mergeCommit: null });
  });

  it("（US-093）merge_commit が入っていて既定ブランチの先端が merge_commit のときも、origin へ push する", async () => {
    const f = await setup({ origin: true });
    const mergeCommit = commit(f.projectPath, "途中のマージ", { "app.txt": "変更した内容\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare("UPDATE conversation_merge_approvals SET merge_commit=? WHERE conversation_id='c'")
      .run(mergeCommit);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(mergeCommit);
  });

  it("（US-093）依存の定義が変わるマージでは、既定ブランチの作業場所で vp install を流してから origin へ push する", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: {
        "app.txt": "変更した内容\n",
        "package.json": '{"dependencies":{"diff":"^10.0.1"}}\n',
      },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath]);
    expect(git(f.originPath!, "show", "main:package.json")).toBe(
      '{"dependencies":{"diff":"^10.0.1"}}',
    );
  });

  it("（US-093）依存の定義が変わらず node_modules があるマージでは、vp install を流さない", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([]);
  });

  it("（US-093）既定ブランチの作業場所に node_modules が無く package.json があるときは、依存の定義が変わらなくても vp install を流す", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath]);
  });

  it("（US-093）vp install が失敗したときは、既定ブランチを元に戻してマージの失敗として記録する", async () => {
    const installs: string[] = [];
    let failFirst = true;
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: {
        "app.txt": "変更した内容\n",
        "package.json": '{"dependencies":{"diff":"^10.0.1"}}\n',
      },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          if (failFirst) {
            failFirst = false;
            return err("ERR_PNPM_OUTDATED_LOCKFILE");
          }
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath, f.projectPath]);
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_commit AS mergeCommit, merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeCommit: null,
      mergeError:
        "マージできませんでした。既定ブランチ main の依存をそろえられませんでした。ERR_PNPM_OUTDATED_LOCKFILE",
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）vp install が失敗して node_modules が残っても、戻す先では依存の定義が変わらなくても vp install し直す", async () => {
    const installs: string[] = [];
    let failFirst = true;
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          if (failFirst) {
            failFirst = false;
            return err("ERR_PNPM_NETWORK");
          }
          return ok(undefined);
        },
      }),
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath, f.projectPath]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "マージできませんでした。既定ブランチ main の依存をそろえられませんでした。ERR_PNPM_NETWORK",
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
  });

  it("（US-093）pre-push フックが失敗したときは、フックの出力を失敗の文に含めて失敗として記録する", async () => {
    const f = await setup({ origin: true });
    mkdirSync(join(f.projectPath, ".git", "hooks"), { recursive: true });
    const hook = join(f.projectPath, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\necho \"TS2307: Cannot find module 'diff'\" >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "マージできませんでした。既定ブランチ main を origin へ push できませんでした。TS2307: Cannot find module 'diff'",
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(f.base);
  });

  it("（US-093）既定ブランチがプロジェクトのディレクトリ以外の worktree で checkout されているときは、その作業場所で vp install と git push を実行する", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": "{}\n" },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    git(f.projectPath, "checkout", "-q", "-b", "dev");
    const mainWorktree = join(f.projectPath, ".claude", "worktrees", "main-holder");
    mkdirSync(join(f.projectPath, ".claude", "worktrees"), { recursive: true });
    git(f.projectPath, "worktree", "add", "-q", mainWorktree, "main");
    const marker = join(f.home, "hook-cwd.txt");
    mkdirSync(join(f.projectPath, ".git", "hooks"), { recursive: true });
    const hook = join(f.projectPath, ".git", "hooks", "pre-push");
    writeFileSync(hook, `#!/bin/sh\npwd -P > '${marker}'\nexit 1\n`);
    chmodSync(hook, 0o755);
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs[0]).toBe(mainWorktree);
    expect(readFileSync(marker, "utf8").trim()).toBe(mainWorktree);
    expect(git(mainWorktree, "rev-parse", "refs/heads/main")).toBe(f.base);
  });

  it("（US-093）既定ブランチを開く worktree が無いときは、一時的な worktree で vp install と git push を実行して片付ける", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": "{}\n" },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(realpathSync(cwd));
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    git(f.projectPath, "checkout", "-q", "-b", "dev");
    const marker = join(f.home, "hook-cwd.txt");
    mkdirSync(join(f.projectPath, ".git", "hooks"), { recursive: true });
    const hook = join(f.projectPath, ".git", "hooks", "pre-push");
    writeFileSync(hook, `#!/bin/sh\npwd -P > '${marker}'\nexit 1\n`);
    chmodSync(hook, 0o755);
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const hookCwd = readFileSync(marker, "utf8").trim();
    expect(installs).toEqual([hookCwd]);
    expect(hookCwd).not.toBe(f.projectPath);
    expect(existsSync(hookCwd)).toBe(false);
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
  });

  it("（US-093）origin の既定ブランチが進んでいてやり直すときは、直前のマージのコミットと新しいコミットの依存の定義の違いで vp install を流す", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      files: { "app.txt": "変更した内容\n" },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    f.advanceOrigin({
      "other.txt": "origin の変更\n",
      "package.json": '{"dependencies":{"origin":"1.0.0"}}\n',
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath]);
    expect(git(f.originPath!, "show", "main:package.json")).toBe(
      '{"dependencies":{"origin":"1.0.0"}}',
    );
    expect(git(f.originPath!, "show", "main:app.txt")).toBe("変更した内容");
  });

  it("（US-093）merge_commit から再開するときは、その親と merge_commit の依存の定義の違いで vp install を流す", async () => {
    const installs: string[] = [];
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          mkdirSync(join(cwd, "node_modules"), { recursive: true });
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    const mergeCommit = commit(f.projectPath, "途中のマージ", {
      "app.txt": "変更した内容\n",
      "package.json": '{"dependencies":{"diff":"^10.0.1"}}\n',
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    f.database.sqlite
      .prepare("UPDATE conversation_merge_approvals SET merge_commit=? WHERE conversation_id='c'")
      .run(mergeCommit);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath]);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(mergeCommit);
  });

  it("（US-093）origin の先端へ進めたコンフリクトのあとに依存をそろえられないときは、コンフリクトにせず失敗として記録する", async () => {
    const installs: string[] = [];
    let failFirst = true;
    const f = await setup({
      origin: true,
      baseFiles: { "package.json": '{"dependencies":{}}\n' },
      wrapMergeGit: (real) => ({
        ...real,
        async installDependencies(cwd) {
          installs.push(cwd);
          if (failFirst) {
            failFirst = false;
            return err("ERR_PNPM_NETWORK");
          }
          return ok(undefined);
        },
      }),
    });
    mkdirSync(join(f.projectPath, "node_modules"));
    const originCommit = f.advanceOrigin({
      "app.txt": "origin の内容\n",
      "package.json": '{"dependencies":{"origin":"1.0.0"}}\n',
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(installs).toEqual([f.projectPath, f.projectPath]);
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(git(f.originPath!, "rev-parse", "refs/heads/main")).toBe(originCommit);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "マージできませんでした。既定ブランチ main の依存をそろえられませんでした。ERR_PNPM_NETWORK",
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect(f.messages("c")).toEqual([]);
  });

  it("（US-093）プロジェクトのディレクトリが既定ブランチ以外を checkout していて、既定ブランチを開く worktree が無いときも、一時的な worktree で既定ブランチを進めて片付ける", async () => {
    const f = await setup();
    git(f.projectPath, "checkout", "-q", "-b", "dev");
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const mainHead = git(f.projectPath, "rev-parse", "refs/heads/main");
    expect(git(f.projectPath, "show", `${mainHead}:app.txt`)).toBe("変更した内容");
    expect(git(f.projectPath, "rev-parse", "refs/heads/main^")).toBe(f.base);
    expect(git(f.projectPath, "symbolic-ref", "HEAD")).toBe("refs/heads/dev");
    expect(
      git(f.projectPath, "worktree", "list", "--porcelain")
        .split("\n\n")
        .filter((block) => block.trim() !== ""),
    ).toHaveLength(2);
  });

  it("（US-093）既定ブランチがプロジェクトのディレクトリ以外の worktree で checkout されているときは、その worktree で既定ブランチを進める", async () => {
    const f = await setup();
    git(f.projectPath, "checkout", "-q", "-b", "dev");
    const mainWorktree = join(f.projectPath, ".claude", "worktrees", "main-holder");
    mkdirSync(join(f.projectPath, ".claude", "worktrees"), { recursive: true });
    git(f.projectPath, "worktree", "add", "-q", mainWorktree, "main");
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    const mainHead = git(f.projectPath, "rev-parse", "refs/heads/main");
    expect(git(mainWorktree, "rev-parse", "HEAD")).toBe(mainHead);
    expect(git(mainWorktree, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
    expect(git(mainWorktree, "show", `${mainHead}:app.txt`)).toBe("変更した内容");
    expect(existsSync(mainWorktree)).toBe(true);
  });

  it("（US-093）既定ブランチの作業場所に未コミットの変更があるときは、マージせず main も変更も残す", async () => {
    const f = await setup();
    writeFileSync(join(f.projectPath, "dirty.txt"), "書きかけ\n");
    const mainBefore = git(f.projectPath, "rev-parse", "refs/heads/main");
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "既定ブランチ main に未コミットの変更があるのでマージできません。片付けてから、もう一度押してください。",
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(mainBefore);
    expect(readFileSync(join(f.projectPath, "dirty.txt"), "utf8")).toBe("書きかけ\n");
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it.each(["MERGE_HEAD", "rebase-merge"] as const)(
    "（US-093）既定ブランチが %s の途中のときはマージせず、状態を残す",
    async (marker) => {
      const f = await setup();
      if (marker === "MERGE_HEAD")
        writeFileSync(join(f.projectPath, ".git", "MERGE_HEAD"), `${f.base}\n`);
      else mkdirSync(join(f.projectPath, ".git", "rebase-merge"), { recursive: true });
      const mainBefore = git(f.projectPath, "rev-parse", "refs/heads/main");
      f.conversation("c", { stage: "merge_approval" });
      f.approval("c", [12]);
      const result = await f.merge("c");
      expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
      expect(
        f.database.sqlite
          .prepare(
            "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
          )
          .get(),
      ).toEqual({
        mergeError:
          "既定ブランチ main が merge か rebase の途中なのでマージできません。片付けてから、もう一度押してください。",
      });
      expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(mainBefore);
      expect(existsSync(join(f.projectPath, ".git", marker))).toBe(true);
      expect(
        f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get(),
      ).toEqual({ stage: "merge_approval" });
    },
  );

  it("（US-093）merge_commit が入っていて既定ブランチの先端が merge_commit のときは、そのまま記録する", async () => {
    const f = await setup();
    const mergeCommit = commit(f.projectPath, "途中のマージ", { "app.txt": "変更した内容\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare("UPDATE conversation_merge_approvals SET merge_commit=? WHERE conversation_id='c'")
      .run(mergeCommit);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(mergeCommit);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merged_at AS mergedAt, merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergedAt: expect.any(Number), mergeCommit });
  });

  it("（US-093）merge_commit が入っていて既定ブランチの先端がその親のときは、merge_commit まで進める", async () => {
    const f = await setup();
    const mergeCommit = commit(f.projectPath, "途中のマージ", { "app.txt": "変更した内容\n" });
    git(f.projectPath, "reset", "--hard", f.base);
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare("UPDATE conversation_merge_approvals SET merge_commit=? WHERE conversation_id='c'")
      .run(mergeCommit);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(mergeCommit);
    expect(readFileSync(join(f.projectPath, "app.txt"), "utf8")).toBe("変更した内容\n");
  });

  it("（US-093）merge_commit が入っていて既定ブランチの先端が merge_commit ともその親とも違うときは、失敗して merge_commit を空に戻す", async () => {
    const f = await setup();
    const mergeCommit = commit(f.projectPath, "途中のマージ", { "app.txt": "変更した内容\n" });
    const other = commit(f.projectPath, "別の変更", { "other.txt": "別の内容\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare("UPDATE conversation_merge_approvals SET merge_commit=? WHERE conversation_id='c'")
      .run(mergeCommit);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({
      mergeError:
        "マージできませんでした。既定ブランチの先端がマージのコミットと合いません。状態を確認してください。",
    });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(other);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merged_at AS mergedAt, merge_commit AS mergeCommit FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergedAt: null, mergeCommit: null });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）issue を閉じられなかったときは、マージは完了し、閉じられなかった番号が応答に出る", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12, 13]);
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_failed_issues AS failed FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ failed: "[13]" });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "merged", failedIssues: [13] });
  });

  it("（US-093）マージ承認の会話で既定ブランチとコンフリクトすると、既定ブランチは変わらず、工程が実装に戻り、会話に main を取り込んで解くよう発言が届く", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const mainBefore = git(f.projectPath, "rev-parse", "refs/heads/main");
    const notices: string[][] = [];
    f.runner.changes.subscribe((notice) => {
      if (notice.kind === "conversation_parts" && notice.conversation_id === "c")
        notices.push(notice.parts);
    });
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(notices.filter((parts) => parts.includes("merge"))).toEqual([
      ["stage", "merge"],
      ["merge"],
      ["stage", "merge"],
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT queued_at AS queuedAt, resolving_since AS resolvingSince FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ queuedAt: null, resolvingSince: expect.any(Number) });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(mainBefore);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ stage: "implement", manual: 0 });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "implement", trigger: "merge", at: expect.any(Number) },
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
    await expect
      .poll(() =>
        f.messages("c").map((row) => {
          const payload = JSON.parse(row.payload) as { origin: string; text: string };
          return { origin: payload.origin, text: payload.text };
        }),
      )
      .toEqual([
        {
          origin: "merge_conflict",
          text: "既定ブランチ main へのマージでコンフリクトしたため、マージを中止しました。既定ブランチの変更を取り込み、コンフリクトを解いてください。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直してください。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書いてください。機械的に並べただけで振る舞いやテストを変えておらず、証跡も取り直さないときは、merge_approval を auto_merge: true で知らせてください。開発者の承認を待たずに列の後ろに並べ直して、マージし直します。振る舞いやテストを変えたときや証跡を取り直したときは、auto_merge を付けずに merge_approval を知らせてください。開発者の承認を待ちます。",
        },
      ]);
  });

  it("（US-093）マージ承認の会話に開発者が指摘を送ると、工程が実装に戻り、承認の記録が消える", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const sent = await f.runner.runtime.send("c", {
      text: "直して",
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ stage: "implement", manual: 0 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("（US-103）マージ承認の会話に定期タスクの指示が届くと、工程が実装に戻り、承認と列と自動マージの記録が消える", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES ('c', 1, 'merge_approval', 'report', 100)",
      )
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', 100, NULL, 0)",
      )
      .run();
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_pr_merges
           (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
         VALUES ('c','https://github.com/o/r/pull/42',42,'waiting_ci',0,100,100)`,
      )
      .run();
    f.runner.runtime.record("c", [scheduleInput]);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ stage: "implement", manual: 0 });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "merge_approval", trigger: "report", at: 100 },
      { seq: 2, stage: "implement", trigger: "input", at: expect.any(Number) },
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_pr_merges WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("（US-103）自動マージの記録があり開いている PR があるマージ承認の会話に定期タスクの指示が届いても、工程と自動マージの記録を変えない", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES ('c', 1, 'merge_approval', 'report', 100)",
      )
      .run();
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_pull_requests
           (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at)
         VALUES ('c','https://github.com/o/r/pull/42','reported',42,'open',0,'',0,'mergeable','passed',100,'',100)`,
      )
      .run();
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_pr_merges
           (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
         VALUES ('c','https://github.com/o/r/pull/42',42,'waiting_ci',0,100,100)`,
      )
      .run();
    f.runner.runtime.record("c", [scheduleInput]);
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "merge_approval", trigger: "report", at: 100 },
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 1 });
    expect(
      f.database.sqlite
        .prepare("SELECT state FROM conversation_pr_merges WHERE conversation_id='c'")
        .get(),
    ).toEqual({ state: "waiting_ci" });
  });

  it("（US-093）マージ承認のあとに worktree の HEAD が変わっているか、未コミットの変更があるときは、マージできない", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    const changed = commit(f.worktreePath, "承認のあとの変更", { "other.txt": "変えた\n" });
    expect(changed).not.toBe(f.head);
    const moved = await f.merge("c");
    expect(moved.isErr()).toBe(true);
    expect(moved._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "マージ承認したときと作業場所の状態が変わっています。証跡を取り直して、もう一度マージ承認を知らせてください。",
    });
    git(f.worktreePath, "reset", "--hard", f.head);
    writeFileSync(join(f.worktreePath, "draft.txt"), "書きかけ\n");
    const dirty = await f.merge("c");
    expect(dirty._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "マージ承認したときと作業場所の状態が変わっています。作業場所に未コミットの変更が 1 件あります。証跡を取り直して、もう一度マージ承認を知らせてください。",
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）マージが済むと、元の会話に child_merged の発言が届き、元の会話の工程は変わらない", async () => {
    const f = await setup();
    f.conversation("source", {
      cwd: f.projectPath,
      worktreeId: null,
      stage: "implement",
      title: "元の会話",
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('source','注文 CSV を直す','hash','c',1,100)",
      )
      .run();
    const result = await f.merge("c");
    expect(result._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    await expect
      .poll(() =>
        f.messages("source").map((row) => {
          const payload = JSON.parse(row.payload) as { origin: string; text: string };
          return { origin: payload.origin, text: payload.text };
        }),
      )
      .toEqual([
        {
          origin: "child_merged",
          text: "「注文 CSV を直す」の実装がマージされて完了しました。\nissue #12 を閉じました。",
        },
      ]);
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='source'").get(),
    ).toEqual({ stage: "implement" });
  });

  it("（US-099）元の会話が終了しているか、完了かペンディングの工程か、質問待ちか許可待ちか止まった状態か idle で判断待ちの質問があるなら、child_merged の発言を送らない", async () => {
    const f = await setup();
    const conditions = [
      { id: "closed", values: { stage: "withdrawn", stageChangedAt: 200, stageManual: true } },
      { id: "done", values: { stage: "done", stageChangedAt: 200 } },
      { id: "pending", values: { stage: "pending", stageChangedAt: 200 } },
      { id: "waiting-answer", values: { runState: "waiting_answer" } },
      { id: "waiting-permission", values: { runState: "waiting_permission" } },
      { id: "stopped", values: { runState: "stopped" } },
      { id: "failed", values: { runState: "failed" } },
      { id: "limited", values: { runState: "usage_limited" } },
      { id: "question", values: { runState: "idle" } },
    ] as const;
    for (const [index, condition] of conditions.entries()) {
      f.conversation(condition.id, {
        cwd: f.projectPath,
        worktreeId: null,
        ...condition.values,
      });
      const targetId = `target-${index}`;
      f.conversation(targetId);
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES (?,?,?,?,1,100)",
        )
        .run(condition.id, `依頼 ${index}`, `hash-${index}`, targetId);
      if (condition.id === "question")
        f.database.sqlite
          .prepare(
            "INSERT INTO questions (id,conversation_id,seq,kind,text) VALUES ('q-1','question',1,'choice','どれにしますか?')",
          )
          .run();
      await f.runner.runtime.notifyChildMerged({
        targetId,
        title: "注文 CSV を直す",
        closedIssues: [12],
      });
      expect(f.messages(condition.id), condition.id).toEqual([]);
    }
    f.conversation("working", {
      cwd: f.projectPath,
      worktreeId: null,
      runState: "working",
    });
    f.conversation("working-target");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('working','依頼 working','hash-working','working-target',1,100)",
      )
      .run();
    await f.runner.runtime.notifyChildMerged({
      targetId: "working-target",
      title: "注文 CSV を直す",
      closedIssues: [],
    });
    expect(
      f.database.sqlite
        .prepare("SELECT origin, text FROM queued_instructions WHERE conversation_id='working'")
        .all(),
    ).toEqual([
      {
        origin: "child_merged",
        text: "「注文 CSV を直す」の実装がマージされて完了しました。",
      },
    ]);
  });

  it("（US-093）マージが終わるまで、会話の状態と一覧のカードに開始時刻・段階・閉じている issue の番号が入り、工程が完了でもカードはマージ承認のカラムに残る", async () => {
    const f = await setup({ origin: true });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12, 13]);
    const preparingEntered = deferred();
    const preparingGate = deferred();
    const pushEntered = deferred();
    const pushGate = deferred();
    const closeStarted = [deferred(), deferred()];
    const closeGate = [deferred(), deferred()];
    let mergeTreeCalls = 0;
    let closeIndex = 0;
    const notices: {
      parts: string[];
      phase: string | null;
      issue: number | null;
      startedAt: number | null;
    }[] = [];
    const progress = () =>
      f.database.sqlite
        .prepare(
          "SELECT merge_phase AS phase, merge_issue AS issue, merging_started_at AS startedAt FROM conversation_merge_approvals WHERE conversation_id = 'c'",
        )
        .get() as { phase: string | null; issue: number | null; startedAt: number | null };
    const merge = directMerge(f, {
      now: () => 5000,
      parts: (_id, parts) => notices.push({ parts, ...progress() }),
      git: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          mergeTreeCalls += 1;
          if (mergeTreeCalls === 1) {
            preparingEntered.resolve();
            await preparingGate.promise;
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
        async pushDefaultBranch(projectPath, branch, commit) {
          pushEntered.resolve();
          await pushGate.promise;
          return real.pushDefaultBranch(projectPath, branch, commit);
        },
      }),
      gh: {
        async close(numbers, _cwd, beforeClose) {
          const closed: number[] = [];
          for (const number of numbers) {
            beforeClose?.(number);
            const index = closeIndex++;
            closeStarted[index]!.resolve();
            await closeGate[index]!.promise;
            closed.push(number);
          }
          return { closed, failed: [] };
        },
      },
    });
    const enqueued = merge.enqueue("c");
    await preparingEntered.promise;
    expect((await f.snapshot("c")).body.merge).toEqual({
      state: "merging",
      startedAt: 5000,
      phase: "preparing",
      issue: null,
    });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "working",
      merge: { state: "merging", startedAt: 5000, phase: "preparing", issue: null },
    });

    preparingGate.resolve();
    await pushEntered.promise;
    expect((await f.snapshot("c")).body.merge).toEqual({
      state: "merging",
      startedAt: 5000,
      phase: "pushing",
      issue: null,
    });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "working",
      merge: { state: "merging", startedAt: 5000, phase: "pushing", issue: null },
    });

    pushGate.resolve();
    await closeStarted[0]!.promise;
    expect(
      f.database.sqlite
        .prepare(
          `SELECT stage, merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue
           FROM conversations JOIN conversation_merge_approvals ON conversations.id = conversation_id
           WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      stage: "done",
      mergedAt: 5000,
      mergingStartedAt: 5000,
      mergePhase: "closing_issues",
      mergeIssue: 12,
    });
    expect((await f.snapshot("c")).body.merge).toEqual({
      state: "merging",
      startedAt: 5000,
      phase: "closing_issues",
      issue: 12,
    });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "working",
      merge: { state: "merging", startedAt: 5000, phase: "closing_issues", issue: 12 },
    });
    expect(await f.card("done", "c")).toBeNull();

    closeGate[0]!.resolve();
    await closeStarted[1]!.promise;
    expect((await f.snapshot("c")).body.merge).toEqual({
      state: "merging",
      startedAt: 5000,
      phase: "closing_issues",
      issue: 13,
    });
    closeGate[1]!.resolve();
    expect((await enqueued)._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    await merge.idle();
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue, merge_error AS mergeError
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergedAt: 5000,
      mergingStartedAt: null,
      mergePhase: null,
      mergeIssue: null,
      mergeError: null,
    });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "merged", failedIssues: [] });
    expect(await f.card("done", "c")).toMatchObject({
      sign: "done",
      merge: { state: "merged", failedIssues: [] },
    });
    expect(await f.card("merge", "c")).toBeNull();
    expect(notices).toEqual([
      { parts: ["stage", "merge"], phase: null, issue: null, startedAt: null },
      { parts: ["merge"], phase: "preparing", issue: null, startedAt: 5000 },
      { parts: ["merge"], phase: "pushing", issue: null, startedAt: 5000 },
      { parts: ["stage"], phase: "pushing", issue: null, startedAt: 5000 },
      { parts: ["merge"], phase: "closing_issues", issue: 12, startedAt: 5000 },
      { parts: ["merge"], phase: "closing_issues", issue: 13, startedAt: 5000 },
      { parts: ["merge"], phase: null, issue: null, startedAt: null },
    ]);
  });

  it("（US-093）マージに失敗すると失敗の理由が承認の記録と会話の状態と一覧のカードに残り、もう一度マージすると消えて成功すると片付く", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const failure =
      "既定ブランチ main に未コミットの変更があるのでマージできません。片付けてから、もう一度押してください。";
    writeFileSync(join(f.projectPath, "dirty.txt"), "書きかけ\n");
    const failureNotices: string[][] = [];
    const failed = directMerge(f, { parts: (_id, parts) => failureNotices.push(parts) });
    const failedEnqueued = failed.enqueue("c");
    expect((await failedEnqueued)._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    await failed.idle();
    expect(failureNotices).toEqual([["stage", "merge"], ["merge"], ["merge"]]);
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merging_started_at AS mergingStartedAt, merge_phase AS mergePhase,
                  merge_issue AS mergeIssue, merge_error AS mergeError, merged_at AS mergedAt
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergingStartedAt: null,
      mergePhase: null,
      mergeIssue: null,
      mergeError: failure,
      mergedAt: null,
    });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "failed", error: failure });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "waiting",
      merge: { state: "failed", error: failure },
    });

    rmSync(join(f.projectPath, "dirty.txt"));
    const retryEntered = deferred();
    const retryGate = deferred();
    const retryNotices: string[][] = [];
    const retry = directMerge(f, {
      now: () => 7000,
      parts: (_id, parts) => retryNotices.push(parts),
      git: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          retryEntered.resolve();
          await retryGate.promise;
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    const retryEnqueued = retry.enqueue("c");
    await retryEntered.promise;
    expect((await f.snapshot("c")).body.merge).toEqual({
      state: "merging",
      startedAt: 7000,
      phase: "preparing",
      issue: null,
    });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "working",
      merge: { state: "merging", startedAt: 7000, phase: "preparing", issue: null },
    });
    retryGate.resolve();
    expect((await retryEnqueued)._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    await retry.idle();
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue, merge_error AS mergeError
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergedAt: 7000,
      mergingStartedAt: null,
      mergePhase: null,
      mergeIssue: null,
      mergeError: null,
    });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "merged", failedIssues: [] });
    expect(await f.card("done", "c")).toMatchObject({
      sign: "done",
      merge: { state: "merged", failedIssues: [] },
    });
    expect(retryNotices).toEqual([["stage", "merge"], ["merge"], ["stage"], ["merge"]]);
  });

  it("（US-093）手順 1 の確認に失敗したときも、マージ承認の工程で承認の記録があれば失敗の文を残す", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval", runState: "working" });
    f.approval("c", [12]);
    const message =
      "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。";
    expect((await f.merge("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message,
    });
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merging_started_at AS mergingStartedAt, merge_phase AS mergePhase,
                  merge_issue AS mergeIssue, merge_error AS mergeError
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergingStartedAt: null,
      mergePhase: null,
      mergeIssue: null,
      mergeError: message,
    });
  });

  it("（US-093）マージの途中でランナーが止まると、起動後に失敗の文を残し、もう一度マージできる", async () => {
    const interrupted = "マージの途中でランナーが止まりました。もう一度マージしてください。";
    const f = await setup({
      beforeRunner: ({ database, head, worktreePath }) => {
        const insertConversation = database.sqlite.prepare(
          "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES (?, 'p', 'chat', ?, '注文 CSV を直す', 'idle', ?, 100, 'wt1', 0, 0, 1000)",
        );
        insertConversation.run("c", worktreePath, "merge_approval");
        insertConversation.run("d", worktreePath, "done");
        insertConversation.run("g", worktreePath, "done");
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals
               (conversation_id,worktree_id,branch,"commit",issues,created_at,merging_started_at,merge_phase)
             VALUES ('c','wt1','feature/x',?,'[]',100,3000,'pushing')`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals
               (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at,merging_started_at,merge_phase,merge_issue)
             VALUES ('d','wt1','feature/x',?,'[]',100,2500,4000,'closing_issues',12)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals
               (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at,merging_started_at,merge_phase,merge_issue)
             VALUES ('g','wt1','feature/x',?,'[12,13]',100,2600,4100,'closing_issues',12)`,
          )
          .run(head);
      },
    });
    expect(
      f.database.sqlite
        .prepare(
          `SELECT conversation_id AS id, merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue, merge_error AS mergeError
           FROM conversation_merge_approvals ORDER BY conversation_id`,
        )
        .all(),
    ).toEqual([
      {
        id: "c",
        mergedAt: null,
        mergingStartedAt: null,
        mergePhase: null,
        mergeIssue: null,
        mergeError: interrupted,
      },
      {
        id: "d",
        mergedAt: 2500,
        mergingStartedAt: null,
        mergePhase: null,
        mergeIssue: null,
        mergeError: null,
      },
      {
        id: "g",
        mergedAt: 2600,
        mergingStartedAt: null,
        mergePhase: null,
        mergeIssue: null,
        mergeError: null,
      },
    ]);
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "failed", error: interrupted });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "waiting",
      merge: { state: "failed", error: interrupted },
    });
    expect(await f.card("done", "d")).toMatchObject({
      sign: "done",
      merge: { state: "merged", failedIssues: [] },
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_failed_issues AS failed FROM conversation_merge_approvals WHERE conversation_id='g'",
        )
        .get(),
    ).toEqual({ failed: "[12,13]" });
    expect((await f.snapshot("g")).body.merge).toEqual({
      state: "merged",
      failedIssues: [12, 13],
    });
    expect((await f.merge("c"))._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_error AS mergeError, merging_started_at AS mergingStartedAt FROM conversation_merge_approvals WHERE conversation_id = 'c'",
        )
        .get(),
    ).toEqual({ mergeError: null, mergingStartedAt: null });

    f.conversation("e", { stage: "merge_approval" });
    f.approval("e", []);
    f.database.sqlite
      .prepare(
        "UPDATE conversation_merge_approvals SET merging_started_at = 3000, merge_phase = 'pushing' WHERE conversation_id = 'e'",
      )
      .run();
    f.conversation("f", { stage: "done" });
    f.approval("f", []);
    f.database.sqlite
      .prepare(
        "UPDATE conversation_merge_approvals SET merged_at = 2500, merging_started_at = 4000, merge_phase = 'closing_issues', merge_issue = 12 WHERE conversation_id = 'f'",
      )
      .run();
    const recovered = new Map<string, string[]>();
    f.runner.changes.subscribe((notice) => {
      if (
        notice.kind === "conversation_parts" &&
        (notice.conversation_id === "e" || notice.conversation_id === "f")
      )
        recovered.set(notice.conversation_id, notice.parts);
    });
    f.runner.mergeApproval.recover();
    expect(Object.fromEntries(recovered)).toEqual({ e: ["merge"], f: ["merge"] });
    expect(
      f.database.sqlite
        .prepare(
          `SELECT conversation_id AS id, merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_phase AS mergePhase, merge_issue AS mergeIssue, merge_error AS mergeError
           FROM conversation_merge_approvals WHERE conversation_id IN ('e', 'f') ORDER BY conversation_id`,
        )
        .all(),
    ).toEqual([
      {
        id: "e",
        mergedAt: null,
        mergingStartedAt: null,
        mergePhase: null,
        mergeIssue: null,
        mergeError: interrupted,
      },
      {
        id: "f",
        mergedAt: 2500,
        mergingStartedAt: null,
        mergePhase: null,
        mergeIssue: null,
        mergeError: null,
      },
    ]);
  });

  it("AI が同じ工程の merge_approval を知らせ直すと、進み具合と失敗を消し、工程が変わらなくても merge の知らせを出す", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    f.database.sqlite
      .prepare(
        `UPDATE conversation_merge_approvals
         SET merging_started_at = 3000, merge_phase = 'pushing', merge_error = '前の失敗',
             cleanup_requested_at = 500
         WHERE conversation_id = 'c'`,
      )
      .run();
    const notices: { parts?: string[] }[] = [];
    f.runner.changes.subscribe((notice) => {
      if (notice.kind === "conversation_parts" && notice.conversation_id === "c")
        notices.push({ parts: notice.parts });
    });
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merging_started_at AS mergingStartedAt, merge_phase AS mergePhase,
                  merge_issue AS mergeIssue, merge_error AS mergeError,
                  cleanup_requested_at AS cleanupRequestedAt
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergingStartedAt: null,
      mergePhase: null,
      mergeIssue: null,
      mergeError: null,
      cleanupRequestedAt: null,
    });
    expect(notices).toEqual([{ parts: ["merge"] }]);
    expect((await f.snapshot("c")).body.merge).toBeNull();
  });

  it("（US-093）マージ中に同じ会話のマージの要求が届いたときは 409 で断り、1 回目のマージが失敗しても自動で始まらない", async () => {
    const entered = deferred();
    const gate = deferred();
    let mergeTreeCalls = 0;
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          mergeTreeCalls += 1;
          if (mergeTreeCalls === 1) {
            entered.resolve();
            await gate.promise;
            return err("boom");
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const serial = vi.spyOn(f.runner.runtime, "serial");
    const merge = vi.spyOn(f.runner.mergeApproval, "enqueue");
    const link = new RunnerLink({
      socket: join(f.home, "runner.sock"),
      log: () => {},
      notice: () => {},
      connection: () => {},
    });
    const first = link.call("POST", "/conversations/c/merge", undefined, {
      missingRouteMessage: "missing",
    });
    await entered.promise;
    expect((await first)._unsafeUnwrap()).toEqual({
      status: 200,
      body: { result: "queued", position: 1 },
    });
    const second = await link.call("POST", "/conversations/c/merge", undefined, {
      missingRouteMessage: "missing",
    });
    expect(second._unsafeUnwrap()).toEqual({
      status: 409,
      body: {
        error: { code: "conflict", message: "マージしています。終わるまで待ってください。" },
      },
    });
    expect({ serial: serial.mock.calls.length, merge: merge.mock.calls.length }).toEqual({
      serial: 1,
      merge: 1,
    });
    gate.resolve();
    await f.runner.mergeApproval.idle();
    expect({
      mergeTree: mergeTreeCalls,
      serial: serial.mock.calls.length,
      merge: merge.mock.calls.length,
    }).toEqual({ mergeTree: 1, serial: 1, merge: 1 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merging_started_at AS mergingStartedAt, merge_error AS mergeError FROM conversation_merge_approvals WHERE conversation_id = 'c'",
        )
        .get(),
    ).toEqual({ mergingStartedAt: null, mergeError: "マージできませんでした。boom" });
  });

  it("（US-093）git remote の確認に失敗したときは、既定ブランチを戻し merge_commit を空に戻して失敗を記録する", async () => {
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        hasOrigin: async () => err("boom"),
      }),
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    expect((await f.merge("c"))._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(git(f.projectPath, "rev-parse", "refs/heads/main")).toBe(f.base);
    expect(
      f.database.sqlite
        .prepare(
          `SELECT merge_commit AS mergeCommit, merge_error AS mergeError, merging_started_at AS mergingStartedAt
           FROM conversation_merge_approvals WHERE conversation_id = 'c'`,
        )
        .get(),
    ).toEqual({
      mergeCommit: null,
      mergeError: "マージできませんでした。boom",
      mergingStartedAt: null,
    });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  function addWorktreeConversation(
    f: Awaited<ReturnType<typeof setup>>,
    options: {
      id: string;
      branch?: string;
      files?: Record<string, string>;
      message?: string;
      title?: string;
      stage?: string | null;
      runState?: string;
    },
  ) {
    const branch = options.branch ?? `feature/${options.id}`;
    const path = join(f.projectPath, ".claude", "worktrees", options.id);
    mkdirSync(join(f.projectPath, ".claude", "worktrees"), { recursive: true });
    git(f.projectPath, "worktree", "add", "-q", "-b", branch, path, f.base);
    const head = commit(
      path,
      options.message ?? `merge-${options.id}`,
      options.files ?? { [`${options.id}.txt`]: `${options.id}\n` },
    );
    const worktreeId = `wt-${options.id}`;
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES (?, 'p', ?, ?, 'user')",
      )
      .run(worktreeId, path, branch);
    f.conversation(options.id, {
      cwd: path,
      worktreeId,
      stage: options.stage === undefined ? "merge_approval" : options.stage,
      title: options.title ?? options.id,
      runState: options.runState,
    });
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
         VALUES (?,?,?,?,?,100)`,
      )
      .run(options.id, worktreeId, branch, head, "[]");
    return { path, head, worktreeId, branch };
  }

  function setRunState(f: Awaited<ReturnType<typeof setup>>, id: string, runState: string) {
    f.database.sqlite
      .prepare("UPDATE conversations SET run_state = ? WHERE id = ?")
      .run(runState, id);
  }

  function resolveMainConflict(worktreePath: string, content: string) {
    try {
      git(worktreePath, "merge", "main", "--no-edit");
    } catch {
      writeFileSync(join(worktreePath, "app.txt"), content);
      git(worktreePath, "add", ".");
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
        "コンフリクトを解く",
      );
    }
  }

  it("（US-093）同じプロジェクトの複数の会話が列に並ぶと、並んだ順に 1 件ずつマージされ、並べた位置が状態とカードに入る", async () => {
    const firstEntered = deferred();
    const firstGate = deferred();
    let calls = 0;
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          calls += 1;
          if (calls === 1) {
            firstEntered.resolve();
            await firstGate.promise;
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    addWorktreeConversation(f, { id: "a" });
    addWorktreeConversation(f, { id: "b" });
    addWorktreeConversation(f, { id: "c" });
    const a = await f.runner.mergeApproval.enqueue("a");
    await firstEntered.promise;
    const b = await f.runner.mergeApproval.enqueue("b");
    const c = await f.runner.mergeApproval.enqueue("c");
    expect(a._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(b._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(c._unsafeUnwrap()).toEqual({ result: "queued", position: 2 });
    expect((await f.snapshot("b")).body.merge).toEqual({ state: "queued", position: 1 });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "queued", position: 2 });
    expect(await f.card("merge", "b")).toMatchObject({
      sign: "waiting",
      merge: { state: "queued", position: 1 },
    });
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "waiting",
      merge: { state: "queued", position: 2 },
    });
    firstGate.resolve();
    await f.runner.mergeApproval.idle();
    for (const id of ["a", "b", "c"])
      expect(
        f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = ?").get(id),
      ).toEqual({ stage: "done" });
    expect(
      git(f.projectPath, "log", "--reverse", "--format=%s", "refs/heads/main").split("\n"),
    ).toEqual(["最初のコミット", "merge-a", "merge-b", "merge-c"]);
  });

  it("（US-093）前の会話のマージが失敗しても、次の会話のマージが進む", async () => {
    const gateEntered = deferred();
    const gate = deferred();
    let calls = 0;
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          calls += 1;
          if (calls === 1) {
            gateEntered.resolve();
            await gate.promise;
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    addWorktreeConversation(f, { id: "hold" });
    const failed = addWorktreeConversation(f, { id: "fail" });
    addWorktreeConversation(f, { id: "next" });
    await f.runner.mergeApproval.enqueue("hold");
    await gateEntered.promise;
    await f.runner.mergeApproval.enqueue("fail");
    await f.runner.mergeApproval.enqueue("next");
    commit(failed.path, "承認のあとの変更", { "later.txt": "later\n" });
    gate.resolve();
    await f.runner.mergeApproval.idle();
    expect(
      f.database.sqlite
        .prepare(
          "SELECT stage, merge_error AS mergeError FROM conversations JOIN conversation_merge_approvals ON conversations.id = conversation_id WHERE id = 'fail'",
        )
        .get(),
    ).toEqual({
      stage: "merge_approval",
      mergeError:
        "マージ承認したときと作業場所の状態が変わっています。証跡を取り直して、もう一度マージ承認を知らせてください。",
    });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = 'next'").get(),
    ).toEqual({ stage: "done" });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = 'hold'").get(),
    ).toEqual({ stage: "done" });
  });

  it("（US-093）マージ待ちのあいだに同じ会話のマージの要求が届いたときは、マージ待ちの文で 409 を返す", async () => {
    const gateEntered = deferred();
    const gate = deferred();
    let calls = 0;
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          calls += 1;
          if (calls === 1) {
            gateEntered.resolve();
            await gate.promise;
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    addWorktreeConversation(f, { id: "hold" });
    addWorktreeConversation(f, { id: "waiting" });
    await f.runner.mergeApproval.enqueue("hold");
    await gateEntered.promise;
    await f.runner.mergeApproval.enqueue("waiting");
    const link = new RunnerLink({
      socket: join(f.home, "runner.sock"),
      log: () => {},
      notice: () => {},
      connection: () => {},
    });
    const second = await link.call("POST", "/conversations/waiting/merge", undefined, {
      missingRouteMessage: "missing",
    });
    expect(second._unsafeUnwrap()).toEqual({
      status: 409,
      body: {
        error: { code: "conflict", message: "マージ待ちです。順番が来るまで待ってください。" },
      },
    });
    gate.resolve();
    await f.runner.mergeApproval.idle();
  });

  it("（US-093）マージ待ちの会話が開発者の入力や工程の変更で列から外れると、マージされない", async () => {
    const gateEntered = deferred();
    const gate = deferred();
    let calls = 0;
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          calls += 1;
          if (calls === 1) {
            gateEntered.resolve();
            await gate.promise;
          }
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    addWorktreeConversation(f, { id: "hold" });
    addWorktreeConversation(f, { id: "input" });
    addWorktreeConversation(f, { id: "stage" });
    addWorktreeConversation(f, { id: "status" });
    await f.runner.mergeApproval.enqueue("hold");
    await gateEntered.promise;
    for (const id of ["input", "stage", "status"]) await f.runner.mergeApproval.enqueue(id);
    await f.runner.runtime.send("input", { text: "直して", images: [], origin: "developer" });
    expect(await f.report("stage", { stage: "reply" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    const statusResponse = await f.app.request(
      "/api/conversations/status/status",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "pending" }),
      },
      incomingWith("127.0.0.1", 5000),
    );
    expect(statusResponse.status).toBe(200);
    gate.resolve();
    await f.runner.mergeApproval.idle();
    for (const id of ["input", "stage", "status"])
      expect(
        f.database.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id = ?",
          )
          .get(id),
        id,
      ).toEqual({ count: 0 });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = 'input'").get(),
    ).toEqual({ stage: "implement" });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = 'stage'").get(),
    ).toEqual({ stage: "reply" });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id = 'status'").get(),
    ).toEqual({ stage: "pending" });
  });

  it("（US-093）コンフリクトを解いた AI が auto_merge 付きで merge_approval を知らせると、開発者の操作なしで列の後ろに並べ直してマージされる", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    await f.merge("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT resolving_since AS resolvingSince, auto_merges AS autoMerges FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ resolvingSince: expect.any(Number), autoMerges: 0 });
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "記録しました。自動でマージし直します。",
      isError: false,
    });
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "merged", failedIssues: [] });
    expect(git(f.projectPath, "show", "refs/heads/main:app.txt")).toBe("解いた内容");
  });

  it("（US-093）コンフリクトを解いた AI が auto_merge を付けずに知らせると、列に並ばず開発者の承認を待つ", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", [12]);
    await f.merge("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect((await f.snapshot("c")).body.merge).toBeNull();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
    expect((await f.merge("c"))._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
  });

  it("（US-093）自動でマージし直す回数が 2 回に達したあとは、auto_merge を付けても列に並ばず承認を待つ", async () => {
    const f = await setup();
    f.conversation("c", { stage: "implement" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', NULL, 100, 2)",
      )
      .run();
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "記録しました。自動でマージし直す回数の上限に達したため、開発者の承認を待ちます。",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect((await f.snapshot("c")).body.merge).toBeNull();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）衝突を解いている最中でない会話で auto_merge: true を付けると、ツールの失敗が返り記録されない", async () => {
    const f = await setup();
    f.conversation("c");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "auto_merge は、マージの衝突を解いたあとにだけ指定できます。auto_merge を付けずに merge_approval を知らせ直してください。",
      isError: true,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "implement" },
    );
  });

  it("（US-093）衝突を解いている最中に開発者が入力すると、列の行が消え、あとで auto_merge を付けても自動でマージし直さない", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    await f.merge("c");
    await f.runner.runtime.send("c", { text: "直して", images: [], origin: "developer" });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "auto_merge は、マージの衝突を解いたあとにだけ指定できます。auto_merge を付けずに merge_approval を知らせ直してください。",
      isError: true,
    });
  });

  it("（US-093）衝突を解いている最中に AI が implement を知らせても列の行は残り、ほかの工程を知らせると消える", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    await f.merge("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    expect(await f.report("c", { stage: "implement" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT resolving_since AS resolvingSince FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ resolvingSince: expect.any(Number) });
    expect(await f.report("c", { stage: "reply" })).toEqual({
      text: "記録しました",
      isError: false,
    });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "auto_merge は、マージの衝突を解いたあとにだけ指定できます。auto_merge を付けずに merge_approval を知らせ直してください。",
      isError: true,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("（US-093）開発者がマージを押すと、自動でマージし直した回数が 0 に戻る", async () => {
    const entered = deferred();
    const gate = deferred();
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          entered.resolve();
          await gate.promise;
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', NULL, 100, 2)",
      )
      .run();
    const enqueued = f.runner.mergeApproval.enqueue("c");
    await entered.promise;
    await enqueued;
    expect(
      f.database.sqlite
        .prepare(
          "SELECT auto_merges AS autoMerges FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ autoMerges: 0 });
    gate.resolve();
    await f.runner.mergeApproval.idle();
  });

  it("（US-093）衝突を解いている最中にランナーが止まっても、起動後に auto_merge で知らせ直すと自動でマージし直せる", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    await f.merge("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    f.runner.mergeApproval.recover();
    expect(
      f.database.sqlite
        .prepare(
          "SELECT resolving_since AS resolvingSince FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ resolvingSince: expect.any(Number) });
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "記録しました。自動でマージし直します。",
      isError: false,
    });
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
  });

  it("（US-093）AI が auto_merge 付きで merge_approval を知らせたとき会話が作業中なら、番が終わるまで待ってからマージされる", async () => {
    const f = await setup();
    f.conversation("c", { stage: "implement", runState: "working" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', NULL, 100, 0)",
      )
      .run();
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "記録しました。自動でマージし直します。",
      isError: false,
    });
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
    expect(
      f.database.sqlite
        .prepare(
          "SELECT queued_at AS queuedAt FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ queuedAt: expect.any(Number) });
    setRunState(f, "c", "idle");
    f.runner.mergeApproval.wakeForConversation("c");
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
  });

  it("（US-093）マージ待ちの列に並んだままランナーが止まったときは、起動後に列の処理が続き、会話がマージされる", async () => {
    const f = await setup({
      beforeRunner: ({ database, head, worktreePath }) => {
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('c','p','chat',?,'注文 CSV を直す','idle','merge_approval',100,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
             VALUES ('c','wt1','feature/x',?,'[]',100)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            "INSERT INTO conversation_merge_queue (conversation_id,queued_at,resolving_since,auto_merges) VALUES ('c',100,NULL,0)",
          )
          .run();
      },
    });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("（US-093）マージがコンフリクトしたときは、列の次の会話のマージが先に進む", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    addWorktreeConversation(f, {
      id: "conflict",
      files: { "app.txt": "ブランチの内容\n" },
    });
    addWorktreeConversation(f, { id: "next" });
    await f.runner.mergeApproval.enqueue("conflict");
    await f.runner.mergeApproval.enqueue("next");
    await f.runner.mergeApproval.idle();
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='conflict'").get(),
    ).toEqual({ stage: "implement" });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='next'").get(),
    ).toEqual({ stage: "done" });
  });

  it("マージのやり直しの push でも、同じ段階の merge の知らせを重ねて出さない", async () => {
    const f = await setup({ origin: true });
    f.advanceOrigin({ "other.txt": "origin の変更\n" });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    const notices: string[][] = [];
    const merge = directMerge(f, {
      now: () => 6000,
      parts: (_id, parts) => notices.push(parts),
    });
    const enqueued = merge.enqueue("c");
    expect((await enqueued)._unsafeUnwrap()).toEqual({ result: "queued", position: 1 });
    await merge.idle();
    expect(notices).toEqual([["stage", "merge"], ["merge"], ["merge"], ["stage"], ["merge"]]);
  });

  it("（US-093）衝突を解いている最中に :status で別のステータスに変えると列の行が消え、あとで auto_merge を付けても自動でマージし直さない", async () => {
    const f = await setup({ mainChange: { "app.txt": "main の内容\n" } });
    f.conversation("c", { stage: "merge_approval" });
    f.approval("c", []);
    await f.merge("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT resolving_since AS resolvingSince FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ resolvingSince: expect.any(Number) });
    const response = await f.app.request(
      "/api/conversations/c/status",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "pending" }),
      },
      incomingWith("127.0.0.1", 5000),
    );
    expect(response.status).toBe(200);
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "pending" },
    );
    resolveMainConflict(f.worktreePath, "解いた内容\n");
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "auto_merge は、マージの衝突を解いたあとにだけ指定できます。auto_merge を付けずに merge_approval を知らせ直してください。",
      isError: true,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("（US-093）先頭の会話が idle でも生きている裏のタスクがあるあいだはマージを始めず、裏のタスクが終わってからマージする", async () => {
    const f = await setup();
    f.conversation("c", { stage: "implement", runState: "idle" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', NULL, 100, 0)",
      )
      .run();
    f.database.sqlite.prepare("UPDATE conversations SET background_wait = ? WHERE id = 'c'").run(
      JSON.stringify({
        tasks: [{ kind: "subagent", alive: true, started_at: 10, last_activity_at: 20 }],
      }),
    );
    expect(await f.report("c", { stage: "merge_approval", auto_merge: true })).toEqual({
      text: "記録しました。自動でマージし直します。",
      isError: false,
    });
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merging_started_at AS mergingStartedAt FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ mergingStartedAt: null });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT queued_at AS queuedAt FROM conversation_merge_queue WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ queuedAt: expect.any(Number) });
    f.database.sqlite
      .prepare("UPDATE conversations SET background_wait = NULL WHERE id = 'c'")
      .run();
    f.runner.mergeApproval.wakeForConversation("c");
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "done" },
    );
  });

  it("（US-093）生きている裏のタスクがある会話では、マージの要求を 409 で断る", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval", runState: "idle" });
    f.approval("c", []);
    f.database.sqlite.prepare("UPDATE conversations SET background_wait = ? WHERE id = 'c'").run(
      JSON.stringify({
        tasks: [{ kind: "subagent", alive: true, started_at: 10, last_activity_at: 20 }],
      }),
    );
    expect((await f.merge("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）列の先頭の会話がマージを始めると、残っている会話の位置が 1 つ前に変わり、その会話に merge の知らせが届く", async () => {
    const entered = deferred();
    const gate = deferred();
    const f = await setup({
      wrapMergeGit: (real) => ({
        ...real,
        async mergeTree(projectPath, ours, theirs) {
          entered.resolve();
          await gate.promise;
          return real.mergeTree(projectPath, ours, theirs);
        },
      }),
    });
    addWorktreeConversation(f, { id: "a", runState: "working" });
    addWorktreeConversation(f, { id: "b" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('a', 100, NULL, 0)",
      )
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('b', 200, NULL, 0)",
      )
      .run();
    const notices: string[][] = [];
    f.runner.changes.subscribe((notice) => {
      if (notice.kind === "conversation_parts" && notice.conversation_id === "b")
        notices.push(notice.parts);
    });
    expect((await f.snapshot("b")).body.merge).toEqual({ state: "queued", position: 2 });
    f.runner.mergeApproval.wakeForConversation("a");
    await f.runner.mergeApproval.idle();
    setRunState(f, "a", "idle");
    f.runner.mergeApproval.wakeForConversation("a");
    await entered.promise;
    expect((await f.snapshot("b")).body.merge).toEqual({ state: "queued", position: 1 });
    expect(notices).toEqual([["merge"]]);
    gate.resolve();
    await f.runner.mergeApproval.idle();
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='a'").get()).toEqual(
      { stage: "done" },
    );
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='b'").get()).toEqual(
      { stage: "done" },
    );
  });

  it("（US-093）列から外れた会話があると、残っている会話の位置が前に変わり merge の知らせが届く", async () => {
    const f = await setup();
    addWorktreeConversation(f, { id: "a" });
    addWorktreeConversation(f, { id: "b" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('a', 200, NULL, 0)",
      )
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('b', 100, NULL, 0)",
      )
      .run();
    const notices: string[][] = [];
    f.runner.changes.subscribe((notice) => {
      if (notice.kind === "conversation_parts" && notice.conversation_id === "a")
        notices.push(notice.parts);
    });
    expect((await f.snapshot("a")).body.merge).toEqual({ state: "queued", position: 2 });
    await f.runner.runtime.send("b", { text: "直して", images: [], origin: "developer" });
    expect((await f.snapshot("a")).body.merge).toEqual({ state: "queued", position: 1 });
    expect(notices).toContainEqual(["merge"]);
  });

  it("（US-093）PR の自動マージの CI 待ち・修正中・マージ中のカードは PR のカラムの作業中に置き、指示待ちの通知を出さない", async () => {
    const f = await setup();
    const cases = [
      {
        id: "waiting-ci",
        prMergeState: "waiting_ci",
        mergeable: "mergeable",
        checks: "none",
        pullRequests: "PR #42 · merge 待ち",
      },
      {
        id: "fixing-conflict",
        prMergeState: "fixing",
        mergeable: "conflicting",
        checks: "passed",
        pullRequests: "PR #42 · コンフリクト",
      },
      {
        id: "fixing-checks",
        prMergeState: "fixing",
        mergeable: "mergeable",
        checks: "failed",
        pullRequests: "PR #42 · CI の失敗",
      },
      {
        id: "merging",
        prMergeState: "merging",
        mergeable: "mergeable",
        checks: "passed",
        pullRequests: "PR #42 · merge 待ち",
      },
    ];
    for (const entry of cases) {
      f.conversation(entry.id, { stage: "pr" });
      f.database.sqlite
        .prepare(
          `INSERT INTO conversation_pull_requests
             (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at)
           VALUES (?,?, 'reported', 42, 'open', 0, '', 0, ?, ?, 100, '', 100)`,
        )
        .run(entry.id, `https://github.com/o/r/pull/${entry.id}`, entry.mergeable, entry.checks);
      f.database.sqlite
        .prepare(
          `INSERT INTO conversation_pr_merges
             (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
           VALUES (?,?,42,?,0,100,100)`,
        )
        .run(entry.id, `https://github.com/o/r/pull/${entry.id}`, entry.prMergeState);
    }
    const hub = new WsHub(f.database.sqlite, {
      inbox: {
        repository: createInboxRepository(() => f.database.db),
        resetTime: () => "12:34",
      },
      now: () => 1000,
      id: () => "n1",
    });
    const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
    hub.add(client);
    hub.receive(client, { op: "shown", topics: [] });
    hub.inbox([], ["p"]);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM notifications").get()).toEqual({
      count: 0,
    });
    expect(await f.card("urgent", "waiting-ci")).toBeNull();
    for (const entry of cases) {
      expect(await f.card("pr", entry.id), entry.id).toMatchObject({
        sign: "waiting",
        section: "working",
        reason: "pr_waiting",
        notice: "",
        pullRequests: entry.pullRequests,
      });
    }
  });

  it("（US-093）PR の自動マージの途中に :status で別のステータスに変えると自動マージの記録を消し、PR は残す", async () => {
    const f = await setup();
    f.conversation("c", { stage: "pr" });
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_pull_requests
           (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at)
         VALUES ('c','https://github.com/o/r/pull/42','reported',42,'open',0,'',0,'mergeable','passed',100,'',100)`,
      )
      .run();
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_pr_merges
           (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
         VALUES ('c','https://github.com/o/r/pull/42',42,'waiting_ci',0,100,100)`,
      )
      .run();
    const response = await f.app.request(
      "/api/conversations/c/status",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "pending" }),
      },
      incomingWith("127.0.0.1", 5000),
    );
    expect(response.status).toBe(200);
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_pr_merges WHERE conversation_id='c'")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_pull_requests WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 1 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "pending" },
    );
  });
});
