import { changeBackground, commitBackground } from "../../../../shared/improvements/background";
import {
  commitMessage,
  commitParts,
  commitReasons,
  type CommitMessageInput,
  type ImprovementRepository,
  type ImprovementRow,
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

export function improvementCommitInput(
  repo: ImprovementRepository,
  improvement: ImprovementRow,
  extraReasons: readonly string[] = [],
  overrides: { title?: string; body?: string } = {},
): CommitMessageInput {
  const lessons = improvementLessons(repo, improvement.id);
  const background = commitBackground({
    source: improvement.source,
    lessons: lessons.map((lesson) => ({
      id: lesson.id,
      statement: lesson.statement,
      appliesWhen: lesson.appliesWhen,
      createdAt: lesson.createdAt,
    })),
    judgments: (improvement.judgments ?? []).map((judgment) => ({
      title: judgment.title,
      reason: judgment.reason,
    })),
  });
  const reasons = commitReasons(repo.items(improvement.id), extraReasons);
  return {
    title: overrides.title ?? improvement.title,
    body: overrides.body ?? improvement.body,
    commitType: improvement.commitType,
    changeType: improvement.changeType,
    background: background === "" ? null : background,
    reasons,
  };
}

export function improvementCommitMessage(
  repo: ImprovementRepository,
  improvement: ImprovementRow,
  extraReasons: readonly string[] = [],
  overrides: { title?: string; body?: string } = {},
): string {
  return commitMessage(improvementCommitInput(repo, improvement, extraReasons, overrides));
}

export function improvementCommitParts(
  repo: ImprovementRepository,
  improvement: ImprovementRow,
  extraReasons: readonly string[] = [],
  overrides: { title?: string; body?: string } = {},
): { subject: string; body: string } {
  return commitParts(improvementCommitInput(repo, improvement, extraReasons, overrides));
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
