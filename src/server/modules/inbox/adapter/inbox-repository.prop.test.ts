import { fc, test } from "@fast-check/vitest";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import {
  conversationEvents,
  conversationMergeApprovals,
  conversationPrMerges,
  conversationPullRequests,
  conversations,
  projects,
} from "../../../../shared/db/schema";
import { eventSchema, runStateSchema, stopReasonSchema } from "../../../../shared/events";
import { reasonSchema } from "../../../../shared/inbox/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import type { InboxConversation, InboxProject } from "../domain/ports";
import { closedConversation } from "../domain/conversation";
import { notificationBasis } from "../domain/notification-basis";
import { projectRelations } from "../domain/project-relations";
import { evaluateConversation, refreshRow } from "../usecase/refresh-row";
import { createInboxRepository } from "./inbox-repository";

let home: string;
let opened: OpenedDatabase;
beforeAll(() => {
  home = createTempHome();
  opened = openMigratedDatabase(home);
  opened.db
    .insert(projects)
    .values([
      { workspaceId: "w", id: "p", name: "project-p", path: "/p", defaultBranch: "main" },
      { workspaceId: "w", id: "p2", name: "project-p2", path: "/p2", defaultBranch: "main" },
    ])
    .run();
});
afterAll(() => {
  opened?.close();
  if (home) removeTempHome(home);
});

const eventTypes = [
  ...eventSchema.options.map((option) => option.shape.type.value),
  "error",
  "unknown",
];
const payload = fc.record(
  {
    reason: fc.constantFrom(...stopReasonSchema.options),
    parent_tool_use_id: fc.constantFrom(null, "t"),
    origin: fc.constantFrom("developer", "flow", "answer_text"),
    name: fc.constantFrom("Bash", "Read"),
    input: fc.constant({ command: "vp test" }),
    tool_name: fc.constantFrom("Bash", "Edit"),
    text: fc.string({ minLength: 1, maxLength: 3 }),
    detail: fc.string({ maxLength: 3 }),
  },
  { requiredKeys: [], noNullPrototype: true },
);
const stored = fc
  .array(fc.record({ type: fc.constantFrom(...eventTypes), payload }), { maxLength: 25 })
  .chain((events) =>
    fc.record({
      events: fc.constant(events),
      lastReadSeq: fc.nat(events.length),
      runState: fc.constantFrom(...runStateSchema.options),
    }),
  );

test.prop([stored], { numRuns: 300 })(
  "一覧の行と通知の根拠は、会話のイベントをすべて読んだときと同じになる",
  ({ events, lastReadSeq, runState }) => {
    const id = "c";
    opened.db.delete(conversations).where(eq(conversations.id, id)).run();
    opened.db
      .insert(conversations)
      .values({
        id,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState,
        lastSeq: events.length,
        lastReadSeq,
        lastActivityAt: 1,
      })
      .run();
    events.forEach((event, index) =>
      opened.db
        .insert(conversationEvents)
        .values({ conversationId: id, seq: index + 1, ...event, createdAt: 10 + index })
        .run(),
    );
    const repository = createInboxRepository(() => opened.db);
    const deps = { repository, resetTime: () => "12:34" };
    const project = repository.load()._unsafeUnwrap().projects[0]!;
    const loaded = project.conversations[0]!;
    const full: InboxConversation = {
      ...loaded,
      events: opened.db
        .select()
        .from(conversationEvents)
        .where(eq(conversationEvents.conversationId, id))
        .orderBy(asc(conversationEvents.seq))
        .all(),
    };
    const readings = (conversation: InboxConversation) => {
      const within: InboxProject = { ...project, conversations: [conversation] };
      const row = refreshRow(projectRelations(within), conversation, deps);
      return {
        row,
        bases:
          row &&
          reasonSchema.options.map((reason) =>
            notificationBasis({ ...row, reason, section: "decision" }, conversation),
          ),
      };
    };
    expect(readings(loaded)).toEqual(readings(full));
  },
);

