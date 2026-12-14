import { eq, inArray } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { improvements, projects, settings } from "../../../../shared/db/schema";
import type {
  ImprovementDetail,
  ImprovementItem,
  ImprovementState,
} from "../../../../shared/api/improvements";
import type { DesignFile } from "../../../../shared/api/design";
import { readLessons } from "./lesson-read-repository";

type Row = typeof improvements.$inferSelect;
type Diff = (cwd: string, base: string, head: string) => Promise<DesignFile[] | null>;
const reviewing: ImprovementState[] = ["open", "failed"];

export function createImprovementReader(database: () => OpenedDatabase, diff: Diff) {
  function items(rows: Row[]) {
    const opened = database();
    const lessons = new Map(readLessons(opened).map((lesson) => [lesson.id, lesson]));
    const names = new Map(
      opened.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((project) => [project.id, project.name]),
    );
    return rows.map((row): ImprovementItem & { row: Row } => {
      const lesson = lessons.get(row.lessonId);
      return {
        row,
        id: row.id,
        kind: row.kind,
        target: row.target,
        project:
          row.projectId === null
            ? null
            : { id: row.projectId, name: names.get(row.projectId) ?? "" },
        title: row.title,
        lessonStatement: lesson?.statement ?? "",
        evidenceCount: new Set(lesson?.evidence.map((item) => item.conversationId)).size,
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
      const lesson = readLessons(opened).find((candidate) => candidate.id === row.lessonId);
      if (!lesson) return null;
      const { removed: _removed, ...publicLesson } = lesson;
      const setting = (key: string) => {
        const value = opened.db.select().from(settings).where(eq(settings.key, key)).get()?.value;
        return typeof value === "string" ? value : "";
      };
      const repository =
        row.target === "project"
          ? (item.project?.name ?? "")
          : setting(row.target === "harness" ? "harness_repository" : "personal_repository");
      const files =
        (row.state === "applied" && row.appliedCommit
          ? await diff(row.repositoryPath, `${row.appliedCommit}^`, row.appliedCommit)
          : null) ??
        (await diff(row.repositoryPath, row.baseCommit, row.headCommit)) ??
        [];
      const reverts = row.revertsId
        ? opened.db
            .select({ id: improvements.id, title: improvements.title })
            .from(improvements)
            .where(eq(improvements.id, row.revertsId))
            .get()
        : undefined;
      return {
        ...item,
        body: row.body,
        justification: row.justification,
        repository,
        defaultBranch: row.defaultBranch,
        headCommit: row.headCommit,
        appliedCommit: row.appliedCommit,
        lesson: publicLesson,
        files,
        rejectReason: row.rejectReason,
        revisionNote: row.revisionNote,
        replacedBy: row.replacedBy,
        watchResult: row.watchResult,
        reverts: reverts ?? null,
      };
    },
  };
}
