import type { UsageTotals } from "../../../../shared/api/usage";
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
  issues,
  projects,
  workspaces,
  settings,
} from "../../../../shared/db/schema";
import { usageWindowsKeys } from "../../../../shared/status-line";
import { newIssue } from "../../../../shared/issue/rules";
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

function seedConversation(
  id: string,
  parent: string | null = null,
  issueId: string | null = null,
  projectId = "p",
) {
  database.db
    .insert(conversations)
    .values({
      id,
      projectId,
      kind: parent ? "thread" : "chat",
      issueId,
      parentConversationId: parent,
      cwd: home,
    })
    .run();
}
function turn(
  conversationId: string,
  seq: number,
  createdAt: number,
  input: number,
  cost: number | null,
  otherTokens = { output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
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
        usage: {
          input_tokens: input,
          ...otherTokens,
        },
        cost_usd: cost,
        duration_ms: 40,
        permission_denials: 0,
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

const unused = { tokens5h: 0, tokens7d: 0, costUsd7d: null };
function conversationOnly(agent: string, totals: UsageTotals) {
  return {
    agent,
    total: totals,
    conversations: totals,
    subagents: unused,
    appCalls: { ...unused, purposes: [] },
  };
}

it("期間の境界にある番とスレッドを元のissueに数え、累計料金の差だけを集計する", async () => {
  database.db
    .insert(issues)
    .values({ ...newIssue("i", "p", 7, 1, false), title: "在庫の整理" })
    .run();
  seedConversation("main", null, "i");
  seedConversation("thread", "main");
  seedConversation("nested", "thread");
  seedConversation("ordinary");
  seedConversation("historical", null, null, "removed");
  turn("main", 1, now - 7 * 24 * hour - 1, 101, 4);
  turn("main", 2, now - 7 * 24 * hour, 4, 5);
  turn("main", 3, now - 5 * hour - 1, 8, 7);
  turn("main", 4, now - 5 * hour, 16, 8);
  turn("thread", 1, now - hour, 24, 3);
  turn("nested", 1, now - 2 * hour, 1, 1);
  turn("ordinary", 1, now - 2 * hour, 2, 2);
  turn("historical", 1, now - 2 * hour, 48, 4);
  const response = await request();
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: {
      now,
      rateLimit: null,
      agents: [conversationOnly("claude", { tokens5h: 67, tokens7d: 91, costUsd7d: 10 })],
      projects: [
        {
          projectId: "p",
          name: "在庫",
          total: { tokens5h: 67, tokens7d: 91, costUsd7d: 10 },
          issues: [
            {
              issueId: "i",
              number: 7,
              title: "在庫の整理",
              tokens5h: 59,
              tokens7d: 83,
              costUsd7d: 8,
            },
          ],
          withoutIssue: { tokens5h: 8, tokens7d: 8, costUsd7d: 2 },
        },
      ],
    },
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
  const response = await request();
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: {
      now,
      agents: [],
      projects: [],
      rateLimit: {
        status: "rejected",
        resetsAt: now + hour,
        observedAt: now - 1,
        usingOverage: true,
      },
    },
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
  const response = await windowsRequest();
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: { windows: { claude: windows, codex: null }, agents: ["claude"] },
  });
});

it("保存済みの利用枠を返し、登録を解除すると対象のエージェントだけを一覧から外す", async () => {
  const windows = {
    claude: {
      fiveHour: null,
      sevenDay: { percent: 78, resetsAt: 1_796_540_400_000 },
      observedAt: now - 1,
    },
    codex: {
      fiveHour: { percent: 23, resetsAt: null },
      sevenDay: null,
      observedAt: now,
    },
  };
  database.db
    .insert(settings)
    .values([
      { key: usageWindowsKeys.claude, value: windows.claude },
      { key: usageWindowsKeys.codex, value: windows.codex },
      { key: "default_agent", value: "claude" },
    ])
    .run();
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

  const joined = await windowsRequest();
  expect({ status: joined.status, value: await joined.json() }).toEqual({
    status: 200,
    value: { windows, agents: ["claude", "codex"] },
  });

  database.sqlite.prepare("UPDATE projects SET removed_at = ? WHERE id = 'codex'").run(now);
  const removed = await windowsRequest();

  expect({ status: removed.status, value: await removed.json() }).toEqual({
    status: 200,
    value: { windows, agents: ["claude"] },
  });
});

it("利用枠をまだ受け取っていなければ各エージェントの利用枠を null で返す", async () => {
  const response = await windowsRequest();
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: { windows: { claude: null, codex: null }, agents: ["claude"] },
  });
});

