import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { taskBreakdown, type BreakdownRecord } from "../stats/time-breakdown";
import { taskWorkTime, workTimeFromRecords, workTimeTotal } from "./work-time";

const ids = ["a", "b", "c"];
const shape: fc.Arbitrary<Omit<BreakdownRecord, "seq" | "at">> = fc
  .record({
    type: fc.constantFrom(
      "user_message",
      "assistant_text",
      "tool_use",
      "tool_result",
      "turn_end",
      "stopped",
      "resumed",
      "permission_request",
      "permission_decision",
      "question",
      "answer",
      "background_tasks",
      "subagent_started",
    ),
    id: fc.constantFrom(...ids),
    parent: fc.option(fc.constantFrom(...ids), { freq: 3 }),
    name: fc.constantFrom("Bash", "Agent", "AskUserQuestion"),
    alive: fc.boolean(),
  })
  .map(({ type, id, parent, name, alive }) => ({
    type,
    toolUseId: type === "tool_use" || type === "tool_result" ? id : null,
    parentToolUseId:
      type === "tool_use" || type === "tool_result" || type === "assistant_text" ? parent : null,
    name: type === "tool_use" ? name : null,
    requestId:
      type.startsWith("permission") || type === "question" || type === "answer" ? id : null,
    agentToolUseId: type === "subagent_started" ? id : null,
    backgroundAlive: type === "background_tasks" ? alive : null,
  }));
const records = fc
  .array(fc.tuple(shape, fc.integer({ min: 0, max: 60 })), { minLength: 1, maxLength: 40 })
  .map((items) => {
    let at = 1_000;
    return items.map(([record, step], index) => {
      at += step;
      return { ...record, seq: index + 1, at };
    });
  });

const sum = (parts: Record<string, number>) =>
  parts.think + parts.tool + parts.agent + parts.background;

function totalWorkTime(list: readonly BreakdownRecord[]): number {
  const time = workTimeFromRecords(list);
  const lastAt = list.at(-1)!.at;
  return time.workTimeMs + (time.growingSince === null ? 0 : lastAt - time.growingSince);
}

test.prop([records])(
  "取り消した発言と restarted の停止が無い記録では、作業時間は AI の考え中・ツール・サブエージェント・バックグラウンドタスク待ちの合計に等しい",
  (list) => {
    const start = list[0]!.at;
    const end = list.at(-1)!.at;
    const parts = taskBreakdown(list, start, end);
    expect(totalWorkTime(list)).toBe(parts.think + parts.tool + parts.agent + parts.background);
  },
);

test.prop([records])("作業時間は、会話を始めてからの経過時間を超えない", (list) => {
  const elapsed = list.at(-1)!.at - list[0]!.at;
  expect(totalWorkTime(list)).toBeLessThanOrEqual(elapsed);
  expect(totalWorkTime(list)).toBeGreaterThanOrEqual(0);
});

test.prop([records, fc.integer({ min: 0, max: 3_000 }), fc.integer({ min: 0, max: 1_000 })])(
  "タスクの時間は、0 以上でタスクの区間の長さ以下",
  (list, offset, length) => {
    const start = list[0]!.at - offset;
    const end = start + length;
    const time = taskWorkTime(list, start, end);
    expect(time.growingSince).toBeNull();
    expect(time.workTimeMs).toBeGreaterThanOrEqual(0);
    expect(time.workTimeMs).toBeLessThanOrEqual(Math.max(0, end - start));
  },
);

test.prop([records, fc.integer({ min: 0, max: 1_000 }), fc.integer({ min: 0, max: 1_000 })])(
  "タスクの時間は、確定分と、growingSince があるときは今の時刻までの増えている区間の時間の合計に等しい",
  (list, offset, after) => {
    const start = list[0]!.at - offset;
    const now = list.at(-1)!.at + after;
    const time = taskWorkTime(list, start, null);
    expect(workTimeTotal(time, now)).toBe(sum(taskBreakdown(list, start, now)));
    expect(workTimeTotal(time, now)).toBeLessThanOrEqual(Math.max(0, now - start));
  },
);
