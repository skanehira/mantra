import type Database from "better-sqlite3";
import {
  developerMessageOrigins,
  type ConversationStage,
  type ConversationStageEventStage,
} from "../../../../shared/activity/stage";
import type {
  PullRequestStore,
  PullRequestConversation,
  StoredPullRequestRow,
} from "../domain/ports";

type ConversationRow = {
  id: string;
  projectId: string;
  projectPath: string | null;
  projectRemovedAt: number | null;
  projectDefaultBranch: string | null;
  kind: string;
  parentConversationId: string | null;
  cwd: string;
  worktreeId: string | null;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: number;
  closedAt: number | null;
  lastSeq: number;
};

export function createSqlitePullRequestStore(sqlite: Database.Database): PullRequestStore {
  return {
    transaction: <T>(operation: () => T): T => sqlite.transaction(operation).immediate(),
    conversation(id): PullRequestConversation | null {
      const row = sqlite
        .prepare(
          `SELECT c.id AS id, c.project_id AS projectId, p.path AS projectPath,
                  p.removed_at AS projectRemovedAt, p.default_branch AS projectDefaultBranch,
                  c.kind AS kind, c.parent_conversation_id AS parentConversationId,
                  c.cwd AS cwd, c.worktree_id AS worktreeId,
                  c.stage AS stage, c.stage_changed_at AS stageChangedAt,
                  c.stage_manual AS stageManual, c.closed_at AS closedAt,
                  c.last_seq AS lastSeq
           FROM conversations c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?`,
        )
        .get(id) as ConversationRow | undefined;
      if (!row) return null;
      return {
        id: row.id,
        projectId: row.projectId,
        projectPath: row.projectPath ?? "",
        projectRemoved: row.projectRemovedAt !== null,
        projectDefaultBranch: row.projectDefaultBranch ?? "",
        kind: row.kind,
        parentConversationId: row.parentConversationId,
        cwd: row.cwd,
        worktreeId: row.worktreeId,
        stage: row.stage,
        stageChangedAt: row.stageChangedAt,
        stageManual: row.stageManual === 1,
        closedAt: row.closedAt,
        lastSeq: row.lastSeq,
      };
    },
    pullRequests(id): StoredPullRequestRow[] {
      const rows = sqlite
        .prepare(
          `SELECT conversation_id AS conversationId, url, source, number, state,
                  is_draft AS isDraft, review_decision AS reviewDecision,
                  review_requested AS reviewRequested, mergeable, checks, merged_at AS mergedAt,
                  head_commit AS headCommit, fetched_at AS fetchedAt,
                  fetch_error AS fetchError
           FROM conversation_pull_requests WHERE conversation_id = ? ORDER BY number, url`,
        )
        .all(id) as (Omit<StoredPullRequestRow, "isDraft" | "reviewRequested"> & {
        isDraft: number;
        reviewRequested: number;
      })[];
      return rows.map((row) => ({
        ...row,
        isDraft: row.isDraft === 1,
        reviewRequested: row.reviewRequested === 1,
      }));
    },
    stageEvents(id) {
      return sqlite
        .prepare(
          "SELECT seq, stage, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
        )
        .all(id) as { seq: number; stage: ConversationStageEventStage; at: number }[];
    },
    addPullRequest(row): boolean {
      const result = sqlite
        .prepare(
          `INSERT INTO conversation_pull_requests
            (conversation_id, url, source, number, state, is_draft, review_decision, review_requested, mergeable, checks, merged_at, head_commit, fetched_at, fetch_error, created_at)
           VALUES (?, ?, ?, ?, NULL, 0, '', 0, NULL, NULL, NULL, NULL, NULL, '', ?)
           ON CONFLICT(conversation_id, url) DO NOTHING`,
        )
        .run(row.conversationId, row.url, row.source, row.number, row.createdAt);
      return result.changes > 0;
    },
    savePullRequest({ conversationId, url, values }) {
      sqlite
        .prepare(
          `UPDATE conversation_pull_requests SET state = ?, is_draft = ?, review_decision = ?,
             review_requested = ?, mergeable = ?, checks = ?, merged_at = ?, head_commit = ?,
             fetched_at = ?, fetch_error = ?, number = COALESCE(?, number)
           WHERE conversation_id = ? AND url = ?`,
        )
        .run(
          values.state,
          values.isDraft ? 1 : 0,
          values.reviewDecision,
          values.reviewRequested ? 1 : 0,
          values.mergeable,
          values.checks,
          values.mergedAt,
          values.headCommit,
          values.fetchedAt,
          values.fetchError,
          values.number ?? null,
          conversationId,
          url,
        );
    },
    saveFetchError({ conversationId, url, fetchError, fetchedAt }) {
      sqlite
        .prepare(
          "UPDATE conversation_pull_requests SET fetch_error = ?, fetched_at = ? WHERE conversation_id = ? AND url = ?",
        )
        .run(fetchError, fetchedAt, conversationId, url);
    },
    saveConversationStage(id, stage, at) {
      sqlite
        .prepare(
          "UPDATE conversations SET stage = ?, stage_changed_at = ?, stage_manual = 0 WHERE id = ?",
        )
        .run(stage, at, id);
    },
    clearThreadClosedAt(id) {
      return (
        sqlite
          .prepare(
            "UPDATE conversations SET closed_at = NULL WHERE id = ? AND kind = 'thread' AND closed_at IS NOT NULL",
          )
          .run(id).changes > 0
      );
    },
    clearCleanupRequest(conversationId) {
      sqlite
        .prepare(
          "UPDATE conversation_merge_approvals SET cleanup_requested_at = NULL WHERE conversation_id = ?",
        )
        .run(conversationId);
    },
    developerInputAfter(conversationId, seq) {
      return (
        sqlite
          .prepare(
            `SELECT 1 FROM conversation_events
             WHERE conversation_id = ? AND seq > ?
               AND (type = 'answer'
                 OR (type = 'user_message'
                   AND json_extract(payload, '$.origin') IN (${developerMessageOrigins.map(() => "?").join(", ")})))
             LIMIT 1`,
          )
          .get(conversationId, seq, ...developerMessageOrigins) !== undefined
      );
    },
    prMergeRow(conversationId) {
      const row = sqlite
        .prepare(
          `SELECT conversation_id AS conversationId, url, number, state,
                  waiting_kind AS waitingKind, reason, auto_fixes AS autoFixes,
                  fix_head_commit AS fixHeadCommit, ci_since AS ciSince, created_at AS createdAt
           FROM conversation_pr_merges WHERE conversation_id = ?`,
        )
        .get(conversationId) as
        | {
            conversationId: string;
            url: string | null;
            number: number | null;
            state: "creating" | "waiting_ci" | "fixing" | "merging" | "waiting_human";
            waitingKind: string | null;
            reason: string | null;
            autoFixes: number;
            fixHeadCommit: string | null;
            ciSince: number | null;
            createdAt: number;
          }
        | undefined;
      if (!row) return null;
      return row as never;
    },
    openPullRequestCount(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_pull_requests WHERE conversation_id = ? AND state = 'open'",
        )
        .get(conversationId) as { count: number };
      return row.count;
    },
    continuePrMerge(conversationId, at) {
      sqlite
        .prepare(
          `UPDATE conversation_pr_merges
           SET auto_fixes = 0, waiting_kind = NULL, reason = NULL,
               ci_since = CASE WHEN state = 'merging' THEN ci_since ELSE ? END,
               state = CASE WHEN state = 'merging' THEN 'merging' ELSE 'waiting_ci' END
           WHERE conversation_id = ?`,
        )
        .run(at, conversationId);
    },
    deletePrMerge(conversationId) {
      sqlite
        .prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?")
        .run(conversationId);
    },
    deleteUnmergedApproval(conversationId) {
      sqlite
        .prepare(
          "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
        )
        .run(conversationId);
    },
    deleteQueue(conversationId) {
      return (
        sqlite
          .prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?")
          .run(conversationId).changes > 0
      );
    },
    prMergeConversationIds() {
      return (
        sqlite
          .prepare(
            "SELECT conversation_id AS id FROM conversation_pr_merges ORDER BY conversation_id",
          )
          .all() as { id: string }[]
      ).map((row) => row.id);
    },
    appendStageEvent({ conversationId, stage, trigger, at }) {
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
    },
    duePullRequests() {
      return sqlite
        .prepare(
          `SELECT p.conversation_id AS conversationId, p.url AS url
           FROM conversation_pull_requests p
           JOIN conversations c ON c.id = p.conversation_id
           LEFT JOIN projects pr ON pr.id = c.project_id
           WHERE pr.removed_at IS NULL
             AND (p.state IS NULL OR p.state = 'open')
           ORDER BY p.conversation_id, p.url`,
        )
        .all() as { conversationId: string; url: string }[];
    },
    openChatConversationIds() {
      const rows = sqlite
        .prepare(
          `SELECT c.id AS id FROM conversations c
           LEFT JOIN projects pr ON pr.id = c.project_id
           WHERE c.kind = 'chat' AND c.closed_at IS NULL AND pr.removed_at IS NULL
           ORDER BY c.id`,
        )
        .all() as { id: string }[];
      return rows.map((row) => row.id);
    },
    migrationBranchScanDone() {
      return (
        sqlite
          .prepare("SELECT 1 AS done FROM settings WHERE key = 'pull_request_branch_scan_done'")
          .get() !== undefined
      );
    },
    markMigrationBranchScanDone() {
      sqlite
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('pull_request_branch_scan_done', 'true') ON CONFLICT(key) DO NOTHING",
        )
        .run();
    },
    worktreeBranch(worktreeId) {
      const row = sqlite
        .prepare(
          "SELECT w.branch AS branch FROM worktrees w JOIN conversations c ON c.worktree_id = w.id WHERE w.id = ? AND w.removed_at IS NULL LIMIT 1",
        )
        .get(worktreeId) as { branch: string } | undefined;
      return row?.branch ?? null;
    },
    conversationStartedAt(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT MIN(created_at) AS startedAt FROM conversation_events WHERE conversation_id = ?",
        )
        .get(conversationId) as { startedAt: number | null } | undefined;
      return row?.startedAt ?? 0;
    },
  };
}