const inboxStageOptions = [
  null,
  "reply",
  "design",
  "implement",
  "merge_approval",
  "pending",
  "withdrawn",
  "done",
  "design_completed",
] as const;
const prStateOptions = [null, "open", "merged", "closed", "not_found"] as const;
const prMergeStateOptions = [
  null,
  "creating",
  "waiting_ci",
  "fixing",
  "merging",
  "waiting_human",
] as const;
const eventReadingScenario = fc.record({
  kind: fc.constantFrom("chat", "thread"),
  stage: fc.constantFrom(...inboxStageOptions),
  stageManual: fc.boolean(),
  closedAt: fc.constantFrom(null, 50),
  parentEnded: fc.boolean(),
  prStates: fc.array(fc.constantFrom(...prStateOptions), { maxLength: 2 }),
  mergingStartedAt: fc.constantFrom(null, 100),
  prMergeState: fc.constantFrom(...prMergeStateOptions),
});

test.prop([eventReadingScenario], { numRuns: 300 })(
  "一覧のイベントを読む会話はチャットの closed と一致し、スレッドと終了してマージ中の例外の会話はイベントを読む",
  (scenario) => {
    opened.db.delete(conversations).where(eq(conversations.projectId, "p2")).run();
    const addConversation = (values: Partial<typeof conversations.$inferInsert>) =>
      opened.db
        .insert(conversations)
        .values({
          projectId: "p2",
          cwd: "/p",
          runState: "idle",
          lastSeq: 1,
          lastReadSeq: 0,
          lastActivityAt: 100,
          stageChangedAt: 10,
          ...values,
        } as typeof conversations.$inferInsert)
        .run();
    const addSentinelEvent = (conversationId: string) =>
      opened.db
        .insert(conversationEvents)
        .values({
          conversationId,
          seq: 1,
          type: "assistant_text",
          payload: { text: "応答", parent_tool_use_id: null },
          createdAt: 100,
        })
        .run();
    const addMergeRows = (conversationId: string) => {
      opened.db
        .insert(conversationMergeApprovals)
        .values({
          conversationId,
          worktreeId: "w1",
          branch: "b",
          commit: "c",
          issues: [],
          createdAt: 1,
          mergingStartedAt: scenario.mergingStartedAt,
        })
        .run();
      if (scenario.prMergeState !== null)
        opened.db
          .insert(conversationPrMerges)
          .values({
            conversationId,
            url: null,
            number: null,
            state: scenario.prMergeState,
            createdAt: 1,
          })
          .run();
    };
    const targetId = "target";
    if (scenario.kind === "chat") {
      addConversation({
        id: targetId,
        kind: "chat",
        stage: scenario.stage,
        stageManual: scenario.stageManual,
        closedAt: scenario.closedAt,
      });
      scenario.prStates.forEach((state, index) =>
        opened.db
          .insert(conversationPullRequests)
          .values({
            conversationId: targetId,
            url: `https://example.com/pr/${index + 1}`,
            source: "reported",
            number: index + 1,
            state,
            createdAt: 1,
          })
          .run(),
      );
      addMergeRows(targetId);
      addSentinelEvent(targetId);
    } else {
      addConversation({
        id: "parent",
        kind: "chat",
        stage: scenario.parentEnded ? "done" : "reply",
        stageManual: scenario.parentEnded,
      });
      addSentinelEvent("parent");
      addConversation({
        id: targetId,
        kind: "thread",
        parentConversationId: "parent",
        stage: scenario.stage,
        stageManual: scenario.stageManual,
        closedAt: scenario.closedAt,
      });
      addMergeRows(targetId);
      addSentinelEvent(targetId);
    }
    const repository = createInboxRepository(() => opened.db);
    const deps = { repository, resetTime: () => "12:34" };
    const snapshot = repository.load()._unsafeUnwrap();
    const project = snapshot.projects.find((entry) => entry.id === "p2")!;
    const loaded = project.conversations.find((entry) => entry.id === targetId)!;
    const full: InboxConversation = {
      ...loaded,
      events: opened.db
        .select()
        .from(conversationEvents)
        .where(eq(conversationEvents.conversationId, targetId))
        .orderBy(asc(conversationEvents.seq))
        .all(),
    };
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
    if (scenario.kind === "chat") {
      const closed = closedConversation(loaded);
      expect(loaded.events.length === 0).toBe(closed);
      if (loaded.ended === true && !closed) expect(readings(loaded)).toEqual(readings(full));
    } else {
      expect(loaded.events.length).toBeGreaterThan(0);
    }
  },
);
