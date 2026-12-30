import { err, ok, type Result } from "neverthrow";
import { improvementErrors } from "../../../../shared/api/improvements";
import type { UpdateGateConflict } from "../../../../shared/settings/update-gate";
import type { createImprovementItems, ImprovementOperationError } from "./improvement-items";

export type ImprovementActionError = ImprovementOperationError | UpdateGateConflict;

export function createImprovementActions(deps: {
  items: Pick<ReturnType<typeof createImprovementItems>, "adopt" | "reject">;
  enabled: () => boolean;
  manual: (pickLimit?: number) => boolean;
  retry: () => "started" | "running" | "empty";
  hasPending: () => boolean;
  updateGateConflict: () => UpdateGateConflict | null;
  enterPendingWork: () => () => void;
}) {
  const withWork = async <T>(run: () => T | Promise<T>): Promise<T> => {
    const leave = deps.enterPendingWork();
    try {
      return await run();
    } finally {
      leave();
    }
  };
  return {
    adopt(
      improvementId: string,
      adopted: boolean,
    ): Promise<Result<{ state: "adopted" | "open" }, ImprovementActionError>> {
      return withWork(() => deps.items.adopt(improvementId, adopted));
    },
    reject(
      improvementId: string,
      reason: string,
    ): Promise<Result<{ state: "rejected" }, ImprovementActionError>> {
      return withWork(() => deps.items.reject(improvementId, reason));
    },
    startRound(pickLimit?: number): Promise<Result<{ started: true }, ImprovementActionError>> {
      return withWork(() => {
        const gated = deps.updateGateConflict();
        if (gated) return err(gated);
        if (deps.hasPending()) return err(improvementErrors.pending);
        if (!deps.enabled() && pickLimit === undefined) return err(improvementErrors.disabled);
        if (!deps.manual(pickLimit)) return err(improvementErrors.roundRunning);
        return ok({ started: true as const });
      });
    },
    retryRound(): Promise<Result<{ started: true }, ImprovementActionError>> {
      return withWork(() => {
        const gated = deps.updateGateConflict();
        if (gated) return err(gated);
        if (deps.hasPending()) return err(improvementErrors.pending);
        const outcome = deps.retry();
        if (outcome === "started") return ok({ started: true as const });
        return err(
          outcome === "empty" ? improvementErrors.retryNothing : improvementErrors.roundRunning,
        );
      });
    },
  };
}
