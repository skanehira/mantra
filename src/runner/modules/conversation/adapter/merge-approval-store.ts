import type Database from "better-sqlite3";
import {
  decideConversationStage,
  isEndedStage,
  nextStageEvent,
  type ConversationStage,
  type ConversationStageEventStage,
} from "../../../../shared/activity/stage";
import { countsPullRequest, type StagePullRequest } from "../../../../shared/activity/stage";

import type {
  MergeApprovalConversation,
  MergeApprovalStore,
  MergeApprovalWorktree,
  MergeQueueRow,
} from "../../../../shared/conversation/merge-approval";
import { mergeInterruptedMessage } from "../../../../shared/conversation/merge-approval";
import type { MergePhase } from "../../../../shared/conversation/merge-status";
import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";

type RawApproval = {
  conversationId: string;
  worktreeId: string;
  branch: string;
  commit: string;
  issues: string;
  createdAt: number;
  mergedAt: number | null;
  mergeCommit: string | null;
  mergingStartedAt: number | null;
  mergePhase: MergePhase | null;
  mergeIssue: number | null;
  mergeError: string | null;
  mergeFailedIssues: string | null;
};

export function createMergeApprovalStore(sqlite: Database.Database): MergeApprovalStore {
  const pullRequests = (conversationId: string): StagePullRequest[] =>
    (
      sqlite
        .prepare(
          "SELECT number, state, is_draft AS isDraft, review_decision AS reviewDecision, review_requested AS reviewRequested, checks, merged_at AS mergedAt, fetch_error AS fetchError FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url",
        )
        .all(conversationId) as {
        number: number;
        state: string | null;
        isDraft: number;
        reviewDecision: string;
        reviewRequested: number;
        checks: string | null;
        mergedAt: number | null;
        fetchError: string;
      }[]
    ).map((row) => ({
      ...row,
      isDraft: row.isDraft === 1,
      reviewRequested: row.reviewRequested === 1,
    }));
  const stageEvents = (conversationId: string) =>
    sqlite
      .prepare(
        "SELECT seq, stage, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
      )
      .all(conversationId) as { seq: number; stage: ConversationStageEventStage; at: number }[];
  const appendStageEvent = (
    conversationId: string,
    stage: ConversationStageEventStage,
    trigger: "merge",
    at: number,
  ) => {
    const row = sqlite
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM conversation_stage_events WHERE conversation_id = ?",
      )
      .get(conversationId) as { seq: number };
    sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(conversationId, row.seq, stage, trigger, at);
  };
  const recordStageIfChanged = (conversationId: string, at: number) => {
    const row = sqlite
      .prepare(
        "SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual, closed_at AS closedAt FROM conversations WHERE id = ?",
      )
      .get(conversationId) as
      | {
          kind: string;
          stage: ConversationStage | null;
          stageChangedAt: number | null;
          stageManual: number;
          closedAt: number | null;
        }
      | undefined;
    if (!row) return;
    const events = stageEvents(conversationId);
    const decided = decideConversationStage({
      conversation: {
        kind: row.kind,
        stage: row.stage,
        stageChangedAt: row.stageChangedAt,
        stageManual: row.stageManual === 1,
      },
      pullRequests: pullRequests(conversationId),
    });
    const next = nextStageEvent(events.at(-1)?.stage ?? null, decided.stage);
    if (next !== null) appendStageEvent(conversationId, next, "merge", at);
  };
  return {
    transaction: <T>(operation: () => T): T => sqlite.transaction(operation).immediate(),
    conversation(id) {
      const row = sqlite
        .prepare(
          `SELECT c.id AS id, c.project_id AS projectId, COALESCE(p.path, '') AS projectPath,
                  COALESCE(p.default_branch, '') AS projectDefaultBranch,
                  p.removed_at IS NOT NULL AS projectRemoved,
                  c.kind AS kind, COALESCE(c.title, '') AS title, c.cwd AS cwd,
                  c.worktree_id AS worktreeId, c.run_state AS runState,
                  c.background_wait AS backgroundWait, c.closed_at AS closedAt,
                  c.stage AS stage, c.stage_changed_at AS stageChangedAt,
                  c.stage_manual AS stageManual, c.last_seq AS lastSeq
           FROM conversations c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?`,
        )
        .get(id) as
        | (Omit<MergeApprovalConversation, "projectRemoved" | "stageManual" | "backgroundAlive"> & {
            projectRemoved: number;
            stageManual: number;
            backgroundWait: string | null;
          })
        | undefined;
      if (!row) return null;
      const { backgroundWait, ...rest } = row;
      const wait = backgroundWait ? backgroundWaitSchema.parse(JSON.parse(backgroundWait)) : null;
      return {
        ...rest,
        projectRemoved: row.projectRemoved === 1,
        stageManual: row.stageManual === 1,
        ended: isEndedStage(
          decideConversationStage({
            conversation: {
              kind: row.kind,
              stage: row.stage,
              stageChangedAt: row.stageChangedAt,
              stageManual: row.stageManual === 1,
            },
            pullRequests: pullRequests(id),
          }).stage,
        ),
        backgroundAlive: wait?.tasks.some((task) => task.alive) ?? false,
      };
    },
    worktree(id) {
      const row = sqlite
        .prepare(
          "SELECT id, project_id AS projectId, path, branch, removed_at AS removedAt FROM worktrees WHERE id = ?",
        )
        .get(id) as MergeApprovalWorktree | undefined;
      return row ?? null;
    },
    approval(conversationId) {
      const row = sqlite
        .prepare(
          `SELECT conversation_id AS conversationId, worktree_id AS worktreeId, branch, "commit",
                  issues, created_at AS createdAt, merged_at AS mergedAt, merge_commit AS mergeCommit,
                  merging_started_at AS mergingStartedAt, merge_phase AS mergePhase,
                  merge_issue AS mergeIssue, merge_error AS mergeError,
                  merge_failed_issues AS mergeFailedIssues
           FROM conversation_merge_approvals WHERE conversation_id = ?`,
        )
        .get(conversationId) as RawApproval | undefined;
      if (!row) return null;
      const { mergeFailedIssues, ...rest } = row;
      return {
        ...rest,
        issues: JSON.parse(row.issues) as number[],
        mergeFailedIssues:
          mergeFailedIssues === null ? [] : (JSON.parse(mergeFailedIssues) as number[]),
      };
    },
    saveApproval(row) {
      sqlite
        .prepare(
          `INSERT INTO conversation_merge_approvals
             (conversation_id, worktree_id, branch, "commit", issues, created_at, merged_at, merge_commit,
              merging_started_at, merge_phase, merge_issue, merge_error, merge_failed_issues)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET
             worktree_id = excluded.worktree_id,
             branch = excluded.branch,
             "commit" = excluded."commit",
             issues = excluded.issues,
             created_at = excluded.created_at,
             merged_at = NULL,
             merge_commit = NULL,
             merging_started_at = NULL,
             merge_phase = NULL,
             merge_issue = NULL,
             merge_error = NULL,
             merge_failed_issues = excluded.merge_failed_issues,
             cleanup_requested_at = NULL`,
        )
        .run(
          row.conversationId,
          row.worktreeId,
          row.branch,
          row.commit,
          JSON.stringify(row.issues),
          row.createdAt,
          JSON.stringify([]),
        );
    },
    setMergeCommit(conversationId, commit) {
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET merge_commit = ? WHERE conversation_id = ?",
        )
        .run(commit, conversationId);
    },
    clearMergeCommit(conversationId) {
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET merge_commit = NULL WHERE conversation_id = ?",
        )
        .run(conversationId);
    },
    startMerging({ conversationId, at }) {
      sqlite
        .prepare(
          `UPDATE conversation_merge_approvals
           SET merging_started_at = ?, merge_phase = 'preparing', merge_issue = NULL, merge_error = NULL
           WHERE conversation_id = ?`,
        )
        .run(at, conversationId);
    },
    setMergePhase({ conversationId, phase, issue }) {
      const result = sqlite
        .prepare(
          `UPDATE conversation_merge_approvals
           SET merge_phase = ?, merge_issue = ?
           WHERE conversation_id = ? AND (merge_phase IS NOT ? OR merge_issue IS NOT ?)`,
        )
        .run(phase, issue, conversationId, phase, issue);
      return result.changes > 0;
    },
    failMerge({ conversationId, message }) {
      sqlite
        .prepare(
          `UPDATE conversation_merge_approvals
           SET merging_started_at = NULL, merge_phase = NULL, merge_issue = NULL,
               merge_error = CASE WHEN merged_at IS NULL THEN ? ELSE merge_error END
           WHERE conversation_id = ?`,
        )
        .run(message, conversationId);
    },
    clearMergeProgress(conversationId) {
      sqlite
        .prepare(
          `UPDATE conversation_merge_approvals
           SET merging_started_at = NULL, merge_phase = NULL, merge_issue = NULL, merge_error = NULL
           WHERE conversation_id = ?`,
        )
        .run(conversationId);
    },
    recoverInterruptedMerges() {
      return sqlite.transaction(() => {
        const rows = sqlite
          .prepare(
            `SELECT conversation_id AS conversationId, merged_at AS mergedAt, issues AS issues
             FROM conversation_merge_approvals WHERE merging_started_at IS NOT NULL`,
          )
          .all() as { conversationId: string; mergedAt: number | null; issues: string }[];
        if (rows.length === 0) return [];
        for (const row of rows) {
          if (row.mergedAt !== null) {
            sqlite
              .prepare(
                `UPDATE conversation_merge_approvals
                 SET merging_started_at = NULL, merge_phase = NULL, merge_issue = NULL,
                     merge_failed_issues = ?
                 WHERE conversation_id = ?`,
              )
              .run(row.issues, row.conversationId);
          } else {
            sqlite
              .prepare(
                `UPDATE conversation_merge_approvals
                 SET merging_started_at = NULL, merge_phase = NULL, merge_issue = NULL,
                     merge_error = ?
                 WHERE conversation_id = ?`,
              )
              .run(mergeInterruptedMessage, row.conversationId);
          }
          sqlite
            .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
            .run(row.conversationId);
        }
        return rows.map((row) => row.conversationId);
      })();
    },
    deleteUnmerged(conversationId) {
      sqlite
        .prepare(
          "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
        )
        .run(conversationId);
    },
    countedPullRequests(conversationId) {
      return pullRequests(conversationId).filter(countsPullRequest).length;
    },
    markMerged({ conversationId, at, mergeCommit }) {
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET merged_at = ?, merge_commit = ?, cleanup_requested_at = ? WHERE conversation_id = ?",
        )
        .run(at, mergeCommit, at, conversationId);
      sqlite
        .prepare(
          "UPDATE conversations SET stage = 'done', stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
        )
        .run(at, conversationId);
      recordStageIfChanged(conversationId, at);
    },
    markConflict({ conversationId, at }) {
      sqlite
        .prepare(
          "UPDATE conversations SET stage = 'implement', stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
        )
        .run(at, conversationId);
      sqlite
        .prepare(
          "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
        )
        .run(conversationId);
      sqlite
        .prepare(
          "UPDATE conversation_merge_queue SET resolving_since = ?, queued_at = NULL WHERE conversation_id = ?",
        )
        .run(at, conversationId);
      recordStageIfChanged(conversationId, at);
    },
    sourceConversationFor(targetId) {
      const row = sqlite
        .prepare(
          "SELECT source_id AS sourceId FROM conversation_creations WHERE target_id = ? AND completed_at IS NOT NULL LIMIT 1",
        )
        .get(targetId) as { sourceId: string } | undefined;
      return row?.sourceId ?? null;
    },
    decidedStage(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual, closed_at AS closedAt FROM conversations WHERE id = ?",
        )
        .get(conversationId) as
        | {
            kind: string;
            stage: ConversationStage | null;
            stageChangedAt: number | null;
            stageManual: number;
            closedAt: number | null;
          }
        | undefined;
      if (!row) return "reply";
      return decideConversationStage({
        conversation: {
          kind: row.kind,
          stage: row.stage,
          stageChangedAt: row.stageChangedAt,
          stageManual: row.stageManual === 1,
        },
        pullRequests: pullRequests(conversationId),
      }).stage;
    },
    queueRow(conversationId) {
      const row = sqlite
        .prepare(
          `SELECT conversation_id AS conversationId, queued_at AS queuedAt,
                  resolving_since AS resolvingSince, auto_merges AS autoMerges
           FROM conversation_merge_queue WHERE conversation_id = ?`,
        )
        .get(conversationId) as MergeQueueRow | undefined;
      return row ?? null;
    },
    queuedHead(projectId) {
      const row = sqlite
        .prepare(
          `SELECT q.conversation_id AS id FROM conversation_merge_queue q
           JOIN conversations c ON c.id = q.conversation_id
           WHERE c.project_id = ? AND q.queued_at IS NOT NULL
           ORDER BY q.queued_at ASC, q.rowid ASC LIMIT 1`,
        )
        .get(projectId) as { id: string } | undefined;
      return row?.id ?? null;
    },
    queuedInProject(projectId) {
      return (
        sqlite
          .prepare(
            `SELECT q.conversation_id AS id FROM conversation_merge_queue q
             JOIN conversations c ON c.id = q.conversation_id
             WHERE c.project_id = ? AND q.queued_at IS NOT NULL
             ORDER BY q.queued_at ASC, q.rowid ASC`,
          )
          .all(projectId) as { id: string }[]
      ).map((row) => row.id);
    },
    enqueue({ conversationId, at, autoMerges = 0, deletePrMerge = false }) {
      sqlite
        .prepare(
          `INSERT INTO conversation_merge_queue (conversation_id, queued_at, resolving_since, auto_merges)
           VALUES (?, ?, NULL, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET
             queued_at = excluded.queued_at,
             resolving_since = NULL,
             auto_merges = excluded.auto_merges`,
        )
        .run(conversationId, at, autoMerges);
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET merge_error = NULL WHERE conversation_id = ?",
        )
        .run(conversationId);
      if (deletePrMerge)
        sqlite
          .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?")
          .run(conversationId);
    },
    deleteQueue(conversationId) {
      return (
        sqlite
          .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
          .run(conversationId).changes > 0
      );
    },
    takeHead({ conversationId, at }) {
      return sqlite.transaction(() => {
        const approval = sqlite
          .prepare("SELECT 1 AS ok FROM conversation_merge_approvals WHERE conversation_id = ?")
          .get(conversationId) as { ok: number } | undefined;
        if (!approval) {
          sqlite
            .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
            .run(conversationId);
          return false;
        }
        sqlite
          .prepare("UPDATE conversation_merge_queue SET queued_at = NULL WHERE conversation_id = ?")
          .run(conversationId);
        sqlite
          .prepare(
            `UPDATE conversation_merge_approvals
             SET merging_started_at = ?, merge_phase = 'preparing', merge_issue = NULL, merge_error = NULL
             WHERE conversation_id = ?`,
          )
          .run(at, conversationId);
        return true;
      })();
    },
    finishMerged({ conversationId, failedIssues }) {
      sqlite
        .prepare(
          `UPDATE conversation_merge_approvals
           SET merging_started_at = NULL, merge_phase = NULL, merge_issue = NULL,
               merge_error = NULL, merge_failed_issues = ?
           WHERE conversation_id = ?`,
        )
        .run(JSON.stringify(failedIssues), conversationId);
      sqlite
        .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
        .run(conversationId);
    },
    projectsWithQueuedRows() {
      return (
        sqlite
          .prepare(
            `SELECT DISTINCT c.project_id AS projectId FROM conversation_merge_queue q
             JOIN conversations c ON c.id = q.conversation_id
             WHERE q.queued_at IS NOT NULL`,
          )
          .all() as { projectId: string }[]
      ).map((row) => row.projectId);
    },
    deleteIdleQueueRows() {
      sqlite
        .prepare(
          `DELETE FROM conversation_merge_queue
           WHERE queued_at IS NULL AND resolving_since IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM conversation_merge_approvals a
               WHERE a.conversation_id = conversation_merge_queue.conversation_id
             )`,
        )
        .run();
    },
    projectOf(conversationId) {
      const row = sqlite
        .prepare("SELECT project_id AS projectId FROM conversations WHERE id = ?")
        .get(conversationId) as { projectId: string } | undefined;
      return row?.projectId ?? null;
    },
    hasPrMergeRow(conversationId) {
      return (
        sqlite
          .prepare("SELECT 1 AS ok FROM conversation_pr_merges WHERE conversation_id = ?")
          .get(conversationId) !== undefined
      );
    },
    prMergeRow(conversationId) {
      const row = sqlite
        .prepare("SELECT state FROM conversation_pr_merges WHERE conversation_id = ?")
        .get(conversationId) as
        | { state: "creating" | "waiting_ci" | "fixing" | "merging" | "waiting_human" }
        | undefined;
      return row ?? null;
    },
    openPullRequestCount(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_pull_requests WHERE conversation_id = ? AND state = 'open'",
        )
        .get(conversationId) as { count: number };
      return row.count;
    },
    hasPendingQuestion(conversationId) {
      const row = sqlite
        .prepare(
          `SELECT q.seq AS seq FROM questions q
           WHERE q.conversation_id = ? AND q.answered = 0
             AND (q.kind <> 'text' OR NOT EXISTS (
               SELECT 1 FROM conversation_events reply
               WHERE reply.conversation_id = q.conversation_id AND reply.seq > q.seq
                 AND reply.type = 'user_message'
                 AND json_extract(reply.payload, '$.origin') IN ('developer','interrupt','stock','answer_text')
                 AND NOT EXISTS (
                   SELECT 1 FROM conversation_events retracted
                   WHERE retracted.conversation_id = reply.conversation_id
                     AND retracted.type = 'retracted'
                     AND json_extract(retracted.payload, '$.seq') = reply.seq
                 )
             ))
           ORDER BY q.seq DESC LIMIT 1`,
        )
        .get(conversationId) as { seq: number } | undefined;
      return row !== undefined;
    },
  };
}
