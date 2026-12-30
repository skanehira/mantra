import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import * as schema from "../../../../shared/db/schema";
import {
  conversationDoneWork,
  conversationEvents,
  conversationMergeApprovals,
  conversationPrMerges,
  conversations,
  projects,
} from "../../../../shared/db/schema";
import { reasonSchema } from "../../../../shared/inbox/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import type { InboxConversation, InboxProject } from "../domain/ports";
import { notificationBasis } from "../domain/notification-basis";
import { projectRelations } from "../domain/project-relations";
import { evaluateConversation } from "../usecase/refresh-row";
import { createInboxRepository } from "./inbox-repository";

let home: string;
let opened: OpenedDatabase;
beforeAll(() => {
  home = createTempHome();
  opened = openMigratedDatabase(home);
  opened.db
    .insert(projects)
    .values({ workspaceId: "w", id: "p", name: "project-p", path: "/p", defaultBranch: "main" })
    .run();
});
afterAll(() => {
  opened?.close();
  if (home) removeTempHome(home);
});
beforeEach(() => {
  opened.db.delete(conversations).where(eq(conversations.projectId, "p")).run();
});

function addConversation(values: Partial<typeof conversations.$inferInsert>) {
  opened.db
    .insert(conversations)
    .values({
      projectId: "p",
      cwd: "/p",
      runState: "idle",
      lastActivityAt: 100,
      ...values,
    } as typeof conversations.$inferInsert)
    .run();
}

function addEvent(conversationId: string, seq: number, type: string, payload: unknown) {
  opened.db
    .insert(conversationEvents)
    .values({ conversationId, seq, type, payload, createdAt: 100 + seq })
    .run();
}

function loadConversations() {
  const repository = createInboxRepository(() => opened.db);
  const project = repository
    .load()
    ._unsafeUnwrap()
    .projects.find((entry) => entry.id === "p")!;
  return {
    repository,
    project,
    conversation: (id: string) => project.conversations.find((entry) => entry.id === id)!,
  };
}

it("終了したチャットのイベントは読まず、終了してマージ中の例外の会話とスレッドのイベントは読む", () => {
  addConversation({ id: "ended", kind: "chat", stage: "done", stageManual: true });
  addEvent("ended", 1, "assistant_text", { text: "終了した", parent_tool_use_id: null });
  addConversation({
    id: "ended-manual-merging",
    kind: "chat",
    stage: "done",
    stageManual: true,
  });
  opened.db
    .insert(conversationMergeApprovals)
    .values({
      conversationId: "ended-manual-merging",
      worktreeId: "w1",
      branch: "b",
      commit: "c",
      issues: [],
      createdAt: 1,
      mergingStartedAt: 100,
    })
    .run();
  addEvent("ended-manual-merging", 1, "assistant_text", {
    text: "手動で終了した",
    parent_tool_use_id: null,
  });
  addConversation({
    id: "merge-exception",
    kind: "chat",
    stage: "done",
    stageManual: false,
  });
  opened.db
    .insert(conversationMergeApprovals)
    .values({
      conversationId: "merge-exception",
      worktreeId: "w1",
      branch: "b",
      commit: "c",
      issues: [],
      createdAt: 1,
      mergingStartedAt: 100,
    })
    .run();
  addEvent("merge-exception", 1, "assistant_text", {
    text: "マージ中の例外",
    parent_tool_use_id: null,
  });
  addConversation({
    id: "pr-merge-exception",
    kind: "chat",
    stage: "design_completed",
    stageManual: false,
  });
  opened.db
    .insert(conversationPrMerges)
    .values({ conversationId: "pr-merge-exception", state: "merging", createdAt: 1 })
    .run();
  addEvent("pr-merge-exception", 1, "assistant_text", {
    text: "PR のマージ中の例外",
    parent_tool_use_id: null,
  });
  addConversation({ id: "parent", kind: "chat", stage: "done", stageManual: true });
  addConversation({
    id: "closed-thread",
    kind: "thread",
    parentConversationId: "parent",
    closedAt: 50,
  });
  addEvent("closed-thread", 1, "assistant_text", { text: "閉じたスレッド" });
  addConversation({
    id: "ended-thread",
    kind: "thread",
    parentConversationId: "parent",
    closedAt: null,
  });
  addEvent("ended-thread", 1, "assistant_text", { text: "親が終了したスレッド" });
  addConversation({ id: "open", kind: "chat", stage: "reply", stageManual: false });
  addEvent("open", 1, "assistant_text", { text: "終了していない", parent_tool_use_id: null });

  const { conversation } = loadConversations();
  expect(conversation("ended").events).toEqual([]);
  expect(conversation("ended-manual-merging").events).toEqual([]);
  expect(conversation("merge-exception").events).toEqual([
    {
      conversationId: "merge-exception",
      seq: 1,
      type: "assistant_text",
      payload: { text: "マージ中の例外", parent_tool_use_id: null },
      sdkUuid: null,
      createdAt: 101,
      contentZ: null,
    },
  ]);
  expect(conversation("pr-merge-exception").events).toEqual([
    {
      conversationId: "pr-merge-exception",
      seq: 1,
      type: "assistant_text",
      payload: { text: "PR のマージ中の例外", parent_tool_use_id: null },
      sdkUuid: null,
      createdAt: 101,
      contentZ: null,
    },
  ]);
  expect(conversation("closed-thread").events).toEqual([
    {
      conversationId: "closed-thread",
      seq: 1,
      type: "assistant_text",
      payload: { text: "閉じたスレッド" },
      sdkUuid: null,
      createdAt: 101,
      contentZ: null,
    },
  ]);
  expect(conversation("ended-thread").events).toEqual([
    {
      conversationId: "ended-thread",
      seq: 1,
      type: "assistant_text",
      payload: { text: "親が終了したスレッド" },
      sdkUuid: null,
      createdAt: 101,
      contentZ: null,
    },
  ]);
  expect(conversation("open").events).toEqual([
    {
      conversationId: "open",
      seq: 1,
      type: "assistant_text",
      payload: { text: "終了していない", parent_tool_use_id: null },
      sdkUuid: null,
      createdAt: 101,
      contentZ: null,
    },
  ]);
});

