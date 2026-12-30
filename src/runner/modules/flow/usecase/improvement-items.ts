import { err, ok, type Result } from "neverthrow";
import { improvementErrors } from "../../../../shared/api/improvements";
import type { ImprovementGitHub } from "../domain/improvement-github-port";
import type { ImprovementRepository, ImprovementRow } from "../domain/improvements";
import { criteriaBranch } from "./improvement-landed";

export type ImprovementOperationError = {
  code: "not_found" | "conflict";
  message: string;
};

export function operableImprovement(
  repo: ImprovementRepository,
  improvementId: string,
  rebasing: ReadonlySet<string>,
  migrating: (repositoryPath: string | null) => boolean,
  allowMigrating = false,
): Result<ImprovementRow, ImprovementOperationError> {
  const improvement = repo.get(improvementId);
  if (!improvement) return err(improvementErrors.notFound);
  if (rebasing.has(improvementId)) return err(improvementErrors.rebasing);
  if (!allowMigrating && migrating(improvement.repositoryPath))
    return err(improvementErrors.migrating);
  if (improvement.state === "applying") return err(improvementErrors.applying);
  if (improvement.state !== "open" && improvement.state !== "adopted")
    return err(improvementErrors.itemUnavailable);
  if (repo.items(improvementId).some((item) => item.replyingSince !== null))
    return err(improvementErrors.replying);
  return ok(improvement);
}

export function createImprovementItems(deps: {
  repo: ImprovementRepository;
  github?: ImprovementGitHub;
  rebasing: ReadonlySet<string>;
  migrating: (repositoryPath: string | null) => boolean;
  now: () => number;
  changed: (id: string) => void;
}) {
  const { repo } = deps;
  return {
    adopt(
      improvementId: string,
      adopted: boolean,
    ): Result<{ state: "adopted" | "open" }, ImprovementOperationError> {
      const checked = operableImprovement(repo, improvementId, deps.rebasing, deps.migrating);
      if (checked.isErr()) return err(checked.error);
      const improvement = checked.value;
      const state = adopted ? "adopted" : "open";
      const at = deps.now();
      repo.transaction(() => {
        repo.update(improvement.id, { state, updatedAt: at });
        if (adopted)
          for (const item of repo.items(improvement.id))
            if (item.conflictResolved)
              repo.updateItem(item.id, { conflictResolved: false, updatedAt: at });
        if (state !== improvement.state)
          repo.addEvent({
            improvementId: improvement.id,
            at,
            kind: adopted ? "adopted" : "unadopted",
          });
      });
      deps.changed(improvement.id);
      return ok({ state });
    },
    async reject(
      improvementId: string,
      reason: string,
    ): Promise<Result<{ state: "rejected" }, ImprovementOperationError>> {
      const checked = operableImprovement(repo, improvementId, deps.rebasing, deps.migrating, true);
      if (checked.isErr()) return err(checked.error);
      const improvement = checked.value;
      const at = deps.now();
      repo.transaction(() => {
        repo.update(improvement.id, {
          state: "rejected",
          rejectReason: reason,
          updatedAt: at,
        });
        for (const item of repo.items(improvement.id))
          if (item.conflictResolved)
            repo.updateItem(item.id, { conflictResolved: false, updatedAt: at });
        repo.dismissLessons(repo.lessonIds(improvement.id), at);
        repo.addEvent({
          improvementId: improvement.id,
          at,
          kind: "rejected",
          detail: reason,
        });
      });
      deps.changed(improvement.id);
      if (improvement.source === "criteria" && deps.github && improvement.repositoryPath) {
        const branch = criteriaBranch(improvement.id);
        const opened = await deps.github.openPullRequest(improvement.repositoryPath, branch);
        if (opened.isOk() && opened.value)
          await deps.github.closePullRequest(improvement.repositoryPath, opened.value);
      }
      return ok({ state: "rejected" });
    },
  };
}
