import type { LessonFields, LessonStatus } from "../api/lessons";

type Evidence = {
  conversationId: string;
  flagged: boolean;
  occurredAt: number;
  conversationStartedAt: number;
};

export function lessonStatus(
  {
    kind,
    appliedAt,
    dismissedAt,
  }: Pick<LessonFields, "kind"> & { appliedAt: number | null; dismissedAt: number | null },
  evidence: readonly Evidence[],
  proposals: readonly string[],
): LessonStatus {
  if (proposals.some((state) => ["open", "applying", "failed"].includes(state))) return "proposed";
  const renewed = dismissedAt !== null && (appliedAt === null || dismissedAt > appliedAt);
  const conversations = new Set(
    evidence
      .filter((item) => !renewed || item.occurredAt > dismissedAt)
      .map((item) => item.conversationId),
  );
  if (renewed && conversations.size < 2) return "dismissed";
  if (appliedAt !== null) {
    const since = renewed ? dismissedAt : appliedAt;
    return kind !== "praised" && evidence.some((item) => item.conversationStartedAt > since)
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