it("default_agent のキーが無ければ、解除していないプロジェクトのいちばん多い保存したエージェントで、利用枠を出すエージェントを決める", async () => {
  database.sqlite.exec("UPDATE projects SET agent='codex' WHERE id='p'");
  database.sqlite.exec("UPDATE projects SET agent='codex' WHERE id='removed'");

  const response = await windowsRequest();

  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: { windows: { claude: null, codex: null }, agents: ["codex"] },
  });
});

it("料金が null の番を挟むと、トークンには含め、料金の差は直前に料金があった番から求める", async () => {
  seedConversation("main");
  turn("main", 1, now - 8 * 24 * hour, 100, 3);
  turn("main", 2, now - hour, 5, null);
  turn("main", 3, now, 1, 4);

  const response = await request();

  const totals = { tokens5h: 18, tokens7d: 18, costUsd7d: 1 };
  expect({ status: response.status, value: await response.json() }).toEqual({
    status: 200,
    value: {
      now,
      rateLimit: null,
      agents: [conversationOnly("claude", totals)],
      projects: [{ projectId: "p", name: "在庫", total: totals, issues: [], withoutIssue: totals }],
    },
  });
});

it("同じエージェントに戻したあとの累計料金は切り替え前の累計との差を取らない", async () => {
  seedConversation("switched");
  turn("switched", 1, now - hour, 4, 8);
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "switched",
        seq: 2,
        createdAt: now - hour,
        type: "agent_changed",
        payload: { from: "claude", to: "codex" },
      },
      {
        conversationId: "switched",
        seq: 4,
        createdAt: now - hour,
        type: "agent_changed",
        payload: { from: "codex", to: "claude" },
      },
    ])
    .run();
  turn("switched", 3, now - hour, 4, null);
  turn("switched", 5, now - hour, 4, 2);
  turn("switched", 6, now - hour, 4, 5);

  const response = await request();
  expect(await response.json()).toMatchObject({
    projects: [{ projectId: "p", total: { tokens5h: 40, tokens7d: 40, costUsd7d: 13 } }],
  });
});

it("DeepSeek Harness の番は利用量を集計せず、切り替え前の番は残す", async () => {
  seedConversation("chat");
  turn("chat", 1, now, 5, 1);
  const before = await (await request()).json();
  turn("chat", 2, now, 500, 25);
  database.sqlite
    .prepare(
      "UPDATE conversation_events SET payload=json_set(payload,'$.agent',json_object('agent','dsh','model','v4','effort',null,'apiProvider','spark')) WHERE seq=2",
    )
    .run();
  expect(await (await request()).json()).toEqual(before);
});

function call(id: string, purpose: string, input: number, conversationId: string | null = null) {
  return {
    id,
    agent: "claude" as const,
    purpose,
    conversationId,
    inputTokens: input,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    costUsd: 0.25,
    createdAt: now,
  };
}

function subagentEnd(task: string) {
  return {
    task_id: task,
    run_id: null,
    agent_tool_use_id: "launch",
    status: "completed",
    summary: "",
    truncated: false,
    usage: { total_tokens: 9000, tool_uses: 3, duration_ms: 200 },
    tokens: {
      agent: "claude",
      input_tokens: 1,
      output_tokens: 2,
      cache_creation_input_tokens: 3,
      cache_read_input_tokens: 4,
    },
  };
}

