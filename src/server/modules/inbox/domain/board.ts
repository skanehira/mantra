import { conversationStageLabels, type StageCategory } from "../../../../shared/activity/stage";
import type { CardSign, ColumnName, RowPlacement } from "../../../../shared/inbox/schema";

export type CardPlacement = { column: ColumnName; sign: CardSign };
export type ConversationPlacement = { category: StageCategory; closed: boolean; merging?: boolean };

const conversationColumns: Record<StageCategory, ColumnName> = {
  reply: "reply",
  design: "design",
  implement: "implement",
  merge: "merge",
  pr: "pr",
  pending: "pending",
  done: "done",
};

export function boardPlacement(
  placement: RowPlacement | null,
  conversation: ConversationPlacement,
): CardPlacement | null {
  if (conversation.closed) return { column: "done", sign: "done" };
  if (conversation.merging) return { column: "merge", sign: "working" };
  if (placement === null)
    return conversation.category === "done"
      ? { column: "done", sign: "done" }
      : { column: conversationColumns[conversation.category], sign: "waiting" };
  if (placement.section === "decision" || placement.section === "instruction")
    return { column: "urgent", sign: placement.section };
  if (placement.reason === "pr_waiting") return { column: "pr", sign: "waiting" };
  return { column: conversationColumns[conversation.category], sign: "working" };
}

export function urgentStage(stage: keyof typeof conversationStageLabels): string {
  return conversationStageLabels[stage];
}
