import { realpathSync } from "node:fs";
import { join } from "node:path";
import { ok } from "neverthrow";
import { afterEach, expect, it } from "vite-plus/test";
import { startRunnerApp } from "../../../../runner/app";
import type { PublicConversation } from "../../../../shared/conversation/api";
import { openDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import {
  worktreeFetchNotice,
  worktreeInterruptedMessage,
  worktreeProjectRemovedMessage,
} from "../../../../shared/workspace/worktree-preparation";
import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import { directoriesIn, testEnvironment } from "../../../../test/directories";
import { FakeGit } from "../../../../test/fake-git";
import { createApp } from "../../../app";
import { RunnerLink } from "../../../runner-link";
import { incomingWith } from "../../identity/test-support";
import { createStockDependencies } from "../../stock/adapter/dependencies";
import {
  createWorkspaceAgent,
  WorkspaceClock,
} from "../../workspace/adapter/worktree-conversation-test-support";
import { createWorkspaceDependencies } from "../../workspace/adapter/dependencies";
import { createProjectDependencies } from "../../workspace/adapter/project-dependencies";
import { createWorktreeDependencies } from "../../workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "../../workspace/adapter/conversation-workspace-port";
import { createPtySessions } from "../../workspace/adapter/pty-session";
import { WorktreePreparationRunner } from "../../workspace/adapter/worktree-preparation-runner";
import { createConversationDependencies } from "./dependencies";
import { createLifecycleDependencies } from "./lifecycle-dependencies";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function createSerial() {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(id) ?? Promise.resolve();
    const task = previous.then(run, run);
    queues.set(id, task);
    const cleanup = () => {
      if (queues.get(id) === task) queues.delete(id);
    };
    void task.then(cleanup, cleanup);
    return task;
  };
}

type PreparationRow = {
  state: "preparing" | "ready" | "failed";
  phase: string | null;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  notice: string | null;
};

