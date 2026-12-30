import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { startRunnerApp } from "../../../../runner/app";
import type { PublicConversation } from "../../../../shared/conversation/api";
import { openDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  toolResultContent,
} from "../../../../shared/db/test-helpers";
import { createApp } from "../../../app";
import { RunnerLink } from "../../../runner-link";
import { incomingWith } from "../../identity/test-support";
import {
  createWorkspaceAgent,
  WorkspaceClock,
} from "../../workspace/adapter/worktree-conversation-test-support";
import { createWorktreeDependencies } from "../../workspace/adapter/worktree-dependencies";
import { WorktreePreparationRunner } from "../../workspace/adapter/worktree-preparation-runner";
import { createProjectDependencies } from "../../workspace/adapter/project-dependencies";
import { FakeGit } from "../../../../test/fake-git";
import { createConversationDependencies } from "./dependencies";
import { directoriesIn, testEnvironment } from "../../../../test/directories";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(options: { git?: (fake: FakeGit) => void } = {}) {
  const home = realpathSync(createTempHome());
  const project = join(home, "project");
  const fake = new FakeGit();
  fake.init(project, { message: "Initial" });
  options.git?.(fake);

  const serverDb = openMigratedDatabase(home);
  const runnerDb = openDatabase(directoriesIn(home));
  serverDb.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','Project',?,'main','w')",
    )
    .run(project);
  const environment = testEnvironment(home);
  const sdk = createWorkspaceAgent("scripted");
  const clock = new WorkspaceClock();
  const date = new Date(2026, 10, 26, 10, 30);
  const runner = await startRunnerApp({
    database: runnerDb,
    agent: sdk.agent,
    environment,
    clock,
    log: () => {},
  });
  let connected = false;
  const link = new RunnerLink({
    socket: environment.socket,
    log: () => {},
    notice: () => {},
    connection: (value) => {
      connected = value;
    },
  });
  const worktrees = createWorktreeDependencies(() => serverDb, {
    now: () => date.getTime(),
    inboxChanged: () => {},
    git: fake.worktreePort(),
  });
  const preparation = new WorktreePreparationRunner({
    database: () => serverDb,
    git: fake.worktreePort(),
    now: clock.now,
    schedule: (callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      return () => clearTimeout(timer);
    },
    changed: () => {},
    deliver: async (conversationId) => {
      await link.forward(
        "POST",
        `/conversations/${encodeURIComponent(conversationId)}/queue/deliver`,
      );
    },
    serial: (_id, run) => run(),
  });
  const app = createApp({
    build: "test",
    conversations: {
      ...createConversationDependencies({
        sqlite: serverDb.sqlite,
        runner: link,
        id: () => "image",
        now: clock.now,
        changed: () => {},
        reopened: () => {},
      }),
      inboxChanged: () => {},
    },
    worktrees,
    worktreePreparation: preparation,
    projects: createProjectDependencies(() => serverDb, {
      runner: () => link,
      changed: () => {},
      git: fake.projectPort(),
      home,
      id: () => "registered",
      worktreePreparations: {
        abortProject: (projectId) => preparation.abortProject(projectId),
      },
    }),
  });

  cleanups.push(async () => {
    await preparation.shutdown();
    link.stop();
    sdk.delayClose((finish) => finish());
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
    const body: unknown = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : await response.text();
    return { status: response.status, body: body as T };
  }

  async function start(workspace: {
    kind: "project" | "new_worktree" | "worktree";
    name?: string;
    worktreeId?: string;
  }) {
    return request<{ conversation: PublicConversation }>("POST", "/conversations", {
      projectId: "p",
      workspace,
    });
  }

  async function waitFor(id: string, state: string) {
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe(state);
  }

  function preparationRow(id: string) {
    return serverDb.sqlite
      .prepare(
        "SELECT state, phase, started_at AS startedAt, finished_at AS finishedAt, error, notice FROM worktree_preparations WHERE conversation_id=?",
      )
      .get(id) as
      | {
          state: "preparing" | "ready" | "failed";
          phase: string | null;
          startedAt: number;
          finishedAt: number | null;
          error: string | null;
          notice: string | null;
        }
      | undefined;
  }

  async function waitReady(id: string) {
    await expect.poll(() => preparationRow(id)?.state).not.toBe("preparing");
    return preparationRow(id)!;
  }

  async function send(id: string, text: string) {
    const response = await request("POST", `/conversations/${id}/messages`, {
      text,
      clientMessageId: text,
      images: [],
      mode: "send",
    });
    expect(response.status).toBe(202);
  }

  return {
    serverDb,
    runnerDb,
    fake,
    project,
    runner,
    sdk,
    request,
    start,
    waitFor,
    send,
    preparation,
    preparationRow,
    waitReady,
  };
}

