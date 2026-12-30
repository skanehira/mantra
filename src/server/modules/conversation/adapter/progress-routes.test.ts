import type { AgentPort } from "../../../../shared/agent-port";
import { err, ok } from "neverthrow";
import { WsHub, type HubClient } from "../../../ws-hub";
import type { ServerMessage } from "../../../../shared/ws";
import { ManualClock } from "../../../../test/manual-clock";
import { seedTimelineImport } from "../../../../shared/progress/test-helpers";
import { copyTimelineEntries } from "../../../../runner/modules/conversation/adapter/sqlite-conversation-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { conversations, conversationEvents, projects } from "../../../../shared/db/schema";
import { createProgressRepository } from "./progress-repository";
import { conversationProgress } from "../usecase/conversation-progress";
import { progressResponseSchema } from "../../../../shared/progress/schema";
import { startRunnerApp } from "../../../../runner/app";
import { ScriptedAgent } from "../../../../runner/modules/conversation/adapter/scripted-agent";
import {
  ClaudeAgentSdk,
  type SdkApi,
} from "../../../../runner/modules/conversation/adapter/claude-agent-sdk";
import { RunnerLink } from "../../../runner-link";
import { createMessageRepository } from "./message-repository";
import type { MessageDependencies } from "../domain/message-port";
import { testEnvironment } from "../../../../test/directories";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function app(runner?: MessageDependencies["runner"]) {
  return createApp({
    build: "test",
    messages: runner
      ? { runner, repository: createMessageRepository(database), now: Date.now }
      : undefined,
    progress: {
      repository: createProgressRepository(database.db, database.sqlite),
    },
  });
}
function seedConversation(id = "chat", kind: "chat" | "thread" = "chat") {
  database.db
    .insert(conversations)
    .values({
      id,
      kind,
      projectId: "project",
      cwd: "/work",
      sessionId: id,
      runState: "working",
    })
    .run();
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: id,
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: 100,
      },
      {
        conversationId: id,
        seq: 2,
        type: "tool_use",
        payload: { name: "Bash", input: { command: "npm test" } },
        createdAt: 200,
      },
    ])
    .run();
}
const progress = {
  conversationId: "chat",
  activity: {
    stage: "reply",
    stageLabel: "応答",
    lastAction: "Bash(npm test)",
    lastActionAt: 200,
  },
  readError: null,
};
const emptyTimeline = {
  defaultTreeId: null,
  trees: [],
  tasks: [],
  history: [],
  recap: null,
  reports: [],
  comments: [],
  unresolvedComments: [],
};
const absent = { ...progress, timeline: emptyTimeline };
const sampleRecap = {
  purpose: "注文 CSV の文字化けを直す",
  status: "書き出しの正常系を実装した",
  decisions: [],
  pending: [],
  next: [],
};
const reportReply = (report: string, recap: object = sampleRecap) =>
  JSON.stringify({ recap, report });

it("（US-069）タイムラインのタスクの時間は、AI が質問や許可の確認の答えを待つあいだ増えず、答えを受け取って動き出すとまた増える", async () => {
  database.db
    .insert(conversations)
    .values({
      id: "chat",
      kind: "chat",
      projectId: "project",
      cwd: "/work",
      sessionId: "chat",
      runState: "working",
    })
    .run();
  seedTimelineImport(database.db, "chat", {
    journal: [
      {
        at: 1000,
        toolUseId: "plan",
        ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
      },
    ],
  });
  copyTimelineEntries(database.sqlite);
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "chat",
        seq: 1,
        type: "user_message",
        payload: { origin: "developer", text: "依頼" },
        createdAt: 1000,
      },
      {
        conversationId: "chat",
        seq: 2,
        type: "question",
        payload: { request_id: "q1", questions: [] },
        createdAt: 2000,
      },
      {
        conversationId: "chat",
        seq: 3,
        type: "answer",
        payload: { request_id: "q1", answers: {}, as_message: false },
        createdAt: 5000,
      },
      {
        conversationId: "chat",
        seq: 4,
        type: "tool_use",
        payload: {
          name: "Bash",
          tool_use_id: "b1",
          parent_tool_use_id: null,
          input: { command: "ls" },
        },
        createdAt: 6000,
      },
      {
        conversationId: "chat",
        seq: 5,
        type: "tool_result",
        payload: { tool_use_id: "b1", is_error: false },
        createdAt: 7000,
      },
      {
        conversationId: "chat",
        seq: 6,
        type: "permission_request",
        payload: { request_id: "r1" },
        createdAt: 7000,
      },
      {
        conversationId: "chat",
        seq: 7,
        type: "permission_decision",
        payload: { request_id: "r1" },
        createdAt: 9000,
      },
    ])
    .run();
  const response = await app().request(
    "/api/conversations/chat/progress",
    {},
    incomingWith("127.0.0.1", 1234),
  );
  const result = progressResponseSchema.parse(await response.json());
  expect(result.timeline?.tasks).toEqual([
    {
      id: "a",
      parent: null,
      title: "調べる",
      status: "in_progress",
      weight: 1,
      completed: 0,
      units: "0 / 1",
      firstInProgressAt: 1000,
      lastCompletedAt: null,
      workTimeMs: 3000,
      growingSince: 9000,
    },
  ]);
});

