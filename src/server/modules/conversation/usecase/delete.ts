import { err, ok, type Result } from "neverthrow";
import {
  lifecycleConflict,
  lifecycleMissing,
  type ConversationRecord,
  type LifecycleDependencies,
  type LifecycleError,
} from "../domain/lifecycle";
import { withFamilyReservations } from "./reserve-family";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

const preparingDelete = {
  code: "conflict" as const,
  message: worktreePreparationBlockedMessage("preparing", "delete"),
};

export function deleteConversation(
  id: string,
  deps: LifecycleDependencies,
): Promise<Result<{ deleted: string[] }, LifecycleError>> {
  const key = deps.repository.conversation(id)?.parentId ?? id;
  return deps.serial(key, async () => {
    const current = deps.repository.conversation(id);
    if (!current) return err(lifecycleMissing);
    if (deps.repository.preparationState(id) === "preparing") return err(preparingDelete);
    const workspace = current.kind === "chat" ? deps.worktree.workspace(id) : null;
    const deleted = await deleteReserved(id, current, deps);
    if (deleted.isOk() && workspace)
      await deps.worktree.removeEnded({
        kind: "delete",
        conversationId: id,
        worktreeId: workspace.worktreeId,
        background: workspace.background,
      });
    return deleted;
  });
}

function deleteReserved(
  id: string,
  current: ConversationRecord,
  deps: LifecycleDependencies,
): Promise<Result<{ deleted: string[] }, LifecycleError>> {
  return withFamilyReservations([id], false, deps, (parent) => {
    const children =
      current.kind === "chat"
        ? deps.repository
            .threads(id)
            .filter((thread) => thread.projectId === current.projectId)
            .map(({ id }) => id)
        : [];
    const ids = [id, ...children];
    return withFamilyReservations(children, false, deps, async (reservations) => {
      const related = deps.repository.relatedConversationIds(ids);
      await deps.withdraw({ kind: "conversations", ids });
      const result = deps.repository.transaction(() => {
        if (!deps.repository.activeReservations([...parent, ...reservations]))
          return err(lifecycleConflict);
        if (deps.repository.preparationState(id) === "preparing") return err(preparingDelete);
        deps.repository.delete(ids);
        return ok({ deleted: ids });
      });
      if (result.isErr()) return result;
      await Promise.all(ids.map((id) => deps.removeImages(id)));
      deps.scheduleDetach(ids);
      deps.changed(
        current.projectId,
        ids,
        current.kind === "thread" ? (current.parentId ?? undefined) : undefined,
      );
      if (related.length) deps.conversationChanged(related);
      return result;
    });
  });
}
