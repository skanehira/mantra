import { err, ok, type Result } from "neverthrow";
import { projectOrderInvalidMessage } from "../../../../shared/api/project";
import { applyProjectOrder, applyProjectRowOrder } from "../domain/project-order";
import type { ProjectDependencies, ProjectError } from "../domain/project-settings";

export async function reorderProjects(
  projectIds: readonly string[],
  deps: ProjectDependencies,
): Promise<Result<{ projectIds: string[] }, ProjectError>> {
  const result = deps.transaction(
    (): Result<{ projectIds: string[]; changed: boolean }, ProjectError> => {
      const rows = deps.repository.orderRows();
      const current = rows.filter((row) => !row.removed).map((row) => row.id);
      const applied = applyProjectOrder(current, projectIds);
      if (applied.isErr())
        return err({ code: "invalid_input", message: projectOrderInvalidMessage });
      const order = applied.value;
      if (projectIds.length === 0) return ok({ projectIds: order, changed: false });
      const ordered = applyProjectRowOrder(rows, order);
      deps.repository.saveSortOrders(
        ordered.map((row, index) => ({ id: row.id, sortOrder: index + 1 })),
      );
      return ok({ projectIds: order, changed: true });
    },
  );
  if (result.isErr()) return err(result.error);
  if (result.value.changed) await deps.projectOrderChanged(result.value.projectIds);
  return ok({ projectIds: result.value.projectIds });
}
