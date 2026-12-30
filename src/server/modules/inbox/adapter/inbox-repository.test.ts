import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import {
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
