import type Database from "better-sqlite3";
import {
  selectUnconsumedConversations,
  type CleanupCandidate,
  type CleanupConversation,
  type CleanupLesson,
  type CleanupProposal,
  type CleanupScan,
} from "../../../../shared/lessons/consumed-conversations";

export function readUnconsumedConversationCount(sqlite: Database.Database): number {
  const rows = sqlite
    .prepare(
      `SELECT id, kind, parent_conversation_id AS parentConversationId,
              stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual,
              closed_at AS closedAt, last_seq AS lastSeq
       FROM conversations`,
    )
    .all() as (Omit<CleanupConversation, "stageManual" | "pullRequests"> & {
    stageManual: number;
  })[];
  const pullRequestsByConversation = new Map<
    string,
    { state: string | null; mergedAt: number | null }[]
  >();
  for (const row of sqlite
    .prepare(
      "SELECT conversation_id AS conversationId, state, merged_at AS mergedAt FROM conversation_pull_requests",
    )
    .all() as { conversationId: string; state: string | null; mergedAt: number | null }[]) {
    const list = pullRequestsByConversation.get(row.conversationId) ?? [];
    list.push({ state: row.state, mergedAt: row.mergedAt });
    pullRequestsByConversation.set(row.conversationId, list);
  }
  const conversations: CleanupConversation[] = rows.map((row) => ({
    ...row,
    stageManual: row.stageManual === 1,
    pullRequests: (pullRequestsByConversation.get(row.id) ?? []).map((pr) => ({
      number: 0,
      state: pr.state,
      isDraft: false,
      reviewDecision: "",
      reviewRequested: false,
      checks: null,
      mergedAt: pr.mergedAt,
      fetchError: "",
    })),
  }));
  const scans = sqlite
    .prepare(
      "SELECT conversation_id AS conversationId, through_seq AS throughSeq FROM lesson_scans",
    )
    .all() as CleanupScan[];
  const candidates = sqlite
    .prepare(
      `SELECT conversation_id AS conversationId, lesson_id AS lessonId,
              discard_reason AS discardReason, flagged, occurred_at AS occurredAt,
              conversation_started_at AS conversationStartedAt
       FROM lesson_candidates`,
    )
    .all() as (Omit<CleanupCandidate, "flagged"> & { flagged: number })[];
  const lessons = sqlite
    .prepare(
      "SELECT id, kind, applied_at AS appliedAt, dismissed_at AS dismissedAt, merged_into AS mergedInto FROM lessons",
    )
    .all() as CleanupLesson[];
  const proposals = sqlite
    .prepare(
      `SELECT il.lesson_id AS lessonId, i.state AS state
       FROM improvement_lessons il JOIN improvements i ON i.id = il.improvement_id`,
    )
    .all() as CleanupProposal[];
  return selectUnconsumedConversations({
    conversations,
    scans,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      flagged: candidate.flagged === 1,
    })),
    lessons,
    proposals,
  }).length;
}
