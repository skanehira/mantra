import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { err } from "neverthrow";
import { startRunnerApp } from "../../app";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  toolResultContent,
  type OpenedDatabase,
} from "../../../shared/db/test-helpers";
import {
  conversations,
  projects,
  scheduledTaskDeliveries,
  scheduledTasks,
  scheduledTaskWorktreeReservations,
  worktreePreparations,
  worktrees,
  workspaces,
} from "../../../shared/db/schema";
import {
  apiProviderKeyMissingMessage,
  fireworksDefaultModel,
  ollamaDefaultModel,
} from "../../../shared/agent";
import { agentGroupMessages } from "../../../shared/schedule/task";
import type { AgentScript } from "../../../shared/agent-script";
import type { RunnerNotice } from "../../../shared/ipc";
import { ScriptedAgent } from "../conversation/adapter/scripted-agent";
import { RunnerLink } from "../../../server/runner-link";
import { testEnvironment } from "../../../test/directories";
import { FakeGit } from "../../../test/fake-git";
import { fakeImplementationGit } from "../../../test/fake-implementation-git";
import { worktreeGitDirectory } from "../../../shared/workspace/git-registration";
import { ManualClock } from "../../../test/manual-clock";
import { registeredCommands } from "../../../test/registered-commands";
import { cleanupConsumedConversations } from "../conversation/adapter/cleanup-conversations";
import { deliveriesToPrune, type RetentionLimits } from "./domain/retention";

const TZ = "Asia/Tokyo";
const T0 = Date.parse("2026-12-27T08:00:00+09:00");

type Pending = { promise: Promise<void>; resolve: () => void };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scheduleFixture(
  script: AgentScript = { rules: [], fallback: [{ hold: true }] },
  retention?: Partial<RetentionLimits>,
) {
  let home = "";
  let opened: OpenedDatabase;
  let runnerDatabase: OpenedDatabase;
  let fake = new FakeGit();
  let runner: Awaited<ReturnType<typeof startRunnerApp>>;
  let agent: ScriptedAgent;
  let link: RunnerLink;
  let currentScript = script;
  const clock = new ManualClock(T0);
  const notices: RunnerNotice[] = [];
  const logs: string[] = [];
  const noticeListeners = new Set<() => void>();
  const pending = new Map<string, Pending>();
  const command = (name: string): Promise<void> => {
    const entry = pending.get(name);
    if (entry) return entry.promise;
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    pending.set(name, { promise, resolve });
    return promise;
  };
  const release = (name: string) => {
    const entry = pending.get(name);
    pending.delete(name);
    entry?.resolve();
  };
  const start = async () => {
    runnerDatabase = openMigratedDatabase(home);
    agent = new ScriptedAgent(
      currentScript,
      randomUUID,
      registeredCommands({
        wait: async () => {
          await command("wait");
          return { stdout: "done\n", stderr: "", exitCode: 0 };
        },
      }),
    );
    runner = await startRunnerApp({
      database: runnerDatabase,
      environment: testEnvironment(home),
      agent,
      appRepository: join(home, "app"),
      git: () => ({ ...fake.runnerPorts(), implementation: fakeImplementationGit(fake, home) }),
      clock,
      timeZone: TZ,
      ...(retention ? { scheduleRetention: retention } : {}),
      log: (entry) => {
        logs.push(JSON.stringify(entry));
      },
    });
  };
  const connect = async () => {
    await new Promise<void>((resolve) => {
      link = new RunnerLink({
        socket: `${home}/runner.sock`,
        log: () => {},
        notice: (notice) => {
          notices.push(notice);
          for (const listener of noticeListeners) listener();
        },
        connection: (connected) => {
          if (connected) resolve();
        },
      });
      link.start();
    });
  };
  home = createTempHome();
  fake = new FakeGit();
  fake.init(home, { files: { "README.md": "# shop\n" } });
  fake.addRemote(home);
  opened = openMigratedDatabase(home);
  clock.time = T0;
  opened.db
    .insert(workspaces)
    .values({ id: "w", name: "既定", createdAt: 1 })
    .onConflictDoNothing()
    .run();
  opened.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p",
      name: "shop-api",
      path: home,
      defaultBranch: "main",
    })
    .run();
  await start();
  await connect();
  cleanups.push(async () => {
    for (const name of pending.keys()) release(name);
    link?.stop();
    await runner?.shutdown();
    runnerDatabase?.close();
    opened?.close();
    if (home) removeTempHome(home);
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const result = await link.call(method, path, body);
    if (result.isErr()) throw new Error(`IPC に失敗しました: ${result.error.message}`);
    return result.value as { status: number; body: any };
  };
  const seedConversation = (
    id: string,
    values: Partial<typeof conversations.$inferInsert> = {},
  ): void => {
    opened.db
      .insert(conversations)
      .values({
        id,
        projectId: "p",
        kind: "chat",
        title: id,
        cwd: home,
        runState: "idle",
        ...values,
      })
      .run();
  };
  const createTask = async (input: {
    title?: string;
    prompt?: string;
    timing?: unknown;
    target?: unknown;
    agent?: unknown;
    apiProvider?: unknown;
    model?: unknown;
  }) => {
    const response = await call("POST", "/schedule/tasks", {
      title: input.title ?? "デプロイの確認",
      prompt: input.prompt ?? "状態を確認してください。",
      timing: input.timing ?? { kind: "daily", time: "09:00" },
      target: input.target ?? { kind: "new_once", projectId: "p" },
      ...(input.agent === undefined ? {} : { agent: input.agent }),
      ...(input.apiProvider === undefined ? {} : { apiProvider: input.apiProvider }),
      ...(input.model === undefined ? {} : { model: input.model }),
    });
    if (response.status !== 201) throw new Error(JSON.stringify(response.body));
    return response.body.task;
  };
  const taskRow = (id: string) =>
    opened.db.select().from(scheduledTasks).where(eq(scheduledTasks.id, id)).get()!;
  const conversationRow = (id: string) =>
    opened.db.select().from(conversations).where(eq(conversations.id, id)).get();
  const worktreeRow = (id: string) =>
    opened.db.select().from(worktrees).where(eq(worktrees.id, id)).get();
  const worktreeRows = () => opened.db.select().from(worktrees).all();
  const reservationRow = (taskId: string) =>
    opened.db
      .select()
      .from(scheduledTaskWorktreeReservations)
      .where(eq(scheduledTaskWorktreeReservations.taskId, taskId))
      .get();
  const preparationRow = (conversationId: string) =>
    opened.db
      .select()
      .from(worktreePreparations)
      .where(eq(worktreePreparations.conversationId, conversationId))
      .get();
  const deliveryRows = (id: string) =>
    opened.db
      .select()
      .from(scheduledTaskDeliveries)
      .where(eq(scheduledTaskDeliveries.taskId, id))
      .all();
  const events = (id: string) =>
    opened.sqlite
      .prepare(
        "SELECT seq, type, payload FROM conversation_events WHERE conversation_id = ? ORDER BY seq",
      )
      .all(id) as { seq: number; type: string; payload: string }[];
  const queueRows = (id: string) =>
    opened.sqlite
      .prepare(
        "SELECT id, text, origin, delivery_context AS deliveryContext FROM queued_instructions WHERE conversation_id = ? ORDER BY position",
      )
      .all(id) as {
      id: string;
      text: string;
      origin: string | null;
      deliveryContext: string | null;
    }[];
  const deliveryRowsSorted = (id: string) =>
    opened.sqlite
      .prepare("SELECT * FROM scheduled_task_deliveries WHERE task_id = ? ORDER BY seq")
      .all(id) as {
      seq: number;
      task_id: string;
      occurrence_at: number;
      delivered_at: number;
      conversation_id: string;
      prompt: string;
    }[];
  return {
    events,
    queueRows,
    deliveryRowsSorted,
    get home() {
      return home;
    },
    get db() {
      return opened.db;
    },
    get opened() {
      return opened;
    },
    get fake() {
      return fake;
    },
    get runner() {
      return runner;
    },
    get agent() {
      return agent;
    },
    get clock() {
      return clock;
    },
    notices,
    logs,
    call,
    seedConversation,
    createTask,
    taskRow,
    conversationRow,
    worktreeRow,
    worktreeRows,
    reservationRow,
    preparationRow,
    deliveryRows,
    release,
    async restart(nextScript?: AgentScript) {
      if (nextScript !== undefined) currentScript = nextScript;
      await runner.shutdown();
      runnerDatabase.close();
      await start();
      link.stop();
      await connect();
    },
    async settle() {
      await runner.schedule.settle();
    },
    waitNotice(predicate: (notice: RunnerNotice) => boolean) {
      if (notices.some(predicate)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const listener = () => {
          if (notices.some(predicate)) {
            noticeListeners.delete(listener);
            resolve();
          }
        };
        noticeListeners.add(listener);
      });
    },
  };
}

describe("定期タスクの配達", () => {
  it("時刻になると新しい会話に定期タスクの指示が届き、記録とタスクの値が進む", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    expect(task).toMatchObject({
      title: "デプロイの確認",
      status: "active",
      revision: 1,
      nextRunAt: Date.parse("2026-12-27T09:00:00+09:00"),
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const updated = f.taskRow(task.id);
    const conversationId = updated.targetConversationId!;
    expect(conversationId).toBeTruthy();
    expect(updated).toMatchObject({
      status: "active",
      revision: 2,
      lastDeliveredAt: Date.parse("2026-12-27T09:00:00+09:00"),
      lastOccurrenceAt: Date.parse("2026-12-27T09:00:00+09:00"),
      lastDeliveryConversationId: conversationId,
      lastError: null,
      nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
    });
    const deliveries = f.deliveryRows(task.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      conversationId,
      occurrenceAt: Date.parse("2026-12-27T09:00:00+09:00"),
      deliveredAt: Date.parse("2026-12-27T09:00:00+09:00"),
      prompt: "状態を確認してください。",
    });
    const event = f.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .get()!;
    expect(event.lastSeq).toBe(1);
    const rows = f.events(conversationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("user_message");
    expect(JSON.parse(rows[0]!.payload)).toMatchObject({
      text: `定期タスク「デプロイの確認」(id: ${task.id}) から届いた指示です。次の指示を実行してください。\n\n状態を確認してください。`,
      origin: "schedule",
      schedule: {
        task_id: task.id,
        title: "デプロイの確認",
        occurrence_at: Date.parse("2026-12-27T09:00:00+09:00"),
      },
    });
    await f.waitNotice((notice) => notice.kind === "schedule");
  });

  it("最初の実行で会話を作るタスクは題名がタスクの題名の会話を作り、次の回は同じ会話に届ける", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const afterFirst = f.taskRow(task.id);
    const conversationId = afterFirst.targetConversationId!;
    expect(conversationId).toBeTruthy();
    expect(afterFirst.lastDeliveryConversationId).toBe(conversationId);
    const conversation = f.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .get()!;
    const worktree = f.worktreeRow(conversation.worktreeId!)!;
    expect(conversation).toMatchObject({
      kind: "chat",
      title: "デプロイの確認",
      cwd: worktree.path,
      worktreeId: worktree.id,
    });
    expect(worktree).toMatchObject({
      projectId: "p",
      branchCreated: true,
      origin: "user",
      keepAfterConversation: false,
      removedAt: null,
    });
    expect(f.fake.worktreePaths(f.home)).toContain(worktree.path);
    expect(f.fake.branches(f.home)).toContain(worktree.branch);
    expect(f.reservationRow(task.id)).toBeUndefined();
    const listed = (await f.fake.worktreePort().list(f.home))._unsafeUnwrap();
    expect(listed.find((entry) => entry.path === worktree.path)?.locked).toBeNull();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    const afterSecond = f.taskRow(task.id);
    expect(afterSecond.targetConversationId).toBe(conversationId);
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.deliveryRows(task.id).every((row) => row.conversationId === conversationId)).toBe(
      true,
    );
  });

  it("実行のたびに新しい会話を作るタスクは配達のたびに日時の付いた題名の会話を作る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    const deliveries = f.deliveryRows(task.id);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]!.conversationId).not.toBe(deliveries[1]!.conversationId);
    const titles = deliveries.map((delivery) => {
      const row = f.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, delivery.conversationId))
        .get()!;
      return row.title;
    });
    expect(titles).toEqual([
      "デプロイの確認 · 2026-12-27 09:00",
      "デプロイの確認 · 2026-12-28 09:00",
    ]);
    expect(f.taskRow(task.id).targetConversationId).toBeNull();
    const rows = deliveries.map((delivery) => f.conversationRow(delivery.conversationId)!);
    expect(new Set(rows.map((row) => row.cwd)).size).toBe(2);
    for (const row of rows) {
      expect(row.worktreeId).toBeTruthy();
      expect(f.worktreeRow(row.worktreeId!)?.path).toBe(row.cwd);
      expect(f.fake.worktreePaths(f.home)).toContain(row.cwd);
    }
  });
});

