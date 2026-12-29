import { and, eq, inArray, ne, or } from "drizzle-orm";
import { Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversationPullRequests,
  conversations,
  projects,
  queuedInstructions,
  worktreePreparations,
} from "../../../../shared/db/schema";
import type { WorktreeError } from "../domain/worktree-ports";
import type {
  PreparationRecord,
  WorktreePreparationRepositoryPort,
} from "../domain/worktree-preparation";
export type {
  PreparationConversation,
  PreparationProject,
  PreparationRecord,
  WorktreePreparationRepositoryPort,
} from "../domain/worktree-preparation";

const internal = (): WorktreeError => ({
  code: "internal",
  message: "worktree の準備の記録を読み書きできませんでした",
});

function toRecord(row: typeof worktreePreparations.$inferSelect): PreparationRecord {
  return {
    conversationId: row.conversationId,
    worktreeId: row.worktreeId,
    state: row.state,
    phase: row.phase,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
    notice: row.notice,
  };
}

export function createWorktreePreparationRepository(
  database: () => OpenedDatabase["db"],
): WorktreePreparationRepositoryPort {
  const safe = <T>(operation: () => T) => Result.fromThrowable(operation, internal)();
  return {
    find(conversationId) {
      const result = safe(
        () =>
          database()
            .select()
            .from(worktreePreparations)
            .where(eq(worktreePreparations.conversationId, conversationId))
            .get() ?? null,
      );
      return result.map((row) => (row ? toRecord(row) : null));
    },
    findByWorktree(worktreeId) {
      const result = safe(
        () =>
          database()
            .select()
            .from(worktreePreparations)
            .where(eq(worktreePreparations.worktreeId, worktreeId))
            .get() ?? null,
      );
      return result.map((row) => (row ? toRecord(row) : null));
    },
    conversation(id) {
      return safe(() => {
        const row =
          database()
            .select({
              id: conversations.id,
              projectId: conversations.projectId,
              kind: conversations.kind,
              stage: conversations.stage,
              stageChangedAt: conversations.stageChangedAt,
              stageManual: conversations.stageManual,
              cwd: conversations.cwd,
              worktreeId: conversations.worktreeId,
            })
            .from(conversations)
            .where(eq(conversations.id, id))
            .get() ?? null;
        if (!row) return null;
        const pullRequests = database()
          .select({
            state: conversationPullRequests.state,
            mergedAt: conversationPullRequests.mergedAt,
          })
          .from(conversationPullRequests)
          .where(eq(conversationPullRequests.conversationId, id))
          .all()
          .map((pr) => ({
            number: 0,
            state: pr.state,
            isDraft: false,
            reviewDecision: "",
            reviewRequested: false,
            checks: null,
            mergedAt: pr.mergedAt,
            fetchError: "",
          }));
        return { ...row, pullRequests };
      });
    },
    project(id) {
      return safe(
        () =>
          database()
            .select({
              id: projects.id,
              path: projects.path,
              defaultBranch: projects.defaultBranch,
              removedAt: projects.removedAt,
            })
            .from(projects)
            .where(eq(projects.id, id))
            .get() ?? null,
      );
    },
    updatePhase(conversationId, phase) {
      return safe(
        () =>
          database()
            .update(worktreePreparations)
            .set({ phase })
            .where(
              and(
                eq(worktreePreparations.conversationId, conversationId),
                eq(worktreePreparations.state, "preparing"),
              ),
            )
            .run().changes === 1,
      );
    },
    complete(conversationId, notice, finishedAt) {
      return safe(
        () =>
          database()
            .update(worktreePreparations)
            .set({ state: "ready", phase: null, finishedAt, notice, error: null })
            .where(
              and(
                eq(worktreePreparations.conversationId, conversationId),
                eq(worktreePreparations.state, "preparing"),
              ),
            )
            .run().changes === 1,
      );
    },
    fail(conversationId, error, finishedAt) {
      return safe(
        () =>
          database()
            .update(worktreePreparations)
            .set({ state: "failed", phase: null, finishedAt, error, notice: null })
            .where(
              and(
                eq(worktreePreparations.conversationId, conversationId),
                eq(worktreePreparations.state, "preparing"),
              ),
            )
            .run().changes === 1,
      );
    },
    startRetry(conversationId, startedAt) {
      return safe(
        () =>
          database()
            .update(worktreePreparations)
            .set({
              state: "preparing",
              phase: "starting",
              startedAt,
              finishedAt: null,
              error: null,
              notice: null,
            })
            .where(
              and(
                eq(worktreePreparations.conversationId, conversationId),
                eq(worktreePreparations.state, "failed"),
              ),
            )
            .run().changes === 1,
      );
    },
    failRetry(conversationId, error, finishedAt) {
      return safe(() => {
        database()
          .update(worktreePreparations)
          .set({ state: "failed", phase: null, finishedAt, error, notice: null })
          .where(
            and(
              eq(worktreePreparations.conversationId, conversationId),
              eq(worktreePreparations.state, "preparing"),
            ),
          )
          .run();
      });
    },
    failPreparing(reason, finishedAt, projectId) {
      return safe(() => {
        const db = database();
        const rows = db
          .select({
            conversationId: worktreePreparations.conversationId,
            projectId: conversations.projectId,
          })
          .from(worktreePreparations)
          .innerJoin(conversations, eq(conversations.id, worktreePreparations.conversationId))
          .where(eq(worktreePreparations.state, "preparing"))
          .all()
          .filter((row) => projectId === undefined || row.projectId === projectId);
        const ids = rows.map((row) => row.conversationId);
        if (ids.length)
          db.update(worktreePreparations)
            .set({ state: "failed", phase: null, finishedAt, error: reason, notice: null })
            .where(
              and(
                inArray(worktreePreparations.conversationId, ids),
                eq(worktreePreparations.state, "preparing"),
              ),
            )
            .run();
        return ids;
      });
    },
    preparingForProject(projectId) {
      return safe(() =>
        database()
          .select({ preparation: worktreePreparations })
          .from(worktreePreparations)
          .innerJoin(conversations, eq(conversations.id, worktreePreparations.conversationId))
          .where(
            and(
              eq(conversations.projectId, projectId),
              eq(worktreePreparations.state, "preparing"),
            ),
          )
          .all()
          .map((row) => toRecord(row.preparation)),
      );
    },
    queuedCount(conversationId) {
      return safe(
        () =>
          database()
            .select({ id: queuedInstructions.id })
            .from(queuedInstructions)
            .where(eq(queuedInstructions.conversationId, conversationId))
            .all().length,
      );
    },
    otherConversationsUsing(worktreeId, path, conversationId) {
      return safe(
        () =>
          database()
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                ne(conversations.id, conversationId),
                or(eq(conversations.worktreeId, worktreeId), eq(conversations.cwd, path)),
              ),
            )
            .limit(1)
            .all().length > 0,
      );
    },
    blockedWorktreeIds(projectId) {
      return safe(() =>
        database()
          .select({ worktreeId: worktreePreparations.worktreeId })
          .from(worktreePreparations)
          .innerJoin(conversations, eq(conversations.id, worktreePreparations.conversationId))
          .where(
            and(
              eq(conversations.projectId, projectId),
              or(
                eq(worktreePreparations.state, "preparing"),
                eq(worktreePreparations.state, "failed"),
              ),
            ),
          )
          .all()
          .map((row) => row.worktreeId),
      );
    },
    preparationState(worktreeId) {
      const result = safe(
        () =>
          database()
            .select({ state: worktreePreparations.state })
            .from(worktreePreparations)
            .where(eq(worktreePreparations.worktreeId, worktreeId))
            .get() ?? null,
      );
      return result.map((row) => row?.state ?? null);
    },
  };
}
