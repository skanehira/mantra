import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  conversations,
  projects,
  scheduledTaskDeliveries,
  scheduledTaskInvolvements,
  scheduledTasks,
  workspaces,
} from "../../../../shared/db/schema";
import { ok } from "neverthrow";
import { createScheduleReadRepository } from "./repository";
import { inboxResponseSchema, projectsResponseSchema } from "../../../../shared/inbox/schema";
import { createInboxRepository } from "../../inbox/adapter/inbox-repository";
import { createConversationDependencies } from "../../conversation/adapter/dependencies";

let home: string;
let database: OpenedDatabase;
const forward = vi.fn(async (_method: string, _path: string, _body?: unknown) =>
  Response.json({ task: { id: "t1" } }, { status: 201 }),
);

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  forward.mockClear();
  database.db
    .insert(workspaces)
    .values({ id: "w", name: "既定", createdAt: 1 })
    .onConflictDoNothing()
    .run();
  database.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p",
      name: "shop-api",
      path: home,
      defaultBranch: "main",
    })
    .run();
  database.db
    .insert(conversations)
    .values([
      {
        id: "c1",
        projectId: "p",
        kind: "chat",
        title: "デプロイの確認",
        cwd: home,
        runState: "idle",
      },
      {
        id: "c2",
        projectId: "p",
        kind: "chat",
        title: "見張り",
        cwd: home,
        runState: "idle",
      },
    ])
    .run();
});

afterEach(() => {
  database.close();
  removeTempHome(home);
});

function app() {
  return createApp({
    build: "test",
    schedule: {
      repository: createScheduleReadRepository(database.sqlite),
      runner: () => ({ forward }),
    },
    inbox: {
      repository: createInboxRepository(() => database.db),
      resetTime: () => "12:34",
    },
    conversations: createConversationDependencies({
      sqlite: database.sqlite,
      runner: { call: async () => ok({ status: 200, body: {} }) },
      id: () => "01J00000000000000000000009",
      now: () => 1000,
      changed: () => {},
      reopened: () => {},
    }),
  });
}
async function request(path: string, init?: RequestInit) {
  const response = await app().request("/api" + path, init, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function seedTask(values: Partial<typeof scheduledTasks.$inferInsert> & { id: string }) {
  database.db
    .insert(scheduledTasks)
    .values({
      title: values.id,
      prompt: "確認してください。",
      timing: { kind: "daily", time: "09:00" },
      targetKind: "new_once",
      targetConversationId: "c1",
      targetProjectId: "p",
      status: "active",
      nextRunAt: 1000,
      revision: 1,
      lastDeliveredAt: null,
      lastOccurrenceAt: null,
      lastDeliveryConversationId: null,
      lastError: null,
      historyPruned: false,
      createdAt: 100,
      updatedAt: 100,
      ...values,
    })
    .run();
}

it("タスクの一覧を有効は次の回の早い順、一時停止と終了は更新の新しい順に返し、詳細と 404 を返す", async () => {
  seedTask({ id: "late", nextRunAt: 3000 });
  seedTask({ id: "early", nextRunAt: 2000 });
  seedTask({ id: "paused", status: "paused", nextRunAt: null, updatedAt: 500 });
  seedTask({ id: "ended", status: "ended", nextRunAt: null, updatedAt: 900 });
  const list = await request("/schedule/tasks");
  expect(list.status).toBe(200);
  expect(list.body.tasks.map((task: { id: string }) => task.id)).toEqual([
    "early",
    "late",
    "ended",
    "paused",
  ]);
  const detail = await request("/schedule/tasks/early");
  expect(detail.status).toBe(200);
  expect(detail.body.task).toMatchObject({
    id: "early",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c1",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "デプロイの確認",
      conversationExists: true,
      conversationEnded: false,
      projectRemoved: false,
    },
    status: "active",
    nextRunAt: 2000,
    lastDelivery: null,
    runNowAvailableAt: null,
  });
  const missing = await request("/schedule/tasks/missing");
  expect(missing.status).toBe(404);
  expect(missing.body.error.code).toBe("not_found");
});

it("配達の記録は 20 件ずつ新しい順に返し、hasMore と before で続きを読める", async () => {
  seedTask({
    id: "t1",
    lastDeliveredAt: 5000,
    lastOccurrenceAt: 4000,
    lastDeliveryConversationId: "c1",
    historyPruned: true,
  });
  for (let index = 1; index <= 25; index++)
    database.db
      .insert(scheduledTaskDeliveries)
      .values({
        taskId: "t1",
        occurrenceAt: 1000 + index,
        deliveredAt: 2000 + index,
        conversationId: "c1",
        prompt: `指示 ${index}`,
      })
      .run();
  const first = await request("/schedule/tasks/t1/deliveries");
  expect(first.status).toBe(200);
  expect(first.body.deliveries).toHaveLength(20);
  expect(first.body.hasMore).toBe(true);
  expect(first.body.historyPruned).toBe(true);
  expect(first.body.deliveries[0]).toMatchObject({
    seq: 25,
    occurrenceAt: 1025,
    deliveredAt: 2025,
    conversationId: "c1",
    conversationTitle: "デプロイの確認",
    conversationAvailable: true,
    prompt: "指示 25",
  });
  expect(first.body.deliveries[19].seq).toBe(6);
  const second = await request("/schedule/tasks/t1/deliveries?before=6");
  expect(second.status).toBe(200);
  expect(second.body.deliveries.map((row: { seq: number }) => row.seq)).toEqual([5, 4, 3, 2, 1]);
  expect(second.body.hasMore).toBe(false);
  const invalid = await request("/schedule/tasks/t1/deliveries?before=0");
  expect(invalid.status).toBe(400);
  expect(invalid.body.error.code).toBe("invalid_input");
  const tooLarge = await request("/schedule/tasks/t1/deliveries?limit=101");
  expect(tooLarge.status).toBe(400);
  const missing = await request("/schedule/tasks/missing/deliveries");
  expect(missing.status).toBe(404);
});

it("作成・変更・今すぐ実行・削除・終了したタスクの削除をランナーの口へ渡す", async () => {
  const createBody = {
    title: "デプロイの確認",
    prompt: "状態を確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: { kind: "new_once", projectId: "p" },
  };
  const created = await request("/schedule/tasks", json("POST", createBody));
  expect(created.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks", createBody);
  const edited = await request(
    "/schedule/tasks/t1",
    json("PATCH", { expected_revision: 1, title: "新しい題名" }),
  );
  expect(edited.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/t1/edit", {
    expected_revision: 1,
    title: "新しい題名",
  });
  const ran = await request("/schedule/tasks/t1/run", json("POST", { expected_revision: 2 }));
  expect(ran.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/t1/run", {
    expected_revision: 2,
  });
  const removed = await request("/schedule/tasks/t1", json("DELETE", { expected_revision: 3 }));
  expect(removed.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/t1/delete", {
    expected_revision: 3,
  });
  const cleared = await request("/schedule/tasks/clear-ended", json("POST", {}));
  expect(cleared.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/clear-ended", undefined);
});