describe("定期タスクの新しい会話の worktree", () => {
  const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
  const relock = (path: string, creation: { lockReason?: string }) => {
    const admin = worktreeGitDirectory(path)!;
    writeFileSync(join(admin, "locked"), `${creation.lockReason}\n`);
    writeFileSync(join(admin, "index"), "");
  };

  it("新しい会話を作る配達で worktree を作れないときは、会話も記録も残さず、理由を残して次の管理の操作で試し直す", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    f.fake.failNext("add", "fatal: worktree を作れませんでした");
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      revision: 2,
      lastError: "fatal: worktree を作れませんでした",
      nextRunAt: Date.parse("2026-12-27T09:00:00+09:00"),
    });
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRows().every((row) => row.removedAt !== null)).toBe(true);
    expect(f.fake.worktreePaths(f.home)).toEqual([f.home]);
    expect(f.fake.branches(f.home)).toEqual(["main"]);
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      title: "デプロイの確認 2",
    });
    expect(edited.status).toBe(200);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    expect(f.taskRow(task.id).lastError).toBeNull();
    const conversation = f.conversationRow(f.taskRow(task.id).targetConversationId!)!;
    expect(f.fake.worktreePaths(f.home)).toContain(conversation.cwd);
  });

  it("照合できない worktree を残したときは理由に場所を添え、次の配達で予約どおりの実体なら同じ worktree で作成を再開する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let reservedPath = "";
    f.fake.after("add", (_cwd, path) => {
      reservedPath = path as string;
      f.fake.edit(reservedPath, "src/a.ts");
    });
    const originalStart = f.runner.runtime.start;
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const failed = f.taskRow(task.id);
    expect(failed.lastError).toBe(`AI の実行を開けませんでした。 場所: ${reservedPath}`);
    expect(failed.status).toBe("active");
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    const reservation = f.reservationRow(task.id)!;
    expect(reservation.projectId).toBe("p");
    const reservedWorktree = f.worktreeRow(reservation.worktreeId)!;
    expect(reservedWorktree.removedAt).toBeNull();
    expect(f.fake.worktreePaths(f.home)).toContain(reservedPath);
    const listed = (await f.fake.worktreePort().list(f.home))._unsafeUnwrap();
    expect(listed.find((entry) => entry.path === reservedPath)?.locked).toBeNull();
    f.runner.runtime.start = originalStart;
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: failed.revision,
      title: "再開する",
    });
    expect(edited.status).toBe(200);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const conversation = f.conversationRow(f.deliveryRows(task.id)[0]!.conversationId)!;
    expect(conversation).toMatchObject({
      cwd: reservedPath,
      worktreeId: reservedWorktree.id,
      title: "再開する",
    });
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRow(reservedWorktree.id)?.removedAt).toBeNull();
    const afterResume = (await f.fake.worktreePort().list(f.home))._unsafeUnwrap();
    expect(afterResume.find((entry) => entry.path === reservedPath)?.locked).toBeNull();
  });

  it("予約と実体が合わないときは配達せず、予約を残して理由に場所を添える", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let mismatchPath = "";
    f.fake.after("add", (_cwd, path) => {
      mismatchPath = path as string;
      f.fake.edit(mismatchPath, "src/a.ts");
    });
    const originalStart = f.runner.runtime.start;
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    f.fake.removeWorktree(mismatchPath);
    mkdirSync(mismatchPath, { recursive: true });
    f.runner.runtime.start = originalStart;
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      title: "合わない実体",
    });
    expect(edited.status).toBe(200);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    expect(f.taskRow(task.id).lastError).toContain(
      `予約した worktree の作成先 ${mismatchPath} に別のファイルがあります。`,
    );
    expect(f.reservationRow(task.id)).toBeDefined();
  });

  it("予約どおりの実体もブランチも無いときは予約を取り下げて作り直す", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    const oldPath = join(f.home, ".claude", "worktrees", "chat-20260101-0000");
    f.opened.sqlite
      .prepare(
        "INSERT INTO worktrees (id, project_id, path, branch, branch_created, origin, keep_after_conversation) VALUES ('w1','p',?,?,1,'user',0)",
      )
      .run(oldPath, "chat-20260101-0000");
    f.opened.sqlite
      .prepare(
        "INSERT INTO scheduled_task_worktree_reservations (task_id, project_id, worktree_id, creation, notice, created_at) VALUES (?, 'p', 'w1', ?, NULL, ?)",
      )
      .run(
        task.id,
        JSON.stringify({
          directory: "missing",
          startCommit: f.fake.branchHead(f.home, "main")!,
          lockReason: "mantra-schedule-w1",
        }),
        T0,
      );
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const conversation = f.conversationRow(f.deliveryRows(task.id)[0]!.conversationId)!;
    expect(conversation.worktreeId).not.toBe("w1");
    expect(f.worktreeRow(conversation.worktreeId!)?.path).toBe(conversation.cwd);
    expect(f.worktreeRow("w1")?.removedAt).toEqual(expect.any(Number));
    expect(f.reservationRow(task.id)).toBeUndefined();
  });

  it("GitHub から既定ブランチを取得できないときは手元の既定ブランチから worktree を作り、会話の注意の行の準備を残す", async () => {
    const f = await scheduleFixture();
    f.fake.removeOrigin(f.home);
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    const conversation = f.conversationRow(conversationId)!;
    const worktree = f.worktreeRow(conversation.worktreeId!)!;
    expect(conversation.cwd).toBe(worktree.path);
    expect(f.fake.methods()).toContain("fetch");
    expect(f.preparationRow(conversationId)).toEqual({
      conversationId,
      worktreeId: worktree.id,
      state: "ready",
      phase: null,
      startedAt: T0 + 60 * 60 * 1000,
      finishedAt: T0 + 60 * 60 * 1000,
      error: null,
      notice,
    });
    expect(JSON.parse(f.events(conversationId)[0]!.payload).origin).toBe("schedule");
    expect(f.reservationRow(task.id)).toBeUndefined();
  });

  it("未完了の予約が残っているタスクを削除すると、照合できた worktree とブランチを片付けて予約を消す", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let reservedPath = "";
    f.fake.after("add", (_cwd, path) => {
      reservedPath = path as string;
      f.fake.edit(reservedPath, "src/a.ts");
    });
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const reservation = f.reservationRow(task.id)!;
    f.fake.restore(reservedPath, "src/a.ts");
    relock(reservedPath, reservation.creation);
    const removed = await f.call("POST", `/schedule/tasks/${task.id}/delete`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(removed.status).toBe(200);
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRow(reservation.worktreeId)?.removedAt).toEqual(expect.any(Number));
    expect(f.fake.worktreePaths(f.home)).toEqual([f.home]);
    expect(f.fake.branches(f.home)).toEqual(["main"]);
    expect(f.logs.some((line) => line.includes("片付けられませんでした"))).toBe(false);
  });

  it("片付けられない worktree は削除でも残して場所をログに残し、予約はタスクと一緒に消える", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let reservedPath = "";
    f.fake.after("add", (_cwd, path) => {
      reservedPath = path as string;
      f.fake.edit(reservedPath, "src/a.ts");
    });
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const reservation = f.reservationRow(task.id)!;
    const removed = await f.call("POST", `/schedule/tasks/${task.id}/delete`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(removed.status).toBe(200);
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRow(reservation.worktreeId)?.removedAt).toBeNull();
    expect(f.fake.worktreePaths(f.home)).toContain(reservedPath);
    expect(f.logs.some((line) => line.includes(reservedPath))).toBe(true);
    const listed = (await f.fake.worktreePort().list(f.home))._unsafeUnwrap();
    expect(listed.find((entry) => entry.path === reservedPath)?.locked).toBeNull();
  });

  it("配達先のプロジェクトを変える編集では未完了の予約の worktree を照合して片付ける", async () => {
    const f = await scheduleFixture();
    const p2Path = join(f.home, "p2");
    mkdirSync(p2Path, { recursive: true });
    f.fake.init(p2Path, { files: { "README.md": "# notes\n" } });
    f.fake.addRemote(p2Path);
    f.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p2",
        name: "notes-cli",
        path: p2Path,
        defaultBranch: "main",
      })
      .run();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let reservedPath = "";
    f.fake.after("add", (_cwd, path) => {
      if (!String(path).startsWith(join(f.home, ".claude", "worktrees"))) return;
      reservedPath = path as string;
      f.fake.edit(reservedPath, "src/a.ts");
    });
    const originalStart = f.runner.runtime.start;
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const reservation = f.reservationRow(task.id)!;
    f.fake.restore(reservedPath, "src/a.ts");
    relock(reservedPath, reservation.creation);
    f.runner.runtime.start = originalStart;
    const moved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      target: { kind: "new_once", projectId: "p2" },
    });
    expect(moved.status).toBe(200);
    await f.settle();
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRow(reservation.worktreeId)?.removedAt).toEqual(expect.any(Number));
    expect(f.fake.worktreePaths(f.home)).toEqual([f.home]);
    expect(f.fake.branches(f.home)).toEqual(["main"]);
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const conversation = f.conversationRow(f.deliveryRows(task.id)[0]!.conversationId)!;
    expect(conversation.projectId).toBe("p2");
    expect(conversation.cwd).toContain(join(p2Path, ".claude", "worktrees"));
  });

  it("終了したタスクを消す操作でも未完了の予約の worktree を照合して片付ける", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
    let reservedPath = "";
    f.fake.after("add", (_cwd, path) => {
      reservedPath = path as string;
      f.fake.edit(reservedPath, "src/a.ts");
    });
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const reservation = f.reservationRow(task.id)!;
    f.db
      .update(scheduledTasks)
      .set({ status: "ended", nextRunAt: null })
      .where(eq(scheduledTasks.id, task.id))
      .run();
    f.fake.restore(reservedPath, "src/a.ts");
    relock(reservedPath, reservation.creation);
    const cleared = await f.call("POST", "/schedule/tasks/clear-ended", {});
    expect(cleared.status).toBe(200);
    expect(cleared.body.deleted).toBe(1);
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRow(reservation.worktreeId)?.removedAt).toEqual(expect.any(Number));
    expect(f.fake.worktreePaths(f.home)).toEqual([f.home]);
    expect(f.fake.branches(f.home)).toEqual(["main"]);
  });

  it("配達の確定後に runtime.start が失敗しても確定した配達をやり直さず、worktree を残して次の回は同じ会話へ届ける", async () => {
    for (const failure of ["throw", "err"] as const) {
      const f = await scheduleFixture();
      const task = await f.createTask({ target: { kind: "new_once", projectId: "p" } });
      const originalStart = f.runner.runtime.start;
      f.runner.runtime.start = async (...args) => {
        await originalStart(...args);
        if (failure === "throw") throw new Error("AI の実行を開けませんでした。");
        return err({ code: "internal", message: "AI の実行を開けませんでした。" });
      };
      await f.clock.advance(60 * 60 * 1000);
      await f.settle();
      const delivered = f.deliveryRows(task.id);
      expect(delivered).toHaveLength(1);
      const conversationId = delivered[0]!.conversationId;
      const conversation = f.conversationRow(conversationId)!;
      const worktree = f.worktreeRow(conversation.worktreeId!)!;
      expect(f.taskRow(task.id)).toMatchObject({
        targetConversationId: conversationId,
        lastDeliveryConversationId: conversationId,
        lastError: null,
      });
      expect(f.reservationRow(task.id)).toBeUndefined();
      expect(conversation.cwd).toBe(worktree.path);
      expect(worktree.removedAt).toBeNull();
      expect(f.fake.worktreePaths(f.home)).toContain(worktree.path);
      expect(f.fake.branches(f.home)).toContain(worktree.branch);
      const listed = (await f.fake.worktreePort().list(f.home))._unsafeUnwrap();
      expect(listed.find((entry) => entry.path === worktree.path)?.locked).toBeNull();
      f.runner.runtime.start = originalStart;
      await f.clock.advance(24 * 60 * 60 * 1000);
      await f.settle();
      const deliveries = f.deliveryRowsSorted(task.id);
      expect(deliveries).toHaveLength(2);
      expect(deliveries[1]!.conversation_id).toBe(conversationId);
      expect(f.db.select().from(conversations).all()).toHaveLength(1);
    }
  });
});