async function fixture(options: { worktreeId?: () => string } = {}) {
  const home = realpathSync(createTempHome());
  const project = join(home, "project");
  const fake = new FakeGit();
  fake.init(project, { message: "Initial" });
  fake.addRemote(project);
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
  const serial = createSerial();
  const terminals = createPtySessions();
  const worktrees = createWorktreeDependencies(() => serverDb, {
    now: clock.now,
    id: options.worktreeId,
    inboxChanged: () => {},
    git: fake.worktreePort(),
    terminals,
  });
  const makeRunner = () =>
    new WorktreePreparationRunner({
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
      serial,
    });
  const preparation = makeRunner();
  const workspace = createWorkspaceDependencies(() => serverDb.db);
  let stockSequence = 0;
  const app = createApp({
    build: "test",
    conversations: {
      ...createConversationDependencies({
        sqlite: serverDb.sqlite,
        runner: link,
        id: () => `image-${++stockSequence}`,
        now: clock.now,
        changed: () => {},
        reopened: () => {},
      }),
      inboxChanged: () => {},
    },
    worktrees,
    worktreePreparation: preparation,
    workspace,
    stock: createStockDependencies({
      database: () => serverDb,
      workspace,
      runner: () => link,
      changed: () => {},
      id: () => `stock-op-${++stockSequence}`,
      now: clock.now,
    }),
    lifecycle: createLifecycleDependencies({
      database: () => serverDb,
      runner: { forward: (method, path, input) => link.forward(method, path, input) },
      git: fake.closingPort(),
      workspace: createConversationWorkspacePort(worktrees),
      log: () => {},
      now: clock.now,
      withdraw: async () => {},
      changed: () => {},
      conversationChanged: () => {},
      serial,
    }),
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
    await terminals.close();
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
  const start = (workspaceChoice: {
    kind: "project" | "new_worktree" | "worktree";
    name?: string;
    worktreeId?: string;
  }) =>
    request<{ conversation: PublicConversation; notice: string | null }>("POST", "/conversations", {
      projectId: "p",
      workspace: workspaceChoice,
    });
  const preparationRow = (id: string) =>
    serverDb.sqlite
      .prepare(
        "SELECT state, phase, started_at AS startedAt, finished_at AS finishedAt, error, notice FROM worktree_preparations WHERE conversation_id=?",
      )
      .get(id) as PreparationRow | undefined;
  const waitState = async (id: string, state: PreparationRow["state"]) => {
    await expect.poll(() => preparationRow(id)?.state, { timeout: 5_000 }).toBe(state);
    return preparationRow(id)!;
  };
  const snapshot = (id: string) =>
    request<{
      conversation: PublicConversation;
      queue: { id: string; text: string; stockItemId: string | null }[];
      worktreePreparation: PreparationRow | null;
    }>("GET", `/conversations/${id}`);
  const queueRows = (id: string) =>
    serverDb.sqlite
      .prepare(
        "SELECT id, text, stock_item_id AS stockItemId FROM queued_instructions WHERE conversation_id=? ORDER BY position",
      )
      .all(id) as { id: string; text: string; stockItemId: string | null }[];
  const send = (id: string, text: string, mode: "send" | "interrupt" = "send") =>
    request<{ result?: string; error?: { code: string; message: string } }>(
      "POST",
      `/conversations/${id}/messages`,
      { text, clientMessageId: `${text}-${++stockSequence}`, images: [], mode },
    );
  const addStock = (conversationId: string, kind: "instruction" | "question", text: string) => {
    const id = `01J00000000000000000000${String(++stockSequence).padStart(3, "0")}`;
    serverDb.sqlite
      .prepare(
        "INSERT INTO stock_items (id, conversation_id, kind, text, images, quote, state) VALUES (?, ?, ?, ?, '[]', ?, 'stocked')",
      )
      .run(
        id,
        conversationId,
        kind,
        text,
        JSON.stringify({ kind: "terminal", mode: "char", text: "" }),
      );
    return id;
  };
  const stockSend = (id: string, input: Record<string, unknown>) =>
    request<{
      instructions: { count: number; delivery: "delivered" | "queued" | null };
      questions: unknown[];
      error?: { code: string; message: string };
    }>("POST", `/conversations/${id}/stock/send`, {
      clientRequestId: `stock-${++stockSequence}`,
      ...input,
    });
  const retry = (id: string) =>
    request<{ result?: string; error?: { code: string; message: string } }>(
      "POST",
      `/conversations/${id}/worktree/retry`,
      {},
    );
  const close = (id: string) =>
    request<{ error?: { code: string; message: string } }>(
      "POST",
      `/conversations/${id}/withdraw`,
      { stopIfWorking: false },
    );
  const complete = (id: string) =>
    request<{ error?: { code: string; message: string } }>(
      "POST",
      `/conversations/${id}/complete`,
      { stopIfWorking: false },
    );
  const remove = (id: string) =>
    request<{ deleted?: string[]; error?: { code: string; message: string } }>(
      "DELETE",
      `/conversations/${id}`,
    );
  const closingSummary = (id: string) =>
    request<{ error?: { code: string; message: string } }>("GET", `/conversations/${id}/remaining`);
  const waitDelivered = async (count = 1) => {
    await expect.poll(() => sdk.delivered.length, { timeout: 5_000 }).toBe(count);
  };
  return {
    home,
    project,
    fake,
    serverDb,
    runnerDb,
    runner,
    sdk,
    link,
    preparation,
    makeRunner,
    request,
    start,
    preparationRow,
    waitState,
    snapshot,
    queueRows,
    send,
    addStock,
    stockSend,
    retry,
    close,
    complete,
    remove,
    closingSummary,
    waitDelivered,
  };
}

function holdAdd(fake: FakeGit) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let once = true;
  fake.before("add", async (...args: unknown[]) => {
    if (!once) return;
    once = false;
    entered();
    const signal = args[5] as AbortSignal | undefined;
    await Promise.race([
      gate,
      new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
    ]);
  });
  return { started, release };
}

function holdAddUntilAbort(fake: FakeGit) {
  let entered = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let once = true;
  fake.before("add", async (...args: unknown[]) => {
    if (!once) return;
    once = false;
    entered();
    const signal = args[5] as AbortSignal | undefined;
    await new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  });
  return { started };
}

it("作成の応答は完了を待たずに返り、作成中に送った指示とストックの指示は預けられ、作成が終わると 1 通にまとめて 1 回だけ届く", async () => {
  const f = await fixture();
  const held = holdAdd(f.fake);

  const response = await f.start({ kind: "new_worktree", name: "queued" });
  expect(response).toMatchObject({ status: 201, body: { notice: null } });
  const conversation = response.body.conversation;
  await held.started;
  const preparing = await f.snapshot(conversation.id);
  expect(preparing.status).toBe(200);
  expect(preparing.body.worktreePreparation).toMatchObject({
    state: "preparing",
    phase: "creating",
  });

  const first = await f.send(conversation.id, "最初の指示");
  expect(first.status).toBe(202);
  expect(first.body.result).toBe("queued");
  const second = await f.send(conversation.id, "次の指示");
  expect(second.status).toBe(202);
  expect(second.body.result).toBe("queued");
  const stockId = f.addStock(conversation.id, "instruction", "ストックの指示");
  const stock = await f.stockSend(conversation.id, {
    kinds: "instructions",
    stockIds: [stockId],
  });
  expect(stock.status).toBe(200);
  expect(stock.body).toMatchObject({
    instructions: { count: 1, delivery: "queued" },
    questions: [],
  });
  expect(
    f.serverDb.sqlite.prepare("SELECT state FROM stock_items WHERE id=?").get(stockId),
  ).toEqual({ state: "sent" });
  expect(f.queueRows(conversation.id)).toMatchObject([
    { text: "最初の指示", stockItemId: null },
    { text: "次の指示", stockItemId: null },
    { stockItemId: stockId },
  ]);

  const reopened = await f.snapshot(conversation.id);
  expect(reopened.body.worktreePreparation).toMatchObject({ state: "preparing" });
  expect(reopened.body.queue).toHaveLength(3);
  expect(f.sdk.delivered).toEqual([]);
  expect(f.sdk.opened).toEqual([]);

  held.release();
  const ready = await f.waitState(conversation.id, "ready");
  expect(ready).toMatchObject({ state: "ready", phase: null, notice: null });
  await f.waitDelivered(1);
  expect(f.queueRows(conversation.id)).toEqual([]);
  expect(f.sdk.delivered).toHaveLength(1);
  const text = f.sdk.delivered[0]!.text;
  expect(text).toContain("最初の指示");
  expect(text).toContain("次の指示");
  expect(text).toContain("ストックの指示");
  expect(text.indexOf("最初の指示")).toBeLessThan(text.indexOf("次の指示"));
  expect(text.indexOf("次の指示")).toBeLessThan(text.indexOf("ストックの指示"));
  await expect
    .poll(() => f.runner.runtime.store.get(conversation.id)?.runState, { timeout: 5_000 })
    .toBe("idle");
  expect(f.sdk.delivered).toHaveLength(1);
  expect(f.sdk.opened).toMatchObject([{ cwd: conversation.cwd, resume: false }]);
});

it("作成中は、取り下げ・完了・削除・取り下げ前の確かめ・届く前の指示を送る操作・ストックの質問・ファイルとスキルとターミナルを 409 で断る", async () => {
  const f = await fixture();
  const held = holdAdd(f.fake);
  const response = await f.start({ kind: "new_worktree", name: "refuse" });
  const id = response.body.conversation.id;
  await held.started;
  await f.send(id, "預ける指示");
  const questionId = f.addStock(id, "question", "質問のストック");

  expect(await f.close(id)).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を作成中です。作成が終わってから取り下げてください",
      },
    },
  });
  expect(await f.complete(id)).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を作成中です。作成が終わってから完了にしてください",
      },
    },
  });
  expect(f.serverDb.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(id)).toEqual({
    stage: null,
  });
  expect(await f.closingSummary(id)).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を作成中です。作成が終わってから完了か取り下げをしてください。",
      },
    },
  });
  expect(await f.remove(id)).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を作成中です。作成が終わってから削除してください。",
      },
    },
  });
  expect(await f.send(id, "")).toMatchObject({
    status: 409,
    body: {
      error: { code: "conflict", message: "worktree を作成中です。作成が終わってから送れます。" },
    },
  });
  expect(await f.retry(id)).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "worktree を作成中です。" } },
  });
  expect(await f.stockSend(id, { kinds: "questions", stockIds: [questionId] })).toMatchObject({
    status: 409,
    body: {
      error: { code: "conflict", message: "worktree を作成中です。作成が終わってから使えます。" },
    },
  });
  for (const path of [
    `/conversations/${id}/files`,
    `/conversations/${id}/files/content?path=README.md`,
    `/conversations/${id}/search?mode=name&q=a`,
    `/conversations/${id}/changes`,
    `/conversations/${id}/directory`,
    `/conversations/${id}/commands`,
  ])
    expect(await f.request("GET", path), path).toMatchObject({
      status: 409,
      body: {
        error: { code: "conflict", message: "worktree を作成中です。作成が終わってから使えます。" },
      },
    });
  expect(await f.request("POST", `/conversations/${id}/stop`)).toMatchObject({
    status: 409,
    body: { error: { code: "conflict" } },
  });
  expect(await f.request("POST", `/conversations/${id}/resume`)).toMatchObject({
    status: 409,
    body: { error: { code: "conflict" } },
  });
  expect(
    await f.request("POST", "/terminals", {
      projectId: "p",
      worktreeId: null,
      conversationId: id,
      cols: 80,
      rows: 24,
    }),
  ).toMatchObject({
    status: 409,
    body: {
      error: { code: "conflict", message: "worktree を作成中です。作成が終わってから使えます。" },
    },
  });
  expect(
    f.serverDb.sqlite.prepare("SELECT closed_at FROM conversations WHERE id=?").get(id),
  ).toEqual({ closed_at: null });
  expect(f.queueRows(id)).toHaveLength(1);

  held.release();
  await f.waitState(id, "ready");
  await f.waitDelivered(1);
});