describe("進捗の API と SQLite に保存したタイムライン", () => {
  it.each(
    [
      {
        name: "別IDで同じ前置き",
        tasks: [
          { id: "a「b", title: "c" },
          { id: "a", title: "b「c" },
        ],
        text: "タイムラインのタスク a「b「c」について: 本文",
        reason: "ambiguous_task",
      },
      {
        name: "別IDの前置き包含",
        tasks: [
          { id: "a", title: "b" },
          { id: "a「b」について: x", title: "c" },
        ],
        text: "タイムラインのタスク a「b」について: x「c」について: 本文",
        reason: "ambiguous_boundary",
      },
      {
        name: "同じIDの現旧題名包含",
        tasks: [
          { id: "a", title: "b" },
          { id: "a", title: "b」について: c" },
        ],
        text: "タイムラインのタスク a「b」について: c」について: 本文",
        reason: "ambiguous_boundary",
      },
      {
        name: "同じIDと同じ前置き",
        tasks: [
          { id: "a", title: "b" },
          { id: "a", title: "b" },
        ],
        text: "タイムラインのタスク a「b」について: 本文",
        reason: null,
      },
      {
        name: "改行を含む題名の中の前置き",
        tasks: [
          { id: "a", title: "b\nタイムラインのタスク c「d」について: e" },
          { id: "c", title: "d" },
        ],
        text: "タイムラインのタスク a「b\nタイムラインのタスク c「d」について: e」について: 本文",
        reason: "ambiguous_boundary",
      },
    ].flatMap((condition) => [false, true].map((structured) => ({ ...condition, structured }))),
  )(
    "$name の構造化=$structuredをAPIで正本から取り込み、旧文面の曖昧さを返す",
    async ({ tasks, text, reason, structured }) => {
      seedConversation();
      database.db
        .update(conversations)
        .set({ runState: "idle" })
        .where(eq(conversations.id, "chat"))
        .run();
      const seen = new Set<string>();
      const journal = tasks.map((task, index) => {
        const op = seen.has(task.id) ? "update" : "add";
        seen.add(task.id);
        return { at: index + 1, toolUseId: String(index), ops: [{ op, ...task }] };
      });
      seedTimelineImport(database.db, "chat", {
        journal,
        comments: [{ at: 50, taskId: tasks[0]!.id, text: "ファイル" }],
      });
      copyTimelineEntries(database.sqlite);
      const origins = [
        "developer",
        "queued",
        "interrupt",
        "stock",
        "answer_text",
        "flow",
        "resume",
        "finish_proposal",
      ];
      const body = structured ? "  本文\r\nタイムラインのタスク a「b」について: 引用\n\n" : "本文";
      database.db
        .insert(conversationEvents)
        .values(
          origins.map((origin, index) => ({
            conversationId: "chat",
            seq: index + 3,
            type: "user_message",
            createdAt: 300 + index,
            payload: {
              origin,
              text,
              ...(structured ? { timeline_comments: [{ task_id: tasks[0]!.id, text: body }] } : {}),
            },
          })),
        )
        .run();
      const response = await app().request(
        "/api/conversations/chat/progress",
        {},
        incomingWith("127.0.0.1", 1234),
      );
      const result = progressResponseSchema.parse(await response.json());
      expect({
        status: response.status,
        comments: result.timeline?.comments,
        unresolvedComments: result.timeline?.unresolvedComments,
      }).toEqual({
        status: 200,
        comments: [
          { at: 50, taskId: tasks[0]!.id, text: "ファイル" },
          ...(!structured && reason !== null
            ? []
            : origins
                .slice(0, 5)
                .map((_origin, index) => ({ at: 300 + index, taskId: tasks[0]!.id, text: body }))),
        ],
        unresolvedComments:
          !structured && reason !== null
            ? origins.slice(0, 5).map((_origin, index) => ({ at: 300 + index, text, reason }))
            : [],
      });
    },
  );

  it.each(["present", "empty", "omitted"])(
    "$metadata 構造化相談を公開HTTPから保存したあと進捗APIが同じIDと本文を返す: %s",
    async (metadata) => {
      const agent = new ScriptedAgent({ rules: [], fallback: [{ text: "受信" }, { hold: true }] });
      const runner = await startRunnerApp({
        database,
        agent,
        environment: testEnvironment(home),
        log: () => {},
      });
      try {
        const id = (
          await runner.runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd: home })
        )._unsafeUnwrap().conversationId;
        const comments = [
          { task_id: "a「b", text: "  本文\n" },
          { task_id: "a", text: "\n別の相談  \n" },
        ];
        const response = await app(
          new RunnerLink({
            socket: join(home, "runner.sock"),
            log: () => {},
            notice: () => {},
            connection: () => {},
          }),
        ).request(
          `/api/conversations/${id}/messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              text: "タイムラインのタスク a「b「c」について:   本文\n",
              images: [],
              clientMessageId: "consult",
              mode: "send",
              ...(metadata === "omitted"
                ? {}
                : { timeline_comments: metadata === "empty" ? [] : comments }),
            }),
          },
          incomingWith("127.0.0.1", 1234),
        );
        expect({ status: response.status, body: await response.json() }).toEqual({
          status: 202,
          body: { result: "delivered", queueItem: null },
        });
        seedTimelineImport(database.db, id, {
          journal: [
            {
              at: 1,
              toolUseId: "tasks",
              ops: [
                { op: "add", id: "a「b", title: "c" },
                { op: "add", id: "a", title: "b「c" },
              ],
            },
          ],
        });
        copyTimelineEntries(database.sqlite);
        const progress = await app().request(
          `/api/conversations/${id}/progress`,
          {},
          incomingWith("127.0.0.1", 1234),
        );
        const parsed = progressResponseSchema.parse(await progress.json());
        const stored = database.db
          .select()
          .from(conversationEvents)
          .where(eq(conversationEvents.conversationId, id))
          .all()
          .find((event) => event.type === "user_message");
        expect({
          status: progress.status,
          comments: parsed.timeline?.comments,
          unresolvedComments: parsed.timeline?.unresolvedComments,
        }).toEqual({
          status: 200,
          comments:
            metadata === "present"
              ? comments.map((comment) => ({
                  at: stored?.createdAt,
                  taskId: comment.task_id,
                  text: comment.text,
                }))
              : [],
          unresolvedComments:
            metadata === "omitted"
              ? [
                  {
                    at: stored?.createdAt,
                    text: "タイムラインのタスク a「b「c」について:   本文\n",
                    reason: "ambiguous_task",
                  },
                ]
              : [],
        });
        expect(agent.sent.map((message) => message.text)).toEqual([
          "タイムラインのタスク a「b「c」について:   本文\n",
        ]);
      } finally {
        await runner.shutdown();
      }
    },
  );
  it("計画がまだ無い会話では空のタイムラインを返す", async () => {
    seedConversation();
    const response = await app().request(
      "/api/conversations/chat/progress",
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: absent,
    });
  });

  it("存在しない会話は 404 not_found", async () => {
    const response = await app().request(
      "/api/conversations/missing/progress",
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 404,
      body: {
        error: {
          code: "not_found",
          message: "会話が見つかりません。開き直してください。",
        },
      },
    });
  });

  it("タイムラインの読み取りが失敗しても作業状況とエラーを返す", async () => {
    seedConversation();
    database.sqlite.exec("DROP TABLE timeline_imports");
    const response = await app().request(
      "/api/conversations/chat/progress",
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: {
        ...progress,
        timeline: null,
        readError: "作業の状況を取得できませんでした。もう一度開いてください。",
      },
    });
  });

  it("停止した会話の activity は null でもタイムラインは読める", async () => {
    database.db
      .insert(conversations)
      .values({
        id: "chat",
        kind: "thread",
        projectId: "project",
        cwd: "/work",
        runState: "stopped",
      })
      .run();
    const response = await app().request(
      "/api/conversations/chat/progress",
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: { conversationId: "chat", activity: null, timeline: emptyTimeline, readError: null },
    });
  });

  it.each([["t", "作業"]])(
    "ID %s・題名 %s の会話の相談を移行したコメントと合成する",
    async (taskId, title) => {
      seedConversation();
      database.db
        .insert(conversationEvents)
        .values([
          {
            conversationId: "chat",
            seq: 3,
            type: "user_message",
            payload: {
              origin: "developer",
              text: `タイムラインのタスク ${taskId}「${title}」について: 確認`,
            },
            createdAt: 300,
          },
          {
            conversationId: "chat",
            seq: 4,
            type: "user_message",
            payload: {
              origin: "developer",
              text: `タイムラインのタスク ${taskId}「変更前の${title}」について: 会話だけの相談`,
            },
            createdAt: 400,
          },
        ])
        .run();
      seedTimelineImport(database.db, "chat", {
        comments: [{ at: 300, taskId, text: "確認" }],
        journal: [
          { at: 1, toolUseId: "t", ops: [{ op: "add", id: taskId, title: `変更前の${title}` }] },
          { at: 2, toolUseId: "rename", ops: [{ op: "update", id: taskId, title }] },
        ],
      });
      copyTimelineEntries(database.sqlite);
      const response = await app().request(
        "/api/conversations/chat/progress",
        {},
        incomingWith("127.0.0.1", 1234),
      );
      const body = progressResponseSchema.parse(await response.json());
      expect({ status: response.status, body }).toEqual({
        status: 200,
        body: {
          conversationId: "chat",
          activity: {
            stage: "reply",
            stageLabel: "応答",
            lastAction: "応答を作成中",
            lastActionAt: null,
          },
          timeline: {
            defaultTreeId: taskId,
            trees: [
              {
                id: taskId,
                title,
                status: "pending",
                completed: 0,
                parts: { pending: 1, in_progress: 0, completed: 0, blocked: 0 },
                leaves: { total: 1, pending: 1, in_progress: 0, completed: 0, blocked: 0 },
                startedAt: 1,
              },
            ],
            tasks: [
              {
                id: taskId,
                parent: null,
                title,
                status: "pending",
                weight: 1,
                completed: 0,
                units: "0 / 1",
                firstInProgressAt: null,
                lastCompletedAt: null,
                workTimeMs: null,
                growingSince: null,
              },
            ],
            history: [
              {
                at: 2,
                taskId,
                title,
                from: "pending",
                to: "pending",
                weight: 1,
                completedBefore: 0,
                completedAfter: 0,
                description: null,
                note: null,
                agentId: null,
              },
              {
                at: 1,
                taskId,
                title: `変更前の${title}`,
                from: null,
                to: "pending",
                weight: 1,
                completedBefore: 0,
                completedAfter: 0,
                description: null,
                note: null,
                agentId: null,
              },
            ],
            recap: null,
            reports: [],
            unresolvedComments: [],
            comments: [
              { at: 300, taskId, text: "確認" },
              { at: 400, taskId, text: "会話だけの相談" },
            ],
          },
          readError: null,
        },
      });
    },
  );

  it.each([{ id: "t1", title: "題名" }])(
    "既知の ID $id と現旧題名 $title から相談を混ぜずに返す",
    async ({ id, title }) => {
      seedConversation();
      database.db
        .update(conversations)
        .set({ runState: "idle" })
        .where(eq(conversations.id, "chat"))
        .run();
      const others = [
        { id: "other", title: "別" },
        { id: "task", title: "元タスク" },
      ];
      const tasks = [{ id, title }, ...others];
      const oldTitle = `変更前の${title}`;
      const text = "  確認してください\nタイムラインのタスク の説明も見直す\n本文の続き  ";
      const origins = [
        "developer",
        "queued",
        "interrupt",
        "stock",
        "answer_text",
        "flow",
        "resume",
        "finish_proposal",
      ];
      database.db
        .insert(conversationEvents)
        .values(
          origins.map((origin, index) => ({
            conversationId: "chat",
            seq: index + 3,
            type: "user_message",
            createdAt: 300 + index,
            payload: {
              origin,
              text: `下書き\n\nタイムラインのタスク other「別」について: 別の相談\n別の続き\n\nタイムラインのタスク ${id}「${index === 0 ? oldTitle : title}」について: ${text}\n\nタイムラインのタスク ${others[1]!.id}「元タスク」について: もう一方の相談`,
              timeline_comments: [
                { task_id: "other", text: "別の相談\n別の続き" },
                { task_id: id, text },
                { task_id: others[1]!.id, text: "もう一方の相談" },
              ],
            },
          })),
        )
        .run();
      seedTimelineImport(database.db, "chat", {
        journal: [
          {
            at: 1,
            toolUseId: "add",
            ops: tasks.map((task) => ({
              op: "add",
              ...task,
              title: task.id === id ? oldTitle : task.title,
            })),
          },
          { at: 2, toolUseId: "rename", ops: [{ op: "update", id, title }] },
        ],
        comments: [
          { at: 300, taskId: id, text },
          { at: 50, taskId: id, text: "ファイルの相談" },
        ],
      });
      copyTimelineEntries(database.sqlite);
      const response = await app().request(
        "/api/conversations/chat/progress",
        {},
        incomingWith("127.0.0.1", 1234),
      );
      const body = progressResponseSchema.parse(await response.json());
      const history = (at: number, taskId: string, taskTitle: string, from: "pending" | null) => ({
        at,
        taskId,
        title: taskTitle,
        from,
        to: "pending",
        weight: 1,
        completedBefore: 0,
        completedAfter: 0,
        description: null,
        note: null,
        agentId: null,
      });
      expect({ status: response.status, body }).toEqual({
        status: 200,
        body: {
          conversationId: "chat",
          activity: null,
          readError: null,
          timeline: {
            defaultTreeId: others[1]!.id,
            trees: tasks.map((task) => ({
              ...task,
              status: "pending",
              completed: 0,
              parts: { pending: 1, in_progress: 0, completed: 0, blocked: 0 },
              leaves: { total: 1, pending: 1, in_progress: 0, completed: 0, blocked: 0 },
              startedAt: 1,
            })),
            tasks: tasks.map((task) => ({
              ...task,
              parent: null,
              status: "pending",
              weight: 1,
              completed: 0,
              units: "0 / 1",
              firstInProgressAt: null,
              lastCompletedAt: null,
              workTimeMs: null,
              growingSince: null,
            })),
            history: [
              history(2, id, title, "pending"),
              ...tasks
                .toReversed()
                .map((task) => history(1, task.id, task.id === id ? oldTitle : task.title, null)),
            ],
            recap: null,
            reports: [],
            unresolvedComments: [],
            comments: [
              { at: 50, taskId: id, text: "ファイルの相談" },
              { at: 300, taskId: id, text },
              { at: 300, taskId: "other", text: "別の相談\n別の続き" },
              { at: 300, taskId: others[1]!.id, text: "もう一方の相談" },
              ...[301, 302, 303, 304].flatMap((at) => [
                { at, taskId: "other", text: "別の相談\n別の続き" },
                { at, taskId: id, text },
                { at, taskId: others[1]!.id, text: "もう一方の相談" },
              ]),
            ],
          },
        },
      });
    },
  );
});

it.each([
  ["/api/conversations/chat/progress", "conversations"],
  ["/api/conversations/chat/progress", "conversation_events"],
])("%s の %s 読取り失敗は500と理由を返す", async (path, table) => {
  seedConversation();
  database.sqlite.pragma("foreign_keys=OFF");
  database.sqlite.exec(`DROP TABLE ${table}`);
  const response = await app().request(path, {}, incomingWith("127.0.0.1", 1234));
  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 500,
    body: {
      error: {
        code: "internal",
        message: "作業の状況を取得できませんでした。もう一度開いてください。",
      },
    },
  });
});
it("AI が実装を始めたと知らせた開発者が始めた会話は、工程を実装で返す", async () => {
  seedConversation();
  database.db
    .update(conversations)
    .set({ stage: "implement", stageChangedAt: 150 })
    .where(eq(conversations.id, "chat"))
    .run();
  const response = await app().request(
    "/api/conversations/chat/progress",
    {},
    incomingWith("127.0.0.1", 1234),
  );
  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 200,
    body: {
      ...absent,
      activity: { ...absent.activity, stage: "implement", stageLabel: "実装" },
    },
  });
});
it("エージェントのセッションが無い会話でも作業状況とタイムラインを返す", async () => {
  seedConversation();
  database.db.update(conversations).set({ sessionId: null }).run();
  const response = await app().request(
    "/api/conversations/chat/progress",
    {},
    incomingWith("127.0.0.1", 1234),
  );
  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 200,
    body: absent,
  });
});

it("会話に保存した計画ツールの成功結果から、プラグインなしで計画を読む", async () => {
  seedConversation();
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "chat",
        seq: 3,
        type: "tool_result",
        payload: { tool_use_id: "plan", is_error: false },
        createdAt: 300,
      },
      {
        conversationId: "chat",
        seq: 4,
        type: "tool_use",
        payload: {
          name: "mcp__mantra__timeline_tasks",
          tool_use_id: "plan",
          input: { ops: [{ op: "add", id: "plan", title: "記録した計画" }] },
          parent_tool_use_id: null,
        },
        createdAt: 400,
      },
    ])
    .run();
  copyTimelineEntries(database.sqlite);
  const response = await app().request(
    "/api/conversations/chat/progress",
    {},
    incomingWith("127.0.0.1", 1234),
  );
  const result = progressResponseSchema.parse(await response.json());
  expect(result.timeline?.tasks).toEqual([
    {
      id: "plan",
      title: "記録した計画",
      parent: null,
      status: "pending",
      weight: 1,
      completed: 0,
      units: "0 / 1",
      firstInProgressAt: null,
      lastCompletedAt: null,
      workTimeMs: null,
      growingSince: null,
    },
  ]);
});

it("実体のない移行操作を飛ばし、SQLite の旧ツール成功結果から計画を読み直す", async () => {
  seedConversation();
  seedTimelineImport(database.db, "chat", {
    journal: [{ at: 1, toolUseId: "empty-import", ops: [] }],
  });
  database.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "chat",
        seq: 3,
        type: "tool_use",
        createdAt: 300,
        payload: {
          name: "mcp__timeline__timeline_tasks",
          tool_use_id: "legacy",
          input: { ops: [{ op: "add", id: "legacy-plan", title: "旧ツールで保存した計画" }] },
          parent_tool_use_id: null,
        },
      },
      {
        conversationId: "chat",
        seq: 4,
        type: "tool_result",
        createdAt: 400,
        payload: { tool_use_id: "legacy", is_error: false },
      },
    ])
    .run();
  copyTimelineEntries(database.sqlite);
  const response = await app().request(
    "/api/conversations/chat/progress",
    {},
    incomingWith("127.0.0.1", 1234),
  );
  expect(progressResponseSchema.parse(await response.json()).timeline?.tasks).toMatchObject([
    { id: "legacy-plan", title: "旧ツールで保存した計画" },
  ]);
});

it("後から保存したサブエージェントの開始を親の計画の履歴に結び付け、対応する開始が 2 つになったら空にする", async () => {
  const runner = await startRunnerApp({
    database,
    agent: new ScriptedAgent({ rules: [] }),
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "委任", cwd: home })
    )._unsafeUnwrap();
    runner.runtime.record(id, [
      {
        type: "tool_use",
        payload: {
          name: "mcp__mantra__timeline_tasks",
          tool_use_id: "write",
          input: { ops: [{ op: "add", id: "plan", title: "委任した計画" }] },
          parent_tool_use_id: "agent-request",
        },
      },
      {
        type: "tool_result",
        payload: { tool_use_id: "write", is_error: false, content: "", truncated: false, bytes: 0 },
      },
    ]);
    runner.runtime.record(id, [
      {
        type: "subagent_started",
        payload: {
          task_id: "saved-agent-id",
          run_id: null,
          agent_tool_use_id: "agent-request",
          tool_use_id: null,
          background: false,
          description: "委任",
          subagent_type: null,
          prompt: null,
          prompt_truncated: false,
        },
      },
    ]);
    const response = await app().request(
      `/api/conversations/${id}/progress`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect(progressResponseSchema.parse(await response.json()).timeline?.history).toMatchObject([
      { taskId: "plan", title: "委任した計画", agentId: "saved-agent-id" },
    ]);
    runner.runtime.record(id, [
      {
        type: "subagent_started",
        payload: {
          task_id: "other-agent-id",
          run_id: null,
          agent_tool_use_id: "agent-request",
          tool_use_id: null,
          background: false,
          description: "もう 1 つの委任",
          subagent_type: null,
          prompt: null,
          prompt_truncated: false,
        },
      },
    ]);
    const ambiguous = await app().request(
      `/api/conversations/${id}/progress`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect(progressResponseSchema.parse(await ambiguous.json()).timeline?.history).toMatchObject([
      { taskId: "plan", title: "委任した計画", agentId: null },
    ]);
  } finally {
    await runner.shutdown();
  }
});

it("（US-070）先に保存したサブエージェントの開始を、あとで揃った計画の呼び出しの履歴に結び付ける", async () => {
  const runner = await startRunnerApp({
    database,
    agent: new ScriptedAgent({ rules: [] }),
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "委任", cwd: home })
    )._unsafeUnwrap();
    runner.runtime.record(id, [
      {
        type: "subagent_started",
        payload: {
          task_id: "started-agent-id",
          run_id: null,
          agent_tool_use_id: null,
          tool_use_id: "agent-request",
          background: false,
          description: "委任",
          subagent_type: null,
          prompt: null,
          prompt_truncated: false,
        },
      },
      {
        type: "tool_use",
        payload: {
          name: "mcp__mantra__timeline_tasks",
          tool_use_id: "write",
          input: { ops: [{ op: "add", id: "plan", title: "委任した計画" }] },
          parent_tool_use_id: "agent-request",
        },
      },
      {
        type: "tool_result",
        payload: { tool_use_id: "write", is_error: false, content: "", truncated: false, bytes: 0 },
      },
    ]);
    const response = await app().request(
      `/api/conversations/${id}/progress`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    expect(progressResponseSchema.parse(await response.json()).timeline?.history).toMatchObject([
      { taskId: "plan", title: "委任した計画", agentId: "started-agent-id" },
    ]);
  } finally {
    await runner.shutdown();
  }
});

it("移行した計画の変更履歴と報告・相談を読み、更新の後に分岐した木を会話ごとに更新できる", async () => {
  const agent = new ScriptedAgent({
    rules: ["終了", "分岐を更新"].map((title) => ({
      match: title === "終了" ? "^完了$" : "^分岐を更新$",
      steps: [
        {
          tool: "mcp__mantra__timeline_tasks",
          input: { ops: [{ op: "update", id: "plan", title, status: "completed" }] },
        },
        { end: "success" },
      ],
    })),
  });
  const runner = await startRunnerApp({
    database,
    agent,
    environment: testEnvironment(home),
    log: () => {},
  });
  const progress = async (id: string) => {
    const response = await app().request(
      `/api/conversations/${id}/progress`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    return progressResponseSchema.parse(await response.json()).timeline;
  };
  try {
    const { conversationId } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "親",
        cwd: home,
      })
    )._unsafeUnwrap();
    runner.runtime.store.session(conversationId, "parent-session");
    seedTimelineImport(database.db, conversationId, {
      journal: [
        {
          at: 2,
          toolUseId: "import",
          agentId: "imported-agent",
          ops: [
            { op: "add", id: "plan", title: "移行した計画", status: "in_progress", done: [1, 2] },
          ],
        },
      ],
      reports: [{ at: 5, text: "移行した報告" }],
      comments: [{ at: 7, taskId: "plan", text: "移行した相談" }],
    });
    copyTimelineEntries(database.sqlite);
    runner.runtime.record(conversationId, [
      {
        type: "tool_use",
        payload: {
          name: "timeline_tasks",
          tool_use_id: "legacy",
          parent_tool_use_id: null,
          input: {
            ops: [{ op: "add", id: "legacy", title: "旧記録の重複" }],
          },
        },
      },
      {
        type: "tool_result",
        payload: {
          tool_use_id: "legacy",
          is_error: false,
          content: "",
          bytes: 0,
          truncated: false,
        },
      },
    ]);
    const original = await progress(conversationId);
    expect({
      titles: original?.tasks.map(({ title }) => title),
      history: original?.history.map(({ agentId }) => agentId),
      reports: original?.reports,
      comments: original?.comments,
    }).toEqual({
      titles: ["移行した計画"],
      history: ["imported-agent"],
      reports: [{ at: 5, text: "移行した報告" }],
      comments: [{ at: 7, taskId: "plan", text: "移行した相談" }],
    });
    const child = (
      await runner.runtime.fork(conversationId, { kind: "thread", title: "子" })
    )._unsafeUnwrap().conversationId;
    const withoutWorkTime = (timeline: typeof original) => ({
      ...timeline,
      tasks: timeline?.tasks.map(
        ({ workTimeMs: _workTimeMs, growingSince: _growingSince, ...task }) => task,
      ),
    });
    expect(withoutWorkTime(await progress(child))).toEqual({
      ...withoutWorkTime(original),
      reports: [],
      comments: [],
    });
    await runner.runtime.send(conversationId, { text: "完了", images: [], origin: "developer" });
    await runner.runtime.send(child, { text: "分岐を更新", images: [], origin: "developer" });
    await expect
      .poll(async () => ({
        parent: (await progress(conversationId))?.tasks.map(({ title, completed }) => [
          title,
          completed,
        ]),
        child: (await progress(child))?.tasks.map(({ title, completed }) => [title, completed]),
      }))
      .toEqual({ parent: [["終了", 1]], child: [["分岐を更新", 1]] });
  } finally {
    await runner.shutdown();
  }
});

it("購読が無くても定期レポートを保存し、空の生成結果は前の報告と会話に影響しない", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [
      { match: "^最初$", steps: [{ text: "仕様を確認した" }, { end: "success" }] },
      { match: "^次$", steps: [{ text: "出力を修正した" }, { end: "success" }] },
    ],
    completions: [
      { purpose: "timeline_report", match: "仕様を確認した", text: reportReply("## 確認した仕様") },
    ],
  });
  const log = vi.fn();
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log,
  });
  try {
    const { conversationId } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "報告",
        cwd: home,
      })
    )._unsafeUnwrap();
    seedTimelineImport(database.db, conversationId, { reports: [{ at: 1, text: "移行した報告" }] });
    const send = async (text: string, number: number) => {
      await runner.runtime.send(conversationId, { text, images: [], origin: "developer" });
      await expect
        .poll(
          () =>
            runner.runtime.store.events(conversationId).filter(({ type }) => type === "turn_end")
              .length,
        )
        .toBe(number);
    };
    const reports = async () => {
      const response = await app().request(
        `/api/conversations/${conversationId}/progress`,
        {},
        incomingWith("127.0.0.1", 1234),
      );
      return progressResponseSchema.parse(await response.json()).timeline?.reports;
    };
    await send("最初", 1);
    await clock.advance(179_999);
    expect(await reports()).toEqual([{ at: 1, text: "移行した報告" }]);
    await clock.advance(1);
    const first = [
      { at: 190_000, text: "## 確認した仕様" },
      { at: 1, text: "移行した報告" },
    ];
    await expect.poll(reports).toEqual(first);
    expect(
      database.sqlite
        .prepare("SELECT conversation_id FROM completion_usage WHERE purpose='timeline_report'")
        .all(),
    ).toEqual([{ conversation_id: conversationId }]);
    await send("次", 2);
    await clock.advance(180_000);
    expect(await reports()).toEqual(first);
    expect(log.mock.calls.map(([entry]) => entry.message)).toContain(
      "タイムラインの定期レポートを生成できませんでした (報告本文が空)。",
    );
    expect(runner.runtime.store.get(conversationId)?.runState).toBe("idle");
    await send("次", 3);
  } finally {
    await runner.shutdown();
  }
});

it("停止中はレポートを作らず、同じ会話で再開した仕事の報告を保存する", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [
      { match: "^中断$", steps: [{ text: "途中の記録" }, { hold: true }] },
      { match: "^続き$", steps: [{ text: "再開後の記録" }, { end: "success" }] },
    ],
    completions: [
      { purpose: "timeline_report", match: "再開後の記録", text: reportReply("再開後の報告") },
    ],
  });
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "中断できる作業",
        cwd: home,
      })
    )._unsafeUnwrap();
    await runner.runtime.send(conversationId, { text: "中断", images: [], origin: "developer" });
    await expect
      .poll(() =>
        runner.runtime.store.events(conversationId).some(({ type }) => type === "assistant_text"),
      )
      .toBe(true);
    (await runner.runtime.stop(conversationId))._unsafeUnwrap();
    runner.runtime.record(conversationId, [
      {
        type: "subagent_ended",
        payload: {
          task_id: "late",
          run_id: null,
          agent_tool_use_id: null,
          status: "stopped",
          summary: "停止後に届いた終了",
          truncated: false,
          usage: null,
        },
      },
    ]);
    await clock.advance(180_000);
    expect(
      runner.runtime.store.readTimelineSnapshot((reader) =>
        reader.latestTimelineReport(conversationId),
      ),
    ).toEqual({
      throughSeq: undefined,
      savedAt: undefined,
      text: undefined,
    });
    (
      await runner.runtime.send(conversationId, { text: "続き", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(conversationId)?.runState).toBe("idle");
    await clock.advance(180_000);
    await expect
      .poll(
        () =>
          runner.runtime.store.readTimelineSnapshot((reader) =>
            reader.latestTimelineReport(conversationId),
          ).text,
      )
      .toBe("再開後の報告");
  } finally {
    await runner.shutdown();
  }
});

it("最新時刻と最大末尾が別のレポートにあっても、再起動後の期限と未報告の範囲を引き継ぐ", async () => {
  const clock = new ManualClock(100_000);
  const agent = new ScriptedAgent({
    rules: [{ match: "^再開した作業$", steps: [{ text: "再開後に調べた" }, { end: "success" }] }],
    completions: [
      { purpose: "timeline_report", match: "再開後に調べた", text: reportReply("新しい報告") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    seedConversation();
    database.db
      .update(conversationEvents)
      .set({
        payload: { origin: "developer", text: "依頼", images: [] },
      })
      .where(eq(conversationEvents.seq, 1))
      .run();
    database.db
      .update(conversationEvents)
      .set({
        payload: {
          name: "Bash",
          input: { command: "npm test" },
          tool_use_id: "before",
          parent_tool_use_id: null,
        },
      })
      .where(eq(conversationEvents.seq, 2))
      .run();
    database.sqlite
      .prepare("UPDATE conversations SET last_seq=2, run_state='idle' WHERE id='chat'")
      .run();
    const store = runner.runtime.store;
    expect(store.saveTimelineReport("chat", 1, 90_000, "時刻が新しい報告", sampleRecap)).toBe(true);
    expect(store.saveTimelineReport("chat", 2, 80_000, "番号が新しい報告", sampleRecap)).toBe(true);
    await runner.runtime.send("chat", { text: "再開した作業", images: [], origin: "developer" });
    await expect.poll(() => store.get("chat")?.runState).toBe("idle");
    await clock.advance(169_999);
    expect(store.readTimelineSnapshot((reader) => reader.latestTimelineReport("chat")).text).toBe(
      "時刻が新しい報告",
    );
    await clock.advance(1);
    await expect
      .poll(() => store.readTimelineSnapshot((reader) => reader.latestTimelineReport("chat")).text)
      .toBe("新しい報告");
    expect(complete.mock.lastCall?.[0].prompt).toBe(
      `前回の概要:\n${JSON.stringify(sampleRecap)}\n\n前回の報告:\n時刻が新しい報告\n\n現在の計画:\n計画はまだありません。\n\n今回の作業記録:\n開発者: 再開した作業\nAI: 再開後に調べた`,
    );
  } finally {
    await runner.shutdown();
  }
});

it("定期レポートを作る途中で別の接続が報告と計画の操作を更新しても、同じ時点の計画と報告を渡す", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [{ match: "^依頼$", steps: [{ text: "調査した" }, { end: "success" }] }],
    completions: [
      { purpose: "timeline_report", match: "調査した", text: reportReply("今回の報告") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  const writer = new Database(database.sqlite.name, { timeout: 0 });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "移行", cwd: home })
    )._unsafeUnwrap();
    const journal = (title: string) => [
      { at: 1, toolUseId: "import", ops: [{ op: "add", id: "plan", title }] },
    ];
    seedTimelineImport(database.db, id, {
      journal: journal("更新前の計画"),
      reports: [{ at: 1, text: "更新前の報告" }],
    });
    copyTimelineEntries(database.sqlite);
    let writeOnRead = false;
    database.sqlite.function("update_timeline_after_report_read", (reports) => {
      if (writeOnRead) {
        writeOnRead = false;
        writer
          .prepare("UPDATE timeline_imports SET reports=? WHERE conversation_id=?")
          .run('[{"at":2,"text":"更新後の報告"}]', id);
        writer
          .prepare("UPDATE timeline_entries SET ops=? WHERE conversation_id=?")
          .run(JSON.stringify([{ op: "add", id: "plan", title: "更新後の計画" }]), id);
      }
      return reports;
    });
    database.sqlite.exec(`
      CREATE TEMP VIEW timeline_imports AS
      SELECT conversation_id, journal, update_timeline_after_report_read(reports) AS reports, comments
      FROM main.timeline_imports
    `);
    (
      await runner.runtime.send(id, { text: "依頼", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    writeOnRead = true;
    await clock.advance(180_000);
    const request = complete.mock.calls.find(([entry]) => entry.purpose === "timeline_report");
    expect(request?.[0].prompt).toBe(
      '会話の題名:\n移行\n\n前回の報告:\n更新前の報告\n\n現在の計画:\n- "更新前の計画" (ID "plan") pending 0.00%\n\n今回の作業記録:\n開発者: 依頼\nAI: 調査した',
    );
    expect(
      writer.prepare("SELECT reports FROM timeline_imports WHERE conversation_id=?").get(id),
    ).toEqual({ reports: '[{"at":2,"text":"更新後の報告"}]' });
  } finally {
    writer.close();
    await runner.shutdown();
  }
});

it("保存した計画・相談・定期レポートで購読者が読み直せ、ランナーとの再接続でも同じ記録番号から読める", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [
      {
        match: "^計画$",
        steps: [
          {
            tool: "mcp__mantra__timeline_tasks",
            input: { ops: [{ op: "add", id: "a", title: "CSV" }] },
          },
          { end: "success" },
        ],
      },
      { match: "^続けて$", steps: [{ text: "追加で動作を確認した" }, { end: "success" }] },
    ],
    completions: [
      {
        purpose: "timeline_report",
        match: "追加で動作を確認した",
        text: reportReply("追加の報告"),
      },
      { purpose: "timeline_report", match: "timeline_tasks", text: reportReply("初回の報告") },
    ],
  });
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  const hub = new WsHub(database.sqlite);
  let runnerConnected = false;
  const link = new RunnerLink({
    socket: join(home, "runner.sock"),
    clock,
    log: () => {},
    notice: (notice) => hub.notice(notice),
    connection: (connected) => {
      runnerConnected = connected;
      hub.connection(connected);
    },
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "配信",
        cwd: home,
      })
    )._unsafeUnwrap();
    const topic = `conversation:${id}` as const;
    const watching: ServerMessage[] = [];
    const watch = (seen: ServerMessage[], after = 0): HubClient => {
      const client = {
        bufferedAmount: 0,
        send: (value: string) => seen.push(JSON.parse(value)),
        close: () => {},
      };
      hub.add(client);
      hub.receive(client, { op: "subscribe", topic, after });
      return client;
    };
    const timeline = async () => {
      const response = await app().request(
        `/api/conversations/${id}/progress`,
        {},
        incomingWith("127.0.0.1", 1234),
      );
      return progressResponseSchema.parse(await response.json()).timeline;
    };
    const changed = () =>
      watching.filter(
        (message) =>
          message.type === "changed" &&
          (message.payload.parts?.includes("timeline") || message.payload.parts?.length === 0),
      );
    watch(watching);
    link.start();
    await expect.poll(() => runnerConnected).toBe(true);
    watching.length = 0;
    expect((await timeline())?.tasks).toEqual([]);
    const send = async (text: string) => {
      (await runner.runtime.send(id, { text, origin: "developer", images: [] }))._unsafeUnwrap();
      await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    };
    await send("計画");
    await expect.poll(() => changed().length).toBe(1);
    expect((await timeline())?.tasks).toMatchObject([{ id: "a", title: "CSV" }]);

    await send("タイムラインのタスク a「CSV」について: この方法で相談");
    await expect.poll(() => changed().length).toBe(2);
    expect((await timeline())?.comments).toMatchObject([{ taskId: "a", text: "この方法で相談" }]);

    const lastSeq = () => runner.runtime.store.get(id)!.lastSeq;
    const beforeFirstReport = lastSeq();
    await clock.advance(180_000);
    await expect.poll(() => changed().length).toBe(3);
    expect(changed().at(-1)?.seq).toBe(beforeFirstReport);
    expect(lastSeq()).toBe(beforeFirstReport);
    expect((await timeline())?.reports).toMatchObject([{ text: "初回の報告" }]);

    await send("続けて");
    const beforeSecondReport = lastSeq();
    link.stop();
    watching.length = 0;
    await clock.advance(180_000);
    expect(lastSeq()).toBe(beforeSecondReport);
    expect(changed()).toHaveLength(0);

    const resubscribed: ServerMessage[] = [];
    watch(resubscribed, beforeSecondReport);
    expect(resubscribed).toEqual([]);
    expect((await timeline())?.reports).toMatchObject([
      { text: "追加の報告" },
      { text: "初回の報告" },
    ]);

    link.start();
    const refresh = {
      topic,
      type: "changed",
      seq: beforeSecondReport,
      payload: { parts: [] },
    };
    await expect
      .poll(() => ({ watching: changed(), resubscribed }))
      .toEqual({
        watching: [refresh],
        resubscribed: [
          refresh,
          {
            topic: "app",
            type: "usage_windows",
            seq: expect.any(Number),
            payload: {
              agents: [],
              providers: [],
              windows: { claude: null, codex: null, "ollama-cloud": null, fireworks: null },
            },
          },
        ],
      });
    expect((await timeline())?.reports[0]).toMatchObject({ text: "追加の報告" });
  } finally {
    link.stop();
    await runner.shutdown();
  }
});

it.each(["call-first", "result-first"] as const)(
  "サブエージェントの計画は %s でも成功と呼び出しが揃うまで報告せず、重複結果を数えない",
  async (order) => {
    const clock = new ManualClock(10_000);
    const agent = new ScriptedAgent({
      rules: [{ match: "^待機$", steps: [{ hold: true }] }],
      completions: [
        { purpose: "timeline_report", match: "子の作業", text: reportReply("子の進捗") },
      ],
    });
    const complete = vi.spyOn(agent, "complete");
    const runner = await startRunnerApp({
      database,
      agent,
      clock,
      environment: testEnvironment(home),
      log: () => {},
    });
    try {
      const { conversationId: id } = (
        await runner.runtime.start({
          projectId: "p",
          kind: "chat",
          title: "サブエージェントの仕事",
          cwd: home,
        })
      )._unsafeUnwrap();
      (
        await runner.runtime.send(id, { text: "待機", images: [], origin: "developer" })
      )._unsafeUnwrap();
      const call = {
        type: "tool_use" as const,
        payload: {
          name: "mcp__mantra__timeline_tasks",
          input: { ops: [{ op: "add", id: "child", title: "子の作業" }] },
          tool_use_id: "child-write",
          parent_tool_use_id: "child-call",
        },
      };
      const result = {
        type: "tool_result" as const,
        payload: {
          tool_use_id: "child-write",
          parent_tool_use_id: "child-call",
          is_error: false,
          content: "",
          bytes: 0,
          truncated: false,
        },
      };
      const intervals = () =>
        complete.mock.calls.filter(([request]) => request.purpose === "timeline_report");
      const [first, second] = order === "call-first" ? [call, result] : [result, call];
      runner.runtime.record(id, [first]);
      await clock.advance(180_000);
      expect(intervals()).toHaveLength(0);
      runner.runtime.record(id, [second]);
      const through = runner.runtime.store.get(id)?.lastSeq;
      await clock.advance(180_000);
      await expect
        .poll(() =>
          runner.runtime.store.readTimelineSnapshot((reader) => reader.latestTimelineReport(id)),
        )
        .toMatchObject({
          throughSeq: through,
          text: "子の進捗",
        });
      expect(intervals()[0]?.[0].prompt.split("\n\n今回の作業記録:\n")[1]).toBe(
        "開発者: 待機\nツール: mcp__mantra__timeline_tasks (成功)",
      );
      runner.runtime.record(id, [result]);
      await clock.advance(180_000);
      expect(intervals()).toHaveLength(1);
    } finally {
      await runner.shutdown();
    }
  },
);

it.each([
  {
    label: "停止理由なし",
    terminalReason: undefined,
    limited: false,
    reason: "エージェントでの実行",
  },
  {
    label: "blocking_limit",
    terminalReason: "blocking_limit",
    limited: false,
    reason: "エージェントでの実行",
  },
  { label: "利用枠の拒否", terminalReason: "blocking_limit", limited: true, reason: "利用枠切れ" },
])(
  "Claude の $label で失敗した報告は公開せず、次の期限に同じ記録を使う",
  async ({ terminalReason, limited, reason }) => {
    const clock = new ManualClock(10_000);
    const log = vi.fn();
    const reportsFromSdk = [
      reportReply("最初の報告"),
      "非公開の SDK エラー本文",
      reportReply("再試行で作った報告"),
    ];
    const query = vi.fn((_request: Parameters<SdkApi["query"]>[0]) => {
      const text = reportsFromSdk.shift()!;
      const failed = text === "非公開の SDK エラー本文";
      return {
        async *[Symbol.asyncIterator]() {
          if (failed && limited)
            yield { type: "rate_limit_event", rate_limit_info: { status: "rejected" } };
          yield {
            type: "assistant",
            uuid: "report-assistant",
            message: { content: [{ type: "text", text }] },
          };
          yield {
            type: "result",
            subtype: "success",
            is_error: failed,
            result: text,
            ...(failed && terminalReason ? { terminal_reason: terminalReason } : {}),
            usage: { input_tokens: 12, output_tokens: 34 },
          };
        },
        interrupt: async () => {},
        stopTask: async () => {},
        supportedCommands: async () => [],
        close: () => {},
      };
    });
    const claude = new ClaudeAgentSdk({ query, forkSession: async () => ({ sessionId: "fork" }) });
    const agent: AgentPort = new ScriptedAgent({
      rules: [
        { match: "^最初$", steps: [{ text: "仕様を確認した" }, { end: "success" }] },
        { match: "^次$", steps: [{ text: "出力を直した" }, { end: "success" }] },
      ],
    });
    vi.spyOn(agent, "complete").mockImplementation(async (request) =>
      request.purpose === "timeline_report"
        ? claude.complete(request)
        : err({ message: "題名なし" }),
    );
    const runner = await startRunnerApp({
      database,
      agent,
      clock,
      environment: testEnvironment(home),
      log,
    });
    try {
      const { conversationId: id } = (
        await runner.runtime.start({
          projectId: "p",
          kind: "chat",
          title: "定期レポート",
          cwd: home,
        })
      )._unsafeUnwrap();
      const reports = async () => {
        const response = await app().request(
          `/api/conversations/${id}/progress`,
          {},
          incomingWith("127.0.0.1", 1234),
        );
        return progressResponseSchema.parse(await response.json()).timeline?.reports;
      };
      const send = async (text: string) => {
        (await runner.runtime.send(id, { text, origin: "developer", images: [] }))._unsafeUnwrap();
        await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
      };

      await send("最初");
      await clock.advance(180_000);
      const previous = { at: 190_000, text: "最初の報告" };
      await expect.poll(reports).toEqual([previous]);

      await send("次");
      await clock.advance(180_000);
      await expect
        .poll(() => log.mock.calls.map(([entry]) => entry.message))
        .toContain(`タイムラインの定期レポートを生成できませんでした (${reason})。`);
      expect(JSON.stringify(log.mock.calls)).not.toContain("非公開の SDK エラー本文");
      expect(await reports()).toEqual([previous]);
      expect(runner.runtime.store.get(id)?.runState).toBe("idle");

      await clock.advance(179_999);
      expect(query).toHaveBeenCalledTimes(2);
      await clock.advance(1);
      await expect.poll(reports).toEqual([{ at: 550_000, text: "再試行で作った報告" }, previous]);
      const prompts = query.mock.calls.map(([request]) => request.prompt);
      const retryPrompt =
        `会話の題名:\n定期レポート\n\n前回の概要:\n${JSON.stringify(sampleRecap)}\n\n` +
        "前回の報告:\n最初の報告\n\n現在の計画:\n計画はまだありません。\n\n今回の作業記録:\n開発者: 次\nAI: 出力を直した";
      expect(prompts.slice(1)).toEqual([retryPrompt, retryPrompt]);
    } finally {
      await runner.shutdown();
    }
  },
);

it.each([
  { kind: "usage_limit", reason: "利用枠切れ" },
  { kind: "connection", reason: "エージェントとの接続" },
  { kind: "request_rejected", reason: "エージェントによる要求の拒否" },
  { kind: "execution", reason: "エージェントでの実行" },
  { kind: undefined, reason: "エージェントによる生成" },
] as const)("エージェントの失敗はランナーのログに $reason と記録する", async ({ kind, reason }) => {
  const clock = new ManualClock(10_000);
  const log = vi.fn();
  const agent: AgentPort = new ScriptedAgent({
    rules: [{ match: "^失敗$", steps: [{ text: "途中の作業" }, { end: "success" }] }],
  });
  vi.spyOn(agent, "complete").mockImplementation(async (request) =>
    request.purpose === "timeline_report"
      ? err({ message: "非公開の入力を含む原因", ...(kind ? { kind } : {}) })
      : err({ message: "題名なし" }),
  );
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log,
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "生成失敗",
        cwd: home,
      })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "失敗", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    await clock.advance(180_000);
    await expect
      .poll(() => log.mock.calls.map(([entry]) => entry.message))
      .toContain(`タイムラインの定期レポートを生成できませんでした (${reason})。`);
    expect(JSON.stringify(log.mock.calls)).not.toContain("非公開の入力を含む原因");
    expect(
      runner.runtime.store.readTimelineSnapshot((reader) => reader.latestTimelineReport(id)).text,
    ).toBeUndefined();
  } finally {
    await runner.shutdown();
  }
});

it.each([
  {
    name: "10 KiB ちょうどの入力はすべて渡す",
    text: "a".repeat(10 * 1024 - Buffer.byteLength("開発者: 依頼\nAI: ")),
    finish: [],
    expected:
      "開発者: 依頼\nAI: " + "a".repeat(10 * 1024 - Buffer.byteLength("開発者: 依頼\nAI: ")),
  },
  {
    name: "省略の案内込みで 10 KiB に収め、UTF-8 と発言順を保つ",
    text: "案".repeat(3408),
    finish: [{ text: "最後" }],
    expected:
      "（古い記録の一部を省略しました）\nAI: " +
      "案".repeat(
        Math.floor(
          (10 * 1024 - Buffer.byteLength("（古い記録の一部を省略しました）\nAI: \nAI: 最後")) / 3,
        ),
      ) +
      "\nAI: 最後",
  },
])("定期レポートの作業記録は $name", async ({ text, finish, expected }) => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [{ match: "^依頼$", steps: [{ text }, ...finish, { end: "success" }] }],
    completions: [
      { purpose: "timeline_report", match: "今回の作業記録", text: reportReply("報告") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "上限", cwd: home })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "依頼", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    await clock.advance(180_000);
    const request = complete.mock.calls.find(([entry]) => entry.purpose === "timeline_report");
    expect(request?.[0].prompt.split("\n\n今回の作業記録:\n")[1]).toBe(expected);
  } finally {
    await runner.shutdown();
  }
});

const recapFor = (purpose: string, status: string) => ({
  purpose,
  status,
  decisions: ["書き出しは UTF-8 の BOM 付きにする"],
  pending: [],
  next: ["BOM 付きのときのテストを書く"],
});

async function recapRunner(completions: { match: string; text: string }[]) {
  const clock = new ManualClock(10_000);
  const log = vi.fn();
  const agent = new ScriptedAgent({
    rules: [
      { match: "^最初$", steps: [{ text: "書き出しの正常系を実装した" }, { end: "success" }] },
      { match: "^次$", steps: [{ text: "BOM 付きのときを実装した" }, { end: "success" }] },
    ],
    completions: completions.map((entry) => ({ purpose: "timeline_report", ...entry })),
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log,
  });
  const { conversationId: id } = (
    await runner.runtime.start({ projectId: "p", kind: "chat", title: "文字化け", cwd: home })
  )._unsafeUnwrap();
  const send = async (text: string) => {
    (await runner.runtime.send(id, { text, images: [], origin: "developer" }))._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
  };
  const timeline = async () => {
    const response = await app().request(
      `/api/conversations/${id}/progress`,
      {},
      incomingWith("127.0.0.1", 1234),
    );
    const parsed = progressResponseSchema.parse(await response.json()).timeline;
    return { recap: parsed?.recap, reports: parsed?.reports };
  };
  const prompts = () =>
    complete.mock.calls.flatMap(([request]) =>
      request.purpose === "timeline_report" ? [request.prompt] : [],
    );
  return { clock, log, runner, id, send, timeline, prompts };
}

it("（US-093）作業が続く会話では、3 分以上の間隔で概要が書き直され、前の報告から進んだことだけを書いた報告が 1 件増える", async () => {
  const first = recapFor("注文 CSV の文字化けを直す", "書き出しの正常系が終わった");
  const second = recapFor("注文 CSV の文字化けを直す", "BOM 付きのときが終わった");
  const f = await recapRunner([
    { match: "BOM 付きのときを実装した", text: reportReply("- BOM 付きのときを実装した", second) },
    {
      match: "書き出しの正常系を実装した",
      text: `\`\`\`json\n${reportReply("- 書き出しの正常系を実装した", first)}\n\`\`\``,
    },
  ]);
  try {
    await f.send("最初");
    await f.clock.advance(180_000);
    await expect.poll(f.timeline).toEqual({
      recap: { at: 190_000, ...first },
      reports: [{ at: 190_000, text: "- 書き出しの正常系を実装した" }],
    });

    await f.send("次");
    await f.clock.advance(180_000);
    await expect.poll(f.timeline).toEqual({
      recap: { at: 370_000, ...second },
      reports: [
        { at: 370_000, text: "- BOM 付きのときを実装した" },
        { at: 190_000, text: "- 書き出しの正常系を実装した" },
      ],
    });
    expect(f.prompts()).toEqual([
      "会話の題名:\n文字化け\n\n前回の報告:\n\n\n現在の計画:\n計画はまだありません。\n\n今回の作業記録:\n開発者: 最初\nAI: 書き出しの正常系を実装した",
      `会話の題名:\n文字化け\n\n前回の概要:\n${JSON.stringify(first)}\n\n前回の報告:\n- 書き出しの正常系を実装した\n\n現在の計画:\n計画はまだありません。\n\n今回の作業記録:\n開発者: 次\nAI: BOM 付きのときを実装した`,
    ]);
    expect(
      database.sqlite
        .prepare("SELECT text, recap FROM timeline_reports WHERE conversation_id=? ORDER BY 1")
        .all(f.id),
    ).toEqual([
      { text: "- BOM 付きのときを実装した", recap: JSON.stringify(second) },
      { text: "- 書き出しの正常系を実装した", recap: JSON.stringify(first) },
    ]);
  } finally {
    await f.runner.shutdown();
  }
});

