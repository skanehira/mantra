import type Database from "better-sqlite3";
import {
  decideConversationStage,
  isEndedStage,
  type ConversationStage,
  type StagePullRequest,
} from "../activity/stage";
import { conversationEndedSql } from "../activity/stage-sql";
import { normalizedRecords } from "../activity/work-time";
import { withReadSnapshot } from "../db/open";
import type { ProgressEvent } from "./events";
import { readTimelinePlans } from "./sqlite-timeline";
import { replayTaskSpans, sumLeafTaskDurations } from "./timeline-replay";

type DoneWorkEventRow = {
  conversation_id: string;
  seq: number;
  type: string;
  payload: string;
  created_at: number;
};

type ConversationStageRow = {
  kind: string;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: number;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readEvents(sqlite: Database.Database, conversationId: string): ProgressEvent[] {
  const rows = sqlite
    .prepare(
      `SELECT conversation_id, seq, type, payload, created_at
       FROM conversation_events
       WHERE conversation_id = ?
       ORDER BY conversation_id, seq`,
    )
    .all(conversationId) as DoneWorkEventRow[];
  return rows.map((row) => ({
    seq: row.seq,
    type: row.type,
    payload: JSON.parse(row.payload),
    createdAt: row.created_at,
  }));
}

export function doneWorkDuration(
  sqlite: Database.Database,
  conversationId: string,
  completedAt: number,
): number | null {
  return withReadSnapshot(sqlite, (connection) => {
    const journal = readTimelinePlans(connection, [conversationId]).get(conversationId) ?? [];
    const events = readEvents(connection, conversationId);
    return sumLeafTaskDurations(replayTaskSpans(journal), completedAt, normalizedRecords(events));
  });
}

function saveDoneWork(
  sqlite: Database.Database,
  conversationId: string,
  completedAt: number,
): boolean {
  const existing = sqlite
    .prepare(
      "SELECT completed_at AS completedAt FROM conversation_done_work WHERE conversation_id = ?",
    )
    .get(conversationId) as { completedAt: number } | undefined;
  if (existing?.completedAt === completedAt) return false;
  const workDurationMs = doneWorkDuration(sqlite, conversationId, completedAt);
  const result = sqlite
    .prepare(
      `INSERT INTO conversation_done_work (conversation_id, completed_at, work_duration_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         completed_at = excluded.completed_at,
         work_duration_ms = excluded.work_duration_ms
       WHERE conversation_done_work.completed_at <> excluded.completed_at`,
    )
    .run(conversationId, completedAt, workDurationMs);
  return result.changes > 0;
}

function readConversationStage(
  sqlite: Database.Database,
  conversationId: string,
): ConversationStageRow | null {
  const row = sqlite
    .prepare(
      `SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual
       FROM conversations WHERE id = ?`,
    )
    .get(conversationId) as ConversationStageRow | undefined;
  return row ?? null;
}

function endedChat(
  sqlite: Database.Database,
  conversationId: string,
  row: ConversationStageRow,
): boolean {
  if (row.kind !== "chat") return false;
  const pullRequests = (
    sqlite
      .prepare(
        "SELECT state, merged_at AS mergedAt FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url",
      )
      .all(conversationId) as { state: string | null; mergedAt: number | null }[]
  ).map((pr): StagePullRequest => ({
    number: 0,
    state: pr.state,
    isDraft: false,
    reviewDecision: "",
    reviewRequested: false,
    checks: null,
    mergedAt: pr.mergedAt,
    fetchError: "",
  }));
  return isEndedStage(
    decideConversationStage({
      conversation: {
        kind: row.kind,
        stage: row.stage,
        stageChangedAt: row.stageChangedAt,
        stageManual: row.stageManual === 1,
      },
      pullRequests,
    }).stage,
  );
}

export function recordDoneWork(sqlite: Database.Database, conversationId: string): boolean {
  const run = () => {
    const row = readConversationStage(sqlite, conversationId);
    if (row === null || !endedChat(sqlite, conversationId, row)) return false;
    if (row.stageChangedAt === null) return false;
    return saveDoneWork(sqlite, conversationId, row.stageChangedAt);
  };
  return sqlite.inTransaction ? run() : sqlite.transaction(run).immediate();
}

export function backfillDoneWork(sqlite: Database.Database): { saved: number } {
  const candidates = sqlite
    .prepare(
      `SELECT c.id AS id, c.stage_changed_at AS completedAt
       FROM conversations c
       LEFT JOIN conversation_done_work d ON d.conversation_id = c.id
       WHERE c.kind = 'chat'
         AND ${conversationEndedSql("c")}
         AND c.stage_changed_at IS NOT NULL
         AND (d.conversation_id IS NULL OR d.completed_at <> c.stage_changed_at)
       ORDER BY c.id`,
    )
    .all() as { id: string; completedAt: number }[];
  let saved = 0;
  for (const candidate of candidates) {
    try {
      const changed = sqlite
        .transaction(() => {
          const row = readConversationStage(sqlite, candidate.id);
          if (row === null || !endedChat(sqlite, candidate.id, row)) return false;
          if (row.stageChangedAt === null || row.stageChangedAt !== candidate.completedAt)
            return false;
          return saveDoneWork(sqlite, candidate.id, row.stageChangedAt);
        })
        .immediate();
      if (changed) saved += 1;
    } catch (error) {
      throw new Error(
        `会話 ${candidate.id} の完了のカードの作業にかかった時間を保存できませんでした: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }
  return { saved };
}