it("既定ブランチを取得できなかったときは、作成が終わったあとに注意の文が残り、預けた指示が届く", async () => {
  const f = await fixture();
  const held = holdAdd(f.fake);
  f.fake.failNext("fetch", "fatal: unable to access the remote");

  const response = await f.start({ kind: "new_worktree", name: "offline" });
  expect(response).toMatchObject({ status: 201, body: { notice: null } });
  const id = response.body.conversation.id;
  await held.started;
  await f.send(id, "オフラインの指示");
  held.release();
  const ready = await f.waitState(id, "ready");
  expect(ready.notice).toBe(worktreeFetchNotice);
  const snapshot = await f.snapshot(id);
  expect(snapshot.body.worktreePreparation).toMatchObject({
    state: "ready",
    notice: worktreeFetchNotice,
  });
  await f.waitDelivered(1);
  expect(f.sdk.delivered[0]?.text).toContain("オフラインの指示");
});

it("作成に失敗すると会話と預けた指示が残り、失敗の理由が出て、作り直すと worktree が作られて預けた指示が届く", async () => {
  const f = await fixture();
  const held = holdAdd(f.fake);
  f.fake.failNext("add", "fatal: post-checkout hook failed");

  const response = await f.start({ kind: "new_worktree", name: "retry-me" });
  const id = response.body.conversation.id;
  await held.started;
  await f.send(id, "失敗しても残る指示");
  held.release();
  const failed = await f.waitState(id, "failed");
  expect(failed).toMatchObject({
    state: "failed",
    phase: null,
    error: "fatal: post-checkout hook failed",
  });
  expect(await f.snapshot(id)).toMatchObject({
    status: 200,
    body: {
      worktreePreparation: {
        state: "failed",
        phase: null,
        error: "fatal: post-checkout hook failed",
      },
    },
  });
  expect(f.queueRows(id)).toHaveLength(1);
  expect(f.sdk.delivered).toEqual([]);
  expect(await f.send(id, "")).toMatchObject({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree を作成できませんでした。作り直してから送れます。",
      },
    },
  });
  expect(await f.send(id, "失敗中に預ける指示")).toMatchObject({
    status: 202,
    body: { result: "queued" },
  });

  const retried = await f.retry(id);
  expect(retried).toEqual({ status: 202, body: { result: "started" } });
  await f.waitState(id, "ready");
  await f.waitDelivered(1);
  expect(f.fake.currentBranch(response.body.conversation.cwd)).toBe("retry-me");
  expect(f.sdk.delivered[0]?.text).toContain("失敗しても残る指示");
  expect(f.sdk.delivered[0]?.text).toContain("失敗中に預ける指示");
  expect(await f.retry(id)).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "worktree は作成済みです。" } },
  });
});

