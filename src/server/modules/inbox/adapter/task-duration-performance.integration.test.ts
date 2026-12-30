import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type Database from "better-sqlite3";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import * as schema from "../../../../shared/db/schema";
import { conversationEvents } from "../../../../shared/db/schema";
import { conversationEndedSql } from "../../../../shared/activity/stage-sql";
import { normalizedRecords } from "../../../../shared/activity/work-time";
import { directoriesIn } from "../../../../test/directories";
import { createProgressRepository } from "../../conversation/adapter/progress-repository";
import { readTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { replayTaskSpans, sumLeafTaskDurations } from "../../../../shared/progress/timeline-replay";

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

type LegacyTaskDurations = (
  requests: readonly { conversationId: string; completedAt: number; lastSeq: number }[],
  deps: { repository: unknown },
) => Map<string, number | null>;

function mostRecordedEndedChat(sqlite: Database.Database) {
  const row = sqlite
    .prepare(
      `SELECT c.id AS id, c.stage_changed_at AS completedAt, c.last_seq AS lastSeq,
              COUNT(e.seq) AS eventRows
       FROM conversations c
       JOIN conversation_events e ON e.conversation_id = c.id
       WHERE c.kind = 'chat' AND ${conversationEndedSql("c")} AND c.stage_changed_at IS NOT NULL
       GROUP BY c.id
       ORDER BY eventRows DESC, c.id
       LIMIT 1`,
    )
    .get() as { id: string; completedAt: number; lastSeq: number; eventRows: number } | undefined;
  if (!row) throw new Error("終了したチャットが複製にありません");
  return row;
}

describe.skipIf(!copyPath)("実データの写しでの終了したときの作業にかかった時間の計算", () => {
  it("記録が最も多い終了したチャット 1 件の計算が主キーの索引を使い、全件を読んだときと同じ値を返す", async () => {
    const result = await withCopy("task-duration", async (opened) => {
      const target = mostRecordedEndedChat(opened.sqlite);
      const progressModule =
        (await import("../../conversation/usecase/conversation-progress")) as unknown as {
          taskDurations?: LegacyTaskDurations;
        };
      const legacy = progressModule.taskDurations;
      let compute: () => number | null;
      if (legacy !== undefined) {
        const taskDurations = legacy;
        const db = drizzle(opened.sqlite, { schema });
        compute = () => {
          const repository = createProgressRepository(db, opened.sqlite);
          return (
            taskDurations(
              [
                {
                  conversationId: target.id,
                  completedAt: target.completedAt,
                  lastSeq: target.lastSeq,
                },
              ],
              { repository },
            ).get(target.id) ?? null
          );
        };
      } else {
        const doneWorkPath = "../../../../shared/progress/done-work";
        const doneWork = (await import(/* @vite-ignore */ doneWorkPath)) as {
          doneWorkDuration: (
            sqlite: Database.Database,
            conversationId: string,
            completedAt: number,
          ) => number | null;
        };
        compute = () => doneWork.doneWorkDuration(opened.sqlite, target.id, target.completedAt);
      }

      const capture = createSqlCapture(opened.sqlite);
      const measured = measure(
        () => {
          compute();
        },
        1,
        5,
      );
      let captured: SqlCapture | null = null;
      if (legacy !== undefined) {
        const db = drizzle(capture.sqlite, { schema });
        const taskDurations = legacy;
        capture.start();
        taskDurations(
          [{ conversationId: target.id, completedAt: target.completedAt, lastSeq: target.lastSeq }],
          { repository: createProgressRepository(db, capture.sqlite) },
        );
        captured = capture.stop();
      } else {
        const doneWorkPath = "../../../../shared/progress/done-work";
        const doneWork = (await import(/* @vite-ignore */ doneWorkPath)) as {
          doneWorkDuration: (
            sqlite: Database.Database,
            conversationId: string,
            completedAt: number,
          ) => number | null;
        };
        capture.start();
        doneWork.doneWorkDuration(capture.sqlite, target.id, target.completedAt);
        captured = capture.stop();
      }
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

      const db = drizzle(opened.sqlite, { schema });
      const events = db
        .select()
        .from(conversationEvents)
        .where(eq(conversationEvents.conversationId, target.id))
        .orderBy(asc(conversationEvents.seq))
        .all()
        .map(({ seq, type, payload, createdAt }) => ({ seq, type, payload, createdAt }));
      const expected = sumLeafTaskDurations(
        replayTaskSpans(readTimelinePlans(opened.sqlite, [target.id]).get(target.id) ?? []),
        target.completedAt,
        normalizedRecords(events),
      );
      const actual = compute();
      return {
        mode: legacy === undefined ? "done-work" : "task-durations",
        conversationId: target.id,
        completedAt: target.completedAt,
        eventRows: target.eventRows,
        payloadBytes: events.reduce(
          (total, event) => total + Buffer.byteLength(JSON.stringify(event.payload), "utf8"),
          0,
        ),
        timing: measured,
        explain,
        usesIndex,
        sql: captured?.sql.replace(/\s+/g, " ").trim() ?? null,
        capturedRows: captured?.rows ?? 0,
        expected,
        actual,
        valuesMatch: actual === expected,
      };
    });
    console.log(`TASK_DURATION_PERFORMANCE ${JSON.stringify(result)}`);

    expect(result.eventRows).toBeGreaterThan(0);
    expect(result.usesIndex).toBe(true);
    expect(result.valuesMatch).toBe(true);
  }, 300_000);
});
