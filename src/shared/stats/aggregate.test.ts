import { describe, expect, it } from "vite-plus/test";
import { parseTimelineOps } from "../progress/timeline-replay";
import type { TimelineEntry } from "../progress/schema";
import {
  aggregateConversation,
  callText,
  type StatsConversationInput,
  type StatsRecord,
} from "./aggregate";
import type { TokenUsage } from "./token-assignment";

const day = 86_400_000;
const base = 100 * day;
const at = (offset: number) => base + offset;
const aggregatedAt = base + 100_000;

function plan(seq: number, time: number, ops: unknown[], phase = 1): TimelineEntry {
  return { at: time, toolUseId: `plan-${seq}`, phase, seq, ops: parseTimelineOps(ops) };
}
function conversation(over: Partial<StatsConversationInput> = {}): StatsConversationInput {
  const journal = over.journal ?? [];
  return {
    id: "c1",
    agent: "claude",
    planCalls: new Map(
      journal.filter((entry) => entry.phase === 1).map((entry) => [entry.toolUseId, entry.seq!]),
    ),
    classified: new Map(),
    subagentUsage: new Map(),
    records: [],
    ...over,
    journal,
  };
}
const run = (over: Partial<StatsConversationInput> = {}, atTime = aggregatedAt) =>
  aggregateConversation(conversation(over), atTime);
let seq = 1000;
const record = (time: number, type: string, fields: Partial<StatsRecord> = {}): StatsRecord => ({
  seq: ++seq,
  type,
  at: time,
  toolUseId: null,
  parentToolUseId: null,
  name: null,
  requestId: null,
  agentToolUseId: null,
  backgroundAlive: null,
  usage: null,
  ...fields,
});
const usage = (input: number, output = 0, cacheCreation = 0, cacheRead = 0): TokenUsage => ({
  input,
  output,
  cacheCreation,
  cacheRead,
});

