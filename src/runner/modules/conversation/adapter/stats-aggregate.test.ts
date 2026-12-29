import { eq } from "drizzle-orm";
import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { startRunnerApp } from "../../../app";
import { createApp } from "../../../../server/app";
import { createStatsDependencies } from "../../../../server/modules/conversation/adapter/stats-repository";
import { incomingWith } from "../../../../server/modules/identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  completionUsage,
  conversationEvents,
  conversations,
  subagentUsage,
  taskCategories,
  timelineEntries,
} from "../../../../shared/db/schema";
import { testEnvironment } from "../../../../test/directories";
import { ManualClock } from "../../../../test/manual-clock";
import { createStatsAggregator, statsAggregateIntervalMs } from "../usecase/aggregate-stats";
import { createStatsAggregateRepository } from "./sqlite-stats";
import { ScriptedAgent } from "./scripted-agent";

const hour = 3_600_000;
const day = 24 * hour;
const now = 100 * day;
const planTool = "mcp__mantra__timeline_tasks";
let home: string;
let database: OpenedDatabase;
let aggregator: ReturnType<typeof createStatsAggregator> | undefined;

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
});
afterEach(async () => {
  await aggregator?.stop();
  aggregator = undefined;
  database.close();
  removeTempHome(home);
});

function useAggregator(
  clock = new ManualClock(now),
  repo = createStatsAggregateRepository(() => database),
  log: (message: string, error?: unknown) => void = () => {},
) {
  aggregator = createStatsAggregator({ repo, clock, log });
  return { aggregator, clock, repo };
}
function conversation(id: string, extra: { title?: string; agent?: "claude" | "codex" } = {}) {
  database.db
    .insert(conversations)
    .values({
      id,
      projectId: "p",
      kind: "chat",
      cwd: home,
      title: extra.title ?? null,
      agent: extra.agent ?? "claude",
    })
    .run();
}
const eqId = (id: string) => eq(conversations.id, id);
function setLastSeq(id: string, seq: number) {
  database.db.update(conversations).set({ lastSeq: seq }).where(eqId(id)).run();
}
function events(conversationId: string, list: [number, string, Record<string, unknown>][]) {
  database.db
    .insert(conversationEvents)
    .values(
      list.map(([createdAt, type, payload], index) => ({
        conversationId,
        seq: index + 1,
        createdAt,
        type,
        payload,
      })),
    )
    .run();
  setLastSeq(conversationId, list.length);
}
const planCall = (id: string, ops: unknown[]) => ({
  tool_use_id: id,
  name: planTool,
  input: { ops },
  parent_tool_use_id: null,
});
const ok = (id: string) => ({
  tool_use_id: id,
  is_error: false,
  content: "計画の操作を受け付けました",
  truncated: false,
  bytes: 1,
});
function entries(conversationId: string, list: [number, number, string, unknown[]][]) {
  database.db
    .insert(timelineEntries)
    .values(
      list.map(([seq, at, toolUseId, ops]) => ({
        conversationId,
        phase: 1,
        seq,
        at,
        toolUseId,
        ops,
      })),
    )
    .run();
}
function quickTask(conversationId: string, category: string, at: number, taskId = "q") {
  const add = [{ op: "add", id: taskId, title: "短い作業", category, status: "in_progress" }];
  const done = [{ op: "update", id: taskId, status: "completed" }];
  events(conversationId, [
    [at, "user_message", { text: "始めて", images: [], origin: "developer" }],
    [at, "tool_use", planCall(`${taskId}-1`, add)],
    [at, "tool_result", ok(`${taskId}-1`)],
    [at + 1000, "tool_use", planCall(`${taskId}-2`, done)],
    [at + 1000, "tool_result", ok(`${taskId}-2`)],
  ]);
  entries(conversationId, [
    [3, at, `${taskId}-1`, add],
    [5, at + 1000, `${taskId}-2`, done],
  ]);
}
async function get(query: string, clock = new ManualClock(now)) {
  const response = await createApp({
    build: "test",
    stats: createStatsDependencies(
      () => database,
      () => ({ forward: async () => Response.json({}) }),
      () => clock.now(),
    ),
  }).request(`/api/stats${query}`, undefined, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}
function postIpc(
  socket: string,
  path: string,
  body?: string,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: socket,
        path,
        method: "POST",
        headers: body === undefined ? {} : { "content-type": "application/json" },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (part: string) => {
          data += part;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data ? (JSON.parse(data) as unknown) : null,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const savedTasks = () =>
  database.sqlite.prepare("SELECT * FROM stats_tasks ORDER BY conversation_id, task_id").all();
const savedRounds = () =>
  database.sqlite
    .prepare("SELECT * FROM stats_subagent_rounds ORDER BY conversation_id, start_seq")
    .all();
const savedConversations = () =>
  database.sqlite.prepare("SELECT * FROM stats_conversations ORDER BY conversation_id").all();
const aggregatedAt = () =>
  (
    database.sqlite.prepare("SELECT value FROM settings WHERE key='stats_aggregated_at'").get() as
      | { value: string }
      | undefined
  )?.value;

describe("統計の集計の結合", () => {
  it("起動のときと 12 時間ごとに、前回の集計から変わった会話だけを集計し直し、変わっていない会話の行はそのまま残す", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    conversation("c2");
    quickTask("c2", "test", now - hour);
    const { aggregator } = useAggregator(clock);

    aggregator.start();
    await aggregator.idle();
    expect({
      aggregatedAt: aggregatedAt(),
      conversations: savedConversations().map(
        (row) => (row as { conversation_id: string }).conversation_id,
      ),
      taskCount: savedTasks().length,
    }).toEqual({ aggregatedAt: JSON.stringify(now), conversations: ["c1", "c2"], taskCount: 2 });

    database.sqlite
      .prepare("UPDATE stats_tasks SET title='保つ行' WHERE conversation_id='c2'")
      .run();
    const add = [{ op: "add", id: "second", category: "review", status: "in_progress" }];
    const done = [{ op: "update", id: "second", status: "completed" }];
    const base = now - hour + 10_000;
    const added = [
      [base, "user_message", { text: "次", images: [], origin: "developer" }],
      [base, "tool_use", planCall("second-1", add)],
      [base, "tool_result", ok("second-1")],
      [base + 500, "tool_use", planCall("second-2", done)],
      [base + 500, "tool_result", ok("second-2")],
    ];
    database.db
      .insert(conversationEvents)
      .values(
        added.map(([createdAt, type, payload], index) => ({
          conversationId: "c1",
          seq: 6 + index,
          createdAt: createdAt as number,
          type: type as string,
          payload: payload as Record<string, unknown>,
        })),
      )
      .run();
    database.db
      .insert(timelineEntries)
      .values([
        { conversationId: "c1", phase: 1, seq: 6, at: base, toolUseId: "second-1", ops: add },
        {
          conversationId: "c1",
          phase: 1,
          seq: 8,
          at: base + 500,
          toolUseId: "second-2",
          ops: done,
        },
      ])
      .run();
    setLastSeq("c1", 10);

    await clock.advance(statsAggregateIntervalMs - 1);
    expect({ aggregatedAt: aggregatedAt(), rows: savedTasks().length }).toEqual({
      aggregatedAt: JSON.stringify(now),
      rows: 2,
    });
    await clock.advance(1);
    await aggregator.idle();
    expect({
      aggregatedAt: aggregatedAt(),
      c1: database.sqlite
        .prepare(
          "SELECT task_id, category, title FROM stats_tasks WHERE conversation_id='c1' ORDER BY task_id",
        )
        .all(),
      c2: database.sqlite
        .prepare("SELECT task_id, category, title FROM stats_tasks WHERE conversation_id='c2'")
        .all(),
    }).toEqual({
      aggregatedAt: JSON.stringify(now + statsAggregateIntervalMs),
      c1: [
        { task_id: "q", category: "read", title: "短い作業" },
        { task_id: "second", category: "review", title: "second" },
      ],
      c2: [{ task_id: "q", category: "test", title: "保つ行" }],
    });
  });

  it("今すぐ集計の要求を受けるとその場で変わった会話を集計し直し、そのあとの統計の要求には新しい結果が返る", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    const first = await get("?group=category&days=1", clock);
    const add = [{ op: "add", id: "second", category: "test", status: "in_progress" }];
    const done = [{ op: "update", id: "second", status: "completed" }];
    const base = now - hour + 10_000;
    database.db
      .insert(conversationEvents)
      .values([
        {
          conversationId: "c1",
          seq: 6,
          createdAt: base,
          type: "user_message",
          payload: { text: "次", images: [], origin: "developer" },
        },
        {
          conversationId: "c1",
          seq: 7,
          createdAt: base,
          type: "tool_use",
          payload: planCall("second-1", add),
        },
        {
          conversationId: "c1",
          seq: 8,
          createdAt: base,
          type: "tool_result",
          payload: ok("second-1"),
        },
        {
          conversationId: "c1",
          seq: 9,
          createdAt: base + 500,
          type: "tool_use",
          payload: planCall("second-2", done),
        },
        {
          conversationId: "c1",
          seq: 10,
          createdAt: base + 500,
          type: "tool_result",
          payload: ok("second-2"),
        },
      ])
      .run();
    database.db
      .insert(timelineEntries)
      .values([
        { conversationId: "c1", phase: 1, seq: 7, at: base, toolUseId: "second-1", ops: add },
        {
          conversationId: "c1",
          phase: 1,
          seq: 9,
          at: base + 500,
          toolUseId: "second-2",
          ops: done,
        },
      ])
      .run();
    setLastSeq("c1", 10);
    await aggregator.aggregateNow();
    const second = await get("?group=category&days=1", clock);
    expect({
      first: {
        count: first.body.total.count,
        keys: first.body.rows.map((row: { key: string }) => row.key),
      },
      second: {
        count: second.body.total.count,
        keys: second.body.rows.map((row: { key: string }) => row.key),
      },
    }).toEqual({
      first: { count: 1, keys: ["read"] },
      second: { count: 2, keys: ["read", "test"] },
    });
  });

  it("集計の時点で分類待ちだったタスクは、分類が振り分けられたあとの集計でその分類の行に入る", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    const add = [{ op: "add", id: "a", title: "読む", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    const at = now - hour;
    events("c1", [
      [at, "user_message", { text: "始めて", images: [], origin: "developer" }],
      [at, "tool_use", planCall("plan-1", add)],
      [at, "tool_result", ok("plan-1")],
      [at + 1000, "tool_use", planCall("plan-2", done)],
      [at + 1000, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [3, at, "plan-1", add],
      [5, at + 1000, "plan-2", done],
    ]);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    const before = await get("?days=1", clock);
    database.db
      .insert(taskCategories)
      .values({
        conversationId: "c1",
        taskId: "a",
        title: "読む",
        category: "review",
        failures: 0,
        classifiedAt: now,
      })
      .run();
    await aggregator.aggregateNow();
    const after = await get("?days=1", clock);
    expect({
      before: before.body.rows.map((row: { key: string }) => row.key),
      after: after.body.rows.map((row: { key: string }) => row.key),
      saved: savedTasks().map((row) => (row as { category: string }).category),
    }).toEqual({ before: ["pending"], after: ["review"], saved: ["review"] });
  });

  it("集計のあとでサブエージェントの利用量が確定した回は、次の集計でその回のトークンを反映し、計画の無い会話でも回の行を作る", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    const at = now - hour;
    events("c1", [
      [
        at,
        "subagent_started",
        {
          task_id: "t1",
          run_id: null,
          agent_tool_use_id: "a1",
          tool_use_id: null,
          background: false,
          description: "差分を見る",
          subagent_type: "review-impl",
          prompt: null,
          prompt_truncated: false,
        },
      ],
      [
        at + 1000,
        "subagent_ended",
        {
          task_id: "t1",
          run_id: null,
          agent_tool_use_id: "a1",
          status: "completed",
          summary: "",
          truncated: false,
          usage: null,
        },
      ],
    ]);
    database.db
      .insert(subagentUsage)
      .values({
        conversationId: "c1",
        startSeq: 1,
        endSeq: 2,
        apiProvider: "default",
        usageByModel: null,
        sessionId: null,
        cwd: null,
        messageIds: null,
      })
      .run();
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    const before = await get("?group=agent&days=1", clock);
    database.db
      .update(subagentUsage)
      .set({
        usageByModel: [
          {
            model: "m",
            input_tokens: 10,
            output_tokens: 20,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 7,
          },
        ],
      })
      .run();
    await aggregator.aggregateNow();
    const after = await get("?group=agent&days=1", clock);
    expect({
      before: { rows: before.body.rows.length, tokens: before.body.total.tokens },
      after: {
        rows: after.body.rows.map((row: { key: string; tokens: number }) => [row.key, row.tokens]),
        total: after.body.total.tokens,
      },
      savedTasks: savedTasks().length,
    }).toEqual({
      before: { rows: 1, tokens: 0 },
      after: { rows: [["review-impl", 40]], total: 40 },
      savedTasks: 0,
    });
  });

  it("会話を閉じても集計は走らず、次の集計まで同じ内容が表示される", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    database.sqlite
      .prepare("UPDATE stats_tasks SET title='保つ行' WHERE conversation_id='c1'")
      .run();
    database.db.update(conversations).set({ closedAt: clock.now() }).where(eqId("c1")).run();
    await clock.advance(1000);
    await aggregator.aggregateNow();
    const response = await get("?days=1", clock);
    expect({
      saved: savedTasks().map((row) => (row as { title: string }).title),
      shown: response.body.rows[0].items[0].title,
      aggregatedAt: response.body.aggregatedAt,
    }).toEqual({
      saved: ["保つ行"],
      shown: "保つ行",
      aggregatedAt: now + 1000,
    });
  });

  it("会話を削除すると、その会話の集計結果の行も消え、統計に出なくなる", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    database.db.delete(conversations).where(eqId("c1")).run();
    const response = await get("?days=1", clock);
    expect({
      tasks: savedTasks().length,
      rounds: savedRounds().length,
      conversations: savedConversations().length,
      rows: response.body.rows.length,
    }).toEqual({ tasks: 0, rounds: 0, conversations: 0, rows: 0 });
  });

  it("動いている集計の間に届いた今すぐ集計の要求は、1 回の集計にまとめて応答する", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const real = createStatsAggregateRepository(() => database);
    const saveAggregatedAt = vi.fn((at: number) => real.saveAggregatedAt(at));
    const { aggregator } = useAggregator(clock, { ...real, saveAggregatedAt });
    aggregator.start();
    await Promise.all([aggregator.aggregateNow(), aggregator.aggregateNow()]);
    await aggregator.idle();
    expect(saveAggregatedAt).toHaveBeenCalledTimes(2);
  });

  it("ランナーの POST /stats/aggregate を受け付けると、その場で集計して 200 で空のオブジェクトを返す", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const env = testEnvironment(home);
    const app = await startRunnerApp({
      database,
      environment: env,
      agent: new ScriptedAgent({ rules: [] }),
      clock,
      log: () => {},
    });
    try {
      const response = await postIpc(env.socket, "/stats/aggregate");
      expect({
        response,
        tasks: savedTasks().map((row) => (row as { task_id: string }).task_id),
        aggregatedAt: aggregatedAt(),
      }).toEqual({
        response: { status: 200, body: {} },
        tasks: ["q"],
        aggregatedAt: JSON.stringify(now),
      });
    } finally {
      await app.shutdown();
    }
  });

  it.each([
    { failure: "変わった会話を読めない", drop: "conversations" },
    { failure: "集計した時刻を保存できない", drop: "settings" },
  ])(
    "ランナーの POST /stats/aggregate は集計の処理全体が失敗したとき ($failure) に 500 internal を返す",
    async ({ drop }) => {
      const clock = new ManualClock(now);
      const env = testEnvironment(home);
      const app = await startRunnerApp({
        database,
        environment: env,
        agent: new ScriptedAgent({ rules: [] }),
        clock,
        log: () => {},
      });
      try {
        database.sqlite.exec(`DROP TABLE ${drop}`);
        expect(await postIpc(env.socket, "/stats/aggregate")).toEqual({
          status: 500,
          body: {
            error: {
              code: "internal",
              message: "操作に失敗しました。もう一度操作してください。",
            },
          },
        });
      } finally {
        await app.shutdown();
      }
    },
  );

  it("動いている集計の間に届いた今すぐ集計の要求も、集計全体が失敗したときは同じ失敗で拒否する", async () => {
    const clock = new ManualClock(now);
    const real = createStatsAggregateRepository(() => database);
    const { aggregator } = useAggregator(clock, {
      ...real,
      changedConversations: () => {
        throw new Error("読めません");
      },
    });
    const first = aggregator.aggregateNow();
    const second = aggregator.aggregateNow();
    await expect(first).rejects.toThrow("読めません");
    await expect(second).rejects.toThrow("読めません");
  });

  it("12 時間ごとの自動の集計で集計全体が失敗してもログに残し、次の自動の集計でやり直す", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    const real = createStatsAggregateRepository(() => database);
    let fail = true;
    const logs: [string, unknown][] = [];
    const { aggregator } = useAggregator(
      clock,
      {
        ...real,
        changedConversations: () => {
          if (fail) throw new Error("読めません");
          return real.changedConversations();
        },
      },
      (message, error) => logs.push([message, error]),
    );
    aggregator.start();
    await aggregator.idle();
    const first = { logs: logs.map(([message]) => message), tasks: savedTasks().length };
    fail = false;
    await clock.advance(statsAggregateIntervalMs);
    await aggregator.idle();
    expect({ first, retried: savedTasks().length }).toEqual({
      first: { logs: ["統計を集計できませんでした。"], tasks: 0 },
      retried: 1,
    });
  });

  it("1 つの会話の集計に失敗しても、残りの会話の集計を続け、集計した時刻を更新し、失敗した会話は次の集計でやり直す", async () => {
    const clock = new ManualClock(now);
    conversation("c1");
    quickTask("c1", "read", now - hour);
    conversation("c2");
    quickTask("c2", "test", now - hour);
    const real = createStatsAggregateRepository(() => database);
    let failC1 = true;
    const logs: [string, unknown][] = [];
    const { aggregator } = useAggregator(
      clock,
      {
        ...real,
        readConversation: (id) => {
          if (id === "c1" && failC1) throw new Error("読めません");
          return real.readConversation(id);
        },
      },
      (message, error) => logs.push([message, error]),
    );
    await aggregator.aggregateNow();
    const first = {
      tasks: savedTasks().map((row) => (row as { conversation_id: string }).conversation_id),
      aggregatedAt: aggregatedAt(),
      logs: logs.map(([message]) => message),
    };
    failC1 = false;
    await aggregator.aggregateNow();
    expect({
      first,
      retried: savedTasks().map((row) => (row as { conversation_id: string }).conversation_id),
    }).toEqual({
      first: {
        tasks: ["c2"],
        aggregatedAt: JSON.stringify(now),
        logs: ["会話の統計を集計できませんでした。"],
      },
      retried: ["c1", "c2"],
    });
  });
});

