import { expect, it } from "vite-plus/test";
import { err, ok } from "neverthrow";
import { taskDurations } from "./conversation-progress";
import type {
  ProgressDependencies,
  ProgressEvent,
  ProgressRepositoryPort,
  TaskDurationRequest,
} from "../domain/progress-port";
import type { TimelineEntry } from "../../../../shared/progress/schema";

const startedAt = 1_000;
const completedAt = 3_000;
const workTime = completedAt - startedAt;

function plan(): TimelineEntry[] {
  return [
    {
      at: startedAt,
      toolUseId: "call-1",
      ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
    },
    {
      at: completedAt,
      toolUseId: "call-2",
      ops: [{ op: "update", id: "a", status: "completed" }],
    },
  ];
}

function events(): ProgressEvent[] {
  return [
    {
      seq: 1,
      type: "user_message",
      payload: { origin: "developer", text: "依頼" },
      createdAt: startedAt,
    },
    { seq: 2, type: "turn_end", payload: {}, createdAt: completedAt },
  ];
}

function fakeRepository(failReads: { value: boolean }): ProgressRepositoryPort {
  return {
    findConversation: () => ok(null),
    conversationEvents: () => ok([]),
    readTimelineSnapshot: (read) => {
      if (failReads.value) return err({ code: "internal", message: "読み取りに失敗しました" });
      return ok(
        read({
          timeline: () => ({
            journal: plan(),
            reports: [],
            comments: [],
            recap: null,
          }),
          summaries: () => new Map(),
          plans: (requested) => new Map(requested.map((id) => [id, plan()] as const)),
          events: (requested) => new Map(requested.map((id) => [id, events()] as const)),
        }),
      );
    },
  };
}

const request = (conversationId: string, lastSeq = 2): TaskDurationRequest => ({
  conversationId,
  completedAt,
  lastSeq,
});

it("完了のカードの作業時間は、1 回の要求が上限 200 件を超えてもすべての組の値を返す", () => {
  const deps: ProgressDependencies = { repository: fakeRepository({ value: false }) };
  const requests = Array.from({ length: 201 }, (_, index) => request(`c${index}`));
  const durations = taskDurations(requests, deps);
  expect(durations.size).toBe(201);
  expect([...durations.values()].every((value) => value === workTime)).toBe(true);
});

it("完了のカードの作業時間の読み取りに失敗したときは、覚えた組の値を使い、覚えていない組だけを空にする", () => {
  const failReads = { value: false };
  const deps: ProgressDependencies = { repository: fakeRepository(failReads) };
  expect(taskDurations([request("c0")], deps).get("c0")).toBe(workTime);
  failReads.value = true;
  expect([...taskDurations([request("c0"), request("c1")], deps)]).toEqual([
    ["c0", workTime],
    ["c1", null],
  ]);
});
