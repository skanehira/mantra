import {
  isCompletedConversation,
  type EndCleanupPort,
  type LifecycleDependencies,
} from "../domain/lifecycle";

async function withdrawWithIds(
  id: string,
  notificationIds: string[],
  at: number,
  deps: LifecycleDependencies,
): Promise<void> {
  try {
    if (notificationIds.length > 0)
      await deps.withdraw({ kind: "notifications", ids: notificationIds });
    deps.repository.completeWithdrawal(id, at);
  } catch (error) {
    deps.logWithdrawalFailure(id, error);
  }
}

export async function withdrawEndedNotifications(
  id: string,
  at: number,
  deps: LifecycleDependencies,
): Promise<void> {
  const ids = deps.repository.pendingWithdrawal(id, at);
  if (!ids) return;
  await withdrawWithIds(id, ids, at, deps);
}

export async function retryPendingWithdrawal(
  id: string,
  deps: LifecycleDependencies,
): Promise<void> {
  const pending = deps.repository.pendingWithdrawalRecord(id);
  if (!pending) return;
  await withdrawWithIds(id, pending.notificationIds, pending.stageChangedAt, deps);
}

export function createEndCleanup(deps: LifecycleDependencies): EndCleanupPort {
  async function runConversation(id: string): Promise<void> {
    const current = deps.repository.conversation(id);
    if (!current || current.kind !== "chat") return;
    if (!isCompletedConversation(current)) return;
    const threads = deps.repository
      .threads(id)
      .filter((thread) => thread.projectId === current.projectId)
      .map(({ id }) => id);
    const pending = deps.repository.pendingWithdrawalRecord(id);
    if (pending) await withdrawWithIds(id, pending.notificationIds, pending.stageChangedAt, deps);
    else {
      try {
        await deps.withdraw({ kind: "conversations", ids: [id, ...threads] });
      } catch (error) {
        deps.logWithdrawalFailure(id, error);
      }
    }
    const { background } = deps.worktree.workspace(id);
    const worktree = await deps.worktree.removeEnded({
      kind: "complete",
      conversationId: id,
      background,
    });
    if (worktree) deps.logWorktreeKept(id, worktree);
  }
  return {
    async processPending() {
      for (const pending of deps.repository.pendingWithdrawals())
        await withdrawWithIds(
          pending.conversationId,
          pending.notificationIds,
          pending.stageChangedAt,
          deps,
        );
    },
    processConversation(conversationId) {
      return deps.serial(conversationId, () => runConversation(conversationId));
    },
  };
}
