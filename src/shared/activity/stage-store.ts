import type Database from "better-sqlite3";
import {
  minimalStagePullRequest,
  nextRecordedStage,
  type ConversationStage,
  type ConversationStageEventStage,
  type StagePullRequest,
  type StageTrigger,
} from "./stage";

type MinimalPullRequestRow = { state: string | null; mergedAt: number | null };

export function readMinimalStagePullRequests(
  sqlite: Database.Database,
  conversationId: string,
): StagePullRequest[] {
  return (
    sqlite
      .prepare(
        "SELECT state, merged_at AS mergedAt FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url",
      )
      .all(conversationId) as MinimalPullRequestRow[]
  ).map(minimalStagePullRequest);
}

export function lastStageEventStage(
  sqlite: Database.Database,
  conversationId: string,
): ConversationStageEventStage | null {
  const row = sqlite
    .prepare(
      "SELECT stage FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1",
    )
    .get(conversationId) as { stage: ConversationStageEventStage } | undefined;
  return row?.stage ?? null;
}

export function appendStageEvent(
  sqlite: Database.Database,
  input: {
    conversationId: string;
    stage: ConversationStageEventStage;
    trigger: StageTrigger;
    at: number;
  },
): void {
  const row = sqlite
    .prepare(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM conversation_stage_events WHERE conversation_id = ?",
    )
    .get(input.conversationId) as { seq: number };
  sqlite
    .prepare(
      "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(input.conversationId, row.seq, input.stage, input.trigger, input.at);
}

export function recordStageIfChanged(
  sqlite: Database.Database,
  input: { conversationId: string; trigger: StageTrigger; at: number },
): void {
  const row = sqlite
    .prepare(
      "SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id = ?",
    )
    .get(input.conversationId) as
    | {
        kind: string;
        stage: ConversationStage | null;
        stageChangedAt: number | null;
        stageManual: number;
      }
    | undefined;
  if (!row) return;
  const next = nextRecordedStage({
    conversation: {
      kind: row.kind,
      stage: row.stage,
      stageChangedAt: row.stageChangedAt,
      stageManual: row.stageManual === 1,
    },
    pullRequests: readMinimalStagePullRequests(sqlite, input.conversationId),
    lastStage: lastStageEventStage(sqlite, input.conversationId),
  });
  if (next !== null)
    appendStageEvent(sqlite, {
      conversationId: input.conversationId,
      stage: next,
      trigger: input.trigger,
      at: input.at,
    });
}
