import type { ConversationMessage } from "../../../../shared/conversation/api";
import type { ConversationDependencies } from "../domain/ports";
import { isEndedStage } from "../../../../shared/activity/stage";

function endedTarget(id: string, deps: ConversationDependencies): string | null {
  const conversation = deps.repository.conversation(id);
  if (!conversation) return null;
  const targetId = conversation.kind === "thread" ? conversation.parentConversationId : id;
  if (!targetId) return null;
  const stage = deps.repository.currentStage(targetId);
  return stage !== null && isEndedStage(stage) ? targetId : null;
}
export function prepareMessageAcceptance(
  id: string,
  input: Pick<ConversationMessage, "text" | "images" | "preserveDraft">,
  deps: ConversationDependencies,
): (duplicate: boolean) => void {
  const previous = input.preserveDraft ? null : deps.repository.draft(id);
  const retryTarget = endedTarget(id, deps);
  return (duplicate) => {
    if (duplicate) return;
    const cleared = deps.repository.transaction(() => {
      const current = deps.repository.draft(id);
      if (
        (!input.text && !input.images.length) ||
        !previous ||
        !current ||
        previous.updatedAt !== current.updatedAt ||
        previous.updatedBy !== current.updatedBy ||
        previous.text !== current.text ||
        JSON.stringify(previous.images) !== JSON.stringify(current.images)
      )
        return false;
      deps.repository.writeDraft(id, {
        text: "",
        images: [],
        updatedAt: Math.max(deps.now(), current.updatedAt),
        updatedBy: current.updatedBy,
      });
      return true;
    });
    if (cleared) deps.changed(id, ["draft"]);
    if (retryTarget) deps.scheduleRetry?.(retryTarget);
  };
}