async function eventually(predicate: () => boolean, attempts = 500): Promise<void> {
  for (let index = 0; index < attempts; index++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("条件が成り立ちませんでした。");
}

describe("既存の会話への配達と預かり", () => {
  it("作業中の会話には預けられ、番が終わってから開発者の指示と分けて別の定期タスクの発言として届く", async () => {
    const f = await scheduleFixture({
      rules: [
        { match: "^定期タスク「", steps: [{ end: "success" }] },
        { match: "^作業して", steps: [{ shell: "wait" }, { end: "success" }] },
      ],
      fallback: [{ hold: true }],
    });
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    await eventually(
      () =>
        f.db.select().from(conversations).where(eq(conversations.id, conversationId)).get()
          ?.runState === "idle",
    );
    const sent = await f.call("POST", `/conversations/${conversationId}/messages`, {
      text: "作業して",
      images: [],
      interrupt: false,
      client_id: "01J00000000000000000000001",
      origin: "developer",
    });
    expect(sent.status).toBe(200);
    await eventually(
      () =>
        f.db.select().from(conversations).where(eq(conversations.id, conversationId)).get()
          ?.runState === "working",
    );
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    const queued = f.queueRows(conversationId);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ origin: "schedule" });
    expect(JSON.parse(queued[0]!.deliveryContext!)).toEqual({
      schedule: {
        task_id: task.id,
        title: "デプロイの確認",
        occurrence_at: Date.parse("2026-12-28T09:00:00+09:00"),
      },
    });
    expect(
      f
        .events(conversationId)
        .filter((event) => event.type === "user_message")
        .map((event) => JSON.parse(event.payload) as { origin?: string }),
    ).toEqual([
      expect.objectContaining({ origin: "schedule" }),
      expect.objectContaining({ origin: "developer" }),
    ]);
    f.release("wait");
    await eventually(
      () =>
        f
          .events(conversationId)
          .filter(
            (event) =>
              event.type === "user_message" &&
              (JSON.parse(event.payload) as { origin?: string }).origin === "schedule",
          ).length === 2,
    );
    const messages = f
      .events(conversationId)
      .filter((event) => event.type === "user_message")
      .map((event) => JSON.parse(event.payload) as Record<string, unknown>);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({
      origin: "schedule",
      schedule: {
        task_id: task.id,
        title: "デプロイの確認",
        occurrence_at: Date.parse("2026-12-27T09:00:00+09:00"),
      },
    });
    expect(messages[1]).toMatchObject({ text: "作業して", origin: "developer" });
    expect(messages[2]).toMatchObject({
      origin: "schedule",
      text: `定期タスク「デプロイの確認」(id: ${task.id}) から届いた指示です。次の指示を実行してください。\n\n状態を確認してください。`,
      schedule: {
        task_id: task.id,
        title: "デプロイの確認",
        occurrence_at: Date.parse("2026-12-28T09:00:00+09:00"),
      },
    });
    expect(f.queueRows(conversationId)).toHaveLength(0);
  });
});

describe("配達できないときと再試行", () => {
  it("終了した会話には配達せず理由を残し、タイマーがすぐに何度も起きず、開き直すと配達される", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: T0, stageManual: true })
      .where(eq(conversations.id, conversationId))
      .run();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      revision: 3,
      lastError: "配達先の会話が終了しています",
      nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
    });
    await f.clock.advance(2 * 60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id).revision).toBe(3);
    f.db
      .update(conversations)
      .set({ stage: "reply", stageManual: false })
      .where(eq(conversations.id, conversationId))
      .run();
    const retried = await f.call("POST", "/schedule/retry", { conversation_id: conversationId });
    expect(retried.status).toBe(200);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.taskRow(task.id)).toMatchObject({
      lastError: null,
      revision: 4,
      lastDeliveryConversationId: conversationId,
    });
  });

  it("削除された会話には配達せず理由を残し、配達先を変えて保存すると新しい会話を作って再試行する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    f.db.delete(conversations).where(eq(conversations.id, conversationId)).run();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      lastError: "配達先の会話が見つかりません",
    });
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      target: { kind: "new", projectId: "p" },
    });
    expect(edited.status).toBe(200);
    await f.settle();
    await eventually(() => f.deliveryRows(task.id).length === 2);
    expect(f.taskRow(task.id)).toMatchObject({
      targetKind: "new",
      targetConversationId: null,
      lastError: null,
      lastDeliveryConversationId: f.deliveryRows(task.id)[1]!.conversationId,
    });
    expect(f.deliveryRows(task.id)[1]!.conversationId).not.toBe(conversationId);
  });

  it("登録を解除したプロジェクトには配達せず、一時停止して再開すると再試行する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
    });
    f.db.update(projects).set({ removedAt: T0 }).where(eq(projects.id, "p")).run();
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      lastError: "配達先のプロジェクトの登録が解除されています",
    });
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    f.db.update(projects).set({ removedAt: null }).where(eq(projects.id, "p")).run();
    const paused = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      active: false,
    });
    expect(paused.status).toBe(200);
    expect(f.taskRow(task.id).status).toBe("paused");
    const resumed = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      active: true,
    });
    expect(resumed.status).toBe(200);
    await f.settle();
    await eventually(() => f.deliveryRows(task.id).length === 1);
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      lastError: null,
      lastDeliveryConversationId: f.taskRow(task.id).targetConversationId,
    });
  });

  it("配達先が使えるようになったあとに今すぐ実行すると配達される", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: T0, stageManual: true })
      .where(eq(conversations.id, conversationId))
      .run();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id).lastError).toBe("配達先の会話が終了しています");
    f.db
      .update(conversations)
      .set({ stage: "reply", stageManual: false })
      .where(eq(conversations.id, conversationId))
      .run();
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({
      conversationId,
      conversationTitle: "デプロイの確認",
    });
    expect(f.taskRow(task.id).lastError).toBeNull();
  });

  it("ランナーを起動し直すと過ぎた回は最新の 1 回だけ配達し、次の回は規則から求め直す", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    f.clock.time = Date.parse("2026-12-30T12:00:00+09:00");
    await f.restart();
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    expect(f.deliveryRows(task.id)[0]!.occurrenceAt).toBe(Date.parse("2026-12-30T09:00:00+09:00"));
    expect(f.taskRow(task.id).nextRunAt).toBe(Date.parse("2026-12-31T09:00:00+09:00"));
  });

  it("新しい会話を作る配達で runtime.start が例外を投げると、理由を残してタイマーの対象から外し、再配達しない", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
    });
    f.runner.runtime.start = async () => {
      throw new Error("AI の実行を開けませんでした。");
    };
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    expect(f.taskRow(task.id)).toMatchObject({
      status: "active",
      revision: 2,
      lastError: "AI の実行を開けませんでした。",
      nextRunAt: Date.parse("2026-12-27T09:00:00+09:00"),
    });
    expect(f.reservationRow(task.id)).toBeUndefined();
    expect(f.worktreeRows().every((row) => row.removedAt !== null)).toBe(true);
    expect(f.fake.worktreePaths(f.home)).toEqual([f.home]);
    expect(f.fake.branches(f.home)).toEqual(["main"]);
    await f.clock.advance(2 * 60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id).revision).toBe(2);
    expect(f.deliveryRows(task.id)).toHaveLength(0);
  });

  it("30 日後の時刻でもタイマーはすぐに起きず、時刻になると配達される", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const at = T0 + 30 * 24 * 60 * 60 * 1000;
    const task = await f.createTask({
      timing: { kind: "once", at: "2027-01-26T08:00:00+09:00" },
    });
    await f.clock.advance(60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    await f.clock.advance(at - T0 - 60 * 1000);
    await f.settle();
    await eventually(() => f.deliveryRows(task.id).length === 1);
    expect(f.deliveryRows(task.id)[0]!.occurrenceAt).toBe(at);
    expect(f.taskRow(task.id).status).toBe("ended");
    expect(f.taskRow(task.id).nextRunAt).toBeNull();
  });
});

