import { err, ok, type Result } from "neverthrow";
import type { ConversationEvent } from "../../../../shared/events";
import { collectCommands } from "../../../../shared/conversation/commands";
import type { BackgroundCommandOutput } from "../../../../shared/agent-port";
import type { ConversationRuntime } from "./runtime";
import { type OperationError } from "../../../../shared/conversation/operation";

type CommandEndStatus = "completed" | "failed" | "stopped";

export const commandStoppedText = "バックグラウンドのコマンドを止めました。";

function queueCommandStopped(runtime: ConversationRuntime, id: string): boolean {
  let queued = false;
  runtime.store.transaction(() => {
    const current = runtime.store.get(id);
    if (!current || current.ended || current.runState !== "working") return;
    const last = runtime.store.queue(id).at(-1)?.position ?? 0;
    runtime.store.enqueue({
      id: runtime.options.id(),
      conversationId: id,
      text: commandStoppedText,
      images: [],
      position: last + 1,
      clientId: null,
      createdAt: runtime.options.clock.now(),
      origin: "command_stopped",
    });
    queued = true;
  });
  return queued;
}

export async function notifyCommandStopped(
  runtime: ConversationRuntime,
  id: string,
): Promise<void> {
  const conversation = runtime.store.get(id);
  if (!conversation || conversation.ended) return;
  const deps = runtime.options.commandStopped;
  const stage = deps?.decidedStage(id) ?? "reply";
  if (
    stage === "done" ||
    stage === "design_completed" ||
    stage === "withdrawn" ||
    stage === "pending"
  )
    return;
  if (conversation.runState === "working") {
    if (queueCommandStopped(runtime, id)) return;
  }
  const current = runtime.store.get(id);
  if (!current || current.ended || current.runState !== "idle") return;
  if (deps?.pendingQuestion(id)) return;
  const sent = await runtime.sendApplicationMessage(id, {
    text: commandStoppedText,
    origin: "command_stopped",
  });
  if (sent.isErr())
    runtime.options.log(
      { conversationId: id },
      "コマンドを止めた知らせを会話に送れませんでした。",
      sent.error.message,
    );
}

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
      try {
        await notifyCommandStopped(runtime, id);
      } catch (error) {
        runtime.options.log(
          { conversationId: id },
          "コマンドを止めた知らせを会話に送れませんでした。",
          error,
        );
      }
      return ok({ stopped: true as const });
    },
    callerCancelled,
    { allowedDuringUpdate: true },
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
