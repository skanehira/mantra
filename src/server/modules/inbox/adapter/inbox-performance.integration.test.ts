import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import * as schema from "../../../../shared/db/schema";
import { directoriesIn } from "../../../../test/directories";
import { WsHub } from "../../../ws-hub";
import { createProgressRepository } from "../../conversation/adapter/progress-repository";
import { treeProgress } from "../../conversation/usecase/conversation-progress";
import type { InboxDependencies, InboxRepositoryPort, InboxSnapshot } from "../domain/ports";
import { buildInbox } from "../usecase/build-inbox";
import { createInboxRepository } from "./inbox-repository";

const copyPath = process.env.MANTRA_STORAGE_COPY;
const fixedNow = 1_700_000_000_000;

type LegacyTaskDurations = (
  requests: readonly { conversationId: string; completedAt: number; lastSeq: number }[],
  deps: { repository: unknown },
) => Map<string, number | null>;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function percentile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)]!;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function withCopy<T>(
  label: string,
  work: (opened: OpenedDatabase) => Promise<T>,
): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), `mantra-inbox-perf-${label}-`));
  const target = join(home, "mantra.db");
  copyFileSync(copyPath!, target);
  for (const suffix of ["-wal", "-shm"])
    if (existsSync(copyPath! + suffix)) copyFileSync(copyPath! + suffix, target + suffix);
  const opened = openDatabase(directoriesIn(home));
  try {
    return await work(opened);
  } finally {
    opened.close();
    rmSync(home, { recursive: true, force: true });
  }
}

type EventReadCapture = {
  rows: { conversationId: string; seq: number; type: string }[];
  bytes: number;
  sql: string | null;
  params: unknown[] | null;
};

function payloadBytes(value: unknown): number {
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (Buffer.isBuffer(value)) return value.length;
  if (value instanceof Uint8Array) return value.byteLength;
  if (value !== null && typeof value === "object") return Buffer.byteLength(JSON.stringify(value));
  return 0;
}

function contentBytes(value: unknown): number {
  if (Buffer.isBuffer(value)) return value.length;
  if (value instanceof Uint8Array) return value.byteLength;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  return 0;
}

