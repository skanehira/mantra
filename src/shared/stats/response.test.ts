import { describe, expect, it } from "vite-plus/test";
import {
  buildStatsResponse,
  percentiles,
  type StatsResponseInput,
  type StatsSavedRound,
  type StatsSavedTask,
} from "./response";

const hour = 3_600_000;
const day = 24 * hour;
const to = 100 * day;
const from = to - 7 * day;
const length = to - from;
const aggregatedAt = to - 1000;
const parts = (over: Partial<StatsSavedTask["parts"]> = {}) => ({
  think: 0,
  tool: 0,
  agent: 0,
  developer: 0,
  background: 0,
  stopped: 0,
  ...over,
});
const task = (over: Partial<StatsSavedTask> = {}): StatsSavedTask => ({
  conversationId: "c1",
  conversationTitle: "会話",
  taskId: "t",
  category: "read",
  title: "読む",
  seq: 1,
  startedAt: from + 1000,
  endedAt: from + 2000,
  durationMs: 1000,
  tokens: 0,
  parts: parts({ think: 1000 }),
  calls: [],
  ...over,
});
const round = (over: Partial<StatsSavedRound> = {}): StatsSavedRound => ({
  conversationId: "c1",
  conversationTitle: "会話",
  startSeq: 1,
  subagentType: "review-impl",
  description: "回",
  startedAt: from + 1000,
  endedAt: from + 2000,
  durationMs: 1000,
  tokens: 0,
  parts: { think: 1000, tool: 0 },
  calls: [],
  noRecord: false,
  ...over,
});
const build = (
  tasks: StatsSavedTask[],
  rounds: StatsSavedRound[] = [],
  over: Partial<StatsResponseInput> = {},
) => buildStatsResponse({ group: "category", from, to, aggregatedAt, tasks, rounds, ...over });

describe("期間の区切り", () => {
  it("終わりの時刻が期間の始まりと終わりちょうどの行は入れ、前の期間の始まりより前と今の時刻より後の行は入れない", () => {
    const result = build([
      task({ taskId: "a", endedAt: from, durationMs: 10 }),
      task({ taskId: "b", endedAt: to, durationMs: 20 }),
      task({ taskId: "c", endedAt: from - length, durationMs: 40 }),
      task({ taskId: "d", endedAt: from - length - 1, durationMs: 80 }),
      task({ taskId: "e", endedAt: to + 1, durationMs: 160 }),
    ]);
    expect({
      total: result.total,
      row: {
        count: result.rows[0]!.count,
        durationMs: result.rows[0]!.durationMs,
        previous: result.rows[0]!.previous,
      },
    }).toEqual({
      total: { count: 2, durationMs: 30, previousDurationMs: 40, tokens: 0 },
      row: { count: 2, durationMs: 30, previous: { count: 1, percentiles: null } },
    });
  });

  it("startedAt が空の行は時間の行に数えず、今の期間にあるときだけ時間が分からない件数に数える", () => {
    const known = task({ taskId: "k", endedAt: from + 2000, durationMs: 1000 });
    const currentUnknown = task({
      taskId: "u1",
      startedAt: null,
      durationMs: null,
      endedAt: from + 3000,
    });
    const previousUnknown = task({
      taskId: "u2",
      startedAt: null,
      durationMs: null,
      endedAt: from - 1000,
    });
    const mixed = build([known, currentUnknown, previousUnknown]);
    const onlyUnknown = build([currentUnknown, previousUnknown]);
    expect({
      mixed: {
        count: mixed.total.count,
        durationMs: mixed.total.durationMs,
        unknownCount: mixed.unknownCount,
        rows: mixed.rows.map(({ key, count }) => [key, count]),
      },
      onlyUnknown: {
        count: onlyUnknown.total.count,
        unknownCount: onlyUnknown.unknownCount,
        rows: onlyUnknown.rows,
      },
    }).toEqual({
      mixed: { count: 1, durationMs: 1000, unknownCount: 1, rows: [["read", 1]] },
      onlyUnknown: { count: 0, unknownCount: 1, rows: [] },
    });
  });
});