describe("会話の記録から保存する行の決まり", () => {
  it("区間の前のバックグラウンドタスクの記録と、親の無い生きているタスクと、許可の確認を読み、タスクの時間をバックグラウンドタスク待ちに分け、許可の確認を待つ時間は数えない", async () => {
    const clock = new ManualClock(now);
    const t0 = now - 2 * hour;
    const add = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    const tasks = (list: { task_id: string; parent_task_id: string | null }[]) => ({
      tasks: list.map((task) => ({ ...task, counted: "alive" })),
    });
    conversation("c1", { title: "在庫の会話" });
    events("c1", [
      [t0, "user_message", { text: "始めて", images: [], origin: "developer" }],
      [t0 + 100, "background_tasks", tasks([{ task_id: "b1", parent_task_id: null }])],
      [t0 + 200, "turn_end", {}],
      [t0 + 1000, "user_message", { text: "読んで", images: [], origin: "developer" }],
      [t0 + 1000, "tool_use", planCall("plan-1", add)],
      [t0 + 1100, "tool_result", ok("plan-1")],
      [t0 + 2000, "turn_end", {}],
      [t0 + 5000, "background_tasks", tasks([{ task_id: "c1", parent_task_id: "b1" }])],
      [t0 + 6000, "user_message", { text: "続けて", images: [], origin: "developer" }],
      [t0 + 6000, "permission_request", { request_id: "r1" }],
      [t0 + 7000, "permission_decision", { request_id: "r1" }],
      [t0 + 8000, "tool_use", planCall("plan-2", done)],
      [t0 + 8000, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [5, t0 + 1000, "plan-1", add],
      [12, t0 + 8000, "plan-2", done],
    ]);
    const parts = {
      think: 900 + 1000,
      tool: 100,
      agent: 0,
      background: 3000,
    };
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    expect(savedTasks()).toEqual([
      {
        conversation_id: "c1",
        task_id: "a",
        category: "read",
        title: "読む",
        seq: 5,
        started_at: t0 + 1000,
        ended_at: t0 + 8000,
        duration_ms: 5000,
        tokens: 0,
        think: parts.think,
        tool: parts.tool,
        agent: 0,
        background: parts.background,
        calls: JSON.stringify([
          {
            seq: 5,
            tool: planTool,
            text: JSON.stringify({ ops: add }).slice(0, 200),
            count: 1,
            durationMs: 100,
            endedAt: t0 + 1100,
          },
          {
            seq: 12,
            tool: planTool,
            text: JSON.stringify({ ops: done }).slice(0, 200),
            count: 1,
            durationMs: 0,
            endedAt: t0 + 8000,
          },
        ]),
      },
    ]);
    expect(await get("?group=category&days=1", clock)).toEqual({
      status: 200,
      body: {
        group: "category",
        from: now - 24 * hour,
        to: now,
        aggregatedAt: now,
        total: { count: 1, durationMs: 5000, previousDurationMs: null, tokens: 0 },
        unknownCount: 0,
        noRecordCount: 0,
        rows: [
          {
            key: "read",
            name: "調べる",
            count: 1,
            durationMs: 5000,
            tokens: 0,
            percentiles: { p25: 5000, p50: 5000, p75: 5000, p90: 5000 },
            previous: null,
            maxMs: 5000,
            parts,
            calls: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 5,
                tool: planTool,
                text: JSON.stringify({ ops: add }).slice(0, 200),
                count: 1,
                durationMs: 100,
              },
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 12,
                tool: planTool,
                text: JSON.stringify({ ops: done }).slice(0, 200),
                count: 1,
                durationMs: 0,
              },
            ],
            items: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 5,
                title: "読む",
                durationMs: 5000,
                tokens: 0,
                endedAt: t0 + 8000,
                parts,
              },
            ],
          },
        ],
      },
    });
  });

  it("最後のバックグラウンドタスクの記録と区間の始まりの記録のあいだにある許可待ちを読み、タスク開始時点の状態を引き継ぐ", async () => {
    const clock = new ManualClock(now);
    const t0 = now - 2 * hour;
    const add = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    conversation("c1", { title: "在庫の会話" });
    events("c1", [
      [
        t0,
        "background_tasks",
        { tasks: [{ task_id: "b1", parent_task_id: null, counted: "alive" }] },
      ],
      [t0 + 1000, "permission_request", { request_id: "r1" }],
      [t0 + 2000, "user_message", { text: "読んで", images: [], origin: "developer" }],
      [t0 + 3000, "tool_use", planCall("plan-1", add)],
      [t0 + 4000, "tool_result", ok("plan-1")],
      [t0 + 5000, "permission_decision", { request_id: "r1" }],
      [t0 + 6000, "tool_use", planCall("plan-2", done)],
      [t0 + 6000, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [4, t0 + 3000, "plan-1", add],
      [7, t0 + 6000, "plan-2", done],
    ]);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    expect(savedTasks()).toEqual([
      {
        conversation_id: "c1",
        task_id: "a",
        category: "read",
        title: "読む",
        seq: 4,
        started_at: t0 + 3000,
        ended_at: t0 + 6000,
        duration_ms: 1000,
        tokens: 0,
        think: 1000,
        tool: 0,
        agent: 0,
        background: 0,
        calls: JSON.stringify([
          {
            seq: 4,
            tool: planTool,
            text: JSON.stringify({ ops: add }).slice(0, 200),
            count: 1,
            durationMs: 1000,
            endedAt: t0 + 4000,
          },
          {
            seq: 7,
            tool: planTool,
            text: JSON.stringify({ ops: done }).slice(0, 200),
            count: 1,
            durationMs: 0,
            endedAt: t0 + 6000,
          },
        ]),
      },
    ]);
  });

  it("取り消した発言の区間と CLI 履歴から引き継いだ発言と restarted の停止の時間は数えず、タスクの時間と内訳をタスクの区間の作業時間にする", async () => {
    const clock = new ManualClock(now);
    const t0 = now - 2 * hour;
    const add = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    conversation("c1", { title: "在庫の会話" });
    events("c1", [
      [
        t0 - 1000,
        "user_message",
        { text: "昔の指示", images: [], origin: "developer", imported: true },
      ],
      [t0 - 500, "assistant_text", { text: "昔の返事", parent_tool_use_id: null, imported: true }],
      [t0, "user_message", { text: "始めて", images: [], origin: "developer" }],
      [t0, "tool_use", planCall("plan-1", add)],
      [t0, "tool_result", ok("plan-1")],
      [
        t0 + 1000,
        "tool_use",
        {
          tool_use_id: "b1",
          name: "Bash",
          input: { command: "ls" },
          parent_tool_use_id: null,
        },
      ],
      [t0 + 2000, "tool_result", { tool_use_id: "b1", is_error: false }],
      [t0 + 3000, "stopped", { reason: "restarted" }],
      [t0 + 5000, "resumed", { by: "developer" }],
      [t0 + 6000, "user_message", { text: "取り消す", images: [], origin: "developer" }],
      [
        t0 + 6100,
        "tool_use",
        {
          tool_use_id: "b2",
          name: "Bash",
          input: { command: "rm" },
          parent_tool_use_id: null,
        },
      ],
      [t0 + 6200, "retracted", { seq: 10, client_id: "one" }],
      [t0 + 7000, "user_message", { text: "続けて", images: [], origin: "developer" }],
      [t0 + 8000, "tool_use", planCall("plan-2", done)],
      [t0 + 8000, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [4, t0, "plan-1", add],
      [14, t0 + 8000, "plan-2", done],
    ]);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    expect(savedTasks()).toEqual([
      {
        conversation_id: "c1",
        task_id: "a",
        category: "read",
        title: "読む",
        seq: 4,
        started_at: t0,
        ended_at: t0 + 8000,
        duration_ms: 3000,
        tokens: 0,
        think: 2000,
        tool: 1000,
        agent: 0,
        background: 0,
        calls: JSON.stringify([
          {
            seq: 6,
            tool: "Bash",
            text: "ls",
            count: 1,
            durationMs: 1000,
            endedAt: t0 + 2000,
          },
          {
            seq: 14,
            tool: planTool,
            text: JSON.stringify({ ops: done }).slice(0, 200),
            count: 1,
            durationMs: 0,
            endedAt: t0 + 8000,
          },
          {
            seq: 4,
            tool: planTool,
            text: JSON.stringify({ ops: add }).slice(0, 200),
            count: 1,
            durationMs: 0,
            endedAt: t0,
          },
        ]),
      },
    ]);
  });

  it("前景で起動した回に終わりの記録が無ければ、起動したツールの結果の時刻で終えた回の行を保存する", async () => {
    const clock = new ManualClock(now);
    const t0 = now - 3 * hour;
    conversation("c1", { title: "在庫の会話" });
    events("c1", [
      [t0, "user_message", { text: "見て", images: [], origin: "developer" }],
      [
        t0 + 1000,
        "tool_use",
        {
          tool_use_id: "agent-1",
          name: "Agent",
          input: { subagent_type: "review-impl", description: "差分を見る" },
          parent_tool_use_id: null,
        },
      ],
      [
        t0 + 1000,
        "subagent_started",
        {
          task_id: "task-1",
          run_id: null,
          agent_tool_use_id: "agent-1",
          tool_use_id: null,
          background: false,
          description: "差分を見る",
          subagent_type: "review-impl",
          prompt: null,
          prompt_truncated: false,
        },
      ],
      [t0 + 31_000, "tool_result", ok("agent-1")],
    ]);
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    expect(savedRounds()).toEqual([
      {
        conversation_id: "c1",
        start_seq: 3,
        subagent_type: "review-impl",
        description: "差分を見る",
        started_at: t0 + 1000,
        ended_at: t0 + 31_000,
        duration_ms: 30_000,
        tokens: 0,
        think: 30_000,
        tool: 0,
        calls: JSON.stringify([]),
        no_record: 0,
      },
    ]);
    expect(await get("?group=agent&days=1", clock)).toEqual({
      status: 200,
      body: {
        group: "agent",
        from: now - 24 * hour,
        to: now,
        aggregatedAt: now,
        total: { count: 1, durationMs: 30_000, previousDurationMs: null, tokens: 0 },
        unknownCount: 0,
        noRecordCount: 0,
        rows: [
          {
            key: "review-impl",
            name: "review-impl",
            count: 1,
            durationMs: 30_000,
            tokens: 0,
            percentiles: { p25: 30_000, p50: 30_000, p75: 30_000, p90: 30_000 },
            previous: null,
            maxMs: 30_000,
            parts: { think: 30_000, tool: 0 },
            calls: [],
            items: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 3,
                title: "差分を見る",
                durationMs: 30_000,
                tokens: 0,
                endedAt: t0 + 31_000,
                parts: { think: 30_000, tool: 0 },
              },
            ],
          },
        ],
      },
    });
  });

  it("タスクと回の行にトークンを保存し、GET /api/stats は全体・行・タスク (回) にトークンの合計を返し、アプリの AI 呼び出しのトークンは数えない", async () => {
    const clock = new ManualClock(now);
    const t0 = now - 2 * hour;
    conversation("c1", { title: "在庫の会話" });
    const add = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    const usage = {
      input_tokens: 1,
      output_tokens: 2,
      cache_creation_input_tokens: 3,
      cache_read_input_tokens: 4,
    };
    const started = (taskId: string, launcher: string) => ({
      task_id: taskId,
      run_id: null,
      agent_tool_use_id: launcher,
      tool_use_id: null,
      background: false,
      description: "差分を見る",
      subagent_type: "review-impl",
      prompt: null,
      prompt_truncated: false,
    });
    const ended = (taskId: string, launcher: string) => ({
      task_id: taskId,
      run_id: null,
      agent_tool_use_id: launcher,
      status: "completed",
      summary: "",
      truncated: false,
      usage: null,
      tokens: { ...usage, agent: "claude", api_provider: "default", model: "m" },
    });
    events("c1", [
      [t0, "user_message", { text: "始めて", images: [], origin: "developer" }],
      [t0, "tool_use", planCall("plan-1", add)],
      [t0, "tool_result", ok("plan-1")],
      [
        t0 + 1000,
        "turn_end",
        {
          subtype: "success",
          usage,
          duration_ms: 1000,
          permission_denials: 0,
        },
      ],
      [t0 + 2000, "subagent_started", started("task-1", "agent-1")],
      [t0 + 3000, "subagent_ended", ended("task-1", "agent-1")],
      [t0 + 4000, "subagent_started", started("task-2", "agent-2")],
      [t0 + 5000, "subagent_ended", ended("task-2", "agent-2")],
      [t0 + 6000, "subagent_started", started("task-3", "agent-3")],
      [t0 + 7000, "subagent_ended", ended("task-3", "agent-3")],
      [t0 + 10_000, "tool_use", planCall("plan-2", done)],
      [t0 + 10_000, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [3, t0, "plan-1", add],
      [12, t0 + 10_000, "plan-2", done],
    ]);
    database.db
      .insert(subagentUsage)
      .values([
        {
          conversationId: "c1",
          startSeq: 5,
          endSeq: 6,
          apiProvider: "default",
          usageByModel: [
            {
              model: "m1",
              input_tokens: 30,
              output_tokens: 20,
              cache_creation_input_tokens: 3,
              cache_read_input_tokens: 2,
            },
            {
              model: "m2",
              input_tokens: 35,
              output_tokens: 15,
              cache_creation_input_tokens: 4,
              cache_read_input_tokens: 1,
            },
          ],
          sessionId: null,
          cwd: null,
          messageIds: null,
        },
        {
          conversationId: "c1",
          startSeq: 9,
          endSeq: 10,
          apiProvider: "default",
          usageByModel: null,
          sessionId: null,
          cwd: null,
          messageIds: null,
        },
      ])
      .run();
    database.db
      .insert(completionUsage)
      .values({
        id: "app-1",
        agent: "claude",
        apiProvider: "default",
        model: "m",
        purpose: "title",
        conversationId: "c1",
        inputTokens: 1000,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        costUsd: null,
        createdAt: t0 + 500,
      })
      .run();
    const { aggregator } = useAggregator(clock);
    await aggregator.aggregateNow();
    const category = await get("?group=category&days=1", clock);
    const agents = await get("?group=agent&days=1", clock);
    expect({
      savedTaskTokens: savedTasks().map((row) => (row as { tokens: number }).tokens),
      savedRoundTokens: savedRounds().map((row) => (row as { tokens: number }).tokens),
      category: {
        status: category.status,
        total: category.body.total.tokens,
        row: category.body.rows[0].tokens,
        items: category.body.rows[0].items.map((item: { tokens: number }) => item.tokens),
      },
      agents: {
        status: agents.status,
        total: agents.body.total.tokens,
        row: agents.body.rows[0].tokens,
        items: agents.body.rows[0].items.map((item: { tokens: number }) => item.tokens),
      },
    }).toEqual({
      savedTaskTokens: [130],
      savedRoundTokens: [110, 10, 0],
      category: { status: 200, total: 130, row: 130, items: [130] },
      agents: { status: 200, total: 120, row: 120, items: [0, 10, 110] },
    });
  });
});