it("作り直しを同時に 2 回送っても作成が 1 回だけ始まり、もう片方は 409 になる", async () => {
  const f = await fixture();
  f.fake.failNext("add", "fatal: post-checkout hook failed");
  const response = await f.start({ kind: "new_worktree", name: "twice" });
  const id = response.body.conversation.id;
  await f.waitState(id, "failed");

  const held = holdAdd(f.fake);
  const results = await Promise.all([f.retry(id), f.retry(id)]);
  expect(results.map((result) => result.status).sort((a, b) => a - b)).toEqual([202, 409]);
  expect(results.find((result) => result.status === 409)?.body).toEqual({
    error: { code: "conflict", message: "worktree を作成中です。" },
  });
  await held.started;
  expect(f.fake.calls.filter(({ method }) => method === "add")).toHaveLength(2);
  held.release();
  await f.waitState(id, "ready");
});

it("作成中にプロジェクトの登録を解除すると、作成を止めて失敗の理由を残し、途中の worktree を片付ける", async () => {
  const f = await fixture();
  const held = holdAddUntilAbort(f.fake);
  const response = await f.start({ kind: "new_worktree", name: "removed" });
  const id = response.body.conversation.id;
  await held.started;
  await f.send(id, "解除でも残る指示");

  const removed = await f.request("DELETE", "/projects/p");
  expect(removed.status).toBe(200);
  const failed = await f.waitState(id, "failed");
  expect(failed.error).toBe(worktreeProjectRemovedMessage);
  expect(
    f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations WHERE id=?").get(id),
  ).toEqual({ n: 1 });
  expect(f.queueRows(id)).toHaveLength(1);
  expect(f.sdk.delivered).toEqual([]);
  expect(
    f.serverDb.sqlite.prepare("SELECT removed_at FROM worktrees WHERE branch='removed'").get(),
  ).toEqual({ removed_at: null });
});

