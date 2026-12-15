import type { LessonFields, LessonStatus } from "../api/lessons";

type Evidence = {
  conversationId: string;
  flagged: boolean;
  occurredAt: number;
  conversationStartedAt: number;
};

export type LessonProposal = {
  state: string;
  appliedAt: number | null;
  issue: { state: string; closedAt: number | null; removed: boolean } | null;
};
type Times = { appliedAt: number | null; dismissedAt: number | null };

const latest = (values: (number | null)[]) =>
  values.reduce<number | null>(
    (max, value) => (value !== null && (max === null || value > max) ? value : max),
    null,
  );
const issueOpen = ({ issue }: LessonProposal) =>
  issue !== null && !issue.removed && issue.state !== "done" && issue.state !== "withdrawn";

export function lessonTimes(lesson: Times, proposals: readonly LessonProposal[]): Times {
  const issues = proposals.filter((proposal) => proposal.issue !== null);
  return {
    appliedAt: latest([
      lesson.appliedAt,
      ...issues.map(({ issue }) => (issue!.state === "done" ? issue!.closedAt : null)),
    ]),
    dismissedAt: latest([
      lesson.dismissedAt,
      ...issues.map(({ issue, appliedAt }) =>
        issue!.removed ? appliedAt : issue!.state === "withdrawn" ? issue!.closedAt : null,
      ),
    ]),
  };
}

export function lessonStatus(
  lesson: Pick<LessonFields, "kind"> & Times & { mergedInto: string | null },
  evidence: readonly Evidence[],
  proposals: readonly LessonProposal[],
): LessonStatus {
  if (lesson.mergedInto !== null) return "merged";
  if (
    proposals.some(
      (proposal) => ["open", "applying", "failed"].includes(proposal.state) || issueOpen(proposal),
    )
  )
    return "proposed";
  const { appliedAt, dismissedAt } = lessonTimes(lesson, proposals);
  const renewed = dismissedAt !== null && (appliedAt === null || dismissedAt > appliedAt);
  const conversations = new Set(
    evidence
      .filter((item) => !renewed || item.occurredAt > dismissedAt)
      .map((item) => item.conversationId),
  );
  if (renewed && conversations.size < 2) return "dismissed";
  if (appliedAt !== null) {
    const since = renewed ? dismissedAt : appliedAt;
    return lesson.kind !== "praised" && evidence.some((item) => item.conversationStartedAt > since)
      ? "recurred"
      : "applied";
  }
  return conversations.size >= 2 || evidence.some((item) => item.flagged) ? "ready" : "collecting";
}

export function isImprovementTarget({
  status,
  target,
  removed,
}: {
  status: LessonStatus;
  target: LessonFields["target"];
  removed: boolean;
}) {
  return (
    (status === "ready" || status === "recurred") &&
    target !== "none" &&
    !((target === "project" || target === "sukuna") && removed)
  );
}
