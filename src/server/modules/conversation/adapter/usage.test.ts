import { incomingWith } from "../../identity/test-support";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createApp } from "../../../app";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  conversations,
  completionUsage,
  conversationEvents,
  projects,
  subagentUsage,
  workspaces,
  settings,
} from "../../../../shared/db/schema";
import { usageWindowsKeys } from "../../../../shared/status-line";
import { createUsageDependencies } from "./usage-routes";
import { createProjectDependencies } from "../../workspace/adapter/project-dependencies";

const workspaceId = "01J00000000000000000000000";
const hour = 60 * 60 * 1000;
const now = 10 * 24 * hour;
let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db.insert(workspaces).values({ id: workspaceId, name: "開発", createdAt: now }).run();
  database.db
    .insert(projects)
    .values([
      { workspaceId, id: "p", name: "在庫", path: home, defaultBranch: "main" },
      {
        workspaceId,
        id: "empty",
        name: "利用なし",
        path: home + "/empty",
        defaultBranch: "main",
      },
      {
        workspaceId,
        id: "removed",
        name: "解除済み",
        path: home + "/removed",
        defaultBranch: "main",
        removedAt: now,
      },
    ])
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function seedConversation(id: string, parent: string | null = null, projectId = "p") {
  database.db
    .insert(conversations)
    .values({
      id,
      projectId,
      kind: parent ? "thread" : "chat",
      parentConversationId: parent,
      title: id,
      cwd: home,
    })
    .run();
}

function tokens(input: number, output = 0, cacheCreation = 0, cacheRead = 0) {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_creation_input_tokens: cacheCreation,
    cache_read_input_tokens: cacheRead,
  };
}

function turn(
  conversationId: string,
  seq: number,
  createdAt: number,
  usage: ReturnType<typeof tokens>,
  agent: {
    agent: "claude" | "codex" | "dsh";
    apiProvider?: "default" | "ollama-cloud" | "fireworks" | null;
    model?: string | null;
  } | null = {
    agent: "claude",
    apiProvider: "default",
    model: "claude-x",
  },
  extra: Record<string, unknown> = {},
) {
  database.db
    .insert(conversationEvents)
    .values({
      conversationId,
      seq,
      createdAt,
      type: "turn_end",
      payload: {
        subtype: "success",
        usage,
        duration_ms: 40,
        permission_denials: 0,
        ...(agent ? { agent: { ...agent, effort: null } } : {}),
        ...extra,
      },
    })
    .run();
}

function request(query = "") {
  return createApp({
    build: "test",
    projects: createProjectDependencies(() => database, {
      runner: () => ({ forward: async () => Response.json({}) }),
      changed: () => {},
      home,
    }),
    usage: createUsageDependencies(
      () => database,
      () => now,
    ),
  }).request("/api/usage" + query, undefined, incomingWith("127.0.0.1", 5000));
}

const emptyTotals = { tokens5h: 0, tokens7d: 0 };
const appCall = (
  id: string,
  purpose: string,
  inputTokens: number,
  conversationId: string | null = null,
  extra: Partial<typeof completionUsage.$inferInsert> = {},
) => ({
  id,
  agent: "claude" as const,
  apiProvider: "default" as const,
  model: "claude-small",
  purpose,
  conversationId,
  inputTokens,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  costUsd: null,
  createdAt: now,
  ...extra,
});

it("期間の境界にある番とスレッドを元の会話に数え、プロバイダーとモデル別に集計する", async () => {
  seedConversation("main");
  seedConversation("thread", "main");
  seedConversation("nested", "thread");
  seedConversation("ordinary");
  seedConversation("historical", null, "removed");
  turn("main", 1, now - 7 * 24 * hour - 1, tokens(101));
  turn("main", 2, now - 7 * 24 * hour, tokens(4));
  turn("main", 3, now - 5 * hour - 1, tokens(8));
  turn("main", 4, now - 5 * hour, tokens(16));
  turn("thread", 1, now - hour, tokens(24, 3, 1, 2), {
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "deepseek-v4.1-flash:1214",
  });
  turn("nested", 1, now - 2 * hour, tokens(1));
  turn("ordinary", 1, now - 2 * hour, tokens(2));
  turn("historical", 1, now - 2 * hour, tokens(48));
  const response = await request();
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: {
      now,
      rateLimit: null,
      models: [
        { provider: "default", model: "claude-x", tokens5h: 19, tokens7d: 31 },
        {
          provider: "ollama-cloud",
          model: "deepseek-v4.1-flash:1214",
          tokens5h: 30,
          tokens7d: 30,
        },
      ],
      agents: [
        {
          agent: "claude",
          total: { tokens5h: 49, tokens7d: 61 },
          conversations: { tokens5h: 49, tokens7d: 61 },
          subagents: emptyTotals,
          appCalls: { ...emptyTotals, purposes: [] },
        },
      ],
      projects: [
        {
          projectId: "p",
          name: "在庫",
          total: { tokens5h: 49, tokens7d: 61 },
          conversations: [
            {
              conversationId: "main",
              title: "main",
              tokens5h: 47,
              tokens7d: 59,
            },
            {
              conversationId: "ordinary",
              title: "ordinary",
              tokens5h: 2,
              tokens7d: 2,
            },
          ],
        },
      ],
    },
  });
});

