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
  projects,
  timelineEntries,
  timelineSummaries,
} from "../../../../shared/db/schema";
import { ulid } from "ulid";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../../../shared/db/schema";
import { ManualClock } from "../../../../test/manual-clock";
import { readRecordedTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { replayTimeline } from "../../../../shared/progress/timeline-replay";
import { recordDoneWork } from "../../../../shared/progress/done-work";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { inboxResponseSchema } from "../../../../shared/inbox/schema";
import { createApp } from "../../../app";
import { createProgressRepository } from "../../conversation/adapter/progress-repository";
import { createLifecycleRepository } from "../../conversation/adapter/lifecycle-repository";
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
    .find((c) => c.name === "implement")
    ?.cards.map((c) => [c.key, c.sign, c.progress, c.tree]);
}

it("（US-002）会話で実装を頼み、AI が実装を始めたことを知らせると、その会話のカードは実装のカラムに作業中として出て、タイムラインの木の割合を返す", async () => {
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
          name: "mcp__mantra__timeline_tasks",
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

it("（US-002）完了のカードの作業にかかった時間は、タイムラインに時間の分かるタスクがあれば子の無いタスクの作業時間の合計になり、無ければ会話を始めてから完了するまでの時間になる", async () => {
  const minute = 60_000;
  const created = 1_700_000_000_000;
  const withTimeline = ulid(created);
  const withoutTimeline = ulid(created + 60_000);
  const parentOnly = ulid(created + 120_000);
  const designWorking = ulid(created + 180_000);
  const noCreatedTime = "closed-no-ulid";
  const doneAt = created + 90 * minute;
  const closedAt = created + 60_000 + 45 * minute;
  database.db
    .insert(conversations)
    .values([
      {
        id: withTimeline,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: doneAt,
      },
      {
        id: withoutTimeline,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: closedAt,
        stageManual: true,
      },
      {
        id: parentOnly,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: created + 120_000 + 30 * minute,
        stageManual: true,
      },
      {
        id: designWorking,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "working",
        stage: "design_completed",
        stageChangedAt: created + 180_000 + 30 * minute,
      },
      {
        id: noCreatedTime,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: created + 1_000,
        stageManual: true,
      },
    ])
    .run();
  const entry = (conversationId: string, seq: number, at: number, ops: unknown[]) => ({
    conversationId,
    phase: 1,
    seq,
    at,
    toolUseId: `call-${seq}`,
    ops,
  });
  const minuteAt = (offset: number) => created + offset * minute;
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: withTimeline,
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: minuteAt(5),
      },
      {
        conversationId: withTimeline,
        seq: 2,
        type: "question",
        payload: { request_id: "q1", questions: [] },
        createdAt: minuteAt(8),
      },
      {
        conversationId: withTimeline,
        seq: 3,
        type: "answer",
        payload: { request_id: "q1", answers: {}, as_message: false },
        createdAt: minuteAt(10),
      },
      {
        conversationId: withTimeline,
        seq: 4,
        type: "stopped",
        payload: { reason: "user" },
        createdAt: minuteAt(12),
      },
      {
        conversationId: withTimeline,
        seq: 5,
        type: "resumed",
        payload: { by: "developer" },
        createdAt: minuteAt(14),
      },
      {
        conversationId: withTimeline,
        seq: 6,
        type: "user_message",
        payload: { origin: "developer", text: "続き" },
        createdAt: minuteAt(16),
      },
      {
        conversationId: withTimeline,
        seq: 7,
        type: "turn_end",
        payload: {},
        createdAt: minuteAt(20),
      },
      {
        conversationId: withTimeline,
        seq: 8,
        type: "user_message",
        payload: { origin: "developer", text: "後片付け" },
        createdAt: minuteAt(80),
      },
      {
        conversationId: withTimeline,
        seq: 9,
        type: "permission_request",
        payload: { request_id: "r1" },
        createdAt: minuteAt(84),
      },
      {
        conversationId: withTimeline,
        seq: 10,
        type: "permission_decision",
        payload: { request_id: "r1" },
        createdAt: minuteAt(86),
      },
    ])
    .run();
  database.db
    .insert(timelineEntries)
    .values([
      entry(withTimeline, 1, created, [
        { op: "add", id: "parent", title: "まとめる", status: "in_progress" },
        { op: "add", id: "a", parent: "parent", title: "調べる", status: "pending" },
        { op: "add", id: "b", parent: "parent", title: "実装", status: "pending" },
        { op: "add", id: "c", title: "後片付け", status: "pending" },
        { op: "add", id: "d", title: "遅れて完了", status: "pending" },
        { op: "add", id: "e", title: "未着手", status: "pending" },
      ]),
      entry(withTimeline, 2, created + 5 * minute, [
        { op: "update", id: "b", status: "in_progress" },
      ]),
      entry(withTimeline, 3, created + 10 * minute, [
        { op: "update", id: "a", status: "in_progress" },
      ]),
      entry(withTimeline, 4, created + 25 * minute, [
        { op: "update", id: "b", status: "completed" },
      ]),
      entry(withTimeline, 5, created + 80 * minute, [
        { op: "update", id: "d", status: "in_progress" },
      ]),
      entry(withTimeline, 6, created + 100 * minute, [
        { op: "update", id: "c", status: "in_progress" },
      ]),
      entry(withTimeline, 7, created + 120 * minute, [
        { op: "update", id: "d", status: "completed" },
      ]),
      entry(parentOnly, 1, created + 120_000, [
        { op: "add", id: "p", title: "親", status: "in_progress" },
        { op: "add", id: "child", parent: "p", title: "子", status: "pending" },
      ]),
    ])
    .run();
  for (const id of [withTimeline, withoutTimeline, parentOnly, designWorking, noCreatedTime]) {
    expect(recordDoneWork(database.sqlite, id)).toBe(true);
  }
  expect(
    database.sqlite
      .prepare(
        "SELECT conversation_id AS id, completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work ORDER BY conversation_id",
      )
      .all(),
  ).toEqual(
    expect.arrayContaining([
      { id: withTimeline, completedAt: doneAt, workDurationMs: 31 * minute },
      { id: withoutTimeline, completedAt: closedAt, workDurationMs: null },
    ]),
  );
  const board = inboxResponseSchema.parse(
    await (await boardApp().request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  const durations = Object.fromEntries(
    (board.columns.find(({ name }) => name === "done")?.cards ?? []).map((card) => [
      card.id,
      card.workDurationMs,
    ]),
  );
  expect(durations).toEqual({
    [withTimeline]: 31 * minute,
    [withoutTimeline]: 45 * minute,
    [parentOnly]: 30 * minute,
    [designWorking]: 30 * minute,
    [noCreatedTime]: null,
  });
});

it("移行済みの計画の更新前後で、一覧と同じ会話の進捗が一致する", async () => {
  const agent = new ScriptedAgent({
    rules: [
      {
        match: "^更新$",
        steps: [
          {
            tool: "mcp__mantra__timeline_tasks",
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
      .insert(conversations)
      .values({
        id,
        projectId: "p",
        kind: "chat",
        stage: "implement",
        stageChangedAt: 10,
        cwd: "/p",
        sessionId: "session",
        runState: "working",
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
      const board = inboxResponseSchema.parse(
        await (await boardApp().request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
      );
      return [
        board.columns.flatMap((column) => column.cards).find((card) => card.id === id)?.progress ??
          null,
        (timeline?.trees.find(({ id }) => id === "tree")?.completed ?? -1) * 100,
      ];
    };
    expect(await percentages()).toEqual([37.5, 37.5]);
    (
      await runner.runtime.send(id, {
        text: "更新",
        images: [],
        origin: "developer",
        interrupt: true,
      })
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
  const app = "mcp__mantra__timeline_tasks";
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

  const withoutWorkTime = (timeline: Awaited<ReturnType<typeof timelines>>[string]) =>
    timeline === null
      ? null
      : {
          ...timeline,
          tasks: timeline.tasks.map(
            ({ workTimeMs: _workTimeMs, growingSince: _growingSince, ...task }) => task,
          ),
        };
  const after = await timelines();
  expect(
    Object.fromEntries(
      Object.entries(after).map(([id, timeline]) => [id, withoutWorkTime(timeline)]),
    ),
  ).toEqual(
    Object.fromEntries(
      Object.entries(before).map(([id, timeline]) => [id, withoutWorkTime(timeline)]),
    ),
  );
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

it("同じ一覧を続けて取得しても closed=all で広げても、完了のカードのために終了したチャットのイベントを読まない", async () => {
  const minute = 60_000;
  const base = 1_700_000_000_000;
  const shown = ulid(base + 2_000);
  const hidden = ulid(base + 1_000);
  database.db
    .insert(conversations)
    .values([
      {
        id: hidden,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 10 * minute,
        stageManual: true,
      },
      {
        id: shown,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 20 * minute,
        stageManual: true,
      },
    ])
    .run();
  const entry = (conversationId: string, at: number, doneAt: number) => [
    {
      conversationId,
      phase: 1,
      seq: 1,
      at,
      toolUseId: "call-1",
      ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
    },
    {
      conversationId,
      phase: 1,
      seq: 2,
      at: doneAt,
      toolUseId: "call-2",
      ops: [{ op: "update", id: "a", status: "completed" }],
    },
  ];
  database.db
    .insert(timelineEntries)
    .values([
      ...entry(shown, base + 2_000, base + 4_000),
      ...entry(hidden, base + 1_000, base + 3_000),
    ])
    .run();
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: shown,
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: base + 2_000,
      },
      {
        conversationId: shown,
        seq: 2,
        type: "turn_end",
        payload: {},
        createdAt: base + 4_000,
      },
      {
        conversationId: hidden,
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: base + 1_000,
      },
      {
        conversationId: hidden,
        seq: 2,
        type: "turn_end",
        payload: {},
        createdAt: base + 3_000,
      },
    ])
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO conversation_done_work (conversation_id, completed_at, work_duration_ms) VALUES (?, ?, ?)",
    )
    .run(shown, base + 20 * minute, 2_000);
  database.sqlite
    .prepare(
      "INSERT INTO conversation_done_work (conversation_id, completed_at, work_duration_ms) VALUES (?, ?, ?)",
    )
    .run(hidden, base + 10 * minute, 3_000);
  let eventReads = 0;
  const counting = new Proxy(database.sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          const statement = target.prepare(sqlText);
          if (!/from\s+"?conversation_events"?/i.test(sqlText)) return statement;
          return new Proxy(statement, {
            get(stmtTarget, stmtProperty) {
              if (stmtProperty === "all" || stmtProperty === "get") {
                return (...args: unknown[]) => {
                  const method = stmtTarget[stmtProperty] as unknown as (
                    ...methodArgs: unknown[]
                  ) => unknown;
                  const result = method.apply(stmtTarget, args);
                  eventReads +=
                    result === undefined ? 0 : Array.isArray(result) ? result.length : 1;
                  return result;
                };
              }
              const value = Reflect.get(stmtTarget, stmtProperty, stmtTarget);
              return typeof value === "function" ? value.bind(stmtTarget) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const app = createApp({
    build: "test",
    inbox: {
      repository: createInboxRepository(() => drizzle(counting, { schema })),
      resetTime: () => "",
      closedShown: 1,
    },
  });
  const readDoneCards = async (path: string) => {
    const body = inboxResponseSchema.parse(
      await (await app.request(path, {}, incomingWith("127.0.0.1", 1234))).json(),
    );
    return (body.columns.find(({ name }) => name === "done")?.cards ?? []).map(
      ({ id, workDurationMs }) => [id, workDurationMs],
    );
  };
  expect(await readDoneCards("/api/inbox")).toEqual([[shown, 2_000]]);
  expect(await readDoneCards("/api/inbox")).toEqual([[shown, 2_000]]);
  expect(await readDoneCards("/api/inbox?closed=all")).toEqual([
    [shown, 2_000],
    [hidden, 3_000],
  ]);
  expect(eventReads).toBe(0);
});

it("終了したときの保存と一覧の取得", async () => {
  const minute = 60_000;
  const base = 1_700_000_000_000;
  const completed = ulid(base);
  const mismatch = ulid(base + 1);
  const empty = ulid(base + 2);
  const missing = ulid(base + 3);
  const broken = ulid(base + 4);
  const noTime = ulid(base + 5);
  database.db
    .insert(conversations)
    .values([
      {
        id: completed,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "implement",
        stageChangedAt: base + 1_000,
      },
      {
        id: mismatch,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 20 * minute,
        stageManual: true,
      },
      {
        id: empty,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 30 * minute,
        stageManual: true,
      },
      {
        id: missing,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 40 * minute,
        stageManual: true,
      },
      {
        id: broken,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "implement",
        stageChangedAt: base + 1_000,
      },
      {
        id: noTime,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: null,
        stageManual: true,
      },
    ])
    .run();
  database.db
    .insert(timelineEntries)
    .values([
      {
        conversationId: completed,
        phase: 1,
        seq: 1,
        at: base + minute,
        toolUseId: "call-1",
        ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
      },
      {
        conversationId: completed,
        phase: 1,
        seq: 2,
        at: base + 5 * minute,
        toolUseId: "call-2",
        ops: [{ op: "update", id: "a", status: "completed" }],
      },
    ])
    .run();
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: completed,
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: base + minute,
      },
      {
        conversationId: completed,
        seq: 2,
        type: "turn_end",
        payload: { subtype: "success" },
        createdAt: base + 5 * minute,
      },
    ])
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO conversation_done_work (conversation_id, completed_at, work_duration_ms) VALUES (?, ?, ?)",
    )
    .run(mismatch, base + 10 * minute, 999);
  database.sqlite
    .prepare(
      "INSERT INTO conversation_done_work (conversation_id, completed_at, work_duration_ms) VALUES (?, ?, ?)",
    )
    .run(empty, base + 30 * minute, null);
  database.sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(broken, 1, "user_message", "{invalid", base + 1_000);
  const logs: { conversationId: string; message: string }[] = [];
  const repository = createLifecycleRepository(
    () => database,
    (conversationId, message) => logs.push({ conversationId, message }),
  );
  const complete = (id: string, at: number) =>
    repository.transaction(() => repository.end(id, { at, stage: "done", conversationIds: [id] }));

  complete(completed, base + 10 * minute);
  expect(
    database.sqlite
      .prepare(
        "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id = ?",
      )
      .get(completed),
  ).toEqual({ completedAt: base + 10 * minute, workDurationMs: 4 * minute });

  complete(broken, base + 10 * minute);
  expect(logs).toEqual([
    { conversationId: broken, message: "完了のカードの作業にかかった時間を保存できませんでした。" },
  ]);
  expect(
    database.sqlite
      .prepare("SELECT 1 FROM conversation_done_work WHERE conversation_id = ?")
      .get(broken),
  ).toBeUndefined();

  const board = inboxResponseSchema.parse(
    await (await boardApp().request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  const durations = Object.fromEntries(
    (board.columns.find(({ name }) => name === "done")?.cards ?? []).map((card) => [
      card.id,
      card.workDurationMs,
    ]),
  );
  expect(durations).toEqual({
    [completed]: 4 * minute,
    [mismatch]: 20 * minute - 1,
    [empty]: 30 * minute - 2,
    [missing]: 40 * minute - 3,
    [broken]: 10 * minute - 4,
    [noTime]: null,
  });

  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: completed,
        seq: 3,
        type: "user_message",
        payload: { origin: "developer", text: "続き" },
        createdAt: base + 50 * minute,
      },
      {
        conversationId: completed,
        seq: 4,
        type: "turn_end",
        payload: { subtype: "success" },
        createdAt: base + 60 * minute,
      },
    ])
    .run();
  database.db
    .insert(timelineEntries)
    .values({
      conversationId: completed,
      phase: 1,
      seq: 3,
      at: base + 50 * minute,
      toolUseId: "call-3",
      ops: [{ op: "update", id: "a", status: "in_progress" }],
    })
    .run();
  complete(completed, base + 60 * minute);
  expect(
    database.sqlite
      .prepare(
        "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id = ?",
      )
      .get(completed),
  ).toEqual({ completedAt: base + 60 * minute, workDurationMs: 14 * minute });
});
