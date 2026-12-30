import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type Database from "better-sqlite3";
import { asc, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import * as schema from "../../../../shared/db/schema";
import { conversationEvents } from "../../../../shared/db/schema";
import type { ProgressEvent, TaskDurationRequest } from "../../../../shared/progress/events";
import { directoriesIn } from "../../../../test/directories";
import { createProgressRepository } from "../../conversation/adapter/progress-repository";
import type { ProgressRepositoryPort } from "../../conversation/domain/progress-port";
import { taskDurations } from "../../conversation/usecase/conversation-progress";
import { buildInbox } from "../usecase/build-inbox";
import { createInboxRepository } from "./inbox-repository";

const copyPath = process.env.MANTRA_STORAGE_COPY;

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
  const home = mkdtempSync(join(tmpdir(), `mantra-task-duration-perf-${label}-`));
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

type SqlCapture = { sql: string; params: unknown[]; rows: number };

function createSqlCapture(sqlite: Database.Database) {
  let active = false;
  let captured: SqlCapture | null = null;
  const eventSelect = /select[\s\S]*?from\s+"?conversation_events"?/i;
  const proxied = new Proxy(sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          const statement = target.prepare(sqlText);
          if (!eventSelect.test(sqlText)) return statement;
          const wrapped: Database.Statement = new Proxy(statement, {
            get(stmtTarget, stmtProperty) {
              if (stmtProperty === "raw") {
                return (...args: unknown[]) => {
                  (stmtTarget.raw as unknown as (...rawArgs: unknown[]) => unknown)(...args);
                  return wrapped;
                };
              }
              if (stmtProperty === "all" || stmtProperty === "get") {
                return (...args: unknown[]) => {
                  const method = stmtTarget[stmtProperty] as unknown as (
                    ...methodArgs: unknown[]
                  ) => unknown;
                  const result = method.apply(stmtTarget, args);
                  if (active) {
                    const rows =
                      result === undefined ? 0 : Array.isArray(result) ? result.length : 1;
                    captured = { sql: sqlText, params: args, rows };
                  }
                  return result;
                };
              }
              const value = Reflect.get(stmtTarget, stmtProperty, stmtTarget);
              return typeof value === "function" ? value.bind(stmtTarget) : value;
            },
          });
          return wrapped;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    sqlite: proxied,
    start() {
      active = true;
      captured = null;
    },
    stop(): SqlCapture | null {
      active = false;
      return captured;
    },
  };
}

async function doneRequests(opened: OpenedDatabase) {
  const db = drizzle(opened.sqlite, { schema });
  const repository = createInboxRepository(() => db);
  let requests: TaskDurationRequest[] = [];
  const snapshot = repository.load()._unsafeUnwrap();
  await buildInbox(
    snapshot,
    {
      repository,
      resetTime: () => "12:34",
      taskDurations: (captured) => {
        requests = [...captured];
        return new Map();
      },
    },
    { allClosed: false },
  );
  return requests;
}

function measure(run: () => void, warmup: number, count: number) {
  for (let index = 0; index < warmup; index++) run();
  const values: number[] = [];
  for (let index = 0; index < count; index++) {
    const start = performance.now();
    run();
    values.push(performance.now() - start);
  }
  return { values, median: median(values), p95: percentile(values, 0.95) };
}

function sortedEntries(values: ReadonlyMap<string, number | null>) {
  return [...values.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

describe.skipIf(!copyPath)("実データの写しでの完了のカードの作業時間", () => {
  it("完了のカードの作業時間の記録の読み込みが主キーの索引を使い、全件を読んだときと同じ値を返す", async () => {
    const result = await withCopy("task-duration", async (opened) => {
      const requests = await doneRequests(opened);
      const capture = createSqlCapture(opened.sqlite);
      const db = drizzle(capture.sqlite, { schema });
      let measured: Map<string, number | null> = new Map();
      const run = () => {
        const repository = createProgressRepository(db, capture.sqlite);
        measured = taskDurations(requests, { repository });
      };
      const timing = measure(run, 1, 5);

      capture.start();
      run();
      const captured = capture.stop();
      const explain = (
        captured === null
          ? []
          : (opened.sqlite
              .prepare(`EXPLAIN QUERY PLAN ${captured.sql}`)
              .all(...captured.params) as { detail: string }[])
      ).map((row) => row.detail);
      const usesIndex = explain.some((detail) =>
        detail.includes("sqlite_autoindex_conversation_events_1"),
      );

      const fullDb = drizzle(opened.sqlite, { schema });
      const fullBase = createProgressRepository(fullDb, opened.sqlite);
      const fullRepository: ProgressRepositoryPort = {
        ...fullBase,
        readTimelineSnapshot: (read) =>
          fullBase.readTimelineSnapshot((reader) =>
            read({
              ...reader,
              events: (ids) => {
                const events = new Map<string, ProgressEvent[]>();
                if (!ids.length) return events;
                const rows = fullDb
                  .select()
                  .from(conversationEvents)
                  .where(inArray(conversationEvents.conversationId, [...ids]))
                  .orderBy(asc(conversationEvents.conversationId), asc(conversationEvents.seq))
                  .all();
                for (const { conversationId, seq, type, payload, createdAt } of rows) {
                  const list = events.get(conversationId) ?? [];
                  list.push({ seq, type, payload, createdAt });
                  events.set(conversationId, list);
                }
                return events;
              },
            }),
          ),
      };
      const expected = taskDurations(requests, { repository: fullRepository });
      const measuredHash = sha256(JSON.stringify(sortedEntries(measured)));
      const expectedHash = sha256(JSON.stringify(sortedEntries(expected)));
      return {
        requestCount: requests.length,
        conversationCount: new Set(requests.map(({ conversationId }) => conversationId)).size,
        timing,
        explain,
        usesIndex,
        sql: captured?.sql.replace(/\s+/g, " ").trim() ?? null,
        eventRows: captured?.rows ?? 0,
        measuredHash,
        expectedHash,
        valuesMatch: measuredHash === expectedHash,
      };
    });
    console.log(`TASK_DURATION_PERFORMANCE ${JSON.stringify(result)}`);

    expect(result.requestCount).toBeGreaterThan(0);
    expect(result.usesIndex).toBe(true);
    expect(result.valuesMatch).toBe(true);
  }, 300_000);
});
