import { basename } from "node:path";
import { asc, eq, inArray } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  improvementApplyRuns,
  improvementComments,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvements,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import {
  type DiffFile,
  type Improvement,
  type ImprovementComment,
  type ImprovementFailure,
  type ImprovementFailureMessage,
  type ImprovementFile,
  type ImprovementItemView,
  type ImprovementLesson,
  type ImprovementState,
  type LastApply,
  type LineRange,
} from "../../../../shared/api/improvements";
import type { DiffFileLines } from "../../../../shared/workspace/git-cli";
import { changeBackground, itemCautions } from "../../../../shared/improvements/background";
import { diffHashFromDiffFiles } from "../../../../shared/improvements/diff-hash";
import { improvementKindForLesson } from "../../../../shared/lessons/kind";
import { readLessons } from "../../../../shared/lessons/lesson-read-repository";

type Row = typeof improvements.$inferSelect;
type Diff = (cwd: string, base: string, head: string) => Promise<DiffFile[] | null>;
type FileLines = (
  cwd: string,
  base: string,
  head: string,
  path: string,
) => Promise<DiffFileLines | null>;
const defaultStates: ImprovementState[] = ["open", "adopted", "applying"];
export const maxFileLines = 5000;
export type ImprovementFileResult =
  | { kind: "ok"; file: ImprovementFile }
  | { kind: "not_found" }
  | { kind: "failed" };

function rangeOf(file: DiffFile | undefined): LineRange {
  if (!file) return { start: 0, end: 0 };
  let min = Infinity;
  let max = -Infinity;
  const include = (value: number | null) => {
    if (value === null) return;
    if (value < min) min = value;
    if (value > max) max = value;
  };
  for (const hunk of file.hunks)
    for (const line of hunk.lines) {
      if (line.kind !== "ctx") {
        include(line.oldNo);
        include(line.newNo);
      }
    }
  return min === Infinity ? { start: 0, end: 0 } : { start: min, end: max };
}

const emptyDiff = (path: string): DiffFile => ({
  path,
  status: "modified",
  binary: false,
  hunks: [],
});

const commentView = (row: {
  id: string;
  author: "developer" | "ai";
  body: string;
  quote?: ImprovementComment["quote"];
  changedDiff: boolean;
  failed: boolean;
  createdAt: number;
}): ImprovementComment => ({
  id: row.id,
  author: row.author,
  body: row.body,
  quote: row.quote ?? null,
  changedDiff: row.changedDiff,
  failed: row.failed,
  createdAt: row.createdAt,
});

const failureView = (row: typeof improvementApplyRuns.$inferSelect): ImprovementFailure[] =>
  row.failures ?? [];

const messageView = (row: {
  id: string;
  author: "developer" | "ai";
  body: string;
  changedDiff: boolean;
  failed: boolean;
  createdAt: number;
}): ImprovementFailureMessage => ({
  id: row.id,
  author: row.author,
  body: row.body,
  changedDiff: row.changedDiff,
  failed: row.failed,
  createdAt: row.createdAt,
});

