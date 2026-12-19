import type { ConversationRuntime } from "./runtime";
import { commandEndedEvents } from "./background-commands";
export function recover(runtime: ConversationRuntime): void {
  runtime.store.clearReleaseReservations();
  runtime.store.recoverAccepted();
  for (const c of runtime.store.list()) {
    if (
      ["working", "waiting_answer", "waiting_permission"].includes(c.runState) ||
      (c.runState === "idle" && c.backgroundTasks > 0)
    )
      runtime.record(c.id, [
        {
          type: "stopped",
          payload: {
            reason: "restarted",
            previous_run_state: c.runState,
            ...(c.backgroundTasks > 0 ? { background_tasks: c.backgroundTasks } : {}),
          },
        },
      ]);
    const tasks = runtime.store
      .backgroundCommandsWithoutEnd(c.id)
      .map((taskId) => ({ taskId, status: "stopped" as const }));
    if (tasks.length) runtime.record(c.id, commandEndedEvents(tasks));
    runtime.forgetBackgroundTasks(c.id);
    if (c.runState === "usage_limited") {
      const parent = c.parentConversationId ? runtime.store.get(c.parentConversationId) : null;
      if (parent?.closedAt == null) runtime.scheduleUsageResume(c.id);
    }
  }
}