it("終了してマージ中の例外の会話の行・カード・通知の判定は、イベントをすべて読んだときと同じになる", () => {
  addConversation({
    id: "merge-exception",
    kind: "chat",
    stage: "withdrawn",
    stageManual: false,
    runState: "idle",
  });
  opened.db
    .insert(conversationMergeApprovals)
    .values({
      conversationId: "merge-exception",
      worktreeId: "w1",
      branch: "b",
      commit: "c",
      issues: [],
      createdAt: 1,
      mergingStartedAt: 100,
    })
    .run();
  addEvent("merge-exception", 1, "assistant_text", {
    text: "最後の応答",
    parent_tool_use_id: null,
  });
  addEvent("merge-exception", 2, "turn_end", { subtype: "success" });
  const { repository, project } = loadConversations();
  const loaded = project.conversations.find((entry) => entry.id === "merge-exception")!;
  const full: InboxConversation = {
    ...loaded,
    events: opened.db
      .select()
      .from(conversationEvents)
      .where(eq(conversationEvents.conversationId, "merge-exception"))
      .orderBy(asc(conversationEvents.seq))
      .all(),
  };
  const deps = { repository, resetTime: () => "12:34" };
  const readings = (conversation: InboxConversation) => {
    const within: InboxProject = { ...project, conversations: [conversation] };
    const evaluated = evaluateConversation(projectRelations(within), conversation, deps);
    const row = evaluated.row;
    return {
      row,
      card: evaluated.card,
      bases:
        row &&
        reasonSchema.options.map((reason) =>
          notificationBasis({ ...row, reason, section: "decision" }, conversation),
        ),
    };
  };
  expect(readings(loaded)).toEqual(readings(full));
  expect(readings(loaded).row?.status).toBe("最後の応答");
});

