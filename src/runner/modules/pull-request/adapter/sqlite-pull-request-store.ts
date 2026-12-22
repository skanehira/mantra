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
                  c.kind AS kind, c.cwd AS cwd, c.worktree_id AS worktreeId,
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
                  review_requested AS reviewRequested, checks, merged_at AS mergedAt,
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
            (conversation_id, url, source, number, state, is_draft, review_decision, review_requested, checks, merged_at, head_commit, fetched_at, fetch_error, created_at)
           VALUES (?, ?, ?, ?, NULL, 0, '', 0, NULL, NULL, NULL, NULL, '', ?)
           ON CONFLICT(conversation_id, url) DO NOTHING`,
        )
        .run(row.conversationId, row.url, row.source, row.number, row.createdAt);
      return result.changes > 0;
    },
    savePullRequest({ conversationId, url, values }) {
      sqlite
        .prepare(
          `UPDATE conversation_pull_requests SET state = ?, is_draft = ?, review_decision = ?,
             review_requested = ?, checks = ?, merged_at = ?, head_commit = ?,
             fetched_at = ?, fetch_error = ?, number = COALESCE(?, number)
           WHERE conversation_id = ? AND url = ?`,
        )
        .run(
          values.state,
          values.isDraft ? 1 : 0,
          values.reviewDecision,
          values.reviewRequested ? 1 : 0,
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
    revertFinishedStage(conversationId, at) {
      return sqlite
        .transaction(() => {
          const previous = sqlite
            .prepare("SELECT stage FROM conversations WHERE id = ?")
            .get(conversationId) as { stage: string | null } | undefined;
          const changed =
            sqlite
              .prepare(
                `UPDATE conversations
                    SET stage = CASE WHEN stage IN ('done', 'pending') THEN 'reply' ELSE 'implement' END,
                        stage_changed_at = ?, stage_manual = 0
                  WHERE id = ? AND stage IN ('done', 'pending', 'merge_approval')`,
              )
              .run(at, conversationId).changes > 0;
          if (changed && previous?.stage === "merge_approval")
            sqlite
              .prepare(
                "DELETE FROM conversation_merge_approvals WHERE conversation_id = ? AND merged_at IS NULL",
              )
              .run(conversationId);
          return changed;
        })
        .immediate();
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
