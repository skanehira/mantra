import { eq, inArray } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { improvements, projects, settings } from "../../../../shared/db/schema";
import {
  duplicateOfReason,
  type DiffFile,
  type ImprovementDetail,
  type ImprovementItem,
  type ImprovementState,
} from "../../../../shared/api/improvements";
import { readLessons } from "./lesson-read-repository";

type Row = typeof improvements.$inferSelect;
type Diff = (cwd: string, base: string, head: string) => Promise<DiffFile[] | null>;
const reviewing: ImprovementState[] = ["open", "failed"];
const defaultStates: ImprovementState[] = ["open", "applying", "failed"];

export function createImprovementReader(database: () => OpenedDatabase, diff: Diff) {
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
    const names = new Map(
      opened.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((project) => [project.id, project.name]),
    );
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
        repository: row.target === "project" ? (project?.name ?? "") : configured[row.target],
        defaultBranch: row.defaultBranch,
        headCommit: row.headCommit,
        lessonStatement: lesson?.statement ?? "",
        evidenceCount: new Set(lesson?.evidence.map((item) => item.conversationId)).size,
        loosensVerification: row.loosensVerification,
        state: row.state,
        error: row.error?.split("\n")[0] ?? null,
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
        .where(inArray(improvements.state, states ?? defaultStates))
        .all();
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
      };
    },
  };
}
