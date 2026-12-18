import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { CompleteError } from "../../conversation/domain/agent-port";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  allowedSkips,
  checkProposal,
  checkReview,
  commitMessage,
  editsPrompt,
  fileSelectionPrompt,
  improvementKind,
  improvementRow,
  insidePaths,
  isDiffImprovement,
  parseFileSelection,
  parsePaths,
  reviewPrompt,
  selectContents,
  skipEffect,
  skipReason,
  skipTitle,
  type DiffImprovementRow,
  type Duplicate,
  type ImprovementRepository,
  type ImprovementRow,
  type LessonImprovementKind,
  type ProposalContext,
  type ProposalInput,
} from "../domain/improvements";
import type { RecordedLesson } from "../domain/lessons";
import type { StepProgress } from "./lesson-round";
import { askLessons, type LessonDependencies } from "./lesson-queue";
import type { ImprovementSkip } from "../../../../shared/api/improvements";

export type ProposalDependencies = {
  lessons: Omit<LessonDependencies, "round">;
  improvements: ImprovementRepository;
  git: ImprovementGit;
  id: () => string;
  state: string;
  changed: (id: string) => void;
};
type Round = { limit?: CompleteError };
type Repository = { path: string; defaultBranch: string };
type Drafted = { row: ImprovementRow } | { skip: ImprovementSkip };

