import { dirname, join } from "node:path";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { err, ok, Result } from "neverthrow";
import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import type { StagePullRequest } from "../../../../shared/activity/stage";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversationMergeApprovals,
  conversationPullRequests,
  conversations,
  projects,
  worktrees,
} from "../../../../shared/db/schema";
import {
  WORKTREE_CONFLICT,
  type WorktreeError,
  type WorktreeProject,
  type WorktreeRecord,
  type WorktreeRepositoryPort,
} from "../domain/worktree-ports";

function hasLiveBackground(wait: string | null) {
  return (
    wait !== null && backgroundWaitSchema.parse(JSON.parse(wait)).tasks.some((task) => task.alive)
  );
}

export function createWorktreeRepository(
  database: () => Pick<OpenedDatabase["db"], "select" | "insert" | "update">,
): WorktreeRepositoryPort {
  const safe = <T>(operation: () => T) =>
    Result.fromThrowable(operation, (): WorktreeError => ({
      code: "internal",
      message: "worktree の記録を読み書きできませんでした",
    }))();
  return {
    snapshot(projectId) {
      const result = safe(() => {
        const db = database();
        const project = db
          .select({
            id: projects.id,
            path: projects.path,
            defaultBranch: projects.defaultBranch,
          })
          .from(projects)
          .where(and(eq(projects.id, projectId), isNull(projects.removedAt)))
          .get();
        if (!project) return null;
        const registered = db
          .select()
          .from(worktrees)
          .where(and(eq(worktrees.projectId, projectId), isNull(worktrees.removedAt)))
          .all();
        const mergedHeads = new Map<string, string[]>();
        for (const pr of db
          .select({
            conversationId: conversationPullRequests.conversationId,
            headCommit: conversationPullRequests.headCommit,
          })
          .from(conversationPullRequests)
          .where(
            and(
              eq(conversationPullRequests.state, "merged"),
              isNotNull(conversationPullRequests.headCommit),
            ),
          )
          .all())
          if (pr.headCommit)
            mergedHeads.set(pr.conversationId, [
              ...(mergedHeads.get(pr.conversationId) ?? []),
              pr.headCommit,
            ]);
        const approvals = new Map<string, number | null>();
        for (const approval of db
          .select({
            conversationId: conversationMergeApprovals.conversationId,
            commit: conversationMergeApprovals.commit,
            mergedAt: conversationMergeApprovals.mergedAt,
          })
          .from(conversationMergeApprovals)
          .all()) {
          approvals.set(approval.conversationId, approval.mergedAt);
          if (approval.mergedAt !== null)
            mergedHeads.set(approval.conversationId, [
              ...(mergedHeads.get(approval.conversationId) ?? []),
              approval.commit,
            ]);
        }
        const pullRequests = new Map<string, StagePullRequest[]>();
        for (const pr of db
          .select({
            conversationId: conversationPullRequests.conversationId,
            state: conversationPullRequests.state,
            mergedAt: conversationPullRequests.mergedAt,
          })
          .from(conversationPullRequests)
          .all()) {
          const list = pullRequests.get(pr.conversationId) ?? [];
          list.push({
            number: 0,
            state: pr.state,
            isDraft: false,
            reviewDecision: "",
            reviewRequested: false,
            checks: null,
            mergedAt: pr.mergedAt,
            fetchError: "",
          });
          pullRequests.set(pr.conversationId, list);
        }
        return {
          project,
          worktrees: registered,
          conversations: db
            .select({
              id: conversations.id,
              kind: conversations.kind,
              cwd: conversations.cwd,
              worktreeId: conversations.worktreeId,
              title: conversations.title,
              runState: conversations.runState,
              closedAt: conversations.closedAt,
              parentId: conversations.parentConversationId,
              stage: conversations.stage,
              stageChangedAt: conversations.stageChangedAt,
              stageManual: conversations.stageManual,
              backgroundWait: conversations.backgroundWait,
            })
            .from(conversations)
            .where(eq(conversations.projectId, projectId))
            .orderBy(asc(conversations.id))
            .all()
            .map(({ backgroundWait, ...conversation }) => ({
              ...conversation,
              pullRequests: pullRequests.get(conversation.id) ?? [],
              liveBackground: hasLiveBackground(backgroundWait),
              approvalMergedAt: approvals.get(conversation.id) ?? null,
              mergedPrHeads: [...new Set(mergedHeads.get(conversation.id) ?? [])],
            })),
        };
      });
      if (result.isErr()) return err(result.error);
      return result.value === null
        ? err({ code: "not_found", message: "プロジェクトがありません" })
        : ok(result.value);
    },
    find(id, includeRemoved = false) {
      const result = safe(() =>
        database()
          .select()
          .from(worktrees)
          .where(
            and(eq(worktrees.id, id), includeRemoved ? undefined : isNull(worktrees.removedAt)),
          )
          .get(),
      );
      if (result.isErr()) return err(result.error);
      return result.value
        ? ok(result.value)
        : err({ code: "not_found", message: "worktree がありません" });
    },
    conversationWorkspace(id) {
      return safe(() => {
        const row = database()
          .select({
            worktreeId: conversations.worktreeId,
            backgroundWait: conversations.backgroundWait,
          })
          .from(conversations)
          .where(eq(conversations.id, id))
          .get();
        if (!row) return null;
        const { backgroundWait, ...workspace } = row;
        return { ...workspace, liveBackground: hasLiveBackground(backgroundWait) };
      });
    },
    cleanupRequests() {
      return safe(() =>
        database()
          .select({
            conversationId: conversationMergeApprovals.conversationId,
            requestedAt: conversationMergeApprovals.cleanupRequestedAt,
            worktreeId: conversationMergeApprovals.worktreeId,
            projectId: conversations.projectId,
          })
          .from(conversationMergeApprovals)
          .innerJoin(conversations, eq(conversations.id, conversationMergeApprovals.conversationId))
          .where(isNotNull(conversationMergeApprovals.cleanupRequestedAt))
          .orderBy(asc(conversationMergeApprovals.conversationId))
          .all()
          .map((row) => ({ ...row, requestedAt: row.requestedAt! })),
      );
    },
    clearCleanupRequest(conversationId, requestedAt) {
      return safe(() => {
        database()
          .update(conversationMergeApprovals)
          .set({ cleanupRequestedAt: null })
          .where(
            and(
              eq(conversationMergeApprovals.conversationId, conversationId),
              eq(conversationMergeApprovals.cleanupRequestedAt, requestedAt),
            ),
          )
          .run();
      });
    },
    discover(record) {
      return safe(() => {
        const db = database();
        db.insert(worktrees).values(record).onConflictDoNothing().run();
        return db
          .select()
          .from(worktrees)
          .where(
            and(
              eq(worktrees.projectId, record.projectId),
              eq(worktrees.path, record.path),
              isNull(worktrees.removedAt),
            ),
          )
          .get()!;
      });
    },
    reserve(record) {
      const result = safe(() =>
        database().insert(worktrees).values(record).onConflictDoNothing().run(),
      );
      if (result.isErr()) return err(result.error);
      return result.value.changes === 1 ? ok(undefined) : err(WORKTREE_CONFLICT);
    },
    abandon(id, now) {
      return safe(() => {
        database()
          .update(worktrees)
          .set({ removedAt: now })
          .where(and(eq(worktrees.id, id), isNull(worktrees.removedAt)))
          .run();
      });
    },
    remove(record, project, now) {
      return safe(() => {
        const tx = database();
        const removed = tx
          .update(worktrees)
          .set({ removedAt: now })
          .where(and(eq(worktrees.id, record.id), isNull(worktrees.removedAt)))
          .run();
        if (removed.changes === 0) return [];
        return tx
          .update(conversations)
          .set({
            cwd: project.path,
            worktreeId: null,
            ...(restorable(record, project) ? { removedWorktreeId: record.id } : {}),
          })
          .where(and(eq(conversations.projectId, project.id), eq(conversations.cwd, record.path)))
          .returning({ id: conversations.id })
          .all()
          .map((row) => row.id)
          .sort();
      });
    },
  };
}

function restorable(record: WorktreeRecord, project: WorktreeProject) {
  return (
    record.origin === "user" && dirname(record.path) === join(project.path, ".claude/worktrees")
  );
}
