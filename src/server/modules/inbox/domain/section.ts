import type { RowPlacement } from "../../../../shared/inbox/schema";
import type { IssueState, IssueStopReason } from "../../../../shared/issue/state";
export type ConversationFacts = {
  runState: string;
  stopReason: string | null;
  closedAt: number | null;
  unansweredQuestions: number;
  developerTurn: boolean;
  backgroundAlive: boolean;
  backgroundWaiting: boolean;
  backgroundTasks: number;
};
export function threadNeedsDecision(c: ConversationFacts): boolean {
  return (
    c.closedAt === null &&
    (["waiting_answer", "waiting_permission", "failed", "usage_limited"].includes(c.runState) ||
      (c.runState === "stopped" && c.stopReason === "restarted"))
  );
}
function backgroundPlacement(c: ConversationFacts): RowPlacement | null {
  if (c.backgroundAlive) return { section: "working", reason: "background_waiting" };
  if (c.backgroundTasks > 0) return { section: "working", reason: "background_finished" };
  return null;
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
      return c.unansweredQuestions > 0
        ? { section: "decision", reason: "question" }
        : (backgroundPlacement(c) ?? { section: "instruction", reason: "turn_ended" });
    case "stopped":
      return c.stopReason === "user"
        ? { section: "instruction", reason: "stopped_by_user" }
        : { section: "decision", reason: "restarted" };
    default:
      return null;
  }
}
export type PullRequestSectionContext = {
  stage: "reply" | "design" | "design_review" | "implement" | "impl_review" | "pr" | "merged";
  farthest:
    | "unreadable"
    | "confirming"
    | "excluded"
    | "merged"
    | "draft"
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
  if (context.stage === "merged") return null;
  if (context.stage !== "pr") return placement;
  if (context.farthest !== null && prWaitingStages.has(context.farthest))
    return { section: "working", reason: "pr_waiting" };
  return placement;
}

export function issueSection(
  state: IssueState,
  stopReason: IssueStopReason | null,
  c: ConversationFacts | null,
  threadDecision: boolean,
): RowPlacement | null {
  if (state === "design_review") return { section: "decision", reason: "design_review" };
  if (state === "stopped" && stopReason !== null)
    return { section: "decision", reason: stopReason };
  let placement: RowPlacement | null = null;
  if (["triage", "design", "implementing"].includes(state)) {
    const own = c === null ? null : conversationSection({ ...c, closedAt: null }, false);
    if (c?.runState !== "idle" && own?.section === "decision" && own.reason !== "restarted")
      placement = own;
    else if (c?.runState === "idle")
      placement =
        backgroundPlacement(c) ??
        (c.developerTurn
          ? { section: "instruction", reason: "turn_ended" }
          : c.backgroundWaiting
            ? { section: "working", reason: "background_waiting" }
            : { section: "working", reason: "flow_waiting" });
    else if (c?.runState === "working" || (c?.runState === "stopped" && c.stopReason === "user"))
      placement = own;
    else placement = { section: "working", reason: "flow_waiting" };
  }
  return threadDecision && placement?.section !== "decision"
    ? { section: "decision", reason: "thread" }
    : placement;
}
