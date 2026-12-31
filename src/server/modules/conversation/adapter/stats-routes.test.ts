import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { incomingWith } from "../../identity/test-support";
import { createApp } from "../../../app";
import {
  columnNames,
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  conversations,
  projects,
  settings,
  statsSubagentRounds,
  statsTasks,
  workspaces,
} from "../../../../shared/db/schema";
import type { StatsSavedCall } from "../../../../shared/stats/aggregate";
import type { RunnerLink } from "../../../runner-link";
import { createStatsDependencies } from "./stats-repository";

const hour = 3_600_000;
const day = 24 * hour;
const now = 100 * day;
const w1 = "01J00000000000000000000001";
const w2 = "01J00000000000000000000002";
const w3 = "01J00000000000000000000003";
const missingWorkspace = "01J00000000000000000000009";
const planTool = "mcp__mantra__timeline_tasks";
let home: string;
let database: OpenedDatabase;

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db
    .insert(workspaces)
    .values([
      { id: w1, name: "仕事", createdAt: 1 },
      { id: w2, name: "個人開発", createdAt: 2 },
      { id: w3, name: "読書会", createdAt: 3 },
    ])
    .run();
  database.db
    .insert(projects)
    .values([
      { id: "p1", workspaceId: w1, name: "在庫", path: `${home}/p1`, defaultBranch: "main" },
      { id: "p2", workspaceId: w2, name: "家計簿", path: `${home}/p2`, defaultBranch: "main" },
      { id: "p3", workspaceId: w3, name: "読書", path: `${home}/p3`, defaultBranch: "main" },
      {
        id: "p4",
        workspaceId: w1,
        name: "解除済み",
        path: `${home}/p4`,
        defaultBranch: "main",
        removedAt: 1,
      },
    ])
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function conversation(
  id: string,
  projectId: string,
  kind: "chat" | "thread",
  extra: { title?: string; agent?: "claude" | "codex" } = {},
) {
  database.db
    .insert(conversations)
    .values({ id, projectId, kind, cwd: home, title: extra.title ?? null, ...extra })
    .run();
}
function saveAggregatedAt(at: number) {
  database.db.insert(settings).values({ key: "stats_aggregated_at", value: at }).run();
}
function task(over: Partial<typeof statsTasks.$inferInsert> & { conversationId: string }) {
  database.db
    .insert(statsTasks)
    .values({
      taskId: "t",
      category: "read",
      title: "読む",
      seq: 1,
      startedAt: now - 2000,
      endedAt: now - 1000,
      durationMs: 1000,
      tokens: 0,
      think: 1000,
      tool: 0,
      agent: 0,
      background: 0,
      calls: [],
      ...over,
    })
    .run();
}
function round(
  over: Partial<typeof statsSubagentRounds.$inferInsert> & { conversationId: string },
) {
  database.db
    .insert(statsSubagentRounds)
    .values({
      startSeq: 1,
      subagentType: "review-impl",
      description: "差分を見る",
      startedAt: now - 2000,
      endedAt: now - 1000,
      durationMs: 1000,
      tokens: 0,
      think: 1000,
      tool: 0,
      calls: [],
      noRecord: false,
      ...over,
    })
    .run();
}
const okRunner = () => ({ forward: vi.fn(async () => Response.json({})) });
async function request(
  path: string,
  init: RequestInit | undefined,
  runner: Pick<RunnerLink, "forward"> = okRunner(),
) {
  const response = await createApp({
    build: "test",
    stats: createStatsDependencies(
      () => database,
      () => runner,
      () => now,
    ),
  }).request(path, init, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}
const get = (query: string) => request(`/api/stats${query}`, undefined);

describe("GET /api/stats", () => {
  // AC-UC-018-001
  it.each(["category", "agent"])(
    "%s は同じ時刻に終わった同じ長さの作業を会話 ID、タスク ID か開始番号の順に並べ、同じ呼び出しを一度だけ返す",
    async (group) => {
      conversation("c1", "p1", "chat");
      conversation("c2", "p1", "chat");
      for (const [conversationId, taskId, seq] of [
        ["c2", "Ａ", 2],
        ["c1", "𠮷", 10],
        ["c1", "Ａ", 2],
      ] as const) {
        const call = {
          seq: seq + 1,
          tool: "Bash",
          text: "vp test",
          count: 1,
          durationMs: 200,
          endedAt: now - 1000,
        };
        const calls = group === "category" ? [call, { ...call, seq: 20 }] : [call];
        if (group === "category") task({ conversationId, taskId, seq, calls });
        else round({ conversationId, startSeq: seq, calls });
      }

      const { body } = await get(`?group=${group}`);

      const ref = ({ conversationId, seq }: { conversationId: string; seq: number }) => [
        conversationId,
        seq,
      ];
      const row = body.rows[0];
      expect({ items: row.items.map(ref), calls: row.calls.map(ref) }).toEqual({
        items: [
          ["c1", 2],
          ["c1", 10],
          ["c2", 2],
        ],
        calls:
          group === "category"
            ? [
                ["c1", 3],
                ["c1", 20],
                ["c1", 11],
                ["c2", 3],
                ["c2", 20],
              ]
            : [
                ["c1", 3],
                ["c1", 11],
                ["c2", 3],
              ],
      });
    },
  );

  // AC-UC-018-001, AC-UC-018-002, BR-155
  it.each([
    { group: "category", table: "stats_tasks" },
    { group: "agent", table: "stats_subagent_rounds" },
  ])(
    "$group は期間の始まりに終わる作業の明細だけを読み、1 ミリ秒前の作業は時間を比較する",
    async ({ group, table }) => {
      const from = now - 7 * day;
      conversation("c1", "p1", "chat", { title: "調査" });
      const call = (seq: number, durationMs: number, endedAt: number) => ({
        seq,
        tool: "Bash",
        text: "vp test",
        count: 1,
        durationMs,
        endedAt,
      });
      const previous = {
        conversationId: "c1",
        startedAt: from - 5001,
        endedAt: from - 1,
        durationMs: 5000,
        think: 1000,
        tool: 4000,
        calls: [call(2, 4000, from - 1)],
      };
      const current = {
        conversationId: "c1",
        startedAt: from - 1000,
        endedAt: from,
        think: 300,
        tool: 700,
        calls: [call(4, 500, from - 300), call(5, 200, from)],
      };
      if (group === "category") {
        task(previous);
        task({ ...current, taskId: "current", seq: 3 });
      } else {
        round(previous);
        round({ ...current, startSeq: 3 });
      }
      const { sqlite } = database;
      const readAt: number[] = [];
      sqlite.function("read_calls", (endedAt: number, calls: string) => {
        readAt.push(endedAt);
        return calls;
      });
      const columns = columnNames(sqlite, table).map((name) =>
        name === "calls" ? "read_calls(ended_at, calls) AS calls" : name,
      );
      sqlite.exec(`CREATE TEMP VIEW ${table} AS SELECT ${columns.join(", ")} FROM main.${table}`);

      const { status, body } = await get(`?group=${group}&days=7`);

      const ref = {
        conversationId: "c1",
        conversationTitle: "調査",
        tool: "Bash",
        text: "vp test",
        count: 1,
      };
      expect({
        status,
        readAt,
        total: body.total,
        previous: body.rows[0].previous,
        calls: body.rows[0].calls,
      }).toEqual({
        status: 200,
        readAt: [from],
        total: { count: 1, durationMs: 1000, previousDurationMs: 5000, tokens: 0 },
        previous: { count: 1, percentiles: null },
        calls: [
          { ...ref, seq: 4, durationMs: 500 },
          { ...ref, seq: 5, durationMs: 200 },
        ],
      });
    },
  );

  it("保存した集計の行だけを読み、期間・プロジェクトに合うタスクを分類ごとに合計の長い順で返す", async () => {
    saveAggregatedAt(now - 1000);
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
    conversation("c2", "p1", "thread", { title: "スレッド" });
    conversation("c3", "p3", "chat");
    conversation("c4", "p2", "chat");
    const t0 = now - 2 * hour;
    const t1 = now - hour;
    const planText = (ops: unknown[]) => JSON.stringify({ ops }).slice(0, 200);
    const addA = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const doneA = [{ op: "update", id: "a", status: "completed" }];
    const addB = [{ op: "add", id: "b", title: "試す", category: "test", status: "in_progress" }];
    const doneB = [{ op: "update", id: "b", status: "completed" }];
    const callsA: StatsSavedCall[] = [
      {
        seq: 4,
        tool: "Bash",
        text: "vp test",
        count: 1,
        durationMs: 60_000,
        endedAt: t0 + 62_000,
      },
      {
        seq: 6,
        tool: planTool,
        text: planText(doneA),
        count: 1,
        durationMs: 100,
        endedAt: t0 + 122_100,
      },
      {
        seq: 2,
        tool: planTool,
        text: planText(addA),
        count: 1,
        durationMs: 100,
        endedAt: t0 + 1100,
      },
    ];
    task({
      conversationId: "c1",
      taskId: "a",
      category: "read",
      title: "読む",
      seq: 2,
      startedAt: t0 + 1000,
      endedAt: t0 + 122_000,
      durationMs: 121_000,
      tokens: 10,
      think: 60_900,
      tool: 60_100,
      calls: callsA,
    });
    task({
      conversationId: "c1",
      taskId: "x",
      category: "excluded",
      title: "対象外",
      durationMs: 999_999,
      tokens: 99,
    });
    task({
      conversationId: "c2",
      taskId: "b",
      category: "test",
      title: "試す",
      seq: 2,
      startedAt: t1 + 1000,
      endedAt: t1 + 31_000,
      durationMs: 30_000,
      tokens: 5,
      think: 30_000,
      tool: 0,
      calls: [
        {
          seq: 4,
          tool: planTool,
          text: planText(doneB),
          count: 1,
          durationMs: 0,
          endedAt: t1 + 31_000,
        },
        {
          seq: 2,
          tool: planTool,
          text: planText(addB),
          count: 1,
          durationMs: 0,
          endedAt: t1 + 1000,
        },
      ],
    });
    task({ conversationId: "c3", taskId: "c3t", endedAt: now - hour, durationMs: 1000 });
    task({ conversationId: "c4", taskId: "c4t", endedAt: now - hour, durationMs: 1000 });

    expect(await get("?group=category&days=7&project=p1")).toEqual({
      status: 200,
      body: {
        group: "category",
        from: now - 7 * day,
        to: now,
        aggregatedAt: now - 1000,
        total: { count: 2, durationMs: 151_000, previousDurationMs: null, tokens: 15 },
        unknownCount: 0,
        noRecordCount: 0,
        rows: [
          {
            key: "read",
            name: "調べる",
            count: 1,
            durationMs: 121_000,
            tokens: 10,
            percentiles: { p25: 121_000, p50: 121_000, p75: 121_000, p90: 121_000 },
            previous: null,
            maxMs: 121_000,
            parts: {
              think: 60_900,
              tool: 60_100,
              agent: 0,
              background: 0,
            },
            calls: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 4,
                tool: "Bash",
                text: "vp test",
                count: 1,
                durationMs: 60_000,
              },
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 6,
                tool: planTool,
                text: planText(doneA),
                count: 1,
                durationMs: 100,
              },
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 2,
                tool: planTool,
                text: planText(addA),
                count: 1,
                durationMs: 100,
              },
            ],
            items: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 2,
                title: "読む",
                durationMs: 121_000,
                tokens: 10,
                endedAt: t0 + 122_000,
                parts: {
                  think: 60_900,
                  tool: 60_100,
                  agent: 0,
                  background: 0,
                },
              },
            ],
          },
          {
            key: "test",
            name: "テスト",
            count: 1,
            durationMs: 30_000,
            tokens: 5,
            percentiles: { p25: 30_000, p50: 30_000, p75: 30_000, p90: 30_000 },
            previous: null,
            maxMs: 30_000,
            parts: { think: 30_000, tool: 0, agent: 0, background: 0 },
            calls: [
              {
                conversationId: "c2",
                conversationTitle: "スレッド",
                seq: 4,
                tool: planTool,
                text: planText(doneB),
                count: 1,
                durationMs: 0,
              },
              {
                conversationId: "c2",
                conversationTitle: "スレッド",
                seq: 2,
                tool: planTool,
                text: planText(addB),
                count: 1,
                durationMs: 0,
              },
            ],
            items: [
              {
                conversationId: "c2",
                conversationTitle: "スレッド",
                seq: 2,
                title: "試す",
                durationMs: 30_000,
                tokens: 5,
                endedAt: t1 + 31_000,
                parts: {
                  think: 30_000,
                  tool: 0,
                  agent: 0,
                  background: 0,
                },
              },
            ],
          },
        ],
      },
    });
  });

  it("会話の記録や計画の操作の行が無くても、保存した集計の行から統計を返し、まだ一度も集計していなければ aggregatedAt を空にする", async () => {
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
    task({ conversationId: "c1", taskId: "a", durationMs: 1000 });
    const { status, body } = await get("?days=1");
    expect({
      status,
      aggregatedAt: body.aggregatedAt,
      count: body.total.count,
      row: body.rows[0].key,
    }).toEqual({ status: 200, aggregatedAt: null, count: 1, row: "read" });
  });

  it("ワークスペースを 2 つ選ぶとそのどちらかに登録中のプロジェクトの会話だけを数え、選ばなければ登録を解除したプロジェクトを含む全体を数える", async () => {
    for (const project of ["p1", "p2", "p3", "p4"]) {
      conversation(`c-${project}`, project, "chat");
      task({ conversationId: `c-${project}`, taskId: "t", endedAt: now - hour, durationMs: 1000 });
    }
    const counts = async (query: string) => {
      const { status, body } = await get(query);
      return { status, count: body.total.count };
    };
    expect([await counts(`?workspaces=${w1},${w2}`), await counts("")]).toEqual([
      { status: 200, count: 2 },
      { status: 200, count: 4 },
    ]);
  });

  it("まとめる単位をサブエージェントの種類にすると、保存した回の行を種類ごとに合計し、中の記録が無い回は回数だけを返す", async () => {
    saveAggregatedAt(now - 500);
    conversation("impl", "p1", "chat", { title: "実装" });
    const t0 = now - 3 * hour;
    round({
      conversationId: "impl",
      startSeq: 3,
      subagentType: "review-impl",
      description: "差分をレビューする",
      startedAt: t0 + 1000,
      endedAt: t0 + 61_000,
      durationMs: 60_000,
      tokens: 120,
      think: 30_000,
      tool: 30_000,
      calls: [
        {
          seq: 4,
          tool: "Bash",
          text: "vp test --run",
          count: 1,
          durationMs: 30_000,
          endedAt: t0 + 41_000,
        },
      ],
    });
    round({
      conversationId: "impl",
      startSeq: 7,
      subagentType: "review-impl",
      description: "別の確認",
      startedAt: t0 + 70_000,
      endedAt: t0 + 80_000,
      durationMs: null,
      tokens: null,
      think: null,
      tool: null,
      calls: null,
      noRecord: true,
    });
    expect(await get("?group=agent")).toEqual({
      status: 200,
      body: {
        group: "agent",
        from: now - 7 * day,
        to: now,
        aggregatedAt: now - 500,
        total: { count: 1, durationMs: 60_000, previousDurationMs: null, tokens: 120 },
        unknownCount: 0,
        noRecordCount: 1,
        rows: [
          {
            key: "review-impl",
            name: "review-impl",
            count: 1,
            durationMs: 60_000,
            tokens: 120,
            percentiles: { p25: 60_000, p50: 60_000, p75: 60_000, p90: 60_000 },
            previous: null,
            maxMs: 60_000,
            parts: { think: 30_000, tool: 30_000 },
            calls: [
              {
                conversationId: "impl",
                conversationTitle: "実装",
                seq: 4,
                tool: "Bash",
                text: "vp test --run",
                count: 1,
                durationMs: 30_000,
              },
            ],
            items: [
              {
                conversationId: "impl",
                conversationTitle: "実装",
                seq: 3,
                title: "差分をレビューする",
                durationMs: 60_000,
                tokens: 120,
                endedAt: t0 + 61_000,
                parts: { think: 30_000, tool: 30_000 },
              },
            ],
          },
        ],
      },
    });
  });

  it.each([
    {
      query: "?days=3",
      status: 400,
      code: "invalid_input",
      message:
        "統計の条件を読めません。まとめる単位・期間 (1・7・30・90 日) を選び直してください。",
    },
    { query: "?group=task", status: 400, code: "invalid_input" },
    { query: "?workspaces=", status: 400, code: "invalid_input" },
    {
      query: `?workspaces=${Array.from({ length: 101 }, () => w1).join(",")}`,
      status: 400,
      code: "invalid_input",
    },
    { query: "?project=missing", status: 404, code: "not_found" },
    { query: `?workspaces=${w1},${missingWorkspace}`, status: 404, code: "not_found" },
    { query: `?workspaces=${w2}&project=p1`, status: 404, code: "not_found" },
  ])("$query は $status ($code) を返す", async ({ query, status, code, message }) => {
    const response = await get(query);
    expect({
      status: response.status,
      code: response.body.error.code,
      ...(message ? { message: response.body.error.message } : {}),
    }).toEqual({ status, code, ...(message ? { message } : {}) });
  });

  it("ワークスペースの ID が 100 個なら受け付ける", async () => {
    const response = await get(`?workspaces=${Array.from({ length: 100 }, () => w1).join(",")}`);
    expect(response.status).toBe(200);
  });
});

