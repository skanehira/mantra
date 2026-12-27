import { err, ok, type Result } from "neverthrow";
import {
  closingConflict,
  isWorking,
  lifecycleConflict,
  lifecycleMissing,
  workingConflict,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import type { ClosedConversation } from "../../../../shared/lifecycle";
import { withFamilyReservations } from "./reserve-family";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export function closeConversation(
  id: string,
  stopIfWorking: boolean,
  deps: LifecycleDependencies,
): Promise<Result<ClosedConversation, LifecycleError>> {
  return deps.serial(id, async () => {
    const current = deps.repository.conversation(id);
    if (!current) return err(lifecycleMissing);
    if (current.kind !== "chat") return err(closingConflict);
    if (current.closedAt !== null) {
      await withdrawClosedNotifications(id, current.closedAt, deps);
      return ok({
        closedAt: current.closedAt,
        worktree: await deps.worktree.removeClosed(id, false),
      });
    }
    if (!stopIfWorking && isWorking(current.runState)) return err(workingConflict);
    if (deps.repository.preparationState(id) === "preparing")
      return err({
        code: "conflict" as const,
        message: worktreePreparationBlockedMessage("preparing", "close"),
      });
    const { background } = deps.worktree.workspace(id);
    const closed = await closeReserved(id, current.projectId, stopIfWorking, deps);
    if (closed.isErr()) return err(closed.error);
    return ok({ ...closed.value, worktree: await deps.worktree.removeClosed(id, background) });
  });
}

function closeReserved(
  id: string,
  projectId: string,
  stopIfWorking: boolean,
  deps: LifecycleDependencies,
): Promise<Result<{ closedAt: number }, LifecycleError>> {
  return withFamilyReservations([id], !stopIfWorking, deps, (parent) => {
    const ids = deps.repository
      .threads(id)
      .filter((thread) => thread.projectId === projectId)
      .map(({ id }) => id);
    return withFamilyReservations(ids, false, deps, async (children) => {
      let queueChanged: string[] = [];
      const result = deps.repository.transaction(() => {
        if (!deps.repository.activeReservations([...parent, ...children]))
          return err(lifecycleConflict);
        if (deps.repository.preparationState(id) === "preparing")
          return err({
            code: "conflict" as const,
            message: worktreePreparationBlockedMessage("preparing", "close"),
          });
        const at = deps.now();
        const closed = deps.repository.close(id, at, [id, ...ids]);
        queueChanged = closed.queueChanged;
        return ok({ closedAt: at });
      });
      if (result.isErr()) return result;
      deps.changed(projectId, [id]);
      if (queueChanged.length) {
        if (deps.mergeChanged) deps.mergeChanged(queueChanged);
        else deps.conversationChanged(queueChanged);
      }
      await withdrawClosedNotifications(id, result.value.closedAt, deps);
      return result;
    });
  });
}

async function withdrawClosedNotifications(
  id: string,
  at: number,
  deps: LifecycleDependencies,
): Promise<void> {
  try {
    const ids = deps.repository.pendingWithdrawal(id, at);
    if (!ids) return;
    if (ids.length > 0) await deps.withdraw({ kind: "notifications", ids });
    deps.repository.completeWithdrawal(id, at);
  } catch (error) {
    deps.logWithdrawalFailure(id, error);
  }
}
