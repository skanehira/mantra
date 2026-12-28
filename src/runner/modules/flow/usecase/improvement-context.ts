import { changeBackground } from "../../../../shared/improvements/background";
import type { ImprovementRepository, ImprovementRow } from "../domain/improvements";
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
  lessons = improvementLessons(repo, improvement.id),
): string {
  const errors = [
    ...new Set(
      repo
        .items(improvement.id)
        .map((item) => item.error)
        .filter((error): error is string => error !== null && error.trim() !== ""),
    ),
  ];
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
    error: errors.length > 0 ? errors.join("\n") : null,
    loosensVerification: improvement.loosensVerification,
    justification: improvement.justification,
  });
}

export function otherPendingFiles(
  repo: ImprovementRepository,
  repositoryPath: string,
  excludeImprovementId: string,
): string[] {
  return repo
    .existing()
    .filter((row) => row.repositoryPath === repositoryPath && row.id !== excludeImprovementId)
    .flatMap((row) => row.files);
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
