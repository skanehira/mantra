import { err, ok, Result } from "neverthrow";
import { isProjectStopTarget } from "../../../../shared/project/stop-targets";
import type { ProjectStopPort } from "../domain/conversation-port";
import { activeStates, type OperationError } from "../../../../shared/conversation/operation";

const unavailable: OperationError = {
  code: "runner_unavailable",
  message: "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
};

export async function stopProject(
  port: ProjectStopPort,
  projectId: string,
  callerCancelled: () => boolean,
): Promise<Result<{ stoppedConversationIds: string[] }, OperationError>> {
  if (callerCancelled()) return err(unavailable);
  const targetIds = port.store
    .list()
    .filter(
      (conversation) => conversation.projectId === projectId && isProjectStopTarget(conversation),
    )
    .map(({ id }) => id)
    .sort();
  const stopped = await Promise.all(
    targetIds.map((id) =>
      port.serial(
        id,
        async () => {
          if (callerCancelled() || port.closing) return err(unavailable);
          const current = port.store.get(id);
          if (!current || !isProjectStopTarget(current)) return ok(null);
          if (activeStates.includes(current.runState) || port.turnRunning(id))
            await port.interrupt(id, "user");
          const remaining = port.store.get(id);
          if (!remaining) return ok(null);
          if (remaining.runState !== "stopped" || remaining.stopReason !== "user") {
            const recorded = port.record(id, [{ type: "stopped", payload: { reason: "user" } }]);
            if (recorded.length === 0) return ok(null);
          }
          port.timers.cancel(id);
          return ok(id);
        },
        undefined,
        { allowedDuringUpdate: true },
      ),
    ),
  );
  if (callerCancelled() || port.closing) return err(unavailable);
  return Result.combine(stopped).map((ids) => ({
    stoppedConversationIds: ids.filter((id) => id !== null),
  }));
}