export function createImprovementProposals(deps: ProposalDependencies) {
  const { improvements: repo, git, lessons } = deps;
  const now = () => lessons.clock.now();

  async function repository(
    target: RecordedLesson["target"],
    projectId: string | null,
  ): Promise<Result<Repository | null, string>> {
    if (target === "project") {
      const project = projectId ? repo.project(projectId) : null;
      if (!project || project.removedAt !== null) return ok(null);
      return ok({ path: project.path, defaultBranch: project.defaultBranch });
    }
    if (target !== "harness" && target !== "personal") return ok(null);
    const settings = repo.settings();
    const configured =
      target === "harness" ? settings.harnessRepository : settings.personalRepository;
    if (!configured) return ok(null);
    const cloned = await git.clone({ target, repository: configured });
    if (cloned.isErr()) return err(cloned.error.message);
    const branch = await git.defaultBranch(cloned.value);
    if (branch.isErr()) return err(branch.error.message);
    return ok({ path: cloned.value, defaultBranch: branch.value });
  }

  async function withWorkspace<T>(
    target: Repository,
    id: string,
    work: (workspace: string, baseCommit: string) => Promise<Result<T, string>>,
    keep: (value: T) => boolean = () => true,
  ): Promise<Result<T, string>> {
    const branch = `sukuna/improve-${id}`;
    const workspace = join(deps.state, "improvements", "worktrees", id);
    const added = await git.addWorkspace({
      repositoryPath: target.path,
      defaultBranch: target.defaultBranch,
      path: workspace,
      branch,
    });
    if (added.isErr()) return err(`作業場所を作れませんでした: ${added.error.message}`);
    let kept = false;
    try {
      const result = await work(workspace, added.value.baseCommit);
      kept = result.isOk() && keep(result.value);
      return result;
    } finally {
      await git.removeWorkspace(target.path, workspace);
      if (!kept) await git.deleteBranch(target.path, branch);
    }
  }

  function duplicates(
    lesson: Pick<RecordedLesson, "target" | "project">,
    pool: readonly ImprovementRow[],
    statements: ReadonlyMap<string, string>,
  ): Duplicate[] {
    return pool
      .filter(
        (row) =>
          row.target === lesson.target &&
          (lesson.target !== "project" || row.projectId === (lesson.project?.id ?? null)),
      )
      .map((row) => ({
        id: row.id,
        title: row.title,
        lessonStatement: statements.get(row.lessonId ?? "") ?? "",
        target: row.target,
      }));
  }

  function context(
    lesson: RecordedLesson,
    pool: readonly ImprovementRow[],
    statements: ReadonlyMap<string, string>,
  ): ProposalContext {
    return {
      duplicates: duplicates(lesson, pool, statements),
      projects: repo.evidenceProjects(lesson.id).map((project) => project.name),
    };
  }

  function skipContext(
    lesson: RecordedLesson,
    found: ProposalContext,
    readPaths: ReadonlySet<string>,
  ) {
    return {
      allowed: allowedSkips(lesson),
      duplicates: found.duplicates.map((item) => item.id),
      readPaths,
    };
  }

  async function draft(
    input: ProposalInput,
    round: Round,
    target: Repository,
    id: string,
    found?: ProposalContext,
  ): Promise<Result<Drafted, string>> {
    const { lesson, kind } = input;
    const paths = lesson.target === "personal" ? parsePaths(repo.settings().personalPaths) : [];
    const ask = input.revision
      ? { ...lessons, repo: { ...lessons.repo, enabled: () => true }, round }
      : { ...lessons, round };
    return withWorkspace(
      target,
      id,
      async (workspace, baseCommit): Promise<Result<Drafted, string>> => {
        const listed = await git.listFiles(workspace);
        if (listed.isErr()) return err(listed.error.message);
        const files = listed.value.filter((file) => insidePaths(file.path, paths));
        const tracked = new Set(files.map((file) => file.path));
        const selected = await askLessons(
          ask,
          "improvement_files",
          fileSelectionPrompt(input, files, found),
          (text) => parseFileSelection(text, tracked),
        );
        if (selected.isErr()) return err(selected.error.message);
        const contents = selectContents(
          await Promise.all(
            selected.value.map(async (path) => ({
              path,
              content: (await git.readFile(workspace, path)) ?? "",
            })),
          ),
        );
        const readPaths = new Set(contents.map((item) => item.path));
        const checked = await askLessons(
          ask,
          "improvement_edits",
          editsPrompt(input, files, contents, found),
          async (text, attempt) => {
            const read = new Map<string, string | null>();
            try {
              const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
              for (const edit of Array.isArray(value.edits) ? value.edits : [])
                if (typeof edit?.path === "string" && tracked.has(edit.path))
                  read.set(edit.path, await git.readFile(workspace, edit.path));
            } catch {
              read.clear();
            }
            const base = {
              target: lesson.target as ImprovementRow["target"],
              paths,
              read: (path: string) => read.get(path) ?? null,
            };
            return found
              ? checkProposal(text, attempt, {
                  ...base,
                  skip: skipContext(lesson, found, readPaths),
                })
              : checkProposal(text, attempt, base);
          },
        );
        if (checked.isErr()) return err(checked.error.message);
        if ("skip" in checked.value) return ok({ skip: checked.value.skip });
        const { proposal, changes } = checked.value;
        const committed = await git.commit(
          workspace,
          new Map([...changes].map(([path, { after }]) => [path, after])),
          commitMessage(proposal.title, proposal.body, lesson.id),
        );
        if (committed.isErr()) return err(committed.error.message);
        return ok({
          row: improvementRow({
            id,
            lessonId: lesson.id,
            kind,
            target: lesson.target as ImprovementRow["target"],
            projectId: lesson.target === "project" ? (lesson.project?.id ?? null) : null,
            repositoryPath: target.path,
            defaultBranch: target.defaultBranch,
            branch: `sukuna/improve-${id}`,
            baseCommit,
            headCommit: committed.value,
            title: proposal.title,
            body: proposal.body,
            loosensVerification: proposal.loosensVerification,
            justification: proposal.justification,
            createdAt: now(),
          }),
        });
      },
      (value) => "row" in value,
    );
  }

  function exclude(
    id: string,
    lesson: RecordedLesson,
    kind: LessonImprovementKind,
    skip: ImprovementSkip,
  ) {
    const at = now();
    const row = improvementRow({
      id,
      lessonId: lesson.id,
      kind,
      target: lesson.target as ImprovementRow["target"],
      projectId: lesson.target === "project" ? (lesson.project?.id ?? null) : null,
      title: skipTitle(lesson.statement),
      body: skip.reason,
      state: "rejected",
      rejectedBy: "ai",
      rejectCategory: skip.skip,
      rejectReason: skipReason(skip),
      createdAt: at,
    });
    const effect = skipEffect(
      skip,
      repo.evidenceProjects(lesson.id).map((project) => project.id),
    );
    repo.exclude(row, { lessonId: lesson.id, effect, now: at });
    deps.changed(id);
  }

  async function proposeOne(
    lesson: RecordedLesson,
    round: Round,
    made: ImprovementRow[],
    statements: ReadonlyMap<string, string>,
  ): Promise<string | null> {
    const kind = improvementKind(lesson);
    if (!kind) return null;
    const found = context(lesson, [...repo.list(["open", "failed"]), ...made], statements);
    const id = deps.id();
    const target = await repository(lesson.target, lesson.project?.id ?? null);
    if (target.isErr()) return `作業場所を作れませんでした: ${target.error}`;
    if (!target.value) return null;
    const drafted = await draft({ lesson, kind }, round, target.value, id, found).catch(() =>
      err<Drafted, string>("改善案を作れませんでした。"),
    );
    if (drafted.isErr()) return drafted.error;
    if ("skip" in drafted.value) {
      exclude(id, lesson, kind, drafted.value.skip);
      return null;
    }
    repo.insert(drafted.value.row);
    made.push(drafted.value.row);
    deps.changed(id);
    return null;
  }

  async function defaultContents(
    row: DiffImprovementRow,
    paths: readonly string[],
  ): Promise<{ path: string; content: string }[]> {
    const id = deps.id();
    const result = await withWorkspace(
      { path: row.repositoryPath, defaultBranch: row.defaultBranch },
      id,
      async (workspace) =>
        ok(
          await Promise.all(
            paths.map(async (path) => ({
              path,
              content: (await git.readFile(workspace, path)) ?? "",
            })),
          ),
        ),
      () => false,
    );
    return selectContents(result.unwrapOr([]));
  }

  async function reviewOne(
    row: ImprovementRow,
    round: Round,
    pool: readonly ImprovementRow[],
    statements: ReadonlyMap<string, string>,
  ): Promise<void> {
    const lesson = row.lessonId ? repo.lesson(row.lessonId) : null;
    if (!lesson) return;
    if (!isDiffImprovement(row)) return;
    const diffRow = row;
    const paths = await git.changedPaths(
      diffRow.repositoryPath,
      diffRow.baseCommit,
      diffRow.headCommit,
    );
    const contents = await defaultContents(diffRow, paths);
    const diff = (
      await git.diff(diffRow.repositoryPath, diffRow.baseCommit, diffRow.headCommit)
    ).unwrapOr("");
    const found = context(
      lesson,
      pool.filter((other) => other.id !== row.id),
      statements,
    );
    const skips = skipContext(lesson, found, new Set(contents.map((item) => item.path)));
    const result = await askLessons(
      { ...lessons, round },
      "improvement_check",
      reviewPrompt({ row, diff, lesson, contents, context: found, allowed: skips.allowed }),
      (text) => checkReview(text, skips),
    );
    if (result.isErr()) return;
    if (result.value === null) {
      repo.update(row.id, { checked: true });
      return;
    }
    const skip = result.value;
    const at = now();
    const excluded = repo.excludeExisting(
      row,
      { rejectCategory: skip.skip, rejectReason: skipReason(skip) },
      {
        lessonId: lesson.id,
        effect: skipEffect(
          skip,
          repo.evidenceProjects(lesson.id).map((project) => project.id),
        ),
        now: at,
      },
    );
    if (!excluded) return;
    await git.deleteBranch(diffRow.repositoryPath, diffRow.branch);
    deps.changed(row.id);
  }

  async function propose(
    targets: RecordedLesson[],
    round: Round,
    step: StepProgress,
    review = false,
  ): Promise<string | null> {
    let failure: string | null = null;
    const reviewing = review ? repo.list(["open", "failed"]).filter((row) => !row.checked) : [];
    step.start(targets.length + reviewing.length);
    const statements = new Map(
      lessons.repo.lessons().map((lesson) => [lesson.id, lesson.statement]),
    );
    const stopped = () => !!round.limit || lessons.shutdown.aborted || !lessons.repo.enabled();
    for (const row of reviewing) {
      if (stopped()) break;
      const pool = repo
        .list(["open", "failed"])
        .filter((other) => other.checked || other.createdAt < row.createdAt);
      try {
        await reviewOne(row, round, pool, statements);
      } catch {
        failure = "レビュー待ちの改善案を見直せませんでした。";
      } finally {
        step.done();
      }
    }
    const made: ImprovementRow[] = [];
    for (const lesson of targets) {
      if (stopped()) break;
      failure = (await proposeOne(lesson, round, made, statements)) ?? failure;
      step.done();
    }
    return failure;
  }

  async function regenerate(
    previous: ImprovementRow,
    note: string,
  ): Promise<Result<string, string>> {
    const id = deps.id();
    const lesson = previous.lessonId ? repo.lesson(previous.lessonId) : null;
    if (!lesson) return err("教訓が見つかりません。");
    if (!isDiffImprovement(previous)) return err("改善案を作り直せません。");
    const diff = await git.diff(previous.repositoryPath, previous.baseCommit, previous.headCommit);
    const target = await repository(lesson.target, previous.projectId);
    if (target.isErr()) return err(target.error);
    if (!target.value) return err("直す先のリポジトリが設定されていません。");
    const drafted = await draft(
      {
        lesson,
        kind: previous.kind,
        revision: {
          title: previous.title,
          body: previous.body,
          diff: diff.unwrapOr(""),
          note,
        },
      },
      {},
      target.value,
      id,
    );
    if (drafted.isErr()) return err(drafted.error);
    if (!("row" in drafted.value)) return err("改善案を作れませんでした。");
    return finishRegenerate(previous, drafted.value.row, note);
  }

  function finishRegenerate(
    previous: ImprovementRow,
    next: ImprovementRow,
    note: string,
  ): Result<string, string> {
    repo.supersede(previous, next, note);
    deps.changed(next.id);
    deps.changed(previous.id);
    return ok(next.id);
  }

  return { propose, regenerate };
}
