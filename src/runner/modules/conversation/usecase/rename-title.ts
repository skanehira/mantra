import { err, ok } from "neverthrow";
import { validateTitle } from "../../../../shared/conversation/title";
import type { ConversationRuntime } from "./runtime";
import { type OperationError } from "../../../../shared/conversation/operation";

export function renameTitle(
  this: ConversationRuntime,
  id: string,
  input: string,
  cancelled?: () => boolean,
) {
  return this.serial(
    id,
    async () => {
      const checked = validateTitle(input);
      if (!checked.ok)
        return err<{ title: string }, OperationError>({
          code: "invalid_input",
          message: checked.message,
        });
      const conversation = this.store.get(id);
      if (!conversation) return err({ code: "not_found", message: "会話が見つかりません。" });
      if (conversation.title === checked.title) return ok({ title: checked.title });
      this.store.renameTitle(id, checked.title, this.options.clock.now());
      this.partsChanged(id, ["title"]);
      if (conversation.kind === "thread" && conversation.parentConversationId)
        this.partsChanged(conversation.parentConversationId, ["threads"]);
      for (const partner of this.store.relatedConversationIds(id)) this.partsChanged(partner, []);
      return ok({ title: checked.title });
    },
    cancelled,
    { allowedDuringUpdate: true },
  );
}