it("金額を含む過去の記録でも料金を返さず、トークン数は引き続き集計する", async () => {
  seedConversation("chat");
  turn("chat", 1, now, tokens(10), undefined, { cost_usd: 12.5 });
  database.db
    .insert(completionUsage)
    .values([appCall("call", "title", 5, "chat", { costUsd: 2.5 })])
    .run();
  const response = await request();
  const text = await response.text();
  expect(text).not.toMatch(/cost|料金|costUsd/i);
  const parsed = JSON.parse(text);
  expect(parsed.agents[0].total).toEqual({ tokens5h: 15, tokens7d: 15 });
});

it("usage_by_model がある番は内訳だけをモデル別に使い、エージェントとプロジェクトには usage を足す", async () => {
  seedConversation("chat");
  turn(
    "chat",
    1,
    now,
    tokens(100),
    { agent: "claude", apiProvider: "ollama-cloud", model: null },
    {
      usage_by_model: [
        { model: "m1", ...tokens(60) },
        { model: "m2", ...tokens(40) },
      ],
    },
  );
  expect(await (await request()).json()).toEqual({
    now,
    rateLimit: null,
    models: [
      { provider: "ollama-cloud", model: "m1", tokens5h: 60, tokens7d: 60 },
      { provider: "ollama-cloud", model: "m2", tokens5h: 40, tokens7d: 40 },
    ],
    agents: [
      {
        agent: "claude",
        total: { tokens5h: 100, tokens7d: 100 },
        conversations: { tokens5h: 100, tokens7d: 100 },
        subagents: emptyTotals,
        appCalls: { ...emptyTotals, purposes: [] },
      },
    ],
    projects: [
      {
        projectId: "p",
        name: "在庫",
        total: { tokens5h: 100, tokens7d: 100 },
        conversations: [{ conversationId: "chat", title: "chat", tokens5h: 100, tokens7d: 100 }],
      },
    ],
  });
});

it("同じモデルでもプロバイダーが違えば別の行に分け、エージェントやモデルが無い過去の番は不明として数える", async () => {
  seedConversation("chat");
  turn("chat", 1, now, tokens(10), {
    agent: "claude",
    apiProvider: "default",
    model: "same",
  });
  turn("chat", 2, now, tokens(20), {
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "same",
  });
  turn("chat", 3, now, tokens(30), null);
  turn(
    "chat",
    4,
    now,
    tokens(40),
    { agent: "claude", apiProvider: "default", model: "same" },
    {
      usage_by_model: [
        { model: "part", ...tokens(25) },
        { model: null, ...tokens(15) },
      ],
    },
  );
  const report = await (await request()).json();
  expect(report.models).toEqual([
    { provider: null, model: null, tokens5h: 30, tokens7d: 30 },
    { provider: "default", model: "part", tokens5h: 25, tokens7d: 25 },
    { provider: "ollama-cloud", model: "same", tokens5h: 20, tokens7d: 20 },
    { provider: "default", model: null, tokens5h: 15, tokens7d: 15 },
    { provider: "default", model: "same", tokens5h: 10, tokens7d: 10 },
  ]);
  expect(report.agents.map(({ agent }: { agent: string | null }) => agent)).toEqual([
    "claude",
    null,
  ]);
  expect(report.agents[1].total).toEqual({ tokens5h: 30, tokens7d: 30 });
});