it("共有排他を取れないときは予約を取り下げて 409 を返し、会話を作らない", async () => {
  const f = await fixture({ worktreeId: () => "locked-worktree" });
  const activity = createWorktreeActivity(f.serverDb.directories.state);
  const held = activity.acquire(["locked-worktree"]);
  expect(held.isOk()).toBe(true);

  const response = await f.start({ kind: "new_worktree", name: "locked" });

  expect(response).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "worktree を作成中です。" } },
  });
  expect(f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations").get()).toEqual({
    n: 0,
  });
  expect(
    f.serverDb.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id='locked-worktree'").get(),
  ).toEqual({ removed_at: 1000 });
  held._unsafeUnwrap().release();
});

it("作成中に画面のサーバーを起動し直すと、準備中の行を失敗にして理由を残し、作り直すと作成が始まる", async () => {
  const f = await fixture();
  const held = holdAddUntilAbort(f.fake);
  const response = await f.start({ kind: "new_worktree", name: "restarted" });
  const id = response.body.conversation.id;
  await held.started;
  await f.send(id, "再起動でも残る指示");

  await f.preparation.shutdown();
  const restarted = f.makeRunner();
  expect(restarted.recover()).toEqual([]);
  const failed = await f.waitState(id, "failed");
  expect(failed.error).toBe(worktreeInterruptedMessage);
  expect(
    f.serverDb.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations WHERE id=?").get(id),
  ).toEqual({ n: 1 });
  expect(f.queueRows(id)).toHaveLength(1);
  expect(f.sdk.delivered).toEqual([]);

  const retried = await restarted.retry(id);
  expect(retried.isOk()).toBe(true);
  await f.waitState(id, "ready");
  await f.waitDelivered(1);
  expect(f.sdk.delivered[0]?.text).toContain("再起動でも残る指示");
  await restarted.shutdown();
});

