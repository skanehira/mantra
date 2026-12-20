import { describe, expect, it } from "vitest";
import { parseTimelineOps } from "../progress/timeline-replay";
import type { TimelineEntry } from "../progress/schema";
import {
  aggregateStats,
  callText,
  percentiles,
  type StatsConversationInput,
  type StatsRecord,
} from "./aggregate";
import type { TokenUsage } from "./token-assignment";

const day = 86_400_000;
const to = 100 * day;
const from = to - 7 * day;
const at = (offset: number) => from + offset;

function plan(seq: number, time: number, ops: unknown[], phase = 1): TimelineEntry {
  return { at: time, toolUseId: `plan-${seq}`, phase, seq, ops: parseTimelineOps(ops) };
}
function conversation(over: Partial<StatsConversationInput> = {}): StatsConversationInput {
  const journal = over.journal ?? [];
  return {
    id: "c1",
    title: "#1 会話",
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
const stats = (conversations: StatsConversationInput[]) =>
  aggregateStats({ group: "category", from, to, conversations });
const summary = (result: ReturnType<typeof stats>) => ({
  rows: result.rows.map(({ key, count, durationMs }) => ({ key, count, durationMs })),
  unknownCount: result.unknownCount,
});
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

describe("タスクの分類でまとめる統計", () => {
  it("AI が付けた分類のタスクはその分類に、付いていないタスクは題名が同じ振り分けの分類に、振り分ける前は分類待ちに数える", () => {
    const result = stats([
      conversation({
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
      }),
    ]);
    expect(summary(result)).toEqual({
      rows: [
        { key: "read", count: 1, durationMs: 1000 },
        { key: "test", count: 1, durationMs: 1000 },
        { key: "pending", count: 2, durationMs: 2000 },
      ],
      unknownCount: 0,
    });
  });

  it("対象外の分類のタスクは、どの行にも、時間が分からないタスクの件数にも数えない", () => {
    const result = stats([
      conversation({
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
      }),
    ]);
    expect(summary(result)).toEqual({
      rows: [{ key: "implement", count: 1, durationMs: 500 }],
      unknownCount: 0,
    });
  });

  it("進行中を経ずに完了したタスクは時間に数えず、時間が分からないタスクの件数に数える", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, at(0), [{ op: "add", id: "a", category: "read" }]),
          plan(2, at(500), [{ op: "update", id: "a", status: "completed" }]),
        ],
      }),
    ]);
    expect(summary(result)).toEqual({ rows: [], unknownCount: 1 });
  });

  it("子のあるタスク・完了していないタスク・終わりが期間の外のタスクは数えない", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, at(-2000), [
            { op: "add", id: "old", category: "read", status: "in_progress" },
            { op: "add", id: "group", category: "design" },
            { op: "add", id: "child", parent: "group", category: "test", status: "in_progress" },
            { op: "add", id: "open", category: "review", status: "in_progress" },
          ]),
          plan(2, at(-1), [{ op: "update", id: "old", status: "completed" }]),
          plan(3, at(0), [{ op: "update", id: "child", status: "completed" }]),
        ],
      }),
    ]);
    expect(summary(result)).toEqual({
      rows: [{ key: "test", count: 1, durationMs: 2000 }],
      unknownCount: 0,
    });
  });

  it("分岐した会話では、分岐の後にその会話で進行中にして完了にしたタスクだけを数え、起動時に写した自分の操作は数える", () => {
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
    const result = stats([
      conversation({
        journal,
        planCalls: new Map(
          ["plan-5", "plan-6", "plan-2", "plan-3"].map((id, index) => [id, index]),
        ),
      }),
    ]);
    expect(summary(result)).toEqual({
      rows: [{ key: "read", count: 2, durationMs: 600 + 500 }],
      unknownCount: 0,
    });
  });

  it("行には件数・パーセンタイル・最長・内訳を返し、時間の合計の長い順、同じなら分類の表の順に並べる", () => {
    const tasks = [
      ["t1", "test", 1000],
      ["t2", "test", 3000],
      ["r1", "review", 4000],
      ["d1", "design", 2000],
      ["i1", "implement", 2000],
    ] as const;
    const result = stats([
      conversation({
        journal: [
          plan(
            1,
            at(0),
            tasks.map(([id, category]) => ({ op: "add", id, category, status: "in_progress" })),
          ),
          ...tasks.map(([id, , end], index) =>
            plan(10 + index, at(end), [{ op: "update", id, status: "completed" }]),
          ),
        ],
        records: [record(at(0), "user_message")],
      }),
    ]);
    expect(
      result.rows.map(({ key, count, durationMs, maxMs, percentiles, parts }) => ({
        key,
        count,
        durationMs,
        maxMs,
        p50: percentiles.p50,
        think: parts.think,
      })),
    ).toEqual([
      { key: "test", count: 2, durationMs: 4000, maxMs: 3000, p50: 2000, think: 4000 },
      { key: "review", count: 1, durationMs: 4000, maxMs: 4000, p50: 4000, think: 4000 },
      { key: "design", count: 1, durationMs: 2000, maxMs: 2000, p50: 2000, think: 2000 },
      { key: "implement", count: 1, durationMs: 2000, maxMs: 2000, p50: 2000, think: 2000 },
    ]);
  });

  it("行ごとに、時間の長い呼び出しと時間の長いタスクを、それぞれ時間の長い順に 10 件まで返し、行のトークンは 10 件に入らないタスクも含めた合計になる", () => {
    const ids = Array.from({ length: 12 }, (_, index) => index);
    const result = stats([
      conversation({
        journal: [
          plan(
            1,
            at(0),
            ids.map((index) => ({
              op: "add",
              id: `t${index}`,
              title: `タスク${index}`,
              category: "implement",
            })),
          ),
          ...ids.map((index) =>
            plan(10 + index, at(100 * index), [
              { op: "update", id: `t${index}`, status: "in_progress" },
            ]),
          ),
          ...ids.map((index) =>
            plan(30 + index, at(10_000 + index * 200), [
              { op: "update", id: `t${index}`, status: "completed" },
            ]),
          ),
        ],
        records: [
          record(at(0), "user_message"),
          ...ids.map((index) => record(at(100 * index), "turn_end", { usage: usage(index + 1) })),
          ...ids.flatMap((index) => [
            record(at(100 * index), "tool_use", {
              toolUseId: `b${index}`,
              name: "Bash",
              input: { command: `cmd ${index}` },
            }),
            record(at(100 * index + 10 * (index + 1)), "tool_result", { toolUseId: `b${index}` }),
          ]),
        ],
      }),
    ]);
    const row = result.rows[0]!;
    expect({
      calls: row.calls.map(({ text, durationMs }) => [text, durationMs]),
      items: row.items.map(({ title, durationMs, tokens }) => [title, durationMs, tokens]),
      rowTokens: row.tokens,
      totalTokens: result.total.tokens,
    }).toEqual({
      calls: ids
        .toReversed()
        .slice(0, 10)
        .map((index) => [`cmd ${index}`, 10 * (index + 1)]),
      items: ids
        .toReversed()
        .slice(0, 10)
        .map((index) => [`タスク${index}`, 10_000 + index * 100, index + 1]),
      rowTokens: 78,
      totalTokens: 78,
    });
  });

  it("1 回の応答で続けて呼んだ呼び出しは、時間の長い呼び出しの 1 行にまとめ、件数を返す", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, at(0), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
          plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
        ],
        records: [
          record(at(0), "user_message"),
          record(at(10), "tool_use", {
            toolUseId: "r1",
            name: "Read",
            input: { file_path: "a.ts" },
          }),
          record(at(10), "tool_use", { toolUseId: "r3", name: "Bash", input: { command: "ls" } }),
          record(at(15), "tool_result", { toolUseId: "r1" }),
          record(at(40), "tool_result", { toolUseId: "r3" }),
          record(at(50), "tool_use", { toolUseId: "r4", name: "Bash", input: { command: "pwd" } }),
          record(at(55), "tool_result", { toolUseId: "r4" }),
        ],
      }),
    ]);
    expect(
      result.rows[0]!.calls.map(({ tool, text, count, durationMs }) => ({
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

  it.each([
    { count: 0, previous: null },
    { count: 2, previous: { count: 2, percentiles: null } },
    {
      count: 3,
      previous: { count: 3, percentiles: { p25: 1500, p50: 2000, p75: 2500, p90: 2800 } },
    },
  ])(
    "前の同じ長さの期間に同じ分類のタスクが $count 件あるとき、前の期間の件数とパーセンタイルを 3 件以上のときだけ返す",
    ({ count, previous }) => {
      const before = Array.from({ length: count }, (_, index) => `p${index}`);
      const result = stats([
        conversation({
          journal: [
            plan(1, from - 7 * day, [
              ...before.map((id) => ({ op: "add", id, category: "read", status: "in_progress" })),
              { op: "add", id: "now", category: "read", status: "in_progress" },
            ]),
            ...before.map((id, index) =>
              plan(10 + index, from - 7 * day + (index + 1) * 1000, [
                { op: "update", id, status: "completed" },
              ]),
            ),
            plan(20, at(0), [{ op: "update", id: "now", status: "completed" }]),
          ],
        }),
      ]);
      expect(result.rows[0]!.previous).toEqual(previous);
    },
  );

  it("振り分けに失敗した行 (分類が空) しかないタスクは分類待ちに数える", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, at(0), [{ op: "add", id: "a", title: "読む", status: "in_progress" }]),
          plan(2, at(1000), [{ op: "update", id: "a", status: "completed" }]),
        ],
        classified: new Map([["a", { title: "読む", category: null }]]),
      }),
    ]);
    expect(summary(result)).toEqual({
      rows: [{ key: "pending", count: 1, durationMs: 1000 }],
      unknownCount: 0,
    });
  });

  it("前の期間より前に完了したタスクは、前の期間に数えない", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, from - 7 * day - 2000, [
            { op: "add", id: "old", category: "read", status: "in_progress" },
            { op: "add", id: "now", category: "read", status: "in_progress" },
          ]),
          plan(2, from - 7 * day - 1, [{ op: "update", id: "old", status: "completed" }]),
          plan(3, at(0), [{ op: "update", id: "now", status: "completed" }]),
        ],
      }),
    ]);
    expect({ previous: result.rows[0]!.previous, total: result.total.previousDurationMs }).toEqual({
      previous: null,
      total: null,
    });
  });

  it("時間の長い呼び出しには、タスクの区間の呼び出しだけを出し、結果の無いまま番が終わった呼び出しは番の終わりまでの時間で出す", () => {
    const result = stats([
      conversation({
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
        ],
      }),
    ]);
    expect(result.rows[0]!.calls.map(({ text, durationMs }) => ({ text, durationMs }))).toEqual([
      { text: "中", durationMs: 500 },
    ]);
  });
});