describe("配達の間隔と状態の操作", () => {
  it("今すぐ実行のあと 60 秒以内にもう一度送ると delivery_interval で断り、配達は 1 回だけになる", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    const first = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: 1,
    });
    expect(first.status).toBe(200);
    const revision = f.taskRow(task.id).revision;
    const second = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: revision,
    });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({
      code: "conflict",
      details: { reason: "delivery_interval", availableAt: T0 + 60_000 },
    });
    expect(f.deliveryRows(task.id)).toHaveLength(1);
  });

  it("60 秒以内に来る時刻の配達は 60 秒たってから 1 回だけ届ける", async () => {
    const f = await scheduleFixture();
    f.clock.time = Date.parse("2026-12-27T08:00:00+09:00");
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({ timing: { kind: "every", amount: 1, unit: "minutes" } });
    expect(f.taskRow(task.id).nextRunAt).toBe(Date.parse("2026-12-27T08:01:00+09:00"));
    f.clock.time = Date.parse("2026-12-27T08:00:30+09:00");
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(run.status).toBe(200);
    expect(f.taskRow(task.id).nextRunAt).toBe(Date.parse("2026-12-27T08:01:30+09:00"));
    await f.clock.advance(30 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    await f.clock.advance(30 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.deliveryRows(task.id)[1]).toMatchObject({
      occurrenceAt: Date.parse("2026-12-27T08:01:00+09:00"),
      deliveredAt: Date.parse("2026-12-27T08:01:30+09:00"),
    });
  });

  it("一時停止すると時刻が来ても配達されず、再開すると次の回が計算されて配達が再開する", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    const paused = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 1,
      active: false,
    });
    expect(paused.status).toBe(200);
    expect(paused.body.task).toMatchObject({ status: "paused", nextRunAt: null, revision: 2 });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    const again = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      active: false,
    });
    expect(again.status).toBe(409);
    expect(again.body.error.details.reason).toBe("state_mismatch");
    f.clock.time = Date.parse("2026-12-27T10:00:00+09:00");
    const resumed = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      active: true,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.task).toMatchObject({
      status: "active",
      nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
      revision: 3,
    });
    await f.clock.advance(23 * 60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
  });

  it("1 回のタスクは時刻の配達で終了し、今すぐ実行はでき、時刻を変えると有効に戻る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const first = f.taskRow(task.id);
    const conversationId = first.targetConversationId!;
    expect(conversationId).toBeTruthy();
    expect(first).toMatchObject({
      status: "ended",
      nextRunAt: null,
      lastDeliveryConversationId: conversationId,
    });
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const pause = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      active: false,
    });
    expect(pause.status).toBe(409);
    expect(pause.body.error.details.reason).toBe("state_mismatch");
    const resume = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      active: true,
    });
    expect(resume.status).toBe(409);
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(run.status).toBe(200);
    expect(f.taskRow(task.id).status).toBe("ended");
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.deliveryRows(task.id)[1]!.conversationId).toBe(conversationId);
    const changed = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      timing: { kind: "daily", time: "10:00" },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.task).toMatchObject({
      status: "active",
      nextRunAt: Date.parse("2026-12-28T10:00:00+09:00"),
    });
  });

  it("今すぐ実行では状態を変えず、次の回が 60 秒以内に来るときだけ 60 秒後にずらす", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
    });
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: 1,
    });
    expect(run.status).toBe(200);
    const row = f.taskRow(task.id);
    expect(row).toMatchObject({
      status: "active",
      lastDeliveredAt: T0,
      lastOccurrenceAt: T0,
    });
    expect(row.targetConversationId).toBeTruthy();
    expect(row.lastDeliveryConversationId).toBe(row.targetConversationId);
    expect(f.deliveryRows(task.id)[0]!.occurrenceAt).toBe(T0);
  });

  it("タスクを編集すると変えた項目だけが保存され、記録の指示は変わらず、次の回は新しい規則から計算される", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({ prompt: "元の指示" });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      title: "新しい題名",
      timing: { kind: "daily", time: "10:00" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.task).toMatchObject({
      title: "新しい題名",
      prompt: "元の指示",
      timing: { kind: "daily", time: "10:00" },
      nextRunAt: Date.parse("2026-12-27T10:00:00+09:00"),
      revision: 3,
    });
    expect(f.deliveryRows(task.id)[0]!.prompt).toBe("元の指示");
    const stale = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      title: "さらに新しい題名",
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.reason).toBe("revision_mismatch");
    expect(f.taskRow(task.id).title).toBe("新しい題名");
  });

  it("配達先を変えていないときは配達先が使えなくても保存でき、変えた配達先が使えなければ断る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    f.db.update(projects).set({ removedAt: T0 }).where(eq(projects.id, "p")).run();
    const saved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      title: "題名だけ変える",
    });
    expect(saved.status).toBe(200);
    const unavailable = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 3,
      target: { kind: "new", projectId: "p" },
    });
    expect(unavailable.status).toBe(409);
    expect(unavailable.body.error.details.reason).toBe("target_unavailable");
    f.db.update(projects).set({ removedAt: null }).where(eq(projects.id, "p")).run();
    const moved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 3,
      target: { kind: "new", projectId: "p" },
    });
    expect(moved.status).toBe(200);
    expect(f.taskRow(task.id)).toMatchObject({
      targetKind: "new",
      targetConversationId: null,
      targetProjectId: "p",
    });
    expect(conversationId).toBeTruthy();
  });

  it("配達先を同じ new_once と同じプロジェクトに変えても対応付けを残し、プロジェクトを変えると捨てる", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const first = f.taskRow(task.id).targetConversationId!;
    expect(first).toBeTruthy();
    const same = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 2,
      target: { kind: "new_once", projectId: "p" },
    });
    expect(same.status).toBe(200);
    expect(f.taskRow(task.id).targetConversationId).toBe(first);
    const p2Path = join(f.home, "p2");
    mkdirSync(p2Path, { recursive: true });
    f.fake.init(p2Path, { files: { "README.md": "# notes\n" } });
    f.fake.addRemote(p2Path);
    f.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p2",
        name: "notes-cli",
        path: p2Path,
        defaultBranch: "main",
      })
      .run();
    const moved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      target: { kind: "new_once", projectId: "p2" },
    });
    expect(moved.status).toBe(200);
    expect(f.taskRow(task.id)).toMatchObject({
      targetConversationId: null,
      targetProjectId: "p2",
    });
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    const second = f.taskRow(task.id).targetConversationId!;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(
      f.db.select().from(conversations).where(eq(conversations.id, second)).get()?.projectId,
    ).toBe("p2");
  });
});

describe("ランナーの口と AI のツール", () => {
  it("ランナーの口に actor_conversation_id を付けると、作った・変えた会話を関わった会話に記録し、付けなければ記録しない", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    f.seedConversation("c2", { title: "見張り" });
    const created = await f.call("POST", "/schedule/tasks", {
      title: "デプロイの確認",
      prompt: "状態を確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      actor_conversation_id: "c1",
    });
    expect(created.status).toBe(201);
    const edited = await f.call("POST", `/schedule/tasks/${created.body.task.id}/edit`, {
      expected_revision: 1,
      title: "デプロイの確認 2",
      actor_conversation_id: "c2",
    });
    expect(edited.status).toBe(200);
    expect(
      f.opened.sqlite
        .prepare(
          "SELECT task_id AS taskId, conversation_id AS conversationId FROM scheduled_task_involvements WHERE task_id = ? ORDER BY conversation_id",
        )
        .all(created.body.task.id),
    ).toEqual([
      { taskId: created.body.task.id, conversationId: "c1" },
      { taskId: created.body.task.id, conversationId: "c2" },
    ]);
    const plain = await f.call("POST", "/schedule/tasks", {
      title: "actor なし",
      prompt: "確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
    });
    expect(plain.status).toBe(201);
    expect(
      f.opened.sqlite
        .prepare("SELECT COUNT(*) AS count FROM scheduled_task_involvements WHERE task_id = ?")
        .get(plain.body.task.id),
    ).toEqual({ count: 0 });
  });

  it("サブエージェントからは定期タスクの 4 つのツールをすべて断り、主の AI の呼び出しは断らない", async () => {
    const f = await scheduleFixture({
      rules: [
        {
          match: "^定期タスクを試して$",
          steps: [
            {
              tool: "mcp__mantra__schedule_create",
              input: {
                title: "主のタスク",
                prompt: "状態を確認してください。",
                timing: { kind: "daily", time: "09:00" },
                target: { kind: "new_once" },
              },
              result: "",
            },
            {
              subagent: {
                task: "a1",
                description: "確認",
                end: { status: "completed", summary: "終わり" },
                steps: [
                  {
                    tool: "mcp__mantra__schedule_create",
                    input: {
                      title: "子のタスク",
                      prompt: "状態を確認してください。",
                      timing: { kind: "daily", time: "09:00" },
                      target: { kind: "new_once" },
                    },
                    result: "",
                  },
                  { tool: "mcp__mantra__schedule_list", input: {}, result: "" },
                  { tool: "mcp__mantra__schedule_view", input: { id: "x" }, result: "" },
                  {
                    tool: "mcp__mantra__schedule_edit",
                    input: { id: "x", action: "delete" },
                    result: "",
                  },
                ],
              },
            },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ hold: true }],
    });
    f.seedConversation("c1", { title: "デプロイの確認" });
    const sent = await f.call("POST", "/conversations/c1/messages", {
      text: "定期タスクを試して",
      images: [],
      interrupt: false,
      client_id: "01J00000000000000000000002",
      origin: "developer",
    });
    expect(sent.status).toBe(200);
    await eventually(() => f.events("c1").some((event) => event.type === "turn_end"));
    const results = f
      .events("c1")
      .filter((event) => event.type === "tool_result")
      .map((event) => ({
        content: toolResultContent(f.opened.sqlite, "c1", event.seq),
        isError: (JSON.parse(event.payload) as { is_error: boolean }).is_error,
      }));
    expect(results.slice(1, 5)).toEqual(
      Array.from({ length: 4 }, () => ({
        content:
          "サブエージェントからは定期タスクを扱えません。この会話の主の AI から呼んでください。",
        isError: true,
      })),
    );
    expect({
      isError: results[0]!.isError,
      title: (JSON.parse(results[0]!.content!) as { title: string }).title,
    }).toEqual({ isError: false, title: "主のタスク" });
    expect(f.opened.sqlite.prepare("SELECT COUNT(*) AS count FROM scheduled_tasks").get()).toEqual({
      count: 1,
    });
  });
});

describe("記録の保持と削除", () => {
  it("201 件の配達があるときの保持の境界では最新 200 件を残し、最も古い 1 件だけを消す", () => {
    const rows = Array.from({ length: 201 }, (_, index) => ({
      seq: index + 1,
      deliveredAt: T0 - (201 - index) * 1000,
    }));
    const pruned = deliveriesToPrune(rows, T0);
    expect(pruned).toEqual([1]);
    expect(rows.filter((row) => !pruned.includes(row.seq))).toHaveLength(200);
    expect(pruned.includes(201)).toBe(false);
  });

  it("配達の記録は上限の件数だけ残し、古い記録は消え、history_pruned が真になる", async () => {
    const f = await scheduleFixture(undefined, { maxDeliveries: 3 });
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    const insert = f.opened.sqlite.prepare(
      "INSERT INTO scheduled_task_deliveries (task_id, occurrence_at, delivered_at, conversation_id, prompt) VALUES (?, ?, ?, ?, ?)",
    );
    const seeded = f.opened.sqlite.transaction(() => {
      for (let index = 0; index < 3; index++)
        insert.run(task.id, T0 - index * 1000, T0 - index * 1000, "c1", `指示 ${index}`);
    });
    seeded();
    const oldest = f.opened.sqlite
      .prepare("SELECT MIN(seq) AS seq FROM scheduled_task_deliveries WHERE task_id = ?")
      .get(task.id) as { seq: number };
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: 1,
    });
    expect(run.status).toBe(200);
    const rows = f.deliveryRowsSorted(task.id);
    expect(rows).toHaveLength(3);
    expect(rows.some((row) => row.seq === oldest.seq)).toBe(false);
    expect(rows.at(-1)!.prompt).toBe("状態を確認してください。");
    expect(f.taskRow(task.id).historyPruned).toBe(true);
  });

  it("30 日より前の配達はほかの記録が新しくても消え、最新の 1 件は残る", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    f.opened.sqlite
      .prepare(
        "INSERT INTO scheduled_task_deliveries (task_id, occurrence_at, delivered_at, conversation_id, prompt) VALUES (?, ?, ?, ?, ?)",
      )
      .run(task.id, T0 - 31 * 86_400_000, T0 - 31 * 86_400_000, "c1", "古い指示");
    const run = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: 1,
    });
    expect(run.status).toBe(200);
    const rows = f.deliveryRows(task.id);
    expect(rows.map((row) => row.prompt)).toEqual(["状態を確認してください。"]);
    expect(f.taskRow(task.id).historyPruned).toBe(true);
  });

  it("タスクを削除すると配達の記録も消え、会話と届けた指示は残る。2 回目の削除は 404 になる", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    const conversationId = f.taskRow(task.id).targetConversationId!;
    const removed = await f.call("POST", `/schedule/tasks/${task.id}/delete`, {
      expected_revision: 2,
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: task.id, deleted: true });
    expect(f.taskRow(task.id)).toBeUndefined();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
    expect(
      f.db.select().from(conversations).where(eq(conversations.id, conversationId)).get(),
    ).toBeDefined();
    expect(f.events(conversationId).some((event) => event.type === "user_message")).toBe(true);
    const again = await f.call("POST", `/schedule/tasks/${task.id}/delete`, {
      expected_revision: 2,
    });
    expect(again.status).toBe(404);
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.deliveryRows(task.id)).toHaveLength(0);
  });

  it("終了したタスクを消す操作は終了したタスクだけを消し、2 回目は 0 件を返す", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const ended = await f.createTask({
      title: "終了するタスク",
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
    });
    const active = await f.createTask({ title: "有効なタスク" });
    const paused = await f.createTask({ title: "一時停止のタスク" });
    await f.call("POST", `/schedule/tasks/${paused.id}/edit`, {
      expected_revision: 1,
      active: false,
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(ended.id).status).toBe("ended");
    const cleared = await f.call("POST", "/schedule/tasks/clear-ended", {});
    expect(cleared.status).toBe(200);
    expect(cleared.body).toEqual({ deleted: 1 });
    expect(f.taskRow(ended.id)).toBeUndefined();
    expect(f.deliveryRows(ended.id)).toHaveLength(0);
    expect(f.taskRow(active.id)).toBeDefined();
    expect(f.taskRow(paused.id)).toBeDefined();
    const again = await f.call("POST", "/schedule/tasks/clear-ended", {});
    expect(again.body).toEqual({ deleted: 0 });
  });
});