it("名前を付けて新しい worktree で会話を始めると、空の会話の最初の指示がその場所で実行される", async () => {
  const f = await fixture();

  const response = await f.start({ kind: "new_worktree", name: "draft-api" });

  expect(response.status).toBe(201);
  expect(response.body).toMatchObject({ notice: null });
  const c = response.body.conversation;
  expect(await f.waitReady(c.id)).toMatchObject({ state: "ready", phase: null });
  const path = join(f.project, ".claude/worktrees/draft-api");
  const worktree = f.serverDb.sqlite.prepare("SELECT id,path,branch FROM worktrees").get();
  expect(worktree).toEqual({ id: c.worktree?.id, path, branch: "draft-api" });
  expect(c).toMatchObject({
    kind: "chat",
    runState: "idle",
    lastSeq: 0,
    cwd: path,
    worktree: { name: "draft-api", branch: "draft-api" },
  });
  expect(f.runner.runtime.store.get(c.id)).toMatchObject({ cwd: path, worktreeId: c.worktree?.id });
  expect(f.sdk.opened).toEqual([]);
  expect(f.fake.currentBranch(path)).toBe("draft-api");
  await f.send(c.id, "first");
  await f.waitFor(c.id, "idle");
  expect(f.sdk.opened).toMatchObject([{ cwd: path, resume: false }]);
  const toolResult = f.runner.runtime.store
    .events(c.id)
    .find((event) => event.type === "tool_result");
  expect(toolResult?.type).toBe("tool_result");
  if (toolResult?.type === "tool_result")
    expect(toolResultContent(f.runnerDb.sqlite, c.id, toolResult.seq)).toContain(path);
});

it("既定ブランチを取得できなかったときは応答の notice を空にし、作成が終わったあとの会話の準備に注意の文を残す", async () => {
  const f = await fixture();
  f.fake.failNext("fetch", "fatal: unable to access the remote");

  const response = await f.request<{ conversation: PublicConversation; notice: string | null }>(
    "POST",
    "/conversations",
    { projectId: "p", workspace: { kind: "new_worktree", name: "offline" } },
  );

  expect({ status: response.status, notice: response.body.notice }).toEqual({
    status: 201,
    notice: null,
  });
  const prepared = await f.waitReady(response.body.conversation.id);
  expect(prepared).toMatchObject({
    state: "ready",
    notice: "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました",
  });
  const snapshot = await f.request<{
    worktreePreparation: { state: string; notice: string | null };
  }>("GET", `/conversations/${response.body.conversation.id}`);
  expect(snapshot.body.worktreePreparation).toMatchObject({
    state: "ready",
    phase: null,
    notice: "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました",
  });
});

it("名前を省くと、同時刻の未使用の番号で新たなブランチを作る", async () => {
  const f = await fixture();
  f.fake.branch(f.project, "chat-20261126-1030");
  expect((await f.start({ kind: "new_worktree", name: "chat-20261126-1030-2" })).status).toBe(201);

  const response = await f.start({ kind: "new_worktree" });

  expect(response.status).toBe(201);
  expect(response.body.conversation).toMatchObject({
    cwd: join(f.project, ".claude/worktrees/chat-20261126-1030-3"),
    worktree: { name: "chat-20261126-1030-3", branch: "chat-20261126-1030-3" },
  });
  await f.waitReady(response.body.conversation.id);
  expect(
    f.serverDb.sqlite
      .prepare("SELECT branch_created FROM worktrees WHERE branch=?")
      .get("chat-20261126-1030-3"),
  ).toEqual({ branch_created: 1 });
});

