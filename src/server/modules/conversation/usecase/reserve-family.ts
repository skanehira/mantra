import { err, ok, type Result } from "neverthrow";
import {
  lifecycleConflict,
  type LifecycleDependencies,
  type LifecycleError,
  type Reservation,
} from "../domain/lifecycle";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";
import { withdrawEndedNotifications } from "./end-cleanup";

export async function withFamilyReservations<T>(
  ids: string[],
  onlyIdle: boolean,
  deps: LifecycleDependencies,
  use: (reservations: Reservation[]) => Promise<Result<T, LifecycleError>>,
  workingMessage?: string,
): Promise<Result<T, LifecycleError>> {
  const reservations: Reservation[] = [];
  try {
    for (const [index, id] of ids.entries()) {
      const current = await deps.reserve(
        id,
        index === 0 && onlyIdle,
        index === 0 ? workingMessage : undefined,
      );
      if (current.isErr()) return err(current.error);
      reservations.push(current.value);
    }
    return await use(reservations);
  } finally {
    await Promise.all(reservations.map((reservation) => reservation.complete()));
  }
}

export async function endWithReservations(
  id: string,
  projectId: string,
  stage: "done" | "withdrawn",
  stopIfWorking: boolean,
  deps: LifecycleDependencies,
): Promise<Result<{ stageChangedAt: number }, LifecycleError>> {
  const purpose = stage === "done" ? "complete" : "withdraw";
  return withFamilyReservations(
    [id],
    !stopIfWorking,
    deps,
    (parent) => {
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
              message: worktreePreparationBlockedMessage("preparing", purpose),
            });
          const at = deps.now();
          const ended = deps.repository.end(id, { at, stage, conversationIds: [id, ...ids] });
          queueChanged = ended.queueChanged;
          return ok({ stageChangedAt: at });
        });
        if (result.isErr()) return result;
        deps.changed(projectId, [id]);
        if (queueChanged.length) {
          if (deps.mergeChanged) deps.mergeChanged(queueChanged);
          else deps.conversationChanged(queueChanged);
        }
        await withdrawEndedNotifications(id, result.value.stageChangedAt, deps);
        return result;
      });
    },
    stage === "done"
      ? "AI が作業中です。止めて完了にするか、やめてください"
      : "AI が作業中です。止めて取り下げるか、やめてください",
  );
}
