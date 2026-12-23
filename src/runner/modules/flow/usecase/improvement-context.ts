import { changeBackground } from "../../../../shared/improvements/background";
import type {
  ImprovementItemRow,
  ImprovementRepository,
  ImprovementRow,
} from "../domain/improvements";
import type { RecordedLesson } from "../domain/lessons";

export function improvementLessons(
  repo: ImprovementRepository,
  improvementId: string,
): RecordedLesson[] {
  return repo
    .lessonIds(improvementId)
    .map((id) => repo.lesson(id))
    .filter((lesson): lesson is RecordedLesson => lesson !== null);
}

export function itemBackground(
  repo: ImprovementRepository,
  improvement: ImprovementRow,
  item: ImprovementItemRow,
  lessons = improvementLessons(repo, improvement.id),
): string {
  return changeBackground({
    source: improvement.source,
    lessons: lessons.map((lesson) => ({
      statement: lesson.statement,
      appliesWhen: lesson.appliesWhen,
      evidence: lesson.evidence.map((evidence) => ({
        note: evidence.note,
        conversationTitle: evidence.conversationTitle,
      })),
    })),
    judgments: (improvement.judgments ?? []).map((judgment) => ({
      title: judgment.title,
      reason: judgment.reason,
    })),
    error: item.error,
    loosensVerification: improvement.loosensVerification,
    justification: improvement.justification,
  });
}

export function itemEditPaths(
  improvement: ImprovementRow,
  settings: ReturnType<ImprovementRepository["settings"]>,
  parsePaths: (value: string) => string[],
): string[] {
  if (improvement.source === "criteria") return ["docs/improvement-criteria.md"];
  if (improvement.target === "personal") return parsePaths(settings.personalPaths);
  if (improvement.target === "harness") return ["harness"];
  return [];
}
