import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ok } from "neverthrow";
import { startRunnerApp } from "../../../app";
import { createApp } from "../../../../server/app";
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

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const url = "https://github.com/o/r/pull/42";
const viewFields =
  "url,number,state,isDraft,reviewDecision,reviewRequests,mergedAt,headRefOid,mergeable,statusCheckRollup";
const headA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const headB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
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

function checkRun(conclusion: string | null, status = "COMPLETED") {
  return [
    {
      __typename: "CheckRun",
      workflowName: "CI",
      name: "test",
      status,
      conclusion,
      startedAt: "2026-12-01T09:00:00Z",
    },
  ];
}

async function setup(
  options: {
    issues?: number[];
    agentRules?: unknown[];
    beforeRunner?: (context: {
      database: ReturnType<typeof openMigratedDatabase>;
      head: string;
      worktreePath: string;
      projectPath: string;
      home: string;
    }) => void;
    extraConversations?: (context: {
      database: ReturnType<typeof openMigratedDatabase>;
      head: string;
      worktreePath: string;
    }) => void;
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
  const base = commit(projectPath, "最初のコミット", { "app.txt": "最初の内容\n" });
  const worktreePath = join(projectPath, ".claude", "worktrees", "chat-test");
  mkdirSync(join(projectPath, ".claude", "worktrees"), { recursive: true });
  git(projectPath, "worktree", "add", "-q", "-b", "feature/x", worktreePath, "refs/heads/main");
  const head = commit(worktreePath, "最初の変更", { "app.txt": "変更した内容\n" });
  const marker = (name: string) => join(home, name);
  const prJson = (values: Record<string, unknown> = {}) =>
    JSON.stringify({
      url,
      number: 42,
      state: "OPEN",
      isDraft: false,
      reviewDecision: "",
      reviewRequests: [],
      mergedAt: null,
      headRefOid: headA,
      mergeable: "MERGEABLE",
      statusCheckRollup: checkRun("SUCCESS"),
      ...values,
    });
  const viewMatch = `^pr view ${escapeRegExp(url)} --json ${escapeRegExp(viewFields)}$`;
  const ghPath = join(home, "gh.json");
  writeFileSync(
    ghPath,
    JSON.stringify({
      responses: [
        {
          match: viewMatch,
          whenFileExists: marker("pr-merged"),
          stdout: prJson({ state: "MERGED", mergedAt: "2099-01-01T00:00:00Z", headRefOid: headB }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("checks-passed"),
          stdout: prJson({ headRefOid: headB }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("conflict-fixed"),
          stdout: prJson({ headRefOid: headB }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("draft"),
          stdout: prJson({ isDraft: true }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("review-required"),
          stdout: prJson({ reviewDecision: "REVIEW_REQUIRED" }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("changes-requested"),
          stdout: prJson({ reviewDecision: "CHANGES_REQUESTED" }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("checks-failed"),
          stdout: prJson({ statusCheckRollup: checkRun("FAILURE") }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("conflicting"),
          stdout: prJson({ mergeable: "CONFLICTING" }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("running"),
          stdout: prJson({ statusCheckRollup: checkRun(null, "IN_PROGRESS") }),
          stderr: "",
          exit_code: 0,
        },
        {
          match: viewMatch,
          whenFileExists: marker("closed"),
          stdout: prJson({ state: "CLOSED" }),
          stderr: "",
          exit_code: 0,
        },
        { match: viewMatch, stdout: prJson(), stderr: "", exit_code: 0 },
        {
          match: `^pr merge ${escapeRegExp(url)} --squash$`,
          whenFileExists: marker("merge-rejected"),
          stdout: "",
          stderr: "Required status check failed",
          exit_code: 1,
        },
        {
          match: `^pr merge ${escapeRegExp(url)} --squash$`,
          stdout: "",
          stderr: "",
          exit_code: 0,
        },
        { match: "^pr list --head feature/x ", stdout: "[]", stderr: "", exit_code: 0 },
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
    } = {},
  ) => {
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,closed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES (?, 'p', 'chat', ?, ?, ?, ?, ?, ?, ?, 0, 0, 1000)",
      )
      .run(
        id,
        values.cwd ?? worktreePath,
        values.title ?? "注文 CSV を直す",
        values.runState ?? "idle",
        values.stage === undefined ? "merge_approval" : values.stage,
        values.stageChangedAt === undefined ? 100 : values.stageChangedAt,
        values.closedAt ?? null,
        values.worktreeId === undefined ? "wt1" : values.worktreeId,
      );
  };
  const approval = (conversationId: string, issues: number[] = options.issues ?? [12]) => {
    database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
         VALUES (?, 'wt1', 'feature/x', ?, ?, 100)`,
      )
      .run(conversationId, head, JSON.stringify(issues));
  };
  const pullRequest = (
    conversationId: string,
    values: {
      state?: string | null;
      isDraft?: boolean;
      reviewDecision?: string;
      mergeable?: string | null;
      checks?: string | null;
      headCommit?: string;
      mergedAt?: number | null;
    } = {},
  ) => {
    database.sqlite
      .prepare(
        `INSERT INTO conversation_pull_requests
           (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,merged_at,head_commit,fetched_at,fetch_error,created_at)
         VALUES (?,?, 'reported', 42, ?, ?, ?, 0, ?, ?, ?, ?, 100, '', 100)`,
      )
      .run(
        conversationId,
        url,
        values.state === undefined ? "open" : values.state,
        values.isDraft ? 1 : 0,
        values.reviewDecision ?? "",
        values.mergeable === undefined ? "mergeable" : values.mergeable,
        values.checks === undefined ? "passed" : values.checks,
        values.mergedAt ?? null,
        values.headCommit ?? headA,
      );
  };
  const prMerge = (
    conversationId: string,
    values: {
      state?: string;
      url?: string | null;
      number?: number | null;
      waitingKind?: string | null;
      reason?: string | null;
      autoFixes?: number;
      fixHeadCommit?: string | null;
      ciSince?: number | null;
    } = {},
  ) => {
    database.sqlite
      .prepare(
        `INSERT INTO conversation_pr_merges
           (conversation_id,url,number,state,waiting_kind,reason,auto_fixes,fix_head_commit,ci_since,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,100)`,
      )
      .run(
        conversationId,
        values.url === undefined ? null : values.url,
        values.number === undefined ? null : values.number,
        values.state ?? "creating",
        values.waitingKind ?? null,
        values.reason ?? null,
        values.autoFixes ?? 0,
        values.fixHeadCommit ?? null,
        values.ciSince ?? 100,
      );
  };
  options.beforeRunner?.({ database, head, worktreePath, projectPath, home });
  options.extraConversations?.({ database, head, worktreePath });
  const touch = (name: string) => `touch '${marker(name)}'`;
  const agent = new ScriptedAgent({
    rules: [
      ...((options.agentRules as never[]) ?? []),
      {
        match: "「PRマージ」が選ばれました",
        steps: [
          { tool: "mcp__mantra__report_pull_request", input: { url } },
          { text: "PR を作りました。" },
          { end: "success" },
        ],
      },
      {
        match: "CI が失敗しています",
        steps: [
          { shell: "git commit --allow-empty -m 'fix ci'" },
          { shell: touch("checks-passed") },
          { text: "直しました。" },
          { end: "success" },
        ],
      },
      {
        match: "コンフリクトしています",
        steps: [
          { shell: "git commit --allow-empty -m 'resolve conflict'" },
          { shell: touch("conflict-fixed") },
          { text: "解きました。" },
          { end: "success" },
        ],
      },
      {
        match: "直して",
        steps: [{ text: "直しました。" }, { end: "success" }],
      },
      {
        match: "の実装がマージされて完了しました",
        steps: [{ text: "了解しました。" }, { end: "success" }],
      },
    ],
    fallback: [{ text: "了解しました。" }, { end: "success" }],
  });
  const runner = await startRunnerApp({
    database,
    environment: testEnvironment(home, { MANTRA_GH: ghPath }),
    agent,
    log: () => {},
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
  const snapshot = async (id: string) => {
    const response = await app.request(
      `/api/conversations/${id}`,
      {},
      incomingWith("127.0.0.1", 5000),
    );
    return { status: response.status, body: (await response.json()) as ConversationSnapshot };
  };
  const card = async (column: string, id: string) => {
    const board = inboxResponseSchema.parse(
      await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 5000))).json(),
    );
    return (
      board.columns.find((entry) => entry.name === column)?.cards.find((c) => c.id === id) ?? null
    );
  };
  const row = (id: string) =>
    database.sqlite
      .prepare(
        `SELECT state, url, number, waiting_kind AS waitingKind, reason, auto_fixes AS autoFixes,
                fix_head_commit AS fixHeadCommit, ci_since AS ciSince
         FROM conversation_pr_merges WHERE conversation_id = ?`,
      )
      .get(id) as
      | {
          state: string;
          url: string | null;
          number: number | null;
          waitingKind: string | null;
          reason: string | null;
          autoFixes: number;
          fixHeadCommit: string | null;
          ciSince: number | null;
        }
      | undefined;
  const messages = (conversationId: string) =>
    database.sqlite
      .prepare(
        "SELECT seq, payload FROM conversation_events WHERE conversation_id = ? AND type = 'user_message' ORDER BY seq",
      )
      .all(conversationId) as { seq: number; payload: string }[];
  const setMarker = (name: string) => writeFileSync(marker(name), "");
  const clearMarker = (name: string) => rmSync(marker(name), { force: true });
  const mergeCalls = () =>
    (runner.gh as unknown as { calls: { args: string[] }[] }).calls
      .map((call) => call.args.join(" "))
      .filter((call) => call.startsWith("pr merge "));
  return {
    home,
    projectPath,
    worktreePath,
    base,
    head,
    database,
    runner,
    agent,
    app,
    url,
    headA,
    headB,
    conversation,
    approval,
    pullRequest,
    prMerge,
    snapshot,
    card,
    row,
    messages,
    setMarker,
    clearMarker,
    mergeCalls,
  };
}

describe("PR を出して CI がパスしたらマージする結合テスト", () => {
  it("（US-093）PRマージを押すと会話の AI に PR の作成を頼み、PR が作られて CI がパスするとアプリが squash merge し、issue を閉じて工程が完了になる", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    f.conversation("source", {
      cwd: f.projectPath,
      worktreeId: null,
      stage: "implement",
      title: "元の会話",
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('source','注文 CSV を直す','hash','c',1,100)",
      )
      .run();
    const notices: unknown[] = [];
    f.runner.changes.subscribe((notice) => notices.push(notice));
    const started = await f.runner.prMerge.startOrResume("c");
    expect(started._unsafeUnwrap()).toEqual({ result: "started" });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(f.mergeCalls()).toEqual([`pr merge ${f.url} --squash`]);
    expect(f.row("c")).toBeUndefined();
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
    const approval = f.database.sqlite
      .prepare(
        "SELECT merged_at AS mergedAt, merge_failed_issues AS failed, cleanup_requested_at AS cleanupRequestedAt FROM conversation_merge_approvals WHERE conversation_id='c'",
      )
      .get() as { mergedAt: number; failed: string; cleanupRequestedAt: number | null };
    expect(approval).toEqual({
      mergedAt: expect.any(Number),
      failed: "[]",
      cleanupRequestedAt: approval.mergedAt,
    });
    expect(notices).toContainEqual({ kind: "merge_completed", conversation_id: "c" });
    expect((await f.snapshot("c")).body.merge).toEqual({ state: "merged", failedIssues: [] });
    expect((await f.snapshot("c")).body.prMerge).toBeNull();
    expect(await f.card("done", "c")).toMatchObject({ sign: "done" });
    expect(await f.card("merge", "c")).toBeNull();
    await expect
      .poll(() =>
        f.messages("source").map((entry) => {
          const payload = JSON.parse(entry.payload) as { origin: string; text: string };
          return { origin: payload.origin, text: payload.text };
        }),
      )
      .toEqual([
        {
          origin: "child_merged",
          text: "「注文 CSV を直す」の実装がマージされて完了しました。\nissue #12 を閉じました。",
        },
      ]);
    const prMessages = f
      .messages("c")
      .map((entry) => JSON.parse(entry.payload) as { origin: string; text: string })
      .filter((payload) => payload.origin === "pr_merge");
    expect(prMessages).toHaveLength(1);
    expect(prMessages[0]).toMatchObject({
      origin: "pr_merge",
      text: "マージ承認の会話で「PRマージ」が選ばれました。/workflow-create-pr の非対話モード (--yes) を使って、この会話のブランチから PR を作成してください。開発者はボタンで PR の作成を承認済みなので、作成の確認は取りません。PR の題名は会話の題名、本文は会話の変更内容と証跡から作ってください。作成した PR の URL を report_pull_request で知らせたら、この番を終えてください。PR のマージと issue の close はアプリが行います。自分で PR をマージしないでください。",
    });
  });

  it("（US-076）PR の自動マージで会話が完了になると、作業中のスレッドを止めて完了の合図を出す", async () => {
    const f = await setup({
      agentRules: [{ match: "^作業中$", steps: [{ text: "作業中" }, { hold: true }] }],
    });
    f.conversation("c");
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
    const started = await f.runner.prMerge.startOrResume("c");
    expect(started._unsafeUnwrap()).toEqual({ result: "started" });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(completed).toEqual(["c"]);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("stopped");
  });

  it("（US-093）会話の AI に PR を作るよう頼み、PR が作られて URL が知らせられると、PR が結びつき、会話の工程が PR になる", async () => {
    const f = await setup();
    f.setMarker("running");
    f.conversation("c");
    f.approval("c", [12]);
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrap()).toEqual({
      result: "started",
    });
    await expect.poll(async () => (await f.snapshot("c")).body.currentStage).toBe("pr");
    expect(f.row("c")).toMatchObject({ state: "waiting_ci", url: f.url, number: 42 });
    expect(await f.card("pr", "c")).toMatchObject({
      pullRequests: "PR #42 · CI の実行中",
    });
    const prMessages = f
      .messages("c")
      .map((entry) => JSON.parse(entry.payload) as { origin: string; text: string })
      .filter((payload) => payload.origin === "pr_merge");
    expect(prMessages[0]).toMatchObject({
      origin: "pr_merge",
      text: expect.stringContaining("/workflow-create-pr の非対話モード (--yes)"),
    });
  });

  it("（US-093）PR が draft のときは人間の判断待ちとして理由を表示し、ready になると自動で続きを進める", async () => {
    const f = await setup();
    f.setMarker("draft");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    expect(f.row("c")).toMatchObject({
      waitingKind: "draft",
      reason: "PR が draft です。ready にすると、自動でマージを続けます。",
    });
    f.clearMarker("draft");
    f.database.sqlite
      .prepare("UPDATE conversation_pull_requests SET is_draft = 0 WHERE conversation_id='c'")
      .run();
    await f.runner.prMerge.process("c", "check");
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
  });

  it("（US-093）PR の CI が失敗すると、アプリが会話の AI に修正を頼み、AI が直して push すると、CI を待ってパスしたら自動でマージする", async () => {
    const f = await setup();
    f.setMarker("checks-failed");
    f.conversation("c");
    f.approval("c", [12]);
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrap()).toEqual({
      result: "started",
    });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(f.mergeCalls()).toEqual([`pr merge ${f.url} --squash`]);
    const fixMessages = f
      .messages("c")
      .map((entry) => JSON.parse(entry.payload) as { origin: string; text: string })
      .filter((payload) => payload.origin === "pr_merge");
    expect(fixMessages.at(-1)).toMatchObject({
      origin: "pr_merge",
      text: `PR #42 の CI が失敗しています。gh pr checks や gh pr view で失敗の内容を確かめ、依頼の範囲で直してコミットし、PR のブランチへ push してください。振る舞いや仕様の判断が要るときは、勝手に変えずに開発者に質問してください。PR をマージしたり issue を閉じたりしないでください。push したらこの番を終えてください。CI がパスしたらアプリが PR をマージします。`,
    });
  });

  it("（US-093）PR が既定ブランチとコンフリクトすると、AI にコンフリクトを解くよう頼み、AI が push すると CI を待ってパスしたら自動でマージする", async () => {
    const f = await setup();
    f.setMarker("conflicting");
    f.conversation("c");
    f.approval("c", [12]);
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrap()).toEqual({
      result: "started",
    });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(f.mergeCalls()).toEqual([`pr merge ${f.url} --squash`]);
    const fixMessages = f
      .messages("c")
      .map((entry) => JSON.parse(entry.payload) as { origin: string; text: string })
      .filter((payload) => payload.origin === "pr_merge");
    expect(fixMessages.at(-1)).toMatchObject({
      origin: "pr_merge",
      text: `PR #42 が既定ブランチ main とコンフリクトしています。PR のブランチで origin の既定ブランチを取り込み (git fetch origin main のあと git merge origin/main)、コンフリクトを解いてコミットし、PR のブランチへ push してください。振る舞いや仕様の判断が要るときは、勝手に変えずに開発者に質問してください。PR をマージしたり issue を閉じたりしないでください。push したらこの番を終えてください。CI がパスしたらアプリが PR をマージします。`,
    });
  });

  it("（US-093）PR の自動修正で振る舞いや仕様の判断が要るときは、AI が開発者に質問して止まり、アプリは自動でマージしない", async () => {
    const f = await setup({
      agentRules: [
        {
          match: "CI が失敗しています",
          steps: [
            {
              tool: "mcp__mantra__ask_developer",
              input: { questions: [{ text: "このテストの期待値を変えてよいですか?" }] },
            },
            { text: "判断を待ちます。" },
            { end: "success" },
          ],
        },
      ],
    });
    f.setMarker("checks-failed");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT COUNT(*) AS count FROM questions WHERE conversation_id='c'")
          .get(),
      )
      .toEqual({ count: 1 });
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "waiting_answer" });
    await f.runner.prMerge.process("c", "check");
    expect(f.mergeCalls()).toEqual([]);
    expect(f.row("c")?.state).toBe("fixing");
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "merge_approval" },
    );
  });

  it("（US-093）同じ PR で自動で直す回数が 3 回に達したあとは、AI に修正を頼まず、人間の判断待ちとして理由を表示する", async () => {
    const f = await setup();
    f.setMarker("checks-failed");
    f.conversation("c");
    f.approval("c", [12]);
    f.pullRequest("c", { checks: "failed" });
    f.prMerge("c", {
      state: "waiting_ci",
      url: f.url,
      number: 42,
      autoFixes: 3,
      ciSince: 100,
    });
    await f.runner.prMerge.process("c", "check");
    expect(f.row("c")).toMatchObject({
      state: "waiting_human",
      waitingKind: "auto_fix_limit",
      reason:
        "PR の自動修正が 3 回に達しました。会話で直してから、もう一度 PR のマージを続けてください。",
    });
    expect(f.mergeCalls()).toEqual([]);
    expect(
      f
        .messages("c")
        .filter((entry) => (JSON.parse(entry.payload) as { origin: string }).origin === "pr_merge"),
    ).toEqual([]);
    expect((await f.snapshot("c")).body.prMerge).toEqual({
      state: "waiting_human",
      number: 42,
      reason:
        "PR の自動修正が 3 回に達しました。会話で直してから、もう一度 PR のマージを続けてください。",
      cause: null,
    });
    expect(await f.card("urgent", "c")).toMatchObject({
      sign: "instruction",
      status:
        "PR の自動修正が 3 回に達しました。会話で直してから、もう一度 PR のマージを続けてください。",
      prMerge: { state: "waiting_human", reason: expect.any(String) },
    });
  });

  it("（US-093）PR にレビューが必要・変更の依頼あり・draft のときと、マージされずに閉じられたときは、人間の判断待ちとして理由を表示し、自動でマージしない", async () => {
    const cases = [
      {
        marker: "review-required",
        kind: "review_required",
        reason: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
      },
      {
        marker: "changes-requested",
        kind: "changes_requested",
        reason: "PR に変更の依頼があります。変更が済んだら、もう一度 PR のマージを続けてください。",
      },
      {
        marker: "draft",
        kind: "draft",
        reason: "PR が draft です。ready にすると、自動でマージを続けます。",
      },
      {
        marker: "closed",
        kind: "pr_closed",
        reason:
          "PR がマージされずに閉じられました。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
      },
    ];
    for (const entry of cases) {
      const f = await setup();
      f.setMarker(entry.marker);
      f.conversation("c");
      f.approval("c", [12]);
      await f.runner.prMerge.startOrResume("c");
      await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
      expect(f.row("c")).toMatchObject({ waitingKind: entry.kind, reason: entry.reason });
      expect(f.mergeCalls()).toEqual([]);
      expect(await f.card("urgent", "c")).toMatchObject({
        sign: "instruction",
        status: entry.reason,
      });
    }
  });

  it("（US-093）人間の判断待ちのあいだ、レビューが承認されたか draft が ready になると、自動で続きを進める", async () => {
    const f = await setup();
    f.setMarker("review-required");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    f.clearMarker("review-required");
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET review_decision = '' WHERE conversation_id='c'",
      )
      .run();
    await f.runner.prMerge.process("c", "check");
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
    expect(f.mergeCalls()).toEqual([`pr merge ${f.url} --squash`]);
  });

  it("（US-093）PR のマージが拒否されたときは人間の判断待ちとして理由を表示し、もう一度続けると自動で直す回数を 0 に戻して続きを進める", async () => {
    const f = await setup();
    f.setMarker("merge-rejected");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    expect(f.row("c")).toMatchObject({
      waitingKind: "merge_rejected",
      reason: "PR をマージできませんでした。Required status check failed",
    });
    f.database.sqlite
      .prepare("UPDATE conversation_pr_merges SET auto_fixes = 2 WHERE conversation_id='c'")
      .run();
    f.clearMarker("merge-rejected");
    f.setMarker("running");
    f.database.sqlite
      .prepare("UPDATE conversation_pull_requests SET checks = 'running' WHERE conversation_id='c'")
      .run();
    const resumed = await f.runner.prMerge.startOrResume("c");
    expect(resumed._unsafeUnwrap()).toEqual({ result: "resumed" });
    await expect.poll(() => f.row("c")?.state).toBe("waiting_ci");
    expect(f.row("c")).toMatchObject({
      autoFixes: 0,
      waitingKind: null,
      reason: null,
    });
    f.clearMarker("running");
    f.database.sqlite
      .prepare("UPDATE conversation_pull_requests SET checks = 'passed' WHERE conversation_id='c'")
      .run();
    await f.runner.prMerge.process("c", "check");
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
  });

  it("（US-093）PR の CI が失敗して AI が PR に変更を push しなかったときは、人間の判断待ちとして理由を表示する", async () => {
    const f = await setup({
      agentRules: [
        {
          match: "CI が失敗しています",
          steps: [{ text: "直しませんでした。" }, { end: "success" }],
        },
      ],
    });
    f.setMarker("checks-failed");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    expect(f.row("c")).toMatchObject({
      waitingKind: "fix_no_push",
      reason:
        "PR の修正が push されませんでした。会話を確かめてから、もう一度 PR のマージを続けてください。",
    });
    expect(f.mergeCalls()).toEqual([]);
  });

  it("（US-093）PR の自動マージ中に開発者が会話に入力すると、PR が開いていれば自動で直す回数を 0 に戻して続きを進め、開いていなければ自動マージをやめる", async () => {
    const f = await setup();
    f.setMarker("review-required");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    await expect
      .poll(() =>
        f.database.sqlite
          .prepare("SELECT run_state AS runState FROM conversations WHERE id='c'")
          .get(),
      )
      .toEqual({ runState: "idle" });
    f.database.sqlite
      .prepare("UPDATE conversation_pr_merges SET auto_fixes = 2 WHERE conversation_id='c'")
      .run();
    f.clearMarker("review-required");
    f.setMarker("running");
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET review_decision = '', checks = 'running' WHERE conversation_id='c'",
      )
      .run();
    await f.runner.runtime.send("c", { text: "続けて", images: [], origin: "developer" });
    await expect.poll(() => f.row("c")?.state).toBe("waiting_ci");
    expect(f.row("c")).toMatchObject({ autoFixes: 0, waitingKind: null, reason: null });

    f.setMarker("closed");
    f.clearMarker("running");
    f.database.sqlite
      .prepare("UPDATE conversation_pull_requests SET state = 'closed' WHERE conversation_id='c'")
      .run();
    await f.runner.prMerge.process("c", "check");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    expect(f.row("c")).toMatchObject({ waitingKind: "pr_closed" });
    await f.runner.runtime.send("c", { text: "やめて", images: [], origin: "developer" });
    await expect.poll(() => f.row("c")).toBeUndefined();
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_pull_requests WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ count: 1 });
    expect(f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get()).toEqual(
      { stage: "implement" },
    );
  });

  it("（US-093）PR の自動マージが進んでいるか、人間の判断待ちで開いている PR があるあいだは、ローカルのマージを受け付けない", async () => {
    const f = await setup();
    f.setMarker("review-required");
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    expect((await f.runner.mergeApproval.enqueue("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "PR の自動マージを進めています。終わるまで待ってください。",
    });
    f.setMarker("running");
    f.clearMarker("review-required");
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET review_decision = '', checks = 'running' WHERE conversation_id='c'",
      )
      .run();
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_ci");
    expect((await f.runner.mergeApproval.enqueue("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "PR の自動マージを進めています。終わるまで待ってください。",
    });
  });

  it("（US-093）PR の自動マージの途中でランナーが止まったときは、起動後に人間の判断待ちとして理由が表示され、もう一度続きを進められる", async () => {
    const f = await setup({
      beforeRunner: ({ database, head, worktreePath, home }) => {
        writeFileSync(join(home, "running"), "");
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('merging','p','chat',?,'止まった会話','idle','merge_approval',100,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
             VALUES ('merging','wt1','feature/x',?,'[12]',100)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at)
             VALUES ('merging',?,'reported',42,'open',0,'',0,'mergeable','passed',100,'',100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
             VALUES ('merging',?,42,'merging',0,100,100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('fixing','p','chat',?,'直していた会話','idle','merge_approval',100,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
             VALUES ('fixing','wt1','feature/x',?,'[]',100)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
             VALUES ('fixing',?,42,'fixing',1,100,100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('creating','p','chat',?,'作っていた会話','idle','merge_approval',100,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
             VALUES ('creating','wt1','feature/x',?,'[]',100)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
             VALUES ('creating',NULL,NULL,'creating',0,100,100)`,
          )
          .run();
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('waiting','p','chat',?,'待っていた会話','idle','merge_approval',100,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at)
             VALUES ('waiting','wt1','feature/x',?,'[]',100)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at)
             VALUES ('waiting',?,'reported',42,'open',0,'',0,'mergeable','passed',100,'',100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
             VALUES ('waiting',?,42,'waiting_ci',0,100,100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES ('done','p','chat',?,'完了した会話','idle','done',2500,'wt1',0,0,1000)",
          )
          .run(worktreePath);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at)
             VALUES ('done','wt1','feature/x',?,'[12,13]',100,2500)`,
          )
          .run(head);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,merged_at,fetched_at,fetch_error,created_at)
             VALUES ('done',?,'reported',42,'merged',0,'',0,'mergeable','passed',2500,100,'',100)`,
          )
          .run(url);
        database.sqlite
          .prepare(
            `INSERT INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at)
             VALUES ('done',?,42,'waiting_ci',0,100,100)`,
          )
          .run(url);
      },
    });
    expect(f.row("merging")).toMatchObject({
      state: "waiting_human",
      waitingKind: "merge_rejected",
      reason: "PR のマージの途中でランナーが止まりました。もう一度 PR のマージを続けてください。",
    });
    expect(f.row("fixing")).toMatchObject({ state: "waiting_human", waitingKind: "ai_stopped" });
    expect(f.row("creating")).toMatchObject({ state: "waiting_human", waitingKind: "ai_stopped" });
    expect(f.row("waiting")).toMatchObject({ state: "waiting_ci" });
    expect(f.row("done")).toBeUndefined();
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merge_failed_issues AS failed FROM conversation_merge_approvals WHERE conversation_id='done'",
        )
        .get(),
    ).toEqual({ failed: "[12,13]" });
    expect((await f.snapshot("done")).body.merge).toEqual({
      state: "merged",
      failedIssues: [12, 13],
    });
    expect((await f.snapshot("merging")).body.prMerge).toEqual({
      state: "waiting_human",
      number: 42,
      reason: "PR のマージの途中でランナーが止まりました。もう一度 PR のマージを続けてください。",
      cause: null,
    });
    f.clearMarker("running");
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET checks = 'passed', review_decision = '', mergeable = 'mergeable' WHERE conversation_id = 'merging'",
      )
      .run();
    const resumed = await f.runner.prMerge.startOrResume("merging");
    expect(resumed._unsafeUnwrap()).toEqual({ result: "resumed" });
    await expect
      .poll(() =>
        f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='merging'").get(),
      )
      .toEqual({ stage: "done" });
  });

  it("（US-093）PR の作成を頼んだあと、番が終わっても PR が結びつかず会話が idle なら、人間の判断待ちとして creation_failed にする", async () => {
    const f = await setup({
      agentRules: [
        {
          match: "「PRマージ」が選ばれました",
          steps: [{ text: "PR を作れませんでした。" }, { end: "success" }],
        },
      ],
    });
    f.conversation("c");
    f.approval("c", [12]);
    await f.runner.prMerge.startOrResume("c");
    await expect.poll(() => f.row("c")?.state).toBe("waiting_human");
    expect(f.row("c")).toMatchObject({
      waitingKind: "creation_failed",
      reason: "PR を作れませんでした。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
    });
  });

  it("（US-093）PR の作成中・CI 待ち・修正中・マージ中は、会話の状態と一覧のカードに PR の状態を出す", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    f.pullRequest("c", { checks: "running" });
    f.prMerge("c", {
      state: "waiting_ci",
      url: f.url,
      number: 42,
      ciSince: 100,
    });
    expect((await f.snapshot("c")).body.prMerge).toEqual({
      state: "waiting_ci",
      number: 42,
      reason: null,
      cause: null,
    });
    expect(await f.card("pr", "c")).toMatchObject({
      prMerge: { state: "waiting_ci", number: 42, reason: null, cause: null },
      pullRequests: "PR #42 · CI の実行中",
    });
    f.database.sqlite
      .prepare("UPDATE conversation_pr_merges SET state='fixing' WHERE conversation_id='c'")
      .run();
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET mergeable='conflicting' WHERE conversation_id='c'",
      )
      .run();
    expect((await f.snapshot("c")).body.prMerge).toEqual({
      state: "fixing",
      number: 42,
      reason: null,
      cause: "conflict",
    });
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pr_merges SET state='creating', url=NULL, number=NULL WHERE conversation_id='c'",
      )
      .run();
    f.database.sqlite
      .prepare("DELETE FROM conversation_pull_requests WHERE conversation_id='c'")
      .run();
    expect(await f.card("merge", "c")).toMatchObject({
      sign: "waiting",
      status: "PR を作っています…",
      prMerge: { state: "creating", number: null, reason: null, cause: null },
    });
  });

  it("（US-093）PR が既定ブランチとコンフリクトしているときは、PR の段階がコンフリクトになり、要対応の指示待ちに出る", async () => {
    const f = await setup();
    f.conversation("c", { stage: "merge_approval" });
    f.pullRequest("c", { mergeable: "conflicting", checks: "passed" });
    const urgent = await f.card("urgent", "c");
    expect(urgent).toMatchObject({
      sign: "instruction",
      pullRequests: "PR #42 · コンフリクト",
    });
  });

  it("（US-093）PR の自動マージを始めるとき、マージ中・マージ待ち・工程が違うときは 409 で断る", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "UPDATE conversation_merge_approvals SET merging_started_at = 100 WHERE conversation_id='c'",
      )
      .run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "マージしています。終わるまで待ってください。",
    });
    f.database.sqlite
      .prepare(
        "UPDATE conversation_merge_approvals SET merging_started_at = NULL WHERE conversation_id='c'",
      )
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges) VALUES ('c', 100, NULL, 0)",
      )
      .run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "マージ待ちです。順番が来るまで待ってください。",
    });
    f.database.sqlite
      .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id='c'")
      .run();
    f.database.sqlite.prepare("UPDATE conversations SET stage='implement' WHERE id='c'").run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "この会話はマージ承認の工程ではありません。",
    });
  });

  it("（US-093）判断待ちの質問がある会話では PRマージを始めず、記録も発言も作らない", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "INSERT INTO questions (id,conversation_id,seq,kind,text,answered) VALUES ('q-1','c',1,'choice','どれにしますか?',0)",
      )
      .run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(f.row("c")).toBeUndefined();
    expect(f.messages("c")).toEqual([]);
  });

  it("（US-093）会話が作業中・判断待ち・許可待ち・裏のタスク実行中・質問待ちのときは、人間の判断待ちの PR のマージを続けず 409 で断る", async () => {
    const f = await setup();
    f.conversation("c", { runState: "working" });
    f.approval("c", [12]);
    f.pullRequest("c");
    f.prMerge("c", {
      state: "waiting_human",
      url: f.url,
      number: 42,
      waitingKind: "auto_fix_limit",
      reason: "PR の自動修正が 3 回に達しました。",
    });
    for (const runState of ["working", "waiting_answer", "waiting_permission"]) {
      f.database.sqlite
        .prepare("UPDATE conversations SET run_state = ?, background_wait = NULL WHERE id = 'c'")
        .run(runState);
      expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
        code: "conflict",
        message:
          "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
      });
      expect(f.row("c")).toMatchObject({ state: "waiting_human", waitingKind: "auto_fix_limit" });
    }
    f.database.sqlite
      .prepare("UPDATE conversations SET run_state = 'idle', background_wait = ? WHERE id = 'c'")
      .run(
        JSON.stringify({
          tasks: [{ kind: "subagent", alive: true, started_at: 10, last_activity_at: 20 }],
        }),
      );
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(f.row("c")).toMatchObject({ state: "waiting_human", waitingKind: "auto_fix_limit" });
    f.database.sqlite
      .prepare("UPDATE conversations SET background_wait = NULL WHERE id = 'c'")
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO questions (id,conversation_id,seq,kind,text,answered) VALUES ('q-1','c',1,'choice','どれにしますか?',0)",
      )
      .run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(f.row("c")).toMatchObject({ state: "waiting_human", waitingKind: "auto_fix_limit" });
  });

  it("（US-093）会話が作業中か裏のタスクが生きているときは PRマージを始めず、記録も発言も作らない", async () => {
    const f = await setup();
    f.conversation("c", { runState: "working" });
    f.approval("c", [12]);
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(f.row("c")).toBeUndefined();
    expect(f.messages("c")).toEqual([]);
    f.database.sqlite
      .prepare("UPDATE conversations SET run_state = 'idle', background_wait = ? WHERE id = 'c'")
      .run(
        JSON.stringify({
          tasks: [{ kind: "subagent", alive: true, started_at: 10, last_activity_at: 20 }],
        }),
      );
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    });
    expect(f.row("c")).toBeUndefined();
    expect(f.messages("c")).toEqual([]);
  });

  it("（US-093）終了した会話・登録を解除したプロジェクト・進んでいる PR の自動マージ・PR がある会話・作業場所が変わった会話では PRマージを始めず 409 で断る", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'withdrawn', stage_changed_at = 50, stage_manual = 1 WHERE id = 'c'",
      )
      .run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "完了または取り下げの会話はマージできません。続きを送って応答に戻してから操作してください。",
    });
    expect(f.row("c")).toBeUndefined();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'merge_approval', stage_changed_at = 100, stage_manual = 0 WHERE id = 'c'",
      )
      .run();
    f.database.sqlite.prepare("UPDATE projects SET removed_at = 50 WHERE id = 'p'").run();
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "プロジェクトの登録が解除されているのでマージできません。",
    });
    expect(f.row("c")).toBeUndefined();
    f.database.sqlite.prepare("UPDATE projects SET removed_at = NULL WHERE id = 'p'").run();
    for (const state of ["creating", "waiting_ci"]) {
      f.prMerge("c", {
        state,
        url: state === "waiting_ci" ? f.url : null,
        number: state === "waiting_ci" ? 42 : null,
      });
      expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
        code: "conflict",
        message: "PR の自動マージを進めています。終わるまで待ってください。",
      });
      expect(f.row("c")).toMatchObject({ state });
      f.database.sqlite
        .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = 'c'")
        .run();
    }
    expect(f.messages("c")).toEqual([]);
    f.pullRequest("c");
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "PR がある会話ではマージできません。PR を merge するか閉じてから、もう一度押してください。",
    });
    expect(f.row("c")).toBeUndefined();
    f.database.sqlite
      .prepare("DELETE FROM conversation_pull_requests WHERE conversation_id = 'c'")
      .run();
    commit(f.worktreePath, "進んだ", { "app.txt": "進んだ内容\n" });
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "マージ承認したときと作業場所の状態が変わっています。証跡を取り直して、もう一度マージ承認を知らせてください。",
    });
    expect(f.row("c")).toBeUndefined();
    git(f.worktreePath, "reset", "--hard", f.head);
    writeFileSync(join(f.worktreePath, "dirty.txt"), "変更\n");
    expect((await f.runner.prMerge.startOrResume("c"))._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message:
        "マージ承認したときと作業場所の状態が変わっています。作業場所に未コミットの変更が 1 件あります。証跡を取り直して、もう一度マージ承認を知らせてください。",
    });
    expect(f.row("c")).toBeUndefined();
    expect(f.messages("c")).toEqual([]);
  });

  it("（US-093）PR のマージの操作をランナーの口から始めると started を返す", async () => {
    const f = await setup();
    f.conversation("c");
    f.approval("c", [12]);
    const link = new RunnerLink({
      socket: join(f.home, "runner.sock"),
      log: () => {},
      notice: () => {},
      connection: () => {},
    });
    const response = await link.call("POST", "/conversations/c/pr-merge", undefined, {
      missingRouteMessage: "missing",
    });
    expect(response._unsafeUnwrap()).toEqual({ status: 200, body: { result: "started" } });
    await expect
      .poll(() => f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id='c'").get())
      .toEqual({ stage: "done" });
  });
});