function createEventReadCounter(sqlite: Database.Database) {
  let capture: EventReadCapture | null = null;
  const readsConversationEvents = (sqlText: string) =>
    /\bfrom\s+"?([A-Za-z_]+)"?/i.exec(sqlText)?.[1] === "conversation_events";
  function wrapStatement(statement: Database.Statement, sqlText: string) {
    let columnNames: string[] | null = null;
    const record = (args: unknown[], result: unknown) => {
      if (capture === null || !readsConversationEvents(sqlText)) return;
      capture.sql ??= sqlText;
      capture.params ??= args;
      const rows = result === undefined ? [] : Array.isArray(result) ? result : [result];
      if (rows.length === 0) return;
      columnNames ??= statement.columns().map((column) => column.name);
      for (const row of rows) {
        if (Array.isArray(row)) {
          const value = (name: string) => row[columnNames!.indexOf(name)];
          capture.rows.push({
            conversationId: value("conversation_id") as string,
            seq: value("seq") as number,
            type: value("type") as string,
          });
          capture.bytes += payloadBytes(value("payload")) + contentBytes(value("content_z"));
        } else {
          const object = row as Record<string, unknown>;
          capture.rows.push({
            conversationId: (object.conversation_id ?? object.conversationId) as string,
            seq: object.seq as number,
            type: object.type as string,
          });
          capture.bytes +=
            payloadBytes(object.payload) + contentBytes(object.content_z ?? object.contentZ);
        }
      }
    };
    const proxy: Database.Statement = new Proxy(statement, {
      get(target, property) {
        if (property === "raw") {
          return (...args: unknown[]) => {
            (target.raw as unknown as (...rawArgs: unknown[]) => unknown)(...args);
            return proxy;
          };
        }
        if (property === "all" || property === "get") {
          return (...args: unknown[]) => {
            const method = target[property] as unknown as (...methodArgs: unknown[]) => unknown;
            const result = method.apply(target, args);
            record(args, result);
            return result;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return proxy;
  }
  const proxied = new Proxy(sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => wrapStatement(target.prepare(sqlText), sqlText);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    sqlite: proxied,
    start() {
      capture = { rows: [], bytes: 0, sql: null, params: null };
    },
    stop(): EventReadCapture {
      const finished = capture;
      capture = null;
      return finished!;
    },
  };
}

function expectedReadableConversations(sqlite: Database.Database) {
  type ConversationRow = {
    id: string;
    kind: string;
    parentId: string | null;
    stage: string | null;
    stageManual: number;
    closedAt: number | null;
  };
  const conversationRows = sqlite
    .prepare(
      "SELECT id, kind, parent_conversation_id AS parentId, stage, stage_manual AS stageManual, closed_at AS closedAt FROM conversations",
    )
    .all() as ConversationRow[];
  const prStates = new Map<string, (string | null)[]>();
  for (const row of sqlite
    .prepare("SELECT conversation_id AS id, state FROM conversation_pull_requests")
    .all() as { id: string; state: string | null }[]) {
    const states = prStates.get(row.id) ?? [];
    states.push(row.state);
    prStates.set(row.id, states);
  }
  const mergingApprovals = new Set(
    (
      sqlite
        .prepare(
          "SELECT conversation_id AS id FROM conversation_merge_approvals WHERE merging_started_at IS NOT NULL",
        )
        .all() as { id: string }[]
    ).map((row) => row.id),
  );
  const mergingPrMerges = new Set(
    (
      sqlite
        .prepare("SELECT conversation_id AS id FROM conversation_pr_merges WHERE state = 'merging'")
        .all() as { id: string }[]
    ).map((row) => row.id),
  );
  const endedChat = (row: ConversationRow) => {
    if (row.kind !== "chat") return false;
    if (row.stage === "withdrawn") return true;
    if (row.stage !== "done" && row.stage !== "design_completed") return false;
    if (row.stageManual === 1) return true;
    const states = prStates.get(row.id) ?? [];
    return !states.some(
      (state) => state === null || !["closed", "not_found", "merged"].includes(state),
    );
  };
  const byId = new Map(conversationRows.map((row) => [row.id, row]));
  const ended = (row: ConversationRow) => {
    if (row.kind === "chat") return endedChat(row);
    if (row.closedAt !== null) return true;
    const parent = row.parentId === null ? undefined : byId.get(row.parentId);
    return parent !== undefined && parent.kind === "chat" && endedChat(parent);
  };
  const readable = new Set<string>();
  const endedChatsWithoutException = new Set<string>();
  for (const row of conversationRows) {
    const isEnded = ended(row);
    const exception =
      row.stageManual === 0 && (mergingApprovals.has(row.id) || mergingPrMerges.has(row.id));
    if (row.kind === "thread" || !isEnded || exception) readable.add(row.id);
    if (row.kind === "chat" && isEnded && !exception) endedChatsWithoutException.add(row.id);
  }
  return { readable, endedChatsWithoutException };
}

function expectedInboxEventKeys(
  sqlite: Database.Database,
  readable: Set<string>,
  scopeProjectId?: string,
) {
  const scoped =
    scopeProjectId === undefined
      ? sqlite
          .prepare(
            "SELECT c.id AS id FROM conversations c JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL",
          )
          .all()
      : sqlite
          .prepare(
            "SELECT c.id AS id FROM conversations c JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL WHERE c.project_id = ?",
          )
          .all(scopeProjectId);
  const ids = (scoped as { id: string }[]).map((row) => row.id).filter((id) => readable.has(id));
  const keys = new Set<string>();
  if (ids.length === 0) return keys;
  const rows = sqlite
    .prepare(
      `SELECT conversation_id AS id, seq, type, payload FROM conversation_events
       WHERE conversation_id IN (${ids.map(() => "?").join(",")})
       ORDER BY conversation_id, seq`,
    )
    .all(...ids) as { id: string; seq: number; type: string; payload: string }[];
  const skippedTypes = new Set(["subagent_started", "subagent_ended", "background_command_ended"]);
  const subagentTypes = new Set(["assistant_text", "tool_use", "tool_result", "diff"]);
  const isSubagent = (row: { type: string; payload: string }) => {
    if (skippedTypes.has(row.type)) return true;
    if (!subagentTypes.has(row.type)) return false;
    try {
      const payload = JSON.parse(row.payload) as Record<string, unknown> | null;
      return payload?.parent_tool_use_id != null;
    } catch {
      return false;
    }
  };
  const latestByType = new Map<string, number>();
  const latestMainText = new Map<string, number>();
  for (const row of rows) {
    if (row.type === "stopped") keys.add(`${row.id}:${row.seq}`);
    if (isSubagent(row)) continue;
    latestByType.set(`${row.id}:${row.type}`, row.seq);
    if (row.type === "assistant_text") latestMainText.set(row.id, row.seq);
  }
  for (const [key, seq] of latestByType) keys.add(`${key.split(":")[0]}:${seq}`);
  for (const [id, seq] of latestMainText) keys.add(`${id}:${seq}`);
  return keys;
}

function rowsReadSummary(
  capture: EventReadCapture,
  expected: { readable: Set<string>; endedChatsWithoutException: Set<string> },
  expectedKeys: Set<string>,
) {
  const endedChatRows = capture.rows.filter((row) =>
    expected.endedChatsWithoutException.has(row.conversationId),
  ).length;
  const unexpectedRows = capture.rows.filter(
    (row) => !expected.readable.has(row.conversationId),
  ).length;
  const seen = new Set<string>();
  let duplicateTypeRows = 0;
  const keys = new Set<string>();
  for (const row of capture.rows) {
    const key = `${row.conversationId}:${row.seq}`;
    keys.add(key);
    if (row.type === "stopped") continue;
    const typeKey = `${row.conversationId}:${row.type}`;
    if (seen.has(typeKey)) duplicateTypeRows += 1;
    else seen.add(typeKey);
  }
  const missingRows = [...expectedKeys].filter((key) => !keys.has(key)).length;
  const extraRows = [...keys].filter((key) => !expectedKeys.has(key)).length;
  return {
    count: capture.rows.length,
    bytes: capture.bytes,
    endedChatRows,
    unexpectedRows,
    duplicateTypeRows,
    missingRows,
    extraRows,
    matchesExpected: missingRows === 0 && extraRows === 0,
  };
}

function withAllEvents(sqlite: Database.Database, snapshot: InboxSnapshot): InboxSnapshot {
  const statement = sqlite.prepare(
    "SELECT seq, type, payload, created_at AS createdAt FROM conversation_events WHERE conversation_id = ? ORDER BY seq",
  );
  return {
    ...snapshot,
    projects: snapshot.projects.map((project) => ({
      ...project,
      conversations: project.conversations.map((conversation) => ({
        ...conversation,
        events: (
          statement.all(conversation.id) as {
            seq: number;
            type: string;
            payload: string;
            createdAt: number;
          }[]
        ).map((row) => ({
          seq: row.seq,
          type: row.type,
          payload: JSON.parse(row.payload),
          createdAt: row.createdAt,
        })),
      })),
    })),
  };
}

function collectNotificationSnapshot(sqlite: Database.Database) {
  return {
    notifications: sqlite
      .prepare(
        "SELECT id, target_kind, target_id, reason, title, body, created_at, dismissed_at FROM notifications ORDER BY id",
      )
      .all(),
    markers: sqlite
      .prepare(
        "SELECT key, value FROM settings WHERE key LIKE 'inbox_notification_markers:%' ORDER BY key",
      )
      .all(),
  };
}

function mostConversationsProjectId(sqlite: Database.Database): string {
  const row = sqlite
    .prepare(
      `SELECT c.project_id AS id, COUNT(*) AS count
       FROM conversations c
       JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL
       GROUP BY c.project_id
       ORDER BY count DESC, c.project_id ASC
       LIMIT 1`,
    )
    .get() as { id: string; count: number } | undefined;
  if (!row) throw new Error("会話のあるプロジェクトがありません");
  return row.id;
}

async function measure(run: () => Promise<void>, warmup: number, count: number) {
  for (let index = 0; index < warmup; index++) await run();
  const values: number[] = [];
  for (let index = 0; index < count; index++) {
    const start = performance.now();
    await run();
    values.push(performance.now() - start);
  }
  return { values, median: median(values), p95: percentile(values, 0.95) };
}

describe.skipIf(!copyPath)("実データの写しでの一覧の読み込みと通知の再計算", () => {
  it("終了したチャットのイベントを読まずに一覧を組み立て、性能とデータ量の基準を満たす", async () => {
    const projectId = await withCopy("pick", async (opened) =>
      mostConversationsProjectId(opened.sqlite),
    );

    const fullNotifications = await withCopy("full-events", async (opened) => {
      const db = drizzle(opened.sqlite, { schema });
      const base = createInboxRepository(() => db);
      const repository: InboxRepositoryPort = {
        load: (id, options) =>
          base.load(id, options).map((snapshot) => withAllEvents(opened.sqlite, snapshot)),
        loadSwitcher: () => base.loadSwitcher(),
        loadDoneWork: (ids) => base.loadDoneWork(ids),
      };
      let nextId = 0;
      const hub = new WsHub(opened.sqlite, {
        inbox: { repository, resetTime: () => "12:34" },
        now: () => fixedNow,
        id: () => String(++nextId),
      });
      hub.inbox([], [projectId]);
      const snapshot = collectNotificationSnapshot(opened.sqlite);
      const json = JSON.stringify(snapshot);
      return { json, hash: sha256(json) };
    });

    const board = await withCopy("board", async (opened) => {
      const counter = createEventReadCounter(opened.sqlite);
      const db = drizzle(counter.sqlite, { schema });
      const repository = createInboxRepository(() => db);
      const progressRepository = createProgressRepository(db, counter.sqlite);
      const progressDeps = { repository: progressRepository };
      const progressModule =
        (await import("../../conversation/usecase/conversation-progress")) as unknown as {
          taskDurations?: LegacyTaskDurations;
        };
      const legacyTaskDurations = progressModule.taskDurations;
      const deps: InboxDependencies = {
        repository,
        resetTime: () => "12:34",
        progress: (ids) => treeProgress(ids, progressDeps),
      };
      if (legacyTaskDurations !== undefined) {
        (deps as unknown as { taskDurations: unknown }).taskDurations = (
          requests: readonly unknown[],
        ) =>
          legacyTaskDurations(
            requests as readonly {
              conversationId: string;
              completedAt: number;
              lastSeq: number;
            }[],
            progressDeps,
          );
      }
      const runAll = async () => {
        const snapshot = repository.load()._unsafeUnwrap();
        await buildInbox(snapshot, deps, { allClosed: false });
      };
      const runAllClosed = async () => {
        const snapshot = repository.load()._unsafeUnwrap();
        await buildInbox(snapshot, deps, { allClosed: true });
      };
      const runProject = async () => {
        const snapshot = repository.load(projectId)._unsafeUnwrap();
        await buildInbox(snapshot, deps, { projectId, allClosed: false });
      };
      const allTiming = await measure(runAll, 1, 5);
      const allClosedTiming = await measure(runAllClosed, 1, 5);
      const projectTiming = await measure(runProject, 1, 5);
      const expected = expectedReadableConversations(opened.sqlite);
      counter.start();
      await runAll();
      const allCapture = counter.stop();
      counter.start();
      await runAllClosed();
      const allClosedCapture = counter.stop();
      counter.start();
      await runProject();
      const projectCapture = counter.stop();
      const explainRows = (
        allCapture.sql === null
          ? []
          : opened.sqlite
              .prepare(`EXPLAIN QUERY PLAN ${allCapture.sql}`)
              .all(...(allCapture.params ?? []))
      ) as { detail: string }[];
      const explain = explainRows.map((row) => row.detail);
      const usesIndex = explain.some((detail) =>
        detail.includes("conversation_events_conversation_id_type_seq_index"),
      );
      const allResponse = await buildInbox(repository.load()._unsafeUnwrap(), deps, {
        allClosed: false,
      });
      const allClosedResponse = await buildInbox(repository.load()._unsafeUnwrap(), deps, {
        allClosed: true,
      });
      const projectResponse = await buildInbox(repository.load(projectId)._unsafeUnwrap(), deps, {
        projectId,
        allClosed: false,
      });
      const allFullResponse = await buildInbox(
        withAllEvents(opened.sqlite, repository.load()._unsafeUnwrap()),
        deps,
        { allClosed: false },
      );
      const allClosedFullResponse = await buildInbox(
        withAllEvents(opened.sqlite, repository.load()._unsafeUnwrap()),
        deps,
        { allClosed: true },
      );
      const projectFullResponse = await buildInbox(
        withAllEvents(opened.sqlite, repository.load(projectId)._unsafeUnwrap()),
        deps,
        { projectId, allClosed: false },
      );
      const allJson = JSON.stringify(allResponse);
      const allClosedJson = JSON.stringify(allClosedResponse);
      const projectJson = JSON.stringify(projectResponse);
      const expectedKeys = expectedInboxEventKeys(opened.sqlite, expected.readable);
      const expectedProjectKeys = expectedInboxEventKeys(
        opened.sqlite,
        expected.readable,
        projectId,
      );
      return {
        usesLegacyTaskDurations: legacyTaskDurations !== undefined,
        projectId,
        all: allTiming,
        allClosed: allClosedTiming,
        project: projectTiming,
        rowsRead: {
          all: rowsReadSummary(allCapture, expected, expectedKeys),
          allClosed: rowsReadSummary(allClosedCapture, expected, expectedKeys),
          project: rowsReadSummary(projectCapture, expected, expectedProjectKeys),
        },
        explain,
        usesIndex,
        responseHash: {
          all: sha256(allJson),
          allClosed: sha256(allClosedJson),
          project: sha256(projectJson),
        },
        responseMatchesFullEvents: {
          all: allJson === JSON.stringify(allFullResponse),
          allClosed: allClosedJson === JSON.stringify(allClosedFullResponse),
          project: projectJson === JSON.stringify(projectFullResponse),
        },
      };
    });

    const measureNotification = () =>
      withCopy("notification", async (opened) => {
        const db = drizzle(opened.sqlite, { schema });
        const repository = createInboxRepository(() => db);
        let nextId = 0;
        const hub = new WsHub(opened.sqlite, {
          inbox: { repository, resetTime: () => "12:34" },
          now: () => fixedNow,
          id: () => String(++nextId),
        });
        const start = performance.now();
        hub.inbox([], [board.projectId]);
        const value = performance.now() - start;
        const snapshot = collectNotificationSnapshot(opened.sqlite);
        const json = JSON.stringify(snapshot);
        return { value, json, hash: sha256(json) };
      });
    await measureNotification();
    const notificationValues: number[] = [];
    let notificationHash = "";
    let notificationJson = "";
    for (let index = 0; index < 5; index++) {
      const measured = await measureNotification();
      notificationValues.push(measured.value);
      notificationHash = measured.hash;
      notificationJson = measured.json;
    }

    const result = {
      projectId: board.projectId,
      usesLegacyTaskDurations: board.usesLegacyTaskDurations,
      all: board.all,
      allClosed: board.allClosed,
      project: board.project,
      notification: {
        values: notificationValues,
        median: median(notificationValues),
        p95: percentile(notificationValues, 0.95),
      },
      rowsRead: board.rowsRead,
      explain: board.explain,
      usesIndex: board.usesIndex,
      responseHash: board.responseHash,
      responseMatchesFullEvents: board.responseMatchesFullEvents,
      notificationHash,
      notificationsMatchFullEvents: notificationJson === fullNotifications.json,
    };
    console.log(`INBOX_PERFORMANCE ${JSON.stringify(result)}`);

    expect(result.rowsRead.all.count).toBeGreaterThan(0);
    expect(result.usesIndex).toBe(true);
    expect(result.responseMatchesFullEvents).toEqual({ all: true, allClosed: true, project: true });
    expect(result.notificationsMatchFullEvents).toBe(true);
    if (!result.usesLegacyTaskDurations) {
      for (const rowsRead of [
        result.rowsRead.all,
        result.rowsRead.allClosed,
        result.rowsRead.project,
      ]) {
        expect(rowsRead).toMatchObject({
          endedChatRows: 0,
          unexpectedRows: 0,
          duplicateTypeRows: 0,
          missingRows: 0,
          extraRows: 0,
          matchesExpected: true,
        });
      }
    }
  }, 600_000);
});
