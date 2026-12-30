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
import { asc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../../../shared/db/schema";
import type { ProgressEvent } from "../../../../shared/progress/events";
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

it("同じ一覧を続けて取得したときは完了のカードの会話の記録を読み直さず、表示しない完了のカードの記録は読まない", async () => {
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
  const baseRepository = createProgressRepository(database.db, database.sqlite);
  const eventReads: string[][] = [];
  const app = createApp({
    build: "test",
    inbox: {
      repository: createInboxRepository(() => database.db),
      resetTime: () => "",
      closedShown: 1,
    },
    progress: {
      repository: {
        ...baseRepository,
        readTimelineSnapshot: (read) =>
          baseRepository.readTimelineSnapshot((reader) =>
            read({
              ...reader,
              events: (ids) => {
                eventReads.push([...ids]);
                return reader.events(ids);
              },
            }),
          ),
      },
    },
  });
  const first = inboxResponseSchema.parse(
    await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  const firstCards = first.columns.find(({ name }) => name === "done")?.cards ?? [];
  expect(firstCards.map(({ id, workDurationMs }) => [id, workDurationMs])).toEqual([[shown, 2000]]);
  const second = inboxResponseSchema.parse(
    await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  expect({
    reads: eventReads,
    second: (second.columns.find(({ name }) => name === "done")?.cards ?? []).map(
      ({ id, workDurationMs }) => [id, workDurationMs],
    ),
  }).toEqual({ reads: [[shown]], second: [[shown, 2000]] });
  database.db.update(conversations).set({ lastSeq: 3 }).where(eq(conversations.id, shown)).run();
  const third = inboxResponseSchema.parse(
    await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 1234))).json(),
  );
  expect({
    reads: eventReads,
    third: (third.columns.find(({ name }) => name === "done")?.cards ?? []).map(
      ({ id, workDurationMs }) => [id, workDurationMs],
    ),
  }).toEqual({ reads: [[shown], [shown]], third: [[shown, 2000]] });
});

it("完了のカードの作業にかかった時間の記録の読み込みが、全件を読んだときと同じ結果になる", () => {
  const base = 1_700_000_000_000;
  const first = ulid(base);
  const second = ulid(base + 1_000);
  database.db
    .insert(conversations)
    .values([
      {
        id: first,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 10_000,
        stageManual: true,
      },
      {
        id: second,
        projectId: "p",
        kind: "chat",
        cwd: "/p",
        runState: "idle",
        stage: "done",
        stageChangedAt: base + 20_000,
        stageManual: true,
      },
    ])
    .run();
  const event = (conversationId: string, seq: number, type: string, payload: unknown) => ({
    conversationId,
    seq,
    type,
    payload,
    createdAt: base + seq * 100,
    ...(seq === 2 ? { sdkUuid: `sdk-${conversationId}-${seq}` } : {}),
  });
  database.db
    .insert(conversationEvents)
    .values([
      event(second, 3, "turn_end", { subtype: "success" }),
      event(first, 2, "assistant_text", { text: "応答", parent_tool_use_id: null }),
      event(second, 1, "user_message", { origin: "developer", text: "依頼" }),
      event(first, 1, "user_message", { origin: "developer", text: "最初" }),
      event(first, 3, "stopped", { reason: "user" }),
    ])
    .run();
  database.db
    .insert(timelineEntries)
    .values([
      {
        conversationId: first,
        phase: 1,
        seq: 1,
        at: base,
        toolUseId: "call-1",
        ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
      },
      {
        conversationId: second,
        phase: 1,
        seq: 1,
        at: base + 1_000,
        toolUseId: "call-2",
        ops: [{ op: "add", id: "b", title: "実装", status: "in_progress" }],
      },
    ])
    .run();

  const prepared: string[] = [];
  const counting = new Proxy(database.sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          prepared.push(sqlText);
          return target.prepare(sqlText);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const repository = createProgressRepository(drizzle(counting, { schema }), counting);
  const expected = new Map<string, ProgressEvent[]>();
  for (const row of database.db
    .select()
    .from(conversationEvents)
    .where(inArray(conversationEvents.conversationId, [first, second]))
    .orderBy(asc(conversationEvents.conversationId), asc(conversationEvents.seq))
    .all()) {
    const list = expected.get(row.conversationId) ?? [];
    list.push({ seq: row.seq, type: row.type, payload: row.payload, createdAt: row.createdAt });
    expected.set(row.conversationId, list);
  }

  const read = repository.readTimelineSnapshot((reader) =>
    reader.events([second, first, "missing"]),
  );
  expect(read._unsafeUnwrap()).toEqual(expected);
  expect(prepared.filter((sql) => /conversation_events/i.test(sql))).toHaveLength(1);

  prepared.length = 0;
  const empty = repository.readTimelineSnapshot((reader) => reader.events([]));
  expect(empty._unsafeUnwrap()).toEqual(new Map());
  expect(prepared).toEqual([]);
});