it("作成済みで準備の行が残る会話を閉じると準備の行を消し、失敗した会話は閉じられる", async () => {
  const f = await fixture();
  const first = await f.start({ kind: "new_worktree", name: "close-ready" });
  const firstId = first.body.conversation.id;
  await f.waitState(firstId, "ready");
  expect(await f.close(firstId)).toMatchObject({ status: 200 });
  expect(
    f.serverDb.sqlite
      .prepare("SELECT COUNT(*) AS n FROM worktree_preparations WHERE conversation_id=?")
      .get(firstId),
  ).toEqual({ n: 0 });

  f.fake.failNext("add", "fatal: hook failed");
  const second = await f.start({ kind: "new_worktree", name: "close-failed" });
  const secondId = second.body.conversation.id;
  await f.waitState(secondId, "failed");
  expect(await f.close(secondId)).toMatchObject({ status: 200 });
  expect(
    f.serverDb.sqlite
      .prepare("SELECT COUNT(*) AS n FROM worktree_preparations WHERE conversation_id=?")
      .get(secondId),
  ).toEqual({ n: 0 });
});

it("閉じた会話には預けた指示を配達しない", async () => {
  const f = await fixture();
  const created = await f.request<{ conversation: PublicConversation }>("POST", "/conversations", {
    projectId: "p",
    workspace: { kind: "project" },
  });
  const id = created.body.conversation.id;
  await expect.poll(() => f.runner.runtime.store.get(id) !== null).toBe(true);
  expect(await f.close(id)).toMatchObject({ status: 200 });
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO queued_instructions (id, conversation_id, text, images, position, created_at) VALUES ('q1', ?, '閉じたあとの指示', '[]', 1, 1000)",
    )
    .run(id);
  const delivered = await f.link.call("POST", `/conversations/${id}/queue/deliver`, {
    from_preparation: true,
  });
  expect(delivered._unsafeUnwrap()).toMatchObject({
    status: 409,
    body: { error: { code: "conflict" } },
  });
  expect(f.runner.runtime.store.queue(id)).toHaveLength(1);
  expect(f.sdk.delivered).toEqual([]);
});

