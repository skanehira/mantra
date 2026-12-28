import type { LessonFields, LessonStatus } from "../api/lessons";

type Evidence = {
  conversationId: string;
  flagged: boolean;
  occurredAt: number;
  conversationStartedAt: number;
};

export type LessonProposal = { state: string };
type Times = { appliedAt: number | null; dismissedAt: number | null };

export function lessonStatus(
  lesson: Pick<LessonFields, "kind"> & Times & { mergedInto: string | null },
  evidence: readonly Evidence[],
  proposals: readonly LessonProposal[],
): LessonStatus {
  if (lesson.mergedInto !== null) return "merged";
  if (proposals.some((proposal) => ["open", "adopted", "applying"].includes(proposal.state)))
    return "proposed";
  const { appliedAt, dismissedAt } = lesson;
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
    !(target === "project" && removed)
  );
}
