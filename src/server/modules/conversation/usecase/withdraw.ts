import { err, ok, type Result } from "neverthrow";
import {
  completedWithdrawConflict,
  isCompletedConversation,
  isWithdrawnConversation,
  isWorking,
  lifecycleMissing,
  withdrawChatConflict,
  withdrawWorkingConflict,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import type { EndedConversation } from "../../../../shared/lifecycle";
import { endWithReservations } from "./reserve-family";
import { retryPendingWithdrawal } from "./end-cleanup";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export function withdrawConversation(
  id: string,
  stopIfWorking: boolean,
  deps: LifecycleDependencies,
): Promise<Result<EndedConversation, LifecycleError>> {
  return deps.serial(id, async () => {
    const current = deps.repository.conversation(id);
    if (!current) return err(lifecycleMissing);
    if (current.kind !== "chat") return err(withdrawChatConflict);
    if (deps.repository.preparationState(id) === "preparing")
      return err({
        code: "conflict" as const,
        message: worktreePreparationBlockedMessage("preparing", "withdraw"),
      });
    if (isCompletedConversation(current)) return err(completedWithdrawConflict);
    if (isWithdrawnConversation(current)) {
      await retryPendingWithdrawal(id, deps);
      return ok({
        stageChangedAt: current.stageChangedAt ?? deps.now(),
        worktree: await deps.worktree.removeEnded({
          kind: "withdraw",
          conversationId: id,
          background: deps.worktree.workspace(id).background,
        }),
      });
    }
    if (!stopIfWorking && isWorking(current.runState)) return err(withdrawWorkingConflict);
    const { background } = deps.worktree.workspace(id);
    const ended = await endWithReservations(
      id,
      current.projectId,
      "withdrawn",
      stopIfWorking,
      deps,
    );
    if (ended.isErr()) return err(ended.error);
    return ok({
      stageChangedAt: ended.value.stageChangedAt,
      worktree: await deps.worktree.removeEnded({
        kind: "withdraw",
        conversationId: id,
        background,
      }),
    });
  });
}
