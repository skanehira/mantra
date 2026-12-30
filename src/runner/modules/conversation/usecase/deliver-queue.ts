import { prepareAcceptance } from "../../../../shared/conversation/run-options";
import { err, ok, type Result } from "neverthrow";
import { callerInputAcceptance, type ConversationRuntime } from "./runtime";
import {
  activeStates,
  conflict,
  type DeliveryError,
} from "../../../../shared/conversation/operation";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export function deliverQueue(
  this: ConversationRuntime,
  id: string,
  callerCancelled?: () => boolean,
  options: { fromPreparation?: boolean } = {},
): Promise<Result<{ seq: number }, DeliveryError>> {
  const deliverPending = async () => {
    const conversation = this.store.get(id);
    if (
      !conversation ||
      this.closing ||
      activeStates.includes(conversation.runState) ||
      !this.store.queue(id).length
    )
      return err(conflict());
    const preparation = this.store.preparation(id);
    if (preparation !== null && preparation.state !== "ready")
      return err(conflict(worktreePreparationBlockedMessage(preparation.state, "use")));
    if (
      options.fromPreparation &&
      (conversation.ended || this.releases.has(id) || preparation?.state !== "ready")
    )
      return err(conflict());
    const input = { text: "", images: [], origin: "queued" as const };
    const allowed = await this.runOptions.allowDelivery(conversation, input);
    if (allowed.isErr()) return err(allowed.error);
    const current = this.store.get(id);
    if (!current || this.closing || activeStates.includes(current.runState)) return err(conflict());
    const prepared = await this.runOptions.prepareDelivery(
      current,
      input,
      "message",
      callerCancelled,
    );
    if (prepared.isErr()) return err(prepared.error);
    const { input: instruction, committed, rejected, release, prefix, suffix } = prepared.value;
    try {
      const accepted = callerInputAcceptance(callerCancelled);
      const result = await this.deliver(
        id,
        instruction,
        prepareAcceptance(prepared.value, accepted),
        { prefix, suffix, checkStage: "owner" },
      );
      if (result.isOk()) committed?.();
      else rejected?.();
      return result.andThen((sent) =>
        sent.result === "delivered" ? ok({ seq: sent.seq }) : err(conflict()),
      );
    } finally {
      release?.();
    }
  };
  return this.serial(id, deliverPending, callerCancelled);
}
