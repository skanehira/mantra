import type Database from "better-sqlite3";
import {
  endWithdrawalKeyPrefix,
  retiredUsageTimerKey,
  type RunnerNotice,
} from "../../../../shared/ipc";
import {
  selectConsumedConversations,
  type CleanupCandidate,
  type CleanupConversation,
  type CleanupLesson,
  type CleanupProposal,
  type CleanupScan,
} from "../../../../shared/lessons/consumed-conversations";

type DeletedNotice = Extract<RunnerNotice, { kind: "conversations_deleted" }>;

export type CleanupConversationDependencies = {
  sqlite: Database.Database;
  notice: (notice: DeletedNotice) => void;
  detach: (conversationIds: string[]) => void | Promise<void>;
  log: (message: string, error?: unknown) => void;
};

export function selectCleanupConversationIds(sqlite: Database.Database): string[] {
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
  return selectConsumedConversations({
    conversations,
    scans,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      flagged: candidate.flagged === 1,
    })),
    lessons,
    proposals,
  });
}

export function cleanupConsumedConversations(deps: CleanupConversationDependencies): {
  deleted: string[];
} {
  const { sqlite } = deps;
  const initial = selectCleanupConversationIds(sqlite);
  if (initial.length === 0) return { deleted: [] };

  let ids: string[] = [];
  let notifications: { conversation_id: string; ids: string[] }[] = [];
  let projects = new Map<string, string>();
  sqlite
    .transaction(() => {
      ids = selectCleanupConversationIds(sqlite);
      if (ids.length === 0) return;
      const placeholders = ids.map(() => "?").join(", ");
      projects = new Map(
        (
          sqlite
            .prepare(
              `SELECT id, project_id AS projectId FROM conversations WHERE id IN (${placeholders})`,
            )
            .all(...ids) as { id: string; projectId: string }[]
        ).map((row) => [row.id, row.projectId]),
      );
      const notificationsByConversation = new Map<string, string[]>();
      const notificationRows = sqlite
        .prepare(
          `SELECT target_id AS conversationId, id FROM notifications
           WHERE target_kind = 'conversation' AND target_id IN (${placeholders})
           ORDER BY target_id, id`,
        )
        .all(...ids) as { conversationId: string; id: string }[];
      for (const row of notificationRows) {
        const list = notificationsByConversation.get(row.conversationId) ?? [];
        list.push(row.id);
        notificationsByConversation.set(row.conversationId, list);
      }
      notifications = ids.flatMap((id) => {
        const notificationIds = notificationsByConversation.get(id);
        return notificationIds ? [{ conversation_id: id, ids: notificationIds }] : [];
      });
      sqlite
        .prepare(
          `UPDATE stock_items SET thread_conversation_id = NULL WHERE thread_conversation_id IN (${placeholders})`,
        )
        .run(...ids);
      sqlite
        .prepare(
          `UPDATE cli_session_imports SET conversation_id = NULL, state = 'detached' WHERE conversation_id IN (${placeholders})`,
        )
        .run(...ids);
      sqlite
        .prepare(
          `DELETE FROM notifications WHERE target_kind = 'conversation' AND target_id IN (${placeholders})`,
        )
        .run(...ids);
      sqlite.prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`).run(...ids);
      sqlite
        .prepare(
          `DELETE FROM image_blobs WHERE NOT EXISTS (
             SELECT 1 FROM conversation_images ci WHERE ci.blob_hash = image_blobs.hash
           )`,
        )
        .run();
      const deleteSetting = sqlite.prepare("DELETE FROM settings WHERE key = ?");
      for (const id of ids) {
        deleteSetting.run(endWithdrawalKeyPrefix + id);
        deleteSetting.run(retiredUsageTimerKey(id));
      }
    })
    .immediate();
  if (ids.length === 0) return { deleted: [] };

  deps.notice({
    kind: "conversations_deleted",
    conversations: ids.map((id) => ({ conversation_id: id, project_id: projects.get(id)! })),
    notifications,
  });

  try {
    void Promise.resolve(deps.detach(ids)).catch((error) => {
      deps.log("定期タスクの紐付けを解除できませんでした。", error);
    });
  } catch (error) {
    deps.log("定期タスクの紐付けを解除できませんでした。", error);
  }

  try {
    const autoVacuum = sqlite.pragma("auto_vacuum", { simple: true }) as number;
    if (autoVacuum !== 2) {
      sqlite.pragma("auto_vacuum = INCREMENTAL");
      sqlite.exec("VACUUM");
    } else {
      sqlite.exec("PRAGMA incremental_vacuum");
    }
    sqlite.pragma("wal_checkpoint(TRUNCATE)");
  } catch (error) {
    deps.log("空き領域を片付けられませんでした。", error);
  }
  return { deleted: ids };
}