it("入力の検査に落ちたときは 400 invalid_input を返し、ランナーへ渡さない", async () => {
  const missing = await request("/schedule/tasks", json("POST", { title: "x" }));
  expect(missing.status).toBe(400);
  expect(missing.body.error.code).toBe("invalid_input");
  const noChange = await request("/schedule/tasks/t1", json("PATCH", { expected_revision: 1 }));
  expect(noChange.status).toBe(400);
  expect(noChange.body.error.message).toBe("変える項目を 1 つ以上指定してください。");
  const noRevision = await request("/schedule/tasks/t1/run", json("POST", {}));
  expect(noRevision.status).toBe(400);
  const noDeleteRevision = await request("/schedule/tasks/t1", json("DELETE", {}));
  expect(noDeleteRevision.status).toBe(400);
  expect(forward).not.toHaveBeenCalled();
});

it("配達先に既存の会話やこの会話を指定すると 400 invalid_input を返し、ランナーへ渡さない", async () => {
  for (const target of [
    { kind: "conversation", conversationId: "c1" },
    { kind: "this_conversation" },
  ]) {
    const created = await request(
      "/schedule/tasks",
      json("POST", {
        title: "確認",
        prompt: "状態を見て",
        timing: { kind: "daily", time: "09:00" },
        target,
      }),
    );
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe("invalid_input");
    const edited = await request(
      "/schedule/tasks/t1",
      json("PATCH", { expected_revision: 1, target }),
    );
    expect(edited.status).toBe(400);
    expect(edited.body.error.code).toBe("invalid_input");
  }
  expect(forward).not.toHaveBeenCalled();
});