it("作成中と失敗中は、預けた指示の配達とスレッドの分岐を 409 で断る", async () => {
  const f = await fixture();
  const held = holdAdd(f.fake);
  const preparing = await f.start({ kind: "new_worktree", name: "preparing-deliver" });
  const preparingId = preparing.body.conversation.id;
  await held.started;
  await f.send(preparingId, "作成中の指示");

  const refused = async (id: string, message: string) => {
    const before = f.sdk.delivered.length;
    for (const input of [{ from_preparation: true }, undefined]) {
      const delivered = await f.link.call("POST", `/conversations/${id}/queue/deliver`, input);
      expect(delivered._unsafeUnwrap()).toMatchObject({
        status: 409,
        body: { error: { code: "conflict", message } },
      });
    }
    const forked = await f.link.call("POST", `/conversations/${id}/fork`, {
      title: "分岐",
      kind: "thread",
    });
    expect(forked._unsafeUnwrap()).toMatchObject({
      status: 409,
      body: { error: { code: "conflict", message } },
    });
    expect(f.queueRows(id)).toHaveLength(1);
    expect(f.sdk.delivered).toHaveLength(before);
  };

  await refused(preparingId, "worktree を作成中です。作成が終わってから使えます。");
  held.release();
  await f.waitState(preparingId, "ready");
  await f.waitDelivered(1);

  f.fake.failNext("add", "fatal: hook failed");
  const failing = await f.start({ kind: "new_worktree", name: "failed-deliver" });
  const failedId = failing.body.conversation.id;
  await f.waitState(failedId, "failed");
  await f.send(failedId, "失敗中の指示");
  await refused(failedId, "worktree を作成できませんでした。作り直してから使えます。");
});

it("終了の予約があるあいだは、作成完了時の自動の配達を 409 で断る", async () => {
  const f = await fixture();
  const created = await f.start({ kind: "new_worktree", name: "release-deliver" });
  const id = created.body.conversation.id;
  await f.waitState(id, "ready");
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO queued_instructions (id, conversation_id, text, images, position, created_at) VALUES ('q-release', ?, '予約中の指示', '[]', 1, 1000)",
    )
    .run(id);

  let releaseGate = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const blocked = f.runner.runtime.serial(id, async () => {
    await gate;
    return ok(undefined);
  });
  const deliver = f.runner.runtime.deliverQueue;
  let deliverReached = () => {};
  const deliverQueued = new Promise<void>((resolve) => {
    deliverReached = resolve;
  });
  f.runner.runtime.deliverQueue = (...args) => {
    deliverReached();
    return deliver(...args);
  };
  let token: string | null = null;
  try {
    const delivering = f.link.call("POST", `/conversations/${id}/queue/deliver`, {
      from_preparation: true,
    });
    await deliverQueued;
    const reserving = f.link.call("POST", `/conversations/${id}/release/reserve`, {
      only_idle: false,
    });
    await expect.poll(() => f.runner.runtime.releases.has(id)).toBe(true);
    releaseGate();
    const reserved = (await reserving)._unsafeUnwrap();
    expect(reserved).toMatchObject({ status: 200 });
    token = (reserved.body as { token: string }).token;
    expect((await delivering)._unsafeUnwrap()).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect(f.queueRows(id)).toHaveLength(1);
    expect(f.sdk.delivered).toEqual([]);
  } finally {
    releaseGate();
    if (token) {
      await f.link.call("POST", `/conversations/${id}/release/complete`, { token });
    }
    await blocked;
  }
});

it("準備の行が無い通常会話への配達は、作成完了時の自動の配達でも 409 で断る", async () => {
  const f = await fixture();
  const created = await f.request<{ conversation: PublicConversation }>("POST", "/conversations", {
    projectId: "p",
    workspace: { kind: "project" },
  });
  const id = created.body.conversation.id;
  await expect.poll(() => f.runner.runtime.store.get(id) !== null).toBe(true);
  f.serverDb.sqlite
    .prepare(
      "INSERT INTO queued_instructions (id, conversation_id, text, images, position, created_at) VALUES ('q-project', ?, '準備の行が無い指示', '[]', 1, 1000)",
    )
    .run(id);

  const delivered = await f.link.call("POST", `/conversations/${id}/queue/deliver`, {
    from_preparation: true,
  });

  expect(delivered._unsafeUnwrap()).toMatchObject({
    status: 409,
    body: { error: { code: "conflict" } },
  });
  expect(f.queueRows(id)).toHaveLength(1);
  expect(f.sdk.delivered).toEqual([]);
});
