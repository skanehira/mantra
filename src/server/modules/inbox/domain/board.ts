import { conversationStageLabels, type StageCategory } from "../../../../shared/activity/stage";
import type { CardSign, ColumnName, RowPlacement } from "../../../../shared/inbox/schema";

export type CardPlacement = { column: ColumnName; sign: CardSign };
export type ConversationPlacement = { category: StageCategory; closed: boolean };

const conversationColumns: Record<StageCategory, ColumnName> = {
  reply: "reply",
  design: "design",
  implement: "implement",
  pr: "pr",
  done: "done",
};

export function boardPlacement(
  placement: RowPlacement | null,
  conversation: ConversationPlacement,
): CardPlacement | null {
  if (conversation.closed) {
    if (
      conversation.category === "pr" ||
      conversation.category === "implement" ||
      conversation.category === "done"
    )
      return { column: "done", sign: "done" };
    return null;
  }
  if (placement === null) return { column: "done", sign: "done" };
  if (placement.section === "decision" || placement.section === "instruction")
    return { column: "urgent", sign: placement.section };
  if (placement.reason === "pr_waiting") return { column: "pr", sign: "waiting" };
  return { column: conversationColumns[conversation.category], sign: "working" };
}

export function urgentStage(stage: keyof typeof conversationStageLabels): string {
  return conversationStageLabels[stage];
}
