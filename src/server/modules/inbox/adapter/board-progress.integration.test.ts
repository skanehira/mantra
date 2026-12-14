import { startRunnerApp } from "../../../../runner/app";
import { ScriptedAgent } from "../../../../runner/modules/conversation/adapter/scripted-agent";
import { copyTimelineEntries } from "../../../../runner/modules/conversation/adapter/sqlite-conversation-store";
import { testEnvironment } from "../../../../test/directories";
import { progressResponseSchema, type TimelineEntry } from "../../../../shared/progress/schema";
import { seedTimelineImport } from "../../../../shared/progress/test-helpers";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  conversationEvents,
  conversations,
  issues,
  projects,
  timelineSummaries,
} from "../../../../shared/db/schema";
import { ManualClock } from "../../../../test/manual-clock";
import { readRecordedTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { replayTimeline } from "../../../../shared/progress/timeline-replay";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { inboxResponseSchema } from "../../../../shared/inbox/schema";
import { createApp } from "../../../app";
import { createProgressRepository } from "../../conversation/adapter/progress-repository";
import { incomingWith } from "../../identity/test-support";
import { createInboxRepository } from "./inbox-repository";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  database.db
    .insert(projects)
    .values({ workspaceId: "w", id: "p", name: "shop-api", path: "/p", defaultBranch: "main" })
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

const add = (id: string, parent: string | null, status: string, weight = 1) => ({
  op: "add",
  id,
  ...(parent === null ? {} : { parent }),
  title: id,
  status,
  weight,
});
function writeTimeline(id: string) {
  seedTimelineImport(database.db, id, {
    journal: [
      {
        at: 1,
        toolUseId: "t1",
        ops: [
          add("done-tree", null, "completed"),
          add("tree", null, "in_progress"),
          add("a", "tree", "completed", 3),
          add("b", "tree", "in_progress", 5),
        ],
      },
    ],
    reports: [],
  });
  copyTimelineEntries(database.sqlite);
}
function boardApp() {
  return createApp({
    build: "test",
    inbox: { repository: createInboxRepository(() => database.db), resetTime: () => "" },
    progress: {
      repository: createProgressRepository(database.db, database.sqlite),
    },
  });
}

async function implementingCards() {
  const app = boardApp();
  const body = inboxResponseSchema.parse(
    await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  return body.columns
    .find((c) => c.name === "implementing")
    ?.cards.map((c) => [c.key, c.sign, c.progress, c.tree]);
}

it("（US-078）実装中の issue のカードは、担当の会話の保存したタイムラインから、進行中の木の割合と、進行中のタスクの題名と木を足した時刻を返す", async () => {
  database.db
    .insert(issues)
    .values({
      id: "i",
      projectId: "p",
      number: 43,
      title: "注文 CSV",
      state: "implementing",
      createdAt: 10,
      updatedAt: 10,
    })
    .run();
  database.db
    .insert(conversations)
    .values({
      id: "impl",
      projectId: "p",
      kind: "impl",
      issueId: "i",
      cwd: "/p",
      sessionId: "session",
      runState: "working",
    })
    .run();
  writeTimeline("impl");
  expect(await implementingCards()).toEqual([
    ["issue:i", "working", 37.5, { task: "b", startedAt: 1 }],
  ]);
});

it("（US-002）issue を作らずに会話で実装を頼み、AI が実装を始めたことを知らせると、その会話のカードは実装中のカラムに作業中として出て、タイムラインの木の割合を返す", async () => {
  const runner = await startRunnerApp({
    database,
    agent: new ScriptedAgent({ rules: [] }),
    clock: new ManualClock(1),
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    for (const id of ["chat", "summary-only"])
      database.db
        .insert(conversations)
        .values({
          id,
          projectId: "p",
          kind: "chat",
          cwd: "/p",
          sessionId: id,
          runState: "working",
          stage: "implement",
          stageChangedAt: 10,
        })
        .run();
    runner.runtime.record("chat", [
      {
        type: "tool_use",
        payload: {
          name: "mcp__sukuna__timeline_tasks",
          tool_use_id: "plan",
          parent_tool_use_id: null,
          input: {
            ops: [
              add("done-tree", null, "completed"),
              add("tree", null, "in_progress"),
              add("a", "tree", "completed", 3),
              add("b", "tree", "in_progress", 5),
            ],
          },
        },
      },
      {
        type: "tool_result",
        payload: { tool_use_id: "plan", is_error: false, content: "", truncated: false, bytes: 0 },
      },
    ]);
    database.db
      .insert(timelineSummaries)
      .values({
        conversationId: "summary-only",
        completed: 0.5,
        task: "要約だけの作業",
        startedAt: 3,
      })
      .run();
    expect(await implementingCards()).toEqual([
      ["conversation:summary-only", "working", 50, { task: "要約だけの作業", startedAt: 3 }],
      ["conversation:chat", "working", 37.5, { task: "b", startedAt: 1 }],
    ]);
  } finally {
    await runner.shutdown();
  }
});

it("移行済みの計画の更新前後で、一覧と同じ会話の進捗が一致する", async () => {
  const agent = new ScriptedAgent({
    rules: [
      {
        match: "^更新$",
        steps: [
          {
            tool: "mcp__sukuna__timeline_tasks",
            input: { ops: [{ op: "update", id: "b", done: [4, 5] }] },
          },
          { hold: true },
        ],
      },
    ],
  });
  const runner = await startRunnerApp({
    database,
    agent,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const id = "migrated-implementation";
    database.db
      .insert(issues)
      .values({
        id: "migration-issue",
        projectId: "p",
        number: 44,
        title: "注文 CSV",
        state: "implementing",
        createdAt: 10,
        updatedAt: 10,
      })
      .run();
    database.db
      .insert(conversations)
      .values({
        id,
        projectId: "p",
        issueId: "migration-issue",
        kind: "impl",
        cwd: "/p",
        sessionId: "session",
        runState: "idle",
      })
      .run();
    writeTimeline(id);
    const percentages = async () => {
      const response = await boardApp().request(
        `/api/conversations/${id}/progress`,
        {},
        incomingWith("127.0.0.1", 1234),
      );
      const { timeline } = progressResponseSchema.parse(await response.json());
      return [
        (await implementingCards())?.find(([key]) => key === "issue:migration-issue")?.[2],
        (timeline?.trees.find(({ id }) => id === "tree")?.completed ?? -1) * 100,
      ];
    };
    expect(await percentages()).toEqual([37.5, 37.5]);
    (
      await runner.runtime.send(id, { text: "更新", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(percentages).toEqual([87.5, 87.5]);
  } finally {
    await runner.shutdown();
  }
});

it("（US-069）更新前に計画を立てていた会話は、更新したあとも、タイムラインと一覧に更新前と同じ計画と進捗が出る", async () => {
  const call = (seq: number, toolUseId: string, name: string, ops: object[], parent?: string) => ({
    seq,
    type: "tool_use",
    createdAt: seq * 10,
    payload: { name, tool_use_id: toolUseId, input: { ops }, parent_tool_use_id: parent ?? null },
  });
  const result = (seq: number, toolUseId: string) => ({
    seq,
    type: "tool_result",
    createdAt: seq * 10,
    payload: { tool_use_id: toolUseId, is_error: false },
  });
  const app = "mcp__sukuna__timeline_tasks";
  const records = {
    forked: {
      seed: [
        {
          at: 1,
          toolUseId: "parent-plan",
          agentId: "parent-agent",
          ops: [add("tree", null, "in_progress")],
        },
        { at: 2, toolUseId: "parent-task", ops: [add("a", "tree", "completed")] },
        { at: 3, toolUseId: "parent-next", ops: [add("c", "tree", "pending")] },
      ],
      events: [
        result(1, "app"),
        call(2, "app", app, [
          { op: "update", id: "c", status: "completed" },
          add("b", "tree", "in_progress"),
        ]),
      ],
    },
    imported: {
      journal: [
        { at: 5, toolUseId: "later", ops: [{ op: "update", id: "a", status: "completed" }] },
        {
          at: 2,
          toolUseId: "first",
          ops: [add("tree", null, "in_progress"), add("a", "tree", "in_progress")],
        },
      ],
      events: [
        call(1, "legacy", "mcp__timeline__timeline_tasks", [add("ignored", null, "pending")]),
        result(2, "legacy"),
        call(3, "app", app, [add("b", "tree", "in_progress", 3)]),
        result(4, "app"),
      ],
    },
    legacy: {
      events: [
        call(1, "old", "timeline_tasks", [add("tree", null, "in_progress")]),
        call(2, "older", "mcp__timeline__timeline_tasks", [add("a", "tree", "completed")]),
        result(3, "older"),
        result(4, "old"),
        call(5, "app", app, [add("b", "tree", "in_progress")], "agent-request"),
        {
          seq: 6,
          type: "subagent_started",
          createdAt: 60,
          payload: { task_id: "child-agent", agent_tool_use_id: "agent-request" },
        },
        result(7, "app"),
        call(8, "unanswered", app, [add("c", "tree", "pending")]),
      ],
    },
  };
  for (const [id, record] of Object.entries(records)) {
    database.db
      .insert(conversations)
      .values({
        id,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        sessionId: id,
        runState: "working",
        stage: "implement",
        stageChangedAt: 10,
        timelineSeed: "seed" in record ? (record.seed as TimelineEntry[]) : null,
      })
      .run();
    database.db
      .insert(conversationEvents)
      .values(record.events.map((event) => ({ conversationId: id, ...event })))
      .run();
    if ("journal" in record) seedTimelineImport(database.db, id, { journal: record.journal });
  }
  const timelines = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(records).map(async (id) => {
          const response = await boardApp().request(
            `/api/conversations/${id}/progress`,
            {},
            incomingWith("127.0.0.1", 1234),
          );
          return [id, progressResponseSchema.parse(await response.json()).timeline] as const;
        }),
      ),
    );
  const before = Object.fromEntries(
    [...readRecordedTimelinePlans(database.sqlite)].map(([id, journal]) => [
      id,
      { ...replayTimeline({ journal }), comments: [], unresolvedComments: [] },
    ]),
  );

  copyTimelineEntries(database.sqlite);
  copyTimelineEntries(database.sqlite);

  const after = await timelines();
  expect(after).toEqual(before);
  expect(
    Object.fromEntries(
      Object.entries(after).map(([id, timeline]) => [
        id,
        {
          tasks: timeline?.tasks.map(({ id }) => id),
          agents: timeline?.history.map(({ taskId, agentId }) => [taskId, agentId]),
        },
      ]),
    ),
  ).toEqual({
    forked: {
      tasks: ["tree", "a", "c", "b"],
      agents: [
        ["tree", null],
        ["b", null],
        ["tree", null],
        ["c", null],
        ["tree", null],
        ["c", null],
        ["tree", null],
        ["a", null],
        ["tree", "parent-agent"],
      ],
    },
    imported: {
      tasks: ["tree", "a", "b"],
      agents: [
        ["tree", null],
        ["b", null],
        ["tree", null],
        ["a", null],
        ["a", null],
        ["tree", null],
      ],
    },
    legacy: {
      tasks: ["tree", "a", "b"],
      agents: [
        ["tree", "child-agent"],
        ["b", "child-agent"],
        ["tree", null],
        ["a", null],
        ["tree", null],
      ],
    },
  });
  expect(await implementingCards()).toEqual([
    ["conversation:legacy", "working", 50, { task: "b", startedAt: 10 }],
    ["conversation:imported", "working", 25, { task: "b", startedAt: 2 }],
    ["conversation:forked", "working", (2 / 3) * 100, { task: "b", startedAt: 1 }],
  ]);
});
