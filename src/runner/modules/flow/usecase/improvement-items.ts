import { err, ok, type Result } from "neverthrow";
import { improvementErrors } from "../../../../shared/api/improvements";
import type {
  ImprovementRepository,
  ImprovementRow,
  ImprovementItemRow,
} from "../domain/improvements";

export type ImprovementOperationError = {
  code: "not_found" | "conflict";
  message: string;
};

export function improvementStateOf(
  items: readonly Pick<ImprovementItemRow, "state">[],
): ImprovementRow["state"] {
  if (items.length > 0 && items.every((item) => item.state === "applied")) return "applied";
  if (items.length > 0 && items.every((item) => item.state === "rejected")) return "rejected";
  if (items.some((item) => item.state === "applying")) return "applying";
  return "open";
}

export function recomputeImprovement(
  repo: ImprovementRepository,
  improvementId: string,
  now: number,
) {
  const state = improvementStateOf(repo.items(improvementId));
  repo.update(improvementId, { state, updatedAt: now });
  if (state === "rejected") repo.dismissLessons(repo.lessonIds(improvementId), now);
  return state;
}

export function operableItem(
  repo: ImprovementRepository,
  itemId: string,
): Result<{ item: ImprovementItemRow; improvement: ImprovementRow }, ImprovementOperationError> {
  const item = repo.getItem(itemId);
  if (!item) return err(improvementErrors.itemNotFound);
  const improvement = repo.get(item.improvementId);
  if (!improvement) return err(improvementErrors.notFound);
  if (item.replyingSince !== null) return err(improvementErrors.replying);
  if (item.state === "applying") return err(improvementErrors.applying);
  if (item.state !== "open" && item.state !== "adopted")
    return err(improvementErrors.itemUnavailable);
  return ok({ item, improvement });
}

export function createImprovementItems(deps: {
  repo: ImprovementRepository;
  now: () => number;
  changed: (id: string) => void;
}) {
  const { repo } = deps;
  return {
    adopt(
      itemId: string,
      adopted: boolean,
    ): Result<{ state: "adopted" | "open" }, ImprovementOperationError> {
      const checked = operableItem(repo, itemId);
      if (checked.isErr()) return err(checked.error);
      const { item } = checked.value;
      const state = adopted ? "adopted" : "open";
      const at = deps.now();
      repo.transaction(() => {
        repo.updateItem(item.id, {
          state,
          conflictResolved: false,
          updatedAt: at,
        });
        if (state !== item.state)
          repo.addEvent({
            improvementId: item.improvementId,
            at,
            kind: adopted ? "item_adopted" : "item_unadopted",
            path: item.path,
          });
        recomputeImprovement(repo, item.improvementId, at);
      });
      deps.changed(item.improvementId);
      return ok({ state });
    },
    reject(
      itemId: string,
      reason: string,
    ): Result<{ state: "rejected" }, ImprovementOperationError> {
      const checked = operableItem(repo, itemId);
      if (checked.isErr()) return err(checked.error);
      const { item } = checked.value;
      const at = deps.now();
      repo.transaction(() => {
        repo.updateItem(item.id, {
          state: "rejected",
          rejectReason: reason,
          conflictResolved: false,
          updatedAt: at,
        });
        repo.addEvent({
          improvementId: item.improvementId,
          at,
          kind: "item_rejected",
          path: item.path,
          detail: reason,
        });
        recomputeImprovement(repo, item.improvementId, at);
      });
      deps.changed(item.improvementId);
      return ok({ state: "rejected" });
    },
  };
}