it("作成と変更の本文にエージェントと API プロバイダーとモデルを渡す", async () => {
  const createBody = {
    title: "新しい会話",
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: { kind: "new_once", projectId: "p" },
    agent: "claude",
    apiProvider: "fireworks",
    model: "deepseek-v4p1-flash-1214-ultrafast",
  };
  const created = await request("/schedule/tasks", json("POST", createBody));
  expect(created.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks", createBody);
  const editedBody = { expected_revision: 1, agent: null, apiProvider: null, model: null };
  const edited = await request("/schedule/tasks/t1", json("PATCH", editedBody));
  expect(edited.status).toBe(201);
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/t1/edit", editedBody);
});

it("GET /api/schedule/projects は登録中のプロジェクトを並び順に、実効のエージェントと接続先とモデルとともに返す", async () => {
  database.db
    .update(projects)
    .set({ agent: "claude", apiProvider: "fireworks" })
    .where(eq(projects.id, "p"))
    .run();
  database.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p3",
      name: "notes-cli",
      path: home + "/p3",
      defaultBranch: "main",
      agent: "codex",
      model: "gpt-5-codex",
      sortOrder: 0,
    })
    .run();
  database.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p2",
      name: "old-api",
      path: home + "/p2",
      defaultBranch: "main",
      removedAt: 10,
    })
    .run();
  const response = await request("/schedule/projects");
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    projects: [
      {
        id: "p3",
        name: "notes-cli",
        resolvedAgent: "codex",
        resolvedApiProvider: null,
        resolvedModel: "gpt-5-codex",
      },
      {
        id: "p",
        name: "shop-api",
        resolvedAgent: "claude",
        resolvedApiProvider: "fireworks",
        resolvedModel: "deepseek-v4p1-flash-1214-ultrafast",
      },
    ],
  });
});

it("ランナーにつながらないときは 503 runner_unavailable を返す", async () => {
  forward.mockResolvedValueOnce(
    Response.json(
      { error: { code: "runner_unavailable", message: "つながりません" } },
      { status: 503 },
    ),
  );
  const created = await request(
    "/schedule/tasks",
    json("POST", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new", projectId: "p" },
    }),
  );
  expect(created.status).toBe(503);
  expect(created.body.error.code).toBe("runner_unavailable");
});

