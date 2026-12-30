import { createStockDependencies } from "../../stock/adapter/dependencies";
import { ulid } from "ulid";
import { failWritesAsBusy } from "../../../../test/sqlite-busy";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ok } from "neverthrow";
import { z } from "zod";
import { eventSchema } from "../../../../shared/events";
import type { StockSendInput } from "../../../../shared/stock";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startRunnerApp } from "../../../../runner/app";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { lifecycleSearchResponseSchema } from "../../../../shared/lifecycle";
import { createApp } from "../../../app";
import { RunnerLink } from "../../../runner-link";
import { incomingWith } from "../../identity/test-support";
import { createInboxRepository } from "../../inbox/adapter/inbox-repository";
import {
  createWorkspaceAgent,
  WorkspaceClock,
} from "../../workspace/adapter/worktree-conversation-test-support";
import { createRecapDependencies } from "../../recap/adapter/dependencies";
import { createWorkspaceDependencies } from "../../workspace/adapter/dependencies";
import { createWorktreeDependencies } from "../../workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "../../workspace/adapter/conversation-workspace-port";
import { createLifecycleDependencies } from "./lifecycle-dependencies";
import { FakeGit } from "../../../../test/fake-git";
import type { LifecycleDependencies } from "../domain/lifecycle";
import { createConversationDependencies } from "./dependencies";
import { directoriesIn, testEnvironment } from "../../../../test/directories";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const eventsResponse = z.object({ events: z.array(eventSchema) });
const hasUsageResume = (body: unknown) =>
  eventsResponse
    .parse(body)
    .events.some((event) => event.type === "resumed" && event.payload.by === "usage_limit");

const startedAt = Date.parse("2026-03-01T12:00:00Z");
const committedAt = "2026-03-01T12:01:00Z";
const closedAt = startedAt + 120_000;