describe("同時の操作と二重の配達", () => {
  it.each(["一時停止", "削除", "編集", "再開"] as const)(
    "時刻が来るのと同時に%sしても、配達は 1 回までで、止めたタスクは配達されない",
    async (operation) => {
      const f = await scheduleFixture();
      f.seedConversation("c1", { title: "デプロイの確認" });
      const task = await f.createTask(
        operation === "編集" ? { target: { kind: "new", projectId: "p" } } : {},
      );
      if (operation === "再開")
        await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
          expected_revision: 1,
          active: false,
        });
      const expectedRevision = f.taskRow(task.id).revision;
      const changing =
        operation === "一時停止"
          ? f.runner.schedule.editTask(task.id, { expectedRevision, active: false })
          : operation === "削除"
            ? f.runner.schedule.removeTask(task.id, { expectedRevision })
            : operation === "編集"
              ? f.runner.schedule.editTask(task.id, {
                  expectedRevision,
                  timing: { kind: "daily", time: "10:00" },
                  agent: "claude",
                  apiProvider: "default",
                  model: "opus",
                })
              : f.runner.schedule.editTask(task.id, { expectedRevision, active: true });
      const advancing = f.clock.advance(60 * 60 * 1000);
      await Promise.all([changing, advancing]);
      await f.settle();
      const deliveries = f.deliveryRows(task.id);
      expect(deliveries.length).toBeLessThanOrEqual(1);
      const delivered = (
        f.opened.sqlite
          .prepare("SELECT payload FROM conversation_events WHERE type = 'user_message'")
          .all() as { payload: string }[]
      ).filter(
        (row) => (JSON.parse(row.payload) as { origin?: string }).origin === "schedule",
      ).length;
      if (operation === "一時停止") {
        expect(f.taskRow(task.id).status).toBe("paused");
        expect(deliveries).toHaveLength(0);
        expect(delivered).toBe(0);
      } else if (operation === "削除") {
        expect(f.taskRow(task.id)).toBeUndefined();
        expect(deliveries).toHaveLength(0);
        expect(delivered).toBe(0);
      } else if (operation === "編集") {
        expect(f.taskRow(task.id)).toMatchObject({
          status: "active",
          nextRunAt: Date.parse("2026-12-27T10:00:00+09:00"),
          agent: "claude",
          apiProvider: "default",
          model: "opus",
        });
        expect(deliveries).toHaveLength(0);
        expect(delivered).toBe(0);
      } else {
        expect(f.taskRow(task.id)).toMatchObject({
          status: "active",
          nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
        });
        expect(deliveries).toHaveLength(0);
        expect(delivered).toBe(0);
      }
    },
  );

  it("時刻の配達と今すぐ実行が重なっても同じ回を二重に配達せず、記録の seq が重複しない", async () => {
    const f = await scheduleFixture();
    f.seedConversation("c1", { title: "デプロイの確認" });
    const task = await f.createTask({});
    f.clock.time = Date.parse("2026-12-27T09:00:00+09:00");
    const running = f.runner.schedule.runNow(task.id, { expectedRevision: 1 });
    const advancing = f.clock.advance(1);
    await Promise.all([running, advancing]);
    await f.settle();
    const rows = f.deliveryRows(task.id);
    expect(rows).toHaveLength(1);
    expect(new Set(rows.map((row) => row.seq)).size).toBe(1);
  });
});

function withModels(overrides: Partial<AgentScript> = {}): AgentScript {
  const script: AgentScript = {
    models: [
      {
        id: ollamaDefaultModel,
        displayName: `${ollamaDefaultModel} (既定)`,
        isDefault: true,
        apiProvider: "ollama-cloud",
      },
      {
        id: "qwen3:235b",
        displayName: "qwen3:235b",
        isDefault: false,
        apiProvider: "ollama-cloud",
      },
      { id: "gpt-5-codex", displayName: "gpt-5-codex", isDefault: true, apiProvider: null },
    ],
    rules: [],
    fallback: [{ hold: true }],
  };
  return { ...script, ...overrides } as AgentScript;
}

describe("タスクのエージェント・API プロバイダー・モデル", () => {
  const runNow = async (
    f: Awaited<ReturnType<typeof scheduleFixture>>,
    id: string,
    expectedRevision?: number,
  ) =>
    f.call("POST", `/schedule/tasks/${id}/run`, {
      expected_revision: expectedRevision ?? f.taskRow(id).revision,
    });
  const conversationRow = (f: Awaited<ReturnType<typeof scheduleFixture>>, id: string) =>
    f.db.select().from(conversations).where(eq(conversations.id, id)).get()!;

  it("タスクで選んだエージェントと API プロバイダーとモデルで新しい会話が作られる", async () => {
    const f = await scheduleFixture(withModels());
    const task = await f.createTask({
      target: { kind: "new", projectId: "p" },
      agent: "claude",
      apiProvider: "fireworks",
      model: fireworksDefaultModel,
    });
    expect(task).toMatchObject({
      agent: "claude",
      apiProvider: "fireworks",
      model: fireworksDefaultModel,
    });
    const ran = await runNow(f, task.id);
    expect(ran.status).toBe(200);
    const conversation = conversationRow(f, ran.body.conversationId);
    expect(conversation).toMatchObject({
      agent: "claude",
      apiProvider: "fireworks",
      modelOverride: fireworksDefaultModel,
    });
    expect(f.agent.opened.at(-1)).toMatchObject({
      agent: "claude",
      apiProvider: "fireworks",
      model: fireworksDefaultModel,
    });
  });

  it("モデルを選ばないときはタスクの組がプロジェクトの実効値と同じならプロジェクトのモデル、違うなら接続先の既定を使う", async () => {
    const f = await scheduleFixture(withModels());
    f.db
      .update(projects)
      .set({
        agent: "claude",
        apiProvider: "ollama-cloud",
        model: "qwen3:235b",
        modelApiProvider: "ollama-cloud",
      })
      .where(eq(projects.id, "p"))
      .run();
    const cases = [
      {
        group: { agent: "claude", apiProvider: "ollama-cloud", model: null },
        expected: { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:235b" },
      },
      {
        group: { agent: "claude", apiProvider: "default", model: null },
        expected: { agent: "claude", apiProvider: "default", model: null },
      },
      {
        group: { agent: "claude", apiProvider: "fireworks", model: null },
        expected: { agent: "claude", apiProvider: "fireworks", model: fireworksDefaultModel },
      },
      {
        group: { agent: "codex", apiProvider: null, model: null },
        expected: { agent: "codex", apiProvider: null, model: null },
      },
      {
        group: { agent: "claude", apiProvider: "default", model: "sonnet" },
        expected: { agent: "claude", apiProvider: "default", model: "sonnet" },
      },
      {
        group: { agent: null, apiProvider: null, model: null },
        expected: { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:235b" },
      },
    ];
    for (const entry of cases) {
      const task = await f.createTask({
        target: { kind: "new", projectId: "p" },
        ...entry.group,
      });
      const ran = await runNow(f, task.id);
      expect(ran.status).toBe(200);
      const conversation = conversationRow(f, ran.body.conversationId);
      expect(conversation).toMatchObject({
        agent: entry.expected.agent,
        apiProvider: entry.expected.apiProvider,
        modelOverride: entry.group.model,
      });
      expect(f.agent.opened.at(-1)).toMatchObject({
        agent: entry.expected.agent,
        apiProvider: entry.expected.apiProvider,
        model: entry.expected.model,
      });
    }
  });

  it("プロジェクトの設定を変えても、選んだタスクの組は変わらず、従うタスクは次に新しい会話を作るときに変わる。最初の実行で作った会話はその組のまま", async () => {
    const f = await scheduleFixture(withModels());
    const follow = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
    });
    const once = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
    });
    const picked = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
      agent: "claude",
      apiProvider: "default",
      model: "opus",
    });
    const followFirst = await runNow(f, follow.id);
    const onceFirst = await runNow(f, once.id);
    const pickedFirst = await runNow(f, picked.id);
    const onceConversation = onceFirst.body.conversationId;
    expect(conversationRow(f, onceConversation)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: null,
    });
    expect(conversationRow(f, pickedFirst.body.conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: "opus",
    });
    f.db
      .update(projects)
      .set({
        agent: "claude",
        apiProvider: "ollama-cloud",
        model: "qwen3:235b",
        modelApiProvider: "ollama-cloud",
      })
      .where(eq(projects.id, "p"))
      .run();
    await f.clock.advance(61_000);
    await f.settle();
    const followSecond = await runNow(f, follow.id);
    expect(followSecond.body.conversationId).not.toBe(followFirst.body.conversationId);
    expect(conversationRow(f, followSecond.body.conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "ollama-cloud",
      modelOverride: null,
    });
    expect(f.agent.opened.at(-1)).toMatchObject({
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "qwen3:235b",
    });
    const onceSecond = await runNow(f, once.id);
    expect(onceSecond.body.conversationId).toBe(onceConversation);
    expect(conversationRow(f, onceConversation)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: null,
    });
    const pickedSecond = await runNow(f, picked.id);
    expect(pickedSecond.body.conversationId).not.toBe(pickedFirst.body.conversationId);
    expect(conversationRow(f, pickedSecond.body.conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: "opus",
    });
    expect(f.agent.opened.at(-1)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      model: "opus",
    });
  });

  it("新しい会話を作る配達で使う API プロバイダーのキーが無いと会話を作らず理由を残し、タイマーがすぐに何度も起きず、キーが戻ると配達される", async () => {
    const f = await scheduleFixture(withModels());
    f.db
      .update(projects)
      .set({ agent: "claude", apiProvider: "fireworks" })
      .where(eq(projects.id, "p"))
      .run();
    const picked = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "12:00" },
      agent: "claude",
      apiProvider: "fireworks",
      model: null,
    });
    const follow = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "12:00" },
    });
    const runNowTask = await f.createTask({
      target: { kind: "new", projectId: "p" },
      timing: { kind: "daily", time: "23:00" },
      agent: "claude",
      apiProvider: "fireworks",
      model: null,
    });
    await f.restart(withModels({ fireworks_available: false }));
    for (const task of [picked, follow, runNowTask]) {
      const before = f.taskRow(task.id);
      const failed = await runNow(f, task.id);
      expect(failed.status).toBe(409);
      expect(failed.body.error).toEqual({
        code: "conflict",
        message: apiProviderKeyMissingMessage.fireworks,
        details: { reason: "target_unavailable" },
      });
      const after = f.taskRow(task.id);
      expect(after).toMatchObject({
        status: "active",
        nextRunAt: before.nextRunAt,
        lastError: apiProviderKeyMissingMessage.fireworks,
        revision: before.revision + 1,
      });
      expect(f.deliveryRows(task.id)).toHaveLength(0);
    }
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    await f.clock.advance(5 * 60 * 60 * 1000);
    await f.settle();
    for (const task of [picked, follow, runNowTask]) {
      expect(f.taskRow(task.id).revision).toBe(2);
      expect(f.deliveryRows(task.id)).toHaveLength(0);
    }
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    await f.restart(withModels({ fireworks_available: true }));
    for (const task of [picked, follow]) {
      const delivered = f.deliveryRows(task.id);
      expect(delivered).toHaveLength(1);
      expect(conversationRow(f, delivered[0]!.conversationId)).toMatchObject({
        agent: "claude",
        apiProvider: "fireworks",
        modelOverride: null,
      });
      expect(f.taskRow(task.id).lastError).toBeNull();
    }
    expect(f.deliveryRows(runNowTask.id)).toHaveLength(0);
    const deliveredNow = await runNow(f, runNowTask.id);
    expect(deliveredNow.status).toBe(200);
    expect(conversationRow(f, deliveredNow.body.conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "fireworks",
      modelOverride: null,
    });
    expect(f.taskRow(runNowTask.id).lastError).toBeNull();
  });

  it("最初の実行で作った会話への配達では API プロバイダーのキーを確かめず、キーが無くなっても同じ会話に届く", async () => {
    const f = await scheduleFixture(withModels());
    f.db
      .update(projects)
      .set({ agent: "claude", apiProvider: "fireworks" })
      .where(eq(projects.id, "p"))
      .run();
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
      timing: { kind: "daily", time: "09:00" },
    });
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const first = f.deliveryRows(task.id);
    expect(first).toHaveLength(1);
    const conversationId = first[0]!.conversationId;
    expect(conversationRow(f, conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "fireworks",
      modelOverride: null,
    });
    await f.restart(withModels({ fireworks_available: false }));
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    const second = f.deliveryRows(task.id);
    expect(second).toHaveLength(2);
    expect(second[1]!.conversationId).toBe(conversationId);
    expect(f.taskRow(task.id)).toMatchObject({
      targetConversationId: conversationId,
      lastDeliveryConversationId: conversationId,
      lastError: null,
    });
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
  });

  it("最初の実行で会話を作って使い回すタスクで組を変えると、次の配達で新しい会話を作り、前の会話は残る", async () => {
    const f = await scheduleFixture(withModels());
    const task = await f.createTask({
      target: { kind: "new_once", projectId: "p" },
      agent: "claude",
      apiProvider: "default",
      model: "opus",
    });
    const first = await runNow(f, task.id);
    const firstConversation = first.body.conversationId;
    const titleOnly = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      title: "題名だけ",
    });
    expect(titleOnly.status).toBe(200);
    expect(f.taskRow(task.id).targetConversationId).toBe(firstConversation);
    const changed = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: f.taskRow(task.id).revision,
      agent: "claude",
      apiProvider: "default",
      model: "sonnet",
    });
    expect(changed.status).toBe(200);
    expect(changed.body.task.target.conversationId).toBeNull();
    expect(f.taskRow(task.id).targetConversationId).toBeNull();
    await f.clock.advance(61_000);
    await f.settle();
    const second = await runNow(f, task.id);
    expect(second.status).toBe(200);
    expect(second.body.conversationId).not.toBe(firstConversation);
    expect(conversationRow(f, second.body.conversationId)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: "sonnet",
    });
    expect(conversationRow(f, firstConversation)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      modelOverride: "opus",
    });
  });

  it("候補に無いモデルと組の合わない指定と既存の会話の配達先を断る", async () => {
    const f = await scheduleFixture(withModels());
    f.seedConversation("c1", { title: "デプロイの確認" });
    const badModel = await f.call("POST", "/schedule/tasks", {
      title: "新しい",
      prompt: "確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "unknown:1",
    });
    expect(badModel.status).toBe(400);
    expect(badModel.body.error).toEqual({
      code: "invalid_input",
      message: "Ollama Cloud の候補に無いモデルです。モデルを選び直してください。",
    });
    const created = await f.call("POST", "/schedule/tasks", {
      title: "新しい",
      prompt: "確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      agent: "codex",
      apiProvider: null,
      model: "gpt-5-codex",
    });
    expect(created.status).toBe(201);
    const partial = await f.call("POST", `/schedule/tasks/${created.body.task.id}/edit`, {
      expected_revision: 1,
      agent: "claude",
    });
    expect(partial.status).toBe(400);
    expect(partial.body.error).toEqual({
      code: "invalid_input",
      message: agentGroupMessages.incomplete,
    });
    for (const target of [
      { kind: "conversation", conversationId: "c1" },
      { kind: "this_conversation" },
    ]) {
      const rejectedCreate = await f.call("POST", "/schedule/tasks", {
        title: "既存",
        prompt: "確認してください。",
        timing: { kind: "daily", time: "09:00" },
        target,
      });
      expect(rejectedCreate.status).toBe(400);
      expect(rejectedCreate.body.error).toEqual({
        code: "invalid_input",
        message: "入力を確認してください。",
      });
      const rejectedEdit = await f.call("POST", `/schedule/tasks/${created.body.task.id}/edit`, {
        expected_revision: 1,
        target,
      });
      expect(rejectedEdit.status).toBe(400);
      expect(rejectedEdit.body.error).toEqual({
        code: "invalid_input",
        message: "配達先は new_once か new のどちらかにしてください。",
      });
    }
  });
});