describe("サブエージェントの種類でまとめる統計", () => {
  it("対象外のタスクの中の回と終わりの時刻が決まらない回を数えず、終わりの記録の無い前景の回は起動したツールの結果で終え、種類が空なら「種類なし」にする", () => {
    const started = (time: number, task: string, launcher: string, background: boolean) =>
      record(at(time), "subagent_started", {
        taskId: task,
        agentToolUseId: launcher,
        background,
        description: `回 ${task}`,
        subagentType: null,
      });
    const result = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [
        conversation({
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
          ],
        }),
      ],
    });
    expect({
      rows: result.rows.map(({ key, name, count, durationMs }) => ({
        key,
        name,
        count,
        durationMs,
      })),
      noRecordCount: result.noRecordCount,
    }).toEqual({
      rows: [{ key: "", name: "種類なし", count: 1, durationMs: 5000 }],
      noRecordCount: 0,
    });
  });

  const run = (time: number, fields: Partial<StatsRecord>) =>
    record(at(time), "subagent_started", {
      taskId: "t",
      agentToolUseId: "a1",
      subagentType: "review-impl",
      background: false,
      ...fields,
    });
  it("起動の後に始まる対象外のタスクがあっても、その前に起動した回は数える", () => {
    const result = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [
        conversation({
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
        }),
      ],
    });
    expect(result.rows.map(({ key, count }) => ({ key, count }))).toEqual([
      { key: "review-impl", count: 1 },
    ]);
  });

  it("続きの回の中は、その回の区間の記録だけで分け、前の回の結果の無い呼び出しを入れない", () => {
    const inner = (time: number, type: string, id: string) =>
      record(at(time), type, {
        toolUseId: id,
        parentToolUseId: "a1",
        ...(type === "tool_use" ? { name: "Bash", input: { command: id } } : {}),
      });
    const result = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [
        conversation({
          records: [
            run(0, {}),
            inner(100, "tool_use", "c1"),
            record(at(1000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
            run(2000, { toolUseId: "s1" }),
            inner(2100, "tool_use", "c2"),
            inner(2400, "tool_result", "c2"),
            record(at(3000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
          ],
        }),
      ],
    });
    const row = result.rows[0]!;
    expect({
      parts: row.parts,
      calls: row.calls.map(({ text, durationMs }) => ({ text, durationMs })),
    }).toEqual({
      parts: { think: 100 + 700, tool: 900 + 300 },
      calls: [
        { text: "c1", durationMs: 900 },
        { text: "c2", durationMs: 300 },
      ],
    });
  });

  it.each([
    {
      name: "終わりの記録の無い前景の回は、同じタスクの続きの回の終わりの記録を自分の終わりにしない",
      records: () => [
        run(0, {}),
        record(at(1000), "tool_result", { toolUseId: "a1" }),
        run(5000, { toolUseId: "s1", background: true }),
        record(at(9000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
      ],
      durations: [4000, 1000],
    },
    {
      name: "終わりの記録の無い前景の続きの回は、続きを頼んだツールの結果で終える",
      records: () => [
        run(0, {}),
        record(at(1000), "subagent_ended", { taskId: "t", agentToolUseId: "a1" }),
        run(5000, { toolUseId: "s1" }),
        record(at(7000), "tool_result", { toolUseId: "s1" }),
      ],
      durations: [2000, 1000],
    },
  ])("$name", ({ records, durations }) => {
    const result = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [conversation({ records: records() })],
    });
    expect(result.rows.map((row) => row.items.map((item) => item.durationMs))).toEqual([durations]);
  });
});