describe("POST /api/stats/aggregate", () => {
  it("ランナーに集計を転送し、120 秒の期限と未対応のランナー向けの案内を渡して、200 で空のオブジェクトを返す", async () => {
    const forward = vi.fn(async () => Response.json({}));
    const response = await request("/api/stats/aggregate", { method: "POST" }, { forward });
    expect({
      response,
      forward: forward.mock.calls,
    }).toEqual({
      response: { status: 200, body: {} },
      forward: [
        [
          "POST",
          "/stats/aggregate",
          undefined,
          {
            timeoutMs: 120_000,
            missingRouteMessage: "ランナーを更新してから、もう一度集計してください。",
          },
        ],
      ],
    });
  });

  it("ランナーにつながらないときは 503 runner_unavailable とランナーの案内を返す", async () => {
    const message = "ランナーを更新してから、もう一度集計してください。";
    const forward = vi.fn(async () =>
      Response.json({ error: { code: "runner_unavailable", message } }, { status: 503 }),
    );
    expect(await request("/api/stats/aggregate", { method: "POST" }, { forward })).toEqual({
      status: 503,
      body: { error: { code: "runner_unavailable", message } },
    });
  });

  it("ランナーの集計が失敗したときは 500 internal と集計できなかった案内を返す", async () => {
    const forward = vi.fn(async () =>
      Response.json({ error: { code: "internal", message: "失敗" } }, { status: 500 }),
    );
    expect(await request("/api/stats/aggregate", { method: "POST" }, { forward })).toEqual({
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "統計を集計できませんでした。もう一度試してください。",
        },
      },
    });
  });
});
