import { err, type Result } from "neverthrow";
import { type ConversationRuntime } from "./runtime";
import { conflict, type DeliveryError } from "../../../../shared/conversation/operation";
import { agentFirstThreadMessage } from "../../../../shared/conversation/agent-switch";
import { withConversationAdmission } from "../../../../shared/conversation/operation";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export function fork(
  this: ConversationRuntime,
  id: string,
  input: { title: string; kind: "thread" },
  callerCancelled = () => false,
): Promise<Result<{ conversationId: string }, DeliveryError>> {
  return withConversationAdmission(this, id, "thread", callerCancelled, async (admitted) => {
    const preparation = this.store.preparation(id);
    if (preparation !== null && preparation.state !== "ready")
      return err(conflict(worktreePreparationBlockedMessage(preparation.state, "use")));
    const revision = this.store.handoffBoundary(id)?.seq ?? 0;
    if (revision > 0 && !this.store.hasAgentTurn(id, revision))
      return err(conflict(agentFirstThreadMessage));
    if (admitted.sessionId === null) return err(conflict());
    await this.restoreWorktree(id);
    const gated = this.updateGateConflict();
    if (gated) return err(gated);
    const snapshot = this.store.readTimelineSnapshot((reader) => {
      const parent = reader.get(id) ?? admitted;
      if (parent.sessionId === null) return null;
      return { parent, sessionId: parent.sessionId, inheritedTimeline: reader.timelinePlan(id) };
    });
    if (snapshot === null) return err(conflict());
    const { parent, sessionId, inheritedTimeline } = snapshot;
    const forked = await this.options.agent.fork(sessionId, {
      dir: parent.cwd,
      agent: parent.agent,
      apiProvider: parent.apiProvider,
      ...(parent.codexImportTools && { codexImportTools: true }),
    });
    if (forked.isErr()) return err({ code: "internal", message: forked.error.message });
    return this.start({
      ...input,
      projectId: parent.projectId,
      cwd: parent.cwd,
      worktreeId: parent.worktreeId,
      removedWorktreeId: parent.removedWorktreeId ?? null,
      parentConversationId: id,
      sessionId: forked.value.sessionId,
      codexImportTools: parent.codexImportTools,
      inheritedTimeline,
      callerCancelled,
    });
  });
}
