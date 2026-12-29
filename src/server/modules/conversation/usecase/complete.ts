import { err, ok, type Result } from "neverthrow";
import {
  completeChatConflict,
  completeWorkingConflict,
  isCompletedConversation,
  isWorking,
  lifecycleMissing,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import type { EndedConversation } from "../../../../shared/lifecycle";
import { endWithReservations } from "./reserve-family";
import { retryPendingWithdrawal } from "./end-cleanup";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export function completeConversation(
  id: string,
  stopIfWorking: boolean,
  deps: LifecycleDependencies,
): Promise<Result<EndedConversation, LifecycleError>> {
  return deps.serial(id, async () => {
    const current = deps.repository.conversation(id);
    if (!current) return err(lifecycleMissing);
    if (current.kind !== "chat") return err(completeChatConflict);
    if (deps.repository.preparationState(id) === "preparing")
      return err({
        code: "conflict" as const,
        message: worktreePreparationBlockedMessage("preparing", "complete"),
      });
    if (isCompletedConversation(current)) {
      await retryPendingWithdrawal(id, deps);
      return ok({
        stageChangedAt: current.stageChangedAt ?? deps.now(),
        worktree: await deps.worktree.removeEnded({
          kind: "complete",
          conversationId: id,
          background: deps.worktree.workspace(id).background,
        }),
      });
    }
    if (!stopIfWorking && isWorking(current.runState)) return err(completeWorkingConflict);
    const { background } = deps.worktree.workspace(id);
    const ended = await endWithReservations(id, current.projectId, "done", stopIfWorking, deps);
    if (ended.isErr()) return err(ended.error);
    return ok({
      stageChangedAt: ended.value.stageChangedAt,
      worktree: await deps.worktree.removeEnded({
        kind: "complete",
        conversationId: id,
        background,
      }),
    });
  });
}
