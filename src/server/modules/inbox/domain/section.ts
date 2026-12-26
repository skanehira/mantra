import type { RowPlacement } from "../../../../shared/inbox/schema";
export type ConversationFacts = {
  runState: string;
  stopReason: string | null;
  closedAt: number | null;
  unansweredQuestions: number;
  backgroundAlive: boolean;
  backgroundTasks: number;
};
export function threadNeedsDecision(c: ConversationFacts): boolean {
  return (
    c.closedAt === null &&
    (["waiting_answer", "waiting_permission", "failed", "usage_limited"].includes(c.runState) ||
      (c.runState === "stopped" && c.stopReason === "restarted"))
  );
}
export function conversationSection(
  c: ConversationFacts,
  threadDecision: boolean,
): RowPlacement | null {
  if (c.closedAt !== null) return null;
  if (threadDecision) return { section: "decision", reason: "thread" };
  switch (c.runState) {
    case "working":
      return { section: "working", reason: "working" };
    case "waiting_answer":
      return { section: "decision", reason: "question" };
    case "waiting_permission":
      return { section: "decision", reason: "permission" };
    case "failed":
      return { section: "decision", reason: "failed" };
    case "usage_limited":
      return { section: "decision", reason: "usage_limited" };
    case "idle":
      if (c.unansweredQuestions > 0) return { section: "decision", reason: "question" };
      if (c.backgroundAlive) return { section: "working", reason: "background_waiting" };
      if (c.backgroundTasks > 0) return { section: "working", reason: "background_finished" };
      return { section: "instruction", reason: "turn_ended" };
    case "stopped":
      return c.stopReason === "user"
        ? { section: "instruction", reason: "stopped_by_user" }
        : { section: "decision", reason: "restarted" };
    default:
      return null;
  }
}
export type PullRequestSectionContext = {
  stage:
    | "reply"
    | "design"
    | "design_review"
    | "implement"
    | "impl_review"
    | "merge_approval"
    | "done"
    | "pending"
    | "design_completed"
    | "pr"
    | "merged";
  manual: boolean;
  farthest:
    | "unreadable"
    | "confirming"
    | "excluded"
    | "merged"
    | "draft"
    | "conflict"
    | "checks_failed"
    | "checks_running"
    | "changes_requested"
    | "review_requested"
    | "review_required"
    | "merge_wait"
    | null;
};

const prWaitingStages = new Set(["checks_running", "review_requested", "confirming"]);

export function refineSectionWithPullRequest(
  placement: RowPlacement | null,
  context: PullRequestSectionContext,
): RowPlacement | null {
  if (placement === null || placement.section !== "instruction") return placement;
  if (placement.reason !== "turn_ended" && placement.reason !== "stopped_by_user") return placement;
  if (context.manual) return null;
  if (context.stage === "done" || context.stage === "design_completed") return null;
  if (context.stage === "merge_approval") return null;
  if (context.stage !== "pr") return placement;
  if (context.farthest !== null && prWaitingStages.has(context.farthest))
    return { section: "working", reason: "pr_waiting" };
  return placement;
}
