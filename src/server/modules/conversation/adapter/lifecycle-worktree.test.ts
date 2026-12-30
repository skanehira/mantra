import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startRunnerApp } from "../../../../runner/app";
import type { PublicConversation } from "../../../../shared/conversation/api";
import { unavailableRunnerError } from "../../../../shared/ipc";
import { openDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import { directoriesIn, testEnvironment } from "../../../../test/directories";
import { FakeGit } from "../../../../test/fake-git";
import { fakeImplementationGit } from "../../../../test/fake-implementation-git";
import { createApp } from "../../../app";
import { RunnerLink } from "../../../runner-link";
import { incomingWith } from "../../identity/test-support";
import { createWorkspaceAgent } from "../../workspace/adapter/worktree-conversation-test-support";
import { createWorktreeDependencies } from "../../workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "../../workspace/adapter/conversation-workspace-port";
import { WorktreePreparationRunner } from "../../workspace/adapter/worktree-preparation-runner";
import { createConversationDependencies } from "./dependencies";
import { createLifecycleDependencies } from "./lifecycle-dependencies";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const closedAt = Date.parse("2026-12-06T22:40:00Z");
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture() {
  const home = realpathSync(createTempHome());
  const project = join(home, "project");
  const fake = new FakeGit();
  fake.init(project, { message: "Initial" });
  const serverDb = openMigratedDatabase(home);
  const runnerDb = openDatabase(directoriesIn(home));
  serverDb.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','Project',?,'main','w')",
    )
    .run(project);
  const environment = testEnvironment(home);
  const sdk = createWorkspaceAgent("scripted");
  const runner = await startRunnerApp({
    database: runnerDb,
    agent: sdk.agent,
    environment,
    log: () => {},
    git: () => ({ ...fake.runnerPorts(), implementation: fakeImplementationGit(fake, project) }),
  });
  let connected = false;
  let lifecycle: ReturnType<typeof createLifecycleDependencies> | undefined;
  const link = new RunnerLink({
    socket: environment.socket,
    log: () => {},
    notice: (notice) => {
      if (notice.kind === "merge_completed")
        void lifecycle?.mergeCleanup?.processConversation(notice.conversation_id);
    },
    connection: (value) => {
      connected = value;
      if (value) void lifecycle?.mergeCleanup?.processPending();
    },
  });
  let linked = true;
  const disconnect = () => {
    if (!linked) return;
    linked = false;
    link.stop();
  };
  const logs: { conversationId?: string; message: string }[] = [];
  const inboxChanges: string[][] = [];
  const workspaceChanged: string[][] = [];
  const lifecycleChanged: { projectId: string; conversationIds: string[] }[] = [];
  let beforeComplete: (() => void) | undefined;
  const worktrees = createWorktreeDependencies(() => serverDb, {
    git: fake.worktreePort(),
    inboxChanged: (projectIds) => inboxChanges.push(projectIds),
  });
  const preparation = new WorktreePreparationRunner({
    database: () => serverDb,
    git: fake.worktreePort(),
    now: () => closedAt,
    schedule: (callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      return () => clearTimeout(timer);
    },
    changed: () => {},
    deliver: async (conversationId) => {
      await link.forward(
        "POST",
        `/conversations/${encodeURIComponent(conversationId)}/queue/deliver`.replace(
          "conversations",
          "conversations",
        ),
      );
    },
    serial: (_id, run) => run(),
  });
  lifecycle = createLifecycleDependencies({
    database: () => serverDb,
    now: () => closedAt,
    runner: {
      forward: async (method, path, input) => {
        if (path.endsWith("/release/complete")) beforeComplete?.();
        return link.forward(method, path, input);
      },
    },
    git: fake.closingPort(),
    workspace: createConversationWorkspacePort(worktrees),
    log: (entry) => logs.push({ conversationId: entry.conversation_id, message: entry.message }),
    withdraw: async () => {},
    changed: (projectId, ids) => lifecycleChanged.push({ projectId, conversationIds: ids }),
    conversationChanged: () => {},
    workspaceChanged: (ids) => workspaceChanged.push(ids),
  });
  const app = createApp({
    build: "test",
    conversations: {
      ...createConversationDependencies({
        sqlite: serverDb.sqlite,
        runner: link,
        id: () => "image",
        now: () => closedAt,
        changed: () => {},
        reopened: () => {},
      }),
      inboxChanged: () => {},
    },
    worktrees,
    worktreePreparation: preparation,
    lifecycle,
  });
  cleanups.push(async () => {
    await preparation.shutdown();
    disconnect();
    await runner.shutdown();
    await sdk.dispose();
    runnerDb.close();
    serverDb.close();
    removeTempHome(home);
  });
  link.start();
  await expect.poll(() => connected).toBe(true);

  async function request<T = unknown>(method: string, path: string, input?: unknown) {
    const response = await app.request(
      `/api${path}`,
      {
        method,
        ...(input === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(input) }),
      },
      incomingWith("127.0.0.1", 1),
    );
    return { status: response.status, body: (await response.json()) as T };
  }
  async function send(id: string, text: string, state = "idle") {
    const response = await request("POST", `/conversations/${id}/messages`, {
      text,
      clientMessageId: text,
      images: [],
      mode: "send",
    });
    expect(response.status).toBe(202);
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe(state);
  }
  async function start(
    workspace: { kind: "new_worktree"; name: string } | { kind: "worktree"; worktreeId: string },
  ) {
    const response = await request<{ conversation: PublicConversation }>("POST", "/conversations", {
      projectId: "p",
      workspace,
    });
    expect(response.status).toBe(201);
    const conversation = response.body.conversation;
    if (workspace.kind === "new_worktree")
      await expect
        .poll(
          () =>
            (
              serverDb.sqlite
                .prepare("SELECT state FROM worktree_preparations WHERE conversation_id=?")
                .get(conversation.id) as { state: string } | undefined
            )?.state,
        )
        .toBe("ready");
    await send(conversation.id, `${conversation.id} の最初の指示`);
    return {
      id: conversation.id,
      path: conversation.cwd,
      worktreeId: conversation.worktree!.id,
    };
  }
  const close = (id: string) =>
    request("POST", `/conversations/${id}/withdraw`, { stopIfWorking: false });
  const complete = (id: string, stopIfWorking = false) =>
    request("POST", `/conversations/${id}/complete`, { stopIfWorking });
  const conversationRow = (id: string) =>
    serverDb.sqlite.prepare("SELECT cwd, worktree_id, stage FROM conversations WHERE id=?").get(id);
  const restoreRow = (id: string) =>
    serverDb.sqlite
      .prepare("SELECT cwd, worktree_id, removed_worktree_id FROM conversations WHERE id=?")
      .get(id) as { cwd: string; worktree_id: string | null; removed_worktree_id: string | null };
  const liveWorktrees = () =>
    serverDb.sqlite
      .prepare(
        "SELECT path, branch, origin, branch_created FROM worktrees WHERE removed_at IS NULL",
      )
      .all();
  const removedAt = (worktreeId: string) =>
    serverDb.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id=?").get(worktreeId);
  const eventCount = (id: string) =>
    serverDb.sqlite
      .prepare("SELECT COUNT(*) AS count FROM conversation_events WHERE conversation_id=?")
      .get(id);
  const stageRow = (id: string) =>
    serverDb.sqlite
      .prepare("SELECT stage, cwd, worktree_id, removed_worktree_id FROM conversations WHERE id=?")
      .get(id) as {
      stage: string | null;
      cwd: string;
      worktree_id: string | null;
      removed_worktree_id: string | null;
    };
  const requestAt = (id: string) =>
    (
      serverDb.sqlite
        .prepare(
          "SELECT cleanup_requested_at AS at FROM conversation_merge_approvals WHERE conversation_id=?",
        )
        .get(id) as { at: number | null } | undefined
    )?.at ?? null;
  const markMerged = (
    chat: { id: string; path: string; worktreeId: string },
    options: { commit?: string } = {},
  ) => {
    const record = serverDb.sqlite
      .prepare("SELECT branch FROM worktrees WHERE id=?")
      .get(chat.worktreeId) as { branch: string };
    serverDb.sqlite
      .prepare(
        "UPDATE conversations SET stage='done', stage_changed_at=?, stage_manual=0 WHERE id=?",
      )
      .run(closedAt, chat.id);
    serverDb.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals
           (conversation_id,worktree_id,branch,"commit",issues,created_at,merged_at,cleanup_requested_at)
         VALUES (?,?,?,?, '[]', 100, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET
           merged_at = excluded.merged_at,
           cleanup_requested_at = excluded.cleanup_requested_at`,
      )
      .run(
        chat.id,
        chat.worktreeId,
        record.branch,
        options.commit ?? fake.head(chat.path),
        closedAt,
        closedAt,
      );
  };
  return {
    project,
    fake,
    serverDb,
    sdk,
    request,
    send,
    start,
    close,
    complete,
    conversationRow,
    restoreRow,
    liveWorktrees,
    runner,
    lifecycle: lifecycle!,
    logs,
    inboxChanges,
    workspaceChanged,
    lifecycleChanged,
    markMerged,
    requestAt,
    stageRow,
    forward: (method: string, path: string, input?: unknown) => link.forward(method, path, input),
    removedAt,
    eventCount,
    async disconnect() {
      disconnect();
      await expect.poll(() => connected).toBe(false);
    },
    async reconnect() {
      linked = true;
      link.start();
      await expect.poll(() => connected).toBe(true);
    },
    beforeComplete(callback: () => void) {
      beforeComplete = callback;
    },
  };
}

it("（US-076）未コミットの変更と未 push のコミットが無い worktree で動く会話を完了にすると、worktree とアプリが作ったブランチが消え、会話の内容は残る", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "chat-20261206-2229" });
  const events = f.eventCount(chat.id);

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "chat-20261206-2229",
        result: "removed",
        message: null,
        keptBranch: null,
      },
    },
  });

  expect(f.fake.worktreePaths(f.project)).not.toContain(chat.path);
  expect(f.fake.branches(f.project)).toEqual(["main"]);
  expect(f.removedAt(chat.worktreeId)).toEqual({ removed_at: expect.any(Number) });
  expect(f.conversationRow(chat.id)).toEqual({
    cwd: f.project,
    worktree_id: null,
    stage: "done",
  });
  expect(f.eventCount(chat.id)).toEqual(events);
});

it("AI が作った会話の worktree は、その会話を閉じると通常の会話と同じ条件で消え、元の会話を閉じても作った会話の作業は続く", async () => {
  const f = await fixture();
  const started = await f.request<{ conversation: PublicConversation }>("POST", "/conversations", {
    projectId: "p",
    workspace: { kind: "project" },
  });
  expect(started.status).toBe(201);
  const sourceId = started.body.conversation.id;
  await f.send(sourceId, "first-hold", "working");
  const tool = f.runner.runtime.tools
    .all("chat")
    .find((entry) => entry.name === "create_conversation")!;
  const created = await tool.handler(
    { title: "#12 予約の重複を直す", instruction: "first-hold" },
    { conversationId: sourceId, projectId: "p" },
  );
  expect(created.isError).toBe(false);
  const answer = JSON.parse(created.text) as { conversation_id: string; worktree: string };
  const path = join(f.project, ".claude", "worktrees", answer.worktree);
  expect(f.fake.worktreePaths(f.project)).toContain(path);
  const target = f.runner.runtime.store.get(answer.conversation_id)!;
  expect(target.runState).toBe("working");

  const closedSource = await f.request("POST", `/conversations/${sourceId}/withdraw`, {
    stopIfWorking: true,
  });
  expect(closedSource.status).toBe(200);
  expect(f.runner.runtime.store.get(answer.conversation_id)).toMatchObject({
    runState: "working",
    ended: false,
  });
  expect(f.fake.worktreePaths(f.project)).toContain(path);
  expect(f.fake.branches(f.project)).toContain(answer.worktree);

  const closedTarget = await f.request<{
    worktree: { name: string; result: string; message: string | null; keptBranch: string | null };
  }>("POST", `/conversations/${answer.conversation_id}/complete`, { stopIfWorking: true });
  expect(closedTarget.status).toBe(200);
  expect(closedTarget.body.worktree).toEqual({
    name: answer.worktree,
    result: "removed",
    message: null,
    keptBranch: null,
  });
  expect(f.fake.worktreePaths(f.project)).not.toContain(path);
  expect(f.fake.branches(f.project)).toEqual(["main"]);
  expect(f.removedAt(target.worktreeId!)).toEqual({ removed_at: expect.any(Number) });
});

it.each([
  {
    label: "未コミットの変更",
    prepare: (fake: FakeGit, path: string) => fake.edit(path, "src/a.ts"),
    message: "未コミットの変更があるため消していません (src/a.ts)",
  },
  {
    label: "未 push のコミット",
    prepare: (fake: FakeGit, path: string) => fake.commit(path, "手元だけの変更", { "a.ts": "a" }),
    message: "未 push のコミットがあるため消していません",
  },
])(
  "（US-076）$label がある worktree で動く会話を完了にすると、会話は完了になり、worktree は残り、残した理由が返る",
  async ({ prepare, message }) => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "kept" });
    prepare(f.fake, chat.path);

    expect(await f.complete(chat.id)).toEqual({
      status: 200,
      body: {
        stageChangedAt: closedAt,
        worktree: { name: "kept", result: "blocked", message, keptBranch: null },
      },
    });

    expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
    expect(f.conversationRow(chat.id)).toEqual({
      cwd: chat.path,
      worktree_id: chat.worktreeId,
      stage: "done",
    });
  },
);

it("`:status done` で未コミットの変更を残した worktree の理由をログに残す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "status-kept" });
  f.fake.edit(chat.path, "src/a.ts");

  expect(await f.request("PUT", `/conversations/${chat.id}/status`, { status: "done" })).toEqual({
    status: 200,
    body: {
      status: "done",
      worktree: {
        name: "status-kept",
        result: "blocked",
        message: "未コミットの変更があるため消していません (src/a.ts)",
        keptBranch: null,
      },
    },
  });
  expect(f.logs).toEqual([
    {
      conversationId: chat.id,
      message:
        "worktree status-kept は残しました: 未コミットの変更があるため消していません (src/a.ts)",
    },
  ]);
});

it("worktree の中で別のブランチに切り替え、アプリが作ったブランチに既定ブランチに入っていない変更を残して会話を完了にすると、worktree は消え、そのブランチはローカルにもリモートにも残り、残した理由が表示される", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "kept-branch" });
  const head = f.fake.commit(chat.path, "未マージの作業", { "work.ts": "draft\n" });
  f.fake.pushCommit(f.project, "kept-branch", head);
  f.fake.checkout(chat.path, { branch: "other" });
  f.fake.reset(chat.path, "refs/heads/main");

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "kept-branch",
        result: "removed",
        message: null,
        keptBranch: { name: "kept-branch", message: "マージされていない変更があるため残しました" },
      },
    },
  });
  expect({
    local: f.fake.branchHead(f.project, "kept-branch"),
    remote: f.fake.remoteHeadOf(f.project, "kept-branch"),
  }).toEqual({ local: head, remote: head });
});

it("git でロックされた worktree で動く会話を閉じると、worktree を残し、ロックの理由を返す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "locked" });
  f.fake.lock(chat.path, "作業中");

  expect(await f.close(chat.id)).toMatchObject({
    body: {
      worktree: {
        name: "locked",
        result: "blocked",
        message: "この worktree はロックされています: 作業中",
      },
    },
  });
});

it("閉じた会話をもう一度閉じると、worktree を確かめ直し、変更が無くなっていれば消す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "retry" });
  f.fake.edit(chat.path, "a.ts");
  expect(await f.close(chat.id)).toMatchObject({ body: { worktree: { result: "blocked" } } });
  f.fake.restore(chat.path, "a.ts");

  expect(await f.close(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "retry",
        result: "removed",
        message: null,
        keptBranch: { name: "retry", message: "取り下げではブランチを残します" },
      },
    },
  });
  expect(f.fake.worktreePaths(f.project)).not.toContain(chat.path);
});

it("自動フローの worktree で動く会話を閉じても、その worktree には触れない", async () => {
  const f = await fixture();
  const path = join(f.project, ".claude/worktrees/issue-42");
  f.fake.addWorktree(f.project, path, { branch: "mantra/issue-42", start: "refs/heads/main" });
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('flow','p',?,'mantra/issue-42','flow')",
    )
    .run(path);
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,title,cwd,worktree_id,run_state) VALUES ('chat','p','chat','会話',?,'flow','idle')",
    )
    .run(path);

  expect(await f.close("chat")).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(f.fake.worktreePaths(f.project)).toContain(path);
});

it.each(["complete", "withdraw"] as const)(
  "（US-076）終了していないほかの会話が使う worktree は、会話を %s にしても残る",
  async (operation) => {
    const f = await fixture();
    const first = await f.start({ kind: "new_worktree", name: "shared" });
    await f.start({ kind: "worktree", worktreeId: first.worktreeId });

    expect(operation === "complete" ? await f.complete(first.id) : await f.close(first.id)).toEqual(
      {
        status: 200,
        body: {
          stageChangedAt: closedAt,
          worktree: { name: "shared", result: "shared", message: null, keptBranch: null },
        },
      },
    );

    expect(f.fake.worktreePaths(f.project)).toContain(first.path);
  },
);

it("（US-076）アプリが作った worktree で動く会話を取り下げると、worktree は消え、アプリが作ったブランチは残り、残したことが返る", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "withdraw-kept" });

  expect(await f.close(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "withdraw-kept",
        result: "removed",
        message: null,
        keptBranch: { name: "withdraw-kept", message: "取り下げではブランチを残します" },
      },
    },
  });
  expect(f.fake.worktreePaths(f.project)).not.toContain(chat.path);
  expect(f.fake.branches(f.project)).toContain("withdraw-kept");
  expect(f.conversationRow(chat.id)).toEqual({
    cwd: f.project,
    worktree_id: null,
    stage: "withdrawn",
  });
});

it("取り下げではアプリが作っていない worktree を消さず、worktree は null を返す", async () => {
  const f = await fixture();
  const external = join(f.project, "..", "external-worktree");
  f.fake.addWorktree(f.project, external, { branch: "external", start: "refs/heads/main" });
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('external','p',?,'external','user')",
    )
    .run(external);
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,title,cwd,worktree_id,run_state) VALUES ('chat','p','chat','会話',?,'external','idle')",
    )
    .run(external);

  expect(await f.close("chat")).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(f.fake.worktreePaths(f.project)).toContain(external);
  expect(f.removedAt("external")).toEqual({ removed_at: null });
});

it("（US-076）設計完了の会話は、実装の会話が引き継いで使っているあいだは worktree が残る", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "design-shared" });
  f.serverDb.sqlite
    .prepare(
      "UPDATE conversations SET stage='design_completed', stage_changed_at=?, stage_manual=0 WHERE id=?",
    )
    .run(closedAt, chat.id);
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,title,cwd,worktree_id,run_state,stage) VALUES ('impl','p','chat','実装の会話',?,?,'idle','implement')",
    )
    .run(chat.path, chat.worktreeId);

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: { name: "design-shared", result: "shared", message: null, keptBranch: null },
    },
  });
  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
});

it("（US-076）設計完了で実装の会話が worktree を引き継がないときは、完了にしたときと同じ条件で消える", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "design-alone" });
  f.serverDb.sqlite
    .prepare(
      "UPDATE conversations SET stage='design_completed', stage_changed_at=?, stage_manual=0 WHERE id=?",
    )
    .run(closedAt, chat.id);

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: { name: "design-alone", result: "removed", message: null, keptBranch: null },
    },
  });
  expect(f.fake.worktreePaths(f.project)).not.toContain(chat.path);
  expect(f.conversationRow(chat.id)).toEqual({
    cwd: f.project,
    worktree_id: null,
    stage: "design_completed",
  });
});

it("閉じる会話のスレッドと、閉じたほかの会話のスレッドは、worktree を使う会話に数えない", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "with-thread" });
  const insert = f.serverDb.sqlite.prepare(
    "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,title,cwd,worktree_id,run_state,closed_at,stage,stage_changed_at,stage_manual) VALUES (?,'p',?,?,?,?,?,'idle',?,?,?,?)",
  );
  insert.run(
    "thread",
    "thread",
    chat.id,
    "スレッド",
    chat.path,
    chat.worktreeId,
    null,
    null,
    null,
    0,
  );
  insert.run(
    "closed-chat",
    "chat",
    null,
    "終了した会話",
    chat.path,
    chat.worktreeId,
    null,
    "done",
    1,
    1,
  );
  insert.run(
    "closed-thread",
    "thread",
    "closed-chat",
    "終了した会話のスレッド",
    chat.path,
    chat.worktreeId,
    null,
    null,
    null,
    0,
  );

  expect(await f.close(chat.id)).toMatchObject({ body: { worktree: { result: "removed" } } });
});

it.each([
  {
    label: "プロジェクトのディレクトリで動く開いた会話があっても、worktree を消す",
    thread: false,
    result: "removed",
  },
  {
    label: "開いた会話のスレッドが閉じる会話の worktree で動いていれば、worktree を残す",
    thread: true,
    result: "shared",
  },
])("同じプロジェクトに$label", async ({ thread, result }) => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "neighbor" });
  const insert = f.serverDb.sqlite.prepare(
    "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,title,cwd,worktree_id,run_state) VALUES (?,'p',?,?,?,?,?,'idle')",
  );
  insert.run("other", "chat", null, "ほかの会話", f.project, null);
  if (thread)
    insert.run(
      "other-thread",
      "thread",
      "other",
      "ほかの会話のスレッド",
      chat.path,
      chat.worktreeId,
    );

  expect(await f.close(chat.id)).toMatchObject({ body: { worktree: { result } } });
  expect(f.fake.worktreePaths(f.project).includes(chat.path)).toBe(thread);
});

it("生きている裏のタスクを残して閉じた会話の worktree は残し、その理由を返す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "background" });
  f.serverDb.sqlite
    .prepare("UPDATE conversations SET background_tasks=1, background_wait=? WHERE id=?")
    .run(
      JSON.stringify({
        tasks: [{ kind: "command", alive: true, started_at: 1, last_activity_at: null }],
      }),
      chat.id,
    );

  expect(await f.close(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "background",
        result: "blocked",
        message: "裏の作業が動いているため消していません",
        keptBranch: null,
      },
    },
  });
  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
});

it("worktree の排他を取れないときは、閉じても worktree を残し、確かめられなかったことを返す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "busy" });
  const lease = createWorktreeActivity(f.serverDb.directories.state)
    .acquire([chat.worktreeId])
    ._unsafeUnwrap();
  try {
    expect(await f.close(chat.id)).toEqual({
      status: 200,
      body: {
        stageChangedAt: closedAt,
        worktree: { name: "busy", result: "unknown", message: null, keptBranch: null },
      },
    });
  } finally {
    lease.release();
  }
  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
});

it("確かめる前に開き直された会話は、worktree を残して null を返す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "reopened" });
  f.beforeComplete(() => {
    f.serverDb.sqlite
      .prepare("UPDATE conversations SET stage='reply', stage_manual=0 WHERE id=?")
      .run(chat.id);
  });

  expect(await f.close(chat.id)).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
});

it("（US-048）会話を削除すると、その会話の worktree も、閉じたときと同じ条件で消える", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "deleted" });

  expect(await f.request("DELETE", `/conversations/${chat.id}`)).toEqual({
    status: 200,
    body: { deleted: [chat.id] },
  });

  expect(f.fake.worktreePaths(f.project)).not.toContain(chat.path);
  expect(f.fake.branches(f.project)).toEqual(["main"]);
  expect(f.removedAt(chat.worktreeId)).toEqual({ removed_at: expect.any(Number) });
});

it("ランナーにつながらず会話を削除できなかったときは、worktree を消さない", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "undeleted" });
  await f.disconnect();

  expect(await f.request("DELETE", `/conversations/${chat.id}`)).toEqual({
    status: 503,
    body: { error: unavailableRunnerError },
  });

  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
  expect(f.conversationRow(chat.id)).toEqual({
    cwd: chat.path,
    worktree_id: chat.worktreeId,
    stage: null,
  });
});

it("生きている裏のタスクを残して削除した会話の worktree は残す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "deleted-background" });
  f.serverDb.sqlite
    .prepare("UPDATE conversations SET background_tasks=1, background_wait=? WHERE id=?")
    .run(
      JSON.stringify({
        tasks: [{ kind: "command", alive: true, started_at: 1, last_activity_at: null }],
      }),
      chat.id,
    );

  expect(await f.request("DELETE", `/conversations/${chat.id}`)).toEqual({
    status: 200,
    body: { deleted: [chat.id] },
  });

  expect(f.fake.worktreePaths(f.project)).toContain(chat.path);
});

it("（US-048）worktree を消した会話に続きを送ると、同じ場所に既定ブランチの最新から worktree が作り直され、その中で会話が再開する", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "resumed" });
  expect(await f.complete(chat.id)).toMatchObject({ body: { worktree: { result: "removed" } } });
  const latest = f.fake.commit(f.project, "終えたあとに既定ブランチへ入った変更");

  await f.send(chat.id, "続きをお願いします");

  const row = f.restoreRow(chat.id);
  expect({
    head: f.fake.head(chat.path),
    branch: f.fake.currentBranch(chat.path),
    opened: f.sdk.opened.at(-1),
    row,
    stage: (f.conversationRow(chat.id) as { stage: string | null }).stage,
    worktrees: f.liveWorktrees(),
  }).toEqual({
    head: latest,
    branch: "resumed",
    opened: expect.objectContaining({ cwd: chat.path, resume: true }),
    row: { cwd: chat.path, worktree_id: expect.any(String), removed_worktree_id: null },
    stage: "reply",
    worktrees: [{ path: chat.path, branch: "resumed", origin: "user", branch_created: 1 }],
  });
  expect(row.worktree_id).not.toBe(chat.worktreeId);
});

it.each([
  { label: "手元のブランチ", leave: (f: Fixture) => f.fake.branch(f.project, "resumed") },
  {
    label: "リモートのブランチ",
    leave: (f: Fixture) => f.fake.setRemoteRef(f.project, "resumed", f.fake.head(f.project)),
  },
])(
  "消した worktree と同じ名前の $label が残っていれば、-2 の付いたブランチで同じ場所に作り直す",
  async ({ leave }) => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "resumed" });
    await f.complete(chat.id);
    leave(f);

    await f.send(chat.id, "続きをお願いします");

    expect({
      branch: f.fake.currentBranch(chat.path),
      cwd: f.restoreRow(chat.id).cwd,
    }).toEqual({ branch: "resumed-2", cwd: chat.path });
  },
);

it("同じパスにほかのフォルダがあって作り直せなければ、プロジェクトのディレクトリで再開し、作り直しの印を残す", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "occupied" });
  await f.complete(chat.id);
  mkdirSync(chat.path, { recursive: true });
  writeFileSync(join(chat.path, "note.txt"), "開発者のファイル");

  await f.send(chat.id, "続きをお願いします");
  const thread = (
    await f.runner.runtime.fork(chat.id, { title: "スレッド", kind: "thread" })
  )._unsafeUnwrap().conversationId;

  expect({
    opened: f.sdk.opened.at(-1),
    row: f.restoreRow(chat.id),
    thread: f.restoreRow(thread),
    note: readFileSync(join(chat.path, "note.txt"), "utf8"),
  }).toEqual({
    opened: expect.objectContaining({ cwd: f.project, resume: true }),
    row: { cwd: f.project, worktree_id: null, removed_worktree_id: chat.worktreeId },
    thread: { cwd: f.project, worktree_id: null, removed_worktree_id: chat.worktreeId },
    note: "開発者のファイル",
  });
});

describe("結合 (作り直し)", () => {
  function addThread(f: Fixture, parent: string, removedWorktreeId: string) {
    f.serverDb.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,title,cwd,removed_worktree_id) VALUES ('thread','p','thread',?,'スレッド',?,?)",
      )
      .run(parent, f.project, removedWorktreeId);
  }

  it("元の会話とスレッドに同じ印があり、続けて送ると、worktree が 1 つだけでき、両方がそこへ戻る", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "shared-restore" });
    await f.complete(chat.id);
    addThread(f, chat.id, chat.worktreeId);

    await f.send(chat.id, "元の会話の続き");
    await f.send("thread", "スレッドの続き");

    const restored = f.restoreRow(chat.id).worktree_id;
    expect({
      worktrees: f.liveWorktrees(),
      chat: f.restoreRow(chat.id),
      thread: f.restoreRow("thread"),
    }).toEqual({
      worktrees: [{ path: chat.path, branch: "shared-restore", origin: "user", branch_created: 1 }],
      chat: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
      thread: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
    });
  });

  it("同じパスに記録だけがあり、フォルダも Git の登録も無ければ、古い記録を消した扱いにして作り直す", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "stale-record" });
    await f.complete(chat.id);
    f.serverDb.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,branch_created,origin) VALUES ('stale','p',?,'stale-record',1,'user')",
      )
      .run(chat.path);

    await f.send(chat.id, "続きをお願いします");

    expect({
      stale: f.removedAt("stale"),
      worktrees: f.liveWorktrees(),
      cwd: f.restoreRow(chat.id).cwd,
    }).toEqual({
      stale: { removed_at: expect.any(Number) },
      worktrees: [{ path: chat.path, branch: "stale-record", origin: "user", branch_created: 1 }],
      cwd: chat.path,
    });
  });

  it("印のある会話からストックの質問を送ると、元の会話の worktree が作り直され、スレッドが始まる", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "stocked" });
    await f.complete(chat.id);
    f.serverDb.sqlite
      .prepare(
        "INSERT INTO stock_items (id,conversation_id,kind,text,quote,state) VALUES ('q',?,'question','この関数は何をしますか',?,'stocked')",
      )
      .run(chat.id, JSON.stringify({ kind: "terminal", mode: "line", text: "予約時間" }));

    const response = await f.forward("POST", `/conversations/${chat.id}/stock/send`, {
      kinds: "questions",
      stockIds: ["q"],
    });
    const body = (await response.json()) as { questions: { ok: boolean; threadId?: string }[] };

    const restored = f.restoreRow(chat.id).worktree_id;
    expect({
      status: response.status,
      started: body.questions.map(({ ok }) => ok),
      chat: f.restoreRow(chat.id),
      thread: f.restoreRow(body.questions[0]!.threadId!),
    }).toEqual({
      status: 200,
      started: [true],
      chat: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
      thread: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
    });
  });

  it("同じパスにほかのフォルダがあって作り直せなければ、ストックの質問で始めたスレッドに元の会話の印を写す", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "occupied-stock" });
    await f.complete(chat.id);
    mkdirSync(chat.path, { recursive: true });
    writeFileSync(join(chat.path, "note.txt"), "開発者のファイル");
    f.serverDb.sqlite
      .prepare(
        "INSERT INTO stock_items (id,conversation_id,kind,text,quote,state) VALUES ('q',?,'question','この関数は何をしますか',?,'stocked')",
      )
      .run(chat.id, JSON.stringify({ kind: "terminal", mode: "line", text: "予約時間" }));

    const response = await f.forward("POST", `/conversations/${chat.id}/stock/send`, {
      kinds: "questions",
      stockIds: ["q"],
    });
    const body = (await response.json()) as { questions: { ok: boolean; threadId?: string }[] };

    expect({
      status: response.status,
      started: body.questions.map(({ ok }) => ok),
      thread: f.restoreRow(body.questions[0]!.threadId!),
    }).toEqual({
      status: 200,
      started: [true],
      thread: { cwd: f.project, worktree_id: null, removed_worktree_id: chat.worktreeId },
    });
  });

  it("印のある会話へ、プロジェクトのディレクトリにだけあるファイルを引用した指示を送ると、作り直した worktree のファイルと比べて引用に違うと付ける", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "quoted" });
    await f.complete(chat.id);
    writeFileSync(join(f.project, "a.txt"), "X\n");
    f.serverDb.sqlite
      .prepare(
        "INSERT INTO stock_items (id,conversation_id,kind,text,quote,state) VALUES ('i',?,'instruction','直してください',?,'stocked')",
      )
      .run(
        chat.id,
        JSON.stringify({
          kind: "file",
          mode: "line",
          text: "X",
          path: "a.txt",
          start: { line: 1, col: 0 },
          end: { line: 1, col: 1 },
        }),
      );

    const response = await f.forward("POST", `/conversations/${chat.id}/stock/send`, {
      kinds: "instructions",
      stockIds: ["i"],
    });

    const restored = f.restoreRow(chat.id).worktree_id;
    expect({
      status: response.status,
      chat: f.restoreRow(chat.id),
      text: f.sdk.delivered.at(-1)?.text,
    }).toEqual({
      status: 200,
      chat: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
      text: "a.txt 1 行目 (引用した時点の内容。いまのファイルとは違います)\n> X\n\n直してください",
    });
  });

  it("印のある会話からスレッドを始めると、元の会話の worktree が作り直され、スレッドの作業ディレクトリがそのパスになる", async () => {
    const f = await fixture();
    const chat = await f.start({ kind: "new_worktree", name: "forked" });
    await f.complete(chat.id);

    const thread = (
      await f.runner.runtime.fork(chat.id, { title: "スレッド", kind: "thread" })
    )._unsafeUnwrap().conversationId;

    const restored = f.restoreRow(chat.id).worktree_id;
    expect({ chat: f.restoreRow(chat.id), thread: f.restoreRow(thread) }).toEqual({
      chat: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
      thread: { cwd: chat.path, worktree_id: restored, removed_worktree_id: null },
    });
  });
});

it("CLI の引き継ぎに使った worktree は、最後の別の会話を閉じて引き継いだ会話を削除しても残る", async () => {
  const f = await fixture();
  const imported = await f.start({ kind: "new_worktree", name: "imported" });
  const other = await f.start({ kind: "worktree", worktreeId: imported.worktreeId });
  f.serverDb.sqlite
    .prepare("UPDATE worktrees SET keep_after_conversation=1 WHERE id=?")
    .run(imported.worktreeId);
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO cli_session_imports (id, project_id, agent, source_session_id, fork_session_id, conversation_id, state) VALUES ('import','p','codex','original','fork',?,'imported')",
    )
    .run(imported.id);

  expect(await f.close(imported.id)).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(await f.close(other.id)).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(await f.request("DELETE", `/conversations/${imported.id}`)).toEqual({
    status: 200,
    body: { deleted: [imported.id] },
  });

  expect(f.fake.worktreePaths(f.project)).toContain(imported.path);
  expect(f.removedAt(imported.worktreeId)).toEqual({ removed_at: null });
  expect(
    f.serverDb.sqlite
      .prepare(
        "SELECT state, conversation_id, fork_session_id FROM cli_session_imports WHERE id='import'",
      )
      .get(),
  ).toEqual({ state: "detached", conversation_id: null, fork_session_id: "fork" });
});

it("（US-065）origin のブランチが手元と同じ先端のときは、会話を閉じると worktree とブランチがローカルとリモートから消える", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "remote-clean" });
  f.fake.pushCommit(f.project, "remote-clean", f.fake.branchHead(f.project, "remote-clean")!);

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: { name: "remote-clean", result: "removed", message: null, keptBranch: null },
    },
  });
  expect({
    worktrees: f.fake.worktreePaths(f.project),
    branches: f.fake.branches(f.project),
    remote: f.fake.remoteBranches(f.project),
  }).toEqual({ worktrees: [f.project], branches: ["main"], remote: ["main"] });
});

it("（US-065）アプリが作ったブランチのリモートの先端が手元と違うときは、会話を閉じてもそのブランチはローカルにもリモートにも残り、残した理由が表示される", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "remote-diff" });
  const head = f.fake.branchHead(f.project, "remote-diff")!;
  f.fake.pushCommit(f.project, "remote-diff", head);
  const remote = f.fake.commitOnRemote(f.project, "remote-diff", "リモートの変更");

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "remote-diff",
        result: "removed",
        message: null,
        keptBranch: {
          name: "remote-diff",
          message: "リモートのブランチが手元のブランチと違うため残しました",
        },
      },
    },
  });
  expect({
    local: f.fake.branchHead(f.project, "remote-diff"),
    remote: f.fake.remoteHeadOf(f.project, "remote-diff"),
  }).toEqual({ local: head, remote });
});

it("（US-065）origin に届かないときは、会話を閉じてもブランチをローカルにもリモートにも残し、git の 1 行を添える", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "remote-error" });
  const head = f.fake.branchHead(f.project, "remote-error")!;
  f.fake.pushCommit(f.project, "remote-error", head);
  f.fake.failNext("remoteBranchTip", "fatal: could not read from remote");

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: {
        name: "remote-error",
        result: "removed",
        message: null,
        keptBranch: {
          name: "remote-error",
          message: "ブランチを消せませんでした: fatal: could not read from remote",
        },
      },
    },
  });
  expect({
    local: f.fake.branchHead(f.project, "remote-error"),
    remote: f.fake.remoteHeadOf(f.project, "remote-error"),
  }).toEqual({ local: head, remote: head });
});

it("（US-065）アプリが作っていないブランチで作った worktree を完了にすると、worktree は消え、ブランチは残る", async () => {
  const f = await fixture();
  f.fake.branch(f.project, "existing");
  const chat = await f.start({ kind: "new_worktree", name: "existing" });

  expect(await f.complete(chat.id)).toEqual({
    status: 200,
    body: {
      stageChangedAt: closedAt,
      worktree: { name: "existing", result: "removed", message: null, keptBranch: null },
    },
  });
  expect(f.fake.branches(f.project)).toEqual(["existing", "main"]);
});

it("（US-093）マージが済むと、知らせを受けた画面のサーバーが worktree とアプリが作ったブランチをローカルとリモートから消し、会話は完了の工程のまま残る", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "merged-clean" });
  f.fake.pushCommit(f.project, "merged-clean", f.fake.branchHead(f.project, "merged-clean")!);
  f.markMerged(chat);
  const events = f.eventCount(chat.id);

  f.runner.changes.publish({ kind: "merge_completed", conversation_id: chat.id });
  await expect.poll(() => f.stageRow(chat.id).worktree_id).toBeNull();
  await expect.poll(() => f.requestAt(chat.id)).toBeNull();

  expect({
    worktrees: f.fake.worktreePaths(f.project),
    branches: f.fake.branches(f.project),
    remote: f.fake.remoteBranches(f.project),
    row: f.stageRow(chat.id),
    events: f.eventCount(chat.id),
    workspaceChanged: f.workspaceChanged,
    lifecycleChanged: f.lifecycleChanged,
    inboxChanges: f.inboxChanges.filter((ids) => ids.includes("p")),
  }).toEqual({
    worktrees: [f.project],
    branches: ["main"],
    remote: ["main"],
    row: {
      stage: "done",
      cwd: f.project,
      worktree_id: null,
      removed_worktree_id: chat.worktreeId,
    },
    events,
    workspaceChanged: [[chat.id]],
    lifecycleChanged: [{ projectId: "p", conversationIds: [chat.id] }],
    inboxChanges: [["p"]],
  });
});

it("（US-093）設計完了の工程で開いている設計の会話があっても、実装のマージが済むと worktree とブランチは消え、設計の会話の作業ディレクトリはプロジェクトのディレクトリに移る", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "design-shared" });
  const insert = f.serverDb.sqlite.prepare(
    "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,title,cwd,worktree_id,run_state,stage) VALUES (?,'p',?,?,?,?,?,'idle',?)",
  );
  insert.run("design", "chat", null, "設計の会話", chat.path, chat.worktreeId, "design_completed");
  insert.run("thread", "thread", "design", "スレッド", chat.path, chat.worktreeId, null);
  f.markMerged(chat);

  f.runner.changes.publish({ kind: "merge_completed", conversation_id: chat.id });
  await expect.poll(() => f.stageRow(chat.id).worktree_id).toBeNull();

  expect({
    worktrees: f.fake.worktreePaths(f.project),
    branches: f.fake.branches(f.project),
    design: f.stageRow("design"),
    thread: f.stageRow("thread"),
  }).toEqual({
    worktrees: [f.project],
    branches: ["main"],
    design: {
      stage: "design_completed",
      cwd: f.project,
      worktree_id: null,
      removed_worktree_id: chat.worktreeId,
    },
    thread: {
      stage: null,
      cwd: f.project,
      worktree_id: null,
      removed_worktree_id: chat.worktreeId,
    },
  });
});

it("（US-093）マージが済んだあと、片付ける前に開発者が会話に入力を送ると、worktree とブランチは消えない", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "input-keeps" });
  f.markMerged(chat);

  await f.send(chat.id, "続きをお願いします");

  expect({ stage: f.stageRow(chat.id).stage, request: f.requestAt(chat.id) }).toEqual({
    stage: "reply",
    request: null,
  });
  f.runner.changes.publish({ kind: "merge_completed", conversation_id: chat.id });
  await f.lifecycle.mergeCleanup!.processConversation(chat.id);
  expect({
    worktrees: f.fake.worktreePaths(f.project),
    branches: f.fake.branches(f.project),
    row: f.stageRow(chat.id),
  }).toEqual({
    worktrees: [f.project, chat.path],
    branches: ["input-keeps", "main"],
    row: {
      stage: "reply",
      cwd: chat.path,
      worktree_id: chat.worktreeId,
      removed_worktree_id: null,
    },
  });
});

it("（US-093）マージが済んで片付ける前に画面のサーバーが止まったときは、つなぎ直したあとに worktree とブランチが消える", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "reconnect-clean" });
  f.markMerged(chat);

  await f.disconnect();
  await f.reconnect();

  await expect.poll(() => f.stageRow(chat.id).worktree_id).toBeNull();
  expect({
    worktrees: f.fake.worktreePaths(f.project),
    branches: f.fake.branches(f.project),
    request: f.requestAt(chat.id),
  }).toEqual({ worktrees: [f.project], branches: ["main"], request: null });
});

it("（US-093）マージが済んだときの片付けが worktree の排他を持っているあいだに開発者が入力を送ると、送信は断られ、そのあと送り直すと worktree を作り直して届く", async () => {
  const f = await fixture();
  const chat = await f.start({ kind: "new_worktree", name: "busy-clean" });
  f.markMerged(chat);
  const lease = createWorktreeActivity(f.serverDb.directories.state)
    .acquire([chat.worktreeId])
    ._unsafeUnwrap();

  const busy = await f.request("POST", `/conversations/${chat.id}/messages`, {
    text: "続きをお願いします",
    clientMessageId: "busy-1",
    images: [],
    mode: "send",
  });
  lease.release();

  expect(busy).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を削除しています。完了してから、もう一度操作してください",
      },
    },
  });
  f.runner.changes.publish({ kind: "merge_completed", conversation_id: chat.id });
  await expect.poll(() => f.stageRow(chat.id).worktree_id).toBeNull();
  await f.send(chat.id, "続きをお願いします");
  const restored = f.restoreRow(chat.id);
  expect({
    cwd: restored.cwd,
    worktree: restored.worktree_id === chat.worktreeId ? "old" : "new",
    removed_worktree_id: restored.removed_worktree_id,
    branch: f.fake.currentBranch(chat.path),
    opened: f.sdk.opened.at(-1)?.cwd,
  }).toEqual({
    cwd: chat.path,
    worktree: "new",
    removed_worktree_id: null,
    branch: "busy-clean",
    opened: chat.path,
  });
});

it("（US-093）マージが済んだときの片付けでブランチを残したときは、画面に新しいメッセージを出さず、画面のサーバーのログに理由を残す", async () => {
  const f = await fixture();
  f.fake.addRemote(f.project);
  const chat = await f.start({ kind: "new_worktree", name: "kept-clean" });
  const head = f.fake.commit(chat.path, "未マージの作業", { "work.ts": "draft\n" });
  f.fake.pushCommit(f.project, "kept-clean", head);
  f.fake.checkout(chat.path, { branch: "other" });
  f.fake.reset(chat.path, "refs/heads/main");
  f.markMerged(chat, { commit: f.fake.branchHead(f.project, "main")! });
  const events = f.eventCount(chat.id);

  f.runner.changes.publish({ kind: "merge_completed", conversation_id: chat.id });
  await expect.poll(() => f.stageRow(chat.id).worktree_id).toBeNull();

  expect({
    worktrees: f.fake.worktreePaths(f.project),
    local: f.fake.branchHead(f.project, "kept-clean"),
    remote: f.fake.remoteHeadOf(f.project, "kept-clean"),
    events: f.eventCount(chat.id),
    logs: f.logs
      .filter(({ conversationId }) => conversationId === chat.id)
      .map(({ message }) => message),
  }).toEqual({
    worktrees: [f.project],
    local: head,
    remote: head,
    events,
    logs: [
      "マージが済んだときの片付けでブランチ kept-clean は残しました: マージされていない変更があるため残しました",
      "マージが済んだときの片付けで worktree を消しました。",
    ],
  });
});
