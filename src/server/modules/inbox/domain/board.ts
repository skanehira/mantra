import { conversationStageLabels, type StageCategory } from "../../../../shared/activity/stage";
import type { CardSign, ColumnName, RowPlacement } from "../../../../shared/inbox/schema";
import type { MergeStatus } from "../../../../shared/conversation/merge-status";
import type { PrMergeStatus } from "../../../../shared/conversation/pr-merge-status";

export type CardPlacement = { column: ColumnName; sign: CardSign };
export type ConversationPlacement = {
  category: StageCategory;
  closed: boolean;
  merge?: MergeStatus | null;
  prMerge?: PrMergeStatus | null;
};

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
  if (conversation.merge?.state === "merging") return { column: "merge", sign: "working" };
  if (conversation.merge?.state === "queued") return { column: "merge", sign: "waiting" };
  if (placement === null) {
    if (conversation.category === "done") return { column: "done", sign: "done" };
    if (conversation.prMerge?.state === "creating") return { column: "merge", sign: "waiting" };
    return { column: conversationColumns[conversation.category], sign: "waiting" };
  }
  if (placement.section === "decision" || placement.section === "instruction")
    return { column: "urgent", sign: placement.section };
  if (placement.reason === "pr_waiting") return { column: "pr", sign: "waiting" };
  return { column: conversationColumns[conversation.category], sign: "working" };
}

export function urgentStage(stage: keyof typeof conversationStageLabels): string {
  return conversationStageLabels[stage];
}