it("（US-097）Fireworks で使ったトークンは Fireworks の行に加わり、エージェントの表では Claude Code に数える", async () => {
  seedConversation("chat");
  turn("chat", 1, now, tokens(10), {
    agent: "claude",
    apiProvider: "default",
    model: "claude-x",
  });
  turn("chat", 2, now, tokens(20), {
    agent: "claude",
    apiProvider: "fireworks",
    model: "deepseek-v4p1-flash-1214-ultrafast",
  });
  database.db
    .insert(completionUsage)
    .values(
      appCall("title", "title", 5, "chat", {
        apiProvider: "fireworks",
        model: "deepseek-v4p1-flash-1214-ultrafast",
      }),
    )
    .run();
  const report = await (await request()).json();
  expect(report.models).toEqual([
    {
      provider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
      tokens5h: 25,
      tokens7d: 25,
    },
    { provider: "default", model: "claude-x", tokens5h: 10, tokens7d: 10 },
  ]);
  expect(report.agents.map(({ agent }: { agent: string | null }) => agent)).toEqual(["claude"]);
  expect(report.rateLimit).toBeNull();
});

it("DeepSeek Harness の会話の番は集計から除き、過去の単発呼び出しは DeepSeek Harness の行に数える", async () => {
  seedConversation("chat");
  turn("chat", 1, now, tokens(5), {
    agent: "claude",
    apiProvider: "default",
    model: "claude-x",
  });
  turn("chat", 2, now, tokens(500), { agent: "dsh", apiProvider: null, model: "v4" });
  database.db
    .insert(completionUsage)
    .values([
      appCall("dsh-call", "title", 30, "chat", {
        agent: "dsh" as never,
        apiProvider: null,
        model: null,
      }),
      appCall("legacy-claude", "title", 7, "chat", {
        apiProvider: null,
        model: null,
      }),
    ])
    .run();
  const report = await (await request()).json();
  expect(report.agents).toEqual([
    {
      agent: "claude",
      total: { tokens5h: 12, tokens7d: 12 },
      conversations: { tokens5h: 5, tokens7d: 5 },
      subagents: emptyTotals,
      appCalls: {
        tokens5h: 7,
        tokens7d: 7,
        purposes: [{ purpose: "title", tokens5h: 7, tokens7d: 7 }],
      },
    },
    {
      agent: "dsh",
      total: { tokens5h: 30, tokens7d: 30 },
      conversations: emptyTotals,
      subagents: emptyTotals,
      appCalls: {
        tokens5h: 30,
        tokens7d: 30,
        purposes: [{ purpose: "title", tokens5h: 30, tokens7d: 30 }],
      },
    },
  ]);
  expect(report.models).toEqual([
    { provider: null, model: null, tokens5h: 30, tokens7d: 30 },
    { provider: "default", model: null, tokens5h: 7, tokens7d: 7 },
    { provider: "default", model: "claude-x", tokens5h: 5, tokens7d: 5 },
  ]);
});

it("子の利用量は subagent_usage の確定した内訳だけを終了時刻で数え、対応する行が無い Codex の子は保存した tokens を使う", async () => {
  seedConversation("chat");
  seedConversation("thread", "chat");
  database.db
    .insert(subagentUsage)
    .values([
      {
        conversationId: "thread",
        startSeq: 1,
        endSeq: 2,
        apiProvider: "default",
        usageByModel: [{ model: "child-model", ...tokens(11, 2, 1, 1) }],
        sessionId: null,
        cwd: null,
        messageIds: null,
      },
      {
        conversationId: "thread",
        startSeq: 3,
        endSeq: 4,
        apiProvider: "default",
        usageByModel: null,
        sessionId: null,
        cwd: null,
        messageIds: null,
      },
    ])
    .run();
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "thread",
        seq: 1,
        createdAt: now - 3 * hour,
        type: "subagent_started",
        payload: {},
      },
      {
        conversationId: "thread",
        seq: 2,
        createdAt: now - hour,
        type: "subagent_ended",
        payload: { tokens: { agent: "claude", ...tokens(99) } },
      },
      {
        conversationId: "thread",
        seq: 3,
        createdAt: now - 3 * hour,
        type: "subagent_started",
        payload: {},
      },
      {
        conversationId: "thread",
        seq: 4,
        createdAt: now - hour,
        type: "subagent_ended",
        payload: { tokens: { agent: "claude", ...tokens(88) } },
      },
      {
        conversationId: "chat",
        seq: 1,
        createdAt: now,
        type: "subagent_ended",
        payload: {
          task_id: "codex-child",
          run_id: null,
          agent_tool_use_id: null,
          status: "completed",
          summary: "",
          truncated: false,
          usage: null,
          tokens: { agent: "codex", api_provider: null, model: "gpt-x", ...tokens(20) },
        },
      },
    ])
    .run();
  const report = await (await request()).json();
  expect(report.models).toEqual([
    { provider: "openai", model: "gpt-x", tokens5h: 20, tokens7d: 20 },
    { provider: "default", model: "child-model", tokens5h: 15, tokens7d: 15 },
  ]);
  expect(report.agents).toEqual([
    {
      agent: "claude",
      total: { tokens5h: 15, tokens7d: 15 },
      conversations: emptyTotals,
      subagents: { tokens5h: 15, tokens7d: 15 },
      appCalls: { ...emptyTotals, purposes: [] },
    },
    {
      agent: "codex",
      total: { tokens5h: 20, tokens7d: 20 },
      conversations: emptyTotals,
      subagents: { tokens5h: 20, tokens7d: 20 },
      appCalls: { ...emptyTotals, purposes: [] },
    },
  ]);
  expect(report.projects[0].conversations).toEqual([
    { conversationId: "chat", title: "chat", tokens5h: 35, tokens7d: 35 },
  ]);
});

