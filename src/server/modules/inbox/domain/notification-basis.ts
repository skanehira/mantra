import { decideConversationStage, objectOf } from "../../../../shared/activity/stage";
import type { InboxRow } from "../../../../shared/inbox/schema";
import { farthestPullRequest } from "../../../../shared/pull-request/pr-stage";
import { conversationFacts } from "./conversation";
import type { InboxConversation } from "./ports";
import { conversationSection } from "./section";
import { isWaiting } from "./notification";

function prStageBasis(conversation: InboxConversation, reason: InboxRow["reason"]) {
  const farthest = farthestPullRequest(conversation.pullRequests);
  const headCommit =
    farthest === null
      ? null
      : (conversation.pullRequests.find((pr) => pr.number === farthest.number)?.headCommit ?? null);
  return {
    at: conversation.lastActivityAt ?? 0,
    marker: JSON.stringify([
      rowReason(reason),
      conversation.id,
      farthest?.number ?? null,
      farthest?.stage ?? null,
      headCommit,
    ]),
  };
}

function isPrStage(conversation: InboxConversation): boolean {
  const stage = decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      closedAt: conversation.closedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
  }).stage;
  return stage === "pr" || stage === "merged";
}

function conversationBasis(conversation: InboxConversation, reason: InboxRow["reason"]) {
  if (isPrStage(conversation) && (reason === "turn_ended" || reason === "stopped_by_user"))
    return prStageBasis(conversation, reason);
  const event = conversation.events.findLast((item) => {
    switch (reason) {
      case "question":
        return item.type === (conversation.runState === "waiting_answer" ? "question" : "turn_end");
      case "permission":
        return item.type === "permission_request";
      case "turn_ended":
        return item.type === "turn_end";
      case "usage_limited":
      case "usage_limit":
        return item.type === "stopped" && objectOf(item.payload).reason === "usage_limit";
      case "restarted":
        return item.type === "stopped" && objectOf(item.payload).reason === "restarted";
      case "failed":
        return (
          item.type === "error" ||
          (item.type === "stopped" &&
            !["user", "restarted", "usage_limit"].includes(String(objectOf(item.payload).reason)))
        );
      default:
        return false;
    }
  });
  const at = event?.createdAt ?? conversation.lastActivityAt ?? 0;
  return {
    at,
    marker: JSON.stringify([rowReason(reason), conversation.id, event?.seq ?? null, at]),
  };
}

function rowReason(reason: InboxRow["reason"]): InboxRow["reason"] {
  return reason === "usage_limit" ? "usage_limited" : reason;
}

export function mergeApprovalMarkerKey(conversationId: string): string {
  return `merge_approval:${conversationId}`;
}

export function mergeApprovalBasis(conversation: InboxConversation) {
  return {
    key: mergeApprovalMarkerKey(conversation.id),
    marker: JSON.stringify([
      "merge_approval",
      conversation.id,
      conversation.stageChangedAt ?? conversation.lastActivityAt ?? 0,
    ]),
  };
}

export function notificationBasis(row: InboxRow, conversation: InboxConversation) {
  if (row.reason === "thread") {
    const own = conversationSection(conversationFacts(conversation), false);
    if (!own || !isWaiting(own.section)) return null;
    return conversationBasis(conversation, own.reason);
  }
  if (!isWaiting(row.section)) return null;
  return conversationBasis(conversation, row.reason);
}