it("（US-093）小さいモデルが項目の欠けた JSON を返すと、概要も報告も保存されず、前の概要が出続ける", async () => {
  const text = JSON.stringify({ recap: { purpose: "目的" }, report: "- BOM 付き" });
  const first = recapFor("注文 CSV の文字化けを直す", "書き出しの正常系が終わった");
  const f = await recapRunner([
    { match: "BOM 付きのときを実装した", text },
    {
      match: "書き出しの正常系を実装した",
      text: reportReply("- 書き出しの正常系を実装した", first),
    },
  ]);
  try {
    await f.send("最初");
    await f.clock.advance(180_000);
    const saved = {
      recap: { at: 190_000, ...first },
      reports: [{ at: 190_000, text: "- 書き出しの正常系を実装した" }],
    };
    await expect.poll(f.timeline).toEqual(saved);

    await f.send("次");
    await f.clock.advance(180_000);
    await expect
      .poll(() => f.log.mock.calls.map(([entry]) => entry.message))
      .toContain("タイムラインの定期レポートを生成できませんでした (返す形に合わない本文)。");
    expect(await f.timeline()).toEqual(saved);
  } finally {
    await f.runner.shutdown();
  }
});

it("（US-093）開発者が質問に答えると、次に概要を書き直す材料に、その質問と回答が入る", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [
      {
        match: "^依頼$",
        steps: [
          {
            ask: [
              {
                question: "文字コードはどれにしますか",
                header: "文字コード",
                options: [
                  { label: "UTF-8", description: "" },
                  { label: "Shift_JIS", description: "" },
                ],
                multi_select: false,
              },
            ],
          },
          {
            tool: "mcp__mantra__ask_developer",
            input: { questions: [{ text: "手元のサーバーを止めますか?" }] },
          },
          { end: "success" },
        ],
      },
      { match: "^止めなくていい$", steps: [{ text: "了解しました" }, { end: "success" }] },
    ],
    completions: [
      { purpose: "timeline_report", match: "了解しました", text: reportReply("- 了解") },
      { purpose: "timeline_report", match: "文字コードはどれ", text: reportReply("- 質問") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  const records = () =>
    complete.mock.calls.flatMap(([request]) =>
      request.purpose === "timeline_report"
        ? [request.prompt.split("\n\n今回の作業記録:\n")[1]]
        : [],
    );
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "質問", cwd: home })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "依頼", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("waiting_answer");
    await clock.advance(180_000);
    await expect.poll(records).toEqual(["開発者: 依頼\nAI の質問: 文字コードはどれにしますか"]);

    const question = runner.runtime.store.events(id).find((event) => event.type === "question");
    if (question?.type !== "question") throw new Error("質問がありません");
    await runner.runtime.answer(id, question.payload.request_id, {
      "0": { choices: ["UTF-8"], text: null },
    });
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("waiting_answer");
    const asked = runner.runtime.store
      .events(id)
      .find(
        (event) =>
          event.type === "question" && event.payload.request_id !== question.payload.request_id,
      );
    if (asked?.type !== "question") throw new Error("質問がありません");
    await runner.runtime.answer(id, asked.payload.request_id, {
      "0": { choices: [], text: "止めなくていい" },
    });
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    (
      await runner.runtime.send(id, { text: "止めなくていい", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    await clock.advance(180_000);
    await expect
      .poll(() => records()[1])
      .toBe(
        [
          "Q: 文字コードはどれにしますか\nA: UTF-8",
          "Q: 手元のサーバーを止めますか?\nA: 止めなくていい",
          "ツール: mcp__mantra__ask_developer (成功)",
          "開発者: 止めなくていい",
          "AI: 了解しました",
        ].join("\n"),
      );
  } finally {
    await runner.shutdown();
  }
});

it("待ちの消えた質問への回答の発言は、問いを重ねずに本文のまま概要の材料に入る", async () => {
  const clock = new ManualClock(10_000);
  const agent = new ScriptedAgent({
    rules: [{ match: "^待機$", steps: [{ hold: true }] }],
    completions: [
      { purpose: "timeline_report", match: "今回の作業記録", text: reportReply("- 回答") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "回答", cwd: home })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "待機", images: [], origin: "developer" })
    )._unsafeUnwrap();
    runner.runtime.record(id, [
      {
        type: "user_message",
        payload: { text: "Q: 期限は?\nA: 30 分", images: [], origin: "answer_text" },
      },
      { type: "assistant_text", payload: { text: "30 分にします", parent_tool_use_id: null } },
    ]);
    await clock.advance(180_000);
    await expect
      .poll(() =>
        complete.mock.calls.flatMap(([request]) =>
          request.purpose === "timeline_report"
            ? [request.prompt.split("\n\n今回の作業記録:\n")[1]]
            : [],
        ),
      )
      .toEqual(["開発者: 待機\nQ: 期限は?\nA: 30 分\nAI: 30 分にします"]);
  } finally {
    await runner.shutdown();
  }
});

