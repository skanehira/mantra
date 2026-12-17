import { eq, inArray } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { improvements, issues, projects, settings } from "../../../../shared/db/schema";
import {
  duplicateOfReason,
  type ImprovementDetail,
  type ImprovementItem,
  type ImprovementState,
  type Judgment,
} from "../../../../shared/api/improvements";
import type { DesignFile } from "../../../../shared/api/design";
import { readLessons, sukunaProjectOf } from "./lesson-read-repository";

type Row = typeof improvements.$inferSelect;
type Diff = (cwd: string, base: string, head: string) => Promise<DesignFile[] | null>;
const reviewing: ImprovementState[] = ["open", "failed"];

function judgmentOf(row: Row): Judgment {
  const excluded = row.rejectedBy === "ai";
  return {
    improvementId: row.id,
    title: row.title,
    kind: row.state === "superseded" ? "regenerated" : excluded ? "excluded" : "rejected",
    category: excluded ? row.rejectCategory : null,
    note: (row.state === "superseded" ? row.revisionNote : row.rejectReason) ?? "",
  };
}

export function createImprovementReader(database: () => OpenedDatabase, diff: Diff) {
  function judgments(id: string) {
    return database()
      .db.select()
      .from(improvements)
      .where(eq(improvements.criteriaId, id))
      .all()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(judgmentOf);
  }
  function items(rows: Row[]) {
    const opened = database();
    const lessons = new Map(readLessons(opened).map((lesson) => [lesson.id, lesson]));
    const setting = (key: string) => {
      const value = opened.db.select().from(settings).where(eq(settings.key, key)).get()?.value;
      return typeof value === "string" ? value : "";
    };
    const configured = {
      harness: setting("harness_repository"),
      personal: setting("personal_repository"),
    };
    const sukuna = rows.some((row) => row.target === "sukuna") ? sukunaProjectOf(opened) : null;
    const names = new Map(
      opened.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((project) => [project.id, project.name]),
    );
    const used = new Map<string, number>();
    for (const row of opened.db
      .select({ criteriaId: improvements.criteriaId })
      .from(improvements)
      .where(
        inArray(
          improvements.criteriaId,
          rows.filter((row) => row.kind === "criteria").map((row) => row.id),
        ),
      )
      .all())
      used.set(row.criteriaId!, (used.get(row.criteriaId!) ?? 0) + 1);
    return rows.map((row): ImprovementItem & { row: Row } => {
      const lesson = row.lessonId === null ? undefined : lessons.get(row.lessonId);
      const project =
        row.projectId === null ? null : { id: row.projectId, name: names.get(row.projectId) ?? "" };
      return {
        row,
        id: row.id,
        kind: row.kind,
        target: row.target,
        project,
        title: row.title,
        repository:
          row.target === "sukuna"
            ? (sukuna?.name ?? null)
            : row.target === "project"
              ? (project?.name ?? "")
              : configured[row.target],
        defaultBranch: row.defaultBranch,
        headCommit: row.headCommit,
        lessonStatement: row.kind === "criteria" ? null : (lesson?.statement ?? ""),
        stage: row.stage,
        evidenceCount:
          row.kind === "criteria"
            ? (used.get(row.id) ?? 0)
            : new Set(lesson?.evidence.map((item) => item.conversationId)).size,
        loosensVerification: row.loosensVerification,
        state: row.state,
        error: row.error?.split("\n")[0] ?? null,
        revertError: row.watchResult?.revertError ?? null,
        regenerating: row.regeneratingSince !== null,
        createdAt: row.createdAt,
      };
    });
  }
  return {
    kind: (id: string) =>
      database()
        .db.select({ kind: improvements.kind })
        .from(improvements)
        .where(eq(improvements.id, id))
        .get()?.kind ?? null,
    list(states?: ImprovementState[]): ImprovementItem[] {
      const { db } = database();
      const rows = db
        .select()
        .from(improvements)
        .where(inArray(improvements.state, states ?? ["open", "applying", "failed", "applied"]))
        .all()
        .filter((row) => states || row.state !== "applied" || !!row.watchResult?.revertError);
      return items(rows)
        .sort(
          (a, b) =>
            Number(reviewing.includes(b.state)) - Number(reviewing.includes(a.state)) ||
            b.createdAt - a.createdAt,
        )
        .map(({ row: _row, ...item }) => item);
    },
    async detail(id: string): Promise<ImprovementDetail | null> {
      const opened = database();
      const row = opened.db.select().from(improvements).where(eq(improvements.id, id)).get();
      if (!row) return null;
      const [{ row: _row, ...item }] = items([row]);
      const found =
        row.lessonId === null
          ? null
          : readLessons(opened).find((candidate) => candidate.id === row.lessonId);
      if (found === undefined) return null;
      const lesson = found ? (({ removed: _removed, ...rest }) => rest)(found) : null;
      const sukuna = row.target === "sukuna" ? sukunaProjectOf(opened) : null;
      const path = row.repositoryPath;
      const files =
        path === null || row.baseCommit === null || row.headCommit === null
          ? []
          : ((row.state === "applied" && row.appliedCommit
              ? await diff(path, `${row.appliedCommit}^`, row.appliedCommit)
              : null) ??
            (await diff(path, row.baseCommit, row.headCommit)) ??
            []);
      const titleOf = (other: string | null) =>
        other
          ? opened.db
              .select({ id: improvements.id, title: improvements.title })
              .from(improvements)
              .where(eq(improvements.id, other))
              .get()
          : undefined;
      const created = row.issueId
        ? opened.db
            .select({ id: issues.id, projectId: issues.projectId, number: issues.number })
            .from(issues)
            .where(eq(issues.id, row.issueId))
            .get()
        : undefined;
      return {
        ...item,
        body: row.body,
        justification: row.justification,
        appliedCommit: row.appliedCommit,
        lesson,
        files,
        rejectReason: row.rejectReason,
        rejectCategory: row.rejectCategory,
        rejectedBy: row.rejectedBy,
        duplicateOf:
          row.rejectCategory === "duplicate"
            ? (titleOf(duplicateOfReason(row.rejectReason)) ?? null)
            : null,
        revisionNote: row.revisionNote,
        replacedBy: row.replacedBy,
        watchResult: row.watchResult,
        reverts: titleOf(row.revertsId) ?? null,
        issueDraft:
          row.issueBody !== null && row.issueKind !== null
            ? { kind: row.issueKind, body: row.issueBody }
            : null,
        createdIssue: created ?? null,
        sukunaProject: sukuna,
        judgments: row.kind === "criteria" ? judgments(row.id) : [],
      };
    },
  };
}
