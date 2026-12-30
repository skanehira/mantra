import type { RowPlacement } from "../../../../shared/inbox/schema";
import { decideConversationStage } from "../../../../shared/activity/stage";
import { farthestPullRequest } from "../../../../shared/pull-request/pr-stage";
import type { PrMergeStatus } from "../../../../shared/conversation/pr-merge-status";
import type { InboxConversation } from "./ports";
import type { ProjectRelations } from "./project-relations";
import { childThreads, closedConversation, conversationFacts } from "./conversation";
import { conversationSection, refineSectionWithPullRequest, threadNeedsDecision } from "./section";

export type PlacementState = {
  attention: InboxConversation | undefined;
  decided: ReturnType<typeof decideConversationStage>;
  prMerge: PrMergeStatus | null;
  closed: boolean;
  placement: RowPlacement | null;
};

function farthestStage(c: InboxConversation) {
  const farthestPr = farthestPullRequest(c.pullRequests);
  return farthestPr === null || farthestPr.stage === "excluded" ? null : farthestPr.stage;
}

export function placementState(
  relations: ProjectRelations,
  conversation: InboxConversation,
): PlacementState {
  const threads = childThreads(conversation, relations);
  const attention = threads.find((t) => threadNeedsDecision(conversationFacts(t)));
  const decided = decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
  });
  const prMerge = conversation.prMerge ?? null;
  const closed = closedConversation(conversation);
  const basePlacement = closed
    ? null
    : conversationSection(
        { ...conversationFacts(conversation), ended: false },
        attention !== undefined,
      );
  const waitingHuman = prMerge?.state === "waiting_human" && !conversation.stageManual && !closed;
  const prMergeWorking =
    prMerge !== null &&
    (prMerge.state === "waiting_ci" || prMerge.state === "fixing" || prMerge.state === "merging") &&
    !conversation.stageManual &&
    !closed &&
    basePlacement !== null &&
    basePlacement.section === "instruction" &&
    (basePlacement.reason === "turn_ended" || basePlacement.reason === "stopped_by_user");
  const placement =
    waitingHuman && basePlacement !== null && basePlacement.section !== "decision"
      ? {
          section: "instruction" as const,
          reason:
            basePlacement.section === "instruction"
              ? basePlacement.reason
              : ("turn_ended" as const),
        }
      : prMergeWorking
        ? { section: "working" as const, reason: "pr_waiting" as const }
        : refineSectionWithPullRequest(basePlacement, {
            stage: decided.stage,
            farthest: farthestStage(conversation),
            manual: conversation.stageManual,
          });
  return { attention, decided, prMerge, closed, placement };
}