describe("タスクの行", () => {
  it("AI が付けた分類のタスクはその分類に、付いていないタスクは題名が同じ振り分けの分類に、振り分ける前は分類待ちの行にする", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [
          { op: "add", id: "a", title: "読む", category: "read", status: "in_progress" },
          { op: "add", id: "b", title: "試す", status: "in_progress" },
          { op: "add", id: "c", title: "まだ", status: "in_progress" },
          { op: "add", id: "d", title: "新しい題", status: "in_progress" },
        ]),
        plan(
          2,
          at(1000),
          ["a", "b", "c", "d"].map((id) => ({ op: "update", id, status: "completed" })),
        ),
      ],
      classified: new Map([
        ["a", { title: "読む", category: "test" }],
        ["b", { title: "試す", category: "test" }],
        ["d", { title: "古い題", category: "test" }],
      ]),
    });
    expect(tasks.map(({ taskId, category }) => [taskId, category])).toEqual([
      ["a", "read"],
      ["b", "test"],
      ["c", "pending"],
      ["d", "pending"],
    ]);
  });

  it("振り分けに失敗した行 (分類が空) しかないタスクは分類待ちの行にする", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", title: "読む", status: "in_progress" }]),
        plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      classified: new Map([["a", { title: "読む", category: null }]]),
    });
    expect(tasks.map(({ category }) => category)).toEqual(["pending"]);
  });

  it("対象外の分類のタスクは行にしない", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [
          { op: "add", id: "commit", category: "excluded", status: "in_progress" },
          { op: "add", id: "pr", category: "excluded" },
          { op: "add", id: "code", category: "implement", status: "in_progress" },
        ]),
        plan(
          2,
          at(500),
          ["commit", "pr", "code"].map((id) => ({ op: "update", id, status: "completed" })),
        ),
      ],
    });
    expect(tasks.map(({ taskId, category }) => [taskId, category])).toEqual([
      ["code", "implement"],
    ]);
  });

  it("進行中を経ずに完了したタスクは startedAt と durationMs を空にし、トークンと内訳を 0 にした行にする", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", title: "読む", category: "read" }]),
        plan(2, at(500), [{ op: "update", id: "a", status: "completed" }]),
      ],
    });
    expect(tasks).toEqual([
      {
        conversationId: "c1",
        taskId: "a",
        category: "read",
        title: "読む",
        seq: null,
        startedAt: null,
        endedAt: at(500),
        durationMs: null,
        tokens: 0,
        parts: { think: 0, tool: 0, agent: 0, background: 0 },
        calls: [],
      },
    ]);
  });

  it("タスクの区間がすべて開発者待ちと止まっていた時間のときは、時間と内訳を 0 とする", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
        plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        record(at(0), "user_message"),
        record(at(0), "question", { requestId: "q1" }),
        record(at(1000), "answer", { requestId: "q1" }),
      ],
    });
    expect(tasks[0]).toMatchObject({
      durationMs: 0,
      parts: { think: 0, tool: 0, agent: 0, background: 0 },
    });
  });

  it("子のあるタスクと完了していないタスクは行にしない", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [
          { op: "add", id: "group", category: "design" },
          { op: "add", id: "child", parent: "group", category: "test", status: "in_progress" },
          { op: "add", id: "open", category: "review", status: "in_progress" },
        ]),
        plan(2, at(1000), [{ op: "update", id: "child", status: "completed" }]),
      ],
    });
    expect(tasks.map(({ taskId, category }) => [taskId, category])).toEqual([["child", "test"]]);
  });

  it("分岐した会話では、分岐の後にその会話で進行中にして完了にしたタスクだけを行にし、起動時に写した自分の操作も行にする", () => {
    const inherited = (n: number, ops: unknown[]) => ({
      ...plan(n, at(n * 100), ops, 0),
      toolUseId: `parent-${n}`,
    });
    const journal = [
      inherited(0, [
        { op: "add", id: "both", category: "read", status: "in_progress" },
        { op: "add", id: "start", category: "read", status: "in_progress" },
      ]),
      inherited(1, [{ op: "update", id: "both", status: "completed" }]),
      plan(5, at(300), [{ op: "add", id: "copied", category: "read", status: "in_progress" }], 0),
      plan(6, at(900), [{ op: "update", id: "copied", status: "completed" }], 0),
      plan(2, at(200), [
        { op: "update", id: "start", status: "completed" },
        { op: "add", id: "own", category: "read", status: "in_progress" },
      ]),
      plan(3, at(700), [{ op: "update", id: "own", status: "completed" }]),
    ];
    const { tasks } = run({
      journal,
      planCalls: new Map(["plan-5", "plan-6", "plan-2", "plan-3"].map((id, index) => [id, index])),
      records: [record(at(150), "user_message"), record(at(1000), "turn_end")],
    });
    expect(tasks.map(({ taskId, durationMs }) => [taskId, durationMs])).toEqual([
      ["copied", 600],
      ["own", 500],
    ]);
  });

  it("タスクの行には題名・記録番号・始まりと終わり・時間・内訳・トークンと、時間の長い呼び出しを 10 件まで保存する", () => {
    const ids = Array.from({ length: 12 }, (_, index) => index);
    const calls = ids.flatMap((index) => [
      record(at(100 + index * 200), "tool_use", {
        toolUseId: `b${index}`,
        name: "Bash",
        input: { command: `cmd ${index}` },
      }),
      record(at(100 + index * 200 + 10 * (index + 1)), "tool_result", {
        toolUseId: `b${index}`,
      }),
    ]);
    const { tasks } = run({
      journal: [
        plan(1, at(0), [
          { op: "add", id: "a", title: "読む", category: "read", status: "in_progress" },
        ]),
        plan(2, at(10_000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        { ...record(at(0), "user_message"), seq: 999 },
        ...calls,
        record(at(10_000), "turn_end", { usage: usage(5) }),
      ],
    });
    const row = tasks[0]!;
    const callSeq = (index: number) => calls[index * 2]!.seq;
    expect({
      taskId: row.taskId,
      title: row.title,
      seq: row.seq,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      durationMs: row.durationMs,
      tokens: row.tokens,
      parts: row.parts,
      calls: row.calls,
    }).toEqual({
      taskId: "a",
      title: "読む",
      seq: 1,
      startedAt: at(0),
      endedAt: at(10_000),
      durationMs: 10_000,
      tokens: 5,
      parts: {
        think: 10_000 - 780,
        tool: 780,
        agent: 0,
        background: 0,
      },
      calls: ids
        .toReversed()
        .slice(0, 10)
        .map((index) => ({
          seq: callSeq(index),
          tool: "Bash",
          text: `cmd ${index}`,
          count: 1,
          durationMs: 10 * (index + 1),
          endedAt: at(100 + index * 200 + 10 * (index + 1)),
        })),
    });
  });

  it("同じ長さの呼び出しは終わりの時刻が新しい順に並べる", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
        plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        record(at(0), "user_message"),
        record(at(100), "tool_use", { toolUseId: "b1", name: "Bash", input: { command: "old" } }),
        record(at(300), "tool_result", { toolUseId: "b1" }),
        record(at(400), "tool_use", { toolUseId: "b2", name: "Bash", input: { command: "new" } }),
        record(at(600), "tool_result", { toolUseId: "b2" }),
      ],
    });
    expect(
      tasks[0]!.calls.map(({ text, durationMs, endedAt }) => [text, durationMs, endedAt]),
    ).toEqual([
      ["new", 200, at(600)],
      ["old", 200, at(300)],
    ]);
  });

  it("1 回の応答で続けて呼んだ呼び出しは、タスクの行の呼び出し 1 件にまとめ、件数を返す", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
        plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        record(at(0), "user_message"),
        record(at(10), "tool_use", { toolUseId: "r1", name: "Read", input: { file_path: "a.ts" } }),
        record(at(10), "tool_use", { toolUseId: "r3", name: "Bash", input: { command: "ls" } }),
        record(at(15), "tool_result", { toolUseId: "r1" }),
        record(at(40), "tool_result", { toolUseId: "r3" }),
        record(at(50), "tool_use", { toolUseId: "r4", name: "Bash", input: { command: "pwd" } }),
        record(at(55), "tool_result", { toolUseId: "r4" }),
      ],
    });
    expect(
      tasks[0]!.calls.map(({ tool, text, count, durationMs }) => ({
        tool,
        text,
        count,
        durationMs,
      })),
    ).toEqual([
      { tool: "Read", text: "a.ts ほか 1 件", count: 2, durationMs: 30 },
      { tool: "Bash", text: "pwd", count: 1, durationMs: 5 },
    ]);
  });

  it("時間の長い呼び出しには、タスクの区間の呼び出しだけを出し、結果の無いまま番が終わった呼び出しは番の終わりまでの時間で出す", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
        plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        record(at(-500), "user_message"),
        record(at(-400), "tool_use", { toolUseId: "b0", name: "Bash", input: { command: "前" } }),
        record(at(-300), "tool_result", { toolUseId: "b0" }),
        record(at(100), "tool_use", { toolUseId: "b1", name: "Bash", input: { command: "中" } }),
        record(at(600), "turn_end"),
        record(at(700), "user_message"),
        record(at(800), "tool_use", { toolUseId: "b2", name: "Bash", input: { command: "後" } }),
      ],
    });
    expect(tasks[0]!.calls.map(({ text, durationMs }) => ({ text, durationMs }))).toEqual([
      { text: "中", durationMs: 500 },
    ]);
  });
});