export function createImprovementReader(
  database: () => OpenedDatabase,
  diff: Diff,
  fileLines: FileLines,
) {
  async function readImprovement(opened: OpenedDatabase, row: Row): Promise<Improvement> {
    const { db } = opened;
    const allLessons = new Map(readLessons(opened).map((lesson) => [lesson.id, lesson]));
    const setting = (key: string) => {
      const value = db.select().from(settings).where(eq(settings.key, key)).get()?.value;
      return typeof value === "string" ? value : "";
    };
    const project =
      row.projectId === null
        ? null
        : (() => {
            const found = db
              .select({ id: projects.id, name: projects.name })
              .from(projects)
              .where(eq(projects.id, row.projectId!))
              .get();
            return found ?? { id: row.projectId!, name: "" };
          })();
    const repository =
      row.target === "project"
        ? (project?.name ?? "")
        : row.target === "personal"
          ? setting("personal_repository")
          : row.repositoryPath
            ? basename(row.repositoryPath)
            : "";
    const lessonLinks = db
      .select({
        lessonId: improvementLessons.lessonId,
        createdAt: lessons.createdAt,
      })
      .from(improvementLessons)
      .innerJoin(lessons, eq(lessons.id, improvementLessons.lessonId))
      .where(eq(improvementLessons.improvementId, row.id))
      .orderBy(asc(lessons.createdAt), asc(improvementLessons.lessonId))
      .all();
    const improvementLessonsList: ImprovementLesson[] = lessonLinks.flatMap((link) => {
      const lesson = allLessons.get(link.lessonId);
      if (!lesson) return [];
      const { removed: _removed, createdAt: _createdAt, ...rest } = lesson;
      return [{ ...rest, improvementKind: improvementKindForLesson(lesson) }];
    });
    const judgments = [...(row.judgments ?? [])].sort((a, b) => b.rejectedAt - a.rejectedAt);
    const itemRows = db
      .select()
      .from(improvementItems)
      .where(eq(improvementItems.improvementId, row.id))
      .all()
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const itemIds = itemRows.map((item) => item.id);
    const commentsByItem = new Map<string, ImprovementComment[]>();
    if (itemIds.length > 0) {
      for (const comment of db
        .select()
        .from(improvementComments)
        .where(inArray(improvementComments.itemId, itemIds))
        .orderBy(asc(improvementComments.createdAt), asc(improvementComments.id))
        .all()) {
        const list = commentsByItem.get(comment.itemId) ?? [];
        list.push(commentView(comment));
        commentsByItem.set(comment.itemId, list);
      }
    }
    const path = row.repositoryPath;
    let files: DiffFile[] | null = null;
    if (path) {
      if (row.state === "applied" && row.appliedCommit)
        files = await diff(path, `${row.appliedCommit}^`, row.appliedCommit);
      else if (row.baseCommit && row.headCommit)
        files = await diff(path, row.baseCommit, row.headCommit);
    }
    const fileByPath = new Map((files ?? []).map((file) => [file.path, file]));
    const shownItems =
      files === null ? itemRows : itemRows.filter((item) => fileByPath.has(item.path));
    const itemList: ImprovementItemView[] = shownItems.map((item) => {
      const file = fileByPath.get(item.path) ?? emptyDiff(item.path);
      return {
        id: item.id,
        path: item.path,
        conflictResolved: item.conflictResolved,
        replying: item.replyingSince !== null,
        error: item.error,
        range: rangeOf(file),
        diff: file,
        comments: commentsByItem.get(item.id) ?? [],
      };
    });
    const errors = [
      ...new Set(
        itemRows
          .map((item) => item.error)
          .filter((error): error is string => error !== null && error.trim() !== ""),
      ),
    ];
    const why = changeBackground({
      source: row.source,
      lessons: improvementLessonsList.map((lesson) => ({
        statement: lesson.statement,
        appliesWhen: lesson.appliesWhen,
        evidence: lesson.evidence,
      })),
      judgments,
      error: errors.length > 0 ? errors.join("\n") : null,
      loosensVerification: false,
      justification: null,
    });
    const cautions = itemCautions({
      loosensVerification: row.loosensVerification,
      justification: row.justification,
    });
    const applied = row.state === "applied";
    return {
      id: row.id,
      source: row.source,
      target: row.target,
      project,
      title: row.title,
      body: row.body,
      justification: row.justification,
      repository,
      repositoryPath: row.repositoryPath ?? "",
      defaultBranch: row.defaultBranch ?? "",
      branch: row.branch ?? "",
      baseCommit: row.baseCommit ?? "",
      headCommit: row.headCommit ?? "",
      diffHash: diffHashFromDiffFiles(files ?? []),
      state: row.state,
      rejectReason: row.rejectReason,
      loosensVerification: row.loosensVerification,
      why,
      cautions,
      createdAt: row.createdAt,
      appliedCommit: applied ? row.appliedCommit : null,
      lessons: improvementLessonsList,
      judgments,
      items: row.state === "applied" && files === null ? [] : itemList,
    };
  }

  function readLastApply(opened: OpenedDatabase): LastApply | null {
    const { db } = opened;
    const run = db
      .select()
      .from(improvementApplyRuns)
      .orderBy(asc(improvementApplyRuns.createdAt), asc(improvementApplyRuns.id))
      .all()
      .at(-1);
    if (!run) return null;
    const thread = run.threadId ?? (run.state === "failed" ? run.id : null);
    const threadRow = thread
      ? db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, thread)).get()
      : undefined;
    const messages =
      run.state === "failed" && thread
        ? db
            .select()
            .from(improvementFailureMessages)
            .where(eq(improvementFailureMessages.threadId, thread))
            .orderBy(asc(improvementFailureMessages.createdAt), asc(improvementFailureMessages.id))
            .all()
            .map(messageView)
        : [];
    return {
      id: run.id,
      state: run.state,
      appliedCount: run.appliedCount,
      failures: failureView(run),
      messages,
      replying: (threadRow?.replyingSince ?? null) !== null,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      closedAt: run.closedAt,
    };
  }

  return {
    async list(states?: ImprovementState[]): Promise<Improvement[]> {
      const opened = database();
      const rows = opened.db
        .select()
        .from(improvements)
        .where(inArray(improvements.state, states ?? defaultStates))
        .orderBy(asc(improvements.createdAt))
        .all()
        .sort((a, b) => b.createdAt - a.createdAt);
      return Promise.all(rows.map((row) => readImprovement(opened, row)));
    },
    lastApply(): LastApply | null {
      return readLastApply(database());
    },
    async detail(id: string): Promise<Improvement | null> {
      const opened = database();
      const row = opened.db.select().from(improvements).where(eq(improvements.id, id)).get();
      if (!row) return null;
      return readImprovement(opened, row);
    },
    async file(itemId: string): Promise<ImprovementFileResult> {
      const opened = database();
      const item = opened.db
        .select()
        .from(improvementItems)
        .where(eq(improvementItems.id, itemId))
        .get();
      if (!item) return { kind: "not_found" };
      const row = opened.db
        .select()
        .from(improvements)
        .where(eq(improvements.id, item.improvementId))
        .get();
      if (!row || !row.repositoryPath) return { kind: "failed" };
      const applied = row.state === "applied" && row.appliedCommit;
      const base = applied ? `${row.appliedCommit}^` : row.baseCommit;
      const head = applied ? row.appliedCommit : row.headCommit;
      if (!base || !head) return { kind: "failed" };
      const result = await fileLines(row.repositoryPath, base, head, item.path);
      if (!result) return { kind: "failed" };
      const changedLineCount =
        result.status === "deleted"
          ? result.lines.filter((line) => line.kind === "del").length
          : result.lines.filter((line) => line.kind !== "del").length;
      const tooLarge = !result.binary && changedLineCount > maxFileLines;
      return {
        kind: "ok",
        file: {
          path: item.path,
          binary: result.binary,
          tooLarge,
          lines: result.binary || tooLarge ? [] : result.lines,
        },
      };
    },
  };
}