it("概要と報告を作る入力には、最新の報告の先頭 1 KiB だけを渡す", async () => {
  const clock = new ManualClock(100_000);
  const agent = new ScriptedAgent({
    rules: [{ match: "^続き$", steps: [{ text: "続けた" }, { end: "success" }] }],
    completions: [{ purpose: "timeline_report", match: "続けた", text: reportReply("- 続けた") }],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({ projectId: "p", kind: "chat", title: "長い報告", cwd: home })
    )._unsafeUnwrap();
    expect(
      runner.runtime.store.saveTimelineReport(id, 0, 90_000, "a".repeat(1025), sampleRecap),
    ).toBe(true);
    (
      await runner.runtime.send(id, { text: "続き", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    await clock.advance(180_000);
    await expect
      .poll(
        () =>
          complete.mock.calls
            .find(([request]) => request.purpose === "timeline_report")?.[0]
            .prompt.split("前回の報告:\n")[1]
            ?.split("\n\n")[0],
      )
      .toBe("a".repeat(1024));
  } finally {
    await runner.shutdown();
  }
});

it("Ollama Cloud の会話の定期レポートには、その会話の接続先とモデルを使う", async () => {
  const clock = new ManualClock(10_000);
  database.db
    .insert(projects)
    .values({
      id: "ollama-project",
      workspaceId: "w",
      name: "ollama",
      path: home,
      defaultBranch: "main",
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "qwen3:cloud",
      modelApiProvider: "ollama-cloud",
    })
    .run();
  const agent = new ScriptedAgent({
    rules: [{ match: "^依頼$", steps: [{ text: "調査した" }, { end: "success" }] }],
    completions: [
      { purpose: "timeline_report", match: "今回の作業記録", text: reportReply("報告") },
    ],
  });
  const complete = vi.spyOn(agent, "complete");
  const runner = await startRunnerApp({
    database,
    agent,
    clock,
    environment: testEnvironment(home),
    log: () => {},
  });
  try {
    const { conversationId: id } = (
      await runner.runtime.start({
        projectId: "ollama-project",
        kind: "chat",
        title: "レポート",
        cwd: home,
      })
    )._unsafeUnwrap();
    (
      await runner.runtime.send(id, { text: "依頼", images: [], origin: "developer" })
    )._unsafeUnwrap();
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("idle");
    await clock.advance(180_000);
    const request = complete.mock.calls.find(([entry]) => entry.purpose === "timeline_report");
    expect(request?.[0]).toMatchObject({
      agent: "claude",
      apiProvider: "ollama-cloud",
      selectedModel: "qwen3:cloud",
      purpose: "timeline_report",
    });
  } finally {
    await runner.shutdown();
  }
});

it("進捗の API のイベント読み込みは 4 列だけを選び、全列を読んだときと同じ応答になる", async () => {
  seedConversation();
  database.db
    .insert(conversationEvents)
    .values({
      conversationId: "chat",
      seq: 3,
      type: "tool_result",
      payload: { tool_use_id: "t", is_error: false, lines: 1 },
      sdkUuid: "uuid-3",
      createdAt: 300,
      contentZ: Buffer.from("not-zstd"),
    })
    .run();
  const repository = createProgressRepository(database.db, database.sqlite);
  const sql: string[] = [];
  const prepare = database.sqlite.prepare.bind(database.sqlite);
  const spy = vi.spyOn(database.sqlite, "prepare").mockImplementation((statement: string) => {
    sql.push(statement);
    return prepare(statement);
  });
  let fourColumns;
  try {
    fourColumns = await conversationProgress("chat", { repository });
  } finally {
    spy.mockRestore();
  }
  const allColumns = await conversationProgress("chat", {
    repository: {
      ...repository,
      conversationEvents: (id) =>
        ok(
          database.db
            .select()
            .from(conversationEvents)
            .where(eq(conversationEvents.conversationId, id))
            .orderBy(conversationEvents.seq)
            .all()
            .map(({ seq, type, payload, createdAt }) => ({ seq, type, payload, createdAt })),
        ),
    },
  });
  const eventQuery = sql.find((statement) => statement.includes('from "conversation_events"'))!;
  const selected = eventQuery.slice(eventQuery.indexOf("select") + 6, eventQuery.indexOf(" from"));
  expect({
    same: fourColumns._unsafeUnwrap(),
    all: allColumns._unsafeUnwrap(),
    selected: selected.split(",").map((column) => column.trim().replaceAll('"', "")),
  }).toEqual({
    same: allColumns._unsafeUnwrap(),
    all: allColumns._unsafeUnwrap(),
    selected: expect.arrayContaining(["seq", "type", "payload", "created_at"]),
  });
  expect(selected).not.toContain("content_z");
  expect(selected).not.toContain("sdk_uuid");
  expect(selected).not.toContain("conversation_id");
});