describe("タスクの分類でまとめる", () => {
  it("分類ごとに件数・合計・パーセンタイル・最長・内訳・トークンをまとめ、時間の合計の長い順、同じなら分類の表の順、分類待ちを最後にする", () => {
    const result = build([
      task({ taskId: "t1", category: "test", title: "試す", durationMs: 1000, tokens: 5 }),
      task({
        taskId: "t2",
        category: "test",
        title: "確かめる",
        durationMs: 3000,
        tokens: 7,
        endedAt: from + 5000,
        parts: parts({ think: 1000, tool: 2000 }),
      }),
      task({ taskId: "r1", category: "review", durationMs: 4000, tokens: 11 }),
      task({ taskId: "d1", category: "design", durationMs: 2000 }),
      task({ taskId: "i1", category: "implement", durationMs: 2000 }),
      task({ taskId: "p1", category: "pending", durationMs: 5000, tokens: 13 }),
      task({ taskId: "x1", category: "excluded", durationMs: 9000, tokens: 99 }),
    ]);
    const testRow = result.rows[0]!;
    expect({
      keys: result.rows.map(({ key }) => key),
      names: result.rows.map(({ name }) => name),
      aggregatedAt: result.aggregatedAt,
      total: result.total,
      test: {
        key: testRow.key,
        name: testRow.name,
        count: testRow.count,
        durationMs: testRow.durationMs,
        tokens: testRow.tokens,
        maxMs: testRow.maxMs,
        percentiles: testRow.percentiles,
        parts: testRow.parts,
        previous: testRow.previous,
        items: testRow.items,
      },
    }).toEqual({
      keys: ["test", "review", "design", "implement", "pending"],
      names: ["テスト", "レビュー", "設計", "実装", "分類待ち"],
      aggregatedAt,
      total: { count: 6, durationMs: 17_000, previousDurationMs: null, tokens: 36 },
      test: {
        key: "test",
        name: "テスト",
        count: 2,
        durationMs: 4000,
        tokens: 12,
        maxMs: 3000,
        percentiles: { p25: 1500, p50: 2000, p75: 2500, p90: 2800 },
        parts: {
          think: 2000,
          tool: 2000,
          agent: 0,
          developer: 0,
          background: 0,
          stopped: 0,
        },
        previous: null,
        items: [
          {
            conversationId: "c1",
            conversationTitle: "会話",
            seq: 1,
            title: "確かめる",
            durationMs: 3000,
            tokens: 7,
            endedAt: from + 5000,
            parts: {
              think: 1000,
              tool: 2000,
              agent: 0,
              developer: 0,
              background: 0,
              stopped: 0,
            },
          },
          {
            conversationId: "c1",
            conversationTitle: "会話",
            seq: 1,
            title: "試す",
            durationMs: 1000,
            tokens: 5,
            endedAt: from + 2000,
            parts: {
              think: 1000,
              tool: 0,
              agent: 0,
              developer: 0,
              background: 0,
              stopped: 0,
            },
          },
        ],
      },
    });
  });

  it.each([
    { count: 0, previous: null },
    { count: 2, previous: { count: 2, percentiles: null } },
    {
      count: 3,
      previous: { count: 3, percentiles: { p25: 1500, p50: 2000, p75: 2500, p90: 2800 } },
    },
  ])(
    "前の同じ長さの期間に同じ分類のタスクが $count 件あるとき、前の期間の件数と、3 件以上のときだけパーセンタイルを返す",
    ({ count, previous }) => {
      const before = Array.from({ length: count }, (_, index) =>
        task({
          taskId: `p${index}`,
          durationMs: (index + 1) * 1000,
          endedAt: from - 1000,
          startedAt: from - 1000 - (index + 1) * 1000,
        }),
      );
      const result = build([task({ taskId: "now", durationMs: 1000 }), ...before]);
      expect({
        previous: result.rows[0]!.previous,
        total: result.total.previousDurationMs,
      }).toEqual({
        previous,
        total: count === 0 ? null : ((count + 1) * count * 1000) / 2,
      });
    },
  );

  it("時間の長い呼び出しと時間の長いタスクをそれぞれ 10 件まで返し、行のトークンは 10 件に入らないタスクも含めた合計になる", () => {
    const ids = Array.from({ length: 12 }, (_, index) => index);
    const result = build(
      ids.map((index) =>
        task({
          taskId: `t${index}`,
          category: "implement",
          title: `タスク${index}`,
          durationMs: 10_000 + index * 100,
          tokens: index + 1,
          endedAt: from + 1000 + index * 200,
          startedAt: from + 1000 + index * 200 - (10_000 + index * 100),
          calls: [
            {
              seq: index + 1,
              tool: "Bash",
              text: `cmd ${index}`,
              count: 1,
              durationMs: 10 * (index + 1),
              endedAt: from + 100 * index,
            },
          ],
        }),
      ),
    );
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

  it("同じ会話の同じ記録番号の呼び出しは 1 回だけ数え、同じ長さなら終わりの時刻の新しい順に並べる", () => {
    const same = {
      seq: 1,
      tool: "Bash",
      text: "same",
      count: 1,
      durationMs: 100,
      endedAt: from + 500,
    };
    const result = build([
      task({ taskId: "t1", calls: [same] }),
      task({
        taskId: "t2",
        calls: [
          same,
          {
            seq: 2,
            tool: "Read",
            text: "newer",
            count: 1,
            durationMs: 100,
            endedAt: from + 900,
          },
        ],
      }),
    ]);
    expect(result.rows[0]!.calls.map(({ text, durationMs }) => [text, durationMs])).toEqual([
      ["newer", 100],
      ["same", 100],
    ]);
  });
});

describe("サブエージェントの種類でまとめる", () => {
  it("種類ごとに回数・合計・内訳・トークンをまとめ、名前が空なら「種類なし」にし、中の記録が無い回は今の期間にあるときだけ回数に数える", () => {
    const result = build(
      [],
      [
        round({
          startSeq: 1,
          description: "レビュー",
          durationMs: 60_000,
          tokens: 100,
          parts: { think: 30_000, tool: 30_000 },
          endedAt: from + 60_000,
          calls: [
            {
              seq: 4,
              tool: "Bash",
              text: "vp test",
              count: 1,
              durationMs: 30_000,
              endedAt: from + 50_000,
            },
          ],
        }),
        round({
          startSeq: 2,
          description: "直す",
          durationMs: 30_000,
          tokens: 0,
          parts: { think: 30_000, tool: 0 },
          endedAt: from + 90_000,
        }),
        round({
          startSeq: 3,
          subagentType: "",
          description: "種類なしの回",
          durationMs: 10_000,
          tokens: 5,
          parts: { think: 10_000, tool: 0 },
          endedAt: from + 100_000,
        }),
        round({
          startSeq: 4,
          noRecord: true,
          durationMs: null,
          tokens: null,
          parts: null,
          calls: null,
          endedAt: from + 110_000,
        }),
        round({
          startSeq: 5,
          noRecord: true,
          durationMs: null,
          tokens: null,
          parts: null,
          calls: null,
          endedAt: from - 1000,
        }),
        round({
          startSeq: 6,
          description: "前の回",
          durationMs: 20_000,
          endedAt: from - 2000,
          startedAt: from - 22_000,
        }),
      ],
      { group: "agent" },
    );
    expect(result).toEqual({
      group: "agent",
      from,
      to,
      aggregatedAt,
      total: { count: 3, durationMs: 100_000, previousDurationMs: 20_000, tokens: 105 },
      unknownCount: 0,
      noRecordCount: 1,
      rows: [
        {
          key: "review-impl",
          name: "review-impl",
          count: 2,
          durationMs: 90_000,
          tokens: 100,
          percentiles: { p25: 37_500, p50: 45_000, p75: 52_500, p90: 57_000 },
          previous: { count: 1, percentiles: null },
          maxMs: 60_000,
          parts: { think: 60_000, tool: 30_000 },
          calls: [
            {
              conversationId: "c1",
              conversationTitle: "会話",
              seq: 4,
              tool: "Bash",
              text: "vp test",
              count: 1,
              durationMs: 30_000,
            },
          ],
          items: [
            {
              conversationId: "c1",
              conversationTitle: "会話",
              seq: 1,
              title: "レビュー",
              durationMs: 60_000,
              tokens: 100,
              endedAt: from + 60_000,
              parts: { think: 30_000, tool: 30_000 },
            },
            {
              conversationId: "c1",
              conversationTitle: "会話",
              seq: 2,
              title: "直す",
              durationMs: 30_000,
              tokens: 0,
              endedAt: from + 90_000,
              parts: { think: 30_000, tool: 0 },
            },
          ],
        },
        {
          key: "",
          name: "種類なし",
          count: 1,
          durationMs: 10_000,
          tokens: 5,
          percentiles: { p25: 10_000, p50: 10_000, p75: 10_000, p90: 10_000 },
          previous: null,
          maxMs: 10_000,
          parts: { think: 10_000, tool: 0 },
          calls: [],
          items: [
            {
              conversationId: "c1",
              conversationTitle: "会話",
              seq: 3,
              title: "種類なしの回",
              durationMs: 10_000,
              tokens: 5,
              endedAt: from + 100_000,
              parts: { think: 10_000, tool: 0 },
            },
          ],
        },
      ],
    });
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