describe("サブエージェントの回の行", () => {
  it("対象外のタスクの中の回と終わりの時刻が決まらない回は行にせず、終わりの記録の無い前景の回は起動したツールの結果で終える", () => {
    const started = (time: number, task: string, launcher: string, background: boolean) =>
      record(at(time), "subagent_started", {
        taskId: task,
        agentToolUseId: launcher,
        background,
        description: `回 ${task}`,
        subagentType: null,
      });
    const { rounds } = run({
      journal: [
        plan(1, at(0), [
          { op: "add", id: "parent" },
          {
            op: "add",
            id: "commit",
            parent: "parent",
            category: "excluded",
            status: "in_progress",
          },
        ]),
        plan(2, at(500), [{ op: "update", id: "commit", status: "completed" }]),
      ],
      records: [
        started(100, "inside-excluded", "x1", false),
        record(at(300), "tool_result", { toolUseId: "x1" }),
        started(1000, "foreground", "f1", false),
        record(at(6000), "tool_result", { toolUseId: "f1" }),
        started(2000, "background", "b1", true),
        record(at(7000), "tool_result", { toolUseId: "b1" }),
        started(8000, "no-end", "n1", true),
      ],
    });
    expect(
      rounds.map(({ startSeq, description, startedAt, endedAt, durationMs, subagentType }) => ({
        startSeq,
        description,
        startedAt,
        endedAt,
        durationMs,
        subagentType,
      })),
    ).toEqual([
      {
        startSeq: expect.any(Number),
        description: "回 foreground",
        startedAt: at(1000),
        endedAt: at(6000),
        durationMs: 5000,
        subagentType: "",
      },
    ]);
  });

  it("起動の後に始まる対象外のタスクがあっても、その前に起動した回は行にする", () => {
    const { rounds } = run({
      journal: [
        plan(1, at(1000), [
          { op: "add", id: "commit", category: "excluded", status: "in_progress" },
        ]),
        plan(2, at(2000), [{ op: "update", id: "commit", status: "completed" }]),
      ],
      records: [
        record(at(100), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          subagentType: "review-impl",
          background: false,
        }),
        record(at(500), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
      ],
    });
    expect(
      rounds.map(({ subagentType, description, startedAt, endedAt }) => ({
        subagentType,
        description,
        startedAt,
        endedAt,
      })),
    ).toEqual([
      { subagentType: "review-impl", description: "", startedAt: at(100), endedAt: at(500) },
    ]);
  });

  it("Codex の会話の回と起動の記録の agent_tool_use_id が空の回は、中の記録が無い回として時間・トークン・内訳・呼び出しを空にする", () => {
    const started = (time: number, task: string, launcher: string | null) =>
      record(at(time), "subagent_started", {
        taskId: task,
        agentToolUseId: launcher,
        background: false,
        description: `回 ${task}`,
        subagentType: "review-impl",
      });
    const ended = (time: number, task: string, launcher: string | null) =>
      record(at(time), "subagent_ended", {
        taskId: task,
        agentToolUseId: launcher,
        usage: usage(10),
      });
    const claude = run({
      records: [
        started(100, "t1", null),
        ended(200, "t1", null),
        started(300, "t2", "a2"),
        ended(400, "t2", "a2"),
      ],
    });
    const codex = run({
      agent: "codex",
      records: [
        started(100, "t1", "a1"),
        ended(200, "t1", "a1"),
        record(at(150), "tool_use", {
          toolUseId: "inner",
          parentToolUseId: "a1",
          name: "Bash",
          input: { command: "x" },
        }),
      ],
    });
    const summary = (rounds: typeof claude.rounds) =>
      rounds.map(({ startSeq, description, durationMs, tokens, parts, calls, noRecord }) => ({
        startSeq,
        description,
        durationMs,
        tokens,
        parts,
        calls,
        noRecord,
      }));
    expect({ claude: summary(claude.rounds), codex: summary(codex.rounds) }).toEqual({
      claude: [
        {
          startSeq: expect.any(Number),
          description: "回 t1",
          durationMs: null,
          tokens: null,
          parts: null,
          calls: null,
          noRecord: true,
        },
        {
          startSeq: expect.any(Number),
          description: "回 t2",
          durationMs: 100,
          tokens: 10,
          parts: { think: 100, tool: 0 },
          calls: [],
          noRecord: false,
        },
      ],
      codex: [
        {
          startSeq: expect.any(Number),
          description: "回 t1",
          durationMs: null,
          tokens: null,
          parts: null,
          calls: null,
          noRecord: true,
        },
      ],
    });
  });

  it("続きの回の中は、その回の区間の記録だけで分け、前の回の結果の無い呼び出しを入れず、結果の無い呼び出しは回の終わりで終える", () => {
    const inner = (time: number, type: string, id: string) =>
      record(at(time), type, {
        toolUseId: id,
        parentToolUseId: "a1",
        ...(type === "tool_use" ? { name: "Bash", input: { command: id } } : {}),
      });
    const { rounds } = run({
      records: [
        record(at(0), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          subagentType: "review-impl",
          background: false,
        }),
        inner(100, "tool_use", "c1"),
        record(at(1000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
        record(at(2000), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          toolUseId: "s1",
          subagentType: "review-impl",
          background: false,
        }),
        inner(2100, "tool_use", "c2"),
        inner(2400, "tool_result", "c2"),
        inner(2500, "tool_use", "c3"),
        record(at(3000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
      ],
    });
    expect(
      rounds.map(({ parts, calls, durationMs }) => ({
        parts,
        durationMs,
        calls: calls!.map(({ text, durationMs: callDuration, endedAt }) => ({
          text,
          durationMs: callDuration,
          endedAt,
        })),
      })),
    ).toEqual([
      {
        parts: { think: 100, tool: 900 },
        durationMs: 1000,
        calls: [{ text: "c1", durationMs: 900, endedAt: at(1000) }],
      },
      {
        parts: { think: 200, tool: 800 },
        durationMs: 1000,
        calls: [
          { text: "c3", durationMs: 500, endedAt: at(3000) },
          { text: "c2", durationMs: 300, endedAt: at(2400) },
        ],
      },
    ]);
  });

  it.each([
    {
      name: "終わりの記録の無い前景の回は、同じタスクの続きの回の終わりの記録を自分の終わりにしない",
      records: () => [
        record(at(0), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          subagentType: "review-impl",
          background: false,
        }),
        record(at(1000), "tool_result", { toolUseId: "a1" }),
        record(at(5000), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          toolUseId: "s1",
          subagentType: "review-impl",
          background: true,
        }),
        record(at(9000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
      ],
      durations: [1000, 4000],
    },
    {
      name: "終わりの記録の無い前景の続きの回は、続きを頼んだツールの結果で終える",
      records: () => [
        record(at(0), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          subagentType: "review-impl",
          background: false,
        }),
        record(at(1000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
        record(at(5000), "subagent_started", {
          taskId: "t",
          agentToolUseId: "a1",
          toolUseId: "s1",
          subagentType: "review-impl",
          background: false,
        }),
        record(at(7000), "tool_result", { toolUseId: "s1" }),
      ],
      durations: [1000, 2000],
    },
  ])("$name", ({ records, durations }) => {
    const { rounds } = run({ records: records() });
    expect(rounds.map(({ durationMs }) => durationMs)).toEqual(durations);
  });
});

describe("トークンの数え方", () => {
  it("タスクのトークンは、そのタスクの区間で終わった会話の番の usage と、区間の中で始まったサブエージェントの回の subagent_usage (行が無い回は subagent_ended.tokens) の 4 区分の合計になる", () => {
    const journal = [
      plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
      plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
    ];
    const started = (time: number, taskId: string, launcher: string) =>
      record(at(time), "subagent_started", {
        taskId,
        agentToolUseId: launcher,
        background: false,
      });
    const start1 = started(200, "t1", "a1");
    const start2 = started(600, "t2", "a2");
    const start3 = started(700, "t3", "a3");
    const { tasks } = run({
      journal,
      records: [
        record(at(0), "turn_end", { usage: usage(5) }),
        start1,
        record(at(300), "turn_end", { usage: usage(1, 2, 3, 4) }),
        start2,
        record(at(650), "subagent_ended", {
          taskId: "t2",
          agentToolUseId: "a2",
          usage: usage(2, 3, 4, 5),
        }),
        start3,
        record(at(800), "subagent_ended", {
          taskId: "t3",
          agentToolUseId: "a3",
          usage: usage(7, 7, 7, 7),
        }),
        record(at(1000), "turn_end", { usage: usage(0, 6) }),
        record(at(1200), "subagent_ended", {
          taskId: "t1",
          agentToolUseId: "a1",
          usage: usage(1, 1, 1, 1),
        }),
      ],
      subagentUsage: new Map<number, TokenUsage[] | null>([
        [start1.seq, [usage(10, 20, 30, 40), usage(1, 2, 3, 4)]],
        [start3.seq, null],
      ]),
    });
    expect(tasks.map(({ tokens }) => tokens)).toEqual([145]);
  });

  it("同時に進行中のタスクが 2 つ以上あるときに終わった番のトークンは、初めて進行中になった時刻が最も遅いタスクに 1 回だけ数えられ、同じ時刻なら後に進行中にしたタスクに数えられる", () => {
    const journal = [
      plan(1, at(0), [{ op: "add", id: "a", title: "A", category: "read", status: "in_progress" }]),
      plan(2, at(100), [
        { op: "add", id: "b", title: "B", category: "read", status: "in_progress" },
      ]),
      plan(3, at(1000), [
        { op: "update", id: "a", status: "completed" },
        { op: "update", id: "b", status: "completed" },
      ]),
      plan(4, at(2000), [
        { op: "add", id: "c", title: "C", category: "test", status: "in_progress" },
        { op: "add", id: "d", title: "D", category: "test", status: "in_progress" },
      ]),
      plan(5, at(3000), [
        { op: "update", id: "c", status: "completed" },
        { op: "update", id: "d", status: "completed" },
      ]),
    ];
    const { tasks } = run({
      journal,
      records: [
        record(at(500), "turn_end", { usage: usage(1, 1, 1, 1) }),
        record(at(2500), "turn_end", { usage: usage(10, 10, 10, 10) }),
      ],
    });
    expect(tasks.map(({ taskId, tokens }) => [taskId, tokens])).toEqual([
      ["a", 0],
      ["b", 4],
      ["c", 0],
      ["d", 40],
    ]);
  });

  it("1 回の計画の呼び出しで同じ時刻に 2 つのタスクを進行中にしたときは、後に進行中にしたタスクにトークンを数える", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(1000), [
          { op: "add", id: "a", title: "A", category: "read" },
          { op: "add", id: "b", title: "B", category: "read" },
          { op: "update", id: "b", status: "in_progress" },
          { op: "update", id: "a", status: "in_progress" },
        ]),
        plan(2, at(2000), [
          { op: "update", id: "a", status: "completed" },
          { op: "update", id: "b", status: "completed" },
        ]),
      ],
      records: [record(at(1500), "turn_end", { usage: usage(10) })],
    });
    expect(tasks.map(({ taskId, tokens }) => [taskId, tokens])).toEqual([
      ["a", 10],
      ["b", 0],
    ]);
  });

  it("親タスクと子タスクの区間が重なるときは、子のタスクにトークンを数える", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(500), [{ op: "add", id: "p", category: "read" }]),
        plan(2, at(1000), [
          {
            op: "add",
            id: "c",
            parent: "p",
            title: "C",
            category: "read",
            status: "in_progress",
          },
        ]),
        plan(3, at(2000), [{ op: "update", id: "c", status: "completed" }]),
      ],
      records: [record(at(1500), "turn_end", { usage: usage(10) })],
    });
    expect(tasks.map(({ taskId, tokens }) => [taskId, tokens])).toEqual([["c", 10]]);
  });

  it("タスクの外で終わった番のトークンは、どの行にも数えられない", () => {
    const { tasks } = run({
      journal: [
        plan(1, at(100), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
        plan(2, at(500), [{ op: "update", id: "a", status: "completed" }]),
      ],
      records: [
        record(at(0), "turn_end", { usage: usage(100) }),
        record(at(300), "turn_end", { usage: usage(7) }),
        record(at(600), "turn_end", { usage: usage(200) }),
      ],
    });
    expect(tasks.map(({ tokens }) => tokens)).toEqual([7]);
  });

  it.each([
    {
      name: "対象外の分類のタスク",
      build: () => ({
        journal: [
          plan(1, at(0), [{ op: "add", id: "x", category: "excluded", status: "in_progress" }]),
          plan(2, at(100), [{ op: "update", id: "x", status: "completed" }]),
          plan(3, at(200), [{ op: "add", id: "ok", category: "read", status: "in_progress" }]),
          plan(4, at(300), [{ op: "update", id: "ok", status: "completed" }]),
        ],
        records: [
          record(at(50), "turn_end", { usage: usage(100) }),
          record(at(250), "turn_end", { usage: usage(7) }),
        ],
      }),
    },
    {
      name: "完了していないタスク",
      build: () => ({
        journal: [
          plan(1, at(200), [{ op: "add", id: "ok", category: "read", status: "in_progress" }]),
          plan(2, at(250), [{ op: "add", id: "x", category: "read", status: "in_progress" }]),
          plan(3, at(1000), [{ op: "update", id: "ok", status: "completed" }]),
        ],
        records: [
          record(at(210), "turn_end", { usage: usage(7) }),
          record(at(280), "turn_end", { usage: usage(100) }),
          record(at(500), "turn_end", { usage: usage(100) }),
        ],
      }),
    },
    {
      name: "分岐で引き継いだタスク",
      build: () => ({
        journal: [
          {
            ...plan(0, at(0), [{ op: "add", id: "x", category: "read", status: "in_progress" }], 0),
            toolUseId: "parent-0",
          },
          plan(5, at(100), [{ op: "update", id: "x", status: "completed" }]),
          plan(6, at(200), [{ op: "add", id: "ok", category: "read", status: "in_progress" }]),
          plan(7, at(300), [{ op: "update", id: "ok", status: "completed" }]),
        ],
        records: [
          record(at(50), "turn_end", { usage: usage(100) }),
          record(at(250), "turn_end", { usage: usage(7) }),
        ],
      }),
    },
  ])("$name に割り当てた記録のトークンは、どの行にも数えられない", ({ build }) => {
    const { journal, records } = build();
    const { tasks } = run({ journal, records });
    expect(tasks.map(({ taskId, tokens }) => [taskId, tokens])).toEqual([["ok", 7]]);
  });

  it("エージェントが dsh の会話の番とサブエージェントの回のトークンは、どの行にも数えられない", () => {
    const journal = [
      plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
      plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
    ];
    const started = record(at(200), "subagent_started", {
      taskId: "t1",
      agentToolUseId: "a1",
      background: false,
      subagentType: "review-impl",
    });
    const inner = record(at(250), "tool_use", {
      toolUseId: "c1",
      name: "Bash",
      input: { command: "vp test" },
      parentToolUseId: "a1",
    });
    const innerResult = record(at(300), "tool_result", {
      toolUseId: "c1",
      parentToolUseId: "a1",
    });
    const ended = record(at(900), "subagent_ended", {
      taskId: "t1",
      agentToolUseId: "a1",
      usage: usage(50),
    });
    const records = [
      started,
      inner,
      innerResult,
      record(at(500), "turn_end", { usage: usage(100) }),
      ended,
    ];
    const { tasks, rounds } = run({
      agent: "dsh",
      journal,
      records,
      subagentUsage: new Map([[started.seq, [usage(30)]]]),
    });
    expect({
      tasks: tasks.map(({ tokens }) => tokens),
      rounds: rounds.map(({ tokens }) => tokens),
    }).toEqual({ tasks: [0], rounds: [0] });
  });

  it("サブエージェントの回の行のトークンは、確定した subagent_usage の合計で、行が無い回は subagent_ended.tokens、確定していない行は 0 になる", () => {
    const started = (time: number, taskId: string, launcher: string, description: string) =>
      record(at(time), "subagent_started", {
        taskId,
        agentToolUseId: launcher,
        background: false,
        subagentType: "review-impl",
        description,
      });
    const start1 = started(100, "t1", "a1", "A");
    const start2 = started(300, "t2", "a2", "B");
    const start3 = started(600, "t3", "a3", "C");
    const { rounds } = run({
      records: [
        start1,
        record(at(200), "subagent_ended", {
          taskId: "t1",
          agentToolUseId: "a1",
          usage: usage(1, 1, 1, 1),
        }),
        start2,
        record(at(500), "subagent_ended", {
          taskId: "t2",
          agentToolUseId: "a2",
          usage: usage(2, 2, 2, 2),
        }),
        start3,
        record(at(1000), "subagent_ended", {
          taskId: "t3",
          agentToolUseId: "a3",
          usage: null,
        }),
      ],
      subagentUsage: new Map<number, TokenUsage[] | null>([
        [start1.seq, [usage(10, 20, 30, 40), usage(1, 2, 3, 4)]],
      ]),
    });
    expect(rounds.map(({ description, tokens }) => [description, tokens])).toEqual([
      ["A", 110],
      ["B", 8],
      ["C", 0],
    ]);
  });
});

describe("呼び出しの文", () => {
  it.each([
    { name: "Bash", input: { command: "vp test\n--run", path: "x" }, text: "vp test" },
    { name: "Read", input: { file_path: "src/a.ts" }, text: "src/a.ts" },
    { name: "Glob", input: { path: "src" }, text: "src" },
    {
      name: "Agent",
      input: { subagent_type: "review-impl", description: "差分を見る" },
      text: "review-impl: 差分を見る",
    },
    {
      name: "AskUserQuestion",
      input: { questions: [{ question: "どちらにしますか?" }, { question: "次" }] },
      text: "どちらにしますか?",
    },
    {
      name: "WebFetch",
      input: { url: "https://example.com" },
      text: '{"url":"https://example.com"}',
    },
    { name: "Bash", input: { command: "x".repeat(250) }, text: "x".repeat(200) },
  ])(
    "$name の呼び出しの文は、入力の決まった項目の先頭の 1 行を 200 文字までにする",
    ({ input, text }) => {
      expect(callText(input)).toBe(text);
    },
  );
});