describe("会話の削除による紐付けの解除", () => {
  const detach = (f: Awaited<ReturnType<typeof scheduleFixture>>, ids: string[]) =>
    f.call("POST", "/schedule/detach", { conversation_ids: ids });

  it("会話の削除で紐付けが外れ、revision が 1 増えて schedule_changed を配り、同じ ID の 2 回目は何も書かない", async () => {
    const f = await scheduleFixture();
    const scheduleNotices = () => f.notices.filter((notice) => notice.kind === "schedule").length;
    const task = await f.createTask({});
    await eventually(() => scheduleNotices() === 1);
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    expect(conversationId).toBeTruthy();
    await eventually(() => scheduleNotices() === 2);
    const noticesBefore = scheduleNotices();
    const response = await detach(f, [conversationId]);
    expect(response.status).toBe(200);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      targetConversationId: null,
      revision: 3,
      lastError: null,
      updatedAt: Date.parse("2026-12-27T09:00:00+09:00"),
    });
    await eventually(() => scheduleNotices() === noticesBefore + 1);
    const again = await detach(f, [conversationId]);
    expect(again.status).toBe(200);
    await f.settle();
    for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
    expect(f.taskRow(task.id).revision).toBe(3);
    expect(scheduleNotices()).toBe(noticesBefore + 1);
  });

  it("有効で next_run_at が今以前のタスクは、解除のあとに新しい会話を 1 つだけ作って配達する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ timing: { kind: "every", amount: 1, unit: "minutes" } });
    await f.clock.advance(60 * 1000);
    await f.settle();
    const oldConversation = f.taskRow(task.id).targetConversationId!;
    expect(f.taskRow(task.id).nextRunAt).toBe(Date.parse("2026-12-27T08:02:00+09:00"));
    f.clock.time = Date.parse("2026-12-27T08:02:00+09:00");
    f.db.delete(conversations).where(eq(conversations.id, oldConversation)).run();
    await detach(f, [oldConversation]);
    await f.settle();
    const row = f.taskRow(task.id);
    expect(row.targetConversationId).toBeTruthy();
    expect(row.targetConversationId).not.toBe(oldConversation);
    expect(row.lastDeliveryConversationId).toBe(row.targetConversationId);
    expect(row.lastError).toBeNull();
    expect(row.revision).toBe(4);
    const deliveries = f.deliveryRows(task.id);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[1]!.conversationId).toBe(row.targetConversationId);
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
  });

  it("会話が原因の配達できない理由は解除で消え、次の予定時刻を待たずに新しい会話を作って配達する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ timing: { kind: "every", amount: 1, unit: "minutes" } });
    await f.clock.advance(60 * 1000);
    await f.settle();
    const oldConversation = f.taskRow(task.id).targetConversationId!;
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: T0, stageManual: true })
      .where(eq(conversations.id, oldConversation))
      .run();
    await f.clock.advance(60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      lastError: "配達先の会話が終了しています",
      revision: 3,
    });
    expect(f.deliveryRows(task.id)).toHaveLength(1);
    f.db.delete(conversations).where(eq(conversations.id, oldConversation)).run();
    await detach(f, [oldConversation]);
    await f.settle();
    const row = f.taskRow(task.id);
    expect(row.lastError).toBeNull();
    expect(row.targetConversationId).toBeTruthy();
    expect(row.targetConversationId).not.toBe(oldConversation);
    expect(row.lastDeliveryConversationId).toBe(row.targetConversationId);
    expect(row.revision).toBe(5);
    expect(f.deliveryRows(task.id)).toHaveLength(2);
  });

  for (const reason of [
    "会話が見つかりません。",
    "会話の状態が変わりました。もう一度操作してください。",
  ]) {
    it(`配達の送信で「${reason}」が残っても、解除で理由を消し、次の回が未来なら再配達しない`, async () => {
      const f = await scheduleFixture();
      const task = await f.createTask({});
      const first = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
        expected_revision: f.taskRow(task.id).revision,
      });
      expect(first.status).toBe(200);
      const oldConversation = f.taskRow(task.id).targetConversationId!;
      expect(f.taskRow(task.id).nextRunAt).toBe(Date.parse("2026-12-27T09:00:00+09:00"));
      await f.clock.advance(61 * 1000);
      f.runner.runtime.send = async () => err({ code: "conflict", message: reason });
      const failed = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
        expected_revision: f.taskRow(task.id).revision,
      });
      expect(failed.status).toBe(500);
      expect(f.taskRow(task.id)).toMatchObject({
        lastError: reason,
        revision: 3,
        nextRunAt: Date.parse("2026-12-27T09:00:00+09:00"),
      });
      f.db.delete(conversations).where(eq(conversations.id, oldConversation)).run();
      await detach(f, [oldConversation]);
      await f.settle();
      expect(f.taskRow(task.id)).toMatchObject({
        targetConversationId: null,
        lastError: null,
        revision: 4,
      });
      expect(f.deliveryRows(task.id)).toHaveLength(1);
      expect(f.db.select().from(conversations).all()).toHaveLength(0);
    });
  }

  it("会話以外の理由は解除で変えず、配達の再試行でも理由が残る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const conversationId = f.taskRow(task.id).targetConversationId!;
    f.db.update(projects).set({ removedAt: T0 }).where(eq(projects.id, "p")).run();
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      lastError: "配達先のプロジェクトの登録が解除されています",
    });
    await detach(f, [conversationId]);
    await f.settle();
    expect(f.taskRow(task.id)).toMatchObject({
      targetConversationId: null,
      lastError: "配達先のプロジェクトの登録が解除されています",
    });
    expect(f.deliveryRows(task.id)).toHaveLength(1);
  });

  it("ランナーを起動したとき、会話が残っていない new_once の紐付けが解除され、理由が消えて配達される", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ timing: { kind: "every", amount: 1, unit: "minutes" } });
    await f.clock.advance(60 * 1000);
    await f.settle();
    const oldConversation = f.taskRow(task.id).targetConversationId!;
    f.db.delete(conversations).where(eq(conversations.id, oldConversation)).run();
    f.clock.time = Date.parse("2026-12-27T08:02:00+09:00");
    const failed = await f.call("POST", `/schedule/tasks/${task.id}/run`, {
      expected_revision: f.taskRow(task.id).revision,
    });
    expect(failed.status).toBe(409);
    expect(f.taskRow(task.id)).toMatchObject({
      targetConversationId: oldConversation,
      lastError: "配達先の会話が見つかりません",
      revision: 3,
    });
    await f.restart();
    await f.settle();
    const row = f.taskRow(task.id);
    expect(row.targetConversationId).toBeTruthy();
    expect(row.targetConversationId).not.toBe(oldConversation);
    expect(row.lastDeliveryConversationId).toBe(row.targetConversationId);
    expect(row.lastError).toBeNull();
    expect(row.revision).toBe(5);
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
  });

  it("配達が確定する前に会話の削除が重なっても、解除は配達のあとに 1 回だけ行い、再配達では新しい会話を 1 つだけ作る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.clock.advance(60 * 60 * 1000);
    await f.settle();
    const oldConversation = f.taskRow(task.id).targetConversationId!;
    const originalSend = f.runner.runtime.send.bind(f.runner.runtime);
    let releaseSend = () => {};
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let enteredSend = () => {};
    const sendEntered = new Promise<void>((resolve) => {
      enteredSend = resolve;
    });
    f.runner.runtime.send = async (id, input) => {
      enteredSend();
      await sendGate;
      return originalSend(id, input);
    };
    const originalDetach = f.runner.schedule.detachConversations.bind(f.runner.schedule);
    let enteredDetach = () => {};
    const detachEntered = new Promise<void>((resolve) => {
      enteredDetach = resolve;
    });
    f.runner.schedule.detachConversations = async (ids) => {
      enteredDetach();
      return originalDetach(ids);
    };
    const advancing = f.clock.advance(24 * 60 * 60 * 1000);
    await sendEntered;
    f.db.delete(conversations).where(eq(conversations.id, oldConversation)).run();
    const detaching = detach(f, [oldConversation]);
    await detachEntered;
    releaseSend();
    await Promise.all([advancing, detaching]);
    await f.settle();
    const row = f.taskRow(task.id);
    expect(row).toMatchObject({ lastError: null, revision: 5 });
    expect(row.targetConversationId).toBeTruthy();
    expect(row.targetConversationId).not.toBe(oldConversation);
    const deliveries = f.deliveryRows(task.id);
    expect(deliveries).toHaveLength(2);
    expect(row.targetConversationId).toBe(deliveries[1]!.conversationId);
    expect(row.lastDeliveryConversationId).toBe(deliveries[1]!.conversationId);
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
    await f.clock.advance(24 * 60 * 60 * 1000);
    await f.settle();
    const after = f.taskRow(task.id);
    const allDeliveries = f.deliveryRows(task.id);
    expect(allDeliveries).toHaveLength(3);
    expect(allDeliveries[2]!.conversationId).toBe(allDeliveries[1]!.conversationId);
    expect(after.targetConversationId).toBe(allDeliveries[2]!.conversationId);
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
  });

  it("毎日の自動削除で消した会話を配達先にしていたタスクは、紐付けが解除され、次の回が来ていれば新しい会話を作って配達する", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ timing: { kind: "every", amount: 1, unit: "minutes" } });
    await f.clock.advance(60 * 1000);
    await f.settle();
    const oldConversation = f.taskRow(task.id).targetConversationId!;
    const conversationRow = f.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, oldConversation))
      .get()!;
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: T0, stageManual: true })
      .where(eq(conversations.id, oldConversation))
      .run();
    f.opened.sqlite
      .prepare(
        "INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at) VALUES (?, ?, ?)",
      )
      .run(oldConversation, conversationRow.lastSeq ?? 0, T0);
    f.clock.time = Date.parse("2026-12-27T08:02:00+09:00");
    cleanupConsumedConversations({
      sqlite: f.opened.sqlite,
      notice: () => {},
      detach: (ids) => f.runner.schedule.detachConversations(ids),
      log: () => {},
    });
    await f.settle();
    const row = f.taskRow(task.id);
    expect(row.targetConversationId).toBeTruthy();
    expect(row.targetConversationId).not.toBe(oldConversation);
    expect(row.lastDeliveryConversationId).toBe(row.targetConversationId);
    expect(row.lastError).toBeNull();
    expect(row.revision).toBe(4);
    expect(f.deliveryRows(task.id)).toHaveLength(2);
    expect(f.db.select().from(conversations).all()).toHaveLength(1);
  });
});

