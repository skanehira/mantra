import { describe, expect, it } from "vitest";
import { taskBreakdown, type BreakdownRecord } from "./time-breakdown";

let seq = 0;
const record = (
  at: number,
  type: string,
  fields: Partial<BreakdownRecord> = {},
): BreakdownRecord => ({
  seq: ++seq,
  type,
  at,
  toolUseId: null,
  parentToolUseId: null,
  name: null,
  requestId: null,
  agentToolUseId: null,
  backgroundAlive: null,
  ...fields,
});
const call = (at: number, id: string, name: string, parent: string | null = null) =>
  record(at, "tool_use", { toolUseId: id, name, parentToolUseId: parent });
const result = (at: number, id: string, parent: string | null = null) =>
  record(at, "tool_result", { toolUseId: id, parentToolUseId: parent });

describe("タスクの時間の内訳", () => {
  it("番の中の時刻を、質問のツール・サブエージェントの起動・ほかのツールの途中とそれ以外に分け、許可の確認と止まっていた時間を先に数える", () => {
    const records = [
      record(0, "user_message"),
      call(10, "b1", "Bash"),
      result(20, "b1"),
      call(25, "a1", "Agent"),
      record(26, "subagent_started", { toolUseId: null, agentToolUseId: "a1" }),
      call(30, "s1", "Bash", "a1"),
      result(40, "s1", "a1"),
      result(45, "a1"),
      call(45, "q1", "AskUserQuestion"),
      result(50, "q1"),
      call(52, "p1", "Edit"),
      record(55, "permission_request", { requestId: "r1" }),
      record(60, "permission_decision", { requestId: "r1" }),
      result(62, "p1"),
      record(70, "stopped"),
      record(80, "resumed"),
      record(80, "user_message"),
    ];
    expect(taskBreakdown(records, 0, 90)).toEqual({
      think: 10 + 5 + 2 + 8 + 10,
      tool: 10 + 3 + 2,
      agent: 20,
      developer: 5 + 5,
      background: 0,
      stopped: 10,
    });
  });

  it("番の外で、生きているバックグラウンドタスクがあるあいだはバックグラウンドタスク待ちに、無いあいだは開発者待ちに数える", () => {
    const records = [
      record(0, "user_message"),
      record(5, "background_tasks", { backgroundAlive: true }),
      record(10, "turn_end"),
      record(30, "background_tasks", { backgroundAlive: false }),
      record(45, "assistant_text"),
      record(50, "turn_end"),
    ];
    expect(taskBreakdown(records, 0, 60)).toEqual({
      think: 10 + 5,
      tool: 0,
      agent: 0,
      developer: 15 + 10,
      background: 20,
      stopped: 0,
    });
  });

  it("止まる前に答えの無かった許可の確認と質問は、止まった記録で閉じ、再開した後の時間を開発者待ちに数えない", () => {
    const records = [
      record(0, "user_message"),
      record(10, "permission_request", { requestId: "r1" }),
      record(20, "question", { requestId: "q1" }),
      record(30, "stopped"),
      record(40, "resumed"),
      record(40, "user_message"),
    ];
    expect(taskBreakdown(records, 0, 60)).toEqual({
      think: 10 + 20,
      tool: 0,
      agent: 0,
      developer: 20,
      background: 0,
      stopped: 10,
    });
  });
});

describe("内訳の表の規則", () => {
  const parts = (values: Partial<ReturnType<typeof taskBreakdown>>) => ({
    think: 0,
    tool: 0,
    agent: 0,
    developer: 0,
    background: 0,
    stopped: 0,
    ...values,
  });
  const launched = (at: number, fields: Partial<BreakdownRecord>) =>
    record(at, "subagent_started", fields);
  it.each([
    {
      name: "質問に答えの記録が届くと、その後は開発者待ちに数えない",
      records: [
        record(0, "user_message"),
        record(10, "question", { requestId: "q1" }),
        record(20, "answer", { requestId: "q1" }),
      ],
      expected: parts({ think: 20, developer: 10 }),
    },
    {
      name: "番の中で止まった後に再開の記録だけが届くと、止まっていたを終えて番の外に数える",
      records: [record(0, "user_message"), record(10, "stopped"), record(20, "resumed")],
      expected: parts({ think: 10, stopped: 10, developer: 10 }),
    },
    {
      name: "止まった後に指示なしで始まった番は、止まっていたでなく AI の考え中に数える",
      records: [record(0, "user_message"), record(10, "stopped"), record(20, "assistant_text")],
      expected: parts({ think: 20, stopped: 10 }),
    },
    {
      name: "止まった後に再開の記録を挟まず開発者の発言が届くと、止まっていたを終える",
      records: [record(0, "user_message"), record(10, "stopped"), record(20, "user_message")],
      expected: parts({ think: 20, stopped: 10 }),
    },
    {
      name: "質問のツールとサブエージェントの起動が重なる区間は開発者待ちに数える",
      records: [
        record(0, "user_message"),
        call(10, "a1", "Agent"),
        launched(10, { agentToolUseId: "a1" }),
        call(20, "q1", "AskUserQuestion"),
        result(25, "q1"),
        result(28, "a1"),
      ],
      expected: parts({ think: 10 + 2, agent: 10 + 3, developer: 5 }),
    },
    {
      name: "サブエージェントの起動とほかのツールが重なる区間はサブエージェントに数える",
      records: [
        record(0, "user_message"),
        call(10, "a1", "Agent"),
        launched(10, { agentToolUseId: "a1" }),
        call(10, "b1", "Bash"),
        result(20, "b1"),
        result(25, "a1"),
      ],
      expected: parts({ think: 10 + 5, agent: 15 }),
    },
    {
      name: "起動の記録の tool_use_id が指す呼び出しの途中はサブエージェントに数える",
      records: [
        record(0, "user_message"),
        call(10, "s1", "SendMessage"),
        launched(10, { toolUseId: "s1", agentToolUseId: null }),
        result(25, "s1"),
      ],
      expected: parts({ think: 10 + 5, agent: 15 }),
    },
    {
      name: "結果の無いまま番が終わった呼び出しは、次の番の時間をツールにしない",
      records: [
        record(0, "user_message"),
        call(10, "b1", "Bash"),
        record(20, "turn_end"),
        record(25, "user_message"),
      ],
      expected: parts({ think: 10 + 5, tool: 10, developer: 5 }),
    },
  ])("$name", ({ records, expected }) => {
    expect(taskBreakdown(records, 0, 30)).toEqual(expected);
  });
});