it("アプリの AI 呼び出しはプロジェクトの合計に含めず、会話に結びつかない呼び出しはすべてのときだけ数える", async () => {
  seedConversation("chat");
  seedConversation("elsewhere", null, "empty");
  database.sqlite
    .prepare("UPDATE projects SET workspace_id=? WHERE id='empty'")
    .run("01J00000000000000000000001");
  database.db
    .insert(completionUsage)
    .values([
      appCall("in-chat", "title", 5, "chat"),
      appCall("elsewhere", "title", 30, "elsewhere"),
      appCall("category", "task_category", 5),
      appCall("unknown", "improvement_new", 1),
      appCall("lesson", "lesson_consolidate", 4),
      appCall("diff", "harness_diff", 3),
      ...[
        "group",
        "edits",
        "comment_reply",
        "failure_reply",
        "reapply_edits",
        "rebase",
        "criteria_update",
        "files",
        "comment_files",
        "failure_files",
        "reapply_files",
      ].map((k) =>
        appCall(`improvement-${k}`, k === "criteria_update" ? k : `improvement_${k}`, 2),
      ),
    ])
    .run();
  expect(await (await request("?workspaceId=" + workspaceId)).json()).toEqual({
    now,
    rateLimit: null,
    models: [{ provider: "default", model: "claude-small", tokens5h: 5, tokens7d: 5 }],
    agents: [
      {
        agent: "claude",
        total: { tokens5h: 5, tokens7d: 5 },
        conversations: emptyTotals,
        subagents: emptyTotals,
        appCalls: {
          tokens5h: 5,
          tokens7d: 5,
          purposes: [{ purpose: "title", tokens5h: 5, tokens7d: 5 }],
        },
      },
    ],
    projects: [],
  });
  const all = await (await request()).json();
  expect(all.projects).toEqual([]);
  expect(all.agents[0].appCalls.purposes).toEqual([
    { purpose: "title", tokens5h: 35, tokens7d: 35 },
    { purpose: "improvement", tokens5h: 22, tokens7d: 22 },
    { purpose: "task_category", tokens5h: 5, tokens7d: 5 },
    { purpose: "lesson_consolidate", tokens5h: 4, tokens7d: 4 },
    { purpose: "harness_diff", tokens5h: 3, tokens7d: 3 },
    { purpose: "other", tokens5h: 1, tokens7d: 1 },
  ]);
});

it("利用に 0 の行は返さず、解除したプロジェクトの会話は数えない", async () => {
  seedConversation("zero");
  seedConversation("removed-chat", null, "removed");
  turn("zero", 1, now, tokens(0));
  turn("removed-chat", 1, now, tokens(50));
  const response = await request();
  expect(await response.json()).toEqual({
    now,
    rateLimit: null,
    models: [],
    agents: [],
    projects: [],
  });
});

it("保存された超過利用と観測日時を返す", async () => {
  database.db
    .insert(settings)
    .values({
      key: "usage.rate_limit",
      value: {
        status: "rejected",
        resetsAt: now + hour,
        observedAt: now - 1,
        overageStatus: "allowed",
      },
    })
    .run();
  expect(await (await request()).json()).toEqual({
    now,
    rateLimit: {
      status: "rejected",
      resetsAt: now + hour,
      observedAt: now - 1,
      usingOverage: true,
    },
    models: [],
    agents: [],
    projects: [],
  });
});

function windowsRequest() {
  return createApp({
    build: "test",
    usage: createUsageDependencies(
      () => database,
      () => now,
    ),
  }).request("/api/usage/windows", undefined, incomingWith("127.0.0.1", 5000));
}