it("既存 worktree の ID で会話を始めるとその場所を使い、存在しない ID には会話を作らない", async () => {
  const f = await fixture();
  const first = await f.start({ kind: "new_worktree", name: "existing" });
  expect(first.status).toBe(201);
  await f.waitReady(first.body.conversation.id);
  const target = first.body.conversation.worktree!;

  const response = await f.start({ kind: "worktree", worktreeId: target.id });
  const missing = await f.start({ kind: "worktree", worktreeId: "missing" });

  expect(response.status).toBe(201);
  expect(response.body.conversation).toMatchObject({
    cwd: first.body.conversation.cwd,
    worktree: { id: target.id },
  });
  await f.send(response.body.conversation.id, "existing-first");
  await f.waitFor(response.body.conversation.id, "idle");
  expect(f.sdk.opened).toMatchObject([{ cwd: first.body.conversation.cwd }]);
  expect(missing).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  expect(f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations").get()).toEqual({
    n: 2,
  });
});

it.each(["preparing", "failed"] as const)(
  "準備の状態が %s の worktree の ID を指定すると会話を作らず 404 を返す",
  async (state) => {
    const f = await fixture();
    const created = await f.start({ kind: "new_worktree", name: `blocked-${state}` });
    expect(created.status).toBe(201);
    const id = created.body.conversation.id;
    await f.waitReady(id);
    const target = created.body.conversation.worktree!;
    f.serverDb.sqlite
      .prepare("UPDATE worktree_preparations SET state=? WHERE conversation_id=?")
      .run(state, id);

    const response = await f.start({ kind: "worktree", worktreeId: target.id });

    expect(response).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations").get()).toEqual({
      n: 1,
    });
  },
);

it("Git リポジトリではない場所から worktree を作ると Git の理由を返し、会話を残さない", async () => {
  const f = await fixture();
  const path = join(f.project, "../not-git");
  mkdirSync(path);
  f.serverDb.sqlite.prepare("UPDATE projects SET path=? WHERE id='p'").run(path);
  f.fake.failNext("list", "fatal: not a git repository (or any of the parent directories): .git");

  const response = await f.start({ kind: "new_worktree", name: "fail" });

  expect(response).toMatchObject({
    status: 500,
    body: {
      error: {
        code: "worktree_failed",
        message: expect.stringMatching(/^fatal: .*git repository/i),
      },
    },
  });
  expect(f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations").get()).toEqual({
    n: 0,
  });
});

it("Git のリポジトリでないディレクトリを登録すると、そのディレクトリで会話を始められ、worktree を作って始めると会話を残さない", async () => {
  const f = await fixture();
  const path = join(f.project, "../notes");
  mkdirSync(path);
  f.serverDb.sqlite.exec(
    "INSERT INTO workspaces (id, name, created_at) VALUES ('01J0000000000000000000000W', '仕事', 0)",
  );

  const registered = await f.request("POST", "/projects", {
    workspaceId: "01J0000000000000000000000W",
    path,
  });
  const chat = await f.request<{ conversation: PublicConversation }>("POST", "/conversations", {
    projectId: "registered",
    workspace: { kind: "project" },
  });
  expect(chat.status).toBe(201);
  await f.send(chat.body.conversation.id, "first");
  await f.waitFor(chat.body.conversation.id, "idle");
  const refused = await f.request("POST", "/conversations", {
    projectId: "registered",
    workspace: { kind: "new_worktree", name: "fail" },
  });

  expect(registered).toEqual({
    status: 201,
    body: {
      project: { id: "registered", name: "notes", path, defaultBranch: "" },
      restored: false,
      notes: [],
    },
  });
  expect(chat.body.conversation.cwd).toBe(path);
  expect(f.sdk.opened).toMatchObject([{ cwd: path }]);
  expect(refused).toMatchObject({
    status: 500,
    body: {
      error: {
        code: "worktree_failed",
        message: expect.stringMatching(/^fatal: .*git repository/i),
      },
    },
  });
  expect(
    f.serverDb.sqlite
      .prepare("SELECT COUNT(*) AS n FROM conversations WHERE project_id='registered'")
      .get(),
  ).toEqual({ n: 1 });
});

