import { describe, expect, it } from "vite-plus/test";
import type { TaskStatus } from "../../shared/progress/schema";
import { changesTaskWorkTime, taskElapsed } from "./timeline-lines";

const minute = 60_000;
const start = 13 * 60 * minute;
const now = start + 40 * minute;

it.each<{
  name: string;
  status: TaskStatus;
  workTimeMs: number | null;
  growingSince: number | null;
  runnerConnected?: boolean;
  expected: string;
}>([
  {
    name: "未着手のタスクは —",
    status: "pending",
    workTimeMs: null,
    growingSince: null,
    expected: "—",
  },
  {
    name: "進行中を経ずに完了したタスクは —",
    status: "completed",
    workTimeMs: null,
    growingSince: null,
    expected: "—",
  },
  {
    name: "完了しているが終わりの時刻が分からないタスクは —",
    status: "completed",
    workTimeMs: null,
    growingSince: null,
    expected: "—",
  },
  {
    name: "進行中のタスクは、確定分に今までの増えている区間を足す",
    status: "in_progress",
    workTimeMs: 10 * minute,
    growingSince: start + 30 * minute,
    expected: "20分",
  },
  {
    name: "停止のタスクも、確定分に今までの増えている区間を足す",
    status: "blocked",
    workTimeMs: 10 * minute,
    growingSince: start + 35 * minute,
    expected: "15分",
  },
  {
    name: "完了のタスクは、確定分だけを出す",
    status: "completed",
    workTimeMs: 25 * minute,
    growingSince: null,
    expected: "25分",
  },
  {
    name: "ランナーとつながっていないあいだは、増えている区間を足さない",
    status: "in_progress",
    workTimeMs: 10 * minute,
    growingSince: start + 30 * minute,
    runnerConnected: false,
    expected: "10分",
  },
  {
    name: "確定分が 0 のタスクは 1分未満",
    status: "in_progress",
    workTimeMs: 0,
    growingSince: null,
    expected: "1分未満",
  },
  {
    name: "今の時刻が増えている区間の始まりより前なら、確定分だけを出す",
    status: "in_progress",
    workTimeMs: 10 * minute,
    growingSince: now + minute,
    expected: "10分",
  },
])("$name", ({ expected, runnerConnected, ...task }) => {
  expect(taskElapsed(task, now, runnerConnected)).toBe(expected);
});

const event = (seq: number, type: string, payload: Record<string, unknown> = {}) => ({
  seq,
  type,
  payload,
  createdAt: seq * 1000,
});
const toolUse = (seq: number, id: string, name = "Bash", parent: string | null = null) =>
  event(seq, "tool_use", { tool_use_id: id, name, parent_tool_use_id: parent });
const toolResult = (seq: number, id: string, parent: string | null = null) =>
  event(seq, "tool_result", { tool_use_id: id, parent_tool_use_id: parent });

describe("進捗の API を読み直す記録", () => {
  it.each([
    { name: "user_message", events: [], incoming: event(2, "user_message") },
    { name: "turn_end", events: [event(1, "user_message")], incoming: event(2, "turn_end") },
    { name: "stopped", events: [event(1, "user_message")], incoming: event(2, "stopped") },
    { name: "resumed", events: [event(1, "user_message")], incoming: event(2, "resumed") },
    { name: "question", events: [event(1, "user_message")], incoming: event(2, "question") },
    { name: "answer", events: [event(1, "user_message")], incoming: event(2, "answer") },
    {
      name: "permission_request",
      events: [event(1, "user_message")],
      incoming: event(2, "permission_request"),
    },
    {
      name: "permission_decision",
      events: [event(1, "user_message")],
      incoming: event(2, "permission_decision"),
    },
    {
      name: "background_tasks",
      events: [event(1, "turn_end")],
      incoming: event(2, "background_tasks"),
    },
    { name: "retracted", events: [event(1, "user_message")], incoming: event(2, "retracted") },
    {
      name: "番の外で届いた assistant_text",
      events: [event(1, "user_message"), event(2, "turn_end")],
      incoming: event(3, "assistant_text", { parent_tool_use_id: null }),
    },
    {
      name: "番の外で届いた tool_use",
      events: [event(1, "user_message"), event(2, "turn_end")],
      incoming: toolUse(3, "b1"),
    },
    {
      name: "質問のツールの呼び出し",
      events: [event(1, "user_message")],
      incoming: toolUse(2, "q1", "AskUserQuestion"),
    },
    {
      name: "質問のツールの結果",
      events: [event(1, "user_message"), toolUse(2, "q1", "AskUserQuestion")],
      incoming: toolResult(3, "q1"),
    },
    {
      name: "質問の待ちの途中で開いたときの、答えのあとの最初の親の無い結果",
      events: [event(1, "user_message"), event(2, "answer", { request_id: "q1" })],
      incoming: toolResult(3, "q1"),
    },
  ])("$name が届くと読み直す", ({ events, incoming }) => {
    expect(changesTaskWorkTime(events, incoming)).toBe(true);
  });

  it.each([
    {
      name: "番の中の普通のツールの呼び出し",
      events: [event(1, "user_message")],
      incoming: toolUse(2, "b1"),
    },
    {
      name: "番の中の普通のツールの結果",
      events: [event(1, "user_message"), toolUse(2, "b1")],
      incoming: toolResult(3, "b1"),
    },
    {
      name: "サブエージェントの中のツールの呼び出し",
      events: [event(1, "user_message")],
      incoming: toolUse(2, "b1", "Bash", "agent-1"),
    },
    {
      name: "サブエージェントの中の結果",
      events: [event(1, "user_message"), toolUse(2, "q1", "AskUserQuestion")],
      incoming: toolResult(3, "q1", "agent-1"),
    },
  ])("$name が届いても読み直さない", ({ events, incoming }) => {
    expect(changesTaskWorkTime(events, incoming)).toBe(false);
  });
});
