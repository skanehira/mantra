import { beforeEach, afterEach } from "vite-plus/test";
import { ok } from "neverthrow";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../shared/db/test-helpers";
import { projects, workspaces, conversations, conversationEvents } from "../../../shared/db/schema";
import { createApp } from "../../app";
import { incomingWith } from "../identity/test-support";
import { createConversationDependencies } from "../conversation/adapter/dependencies";
import { createInboxRepository } from "./adapter/inbox-repository";
import type { InboxDependencies } from "./domain/ports";
import type { InboxCard, InboxResponse, InboxRow } from "../../../shared/inbox/schema";
export function inboxFixture(inbox: Partial<InboxDependencies> = {}) {
  let opened: OpenedDatabase;
  let home: string;
  let app: ReturnType<typeof createApp>;
  let changed: { id: string; parts: string[] }[];
  let now: number;
  beforeEach(() => {
    changed = [];
    now = 1000;
    home = createTempHome();
    opened = openMigratedDatabase(home);
    opened.db
      .insert(workspaces)
      .values([
        { id: "w", name: "仕事", createdAt: 0 },
        { id: "w2", name: "個人開発", createdAt: 1 },
      ])
      .run();
    opened.db
      .insert(projects)
      .values([
        { workspaceId: "w", id: "p", name: "project-p", path: "/p", defaultBranch: "main" },
        { workspaceId: "w2", id: "q", name: "project-q", path: "/q", defaultBranch: "main" },
      ])
      .run();
    app = createApp({
      build: "test",
      inbox: {
        repository: createInboxRepository(() => opened.db),
        resetTime: () => "12:34",
        ...inbox,
      },
      conversations: createConversationDependencies({
        sqlite: opened.sqlite,
        runner: { call: async () => ok({ status: 200, body: {} }) },
        id: () => "01J00000000000000000000009",
        now: () => now,
        changed: (id, parts) => changed.push({ id, parts }),
        reopened: () => {},
      }),
    });
  });
  afterEach(() => {
    opened?.close();
    if (home) removeTempHome(home);
  });
  return {
    get db() {
      return opened.db;
    },
    get sqlite() {
      return opened.sqlite;
    },
    get changed() {
      return changed;
    },
    setNow(value: number) {
      now = value;
    },
    request(path: string, ip = "127.0.0.1") {
      return app.request(path, {}, incomingWith(ip, 5000));
    },
    send(path: string, method: string, input?: unknown) {
      return app.request(
        path,
        {
          method,
          ...(input === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(input) }),
        },
        incomingWith("127.0.0.1", 5000),
      );
    },
    conversation(id: string, values: Partial<typeof conversations.$inferInsert> = {}) {
      const kind = values.kind ?? "chat";
      const endedByClosedAt =
        kind === "chat" && values.closedAt != null && values.stage === undefined;
      opened.db
        .insert(conversations)
        .values({
          id,
          projectId: "p",
          kind,
          cwd: "/p",
          title: id,
          lastActivityAt: 100,
          ...(endedByClosedAt
            ? { stage: "done", stageChangedAt: values.closedAt, stageManual: true, closedAt: null }
            : {}),
          ...values,
        })
        .run();
    },
    event(
      conversationId: string,
      seq: number,
      type: string,
      payload: unknown = {},
      createdAt = 100,
    ) {
      opened.db
        .insert(conversationEvents)
        .values({ conversationId, seq, type, payload, createdAt })
        .run();
    },
    work(conversationId: string, workTimeMs: number, growingSince: number | null = null) {
      opened.sqlite
        .prepare(
          "INSERT INTO conversation_work (conversation_id, work_time_ms, growing_since) VALUES (?, ?, ?)",
        )
        .run(conversationId, workTimeMs, growingSince);
    },
  };
}
export function expectedRow(values: Partial<InboxRow>): InboxRow {
  return {
    key: "conversation:c",
    id: "c",
    project: { id: "p", name: "project-p" },
    title: "c",
    section: "instruction",
    reason: "turn_ended",
    status: "",
    notice: "",
    unread: false,
    lastActivityAt: 100,
    threadAnswers: 0,
    activity: null,
    pullRequests: null,
    ...values,
  };
}
export function expectedCard(values: Partial<InboxCard>): InboxCard {
  return {
    key: "conversation:c",
    id: "c",
    project: { id: "p", name: "project-p" },
    title: "c",
    sign: "instruction",
    section: "instruction",
    reason: "turn_ended",
    status: "",
    statusDetail: "",
    notice: "",
    stage: "応答",
    pullRequests: null,
    unread: false,
    lastActivityAt: 100,
    stageLabel: null,
    stageChangedAt: null,
    workDurationMs: null,
    workTime: null,
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    merge: null,
    prMerge: null,
    scheduleTasks: [],
    scheduleTaskCount: 0,
    ...values,
  };
}
export function boardOf(body: InboxResponse): Record<string, InboxCard[]> {
  return Object.fromEntries(body.columns.map((column) => [column.name, column.cards]));
}
export const emptyBoard = {
  urgent: [],
  reply: [],
  design: [],
  implement: [],
  merge: [],
  pr: [],
  pending: [],
  done: [],
};
