import type { RestoreRequest, RestoreStatus } from "../../../../shared/settings/restore-schema";

type RestoreFiles = {
  lockWorker(): Promise<{ release(): void } | null>;
  readRequest(): RestoreRequest | undefined;
  clearRequest(request: RestoreRequest): void;
  recordResult(result: RestoreStatus): void;
  replace(request: RestoreRequest, result: RestoreStatus): Promise<void>;
  recordDatabaseResult(value: RestoreStatus): Promise<void>;
};

type RestoreDependencies = {
  files: RestoreFiles;
  now(): number;
  warning?: (kind: "receipt" | "database", error: unknown) => void;
};

export async function runRestore(
  deps: RestoreDependencies,
): Promise<RestoreStatus | { status: "idle" }> {
  const lock = await deps.files.lockWorker();
  if (!lock) throw new Error("復元の処理を確保できませんでした。");
  try {
    const request = deps.files.readRequest();
    if (!request) return { status: "idle" };
    return await restoreRequest(request, deps);
  } finally {
    lock.release();
  }
}

async function restoreRequest(
  request: RestoreRequest,
  deps: RestoreDependencies,
): Promise<RestoreStatus> {
  const { files } = deps;
  const timestamp = () => Math.max(deps.now(), request.requestedAt);
  const result: RestoreStatus = {
    backupId: request.backupId,
    at: timestamp(),
    status: "done",
    message: null,
    ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
  };
  try {
    await files.replace(request, { ...result });
  } catch (error) {
    result.status = "failed";
    result.message = error instanceof Error ? error.message : String(error);
  }
  result.at = timestamp();
  try {
    await files.recordDatabaseResult(result);
  } catch (error) {
    deps.warning?.("database", error);
  }
  try {
    files.recordResult(result);
  } catch (error) {
    deps.warning?.("receipt", error);
  }
  files.clearRequest(request);
  return result;
}
