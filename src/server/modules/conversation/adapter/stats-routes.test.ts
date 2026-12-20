import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { incomingWith } from "../../identity/test-support";
import { createApp } from "../../../app";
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
  projects,
  subagentUsage,
  timelineEntries,
  workspaces,
} from "../../../../shared/db/schema";
import { createStatsDependencies } from "./stats-repository";

const hour = 3_600_000;
const now = 100 * 24 * hour;
const w1 = "01J00000000000000000000001";
const w2 = "01J00000000000000000000002";
const w3 = "01J00000000000000000000003";
const missingWorkspace = "01J00000000000000000000009";
const planTool = "mcp__sukuna__timeline_tasks";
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
function quickTask(conversationId: string, category: string, at: number) {
  const add = [{ op: "add", id: "q", title: "短い作業", category, status: "in_progress" }];
  const done = [{ op: "update", id: "q", status: "completed" }];
  events(conversationId, [
    [at, "user_message", { text: "始めて", images: [], origin: "developer" }],
    [at, "tool_use", planCall("q1", add)],
    [at, "tool_result", ok("q1")],
    [at + 1000, "tool_use", planCall("q2", done)],
    [at + 1000, "tool_result", ok("q2")],
  ]);
  entries(conversationId, [
    [3, at, "q1", add],
    [5, at + 1000, "q2", done],
  ]);
}
async function get(query: string) {
  const response = await createApp({
    build: "test",
    stats: createStatsDependencies(
      () => database,
      () => now,
    ),
  }).request(`/api/stats${query}`, undefined, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}

describe("GET /api/stats", () => {
  it("期間・プロジェクトを選ぶと、期間に完了した子の無いタスクの時間を分類ごとに合計し、件数・パーセンタイル・最長・内訳とともに合計の長い順に返す", async () => {
    const t0 = now - 2 * hour;
    const addA = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const doneA = [{ op: "update", id: "a", status: "completed" }];
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
    events("c1", [
      [t0, "user_message", { text: "始めて", images: [], origin: "developer" }],
      [t0 + 1000, "tool_use", planCall("plan-1", addA)],
      [t0 + 1100, "tool_result", ok("plan-1")],
      [
        t0 + 2000,
        "tool_use",
        {
          tool_use_id: "bash-1",
          name: "Bash",
          input: { command: "vp test" },
          parent_tool_use_id: null,
        },
      ],
      [t0 + 62_000, "tool_result", { ...ok("bash-1"), content: "ok" }],
      [t0 + 122_000, "tool_use", planCall("plan-2", doneA)],
      [t0 + 122_100, "tool_result", ok("plan-2")],
    ]);
    entries("c1", [
      [3, t0 + 1000, "plan-1", addA],
      [7, t0 + 122_000, "plan-2", doneA],
    ]);
    const t1 = now - hour;
    const addB = [{ op: "add", id: "b", title: "試す", category: "test", status: "in_progress" }];
    const doneB = [{ op: "update", id: "b", status: "completed" }];
    conversation("c2", "p1", "thread", { title: "スレッド" });
    events("c2", [
      [t1, "user_message", { text: "試して", images: [], origin: "developer" }],
      [t1 + 1000, "tool_use", planCall("plan-b1", addB)],
      [t1 + 1000, "tool_result", ok("plan-b1")],
      [t1 + 31_000, "tool_use", planCall("plan-b2", doneB)],
      [t1 + 31_000, "tool_result", ok("plan-b2")],
    ]);
    entries("c2", [
      [3, t1 + 1000, "plan-b1", addB],
      [5, t1 + 31_000, "plan-b2", doneB],
    ]);
    conversation("c3", "p3", "chat");
    quickTask("c3", "read", now - hour);
    conversation("c4", "p2", "chat");
    quickTask("c4", "read", now - hour);
    const planText = (ops: unknown[]) => JSON.stringify({ ops }).slice(0, 200);

    expect(await get("?group=category&days=7&project=p1")).toEqual({
      status: 200,
      body: {
        group: "category",
        from: now - 7 * 24 * hour,
        to: now,
        total: { count: 2, durationMs: 151_000, previousDurationMs: null, tokens: 0 },
        unknownCount: 0,
        noRecordCount: 0,
        rows: [
          {
            key: "read",
            name: "調べる",
            count: 1,
            durationMs: 121_000,
            tokens: 0,
            percentiles: { p25: 121_000, p50: 121_000, p75: 121_000, p90: 121_000 },
            previous: null,
            maxMs: 121_000,
            parts: {
              think: 60_900,
              tool: 60_100,
              agent: 0,
              developer: 0,
              background: 0,
              stopped: 0,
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
                tokens: 0,
                endedAt: t0 + 122_000,
                parts: {
                  think: 60_900,
                  tool: 60_100,
                  agent: 0,
                  developer: 0,
                  background: 0,
                  stopped: 0,
                },
              },
            ],
          },
          {
            key: "test",
            name: "テスト",
            count: 1,
            durationMs: 30_000,
            tokens: 0,
            percentiles: { p25: 30_000, p50: 30_000, p75: 30_000, p90: 30_000 },
            previous: null,
            maxMs: 30_000,
            parts: { think: 30_000, tool: 0, agent: 0, developer: 0, background: 0, stopped: 0 },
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
                tokens: 0,
                endedAt: t1 + 31_000,
                parts: {
                  think: 30_000,
                  tool: 0,
                  agent: 0,
                  developer: 0,
                  background: 0,
                  stopped: 0,
                },
              },
            ],
          },
        ],
      },
    });
  });

  it("ワークスペースを 2 つ選ぶとそのどちらかに登録中のプロジェクトの会話だけを数え、選ばなければ登録を解除したプロジェクトを含む全体を数える", async () => {
    for (const project of ["p1", "p2", "p3", "p4"]) {
      conversation(`c-${project}`, project, "chat");
      quickTask(`c-${project}`, "read", now - hour);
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

  it("まとめる単位をサブエージェントの種類にすると、期間に終わった回を種類ごとに合計し、中の時間を AI の考え中とツールに分け、中の記録が無い回は回数だけを返す", async () => {
    conversation("impl", "p1", "chat", { title: "実装" });
    const t0 = now - 3 * hour;
    const started = (task: string, launcher: string | null) => ({
      task_id: task,
      run_id: null,
      agent_tool_use_id: launcher,
      tool_use_id: null,
      background: false,
      description: "差分をレビューする",
      subagent_type: "review-impl",
      prompt: null,
      prompt_truncated: false,
    });
    const ended = (task: string, launcher: string | null) => ({
      task_id: task,
      run_id: null,
      agent_tool_use_id: launcher,
      status: "completed",
      summary: "",
      truncated: false,
      usage: null,
    });
    events("impl", [
      [t0, "user_message", { text: "実装して", images: [], origin: "flow" }],
      [
        t0 + 1000,
        "tool_use",
        {
          tool_use_id: "agent-1",
          name: "Agent",
          input: { subagent_type: "review-impl", description: "差分をレビューする" },
          parent_tool_use_id: null,
        },
      ],
      [t0 + 1000, "subagent_started", started("task-1", "agent-1")],
      [
        t0 + 11_000,
        "tool_use",
        {
          tool_use_id: "inner-1",
          name: "Bash",
          input: { command: "vp test --run" },
          parent_tool_use_id: "agent-1",
        },
      ],
      [t0 + 41_000, "tool_result", { ...ok("inner-1"), parent_tool_use_id: "agent-1" }],
      [t0 + 61_000, "subagent_ended", ended("task-1", "agent-1")],
      [t0 + 61_000, "tool_result", ok("agent-1")],
      [t0 + 70_000, "subagent_started", { ...started("task-2", null), description: "別の確認" }],
      [t0 + 80_000, "subagent_ended", ended("task-2", null)],
    ]);
    conversation("codex", "p1", "chat", { agent: "codex" });
    events("codex", [
      [t0, "subagent_started", started("task-3", "agent-3")],
      [t0 + 5000, "subagent_ended", ended("task-3", "agent-3")],
    ]);

    expect(await get("?group=agent")).toEqual({
      status: 200,
      body: {
        group: "agent",
        from: now - 7 * 24 * hour,
        to: now,
        total: { count: 1, durationMs: 60_000, previousDurationMs: null, tokens: 0 },
        unknownCount: 0,
        noRecordCount: 2,
        rows: [
          {
            key: "review-impl",
            name: "review-impl",
            count: 1,
            durationMs: 60_000,
            tokens: 0,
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
                tokens: 0,
                endedAt: t0 + 61_000,
                parts: { think: 30_000, tool: 30_000 },
              },
            ],
          },
        ],
      },
    });
  });

  it("区間の前のバックグラウンドタスクの記録と、親の無い生きているタスクと、許可の確認を読み、タスクの時間をバックグラウンドタスク待ちと開発者待ちに分ける", async () => {
    const t0 = now - 2 * hour;
    const add = [{ op: "add", id: "a", title: "読む", category: "read", status: "in_progress" }];
    const done = [{ op: "update", id: "a", status: "completed" }];
    const tasks = (list: { task_id: string; parent_task_id: string | null }[]) => ({
      tasks: list.map((task) => ({ ...task, counted: "alive" })),
    });
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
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
      developer: 1000 + 1000,
      background: 3000,
      stopped: 0,
    };
    const call = (seq: number, ops: unknown[], durationMs: number) => ({
      conversationId: "c1",
      conversationTitle: "在庫の会話",
      seq,
      tool: planTool,
      text: JSON.stringify({ ops }).slice(0, 200),
      count: 1,
      durationMs,
    });

    expect(await get("?group=category&days=1")).toEqual({
      status: 200,
      body: {
        group: "category",
        from: now - 24 * hour,
        to: now,
        total: { count: 1, durationMs: 7000, previousDurationMs: null, tokens: 0 },
        unknownCount: 0,
        noRecordCount: 0,
        rows: [
          {
            key: "read",
            name: "調べる",
            count: 1,
            durationMs: 7000,
            tokens: 0,
            percentiles: { p25: 7000, p50: 7000, p75: 7000, p90: 7000 },
            previous: null,
            maxMs: 7000,
            parts,
            calls: [call(5, add, 100), call(12, done, 0)],
            items: [
              {
                conversationId: "c1",
                conversationTitle: "在庫の会話",
                seq: 5,
                title: "読む",
                durationMs: 7000,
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

  it("前景で起動した回に終わりの記録が無ければ、起動したツールの結果の時刻で終える", async () => {
    const t0 = now - 3 * hour;
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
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

    expect(await get("?group=agent&days=1")).toEqual({
      status: 200,
      body: {
        group: "agent",
        from: now - 24 * hour,
        to: now,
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

  it("GET /api/stats は全体・行・タスク (回) にトークンの合計を返し、アプリの AI 呼び出しのトークンはどの行にも数えない", async () => {
    const t0 = now - 2 * hour;
    conversation("c1", "p1", "chat", { title: "在庫の会話" });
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
    const category = await get("?group=category&days=1");
    const agents = await get("?group=agent&days=1");
    expect({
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
      category: { status: 200, total: 130, row: 130, items: [130] },
      agents: { status: 200, total: 120, row: 120, items: [0, 10, 110] },
    });
  });

  it.each([
    { query: "?days=3", status: 400, code: "invalid_input" },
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
  ])("$query は $status ($code) を返す", async ({ query, status, code }) => {
    const response = await get(query);
    expect({ status: response.status, code: response.body.error.code }).toEqual({ status, code });
  });

  it("ワークスペースの ID が 100 個なら受け付ける", async () => {
    const response = await get(`?workspaces=${Array.from({ length: 100 }, () => w1).join(",")}`);
    expect(response.status).toBe(200);
  });
});
