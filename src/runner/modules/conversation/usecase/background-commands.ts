import { err, ok, type Result } from "neverthrow";
import type { ConversationEvent } from "../../../../shared/events";
import { collectCommands } from "../../../../shared/conversation/commands";
import type { BackgroundCommandOutput } from "../domain/agent-port";
import type { ConversationRuntime, OperationError } from "./runtime";

type CommandEndStatus = "completed" | "failed" | "stopped";

export function commandEndedEvents(
  entries: readonly { taskId: string; status: CommandEndStatus }[],
): ConversationEvent[] {
  return entries.map(({ taskId, status }) => ({
    type: "background_command_ended" as const,
    payload: { task_id: taskId, status },
    sdkUuid: `command_ended:${taskId}`,
  }));
}

export function stopBackgroundCommand(
  runtime: ConversationRuntime,
  id: string,
  taskId: string,
  callerCancelled?: () => boolean,
): Promise<Result<{ stopped: true }, OperationError>> {
  return runtime.serial(
    id,
    async () => {
      const conversation = runtime.store.get(id);
      if (!conversation)
        return err<{ stopped: true }, OperationError>({
          code: "not_found",
          message: "会話が見つかりません。",
        });
      const command = collectCommands(runtime.store.events(id)).find(
        (entry) => entry.id === taskId,
      );
      if (!command)
        return err<{ stopped: true }, OperationError>({
          code: "not_found",
          message: "止めるコマンドが見つかりません",
        });
      if (
        command.status === "completed" ||
        command.status === "failed" ||
        command.status === "unknown"
      )
        return err<{ stopped: true }, OperationError>({
          code: "conflict",
          message: "このコマンドはもう終わっています",
        });
      if (command.status === "stopped")
        return err<{ stopped: true }, OperationError>({
          code: "conflict",
          message: "このコマンドはもう止まっています",
        });
      const execution = runtime.executions.get(id);
      if (!execution)
        return err<{ stopped: true }, OperationError>({
          code: "conflict",
          message: "止められるコマンドがありません",
        });
      if (!execution.session.stopBackgroundTask)
        return err<{ stopped: true }, OperationError>({
          code: "internal",
          message: "コマンドを止められませんでした",
        });
      const stopped = await execution.session.stopBackgroundTask(taskId);
      if (stopped.isErr())
        return err<{ stopped: true }, OperationError>({
          code: "internal",
          message: "コマンドを止められませんでした",
        });
      runtime.record(id, commandEndedEvents([{ taskId, status: "stopped" }]), () =>
        runtime.markBackgroundTaskStopped(id, taskId),
      );
      return ok({ stopped: true as const });
    },
    callerCancelled,
  );
}

export function backgroundCommandOutput(
  runtime: ConversationRuntime,
  id: string,
  taskId: string,
): Promise<Result<BackgroundCommandOutput, OperationError>> {
  const conversation = runtime.store.get(id);
  if (!conversation)
    return Promise.resolve(err({ code: "not_found", message: "会話が見つかりません。" }));
  const command = collectCommands(runtime.store.events(id)).find((entry) => entry.id === taskId);
  if (!command)
    return Promise.resolve(err({ code: "not_found", message: "コマンドの出力を読めません" }));
  const execution = runtime.executions.get(id);
  if (!execution)
    return Promise.resolve(err({ code: "not_found", message: "コマンドの出力を読めません" }));
  if (!execution.session.taskOutput)
    return Promise.resolve(
      err({ code: "internal", message: "コマンドの出力を読み取れませんでした" }),
    );
  return execution.session
    .taskOutput(taskId)
    .then((result) =>
      result.isOk()
        ? ok(result.value)
        : err({ code: "internal", message: "コマンドの出力を読み取れませんでした" }),
    );
}
