import type Database from "better-sqlite3";
import {
  decideConversationStage,
  isEndedStage,
  nextStageEvent,
  type ConversationStage,
  type ConversationStageEventStage,
} from "../../../../shared/activity/stage";
import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import { countsPullRequest } from "../../../../shared/activity/stage";
import {
  prMergeInterruptedReason,
  prMergeWaitingReasons,
  type PrMergeRow,
  type PrMergeState,
  type PrMergeWaitingKind,
} from "../../../../shared/conversation/pr-merge-status";
import type { StagePullRequest } from "../../../../shared/activity/stage";
import type {
  PrMergeApproval,
  PrMergeConversation,
  PrMergePullRequest,
  PrMergeStore,
  PrMergeWorktree,
} from "../domain/pr-merge";

type RawPrMerge = {
  conversationId: string;
  url: string | null;
  number: number | null;
  state: PrMergeState;
  waitingKind: PrMergeWaitingKind | null;
  reason: string | null;
  autoFixes: number;
  fixHeadCommit: string | null;
  ciSince: number | null;
  createdAt: number;
};

export function createPrMergeStore(sqlite: Database.Database): PrMergeStore {
  const pullRequests = (conversationId: string): PrMergePullRequest[] =>
    (
      sqlite
        .prepare(
          `SELECT url, number, state, is_draft AS isDraft, review_decision AS reviewDecision,
                  review_requested AS reviewRequested, mergeable, checks, merged_at AS mergedAt,
                  head_commit AS headCommit, fetch_error AS fetchError
           FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url`,
        )
        .all(conversationId) as (Omit<PrMergePullRequest, "isDraft" | "reviewRequested"> & {
        isDraft: number;
        reviewRequested: number;
      })[]
    ).map((row) => ({
      ...row,
      isDraft: row.isDraft === 1,
      reviewRequested: row.reviewRequested === 1,
    }));

  const stagePullRequests = (conversationId: string): StagePullRequest[] =>
    pullRequests(conversationId).map((pr) => ({
      number: pr.number,
      state: pr.state,
      isDraft: pr.isDraft,
      reviewDecision: pr.reviewDecision,
      reviewRequested: pr.reviewRequested,
      checks: pr.checks,
      mergedAt: pr.mergedAt,
      fetchError: pr.fetchError,
    }));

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
    const last = sqlite
      .prepare(
        "SELECT stage FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(conversationId) as { stage: ConversationStageEventStage } | undefined;
    const decided = decideConversationStage({
      conversation: {
        kind: row.kind,
        stage: row.stage,
        stageChangedAt: row.stageChangedAt,
        stageManual: row.stageManual === 1,
      },
      pullRequests: stagePullRequests(conversationId),
    });
    const next = nextStageEvent(last?.stage ?? null, decided.stage);
    if (next !== null) appendStageEvent(conversationId, next, "merge", at);
  };

  const rawPrMerge = (conversationId: string): RawPrMerge | null => {
    const row = sqlite
      .prepare(
        `SELECT conversation_id AS conversationId, url, number, state,
                waiting_kind AS waitingKind, reason, auto_fixes AS autoFixes,
                fix_head_commit AS fixHeadCommit, ci_since AS ciSince,
                created_at AS createdAt
         FROM conversation_pr_merges WHERE conversation_id = ?`,
      )
      .get(conversationId) as RawPrMerge | undefined;
    return row ?? null;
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
                  c.stage_manual AS stageManual
           FROM conversations c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?`,
        )
        .get(id) as
        | (Omit<PrMergeConversation, "projectRemoved" | "stageManual" | "backgroundAlive"> & {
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
            pullRequests: stagePullRequests(id),
          }).stage,
        ),
        backgroundAlive: wait?.tasks.some((task) => task.alive) ?? false,
      };
    },
    worktree(id): PrMergeWorktree | null {
      const row = sqlite
        .prepare(
          "SELECT id, project_id AS projectId, path, branch, removed_at AS removedAt FROM worktrees WHERE id = ?",
        )
        .get(id) as PrMergeWorktree | undefined;
      return row ?? null;
    },
    approval(conversationId): PrMergeApproval | null {
      const row = sqlite
        .prepare(
          `SELECT worktree_id AS worktreeId, branch, "commit", issues,
                  merged_at AS mergedAt, merging_started_at AS mergingStartedAt,
                  merge_failed_issues AS mergeFailedIssues
           FROM conversation_merge_approvals WHERE conversation_id = ?`,
        )
        .get(conversationId) as
        | {
            worktreeId: string;
            branch: string;
            commit: string;
            issues: string;
            mergedAt: number | null;
            mergingStartedAt: number | null;
            mergeFailedIssues: string | null;
          }
        | undefined;
      if (!row) return null;
      return {
        ...row,
        issues: JSON.parse(row.issues) as number[],
        mergeFailedIssues:
          row.mergeFailedIssues === null ? [] : (JSON.parse(row.mergeFailedIssues) as number[]),
      };
    },
    prMerge(conversationId): PrMergeRow | null {
      return rawPrMerge(conversationId);
    },
    pullRequestFor(conversationId, url) {
      return pullRequests(conversationId).find((pr) => pr.url === url) ?? null;
    },
    countedPullRequests(conversationId) {
      return pullRequests(conversationId).filter(countsPullRequest).length;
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
    queueRow(conversationId) {
      const row = sqlite
        .prepare(
          `SELECT queued_at AS queuedAt, resolving_since AS resolvingSince, auto_merges AS autoMerges
           FROM conversation_merge_queue WHERE conversation_id = ?`,
        )
        .get(conversationId) as
        | { queuedAt: number | null; resolvingSince: number | null; autoMerges: number }
        | undefined;
      return row ?? null;
    },
    startPrMerge({ conversationId, at }) {
      sqlite
        .prepare(
          `INSERT INTO conversation_pr_merges
             (conversation_id, url, number, state, waiting_kind, reason, auto_fixes,
              fix_head_commit, ci_since, created_at)
           VALUES (?, NULL, NULL, 'creating', NULL, NULL, 0, NULL, ?, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET
             url = NULL, number = NULL, state = 'creating', waiting_kind = NULL, reason = NULL,
             auto_fixes = 0, fix_head_commit = NULL, ci_since = excluded.ci_since,
             created_at = excluded.created_at`,
        )
        .run(conversationId, at, at);
    },
    resumePrMerge({ conversationId, at, state }) {
      if (state === "waiting_ci") {
        return (
          sqlite
            .prepare(
              `UPDATE conversation_pr_merges
               SET state = 'waiting_ci', ci_since = ?, auto_fixes = 0, waiting_kind = NULL, reason = NULL
               WHERE conversation_id = ?`,
            )
            .run(at, conversationId).changes > 0
        );
      }
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'creating', url = NULL, number = NULL, fix_head_commit = NULL,
                 ci_since = ?, auto_fixes = 0, waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ?`,
          )
          .run(at, conversationId).changes > 0
      );
    },
    bindPullRequest({ conversationId, url, number, at }) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET url = ?, number = ?, state = 'waiting_ci', ci_since = ?,
                 waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ? AND state = 'creating'`,
          )
          .run(url, number, at, conversationId).changes > 0
      );
    },
    setPrMergeWaiting({ conversationId, kind, reason }) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'waiting_human', waiting_kind = ?, reason = ?
             WHERE conversation_id = ?
               AND (state <> 'waiting_human' OR waiting_kind IS NOT ? OR reason IS NOT ?)`,
          )
          .run(kind, reason, conversationId, kind, reason).changes > 0
      );
    },
    setPrMergeWaitingCi({ conversationId, ciSince }) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'waiting_ci', ci_since = ?, waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ?
               AND (state <> 'waiting_ci' OR ci_since IS NOT ? OR waiting_kind IS NOT NULL OR reason IS NOT NULL)`,
          )
          .run(ciSince, conversationId, ciSince).changes > 0
      );
    },
    clearPrMergeWaiting(conversationId) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'waiting_ci', waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ?`,
          )
          .run(conversationId).changes > 0
      );
    },
    startFixing({ conversationId, fixHeadCommit }) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'fixing', fix_head_commit = ?, auto_fixes = auto_fixes + 1,
                 waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ?`,
          )
          .run(fixHeadCommit, conversationId).changes > 0
      );
    },
    setPrMergeMerging(conversationId) {
      return (
        sqlite
          .prepare(
            `UPDATE conversation_pr_merges
             SET state = 'merging', waiting_kind = NULL, reason = NULL
             WHERE conversation_id = ? AND state <> 'merging'`,
          )
          .run(conversationId).changes > 0
      );
    },
    completePrMerge({ conversationId, at }) {
      return sqlite.transaction(() => {
        const row = rawPrMerge(conversationId);
        if (!row) return false;
        const conversation = sqlite
          .prepare(
            "SELECT kind, stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id = ?",
          )
          .get(conversationId) as
          | {
              kind: string;
              stage: ConversationStage | null;
              stageChangedAt: number | null;
              stageManual: number;
            }
          | undefined;
        if (
          !conversation ||
          conversation.stageManual === 1 ||
          isEndedStage(
            decideConversationStage({
              conversation: {
                kind: conversation.kind,
                stage: conversation.stage,
                stageChangedAt: conversation.stageChangedAt,
                stageManual: conversation.stageManual === 1,
              },
              pullRequests: stagePullRequests(conversationId),
            }).stage,
          )
        )
          return false;
        const approval = sqlite
          .prepare("SELECT 1 AS ok FROM conversation_merge_approvals WHERE conversation_id = ?")
          .get(conversationId);
        if (!approval) return false;
        if (row.url !== null)
          sqlite
            .prepare(
              `UPDATE conversation_pull_requests
               SET state = 'merged', merged_at = COALESCE(merged_at, ?), fetch_error = ''
               WHERE conversation_id = ? AND url = ?`,
            )
            .run(at, conversationId, row.url);
        sqlite
          .prepare(
            "UPDATE conversation_merge_approvals SET merged_at = ?, cleanup_requested_at = ? WHERE conversation_id = ?",
          )
          .run(at, at, conversationId);
        sqlite
          .prepare(
            "UPDATE conversations SET stage = 'done', stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
          )
          .run(at, conversationId);
        recordStageIfChanged(conversationId, at);
        return true;
      })();
    },
    finishPrMergeIssues({ conversationId, failedIssues }) {
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET merge_failed_issues = ? WHERE conversation_id = ?",
        )
        .run(JSON.stringify(failedIssues), conversationId);
      sqlite
        .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?")
        .run(conversationId);
    },
    deletePrMerge(conversationId) {
      sqlite
        .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?")
        .run(conversationId);
    },
    recoverStartup() {
      return sqlite.transaction(() => {
        const changedIds: string[] = [];
        const cleanupIds: string[] = [];
        const rows = sqlite
          .prepare(
            `SELECT m.conversation_id AS conversationId, m.state AS state,
                    m.url AS url, a.merged_at AS mergedAt, a.issues AS issues,
                    a.merge_failed_issues AS mergeFailedIssues,
                    c.stage AS stage, p.path AS projectPath
             FROM conversation_pr_merges m
             JOIN conversations c ON c.id = m.conversation_id
             LEFT JOIN projects p ON p.id = c.project_id
             LEFT JOIN conversation_merge_approvals a ON a.conversation_id = m.conversation_id
             LEFT JOIN conversation_pull_requests pr
               ON pr.conversation_id = m.conversation_id AND pr.url = m.url`,
          )
          .all() as {
          conversationId: string;
          state: PrMergeState;
          url: string | null;
          mergedAt: number | null;
          issues: string | null;
          mergeFailedIssues: string | null;
          stage: string | null;
          projectPath: string | null;
        }[];
        for (const row of rows) {
          const pr = row.url
            ? (sqlite
                .prepare(
                  "SELECT state FROM conversation_pull_requests WHERE conversation_id = ? AND url = ?",
                )
                .get(row.conversationId, row.url) as { state: string | null } | undefined)
            : undefined;
          if (pr?.state === "merged") {
            if (row.mergedAt !== null && row.stage === "done") {
              const issues = row.issues === null ? [] : (JSON.parse(row.issues) as number[]);
              const existing =
                row.mergeFailedIssues === null
                  ? []
                  : (JSON.parse(row.mergeFailedIssues) as number[]);
              const failed = existing.length > 0 ? existing : issues;
              sqlite
                .prepare(
                  "UPDATE conversation_merge_approvals SET merge_failed_issues = ? WHERE conversation_id = ?",
                )
                .run(JSON.stringify(failed), row.conversationId);
              sqlite
                .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?")
                .run(row.conversationId);
              cleanupIds.push(row.conversationId);
            }
            continue;
          }
          if (row.state === "merging") {
            sqlite
              .prepare(
                `UPDATE conversation_pr_merges
                 SET state = 'waiting_human', waiting_kind = 'merge_rejected', reason = ?
                 WHERE conversation_id = ?`,
              )
              .run(prMergeInterruptedReason, row.conversationId);
            changedIds.push(row.conversationId);
          } else if (row.state === "fixing" || row.state === "creating") {
            sqlite
              .prepare(
                `UPDATE conversation_pr_merges
                 SET state = 'waiting_human', waiting_kind = 'ai_stopped', reason = ?
                 WHERE conversation_id = ?`,
              )
              .run(prMergeWaitingReasons.ai_stopped, row.conversationId);
            changedIds.push(row.conversationId);
          }
        }
        return { changedIds, cleanupIds };
      })();
    },
  };
}