describe("定期タスクの編集の会話", () => {
  let clientSeq = 0;
  const send = async (
    f: Awaited<ReturnType<typeof scheduleFixture>>,
    conversationId: string,
    text: string,
  ) => {
    const response = await f.call("POST", `/conversations/${conversationId}/messages`, {
      text,
      images: [],
      interrupt: false,
      client_id: `01J000000000000000000000${String(++clientSeq).padStart(2, "0")}`,
      origin: "developer",
    });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
  };
  const ensure = (
    f: Awaited<ReturnType<typeof scheduleFixture>>,
    taskId: string,
  ): Promise<{ status: number; body: any }> =>
    f.call("POST", `/schedule/tasks/${taskId}/edit-conversation`, {});
  const conversation = (f: Awaited<ReturnType<typeof scheduleFixture>>, id: string) =>
    f.db.select().from(conversations).where(eq(conversations.id, id)).get();

  it("（US-103）編集の会話を用意するとタスクのプロジェクトのディレクトリに題名が「<題名> の編集」の会話が作られて紐付き、2 回目は同じ会話を返す", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ title: "デプロイの確認" });
    await f.waitNotice((notice) => notice.kind === "schedule");
    const before = f.notices.filter((notice) => notice.kind === "schedule").length;
    const first = await ensure(f, task.id);
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    const conversationId = first.body.conversationId as string;
    expect(conversationId).toBeTruthy();
    const row = conversation(f, conversationId)!;
    expect(row).toMatchObject({
      projectId: "p",
      kind: "chat",
      title: "デプロイの確認 の編集",
      cwd: f.home,
      worktreeId: null,
      agent: "claude",
      apiProvider: "default",
      modelOverride: null,
    });
    expect(f.taskRow(task.id).editConversationId).toBe(conversationId);
    expect(f.taskRow(task.id).revision).toBe(1);
    await eventually(
      () => f.notices.filter((notice) => notice.kind === "schedule").length === before + 1,
    );
    const second = await ensure(f, task.id);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ conversationId, created: false });
    await f.settle();
    expect(f.notices.filter((notice) => notice.kind === "schedule").length).toBe(before + 1);
    expect(
      f.db
        .select()
        .from(conversations)
        .where(eq(conversations.title, "デプロイの確認 の編集"))
        .all(),
    ).toHaveLength(1);
  });

  it("（US-103）題名が 100 文字を超えるときは先頭 96 文字に「 の編集」を付け、タスクと会話の題名を変えても互いの題名は変えない", async () => {
    const f = await scheduleFixture();
    const title = "あ".repeat(120);
    const task = await f.createTask({ title });
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    expect(conversation(f, conversationId)!.title).toBe(`${"あ".repeat(96)} の編集`);
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 1,
      title: "新しい題名",
    });
    expect(edited.status).toBe(200);
    expect(conversation(f, conversationId)!.title).toBe(`${"あ".repeat(96)} の編集`);
    f.opened.sqlite
      .prepare("UPDATE conversations SET title = '会話の題名' WHERE id = ?")
      .run(conversationId);
    expect(f.taskRow(task.id).title).toBe("新しい題名");
  });

  it("（US-103）編集の会話の AI には、その会話がタスクの編集のための会話であることとタスクの id がシステムプロンプトの追記で伝わり、要求ごとに作り直す", async () => {
    const script: AgentScript = {
      rules: [
        { match: "^確かめて$", steps: [{ text: "確かめました。" }, { end: "success" }] },
        { match: "^確かめて2$", steps: [{ text: "確かめました。" }, { end: "success" }] },
        { match: "^通常の会話$", steps: [{ text: "返事です。" }, { end: "success" }] },
      ],
      fallback: [{ hold: true }],
    };
    const f = await scheduleFixture(script);
    const task = await f.createTask({ title: "デプロイの確認" });
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    const expected = `この会話は定期タスク「デプロイの確認」(id: ${task.id}) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。`;
    await send(f, conversationId, "確かめて");
    await eventually(() => f.events(conversationId).some((event) => event.type === "turn_end"));
    const first = f.agent.opened.at(-1)!;
    expect(first.appendSystemPrompt).toContain(expected);
    expect(first.systemPromptSnapshot).toBe(false);
    const edited = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 1,
      title: "見張り",
    });
    expect(edited.status).toBe(200);
    await f.restart(script);
    await send(f, conversationId, "確かめて2");
    await eventually(
      () => f.events(conversationId).filter((event) => event.type === "turn_end").length === 2,
    );
    const second = f.agent.opened.at(-1)!;
    expect(second.appendSystemPrompt).toContain(
      `この会話は定期タスク「見張り」(id: ${task.id}) の編集のための会話です。`,
    );
    expect(second.appendSystemPrompt).not.toContain("「デプロイの確認」(id:");
    expect(second.systemPromptSnapshot).toBe(false);

    f.seedConversation("c2", { title: "通常の会話" });
    await send(f, "c2", "通常の会話");
    await eventually(() => f.events("c2").some((event) => event.type === "turn_end"));
    const plain = f.agent.opened.at(-1)!;
    expect(plain.systemPromptSnapshot).toBeUndefined();
    expect(plain.appendSystemPrompt).not.toContain("この会話は定期タスク");
  });

  it("（US-103）新規作成の画面の会話から schedule_create でタスクを作ると、その会話がタスクの編集の会話になる", async () => {
    const f = await scheduleFixture({
      rules: [
        {
          match: "^平日の朝 9 時に CI を確かめるタスクを作って$",
          steps: [
            {
              tool: "mcp__mantra__schedule_create",
              input: {
                title: "平日の CI",
                prompt: "CI を確かめてください。",
                timing: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "09:00" },
                target: { kind: "new_once" },
              },
              result: "",
            },
            { text: "作りました。" },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ hold: true }],
    });
    f.seedConversation("c1", { title: "新しい会話" });
    await send(f, "c1", "平日の朝 9 時に CI を確かめるタスクを作って");
    await eventually(() => f.events("c1").some((event) => event.type === "turn_end"));
    const task = f.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.title, "平日の CI"))
      .get()!;
    expect(task.editConversationId).toBe("c1");
    expect(
      f.opened.sqlite
        .prepare(
          "SELECT conversation_id AS conversationId FROM scheduled_task_involvements WHERE task_id = ?",
        )
        .all(task.id),
    ).toEqual([{ conversationId: "c1" }]);
  });

  it("（US-103）編集の会話の AI が schedule_edit でタスクの項目を変えると、タスクが変わり知らせが出る", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ title: "デプロイの確認", prompt: "長い指示" });
    await f.restart({
      rules: [
        {
          match: "^指示をもっと短くして$",
          steps: [
            { tool: "mcp__mantra__schedule_view", input: { id: task.id }, result: "" },
            {
              tool: "mcp__mantra__schedule_edit",
              input: {
                id: task.id,
                action: "update",
                prompt: "短い指示",
                timing: { kind: "daily", time: "08:00" },
                expected_revision: 1,
              },
              result: "",
            },
            { text: "直しました。" },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ hold: true }],
    });
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    const noticesBefore = f.notices.filter((notice) => notice.kind === "schedule").length;
    await send(f, conversationId, "指示をもっと短くして");
    await eventually(() => f.events(conversationId).some((event) => event.type === "turn_end"));
    expect(f.taskRow(task.id)).toMatchObject({
      prompt: "短い指示",
      timing: { kind: "daily", time: "08:00" },
      revision: 2,
    });
    expect(f.notices.filter((notice) => notice.kind === "schedule").length).toBeGreaterThan(
      noticesBefore,
    );
    const results = f
      .events(conversationId)
      .filter((event) => event.type === "tool_result")
      .map((event) => ({
        isError: (JSON.parse(event.payload) as { is_error: boolean }).is_error,
        content: toolResultContent(f.opened.sqlite, conversationId, event.seq),
      }));
    expect(results.at(-1)).toMatchObject({ isError: false });
    expect(results.at(-1)!.content).toContain("短い指示");
  });

  it("（US-103）会話の作成の要求を同時に 2 回送っても、会話は 1 つだけ作られ、紐付けも 1 つだけ", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    await f.waitNotice((notice) => notice.kind === "schedule");
    const before = f.notices.filter((notice) => notice.kind === "schedule").length;
    const [first, second] = await Promise.all([ensure(f, task.id), ensure(f, task.id)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.conversationId).toBe(second.body.conversationId);
    expect([first.body.created, second.body.created].sort((a, b) => Number(a) - Number(b))).toEqual(
      [false, true],
    );
    const conversationId = first.body.conversationId as string;
    expect(f.taskRow(task.id).editConversationId).toBe(conversationId);
    expect(
      f.db
        .select()
        .from(conversations)
        .where(eq(conversations.title, "デプロイの確認 の編集"))
        .all(),
    ).toHaveLength(1);
    await eventually(
      () => f.notices.filter((notice) => notice.kind === "schedule").length === before + 1,
    );
    await f.settle();
    expect(f.notices.filter((notice) => notice.kind === "schedule").length).toBe(before + 1);
  });

  it("（US-103）会話を削除するのと同じあいだに作成の要求が届いても、残っていない会話は紐付けない", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    const prepared = await ensure(f, task.id);
    const oldId = prepared.body.conversationId as string;
    const original = f.runner.schedule.ensureEditConversation;
    let releaseGate = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    f.runner.schedule.ensureEditConversation = async (id) => {
      await gate;
      return original(id);
    };
    const creating = ensure(f, task.id);
    f.opened.sqlite.prepare("DELETE FROM conversations WHERE id = ?").run(oldId);
    await f.call("POST", "/schedule/detach", { conversation_ids: [oldId] });
    releaseGate();
    const created = await creating;
    expect(created.status).toBe(200);
    const finalId = f.taskRow(task.id).editConversationId;
    expect(finalId).not.toBe(oldId);
    if (finalId !== null) expect(conversation(f, finalId)).toBeDefined();
    expect(
      f.db
        .select()
        .from(conversations)
        .where(eq(conversations.title, "デプロイの確認 の編集"))
        .all().length,
    ).toBeLessThanOrEqual(1);
  });

  it("（US-103）編集の会話を削除すると紐付けが外れて revision は変わらず、タスクを削除しても会話は残る", async () => {
    const f = await scheduleFixture({
      rules: [{ match: "^残して$", steps: [{ text: "残しました。" }, { end: "success" }] }],
      fallback: [{ hold: true }],
    });
    const task = await f.createTask({});
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    await send(f, conversationId, "残して");
    await eventually(() => f.events(conversationId).some((event) => event.type === "turn_end"));
    const before = f.taskRow(task.id);
    await eventually(() => f.notices.filter((notice) => notice.kind === "schedule").length === 2);
    const noticesBefore = f.notices.filter((notice) => notice.kind === "schedule").length;
    await f.call("POST", "/schedule/detach", { conversation_ids: [conversationId] });
    const after = f.taskRow(task.id);
    expect(after.editConversationId).toBeNull();
    expect(after.revision).toBe(before.revision);
    expect(after.updatedAt).toBe(before.updatedAt);
    await eventually(
      () => f.notices.filter((notice) => notice.kind === "schedule").length === noticesBefore + 1,
    );
    expect(f.runner.schedule.repo.taskView(after).editConversationId).toBeNull();
    const removed = await f.call("POST", `/schedule/tasks/${task.id}/delete`, {
      expected_revision: before.revision,
    });
    expect(removed.status).toBe(200);
    expect(f.taskRow(task.id)).toBeUndefined();
    expect(conversation(f, conversationId)).toBeDefined();
    expect(f.events(conversationId).length).toBeGreaterThan(0);
  });

  it("（US-103）ランナーを起動し直すと、残っていない会話を指す編集の会話の紐付けが空になる", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    const before = f.taskRow(task.id);
    f.opened.sqlite.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId);
    await f.restart();
    const after = f.taskRow(task.id);
    expect(after.editConversationId).toBeNull();
    expect(after.revision).toBe(before.revision);
    expect(after.updatedAt).toBe(before.updatedAt);
  });

  it("（US-103）編集の会話の AI と画面の保存が重なったときは、先に保存した方が残り、後の方が 409 になる", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ title: "デプロイの確認" });
    await f.restart({
      rules: [
        {
          match: "^直して$",
          steps: [
            { tool: "mcp__mantra__schedule_view", input: { id: task.id }, result: "" },
            { shell: "wait" },
            {
              tool: "mcp__mantra__schedule_edit",
              input: {
                id: task.id,
                action: "update",
                title: "AI の題名",
                expected_revision: 1,
              },
              result: "",
            },
            { text: "直しました。" },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ hold: true }],
    });
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    await send(f, conversationId, "直して");
    await eventually(() => f.events(conversationId).some((event) => event.type === "tool_result"));
    const saved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 1,
      title: "開発者の題名",
    });
    expect(saved.status).toBe(200);
    f.release("wait");
    await eventually(
      () =>
        f.events(conversationId).filter((event) => event.type === "tool_result").length >= 2 &&
        f.events(conversationId).some((event) => event.type === "turn_end"),
    );
    expect(f.taskRow(task.id)).toMatchObject({
      title: "開発者の題名",
      revision: 2,
    });
    const results = f
      .events(conversationId)
      .filter((event) => event.type === "tool_result")
      .map((event) => ({
        isError: (JSON.parse(event.payload) as { is_error: boolean }).is_error,
        content: toolResultContent(f.opened.sqlite, conversationId, event.seq),
      }));
    expect(results.at(-1)).toEqual({
      isError: true,
      content:
        "ほかでタスクが変わっています。schedule_view で読み直してから、もう一度お願いします。",
    });
  });

  it("（US-103）編集の会話の AI が先に保存したときは、画面の保存が 409 になる", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({ title: "デプロイの確認" });
    await f.restart({
      rules: [
        {
          match: "^直して$",
          steps: [
            { tool: "mcp__mantra__schedule_view", input: { id: task.id }, result: "" },
            {
              tool: "mcp__mantra__schedule_edit",
              input: {
                id: task.id,
                action: "update",
                title: "AI の題名",
                expected_revision: 1,
              },
              result: "",
            },
            { text: "直しました。" },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ hold: true }],
    });
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    await send(f, conversationId, "直して");
    await eventually(() => f.events(conversationId).some((event) => event.type === "turn_end"));
    expect(f.taskRow(task.id)).toMatchObject({ title: "AI の題名", revision: 2 });
    const saved = await f.call("POST", `/schedule/tasks/${task.id}/edit`, {
      expected_revision: 1,
      title: "開発者の題名",
    });
    expect(saved.status).toBe(409);
    expect(saved.body.error).toMatchObject({
      code: "conflict",
      details: { reason: "revision_mismatch" },
    });
    expect(f.taskRow(task.id)).toMatchObject({ title: "AI の題名", revision: 2 });
  });

  it("（US-103）作成の本文に edit_conversation_id を付けるとその会話を編集の会話に紐付け、受け付けない会話ならタスクを作らない", async () => {
    const f = await scheduleFixture();
    f.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p2",
        name: "other-api",
        path: `${f.home}/other-api`,
        defaultBranch: "main",
      })
      .run();
    f.seedConversation("c1", { title: "会話 1" });
    f.seedConversation("c2", { projectId: "p2", title: "別のプロジェクト" });
    f.seedConversation("t1", { kind: "thread", parentConversationId: "c1", title: "スレッド" });
    f.seedConversation("ended", { title: "終了した会話" });
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: T0, stageManual: true })
      .where(eq(conversations.id, "ended"))
      .run();
    const created = await f.call("POST", "/schedule/tasks", {
      title: "作成画面のタスク",
      prompt: "確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      edit_conversation_id: "c1",
    });
    expect(created.status).toBe(201);
    expect(created.body.task.editConversationId).toBe("c1");
    expect(f.taskRow(created.body.task.id).editConversationId).toBe("c1");
    for (const id of ["missing", "c2", "t1", "ended"]) {
      const rejected = await f.call("POST", "/schedule/tasks", {
        title: "拒否されるタスク",
        prompt: "確認してください。",
        timing: { kind: "daily", time: "09:00" },
        target: { kind: "new_once", projectId: "p" },
        edit_conversation_id: id,
      });
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe("invalid_input");
    }
    expect(f.db.select().from(scheduledTasks).all()).toHaveLength(1);
  });

  it("（US-103）プロジェクトの登録が解除されているタスクでは編集の会話を作らず理由を返し、タスクは変わらない", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    f.db.update(projects).set({ removedAt: T0 }).where(eq(projects.id, "p")).run();
    const response = await ensure(f, task.id);
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: "conflict",
      message: "配達先のプロジェクトの登録が解除されています。",
      details: { reason: "target_unavailable" },
    });
    expect(f.taskRow(task.id).editConversationId).toBeNull();
    expect(
      f.db
        .select()
        .from(conversations)
        .where(eq(conversations.title, "デプロイの確認 の編集"))
        .all(),
    ).toHaveLength(0);
  });

  it("（US-103）会話の作成の途中で失敗したときは会話も紐付けも残らず、タスクは変わらない", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    const before = f.taskRow(task.id);
    const repo = f.runner.schedule.repo;
    const originalUpdate = repo.update.bind(repo);
    repo.update = (next) => {
      if (next.editConversationId !== null) throw new Error("書き込みに失敗しました");
      originalUpdate(next);
    };
    const failed = await ensure(f, task.id);
    repo.update = originalUpdate;
    expect(failed.status).toBe(500);
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
    expect(f.taskRow(task.id)).toEqual(before);
  });

  it("（US-103）更新中のゲートで断られたときは編集の会話を作らず 409 conflict を返す", async () => {
    const f = await scheduleFixture();
    const task = await f.createTask({});
    expect(f.runner.updateGate.tryAcquire(() => true)).toBe(true);
    const response = await ensure(f, task.id);
    f.runner.updateGate.release();
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: "conflict",
      message: "アプリを更新しています。少し待ってから、もう一度操作してください。",
    });
    expect(response.body.error.details).toBeUndefined();
    expect(f.taskRow(task.id).editConversationId).toBeNull();
    expect(f.db.select().from(conversations).all()).toHaveLength(0);
  });

  it("（US-103）編集の会話の AI が失敗しても、タスクと会話は残る", async () => {
    const f = await scheduleFixture({
      rules: [{ match: "^失敗して$", steps: [{ end: "error_during_execution" }] }],
      fallback: [{ hold: true }],
    });
    const task = await f.createTask({});
    const prepared = await ensure(f, task.id);
    const conversationId = prepared.body.conversationId as string;
    await send(f, conversationId, "失敗して");
    await eventually(() => f.events(conversationId).some((event) => event.type === "turn_end"));
    expect(f.taskRow(task.id)).toMatchObject({
      title: "デプロイの確認",
      prompt: "状態を確認してください。",
      revision: 1,
      editConversationId: conversationId,
    });
    expect(conversation(f, conversationId)).toBeDefined();
    const turnEnd = f.events(conversationId).find((event) => event.type === "turn_end")!;
    expect(JSON.parse(turnEnd.payload)).toMatchObject({ subtype: "error_during_execution" });
  });
});