describe("パーセンタイル", () => {
  it.each([
    { values: [4000, 1000, 3000, 2000], expected: { p25: 1750, p50: 2500, p75: 3250, p90: 3700 } },
    { values: [1, 2], expected: { p25: 1, p50: 2, p75: 2, p90: 2 } },
  ])(
    "$values のパーセンタイルは、並べた値の間を直線で補い、ミリ秒の整数に丸める",
    ({ values, expected }) => {
      expect(percentiles(values)).toEqual(expected);
    },
  );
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
    const result = stats([
      conversation({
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
      }),
    ]);
    expect({
      total: result.total.tokens,
      row: result.rows[0]!.tokens,
      item: result.rows[0]!.items[0]!.tokens,
    }).toEqual({ total: 145, row: 145, item: 145 });
  });

  it("1 回の計画の呼び出しで同じ時刻に 2 つのタスクを進行中にしたときは、後に進行中にしたタスクにトークンを数える", () => {
    const result = stats([
      conversation({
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
      }),
    ]);
    expect({
      rows: result.rows.map(({ key, tokens }) => ({ key, tokens })),
      items: result.rows.map(({ items }) => items.map(({ title, tokens }) => ({ title, tokens }))),
      total: result.total.tokens,
    }).toEqual({
      rows: [{ key: "read", tokens: 10 }],
      items: [
        [
          { title: "A", tokens: 10 },
          { title: "B", tokens: 0 },
        ],
      ],
      total: 10,
    });
  });

  it("親タスクと子タスクの区間が重なるときは、子のタスクにトークンを数える", () => {
    const result = stats([
      conversation({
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
      }),
    ]);
    expect({
      rows: result.rows.map(({ key, tokens }) => ({ key, tokens })),
      items: result.rows.map(({ items }) => items.map(({ title, tokens }) => ({ title, tokens }))),
      total: result.total.tokens,
    }).toEqual({
      rows: [{ key: "read", tokens: 10 }],
      items: [[{ title: "C", tokens: 10 }]],
      total: 10,
    });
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
    const result = stats([
      conversation({
        journal,
        records: [
          record(at(500), "turn_end", { usage: usage(1, 1, 1, 1) }),
          record(at(2500), "turn_end", { usage: usage(10, 10, 10, 10) }),
        ],
      }),
    ]);
    expect({
      rows: result.rows.map(({ key, tokens }) => ({ key, tokens })),
      items: result.rows.map(({ items }) => items.map(({ title, tokens }) => ({ title, tokens }))),
      total: result.total.tokens,
    }).toEqual({
      rows: [
        { key: "test", tokens: 40 },
        { key: "read", tokens: 4 },
      ],
      items: [
        [
          { title: "C", tokens: 0 },
          { title: "D", tokens: 40 },
        ],
        [
          { title: "A", tokens: 0 },
          { title: "B", tokens: 4 },
        ],
      ],
      total: 44,
    });
  });

  it("タスクの外で終わった番のトークンは、どの行にも数えられない", () => {
    const result = stats([
      conversation({
        journal: [
          plan(1, at(100), [{ op: "add", id: "a", category: "read", status: "in_progress" }]),
          plan(2, at(500), [{ op: "update", id: "a", status: "completed" }]),
        ],
        records: [
          record(at(0), "turn_end", { usage: usage(100) }),
          record(at(300), "turn_end", { usage: usage(7) }),
          record(at(600), "turn_end", { usage: usage(200) }),
        ],
      }),
    ]);
    expect({ total: result.total.tokens, row: result.rows[0]!.tokens }).toEqual({
      total: 7,
      row: 7,
    });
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
      name: "期間の外で終わったタスク",
      build: () => ({
        journal: [
          plan(1, at(-2 * day), [{ op: "add", id: "x", category: "read", status: "in_progress" }]),
          plan(2, at(-day), [{ op: "update", id: "x", status: "completed" }]),
          plan(3, at(200), [{ op: "add", id: "ok", category: "read", status: "in_progress" }]),
          plan(4, at(300), [{ op: "update", id: "ok", status: "completed" }]),
        ],
        records: [
          record(at(-2 * day + 100), "turn_end", { usage: usage(100) }),
          record(at(250), "turn_end", { usage: usage(7) }),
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
    const result = stats([conversation({ journal, records })]);
    expect({
      rows: result.rows.map(({ key, tokens }) => ({ key, tokens })),
      total: result.total.tokens,
    }).toEqual({ rows: [{ key: "read", tokens: 7 }], total: 7 });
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
    const categories = stats([
      conversation({
        agent: "dsh",
        journal,
        records,
        subagentUsage: new Map([[started.seq, [usage(30)]]]),
      }),
    ]);
    const agents = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [conversation({ agent: "dsh", journal, records })],
    });
    expect({
      category: {
        total: categories.total.tokens,
        rows: categories.rows.map(({ tokens }) => tokens),
      },
      agent: {
        total: agents.total.tokens,
        rows: agents.rows.map(({ tokens }) => tokens),
        items: agents.rows.map(({ items }) => items.map(({ tokens }) => tokens)),
      },
    }).toEqual({
      category: { total: 0, rows: [0] },
      agent: { total: 0, rows: [0], items: [[0]] },
    });
  });

  it("まとめる単位をサブエージェントの種類にすると、行と回のトークンはその回の記録の合計になり、トークンの記録が無い回は 0 になる", () => {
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
    const result = aggregateStats({
      group: "agent",
      from,
      to,
      conversations: [
        conversation({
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
        }),
      ],
    });
    const row = result.rows[0]!;
    expect({
      count: row.count,
      tokens: row.tokens,
      items: row.items.map(({ title, tokens }) => ({ title, tokens })),
      total: result.total.tokens,
    }).toEqual({
      count: 3,
      tokens: 118,
      items: [
        { title: "C", tokens: 0 },
        { title: "B", tokens: 8 },
        { title: "A", tokens: 110 },
      ],
      total: 118,
    });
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