it("会話の識別子を渡したときだけ conversation_done_work の行を読み、行が無い会話は含めない", () => {
  addConversation({
    id: "ended",
    kind: "chat",
    stage: "done",
    stageManual: true,
    stageChangedAt: 1_000,
  });
  addConversation({
    id: "no-row",
    kind: "chat",
    stage: "done",
    stageManual: true,
    stageChangedAt: 2_000,
  });
  opened.db
    .insert(conversationDoneWork)
    .values({ conversationId: "ended", completedAt: 1_000, workDurationMs: 500 })
    .run();
  const repository = createInboxRepository(() => opened.db);

  expect(repository.loadDoneWork(["ended", "no-row"])._unsafeUnwrap()).toEqual(
    new Map([["ended", { completedAt: 1_000, workDurationMs: 500 }]]),
  );
  expect(repository.loadDoneWork([])._unsafeUnwrap()).toEqual(new Map());
});

it("一覧の取得・切り替えの窓・終了したチャットを含めない取得では conversation_done_work を読まない", () => {
  addConversation({
    id: "ended",
    kind: "chat",
    stage: "done",
    stageManual: true,
    stageChangedAt: 1_000,
  });
  opened.db
    .insert(conversationDoneWork)
    .values({ conversationId: "ended", completedAt: 1_000, workDurationMs: 500 })
    .run();
  const prepared: string[] = [];
  const counting = new Proxy(opened.sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          prepared.push(sqlText);
          return target.prepare(sqlText);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const repository = createInboxRepository(() => drizzle(counting, { schema }));
  const doneWorkReads = () =>
    prepared.filter((sqlText) => sqlText.includes("conversation_done_work")).length;

  repository.load()._unsafeUnwrap();
  repository.load(undefined, { includeClosedStandaloneChats: false })._unsafeUnwrap();
  repository.loadSwitcher()._unsafeUnwrap();
  expect(doneWorkReads()).toBe(0);

  repository.loadDoneWork(["ended"])._unsafeUnwrap();
  expect(doneWorkReads()).toBe(1);
});

it("会話 1 件と子のスレッドの区分を、一覧の行と同じ判定で返す", () => {
  addConversation({ id: "working", kind: "chat", runState: "working" });
  addConversation({ id: "idle", kind: "chat", runState: "idle" });
  addConversation({ id: "ended", kind: "chat", stage: "done", stageManual: true });
  addConversation({ id: "parent", kind: "chat", runState: "idle" });
  addConversation({
    id: "child",
    kind: "thread",
    parentConversationId: "parent",
    runState: "waiting_answer",
  });
  const repository = createInboxRepository(() => opened.db);
  expect({
    working: repository.loadPlacement!("working")._unsafeUnwrap(),
    idle: repository.loadPlacement!("idle")._unsafeUnwrap(),
    ended: repository.loadPlacement!("ended")._unsafeUnwrap(),
    parent: repository.loadPlacement!("parent")._unsafeUnwrap(),
    missing: repository.loadPlacement!("missing")._unsafeUnwrap(),
  }).toEqual({
    working: { projectId: "p", placement: { section: "working", reason: "working" } },
    idle: { projectId: "p", placement: { section: "instruction", reason: "turn_ended" } },
    ended: { projectId: "p", placement: null },
    parent: { projectId: "p", placement: { section: "decision", reason: "thread" } },
    missing: null,
  });
});

it("区分の判定では、一覧のイベントや作業の準備の表を読まない", () => {
  addConversation({ id: "working", kind: "chat", runState: "working" });
  addEvent("working", 1, "assistant_text", { text: "作業中", parent_tool_use_id: null });
  const prepared: string[] = [];
  const counting = new Proxy(opened.sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          prepared.push(sqlText);
          return target.prepare(sqlText);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const repository = createInboxRepository(() => drizzle(counting, { schema }));

  expect({
    working: repository.loadPlacement!("working")._unsafeUnwrap(),
    missing: repository.loadPlacement!("missing")._unsafeUnwrap(),
  }).toEqual({
    working: { projectId: "p", placement: { section: "working", reason: "working" } },
    missing: null,
  });
  expect(
    prepared.filter((sqlText) =>
      /content_z|conversation_events[\s\S]{0,40}rowid|worktree_preparations|scheduled_tasks/i.test(
        sqlText,
      ),
    ),
  ).toEqual([]);
});
