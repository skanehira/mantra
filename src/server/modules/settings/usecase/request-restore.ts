import { err, ok } from "neverthrow";
import type { RestoreRequest } from "../../../../shared/settings/restore-schema";
import type { RestoreSupervisor } from "../domain/ports";

type RestoreLock = { release(): void };

export type RestoreRequestDependencies = {
  lockWorker(timeoutMs?: number): Promise<RestoreLock | null>;
  backupExists(id: string): boolean;
  hasRequest(): boolean;
  createRequest(request: RestoreRequest): boolean;
  clearRequest(request: RestoreRequest): void;
  supervisor: RestoreSupervisor;
  now(): number;
  id(): string;
};

const inProgress = {
  code: "conflict" as const,
  message: "復元が進行中です。再起動を待ってください。",
};

export const outsideProd = {
  code: "conflict" as const,
  message: "復元は vp run prod で起動したときだけできます。",
};

export const restoreDuringUpdate = {
  code: "conflict" as const,
  message: "更新中です。終わってから、もう一度操作してください。",
};

export async function requestRestore(backupId: string, deps: RestoreRequestDependencies) {
  const lock = await deps.lockWorker(0);
  if (!lock) return err(inProgress);
  try {
    if (deps.hasRequest()) return err(inProgress);
    if (!deps.backupExists(backupId))
      return err({
        code: "not_found" as const,
        message: "バックアップが見つかりません。設定を読み直してください。",
      });
    const request = { backupId, requestedAt: deps.now(), requestId: deps.id() };
    if (!deps.createRequest(request)) return err(inProgress);
    const response = await deps.supervisor.request();
    if (response === "denied") {
      deps.clearRequest(request);
      return err(restoreDuringUpdate);
    }
    if (response !== "accepted") {
      deps.clearRequest(request);
      return err(outsideProd);
    }
    return ok({ restarting: true as const, requestId: request.requestId });
  } finally {
    lock.release();
  }
}