it("詳細は閉じた会話・解除したプロジェクト・まだ会話を作っていない new_once・配達済み・一時停止と終了の配達先と次の回を返す", async () => {
  database.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p2",
      name: "old-api",
      path: `${home}/old-api`,
      defaultBranch: "main",
      removedAt: 200,
    })
    .run();
  database.db
    .update(conversations)
    .set({ stage: "done", stageChangedAt: 200, stageManual: true })
    .where(eq(conversations.id, "c2"))
    .run();
  seedTask({ id: "closed", title: "終了した会話", targetConversationId: "c2", nextRunAt: 2000 });
  seedTask({
    id: "removed",
    title: "解除したプロジェクト",
    targetKind: "new_once",
    targetConversationId: null,
    targetProjectId: "p2",
    nextRunAt: 2500,
  });
  seedTask({
    id: "new-once",
    title: "まだ作っていない",
    targetKind: "new_once",
    targetConversationId: null,
    targetProjectId: "p",
    nextRunAt: 3000,
  });
  seedTask({
    id: "delivered",
    title: "配達済み",
    targetConversationId: "c1",
    nextRunAt: 4000,
    lastDeliveredAt: 5000,
    lastOccurrenceAt: 4000,
    lastDeliveryConversationId: "c1",
  });
  seedTask({ id: "paused", title: "一時停止", status: "paused", nextRunAt: null });
  seedTask({ id: "ended", title: "終了", status: "ended", nextRunAt: null });
  const task = async (id: string) => {
    const response = await request(`/schedule/tasks/${id}`);
    expect(response.status).toBe(200);
    return response.body.task;
  };
  expect(await task("closed")).toEqual({
    id: "closed",
    title: "終了した会話",
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c2",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "見張り",
      conversationExists: true,
      conversationEnded: true,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 1,
    nextRunAt: 2000,
    lastDeliveredAt: null,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: 100,
    updatedAt: 100,
    lastDelivery: null,
    runNowAvailableAt: null,
  });
  expect(await task("removed")).toEqual({
    id: "removed",
    title: "解除したプロジェクト",
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: null,
      projectId: "p2",
      projectName: "old-api",
      conversationTitle: null,
      conversationExists: false,
      conversationEnded: false,
      projectRemoved: true,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 1,
    nextRunAt: 2500,
    lastDeliveredAt: null,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: 100,
    updatedAt: 100,
    lastDelivery: null,
    runNowAvailableAt: null,
  });
  expect(await task("new-once")).toEqual({
    id: "new-once",
    title: "まだ作っていない",
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: null,
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: null,
      conversationExists: false,
      conversationEnded: false,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 1,
    nextRunAt: 3000,
    lastDeliveredAt: null,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: 100,
    updatedAt: 100,
    lastDelivery: null,
    runNowAvailableAt: null,
  });
  expect(await task("delivered")).toEqual({
    id: "delivered",
    title: "配達済み",
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c1",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "デプロイの確認",
      conversationExists: true,
      conversationEnded: false,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 1,
    nextRunAt: 4000,
    lastDeliveredAt: 5000,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: 100,
    updatedAt: 100,
    lastDelivery: {
      occurrenceAt: 4000,
      deliveredAt: 5000,
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      conversationAvailable: true,
    },
    runNowAvailableAt: 65000,
  });
  const inactive = (id: string, title: string, status: "paused" | "ended") => ({
    id,
    title,
    prompt: "確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c1",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "デプロイの確認",
      conversationExists: true,
      conversationEnded: false,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status,
    revision: 1,
    nextRunAt: null,
    lastDeliveredAt: null,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: 100,
    updatedAt: 100,
    lastDelivery: null,
    runNowAvailableAt: null,
  });
  expect(await task("paused")).toEqual(inactive("paused", "一時停止", "paused"));
  expect(await task("ended")).toEqual(inactive("ended", "終了", "ended"));
});

it("画面の API は actor_conversation_id を受け付けず、ランナーへ渡さない", async () => {
  const created = await request(
    "/schedule/tasks",
    json("POST", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      actor_conversation_id: "c1",
    }),
  );
  expect(created.status).toBe(400);
  expect(created.body.error.code).toBe("invalid_input");
  const edited = await request(
    "/schedule/tasks/t1",
    json("PATCH", { expected_revision: 1, title: "新しい題名", actor_conversation_id: "c1" }),
  );
  expect(edited.status).toBe(400);
  expect(edited.body.error.code).toBe("invalid_input");
  expect(forward).not.toHaveBeenCalled();
});

it("会話の詳細と一覧・ツリーの応答に結び付いた有効な定期タスクを入れる", async () => {
  seedTask({ id: "t-late", title: "遅いタスク", targetConversationId: "c1", nextRunAt: 3000 });
  seedTask({ id: "t-early", title: "早いタスク", targetConversationId: "c1", nextRunAt: 2000 });
  seedTask({
    id: "t-involved",
    title: "関わったタスク",
    targetKind: "new",
    targetConversationId: null,
    nextRunAt: 1000,
  });
  database.db
    .insert(scheduledTaskInvolvements)
    .values({ taskId: "t-involved", conversationId: "c1" })
    .run();
  seedTask({
    id: "t-paused",
    title: "一時停止",
    status: "paused",
    nextRunAt: null,
    targetConversationId: "c1",
  });
  database.db
    .update(conversations)
    .set({ stage: "done", stageChangedAt: 200, stageManual: true })
    .where(eq(conversations.id, "c2"))
    .run();
  seedTask({
    id: "t-closed",
    title: "閉じた会話のタスク",
    targetConversationId: "c2",
    nextRunAt: 1500,
  });
  const detail = (await request("/conversations/c1")).body;
  expect(detail.scheduleTasks.map((task: { id: string }) => task.id)).toEqual([
    "t-involved",
    "t-early",
    "t-late",
  ]);
  expect(detail.scheduleTasks[1]).toEqual({
    id: "t-early",
    title: "早いタスク",
    frequency: "毎日 09:00",
    nextRunAt: 2000,
  });
  const board = inboxResponseSchema.parse((await request("/inbox")).body);
  const openCard = board.columns.flatMap((column) => column.cards).find((card) => card.id === "c1");
  expect(openCard?.scheduleTasks?.map((task) => task.id)).toEqual(["t-involved", "t-early"]);
  expect(openCard?.scheduleTaskCount).toBe(3);
  const closedCard = board.columns
    .flatMap((column) => column.cards)
    .find((card) => card.id === "c2");
  expect(closedCard?.scheduleTasks).toEqual([]);
  expect(closedCard?.scheduleTaskCount).toBe(0);
  const tree = projectsResponseSchema.parse((await request("/projects")).body);
  const openRow = tree.projects
    .flatMap((project) => project.conversations)
    .find((row) => row.id === "c1");
  expect(openRow?.scheduleTasks?.map((task) => task.id)).toEqual(["t-involved", "t-early"]);
  expect(openRow?.scheduleTaskCount).toBe(3);
});

