import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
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
  .array(fc.tuple(shape, fc.integer({ min: -20, max: 100 })), { maxLength: 40 })
  .map((items) => {
    let at = 1_000;
    return items.map(([record, step], index) => {
      at += step;
      return { ...record, seq: index + 1, at };
    });
  });

const sum = (parts: Record<string, number>) =>
  partKeys.reduce((total, key) => total + parts[key]!, 0);

test.prop([records, fc.integer({ min: 900, max: 5_000 }), fc.integer({ min: 0, max: 4_000 })])(
  "6 つの内訳の合計は、タスクにかかった時間に等しい",
  (list, start, length) => {
    expect(sum(taskBreakdown(list, start, start + length))).toBe(length);
  },
);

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
    expect({ think: parts.think, tool: parts.tool, agent: parts.agent, total: sum(parts) }).toEqual(
      { think: 0, tool: 0, agent: 0, total: end - start },
    );
  }
});
