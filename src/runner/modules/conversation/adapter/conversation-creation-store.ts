import type Database from "better-sqlite3";
import type {
  ConversationCreationRow,
  ConversationCreationStore,
} from "../usecase/create-conversation";
import type { ReservationCreation } from "../../../../shared/workspace/worktree-conversation";

type RawRow = {
  sourceId: string;
  title: string;
  requestHash: string;
  baseCommit: string | null;
  worktreeId: string | null;
  creation: string | null;
  targetId: string | null;
  sourceSeq: number | null;
  completedAt: number | null;
};

export function createConversationCreationStore(
  sqlite: Database.Database,
): ConversationCreationStore {
  const readRow = (sourceId: string, title: string): ConversationCreationRow | null => {
    const row = sqlite
      .prepare(
        `SELECT source_id AS sourceId, title, request_hash AS requestHash,
                base_commit AS baseCommit, worktree_id AS worktreeId, creation,
                target_id AS targetId, source_seq AS sourceSeq, completed_at AS completedAt
         FROM conversation_creations WHERE source_id = ? AND title = ?`,
      )
      .get(sourceId, title) as RawRow | undefined;
    if (!row) return null;
    return {
      ...row,
      creation: row.creation ? (JSON.parse(row.creation) as ReservationCreation) : null,
    };
  };
  return {
    get: readRow,
    project(id) {
      const row = sqlite
        .prepare(
          "SELECT id, path, default_branch AS defaultBranch, removed_at AS removedAt FROM projects WHERE id = ?",
        )
        .get(id) as
        | { id: string; path: string; defaultBranch: string; removedAt: number | null }
        | undefined;
      return row
        ? {
            id: row.id,
            path: row.path,
            defaultBranch: row.defaultBranch,
            removed: row.removedAt !== null,
          }
        : null;
    },
    worktrees(projectId) {
      return (
        sqlite
          .prepare(
            "SELECT id, path, branch, origin, removed_at AS removedAt FROM worktrees WHERE project_id = ? ORDER BY rowid",
          )
          .all(projectId) as {
          id: string;
          path: string;
          branch: string;
          origin: "user" | "flow";
          removedAt: number | null;
        }[]
      ).map((row) => ({ ...row, projectId }));
    },
    worktree(id) {
      const row = sqlite
        .prepare(
          "SELECT id, project_id AS projectId, path, branch, origin, removed_at AS removedAt FROM worktrees WHERE id = ?",
        )
        .get(id) as
        | {
            id: string;
            projectId: string;
            path: string;
            branch: string;
            origin: "user" | "flow";
            removedAt: number | null;
          }
        | undefined;
      return row ?? null;
    },
    queuedCount(conversationId) {
      const row = sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM queued_instructions WHERE conversation_id = ? AND (origin IS NULL OR origin NOT IN ('child_merged', 'command_stopped', 'schedule'))",
        )
        .get(conversationId) as { count: number };
      return row.count;
    },
    reserve(input) {
      return sqlite
        .transaction(() => {
          const existing = readRow(input.sourceId, input.title);
          if (existing) return false;
          if (
            sqlite
              .prepare(
                "SELECT 1 FROM worktrees WHERE project_id = ? AND path = ? AND removed_at IS NULL",
              )
              .get(input.projectId, input.path)
          )
            return false;
          sqlite
            .prepare(
              `INSERT INTO worktrees (id, project_id, path, branch, branch_created, origin, keep_after_conversation)
               VALUES (?, ?, ?, ?, 1, 'user', 0)`,
            )
            .run(input.worktreeId, input.projectId, input.path, input.branch);
          sqlite
            .prepare(
              `INSERT INTO conversation_creations
                 (source_id, title, request_hash, base_commit, worktree_id, creation)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              input.sourceId,
              input.title,
              input.requestHash,
              input.baseCommit,
              input.worktreeId,
              JSON.stringify(input.creation),
            );
          return true;
        })
        .immediate();
    },
    updateCreation(sourceId, title, creation) {
      sqlite
        .prepare(
          "UPDATE conversation_creations SET creation = ? WHERE source_id = ? AND title = ? AND completed_at IS NULL",
        )
        .run(JSON.stringify(creation), sourceId, title);
    },
    abandon(sourceId, title, worktreeId, when) {
      sqlite
        .transaction(() => {
          sqlite
            .prepare(
              "DELETE FROM conversation_creations WHERE source_id = ? AND title = ? AND completed_at IS NULL AND target_id IS NULL",
            )
            .run(sourceId, title);
          if (worktreeId)
            sqlite
              .prepare("UPDATE worktrees SET removed_at = ? WHERE id = ? AND removed_at IS NULL")
              .run(when, worktreeId);
        })
        .immediate();
    },
    complete(input) {
      const result = sqlite
        .prepare(
          `UPDATE conversation_creations
              SET target_id = ?, source_seq = ?, completed_at = ?
            WHERE source_id = ? AND title = ? AND completed_at IS NULL`,
        )
        .run(input.targetId, input.sourceSeq, input.now, input.sourceId, input.title);
      if (result.changes !== 1) throw new Error("新しい会話の予約が変わりました。");
    },
  };
}