it("（US-103）タスクの形に editConversationId を足し、残っていない会話を指す紐付けは null にする", async () => {
  seedTask({ id: "linked", editConversationId: "c1" });
  seedTask({ id: "missing", editConversationId: "gone" });
  const linked = await request("/schedule/tasks/linked");
  expect(linked.body.task.editConversationId).toBe("c1");
  const missing = await request("/schedule/tasks/missing");
  expect(missing.body.task.editConversationId).toBeNull();
});

it("（US-103）編集の会話を用意する口は空のオブジェクトだけを受け付けてランナーへ渡し、会話からタスクを引く口は最も新しく作られたタスクを返す", async () => {
  forward.mockResolvedValueOnce(Response.json({ conversationId: "c1", created: true }));
  const prepared = await request("/schedule/tasks/t1/edit-conversation", json("POST", {}));
  expect(prepared.status).toBe(200);
  expect(prepared.body).toEqual({ conversationId: "c1", created: true });
  expect(forward).toHaveBeenLastCalledWith("POST", "/schedule/tasks/t1/edit-conversation", {});
  forward.mockClear();
  const invalid = await request(
    "/schedule/tasks/t1/edit-conversation",
    json("POST", { conversationId: "c1" }),
  );
  expect(invalid.status).toBe(400);
  expect(invalid.body.error.code).toBe("invalid_input");
  expect(forward).not.toHaveBeenCalled();

  seedTask({ id: "older", editConversationId: "c1", createdAt: 100 });
  seedTask({ id: "newer", editConversationId: "c1", createdAt: 200 });
  const found = await request("/schedule/conversations/c1/task");
  expect(found.status).toBe(200);
  expect(found.body.task.id).toBe("newer");
  const none = await request("/schedule/conversations/c2/task");
  expect(none.status).toBe(404);
  expect(none.body.error.code).toBe("not_found");

  forward.mockResolvedValueOnce(Response.json({ task: { id: "t1" } }, { status: 201 }));
  await request(
    "/schedule/tasks",
    json("POST", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", projectId: "p" },
      edit_conversation_id: "c1",
    }),
  );
  expect(forward).toHaveBeenLastCalledWith(
    "POST",
    "/schedule/tasks",
    expect.objectContaining({ edit_conversation_id: "c1" }),
  );
});

it("（US-103）会話の詳細と一覧とツリーに、編集の会話になっているタスクを結び付いたタスクとして数える", async () => {
  seedTask({
    id: "t-edit",
    title: "編集の会話のタスク",
    targetKind: "new",
    targetConversationId: null,
    editConversationId: "c1",
    nextRunAt: 2000,
  });
  const detail = (await request("/conversations/c1")).body;
  expect(detail.scheduleTasks.map((task: { id: string }) => task.id)).toEqual(["t-edit"]);
  const board = inboxResponseSchema.parse((await request("/inbox")).body);
  const openCard = board.columns.flatMap((column) => column.cards).find((card) => card.id === "c1");
  expect(openCard?.scheduleTasks?.map((task) => task.id)).toEqual(["t-edit"]);
  expect(openCard?.scheduleTaskCount).toBe(1);
  const tree = projectsResponseSchema.parse((await request("/projects")).body);
  const openRow = tree.projects
    .flatMap((project) => project.conversations)
    .find((row) => row.id === "c1");
  expect(openRow?.scheduleTasks?.map((task) => task.id)).toEqual(["t-edit"]);
  expect(openRow?.scheduleTaskCount).toBe(1);
});
