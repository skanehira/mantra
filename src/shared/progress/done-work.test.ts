import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  conversationDoneWork,
  conversationEvents,
  conversationPullRequests,
  conversations,
  projects,
  timelineEntries,
} from "../db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../db/test-helpers";
import { backfillDoneWork, doneWorkDuration, recordDoneWork } from "./done-work";
import { readTimelinePlans } from "./sqlite-timeline";
import { replayTaskSpans, sumLeafTaskDurations } from "./timeline-replay";
import { normalizedRecords } from "../activity/work-time";

let home: string;
let database: OpenedDatabase;

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db
    .insert(projects)
    .values({ workspaceId: "w", id: "p", name: "shop-api", path: "/p", defaultBranch: "main" })
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function addConversation(
  id: string,
  values: Partial<typeof conversations.$inferInsert> = {},
): void {
  database.db
    .insert(conversations)
    .values({
      id,
      projectId: "p",
      kind: "chat",
      cwd: "/p",
      runState: "idle",
      stage: "done",
      stageManual: true,
      stageChangedAt: 10_000,
      ...values,
    })
    .run();
}

function addTask(
  conversationId: string,
  phase: number,
  seq: number,
  at: number,
  ops: unknown[],
): void {
  database.db
    .insert(timelineEntries)
    .values({
      conversationId,
      phase,
      seq,
      at,
      toolUseId: `call-${seq}`,
      ops,
    })
    .run();
}

function addEvent(
  conversationId: string,
  seq: number,
  type: string,
  payload: unknown,
  createdAt: number,
): void {
  database.db
    .insert(conversationEvents)
    .values({ conversationId, seq, type, payload, createdAt })
    .run();
}

function addPullRequest(
  conversationId: string,
  url: string,
  state: "open" | "merged" | "closed" | "not_found" | null,
): void {
  database.db
    .insert(conversationPullRequests)
    .values({
      conversationId,
      url,
      source: "reported",
      number: 1,
      state,
      createdAt: 1,
    })
    .run();
}

function doneWorkRows() {
  return database.db
    .select()
    .from(conversationDoneWork)
    .orderBy(asc(conversationDoneWork.conversationId))
    .all();
}

function seedTimedConversation(id: string, completedAt: number): void {
  addConversation(id, { stageChangedAt: completedAt });
  addTask(id, 1, 1, 1_000, [{ op: "add", id: "a", title: "調べる", status: "in_progress" }]);
  addTask(id, 1, 2, 5_000, [{ op: "update", id: "a", status: "completed" }]);
  addEvent(id, 1, "user_message", { origin: "developer", text: "依頼" }, 1_000);
  addEvent(id, 2, "question", { request_id: "q1", questions: [] }, 2_000);
  addEvent(id, 3, "answer", { request_id: "q1", answers: {}, as_message: false }, 3_000);
  addEvent(id, 4, "turn_end", { subtype: "success" }, 5_000);
}

it("会話の記録と計画から求めた作業にかかった時間は、全件を読んだときと同じになる", () => {
  seedTimedConversation("c1", 10_000);
  const expected = sumLeafTaskDurations(
    replayTaskSpans(readTimelinePlans(database.sqlite, ["c1"]).get("c1") ?? []),
    10_000,
    normalizedRecords(
      database.db
        .select()
        .from(conversationEvents)
        .where(eq(conversationEvents.conversationId, "c1"))
        .orderBy(asc(conversationEvents.seq))
        .all()
        .map(({ seq, type, payload, createdAt }) => ({ seq, type, payload, createdAt })),
    ),
  );

  expect(doneWorkDuration(database.sqlite, "c1", 10_000)).toBe(expected);
  expect(expected).toBe(3_000);
});

it("時間の分かるタスクが無い会話の作業にかかった時間は空になる", () => {
  addConversation("no-tasks", { stageChangedAt: 10_000 });
  addEvent("no-tasks", 1, "user_message", { origin: "developer", text: "依頼" }, 1_000);
  addConversation("parent-only", { stageChangedAt: 10_000 });
  addTask("parent-only", 1, 1, 1_000, [
    { op: "add", id: "parent", title: "親", status: "in_progress" },
    { op: "add", id: "child", parent: "parent", title: "子", status: "pending" },
  ]);

  expect(doneWorkDuration(database.sqlite, "no-tasks", 10_000)).toBeNull();
  expect(doneWorkDuration(database.sqlite, "parent-only", 10_000)).toBeNull();
});

