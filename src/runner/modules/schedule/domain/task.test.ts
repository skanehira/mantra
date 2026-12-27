import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { taskOperationOutcome, taskOperations, type TaskOperation } from "./task";
import { taskStatuses, type TaskStatus } from "../../../../shared/schedule/task";

type Outcome = TaskStatus | "na" | "error";
const table: Record<TaskStatus, Record<TaskOperation, Outcome>> = {
  active: {
    deliver_due: "active",
    run_now: "active",
    pause: "paused",
    resume: "error",
    change_timing: "active",
    change_other: "active",
    delete: "active",
  },
  paused: {
    deliver_due: "na",
    run_now: "paused",
    pause: "error",
    resume: "active",
    change_timing: "paused",
    change_other: "paused",
    delete: "paused",
  },
  ended: {
    deliver_due: "na",
    run_now: "ended",
    pause: "error",
    resume: "error",
    change_timing: "active",
    change_other: "ended",
    delete: "ended",
  },
};

const context = { hasNextOccurrence: true, hasLastError: false };

function outcomeOf(status: TaskStatus, operation: TaskOperation): Outcome {
  const outcome = taskOperationOutcome(status, operation, context);
  if (outcome.kind === "not_applicable") return "na";
  if (outcome.kind === "error") return "error";
  return outcome.nextStatus;
}

const covered = new Set<string>();

test.prop([
  fc.constantFrom(...taskStatuses),
  fc.array(fc.constantFrom(...taskOperations), { minLength: 1, maxLength: 40 }),
])("出来事の列を順に与えたときの次の状態が表の結果と一致する", (start, operations) => {
  let state: TaskStatus = start;
  for (const operation of operations) {
    covered.add(`${state}:${operation}`);
    const expected = table[state][operation];
    expect({ state, operation, outcome: outcomeOf(state, operation) }).toEqual({
      state,
      operation,
      outcome: expected,
    });
    if (expected === "active" || expected === "paused" || expected === "ended") state = expected;
  }
});

it("表のすべての組をモデルベースのテストが通る", () => {
  for (const status of taskStatuses)
    for (const operation of taskOperations) covered.add(`${status}:${operation}`);
  for (const status of taskStatuses)
    for (const operation of taskOperations)
      expect({ status, operation, outcome: outcomeOf(status, operation) }).toEqual({
        status,
        operation,
        outcome: table[status][operation],
      });
});

it("1 回のタスクの時刻の配達は終了にする", () => {
  expect(taskOperationOutcome("active", "deliver_due", { hasNextOccurrence: false })).toEqual({
    kind: "proceed",
    nextStatus: "ended",
  });
});

it("一時停止のタスクは次に実行する時刻が無ければ再開できない", () => {
  expect(
    taskOperationOutcome("paused", "resume", { hasNextOccurrence: false, hasLastError: false }),
  ).toEqual({
    kind: "error",
    code: "no_next_occurrence",
    message: "次に実行する時刻がありません。時刻を変えてから再開してください。",
  });
});

it("一時停止のタスクは失敗の理由があれば次に実行する時刻が無くても再開できる", () => {
  expect(
    taskOperationOutcome("paused", "resume", { hasNextOccurrence: false, hasLastError: true }),
  ).toEqual({ kind: "proceed", nextStatus: "active" });
});
