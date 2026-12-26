import type { ImprovementKind } from "../api/improvements";
import type { Lesson } from "../api/lessons";

export function improvementKindForLesson(
  lesson: Pick<Lesson, "kind" | "ruleStatus" | "appliedAt">,
): ImprovementKind {
  if (lesson.kind === "praised") return "praise";
  if (lesson.appliedAt !== null) return "strengthen";
  return lesson.ruleStatus === "not_followed" ? "enforce" : "add";
}