it("終了したチャットの値を保存し、同じ完了の時刻の行は書き換えない", () => {
  seedTimedConversation("c1", 10_000);

  expect(recordDoneWork(database.sqlite, "c1")).toBe(true);
  expect(doneWorkRows()).toEqual([
    { conversationId: "c1", completedAt: 10_000, workDurationMs: 3_000 },
  ]);

  addEvent("c1", 5, "user_message", { origin: "developer", text: "後片付け" }, 6_000);
  expect(recordDoneWork(database.sqlite, "c1")).toBe(false);
  expect(doneWorkRows()).toEqual([
    { conversationId: "c1", completedAt: 10_000, workDurationMs: 3_000 },
  ]);
});

it("終了し直して完了の時刻が変わったら、新しい完了の時刻と値で上書きする", () => {
  seedTimedConversation("c1", 10_000);
  recordDoneWork(database.sqlite, "c1");
  addTask("c1", 1, 3, 8_000, [{ op: "update", id: "a", status: "in_progress" }]);
  addEvent("c1", 5, "user_message", { origin: "developer", text: "続き" }, 8_000);
  addEvent("c1", 6, "turn_end", { subtype: "success" }, 12_000);
  database.db
    .update(conversations)
    .set({ stageChangedAt: 20_000 })
    .where(eq(conversations.id, "c1"))
    .run();

  expect(recordDoneWork(database.sqlite, "c1")).toBe(true);
  expect(doneWorkRows()).toEqual([
    { conversationId: "c1", completedAt: 20_000, workDurationMs: 7_000 },
  ]);
});

it("終了していない会話・完了の時刻が空の会話・スレッド・数える PR が残る会話は保存しない", () => {
  addConversation("open", { stage: "implement", stageManual: false, stageChangedAt: 1 });
  addConversation("no-time", { stageChangedAt: null });
  addConversation("thread", { kind: "thread", stage: null, stageManual: false, stageChangedAt: 1 });
  addConversation("with-open-pr", { stage: "done", stageManual: false, stageChangedAt: 1 });
  addPullRequest("with-open-pr", "https://github.com/o/r/pull/1", "open");
  addConversation("with-merged-pr", { stage: "done", stageManual: false, stageChangedAt: 1 });
  addPullRequest("with-merged-pr", "https://github.com/o/r/pull/2", "merged");

  expect(recordDoneWork(database.sqlite, "open")).toBe(false);
  expect(recordDoneWork(database.sqlite, "no-time")).toBe(false);
  expect(recordDoneWork(database.sqlite, "thread")).toBe(false);
  expect(recordDoneWork(database.sqlite, "with-open-pr")).toBe(false);
  expect(recordDoneWork(database.sqlite, "with-merged-pr")).toBe(true);
  expect(doneWorkRows()).toEqual([
    { conversationId: "with-merged-pr", completedAt: 1, workDurationMs: null },
  ]);
});

it("記録の payload を読めないときは例外になり、値を保存しない", () => {
  addConversation("broken", { stageChangedAt: 10_000 });
  database.sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("broken", 1, "user_message", "{invalid", 1_000);

  expect(() => doneWorkDuration(database.sqlite, "broken", 10_000)).toThrow();
  expect(() => recordDoneWork(database.sqlite, "broken")).toThrow();
  expect(doneWorkRows()).toEqual([]);
});

it("移行は行が無いか完了の時刻が一致しない終了したチャットだけを保存し、何度実行しても同じ結果になる", () => {
  addConversation("missing");
  seedTimedConversation("stale", 10_000);
  database.db
    .insert(conversationDoneWork)
    .values({ conversationId: "stale", completedAt: 5_000, workDurationMs: 1 })
    .run();
  addConversation("current", { stageChangedAt: 20_000 });
  database.db
    .insert(conversationDoneWork)
    .values({ conversationId: "current", completedAt: 20_000, workDurationMs: 42 })
    .run();
  addConversation("withdrawn", {
    stage: "withdrawn",
    stageManual: true,
    stageChangedAt: 30_000,
  });
  addConversation("removed-project", { projectId: "gone", stageChangedAt: 40_000 });
  addConversation("open", { stage: "reply", stageManual: false, stageChangedAt: 50_000 });
  addConversation("thread", {
    kind: "thread",
    stage: null,
    stageManual: false,
    stageChangedAt: 50_000,
  });
  addConversation("no-time", { stageChangedAt: null });

  expect(backfillDoneWork(database.sqlite)).toEqual({ saved: 4 });
  const first = doneWorkRows();
  expect(first).toEqual([
    { conversationId: "current", completedAt: 20_000, workDurationMs: 42 },
    { conversationId: "missing", completedAt: 10_000, workDurationMs: null },
    { conversationId: "removed-project", completedAt: 40_000, workDurationMs: null },
    { conversationId: "stale", completedAt: 10_000, workDurationMs: 3_000 },
    { conversationId: "withdrawn", completedAt: 30_000, workDurationMs: null },
  ]);

  expect(backfillDoneWork(database.sqlite)).toEqual({ saved: 0 });
  expect(doneWorkRows()).toEqual(first);
});
