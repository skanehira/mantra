import { err, ok, type Result } from "neverthrow";
import type { ClosingSummary } from "../../../../shared/lifecycle";
import {
  closingConflict,
  isWorking,
  lifecycleMissing,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export async function getClosingSummary(
  id: string,
  deps: LifecycleDependencies,
): Promise<Result<ClosingSummary, LifecycleError>> {
  const source = deps.repository.summary(id);
  if (!source) return err(lifecycleMissing);
  if (source.conversation.kind !== "chat") return err(closingConflict);
  if (deps.repository.preparationState(id) === "preparing")
    return err({
      code: "conflict",
      message: worktreePreparationBlockedMessage("preparing", "close"),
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
