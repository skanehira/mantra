import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { workTimeFromRecords } from "../activity/work-time";
import { partKeys, taskBreakdown, type BreakdownRecord } from "./time-breakdown";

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
  partKeys.reduce((total, key) => total + parts[key]!, 0);

function totalWorkTime(list: readonly BreakdownRecord[]): number {
  const time = workTimeFromRecords(list);
  const lastAt = list.at(-1)!.at;
  return time.workTimeMs + (time.growingSince === null ? 0 : lastAt - time.growingSince);
}

test.prop([records])("4 つの内訳の合計は、タスクの作業時間に等しい", (list) => {
  const start = list[0]!.at;
  const end = list.at(-1)!.at;
  expect(sum(taskBreakdown(list, start, end))).toBe(totalWorkTime(list));
});

test.prop([records])("内訳の合計は、タスクの区間の長さを超えない", (list) => {
  const start = list[0]!.at;
  const end = list.at(-1)!.at;
  expect(sum(taskBreakdown(list, start, end))).toBeLessThanOrEqual(end - start);
});

function outsideTurns(list: readonly BreakdownRecord[]): [number, number][] {
  const spans: [number, number][] = [];
  let inTurn = false;
  let cursor = -Infinity;
  for (const record of list) {
    if (record.parentToolUseId !== null) continue;
    if (record.at > cursor) {
      if (!inTurn && cursor > -Infinity) spans.push([cursor, record.at]);
      cursor = record.at;
    }
    if (record.type === "user_message") inTurn = true;
    else if (record.type === "assistant_text" || record.type === "tool_use") inTurn = true;
    else if (record.type === "turn_end" || record.type === "stopped") inTurn = false;
  }
  return spans;
}

test.prop([records])("番の外の区間に、AI の考え中・ツール・サブエージェントは入らない", (list) => {
  for (const [start, end] of outsideTurns(list)) {
    const parts = taskBreakdown(list, start, end);
    expect({ think: parts.think, tool: parts.tool, agent: parts.agent }).toEqual({
      think: 0,
      tool: 0,
      agent: 0,
    });
    expect(parts.background).toBeLessThanOrEqual(end - start);
  }
});