it("利用量の読み取りは最上位の会話の所属で絞り、DeepSeek Harness の番を外す", () => {
  database.sqlite
    .prepare("UPDATE projects SET workspace_id=? WHERE id='empty'")
    .run("01J00000000000000000000001");
  seedConversation("root");
  seedConversation("thread", "root", null, "empty");
  seedConversation("nested", "thread");
  seedConversation("other", null, null, "empty");
  seedConversation("otherThread", "other");
  seedConversation("removed", null, null, "removed");
  database.sqlite.exec("UPDATE conversations SET agent='dsh' WHERE id='thread'");
  for (const id of ["nested", "otherThread", "removed"]) {
    turn(id, 1, now, 10, 2);
    database.db
      .insert(conversationEvents)
      .values({
        conversationId: id,
        seq: 2,
        createdAt: now,
        type: "subagent_ended",
        payload: subagentEnd(id),
      })
      .run();
  }
  turn("root", 1, now, 0, null);
  turn("thread", 1, now - 1, 3, 1);
  turn("thread", 2, now, 5, 3);
  turn("thread", 3, now, 0, null);
  database.sqlite.exec(`
    UPDATE conversation_events SET payload=json_set(payload, '$.agent', json_object('agent','dsh','model',null,'effort',null))
      WHERE conversation_id='root';
    UPDATE conversation_events SET payload=json_set(payload, '$.agent', json_object('agent','claude','model',null,'effort',null))
      WHERE conversation_id='thread' AND seq IN (1,2);
  `);
  database.db
    .insert(completionUsage)
    .values([
      { ...call("dsh", "title", 3, "thread"), agent: "dsh", costUsd: null },
      call("other", "title", 1, "otherThread"),
      call("removed", "title", 1, "removed"),
      call("global", "task_category", 1),
    ])
    .run();

  const deps = createUsageDependencies(() => database);
  const read = (workspace?: string) =>
    deps.read(
      now,
      now,
      ({ events, calls }) => ({
        events: Array.from(events, ({ conversationId, type, previousCost }) => [
          conversationId,
          type,
          previousCost,
        ]),
        calls: Array.from(calls, (row) => row.conversationId).sort((a, b) =>
          (a ?? "").localeCompare(b ?? ""),
        ),
      }),
      workspace,
    );

  expect(read(workspaceId)).toEqual({
    events: [
      ["nested", "turn_end", null],
      ["nested", "subagent_ended", null],
      ["thread", "turn_end", 1],
    ],
    calls: ["thread"],
  });
  expect(read()).toEqual({
    events: [
      ["nested", "turn_end", null],
      ["nested", "subagent_ended", null],
      ["otherThread", "turn_end", null],
      ["otherThread", "subagent_ended", null],
      ["thread", "turn_end", 1],
    ],
    calls: [null, "otherThread", "thread"],
  });
});

it("スレッドのサブエージェントを終了時刻で元の issue に加え、アプリの呼び出しはエージェントにだけ加える", async () => {
  database.db
    .insert(issues)
    .values({ ...newIssue("i", "p", 8, 1, false), title: "出庫" })
    .run();
  seedConversation("root", null, "i");
  seedConversation("thread", "root");
  seedConversation("elsewhere", null, null, "empty");
  database.sqlite
    .prepare("UPDATE projects SET workspace_id=? WHERE id='empty'")
    .run("01J00000000000000000000001");
  turn("root", 1, now, 4, 3);
  const week = 7 * 24 * hour;
  database.db
    .insert(conversationEvents)
    .values(
      [week + 1, week, 5 * hour + 1, 5 * hour, 1, 0].map((age, i) => ({
        conversationId: "thread",
        seq: i + 1,
        createdAt: now - age,
        type: "subagent_ended",
        payload: {
          ...subagentEnd(String(i)),
          ...(i === 4 ? { tokens: null } : i === 5 ? { tokens: undefined } : {}),
        },
      })),
    )
    .run();
  database.db
    .insert(completionUsage)
    .values([
      call("elsewhere", "title", 30, "elsewhere"),
      {
        ...call("a", "title", 1, "thread"),
        outputTokens: 2,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 4,
        createdAt: now - 5 * hour,
      },
      { ...call("b", "timeline_report", 10, "root"), createdAt: now - week },
      { ...call("c", "lesson_extract", 50, "root"), createdAt: now - week - 1 },
      { ...call("d", "lesson_extract", 60, "root"), createdAt: now + 1 },
      { ...call("e", "lesson_extract", 1, "root"), createdAt: now - 5 * hour - 1 },
    ])
    .run();
  const project = { tokens5h: 20, tokens7d: 40, costUsd7d: 3 };
  expect(await (await request("?workspaceId=" + workspaceId)).json()).toEqual({
    now,
    rateLimit: null,
    agents: [
      {
        agent: "claude",
        total: { tokens5h: 30, tokens7d: 61, costUsd7d: 3.75 },
        conversations: { tokens5h: 10, tokens7d: 10, costUsd7d: 3 },
        subagents: { tokens5h: 10, tokens7d: 30, costUsd7d: null },
        appCalls: {
          tokens5h: 10,
          tokens7d: 21,
          costUsd7d: 0.75,
          purposes: [
            { purpose: "title", tokens5h: 10, tokens7d: 10, costUsd7d: 0.25 },
            { purpose: "timeline_report", tokens5h: 0, tokens7d: 10, costUsd7d: 0.25 },
            { purpose: "lesson_extract", tokens5h: 0, tokens7d: 1, costUsd7d: 0.25 },
          ],
        },
      },
    ],
    projects: [
      {
        projectId: "p",
        name: "在庫",
        total: project,
        issues: [{ issueId: "i", number: 8, title: "出庫", ...project }],
        withoutIssue: unused,
      },
    ],
  });
});