it("同じ分に名前を省いて会話を始めると、別々の最小空き名で両方の会話が作られる", async () => {
  let checked = 0;
  let resumeBoth: () => void;
  const checkedBoth = new Promise<void>((resolve) => {
    resumeBoth = resolve;
  });
  const f = await fixture({
    git: (fake) =>
      fake.after("branchExists", async (_cwd: string, branch: string) => {
        if (branch !== "chat-20261126-1030") return;
        if (++checked === 2) resumeBoth();
        await checkedBoth;
      }),
  });

  const results = await Promise.all([
    f.start({ kind: "new_worktree" }),
    f.start({ kind: "new_worktree" }),
  ]);

  expect(results.map((result) => result.status)).toEqual([201, 201]);
  const created = results.map(({ body }) => body.conversation);
  for (const { id } of created) expect((await f.waitReady(id)).state).toBe("ready");
  expect(new Set(created.map(({ id }) => id)).size).toBe(2);
  expect(new Set(created.map(({ worktree }) => worktree?.id)).size).toBe(2);
  expect(created.map(({ worktree }) => worktree!.name).sort((a, b) => a.localeCompare(b))).toEqual([
    "chat-20261126-1030",
    "chat-20261126-1030-2",
  ]);
  for (const { id, cwd, worktree } of created) {
    expect(cwd).toBe(join(f.project, ".claude/worktrees", worktree!.name));
    expect(f.runner.runtime.store.get(id)).toMatchObject({ cwd, worktreeId: worktree!.id });
    expect(f.fake.currentBranch(cwd)).toBe(worktree!.name);
  }
});

it("明示名が同じ場合は片方だけが作られ、もう片方は同名の競合を返す", async () => {
  const f = await fixture();

  const results = await Promise.all([
    f.start({ kind: "new_worktree", name: "explicit" }),
    f.start({ kind: "new_worktree", name: "explicit" }),
  ]);

  expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([201, 409]);
  expect(results.find((result) => result.status === 409)?.body).toMatchObject({
    error: { code: "conflict" },
  });
  const created = results.find((result) => result.status === 201)!;
  expect((await f.waitReady(created.body.conversation.id)).state).toBe("ready");
  expect(
    f.serverDb.sqlite.prepare("SELECT branch FROM worktrees WHERE removed_at IS NULL").all(),
  ).toEqual([{ branch: "explicit" }]);
});

it("Git 追加直前に自動名のブランチが作られると、作成は失敗になり、会話と予約を残す", async () => {
  let collision = false;
  const f = await fixture({
    git: (fake) =>
      fake.before("add", (cwd: string, _path: string, branch: string) => {
        if (collision || branch !== "chat-20261126-1030") return;
        collision = true;
        fake.branch(cwd, "chat-20261126-1030");
      }),
  });

  const result = await f.start({ kind: "new_worktree" });

  expect(result.status).toBe(201);
  const prepared = await f.waitReady(result.body.conversation.id);
  expect(collision).toBe(true);
  expect(prepared).toMatchObject({
    state: "failed",
    phase: null,
    error: "同じ名前の worktree、フォルダ、または使用中のブランチがあります",
  });
  expect(
    f.serverDb.sqlite
      .prepare("SELECT branch, removed_at IS NULL AS live FROM worktrees ORDER BY branch")
      .all(),
  ).toEqual([{ branch: "chat-20261126-1030", live: 1 }]);
});