async function fixture(
  options: {
    closing?: LifecycleDependencies["git"];
    clock?: WorkspaceClock;
    seed?: (sqlite: OpenedDatabase["sqlite"], project: string) => void;
  } = {},
) {
  const home = realpathSync(createTempHome());
  const project = join(home, "project");
  const fake = new FakeGit();
  const hash = fake.init(project, {
    defaultBranch: "topic",
    message: "確認用の変更",
    time: Date.parse(committedAt) / 1000,
  });
  fake.edit(project, "unfinished.txt", "uncommitted");
  const database = openMigratedDatabase(home);
  const runnerDb = openDatabase(directoriesIn(home));
  const sqlite = database.sqlite;
  sqlite
    .prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('p','Project',?,'main','w')",
    )
    .run(project);
  options.seed?.(sqlite, project);
  const sdk = createWorkspaceAgent("scripted");
  const environment = testEnvironment(home);
  const runnerRequests: string[] = [];
  const releaseReplies: { path: string; status: number }[] = [];
  const detachRequests: unknown[] = [];
  const launchRunner = () =>
    startRunnerApp({
      database: runnerDb,
      environment,
      agent: sdk.agent,
      clock: options.clock,
      log: ({ component, message }) => {
        if (component === "runner.ipc") runnerRequests.push(message);
      },
    });
  let runner = await launchRunner();
  let connected = false;
  const link = new RunnerLink({
    socket: environment.socket,
    now: options.clock?.now,
    connection: (value) => {
      connected = value;
    },
    notice: () => {},
    log: () => {},
  });
  cleanups.push(async () => {
    link.stop();
    await runner.shutdown();
    await sdk.dispose();
    runnerDb.close();
    database.close();
    removeTempHome(home);
  });
  link.start();
  await expect.poll(() => connected).toBe(true);
  const inboxChanges: string[][] = [];
  const withdrawals: { ids: string[]; present: unknown[] }[] = [];
  let beforeReserve: (() => Promise<void>) | undefined;
  let beforeComplete: ((path: string) => Promise<void>) | undefined;
  let beforeWithdraw: (() => Promise<void>) | undefined;
  const app = createApp({
    build: "test",
    conversations: createConversationDependencies({
      sqlite,
      runner: link,
      id: () => "image",
      now: () => closedAt,
      changed: () => {},
      reopened: (ids) => inboxChanges.push(ids),
    }),
    stock: createStockDependencies({
      database: () => database,
      workspace: createWorkspaceDependencies(() => database.db),
      runner: () => link,
      changed: () => {},
      id: ulid,
      now: () => closedAt,
    }),
    lifecycle: createLifecycleDependencies({
      database: () => database,
      now: () => closedAt,
      runner: {
        forward: async (method, path, input) => {
          if (path.endsWith("/release/reserve") && beforeReserve) {
            const before = beforeReserve;
            beforeReserve = undefined;
            await before();
          }
          if (path.endsWith("/release/complete")) await beforeComplete?.(path);
          if (path === "/schedule/detach") detachRequests.push(input);
          const response = await link.forward(method, path, input);
          if (path.endsWith("/release/complete"))
            releaseReplies.push({ path, status: response.status });
          return response;
        },
      },
      git: options.closing ?? fake.closingPort(),
      workspace: createConversationWorkspacePort(
        createWorktreeDependencies(() => database, {
          git: fake.worktreePort(),
          inboxChanged: () => {},
        }),
      ),
      log: () => {},
      withdraw: async ({ kind, ids }) => {
        const present = sqlite.prepare("SELECT id FROM notifications ORDER BY id").all();
        withdrawals.push({ ids, present });
        await beforeWithdraw?.();
        const dismiss = sqlite.prepare(
          kind === "notifications"
            ? "UPDATE notifications SET dismissed_at=? WHERE id=? AND dismissed_at IS NULL"
            : "UPDATE notifications SET dismissed_at=? WHERE target_kind='conversation' AND target_id=? AND dismissed_at IS NULL",
        );
        for (const id of ids) dismiss.run(closedAt, id);
      },
      changed: (_project, ids) => inboxChanges.push(ids),
      conversationChanged: () => {},
    }),
    recap: createRecapDependencies(
      () => database.db,
      () => {},
      () => {},
    ),
    inbox: { repository: createInboxRepository(() => database.db), resetTime: String },
  });
  async function request(method: string, path: string, input?: unknown) {
    const response = await app.request(
      `/api${path}`,
      {
        method,
        ...(input === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            }),
      },
      incomingWith("127.0.0.1", 1),
    );
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : await response.text(),
    };
  }
  function addConversation(
    id: string,
    input: {
      title?: string;
      parentId?: string;
      runState?: string;
      closedAt?: number;
      stage?: string;
      lastActivityAt?: number;
      cwd?: string;
    } = {},
  ) {
    const thread = input.parentId !== undefined;
    const stage = input.stage ?? (!thread && input.closedAt !== undefined ? "done" : null);
    sqlite
      .prepare(
        `INSERT INTO conversations (id,project_id,kind,parent_conversation_id,title,cwd,run_state,closed_at,stage,stage_changed_at,stage_manual,last_activity_at)
       VALUES (?, 'p', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        thread ? "thread" : "chat",
        input.parentId ?? null,
        input.title ?? id,
        input.cwd ?? project,
        input.runState ?? "idle",
        thread ? (input.closedAt ?? null) : null,
        thread ? null : stage,
        thread ? null : (input.closedAt ?? null),
        thread ? 0 : stage === null ? 0 : 1,
        input.lastActivityAt ?? startedAt,
      );
  }
  function event(id: string, seq: number, type: string, payload: unknown) {
    sqlite
      .prepare(
        "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES(?,?,?,?,?)",
      )
      .run(id, seq, type, JSON.stringify(payload), startedAt);
    sqlite.prepare("UPDATE conversations SET last_seq=? WHERE id=?").run(seq, id);
  }
  function stock(
    id: string,
    conversation: string,
    kind: string,
    state = "stocked",
    threadId: string | null = null,
  ) {
    sqlite
      .prepare(
        "INSERT INTO stock_items(id,conversation_id,kind,text,state,thread_conversation_id) VALUES(?,?,?,?,?,?)",
      )
      .run(id, conversation, kind, id, state, threadId);
  }
  function notice(id: string, conversationId = id) {
    sqlite
      .prepare(
        "INSERT INTO notifications(id,target_kind,target_id,reason,title,body,created_at) VALUES(?, 'conversation', ?, 'waiting', 'title', 'body', ?)",
      )
      .run(id, conversationId, startedAt);
  }
  const send = (id: string, text: string) =>
    request("POST", `/conversations/${id}/messages`, {
      text,
      images: [],
      mode: "send",
      clientMessageId: text,
    });
  return {
    home,
    project,
    runnerRequests,
    releaseReplies,
    detachRequests,
    hash,
    sqlite,
    connections: [sqlite, runnerDb.sqlite],
    request,
    addConversation,
    event,
    stock,
    notice,
    send,
    sdk,
    link,
    inboxChanges,
    withdrawals,
    fake,
    beforeComplete(callback: (path: string) => Promise<void>) {
      beforeComplete = callback;
    },
    beforeWithdraw(callback: () => Promise<void>) {
      beforeWithdraw = callback;
    },
    get runtime() {
      return runner.runtime;
    },
    async restartRunner() {
      link.stop();
      await runner.shutdown();
      runner = await launchRunner();
      link.start();
      await expect.poll(() => connected).toBe(true);
    },
    beforeReserve(callback: () => Promise<void>) {
      beforeReserve = callback;
    },
  };
}

it("取り下げ前の確認に、会話の AI の状態と、未コミット・未 push・未送信のストック・動いているスレッドの残りを返す", async () => {
  const f = await fixture();
  f.fake.setOrigin(f.project, "https://example.test/project.git");
  f.addConversation("chat", { runState: "working" });
  f.addConversation("active-thread", { parentId: "chat", runState: "waiting_permission" });
  f.addConversation("idle-thread", { parentId: "chat" });
  f.stock("i", "chat", "instruction");
  f.stock("q", "chat", "question");
  f.stock("sent", "chat", "instruction", "sent");

  expect(await f.request("GET", "/conversations/chat/remaining")).toEqual({
    status: 200,
    body: {
      runState: "working",
      remaining: {
        uncommitted: { ok: true, items: ["unfinished.txt"], more: 0 },
        unpushed: { ok: true, count: 1, upstream: false },
        stock: { questions: 1, instructions: 1 },
        runningThreads: [
          { id: "active-thread", title: "active-thread", runState: "waiting_permission" },
        ],
      },
      git: true,
    },
  });
});

it("取り下げ前の確認の未 push の数に、その worktree を作業ディレクトリにする会話のマージ承認済みのコミットだけを渡す", async () => {
  const calls: { cwd: string; merged: readonly string[] | undefined }[] = [];
  const f = await fixture({
    closing: async (cwd, merged) => {
      calls.push({ cwd, merged });
      return {
        git: true,
        remaining: {
          uncommitted: { ok: true, items: [], more: 0 },
          unpushed: { ok: true, count: 0, upstream: false },
        },
      };
    },
  });
  const worktreePath = join(f.project, ".claude", "worktrees", "merged-wt");
  f.sqlite
    .prepare(
      "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('w','p',?, 'merged-wt','user')",
    )
    .run(worktreePath);
  f.addConversation("chat", { cwd: worktreePath });
  f.addConversation("unmerged", { cwd: worktreePath });
  f.addConversation("moved", { cwd: f.project });
  f.sqlite
    .prepare("UPDATE conversations SET worktree_id='w' WHERE id IN ('chat','unmerged')")
    .run();
  f.sqlite
    .prepare(
      `INSERT INTO conversation_merge_approvals
        (conversation_id, worktree_id, branch, "commit", issues, created_at, merged_at)
       VALUES ('chat','w','merged-wt','merged-a','[]',0,100),
              ('unmerged','w','merged-wt','unmerged-b','[]',0,NULL),
              ('moved','w','merged-wt','moved-c','[]',0,100)`,
    )
    .run();
  expect(await f.request("GET", "/conversations/chat/remaining")).toMatchObject({
    status: 200,
  });
  expect(await f.request("GET", "/conversations/moved/remaining")).toMatchObject({
    status: 200,
  });
  expect(calls).toEqual([
    { cwd: worktreePath, merged: ["merged-a"] },
    { cwd: f.project, merged: [] },
  ]);
});

it("取り下げた会話を一覧の完了に載せ、ツリーからは外し、開いて読んだあと送って再開すると戻す", async () => {
  const f = await fixture();
  f.addConversation("chat", { title: "会話の題名" });
  f.addConversation("thread", { parentId: "chat" });
  f.event("chat", 1, "user_message", { text: "以前の指示", images: [], origin: "developer" });
  f.stock("stock", "chat", "instruction");
  f.notice("chat");
  f.notice("thread");
  f.sqlite
    .prepare(
      "INSERT INTO drafts(conversation_id,text,updated_at,updated_by) VALUES ('chat','書きかけ',?, 'tab')",
    )
    .run(startedAt);
  f.sqlite
    .prepare(
      "INSERT INTO queued_instructions(id,conversation_id,text,position,created_at) VALUES ('queued','chat','届く前の指示',1,?)",
    )
    .run(startedAt);
  f.sqlite
    .prepare(
      "INSERT INTO pending_answers(conversation_id,question_seq,answers,updated_at) VALUES ('chat',1,'{}',?)",
    )
    .run(startedAt);
  f.sqlite
    .prepare(
      "INSERT INTO questions(id,conversation_id,seq,kind,text) VALUES ('question','chat',1,'text','質問あり')",
    )
    .run();
  for (const path of ["/inbox", "/projects"]) {
    expect(JSON.stringify((await f.request("GET", path)).body)).toContain('"chat"');
  }
  const close = () => f.request("POST", "/conversations/chat/withdraw", { stopIfWorking: false });
  expect(await Promise.all([close(), close()])).toEqual([
    { status: 200, body: { stageChangedAt: closedAt, worktree: null } },
    { status: 200, body: { stageChangedAt: closedAt, worktree: null } },
  ]);
  expect(f.withdrawals).toEqual([
    { ids: ["chat", "thread"], present: [{ id: "chat" }, { id: "thread" }] },
  ]);
  expect(f.inboxChanges).toEqual([["chat"]]);
  expect(
    f.sqlite
      .prepare(
        "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id='chat'",
      )
      .get(),
  ).toEqual({ completedAt: closedAt, workDurationMs: null });
  expect(f.sqlite.prepare("SELECT id,dismissed_at FROM notifications ORDER BY id").all()).toEqual([
    { id: "chat", dismissed_at: closedAt },
    { id: "thread", dismissed_at: closedAt },
  ]);
  expect(f.sqlite.prepare("SELECT text FROM drafts WHERE conversation_id='chat'").get()).toEqual({
    text: "書きかけ",
  });
  expect(
    f.sqlite.prepare("SELECT text FROM queued_instructions WHERE conversation_id='chat'").get(),
  ).toEqual({ text: "届く前の指示" });
  expect(
    f.sqlite.prepare("SELECT answers FROM pending_answers WHERE conversation_id='chat'").get(),
  ).toEqual({ answers: "{}" });
  expect(
    f.sqlite.prepare("SELECT text,answered FROM questions WHERE conversation_id='chat'").get(),
  ).toEqual({ text: "質問あり", answered: 0 });
  expect(await f.request("GET", "/conversations/chat")).toMatchObject({
    status: 200,
    body: { conversation: { ended: true } },
  });
  expect(await f.request("GET", "/conversations/chat/events?after=0")).toMatchObject({
    status: 200,
    body: { events: [{ seq: 1, type: "user_message" }] },
  });
  expect(
    await f.request("POST", "/conversations/chat/read", { readSeq: 1, position: 1 }),
  ).toMatchObject({ status: 204 });
  expect(
    f.sqlite
      .prepare(
        "SELECT stage,stage_changed_at AS stageChangedAt,stage_manual AS stageManual,closed_at,last_read_seq FROM conversations WHERE id='chat'",
      )
      .get(),
  ).toEqual({
    stage: "withdrawn",
    stageChangedAt: closedAt,
    stageManual: 1,
    closed_at: null,
    last_read_seq: 1,
  });
  expect(JSON.stringify((await f.request("GET", "/inbox")).body)).toContain(
    '"name":"done","total":1,"cards":[{"key":"conversation:chat"',
  );
  expect(JSON.stringify((await f.request("GET", "/projects")).body)).not.toContain('"id":"chat"');
  expect(await f.request("GET", "/projects/p/conversations")).toMatchObject({
    status: 200,
    body: {
      conversations: [
        { id: "chat", stage: "withdrawn", threads: [{ id: "thread", closedAt: null }] },
      ],
    },
  });
  expect(await f.send("chat", "続き")).toMatchObject({ status: 202 });
  expect(await f.request("GET", "/conversations/chat")).toMatchObject({
    status: 200,
    body: { conversation: { ended: false } },
  });
  expect(JSON.stringify((await f.request("GET", "/inbox")).body)).toContain('"id":"chat"');
  expect(f.sqlite.prepare("SELECT state FROM stock_items WHERE id='stock'").get()).toEqual({
    state: "stocked",
  });
});

it("作業中に止める指定がないと拒み、指定があると会話と動いているスレッドを止める", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  for (const id of ["chat", "thread"]) {
    expect(await f.send(id, "first-hold")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id=?").get(id))
      .toEqual({ run_state: "working" });
  }
  expect(
    await f.request("POST", "/conversations/chat/withdraw", { stopIfWorking: false }),
  ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
  expect(await f.request("POST", "/conversations/chat/withdraw", { stopIfWorking: true })).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(
    f.sqlite
      .prepare(
        "SELECT id,run_state,stage,stage_changed_at AS stageChangedAt FROM conversations ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "chat", run_state: "stopped", stage: "withdrawn", stageChangedAt: closedAt },
    { id: "thread", run_state: "stopped", stage: null, stageChangedAt: null },
  ]);
  expect(f.sdk.closed).toEqual([0, 1]);
});

it(":status done は完了の操作として、作業中の会話とスレッドを止めて完了にする", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  for (const id of ["chat", "thread"]) {
    expect(await f.send(id, "first-hold")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id=?").get(id))
      .toEqual({ run_state: "working" });
  }
  expect(await f.request("PUT", "/conversations/chat/status", { status: "done" })).toEqual({
    status: 200,
    body: { status: "done", worktree: null },
  });
  expect(
    f.sqlite
      .prepare(
        "SELECT id,run_state,stage,stage_changed_at AS stageChangedAt,stage_manual AS stageManual FROM conversations ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "chat", run_state: "stopped", stage: "done", stageChangedAt: closedAt, stageManual: 1 },
    { id: "thread", run_state: "stopped", stage: null, stageChangedAt: null, stageManual: 0 },
  ]);
  expect(f.sdk.closed).toEqual([0, 1]);
});

it("完了にするとランナーが完了の合図を出し、取り下げでは出さない", async () => {
  const f = await fixture();
  const completed: string[] = [];
  f.runtime.subscribe((signal) => {
    if (signal.type === "conversationCompleted") completed.push(signal.conversationId);
  });
  f.addConversation("complete-chat");
  f.addConversation("complete-thread", { parentId: "complete-chat" });
  f.addConversation("withdraw-chat");
  expect(
    await f.request("POST", "/conversations/complete-chat/complete", { stopIfWorking: false }),
  ).toEqual({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
  expect(completed).toEqual(["complete-chat"]);
  expect(
    f.sqlite
      .prepare(
        "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id='complete-chat'",
      )
      .get(),
  ).toEqual({ completedAt: closedAt, workDurationMs: null });
  expect(
    await f.request("POST", "/conversations/withdraw-chat/withdraw", { stopIfWorking: false }),
  ).toEqual({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
  expect(completed).toEqual(["complete-chat"]);
});

it("通知を先に取り下げて会話と子のデータと画像を消し、作業ファイルを残す", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  const actualWorktree = join(f.home, "actual-worktree");
  f.fake.addWorktree(f.project, actualWorktree, { branch: "untouched", start: f.hash });
  f.sqlite
    .prepare(
      "INSERT INTO worktrees(id,project_id,path,branch,origin) VALUES ('wt','p',?,'untouched','user')",
    )
    .run(actualWorktree);
  f.sqlite
    .prepare("UPDATE conversations SET cwd=?,worktree_id='wt' WHERE id IN ('chat','thread')")
    .run(actualWorktree);
  const decisions = join(actualWorktree, "decisions.md");
  writeFileSync(decisions, "残す決定");
  for (const id of ["chat", "thread"]) {
    f.notice(id);
    f.stock(`stock-${id}`, id, "instruction");
    f.event(id, 1, "user_message", { text: id, images: [], origin: "developer" });
    f.sqlite
      .prepare(
        "INSERT INTO drafts(conversation_id,text,updated_at,updated_by) VALUES (?, 'draft', ?, 'tab')",
      )
      .run(id, startedAt);
    f.sqlite
      .prepare(
        "INSERT INTO queued_instructions(id,conversation_id,text,position,created_at) VALUES (?, ?, 'queued', 1, ?)",
      )
      .run(id, id, startedAt);
    f.sqlite
      .prepare(
        "INSERT INTO pending_answers(conversation_id,question_seq,answers,updated_at) VALUES (?,1,'{}',?)",
      )
      .run(id, startedAt);
    f.sqlite
      .prepare(
        "INSERT INTO questions(id,conversation_id,seq,kind,text) VALUES (?,?,1,'text','question')",
      )
      .run(id, id);
    f.sqlite
      .prepare("INSERT INTO image_blobs (hash, media_type, bytes, data) VALUES (?, ?, ?, ?)")
      .run(`hash-${id}`, "image/png", 7, Buffer.from("example"));
    f.sqlite
      .prepare(
        "INSERT INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, `image-${id}`, `hash-${id}`, startedAt);
  }
  expect(await f.request("DELETE", "/conversations/chat")).toEqual({
    status: 200,
    body: { deleted: ["chat", "thread"] },
  });
  expect(f.withdrawals).toEqual([
    { ids: ["chat", "thread"], present: [{ id: "chat" }, { id: "thread" }] },
  ]);
  await expect.poll(() => f.detachRequests).toEqual([{ conversation_ids: ["chat", "thread"] }]);
  expect(f.inboxChanges).toEqual([["chat", "thread"]]);
  for (const table of [
    "conversation_events",
    "stock_items",
    "notifications",
    "drafts",
    "queued_instructions",
    "pending_answers",
    "questions",
  ])
    expect(f.sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
  expect(f.sqlite.prepare("SELECT id FROM conversations").all()).toEqual([]);
  expect(f.sqlite.prepare("SELECT count(*) AS count FROM conversation_images").get()).toEqual({
    count: 0,
  });
  expect(f.sqlite.prepare("SELECT count(*) AS count FROM image_blobs").get()).toEqual({
    count: 0,
  });
  expect(f.fake.worktreePaths(f.project)).toContain(actualWorktree);
  expect(f.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id='wt'").get()).toEqual({
    removed_at: null,
  });
  expect(existsSync(decisions)).toBe(true);
  expect(existsSync(join(f.project, "unfinished.txt"))).toBe(true);
  expect(await f.request("DELETE", "/conversations/chat")).toMatchObject({ status: 404 });
});

it("スレッドだけを削除すると元の会話とストックが残り、スレッドへの参照を外す", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  f.stock("question", "chat", "question", "sent", "thread");
  expect(await f.request("DELETE", "/conversations/thread")).toEqual({
    status: 200,
    body: { deleted: ["thread"] },
  });
  expect(f.sqlite.prepare("SELECT id FROM conversations").all()).toEqual([{ id: "chat" }]);
  expect(f.sqlite.prepare("SELECT id,state,thread_conversation_id FROM stock_items").all()).toEqual(
    [{ id: "question", state: "sent", thread_conversation_id: null }],
  );
  await expect.poll(() => f.detachRequests).toEqual([{ conversation_ids: ["thread"] }]);
});

it("（US-103）会話を削除すると、その会話を編集の会話に持つタスクの紐付けが外れ、タスクは残る", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.sqlite
    .prepare(
      "INSERT INTO scheduled_tasks(id,title,prompt,timing,target_kind,edit_conversation_id,status,revision,created_at,updated_at) VALUES('t-edit','確認','見てください','{\"kind\":\"daily\",\"time\":\"09:00\"}','new_once','chat','active',1,100,100)",
    )
    .run();
  expect(await f.request("DELETE", "/conversations/chat")).toMatchObject({ status: 200 });
  await expect
    .poll(() =>
      f.sqlite
        .prepare(
          "SELECT edit_conversation_id AS editConversationId, revision FROM scheduled_tasks WHERE id='t-edit'",
        )
        .get(),
    )
    .toEqual({ editConversationId: null, revision: 1 });
  expect(f.sqlite.prepare("SELECT COUNT(*) AS count FROM scheduled_tasks").get()).toEqual({
    count: 1,
  });
});

it("US-048: 削除が予約の確認で失敗したときは 409 を返し、会話とスレッドを残す", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  f.beforeWithdraw(async () => {
    f.sqlite
      .prepare(
        "UPDATE settings SET value=json_set(value,'$.expiresAt',0) WHERE key='runner-release:chat'",
      )
      .run();
  });
  expect(await f.request("DELETE", "/conversations/chat")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "会話の状態が変わりました。読み直してから操作してください。",
      },
    },
  });
  expect(f.sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
    { id: "chat" },
    { id: "thread" },
  ]);
});

it("会話と閉じたスレッドをまとめる", async () => {
  const f = await fixture();
  f.addConversation("older");
  f.addConversation("newer", { closedAt, lastActivityAt: startedAt + 1 });
  f.addConversation("t2", { parentId: "newer" });
  f.addConversation("t1", { parentId: "newer", closedAt });
  const chatRow = (id: string, stage: string, lastActivityAt = startedAt) => ({
    id,
    title: id,
    runState: "idle",
    stage,
    lastActivityAt,
  });
  const threadRow = (id: string, lastActivityAt = startedAt, end: number | null = null) => ({
    id,
    title: id,
    runState: "idle",
    closedAt: end,
    lastActivityAt,
  });
  expect(await f.request("GET", "/projects/p/conversations")).toEqual({
    status: 200,
    body: {
      conversations: [
        {
          ...chatRow("newer", "done", startedAt + 1),
          threads: [threadRow("t1", startedAt, closedAt), threadRow("t2")],
        },
        { ...chatRow("older", "reply"), threads: [] },
      ],
    },
  });
  f.sqlite.prepare("UPDATE projects SET removed_at=? WHERE id='p'").run(closedAt);
  expect(await f.request("GET", "/projects/p/conversations")).toMatchObject({ status: 404 });
});

it("空白で語を分け、終了した会話とスレッドを含める", async () => {
  const f = await fixture();
  f.addConversation("c", { title: "ALPHA 100%_match", closedAt, lastActivityAt: startedAt + 2 });
  f.addConversation("t", {
    title: "alpha 100%_match",
    parentId: "c",
    closedAt,
    lastActivityAt: startedAt + 1,
  });
  f.addConversation("other", { title: "Alpha 100abcXmatch" });
  const search = (q: string) => f.request("GET", "/search?" + new URLSearchParams({ q }));
  expect(await search("  AlPhA\t%_  ")).toEqual({
    status: 200,
    body: {
      truncated: false,
      results: [
        {
          type: "conversation",
          id: "c",
          projectId: "p",
          kind: "chat",
          title: "ALPHA 100%_match",
          stage: "done",
          runState: "idle",
          lastActivityAt: startedAt + 2,
          scheduleTaskCount: 0,
        },
        {
          type: "conversation",
          id: "t",
          projectId: "p",
          kind: "thread",
          parentId: "c",
          title: "alpha 100%_match",
          closedAt,
          runState: "idle",
          lastActivityAt: startedAt + 1,
          scheduleTaskCount: 0,
        },
      ],
    },
  });
  expect(await search("   ")).toMatchObject({ status: 400 });
  expect(await search("a".repeat(201))).toMatchObject({ status: 400 });
});

it("本文・質問・回答の語で探し、ツールの結果とサブエージェントと取り消した発言は探さない", async () => {
  const f = await fixture();
  f.addConversation("title-hit", { title: "在庫の相談", lastActivityAt: startedAt + 20 });
  f.addConversation("body-user", { title: "題名に無い", lastActivityAt: startedAt + 19 });
  f.event("body-user", 1, "user_message", {
    text: "在庫を確認したい",
    images: [],
    origin: "developer",
  });
  f.event("body-user", 2, "user_message", {
    text: "在庫を数え直す",
    images: [],
    origin: "developer",
  });
  f.addConversation("body-ai", { title: "別の題名", lastActivityAt: startedAt + 18 });
  f.event("body-ai", 1, "assistant_text", {
    text: "在庫が足りません",
    parent_tool_use_id: null,
  });
  f.addConversation("body-question", { title: "質問の会話", lastActivityAt: startedAt + 17 });
  f.event("body-question", 1, "question", {
    request_id: "q",
    questions: [
      {
        question: "在庫の上限は?",
        header: "",
        options: [{ label: "A", description: "" }],
        multi_select: false,
      },
    ],
  });
  f.addConversation("body-option", { title: "選択肢の会話", lastActivityAt: startedAt + 16 });
  f.event("body-option", 1, "question", {
    request_id: "q",
    questions: [
      {
        question: "どうしますか?",
        header: "",
        options: [{ label: "在庫を残す", description: "" }],
        multi_select: false,
      },
    ],
  });
  f.addConversation("body-answer-choice", {
    title: "回答の選択肢の会話",
    lastActivityAt: startedAt + 15,
  });
  f.event("body-answer-choice", 1, "answer", {
    request_id: "q",
    answers: { "0": { choices: ["在庫を残す"], text: null } },
    as_message: false,
  });
  f.addConversation("body-answer-text", {
    title: "回答の文の会話",
    lastActivityAt: startedAt + 14,
  });
  f.event("body-answer-text", 1, "answer", {
    request_id: "q",
    answers: { "0": { choices: [], text: "在庫を増やす" } },
    as_message: false,
  });
  f.addConversation("tool-only", { title: "ツールの会話", lastActivityAt: startedAt + 13 });
  f.event("tool-only", 1, "tool_use", {
    tool_use_id: "t",
    name: "Bash",
    input: { command: "在庫を調べる" },
    parent_tool_use_id: null,
  });
  f.event("tool-only", 2, "tool_result", {
    tool_use_id: "t",
    is_error: false,
    content: "在庫あり",
    truncated: false,
    bytes: 10,
  });
  f.event("tool-only", 3, "diff", {
    tool_use_id: "t",
    path: "/project/stock.txt",
    change: "edit",
    hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["+在庫"] }],
    truncated: false,
  });
  f.addConversation("subagent-only", { title: "サブの会話", lastActivityAt: startedAt + 12 });
  f.event("subagent-only", 1, "assistant_text", {
    text: "在庫を確認しました",
    parent_tool_use_id: "tool",
  });
  f.addConversation("retracted", { title: "取り消した会話", lastActivityAt: startedAt + 11 });
  f.event("retracted", 1, "user_message", {
    text: "在庫を消して",
    images: [],
    origin: "developer",
  });
  f.event("retracted", 2, "retracted", { seq: 1, client_id: "x" });
  for (const origin of ["answer_text", "resume", "flow", "finish_proposal", "question_rewrite"]) {
    f.addConversation(`origin-${origin}`, {
      title: `自動 ${origin}`,
      lastActivityAt: startedAt + 1,
    });
    f.event(`origin-${origin}`, 1, "user_message", {
      text: "在庫の確認",
      images: [],
      origin,
    });
  }
  f.addConversation("multi", { title: "予約の相談", lastActivityAt: startedAt + 30 });
  f.event("multi", 1, "assistant_text", {
    text: "在庫を確認しました",
    parent_tool_use_id: null,
  });
  const search = (q: string) => f.request("GET", "/search?" + new URLSearchParams({ q }));
  const ids = async (q: string) =>
    lifecycleSearchResponseSchema.parse((await search(q)).body).results.map(({ id }) => id);
  expect(await ids("在庫")).toEqual([
    "multi",
    "title-hit",
    "body-user",
    "body-ai",
    "body-question",
    "body-option",
    "body-answer-choice",
    "body-answer-text",
  ]);
  expect(await ids("予約 在庫")).toEqual(["multi"]);
});

it("スレッドの本文の語でも探し、閉じたスレッドも含める", async () => {
  const f = await fixture();
  f.addConversation("parent", { title: "親の会話", lastActivityAt: startedAt + 1 });
  f.addConversation("thread-body", {
    title: "題名に無いスレッド",
    parentId: "parent",
    closedAt,
    lastActivityAt: startedAt + 2,
  });
  f.event("thread-body", 1, "assistant_text", {
    text: "在庫を確認しました",
    parent_tool_use_id: null,
  });
  f.addConversation("thread-title", {
    title: "在庫のスレッド",
    parentId: "parent",
    lastActivityAt: startedAt + 3,
  });
  const response = await f.request("GET", "/search?" + new URLSearchParams({ q: "在庫" }));
  expect(lifecycleSearchResponseSchema.parse(response.body)).toEqual({
    truncated: false,
    results: [
      {
        type: "conversation",
        id: "thread-title",
        projectId: "p",
        kind: "thread",
        parentId: "parent",
        title: "在庫のスレッド",
        closedAt: null,
        runState: "idle",
        lastActivityAt: startedAt + 3,
        scheduleTaskCount: 0,
      },
      {
        type: "conversation",
        id: "thread-body",
        projectId: "p",
        kind: "thread",
        parentId: "parent",
        title: "題名に無いスレッド",
        closedAt,
        runState: "idle",
        lastActivityAt: startedAt + 2,
        scheduleTaskCount: 0,
      },
    ],
  });
});

it("（US-103）検索の結果に結び付いた有効な定期タスクの scheduleTaskCount を付け、閉じた会話とスレッドは 0 にする", async () => {
  const f = await fixture();
  f.addConversation("target", { title: "在庫 対象", lastActivityAt: startedAt + 5 });
  f.addConversation("delivered", { title: "在庫 配達", lastActivityAt: startedAt + 4 });
  f.addConversation("involved", { title: "在庫 関与", lastActivityAt: startedAt + 3 });
  f.addConversation("edited", { title: "在庫 編集", lastActivityAt: startedAt });
  f.addConversation("closed", {
    title: "在庫 閉じた",
    closedAt,
    lastActivityAt: startedAt + 2,
  });
  f.addConversation("thread", {
    title: "在庫 スレッド",
    parentId: "target",
    lastActivityAt: startedAt + 1,
  });
  const seed = (
    id: string,
    values: {
      status?: string;
      targetConversationId?: string;
      lastDeliveryConversationId?: string;
      editConversationId?: string;
    } = {},
  ) =>
    f.sqlite
      .prepare(
        "INSERT INTO scheduled_tasks(id,title,prompt,timing,target_kind,target_conversation_id,last_delivery_conversation_id,edit_conversation_id,status,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,100,100)",
      )
      .run(
        id,
        id,
        "確認してください。",
        JSON.stringify({ kind: "daily", time: "09:00" }),
        "new_once",
        values.targetConversationId ?? null,
        values.lastDeliveryConversationId ?? null,
        values.editConversationId ?? null,
        values.status ?? "active",
      );
  seed("t-target", { targetConversationId: "target" });
  seed("t-delivered", { lastDeliveryConversationId: "delivered" });
  seed("t-involved");
  seed("t-edited", { editConversationId: "edited" });
  f.sqlite
    .prepare("INSERT INTO scheduled_task_involvements(task_id,conversation_id) VALUES(?,?)")
    .run("t-involved", "involved");
  seed("t-paused", { targetConversationId: "target", status: "paused" });
  seed("t-ended", { targetConversationId: "target", status: "ended" });
  seed("t-closed", { targetConversationId: "closed" });
  seed("t-thread", { targetConversationId: "thread" });

  const response = await f.request("GET", "/search?" + new URLSearchParams({ q: "在庫" }));

  expect(
    lifecycleSearchResponseSchema
      .parse(response.body)
      .results.map(({ id, scheduleTaskCount }) => [id, scheduleTaskCount]),
  ).toEqual([
    ["target", 1],
    ["delivered", 1],
    ["involved", 1],
    ["closed", 0],
    ["thread", 0],
    ["edited", 1],
  ]);
});

it("会話を新しい順に100件を返し、101件目だけを打ち切る", async () => {
  const f = await fixture();
  for (let index = 0; index < 100; index += 1) {
    f.addConversation(`chat-${index}`, {
      title: "上限で一致",
      lastActivityAt: startedAt + index + 1,
    });
  }
  const list = () => f.request("GET", "/search?" + new URLSearchParams({ q: "上限で一致" }));
  const ids = Array.from({ length: 100 }, (_, index) => `chat-${99 - index}`);
  const exactly = await list();
  expect(exactly).toMatchObject({ status: 200, body: { truncated: false } });
  expect(lifecycleSearchResponseSchema.parse(exactly.body).results.map(({ id }) => id)).toEqual(
    ids,
  );
  f.addConversation("too-old", { title: "上限で一致", lastActivityAt: startedAt });
  const truncated = await list();
  expect(truncated).toMatchObject({ status: 200, body: { truncated: true } });
  expect(lifecycleSearchResponseSchema.parse(truncated.body).results.map(({ id }) => id)).toEqual(
    ids,
  );
});

it("取り下げる直前に別の送信で作業中になった会話を、停止指定なしで止めない", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.beforeReserve(async () => {
    expect(await f.send("chat", "first-hold")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='chat'").get())
      .toEqual({ run_state: "working" });
  });
  expect(await f.request("POST", "/conversations/chat/withdraw", {})).toEqual({
    status: 409,
    body: {
      error: { code: "conflict", message: "AI が作業中です。止めて取り下げるか、やめてください" },
    },
  });
  expect(
    f.sqlite.prepare("SELECT run_state,stage FROM conversations WHERE id='chat'").get(),
  ).toEqual({ run_state: "working", stage: null });
  expect(f.sdk.closed).toEqual([]);
  expect(await f.request("POST", "/conversations/chat/withdraw", { stopIfWorking: true })).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(f.sdk.closed).toEqual([0]);
});

it("完了した会話は取り下げられず 409 を返す", async () => {
  const f = await fixture();
  f.addConversation("c", { closedAt: 100 });
  expect(await f.request("POST", "/conversations/c/withdraw", { stopIfWorking: false })).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message:
          "完了した会話は取り下げられません。続きを送るか、ステータスを変えてから取り下げてください",
      },
    },
  });
  expect(
    f.sqlite
      .prepare(
        "SELECT stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id='c'",
      )
      .get(),
  ).toEqual({ stage: "done", stageChangedAt: 100, stageManual: 1 });
});

it("完了済みの会話をもう一度完了にすると、保存した工程の時刻を返す", async () => {
  const f = await fixture();
  f.addConversation("c", { closedAt: 100 });
  expect(await f.request("POST", "/conversations/c/complete", { stopIfWorking: false })).toEqual({
    status: 200,
    body: { stageChangedAt: 100, worktree: null },
  });
  expect(
    f.sqlite
      .prepare(
        "SELECT stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id='c'",
      )
      .get(),
  ).toEqual({ stage: "done", stageChangedAt: 100, stageManual: 1 });
});

it("作業中の会話を止める指定なしで完了にすると 409 を返し、工程を変えない", async () => {
  const f = await fixture();
  f.addConversation("c");
  expect(await f.send("c", "first-hold")).toMatchObject({ status: 202 });
  await expect
    .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='c'").get())
    .toEqual({ run_state: "working" });
  expect(await f.request("POST", "/conversations/c/complete", { stopIfWorking: false })).toEqual({
    status: 409,
    body: {
      error: { code: "conflict", message: "AI が作業中です。止めて完了にするか、やめてください" },
    },
  });
  expect(f.sqlite.prepare("SELECT run_state, stage FROM conversations WHERE id='c'").get()).toEqual(
    { run_state: "working", stage: null },
  );
});

it("ランナーに接続できない場合は閉じず、削除の前処理にも進まない", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  f.notice("chat");
  f.notice("thread");
  f.link.stop();
  expect(await f.request("POST", "/conversations/chat/withdraw", {})).toMatchObject({
    status: 503,
    body: { error: { code: "runner_unavailable" } },
  });
  expect(await f.request("DELETE", "/conversations/chat")).toMatchObject({
    status: 503,
    body: { error: { code: "runner_unavailable" } },
  });
  expect(f.sqlite.prepare("SELECT id,stage FROM conversations ORDER BY id").all()).toEqual([
    { id: "chat", stage: null },
    { id: "thread", stage: null },
  ]);
  expect(f.sqlite.prepare("SELECT id,dismissed_at FROM notifications ORDER BY id").all()).toEqual([
    { id: "chat", dismissed_at: null },
    { id: "thread", dismissed_at: null },
  ]);
  expect(f.withdrawals).toEqual([]);
});

it("Git 管理外の会話には Git の 2 項目を返さない", async () => {
  const f = await fixture();
  f.addConversation("plain", { cwd: f.home });
  expect(await f.request("GET", "/conversations/plain/remaining")).toEqual({
    status: 200,
    body: {
      runState: "idle",
      git: false,
      remaining: { stock: { questions: 0, instructions: 0 }, runningThreads: [] },
    },
  });
});

it("Git の取得が締切を越えても他の項目を返し、会話を閉じられる", async () => {
  const f = await fixture({
    closing: async () => ({
      git: true,
      remaining: {
        uncommitted: { ok: false, error: "10 秒で取得を打ち切りました" },
        unpushed: { ok: true, count: 1, upstream: false },
      },
    }),
  });
  f.addConversation("chat");
  f.event("chat", 1, "user_message", { text: "確認", images: [], origin: "developer" });
  expect(await f.request("GET", "/conversations/chat/remaining")).toMatchObject({
    status: 200,
    body: {
      git: true,
      remaining: {
        uncommitted: { ok: false, error: "10 秒で取得を打ち切りました" },
        unpushed: { ok: true, count: 1, upstream: false },
      },
    },
  });
  expect(await f.request("POST", "/conversations/chat/withdraw", {})).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
});

it("検索語の200文字をサロゲートペアも1文字と数える", async () => {
  const f = await fixture();
  const word = "😀".repeat(200);
  f.addConversation("unicode", { title: word });
  const search = (q: string) => f.request("GET", "/search?" + new URLSearchParams({ q }));
  expect(await search(word)).toMatchObject({
    status: 200,
    body: { results: [{ id: "unicode", title: word }], truncated: false },
  });
  expect(await search(word + "😀")).toMatchObject({ status: 400 });
});

it("ランナーを起動しても、閉じた会話のスレッドへ利用枠の自動再開を送らない", async () => {
  const clock = new WorkspaceClock();
  const resetAt = clock.now() + 100;
  const f = await fixture({
    clock,
    seed(sqlite, project) {
      const root = sqlite.prepare(
        "INSERT INTO conversations(id,project_id,kind,cwd,stage,stage_changed_at,stage_manual) VALUES(?,'p','chat',?,?,?,1)",
      );
      const thread = sqlite.prepare(
        "INSERT INTO conversations(id,project_id,kind,cwd,parent_conversation_id,run_state,resets_at) VALUES(?,'p','thread',?,?,'usage_limited',?)",
      );
      root.run("closed-chat", project, "done", closedAt);
      root.run("open-chat", project, null, null);
      thread.run("closed-child", project, "closed-chat", resetAt);
      thread.run("open-child", project, "open-chat", resetAt);
    },
  });
  await clock.advance(60_100);
  expect(await f.request("GET", "/conversations/open-child/events")).toMatchObject({
    status: 200,
    body: {
      events: expect.arrayContaining([
        { seq: 1, type: "resumed", payload: { by: "usage_limit" }, createdAt: clock.now() },
      ]),
    },
  });
  expect(await f.request("GET", "/conversations/closed-child/events")).toMatchObject({
    status: 200,
    body: { events: [] },
  });
});

it("会話の削除を予約している間に分岐を頼んでも、削除済みの会話にスレッドを作らない", async () => {
  const f = await fixture();
  f.addConversation("chat");
  expect(await f.send("chat", "セッションを作る")).toMatchObject({ status: 202 });
  await expect
    .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='chat'").get())
    .toEqual({ run_state: "idle" });

  let proceed = () => {};
  const entered = new Promise<void>((ready) =>
    f.beforeWithdraw(() => {
      ready();
      return new Promise<void>((resolve) => {
        proceed = resolve;
      });
    }),
  );
  const deletion = f.request("DELETE", "/conversations/chat");
  await entered;
  try {
    const forked = f.runtime.fork("chat", { kind: "thread", title: "分岐" });
    await new Promise<void>((next) => setImmediate(next));
    expect(f.sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
      { id: "chat" },
    ]);
    proceed();
    expect(await deletion).toEqual({ status: 200, body: { deleted: ["chat"] } });
    expect((await forked)._unsafeUnwrapErr()).toMatchObject({ code: "not_found" });
    expect(f.sqlite.prepare("SELECT id FROM conversations").all()).toEqual([]);
  } finally {
    proceed();
  }
});

it.each(["withdraw", "delete", "untouched", "successful-withdraw"] as const)(
  "会話とスレッドの終了予約の結果に応じて利用枠の自動再開を続ける %s",
  async (operation) => {
    const clock = new WorkspaceClock();
    const f = await fixture({
      clock,
      seed(sqlite, project) {
        sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,run_state,resets_at) VALUES ('parent','p','chat',?,'usage_limited',?)",
          )
          .run(project, clock.now() + 100);
        sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,parent_conversation_id,run_state,resets_at) VALUES ('a','p','thread',?,'parent','usage_limited',?),('b','p','thread',?,'parent','usage_limited',?)",
          )
          .run(project, clock.now() + 100, project, clock.now() + 100);
      },
    });
    if (operation === "withdraw" || operation === "delete") {
      const other = await f.link.forward("POST", "/conversations/b/release/reserve", {
        only_idle: false,
      });
      expect(other.status).toBe(200);
      const request =
        operation === "withdraw"
          ? f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: false })
          : f.request("DELETE", "/conversations/parent");
      expect(await request).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
      expect(
        (await f.link.forward("POST", "/conversations/b/release/complete", await other.json()))
          .status,
      ).toBe(200);
      expect(f.sqlite.prepare("SELECT id,stage FROM conversations ORDER BY id").all()).toEqual([
        { id: "a", stage: null },
        { id: "b", stage: null },
        { id: "parent", stage: null },
      ]);
    }
    if (operation === "successful-withdraw") {
      expect(
        await f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: false }),
      ).toMatchObject({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
      expect(f.sqlite.prepare("SELECT id,stage FROM conversations ORDER BY id").all()).toEqual([
        { id: "a", stage: null },
        { id: "b", stage: null },
        { id: "parent", stage: "withdrawn" },
      ]);
    }
    await clock.advance(60_100);
    const read = (id: string) => f.request("GET", "/conversations/" + id + "/events");
    const actual = await Promise.all([read("parent"), read("a")]);
    const seen = actual.map(({ status, body }) => ({
      status,
      resumed: hasUsageResume(body),
    }));
    expect(seen).toEqual(
      Array.from({ length: 2 }, () => ({
        status: 200,
        resumed: operation !== "successful-withdraw",
      })),
    );
  },
);

it.each(["withdraw", "delete"] as const)(
  "手放す途中で期限切れになった %s でも利用枠が戻れば再開する",
  async (operation) => {
    const clock = new WorkspaceClock();
    const f = await fixture({ clock });
    f.addConversation("parent");
    expect(await f.send("parent", "first-usage")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='parent'").get())
      .toEqual({ run_state: "usage_limited" });
    let proceed = () => {};
    const entered = new Promise<void>((ready) =>
      f.sdk.delayClose((finish) => {
        proceed = finish;
        ready();
      }),
    );
    const reviewed =
      operation === "withdraw"
        ? f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: false })
        : f.request("DELETE", "/conversations/parent");
    await entered;
    try {
      await clock.advance(10_001);
      f.sdk.delayClose((finish) => finish());
      proceed();
      expect(await reviewed).toMatchObject({
        status: 503,
        body: { error: { code: "runner_unavailable" } },
      });
      expect(
        f.sqlite.prepare("SELECT run_state,stage FROM conversations WHERE id='parent'").get(),
      ).toEqual({ run_state: "usage_limited", stage: null });
      await clock.advance(100_000);
      const after = await f.request("GET", "/conversations/parent/events");
      const resumed = hasUsageResume(after.body);
      expect(resumed).toBe(true);
    } finally {
      f.sdk.delayClose((finish) => finish());
      proceed();
    }
  },
);

it.each(["withdraw", "delete"] as const)(
  "SDK が手放せず %s が失敗しても利用枠が戻れば再開する",
  async (operation) => {
    const clock = new WorkspaceClock();
    const f = await fixture({ clock });
    f.addConversation("parent");
    expect(await f.send("parent", "first-usage")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='parent'").get())
      .toEqual({ run_state: "usage_limited" });
    f.sdk.delayClose(() => {
      throw new Error("review fake SDK close failure");
    });
    try {
      const result = await (operation === "withdraw"
        ? f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: false })
        : f.request("DELETE", "/conversations/parent"));
      expect(result.status).toBe(500);
      expect(
        f.sqlite.prepare("SELECT run_state,stage FROM conversations WHERE id='parent'").get(),
      ).toEqual({ run_state: "usage_limited", stage: null });
      f.sdk.delayClose((finish) => finish());
      await clock.advance(100_000);
      const after = await f.request("GET", "/conversations/parent/events");
      const resumed = hasUsageResume(after.body);
      expect(resumed).toBe(true);
    } finally {
      f.sdk.delayClose((finish) => finish());
    }
  },
);

it("取り下げた親がスレッドへの通常の返信で開く", async () => {
  const f = await fixture();
  f.addConversation("parent");
  f.addConversation("child", { parentId: "parent" });
  expect(await f.send("child", "first-hold")).toMatchObject({ status: 202 });
  await expect
    .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='child'").get())
    .toEqual({ run_state: "working" });
  expect(
    await f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: true }),
  ).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(
    f.sqlite.prepare("SELECT id,run_state,stage FROM conversations ORDER BY id").all(),
  ).toEqual([
    { id: "child", run_state: "stopped", stage: null },
    { id: "parent", run_state: "idle", stage: "withdrawn" },
  ]);
  expect(await f.send("child", "返信")).toMatchObject({ status: 202 });
  expect(f.sqlite.prepare("SELECT id,stage FROM conversations ORDER BY id").all()).toEqual([
    { id: "child", stage: null },
    { id: "parent", stage: "reply" },
  ]);
});
it.each(["start", "fork"] as const)(
  "親の削除中に届いたスレッドの作成を404にする %s",
  async (entry) => {
    const f = await fixture();
    f.addConversation("parent");
    expect(await f.send("parent", "セッションを作る")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='parent'").get())
      .toEqual({ run_state: "idle" });
    let proceed = () => {};
    const entered = new Promise<void>((ready) =>
      f.beforeWithdraw(() => {
        ready();
        return new Promise<void>((done) => {
          proceed = done;
        });
      }),
    );
    const deleting = f.request("DELETE", "/conversations/parent");
    await entered;
    try {
      const path = entry === "start" ? "/conversations" : "/conversations/parent/fork";
      const body =
        entry === "start"
          ? {
              kind: "thread",
              project_id: "p",
              cwd: f.project,
              title: "新しいスレッド",
              parent_conversation_id: "parent",
            }
          : { kind: "thread", title: "分岐" };
      const append = f.link.forward("POST", path, body);
      await expect.poll(() => f.runnerRequests.includes("POST " + path)).toBe(true);
      proceed();
      expect(await deleting).toEqual({ status: 200, body: { deleted: ["parent"] } });
      expect((await append).status).toBe(404);
      expect(f.sqlite.prepare("SELECT id FROM conversations").all()).toEqual([]);
    } finally {
      proceed();
    }
  },
);

it.each(["start", "fork"] as const)(
  "取り下げる途中で届いた別スレッドの作成は409になる %s",
  async (entry) => {
    const f = await fixture();
    f.addConversation("parent");
    f.addConversation("existing", { parentId: "parent" });
    expect(await f.send("parent", "セッションを作る")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='parent'").get())
      .toEqual({ run_state: "idle" });
    let release = () => {};
    const blocking = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocked = f.runtime.serial("existing", async () => ok(await blocking));
    const closing = f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: true });
    await expect.poll(() => f.runtime.releases.has("existing")).toBe(true);
    try {
      const path = entry === "start" ? "/conversations" : "/conversations/parent/fork";
      const body =
        entry === "start"
          ? {
              kind: "thread",
              project_id: "p",
              cwd: f.project,
              title: "新しいスレッド",
              parent_conversation_id: "parent",
              message: "first-hold",
            }
          : { kind: "thread", title: "分岐" };
      const append = f.link.forward("POST", path, body);
      await expect.poll(() => f.runnerRequests.includes("POST " + path)).toBe(true);
      release();
      await blocked;
      expect(await closing).toEqual({
        status: 200,
        body: { stageChangedAt: closedAt, worktree: null },
      });
      expect((await append).status).toBe(409);
      expect(f.sqlite.prepare("SELECT id,stage FROM conversations ORDER BY id").all()).toEqual([
        { id: "existing", stage: null },
        { id: "parent", stage: "withdrawn" },
      ]);
      expect(await f.send("existing", "通常の返信")).toMatchObject({ status: 202 });
      expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='parent'").get()).toEqual({
        stage: "reply",
      });
    } finally {
      release();
    }
  },
);

it("取り下げ後に通知の取り下げが失敗しても一覧へ配信し、再試行で未処理の通知だけを取り下げる", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.addConversation("thread", { parentId: "chat" });
  f.notice("chat");
  f.notice("thread");
  const close = () => f.request("POST", "/conversations/chat/withdraw", {});
  const notices = () =>
    f.sqlite.prepare("SELECT id,dismissed_at FROM notifications ORDER BY id").all();
  let shouldFail = true;
  f.beforeWithdraw(async () => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error("一時的な通知の保存失敗");
    }
  });
  const first = await close();
  expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='chat'").get()).toEqual({
    stage: "withdrawn",
  });
  expect(notices()).toEqual([
    { id: "chat", dismissed_at: null },
    { id: "thread", dismissed_at: null },
  ]);
  expect(first).toEqual({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
  expect(f.inboxChanges).toEqual([["chat"]]);
  expect(await Promise.all([close(), close()])).toEqual([first, first]);
  expect(notices()).toEqual([
    { id: "chat", dismissed_at: closedAt },
    { id: "thread", dismissed_at: closedAt },
  ]);
  expect(f.withdrawals.map(({ ids }) => ids)).toEqual([
    ["chat", "thread"],
    ["chat", "thread"],
  ]);
  expect(f.inboxChanges).toEqual([["chat"]]);
});

it.each(["reserve", "release"] as const)(
  "利用枠の戻り時刻が不明でも、予約だけは元の再試行時刻を保つ %s",
  async (operation) => {
    const clock = new WorkspaceClock();
    const f = await fixture({
      clock,
      seed(sqlite, project) {
        sqlite
          .prepare(
            "INSERT INTO conversations(id,project_id,kind,cwd,run_state) VALUES('chat','p','chat',?,'usage_limited')",
          )
          .run(project);
      },
    });
    await clock.advance(15 * 60 * 1000 - 1);
    const path = "/conversations/chat/release";
    const reserved = await f.link.forward(
      "POST",
      operation === "reserve" ? path + "/reserve" : path,
    );
    expect(reserved.status).toBe(200);
    await clock.advance(1);
    expect(await f.request("GET", "/conversations/chat/events")).toMatchObject({
      status: 200,
      body: { events: [] },
    });
    if (operation === "reserve") {
      expect((await f.link.forward("POST", path + "/complete", await reserved.json())).status).toBe(
        200,
      );
      await clock.advance(0);
      expect(await f.request("GET", "/conversations/chat/events")).toMatchObject({
        status: 200,
        body: {
          events: expect.arrayContaining([
            expect.objectContaining({ type: "resumed", payload: { by: "usage_limit" } }),
          ]),
        },
      });
    } else {
      await clock.advance(15 * 60 * 1000);
      expect(await f.request("GET", "/conversations/chat/events")).toMatchObject({
        status: 200,
        body: { events: [] },
      });
    }
  },
);

it.each(["start", "fork"] as const)(
  "親の予約待ちで期限を過ぎたスレッド作成を保存しない %s",
  async (entry) => {
    const clock = new WorkspaceClock();
    const f = await fixture({ clock });
    f.addConversation("parent");
    expect(await f.send("parent", "セッションを作る")).toMatchObject({ status: 202 });
    await expect
      .poll(() => f.sqlite.prepare("SELECT run_state FROM conversations WHERE id='parent'").get())
      .toEqual({ run_state: "idle" });
    const reserved = await f.link.forward("POST", "/conversations/parent/release/reserve");
    expect(reserved.status).toBe(200);
    const path = entry === "start" ? "/conversations" : "/conversations/parent/fork";
    const body =
      entry === "start"
        ? {
            project_id: "p",
            kind: "thread",
            parent_conversation_id: "parent",
            title: "遅れたスレッド",
            cwd: f.project,
          }
        : { kind: "thread", title: "遅れた分岐" };
    const appended = f.link.forward("POST", path, body);
    await expect.poll(() => f.runnerRequests.includes("POST " + path)).toBe(true);
    await clock.advance(10_001);
    expect((await appended).status).toBe(503);
    expect(f.sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([
      { id: "parent" },
    ]);
  },
);

it("終了の保存に失敗した場合は通知を取り下げず、一覧に終了を配信しない", async () => {
  const f = await fixture();
  f.addConversation("chat");
  f.notice("chat");
  f.sqlite.exec(
    "CREATE TRIGGER fail_chat_close BEFORE UPDATE OF stage ON conversations BEGIN SELECT RAISE(ABORT,'unavailable'); END",
  );
  const close = () => f.request("POST", "/conversations/chat/withdraw", {});
  expect(await close()).toMatchObject({ status: 500, body: { error: { code: "internal" } } });
  expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='chat'").get()).toEqual({
    stage: null,
  });
  expect(f.withdrawals).toEqual([]);
  expect(f.inboxChanges).toEqual([]);
  f.sqlite.exec("DROP TRIGGER fail_chat_close");
  expect(await close()).toEqual({
    status: 200,
    body: { stageChangedAt: closedAt, worktree: null },
  });
  expect(f.inboxChanges).toEqual([["chat"]]);
});

it.each(["現行ランナー", "再起動したランナー"])(
  "終了を確定したあと予約解除前にスレッドから開き直しても、親の古い利用枠タイマーは戻さない %s",
  async (backend) => {
    const clock = new WorkspaceClock();
    const f = await fixture({
      clock,
      seed(sqlite, project) {
        sqlite
          .prepare(
            "INSERT INTO conversations (id,project_id,kind,cwd,run_state,resets_at) VALUES ('parent','p','chat',?,'usage_limited',?)",
          )
          .run(project, clock.now() + 100);
      },
    });
    f.addConversation("child", { parentId: "parent" });
    let proceed = () => {};
    const entered = new Promise<void>((ready) =>
      f.beforeComplete(async (path) => {
        if (path !== "/conversations/parent/release/complete") return;
        ready();
        await new Promise<void>((done) => {
          proceed = done;
        });
      }),
    );
    const closed = f.request("POST", "/conversations/parent/withdraw", {});
    await entered;
    try {
      expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='parent'").get()).toEqual({
        stage: "withdrawn",
      });
      expect(await f.send("child", "スレッドへの返信")).toMatchObject({ status: 202 });
      expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='parent'").get()).toEqual({
        stage: "reply",
      });
      proceed();
      expect(await closed).toEqual({
        status: 200,
        body: { stageChangedAt: closedAt, worktree: null },
      });
      if (backend === "再起動したランナー") await f.restartRunner();
      await clock.advance(60_100);
      expect(await f.request("GET", "/conversations/parent/events")).toMatchObject({
        status: 200,
        body: { events: [] },
      });
    } finally {
      proceed();
    }
  },
);

function failWrites(f: { connections: OpenedDatabase["sqlite"][] }) {
  return failWritesAsBusy(f.connections);
}

it.each(["failed-withdraw", "failed-delete", "successful-withdraw", "successful-delete"] as const)(
  "親の終了予約解除が別プロセスの書き込みと競合した場合に、確定結果に従って自動再開する %s",
  async (mode) => {
    const clock = new WorkspaceClock();
    const f = await fixture({
      clock,
      seed(sqlite, project) {
        sqlite
          .prepare(
            "INSERT INTO conversations(id,project_id,kind,cwd,run_state,resets_at) VALUES('parent','p','chat',?,'usage_limited',?)",
          )
          .run(project, clock.now() + 100);
        sqlite
          .prepare(
            "INSERT INTO conversations(id,project_id,kind,cwd,parent_conversation_id,run_state,resets_at) VALUES('child','p','thread',?,'parent','usage_limited',?)",
          )
          .run(project, clock.now() + 100);
      },
    });
    const failed = mode.startsWith("failed");
    const childLease = failed
      ? await f.link.forward("POST", "/conversations/child/release/reserve")
      : undefined;
    if (childLease) expect(childLease.status).toBe(200);
    let failing: ReturnType<typeof failWrites> | undefined;
    const completePath = "/conversations/parent/release/complete";
    f.beforeComplete(async (path) => {
      if (path !== completePath || failing) return;
      failing = failWrites(f);
    });
    try {
      const result = mode.endsWith("delete")
        ? await f.request("DELETE", "/conversations/parent")
        : await f.request("POST", "/conversations/parent/withdraw", {});
      expect(result.status).toBe(failed ? 409 : 200);
      expect(f.releaseReplies.filter(({ path }) => path === completePath)).toEqual([
        { path: completePath, status: 500 },
      ]);
      const held = f.runtime.releases.has("parent");
      const token = () =>
        f.sqlite.prepare("SELECT key FROM settings WHERE key='runner-release:parent'").get();
      expect(token()).toEqual({ key: "runner-release:parent" });

      failing!.release();
      failing = undefined;
      if (childLease)
        expect(
          (
            await f.link.forward(
              "POST",
              "/conversations/child/release/complete",
              await childLease.json(),
            )
          ).status,
        ).toBe(200);
      await clock.advance(60_100);
      const parent = await f.request("GET", "/conversations/parent/events");
      const child = await f.request("GET", "/conversations/child/events");
      if (mode === "successful-delete") {
        expect([parent.status, child.status]).toEqual([404, 404]);
      } else {
        expect({
          parent: parent.status === 200 && hasUsageResume(parent.body),
          child: child.status === 200 && hasUsageResume(child.body),
        }).toEqual({ parent: failed, child: failed });
      }
      expect(held).toBe(true);
      expect(token()).toBeUndefined();
      expect(f.runtime.releases.has("parent")).toBe(false);
    } finally {
      failing?.release();
    }
  },
  20_000,
);

it.each([false, true])(
  "使われなかった予約を期限満了で解除し、元の予定で自動再開する 書き込み競合=%s",
  async (busy) => {
    const clock = new WorkspaceClock();
    const f = await fixture({
      clock,
      seed(sqlite, project) {
        sqlite
          .prepare(
            "INSERT INTO conversations(id,project_id,kind,cwd,run_state,resets_at) VALUES('parent','p','chat',?,'usage_limited',?)",
          )
          .run(project, clock.now() + 100);
      },
    });
    const path = "/conversations/parent/release";
    const expiredLease = await f.link.forward("POST", path + "/reserve");
    expect(expiredLease.status).toBe(200);
    const expiredToken: unknown = await expiredLease.json();
    const failing = busy ? failWrites(f) : undefined;
    let held = false;
    try {
      await clock.advance(10_000);
      held = f.runtime.releases.has("parent");
    } finally {
      failing?.release();
    }
    await clock.advance(250);
    const freshLease = await f.link.forward("POST", path + "/reserve");
    expect(freshLease.status).toBe(200);
    expect((await f.link.forward("POST", path + "/complete", expiredToken)).status).toBe(409);
    expect(f.runtime.releases.has("parent")).toBe(true);
    expect((await f.link.forward("POST", path + "/complete", await freshLease.json())).status).toBe(
      200,
    );
    await clock.advance(49_850);
    const events = await f.request("GET", "/conversations/parent/events");
    expect(events.status).toBe(200);
    expect(hasUsageResume(events.body)).toBe(true);
    expect(held).toBe(busy);
    expect(
      f.sqlite.prepare("SELECT key FROM settings WHERE key='runner-release:parent'").get(),
    ).toBeUndefined();
  },
  18_000,
);

it.each([false, true])(
  "古い終了の通知を再試行し、新しい番の通知を保つ 開き直し=%s",
  async (reopened) => {
    const f = await fixture();
    f.addConversation("parent");
    f.addConversation("child", { parentId: "parent" });
    f.notice("old-parent", "parent");
    f.notice("old-child", "child");
    f.notice("dismissed", "child");
    f.sqlite.prepare("UPDATE notifications SET dismissed_at=? WHERE id='dismissed'").run(startedAt);
    const close = () => f.request("POST", "/conversations/parent/withdraw", {});
    f.beforeWithdraw(async () => {
      throw new Error("一時的な通知保存失敗");
    });
    const first = await close();
    expect(first).toEqual({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
    let release = () => {};
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((ready) =>
      f.beforeWithdraw(async () => {
        ready();
        await holding;
      }),
    );
    const retry = close();
    await entered;
    try {
      if (reopened) {
        expect(await f.send("parent", "新しい番を始める")).toMatchObject({ status: 202 });
        expect(f.sqlite.prepare("SELECT stage FROM conversations WHERE id='parent'").get()).toEqual(
          { stage: "reply" },
        );
        f.notice("new-parent", "parent");
        f.notice("new-child", "child");
      }
    } finally {
      release();
    }
    expect(await retry).toEqual(first);
    expect(f.sqlite.prepare("SELECT id,dismissed_at FROM notifications ORDER BY id").all()).toEqual(
      [
        { id: "dismissed", dismissed_at: startedAt },
        ...(reopened
          ? [
              { id: "new-child", dismissed_at: null },
              { id: "new-parent", dismissed_at: null },
            ]
          : []),
        { id: "old-child", dismissed_at: closedAt },
        { id: "old-parent", dismissed_at: closedAt },
      ],
    );
    expect(f.withdrawals.map(({ ids }) => ids)).toEqual([
      ["old-child", "old-parent"],
      ["old-child", "old-parent"],
    ]);
  },
);

it("書き込みトランザクションで使えないと確認した予約は、削除処理が失敗しても元の予定で自動再開する", async () => {
  const clock = new WorkspaceClock();
  const f = await fixture({
    clock,
    seed(sqlite, project) {
      sqlite
        .prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,run_state,resets_at) VALUES('parent','p','chat',?,'usage_limited',?)",
        )
        .run(project, clock.now() + 100);
    },
  });
  const path = "/conversations/parent/release";
  const reserve = await f.link.forward("POST", path + "/reserve");
  expect(reserve.status).toBe(200);
  f.sqlite
    .prepare(
      "UPDATE settings SET value=json_set(value,'$.expiresAt',0) WHERE key='runner-release:parent'",
    )
    .run();
  f.sqlite.exec(
    "CREATE TRIGGER reject_expired_release BEFORE DELETE ON settings WHEN OLD.key='runner-release:parent' BEGIN SELECT RAISE(FAIL,'fixture'); END",
  );
  expect((await f.link.forward("POST", path + "/complete", await reserve.json())).status).toBe(500);
  expect(f.runtime.releases.has("parent")).toBe(false);
  expect(
    f.sqlite.prepare("SELECT key FROM settings WHERE key='runner-release:parent'").get(),
  ).toEqual({ key: "runner-release:parent" });
  await clock.advance(60_100);
  const events = await f.request("GET", "/conversations/parent/events");
  expect(events.status).toBe(200);
  expect(hasUsageResume(events.body)).toBe(true);
});

type StockSendKind = StockSendInput["kinds"];

async function seedStockParent(f: Awaited<ReturnType<typeof fixture>>) {
  f.addConversation("parent");
  expect(await f.send("parent", "元の会話の履歴を作る")).toMatchObject({ status: 202 });
  await expect.poll(() => f.runtime.store.get("parent")?.runState).toBe("idle");
  for (const [kind, text] of [
    ["question", "このログについて尋ねる"],
    ["instruction", "このログを確認する"],
  ]) {
    expect(
      await f.request("POST", "/conversations/parent/stock", {
        kind,
        text,
        quote: { kind: "terminal", mode: "line", text: "作業ログ" },
      }),
    ).toMatchObject({ status: 201 });
  }
}

function pendingStock(f: Awaited<ReturnType<typeof fixture>>) {
  return f.sqlite
    .prepare("SELECT kind,state FROM stock_items WHERE conversation_id='parent' ORDER BY kind")
    .all();
}

const sendStockInTest = (f: Awaited<ReturnType<typeof fixture>>, kinds: StockSendKind) =>
  f.request("POST", "/conversations/parent/stock/send", { kinds });

it("親に先に届いたストックは後から並んだ終了より先に受け付ける", async () => {
  const f = await fixture();
  await seedStockParent(f);
  let unblock = () => {};
  const held = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const pending = f.runtime.serial("parent", async () => ok(await held));
  const serial = vi.spyOn(f.runtime, "serial");
  let sending: ReturnType<typeof f.request> | undefined;
  let closing: ReturnType<typeof f.request> | undefined;
  try {
    sending = sendStockInTest(f, "questions");
    await expect.poll(() => serial.mock.calls.map(([id]) => id)).toEqual(["parent"]);
    expect(f.runtime.releases.has("parent")).toBe(false);
    expect(f.runtime.store.get("parent")?.ended).toBe(false);

    closing = f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: false });
    await expect.poll(() => serial.mock.calls.map(([id]) => id)).toEqual(["parent", "parent"]);
    expect(f.runtime.releases.has("parent")).toBe(true);
    expect(f.runtime.store.get("parent")?.ended).toBe(false);
    unblock();

    expect(await sending).toMatchObject({ status: 200, body: { questions: [{ ok: true }] } });
    expect(await closing).toEqual({
      status: 200,
      body: { stageChangedAt: closedAt, worktree: null },
    });
    expect(pendingStock(f)).toEqual([
      { kind: "instruction", state: "stocked" },
      { kind: "question", state: "sent" },
    ]);
    const children = f.sqlite
      .prepare("SELECT id FROM conversations WHERE parent_conversation_id='parent'")
      .all();
    expect(children).toHaveLength(1);
    expect(
      f.sqlite
        .prepare(
          "SELECT thread_conversation_id AS id FROM stock_items WHERE conversation_id='parent' AND kind='question'",
        )
        .all(),
    ).toEqual(children);
    expect(
      f.sqlite
        .prepare("SELECT key FROM settings WHERE key GLOB 'runner-stock-send:*:outcome:question:*'")
        .all(),
    ).toHaveLength(1);
  } finally {
    unblock();
    await Promise.allSettled([pending, sending, closing]);
    serial.mockRestore();
  }
}, 15_000);

const endingCases = [
  { operation: "withdraw", kinds: "questions" },
  { operation: "withdraw", kinds: "instructions" },
  { operation: "withdraw", kinds: "all" },
  { operation: "delete", kinds: "all" },
  { operation: "conflict", kinds: "all" },
  { operation: "deadline", kinds: "all" },
] as const;

it.each(endingCases)(
  "終了予約を待つ間に届いたストックを受け付けない $operation $kinds",
  async ({ operation, kinds }) => {
    const clock = operation === "deadline" ? new WorkspaceClock() : undefined;
    const f = await fixture({ clock });
    await seedStockParent(f);
    f.addConversation("existing", { parentId: "parent" });
    const lastSeq = f.runtime.store.get("parent")?.lastSeq;

    let unblock = () => {};
    let entered = () => {};
    const held = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let busyChild: Response | undefined;
    let childPending: Promise<unknown> | undefined;
    if (operation === "delete") {
      f.beforeWithdraw(async () => {
        entered();
        await held;
      });
    } else if (operation === "conflict") {
      busyChild = await f.link.forward("POST", "/conversations/existing/release/reserve");
      expect(busyChild.status).toBe(200);
      f.beforeComplete(async (path) => {
        if (path !== "/conversations/parent/release/complete") return;
        entered();
        await held;
      });
    } else {
      childPending = f.runtime.serial("existing", async () => ok(await held));
    }
    const ending =
      operation === "delete"
        ? f.request("DELETE", "/conversations/parent")
        : f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: true });
    try {
      if (childPending) {
        await expect.poll(() => f.runtime.releases.has("existing")).toBe(true);
      } else {
        await waiting;
      }
      expect(f.runtime.releases.has("parent")).toBe(true);
      expect(f.runtime.store.get("parent")?.ended).toBe(false);
      const sending = sendStockInTest(f, kinds);
      await expect
        .poll(() => f.runnerRequests.includes("POST /conversations/parent/stock/send"))
        .toBe(true);
      if (clock) await clock.advance(10_001);
      unblock();
      await childPending;
      const end = await ending;
      const sent = await sending;
      if (operation === "delete") {
        expect(end).toEqual({ status: 200, body: { deleted: ["parent", "existing"] } });
        expect(sent).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
        expect(f.sqlite.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([]);
      } else {
        expect(end.status).toBe(
          operation === "withdraw" ? 200 : operation === "deadline" ? 503 : 409,
        );
        expect(sent).toMatchObject({
          status: operation === "deadline" ? 503 : 409,
          body: { error: { code: operation === "deadline" ? "runner_unavailable" : "conflict" } },
        });
        expect(f.runtime.store.get("parent")).toMatchObject({
          ended: operation === "withdraw",
          lastSeq,
        });
        expect(
          f.sqlite
            .prepare(
              "SELECT id FROM conversations WHERE parent_conversation_id='parent' ORDER BY id",
            )
            .all(),
        ).toEqual([{ id: "existing" }]);
        expect(pendingStock(f)).toEqual([
          { kind: "instruction", state: "stocked" },
          { kind: "question", state: "stocked" },
        ]);
      }
      if (clock) {
        expect(
          f.sqlite
            .prepare("SELECT key FROM settings WHERE key GLOB 'runner-stock-send:*:outcome:*'")
            .all(),
        ).toEqual([]);
      } else {
        expect(
          f.sqlite.prepare("SELECT key FROM settings WHERE key GLOB 'runner-stock-send:*'").all(),
        ).toEqual([]);
      }
      if (busyChild) {
        const token: unknown = await busyChild.json();
        expect(
          (await f.link.forward("POST", "/conversations/existing/release/complete", token)).status,
        ).toBe(200);
        busyChild = undefined;
        expect(await sendStockInTest(f, kinds)).toMatchObject({ status: 200 });
      }
    } finally {
      unblock();
      if (busyChild)
        await f.link.forward(
          "POST",
          "/conversations/existing/release/complete",
          await busyChild.json(),
        );
    }
  },
  15_000,
);

const ordinaryCases = [
  { closed: false, kinds: "all" },
  { closed: true, kinds: "questions" },
  { closed: true, kinds: "instructions" },
  { closed: true, kinds: "all" },
] as const;

it.each(ordinaryCases)(
  "終了予約との競合がないストックを送る 取り下げ済み=$closed $kinds",
  async ({ closed, kinds }) => {
    const f = await fixture();
    await seedStockParent(f);
    if (closed) {
      expect(
        await f.request("POST", "/conversations/parent/withdraw", { stopIfWorking: true }),
      ).toEqual({ status: 200, body: { stageChangedAt: closedAt, worktree: null } });
    }
    const sendQuestions = kinds !== "instructions";
    const sendInstructions = kinds !== "questions";
    expect(await sendStockInTest(f, kinds)).toMatchObject({
      status: 200,
      body: {
        questions: sendQuestions ? [{ ok: true }] : [],
        instructions: {
          count: Number(sendInstructions),
          delivery: sendInstructions ? "delivered" : null,
        },
      },
    });
    expect(f.runtime.store.get("parent")?.ended).toBe(closed && !sendInstructions);
    expect(
      f.sqlite
        .prepare(
          "SELECT count(*) AS children FROM conversations WHERE parent_conversation_id='parent'",
        )
        .get(),
    ).toEqual({ children: Number(sendQuestions) });
    expect(pendingStock(f)).toEqual([
      { kind: "instruction", state: sendInstructions ? "sent" : "stocked" },
      { kind: "question", state: sendQuestions ? "sent" : "stocked" },
    ]);
  },
);

it("（US-093）会話を手動のステータスに変えたり閉じたり開き直したりすると、マージ待ちの列と PR の自動マージの記録を消し、PR は残す", async () => {
  const seedRows = (sqlite: OpenedDatabase["sqlite"], project: string) => {
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO conversations (id,project_id,kind,title,cwd,run_state,stage,stage_changed_at,closed_at,last_activity_at) VALUES ('c','p','chat','c',?,'idle','merge_approval',100,NULL,100)",
      )
      .run(project);
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO conversation_merge_approvals (conversation_id,worktree_id,branch,"commit",issues,created_at) VALUES ('c','wt','feature/x','abc','[]',100)`,
      )
      .run();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO conversation_merge_queue (conversation_id,queued_at,resolving_since,auto_merges) VALUES ('c',100,NULL,0)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,mergeable,checks,fetched_at,fetch_error,created_at) VALUES ('c','https://github.com/o/r/pull/42','reported',42,'open',0,'',0,'mergeable','passed',100,'',100)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO conversation_pr_merges (conversation_id,url,number,state,auto_fixes,ci_since,created_at) VALUES ('c','https://github.com/o/r/pull/42',42,'waiting_ci',0,100,100)",
      )
      .run();
  };
  const f = await fixture({ seed: (sqlite, project) => seedRows(sqlite, project) });
  const count = (table: string) =>
    f.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE conversation_id='c'`).get();

  expect(await f.request("PUT", "/conversations/c/status", { status: "pending" })).toEqual({
    status: 200,
    body: { status: "pending" },
  });
  expect({
    approval: count("conversation_merge_approvals"),
    queue: count("conversation_merge_queue"),
    prMerge: count("conversation_pr_merges"),
    pullRequests: count("conversation_pull_requests"),
  }).toEqual({
    approval: { count: 0 },
    queue: { count: 0 },
    prMerge: { count: 0 },
    pullRequests: { count: 1 },
  });

  seedRows(f.sqlite, f.project);
  expect(
    await f.request("POST", "/conversations/c/withdraw", { stopIfWorking: false }),
  ).toMatchObject({ status: 200 });
  expect(
    f.sqlite
      .prepare("SELECT stage, stage_changed_at AS stageChangedAt FROM conversations WHERE id='c'")
      .get(),
  ).toEqual({
    stage: "withdrawn",
    stageChangedAt: closedAt,
  });
  expect({
    approval: count("conversation_merge_approvals"),
    queue: count("conversation_merge_queue"),
    prMerge: count("conversation_pr_merges"),
    pullRequests: count("conversation_pull_requests"),
  }).toEqual({
    approval: { count: 0 },
    queue: { count: 0 },
    prMerge: { count: 0 },
    pullRequests: { count: 1 },
  });

  expect((await f.send("c", "開き直して")).status).toBe(202);
  await expect
    .poll(() =>
      f.sqlite
        .prepare("SELECT stage, stage_manual AS stageManual FROM conversations WHERE id='c'")
        .get(),
    )
    .toEqual({ stage: "reply", stageManual: 0 });
  expect({
    approval: count("conversation_merge_approvals"),
    prMerge: count("conversation_pr_merges"),
    pullRequests: count("conversation_pull_requests"),
  }).toEqual({
    approval: { count: 0 },
    prMerge: { count: 0 },
    pullRequests: { count: 1 },
  });
});