it("会話のない呼び出しはすべてのときだけ用途別にまとめ、解除済みの会話はどちらでも数えない", async () => {
  seedConversation("removed", null, null, "removed");
  database.db
    .insert(completionUsage)
    .values([
      call("removed", "title", 900, "removed"),
      call("category", "task_category", 5),
      call("unknown", "improvement_new", 1),
      call("lesson", "lesson_consolidate", 4),
      call("diff", "harness_diff", 3),
      ...["files", "edits", "issue", "criteria", "check"].map((k) =>
        call(k, "improvement_" + k, 2),
      ),
    ])
    .run();
  expect(await (await request("?workspaceId=" + workspaceId)).json()).toEqual({
    now,
    rateLimit: null,
    agents: [],
    projects: [],
  });
  const total = { tokens5h: 23, tokens7d: 23, costUsd7d: 2.25 };
  expect(await (await request()).json()).toEqual({
    now,
    rateLimit: null,
    projects: [],
    agents: [
      {
        agent: "claude",
        total,
        conversations: unused,
        subagents: unused,
        appCalls: {
          ...total,
          purposes: [
            { purpose: "improvement", tokens5h: 10, tokens7d: 10, costUsd7d: 1.25 },
            { purpose: "task_category", tokens5h: 5, tokens7d: 5, costUsd7d: 0.25 },
            { purpose: "lesson_consolidate", tokens5h: 4, tokens7d: 4, costUsd7d: 0.25 },
            { purpose: "harness_diff", tokens5h: 3, tokens7d: 3, costUsd7d: 0.25 },
            { purpose: "other", tokens5h: 1, tokens7d: 1, costUsd7d: 0.25 },
          ],
        },
      },
    ],
  });
});

it("料金が分かる番が 0 ドルでも同じ issue の料金に数え、利用量がすべて 0 の行は返さない", async () => {
  database.db
    .insert(issues)
    .values([
      { ...newIssue("i", "p", 1, 1, false), title: "出庫" },
      { ...newIssue("j", "p", 2, 2, false), title: "棚卸" },
    ])
    .run();
  seedConversation("codex", null, "i");
  database.sqlite.exec("UPDATE conversations SET agent='codex' WHERE id='codex'");
  turn("codex", 1, now, 14, null);
  seedConversation("local", null, "i");
  seedConversation("idle", null, "j");
  seedConversation("another", null, null, "empty");
  for (const id of ["local", "idle", "another"]) {
    turn(id, 1, now, 0, 0, {
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    });
  }

  const total = { tokens5h: 20, tokens7d: 20, costUsd7d: 0 };
  expect(await (await request()).json()).toEqual({
    now,
    rateLimit: null,
    agents: [conversationOnly("codex", { ...total, costUsd7d: null })],
    projects: [
      {
        projectId: "p",
        name: "在庫",
        total,
        issues: [{ issueId: "i", number: 1, title: "出庫", ...total }],
        withoutIssue: unused,
      },
    ],
  });
});

it("番のエージェントを優先し、未記録なら会話の今の値を使い、料金のない行は null にする", async () => {
  seedConversation("legacy");
  database.sqlite.exec("UPDATE conversations SET agent='codex' WHERE id='legacy'");
  seedConversation("changed");
  turn("legacy", 1, now, 1, null);
  turn("changed", 1, now, 2, null);
  database.sqlite.exec(
    "UPDATE conversation_events SET payload=json_set(payload,'$.agent',json_object('agent','codex','model','v','effort',null,'apiProvider',null)) WHERE conversation_id='changed'",
  );
  database.db
    .insert(completionUsage)
    .values([
      { ...call("dsh", "title", 4, "changed"), agent: "dsh", costUsd: null },
      call("claude", "title", 0),
    ])
    .run();
  const project = { tokens5h: 15, tokens7d: 15, costUsd7d: null };
  const app = { tokens5h: 4, tokens7d: 4, costUsd7d: null };
  const charge = { tokens5h: 0, tokens7d: 0, costUsd7d: 0.25 };
  expect(await (await request()).json()).toEqual({
    now,
    rateLimit: null,
    projects: [{ projectId: "p", name: "在庫", total: project, issues: [], withoutIssue: project }],
    agents: [
      {
        agent: "claude",
        total: charge,
        conversations: unused,
        subagents: unused,
        appCalls: { ...charge, purposes: [] },
      },
      conversationOnly("codex", project),
      {
        agent: "dsh",
        total: app,
        conversations: unused,
        subagents: unused,
        appCalls: { ...app, purposes: [{ purpose: "title", ...app }] },
      },
    ],
  });
});