it("ランナーが保存した利用枠の最後の値を返す", async () => {
  const windows = {
    fiveHour: null,
    sevenDay: { percent: 78, resetsAt: 1_796_540_400_000 },
    observedAt: now - 1,
  };
  database.db.insert(settings).values({ key: "usage.windows", value: windows }).run();
  expect(await (await windowsRequest()).json()).toEqual({
    windows: { claude: windows, codex: null, "ollama-cloud": null, fireworks: null },
    providers: ["claude"],
    agents: ["claude"],
  });
});

it("登録中のプロジェクトの設定から利用枠の対象を決め、Ollama Cloud だけのプロジェクトでは claude を出さず、解除すると外す", async () => {
  const windows = {
    claude: { fiveHour: null, sevenDay: { percent: 78, resetsAt: 1 }, observedAt: now },
    codex: { fiveHour: { percent: 23, resetsAt: null }, sevenDay: null, observedAt: now },
    "ollama-cloud": {
      fiveHour: null,
      sevenDay: null,
      monthly: { percent: 27.5, resetsAt: now + 86400000 },
      observedAt: now,
    },
    fireworks: null,
  };
  database.db
    .insert(settings)
    .values([
      { key: usageWindowsKeys.claude, value: windows.claude },
      { key: usageWindowsKeys.codex, value: windows.codex },
      { key: "usage.windows.ollama-cloud", value: windows["ollama-cloud"] },
    ])
    .run();
  database.sqlite.exec(
    "UPDATE projects SET agent='claude', api_provider='ollama-cloud' WHERE id IN ('p','empty')",
  );
  expect(await (await windowsRequest()).json()).toEqual({
    windows,
    agents: [],
    providers: ["ollama-cloud"],
  });
  database.db
    .insert(projects)
    .values({
      workspaceId,
      id: "codex",
      name: "Codex",
      path: home + "/codex",
      defaultBranch: "main",
      agent: "codex",
    })
    .run();
  expect(await (await windowsRequest()).json()).toEqual({
    windows,
    agents: ["codex"],
    providers: ["codex", "ollama-cloud"],
  });
  database.sqlite.exec("UPDATE projects SET agent='claude', api_provider='default' WHERE id='p'");
  expect(await (await windowsRequest()).json()).toEqual({
    windows,
    agents: ["claude", "codex"],
    providers: ["claude", "codex", "ollama-cloud"],
  });
  database.sqlite.exec("UPDATE projects SET removed_at = 1 WHERE id='codex'");
  expect(await (await windowsRequest()).json()).toEqual({
    windows,
    agents: ["claude"],
    providers: ["claude", "ollama-cloud"],
  });
});

it("登録中のプロジェクトに Fireworks があると windows.fireworks を返し、providers に fireworks を加え、agents には加えない", async () => {
  const fireworks = {
    fiveHour: { percent: 2.9637631725, resetsAt: 1_798_222_064_000 },
    sevenDay: null,
    monthly: { percent: 105.7, resetsAt: 1_800_489_600_000 },
    observedAt: now,
  };
  database.db.insert(settings).values({ key: usageWindowsKeys.fireworks, value: fireworks }).run();
  database.sqlite.exec(
    "UPDATE projects SET agent='claude', api_provider='fireworks' WHERE id IN ('p','empty')",
  );
  expect(await (await windowsRequest()).json()).toEqual({
    windows: { claude: null, codex: null, "ollama-cloud": null, fireworks },
    agents: [],
    providers: ["fireworks"],
  });
  database.sqlite.exec("UPDATE projects SET api_provider='default' WHERE id='p'");
  expect(await (await windowsRequest()).json()).toEqual({
    windows: { claude: null, codex: null, "ollama-cloud": null, fireworks },
    agents: ["claude"],
    providers: ["claude", "fireworks"],
  });
});

it("同じセッションで接続先を往復しても、各番のトークンはその番のプロバイダーとモデルの行に 1 回ずつ加わる", async () => {
  seedConversation("chat");
  turn("chat", 1, now, tokens(10), {
    agent: "claude",
    apiProvider: "default",
    model: "same",
  });
  turn("chat", 2, now, tokens(20), {
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "same",
  });
  turn("chat", 3, now, tokens(30), {
    agent: "claude",
    apiProvider: "default",
    model: "same",
  });
  const report = await (await request()).json();
  expect(report.models).toEqual([
    { provider: "default", model: "same", tokens5h: 40, tokens7d: 40 },
    { provider: "ollama-cloud", model: "same", tokens5h: 20, tokens7d: 20 },
  ]);
  expect(report.agents[0].total).toEqual({ tokens5h: 60, tokens7d: 60 });
});
