import { err, ok, type Result } from "neverthrow";
import type { RemainingSummary } from "../../../../shared/lifecycle";
import {
  isWorking,
  lifecycleMissing,
  remainingChatConflict,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export async function getRemaining(
  id: string,
  deps: LifecycleDependencies,
): Promise<Result<RemainingSummary, LifecycleError>> {
  const source = deps.repository.remainingSource(id);
  if (!source) return err(lifecycleMissing);
  if (source.conversation.kind !== "chat") return err(remainingChatConflict);
  if (deps.repository.preparationState(id) === "preparing")
    return err({
      code: "conflict",
      message: worktreePreparationBlockedMessage("preparing", "remaining"),
    });
  const runningThreads = deps.repository
    .threads(id)
    .filter(({ runState }) => isWorking(runState))
    .map(({ id, title, runState }) => ({ id, title, runState }));
  const git = await deps.git(
    source.conversation.cwd,
    deps.repository.mergedApprovalCommits(source.conversation.cwd),
  );
  return ok({
    runState: source.conversation.runState,
    remaining: { stock: source.stock, runningThreads, ...git.remaining },
    git: git.git,
  });
}
