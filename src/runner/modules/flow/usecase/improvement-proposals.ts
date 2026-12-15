import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { CompleteError } from "../../conversation/domain/agent-port";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  allowedSkips,
  checkIssueDraft,
  checkProposal,
  checkReview,
  commitMessage,
  criteriaPrompt,
  criteriaStages,
  day,
  editsPrompt,
  fileSelectionPrompt,
  improvementKind,
  improvementRow,
  insidePaths,
  isDiffImprovement,
  issueDraftPrompt,
  judgeWatch,
  parseFileSelection,
  parsePaths,
  proposalCriteria,
  proposalShape,
  reviewPrompt,
  revertBody,
  revertTitle,
  selectContents,
  skipEffect,
  skipReason,
  skipTitle,
  watchAction,
  type CriteriaRecord,
  type DiffImprovementRow,
  type Duplicate,
  type ImprovementRepository,
  type ImprovementRow,
  type LessonImprovementKind,
  type ProposalContext,
  type ProposalInput,
} from "../domain/improvements";
import { consolidationCriteria, extractionCriteria, type RecordedLesson } from "../domain/lessons";
import type { StepProgress } from "./lesson-round";
import { askLessons, type LessonDependencies } from "./lesson-queue";
import type {
  ImprovementSkip,
  ImprovementStage,
  IssueDraft,
  WatchResult,
} from "../../../../shared/api/improvements";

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

const criteriaTexts: Record<ImprovementStage, string> = {
  extract: extractionCriteria,
  consolidate: consolidationCriteria,
  propose: proposalCriteria,
};
const comparable = (row: ImprovementRow) => row.kind !== "revert" && row.kind !== "criteria";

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
    const open =
      lesson.target === "sukuna"
        ? repo
            .criteriaRows()
            .filter(
              (row) =>
                row.state === "applied" &&
                row.issue !== null &&
                row.issue.state !== "done" &&
                row.issue.state !== "withdrawn",
            )
        : [];
    return [...pool, ...open]
      .filter(
        (row) =>
          comparable(row) &&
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
      sukuna: repo.settings().sukunaProject !== null,
    };
  }

  function skipContext(
    shape: "diff" | "issue",
    lesson: RecordedLesson,
    found: ProposalContext,
    readPaths: ReadonlySet<string>,
  ) {
    return {
      allowed: allowedSkips(shape, lesson, found.sukuna),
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
                  skip: skipContext("diff", lesson, found, readPaths),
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

  function issueRow(
    id: string,
    lesson: Pick<RecordedLesson, "id">,
    kind: LessonImprovementKind,
    draft: IssueDraft,
  ) {
    return improvementRow({
      id,
      lessonId: lesson.id,
      kind,
      target: "sukuna",
      title: draft.title,
      body: draft.body,
      issueKind: draft.issueKind,
      issueBody: draft.issueBody,
      createdAt: now(),
    });
  }

  async function draftIssue(
    input: ProposalInput,
    round: Round,
    id: string,
    found?: ProposalContext,
  ): Promise<Result<Drafted, string>> {
    const ask = input.revision
      ? { ...lessons, repo: { ...lessons.repo, enabled: () => true }, round }
      : { ...lessons, round };
    const result = await askLessons(
      ask,
      "improvement_issue",
      issueDraftPrompt(input, found),
      (text) =>
        checkIssueDraft(
          text,
          found
            ? skipContext("issue", input.lesson, found, new Set())
            : { allowed: [], duplicates: [], readPaths: new Set() },
        ),
    );
    if (result.isErr()) return err(result.error.message);
    if ("skip" in result.value) return ok({ skip: result.value.skip });
    return ok({ row: issueRow(id, input.lesson, input.kind, result.value.draft) });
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

  function issueInput(lesson: RecordedLesson, kind: LessonImprovementKind): ProposalInput {
    return {
      lesson,
      kind,
      previousIssue: kind === "strengthen" ? repo.lessonIssue(lesson.id) : null,
      conversationKinds: repo.conversationKinds(lesson.evidence.map((item) => item.conversationId)),
    };
  }

  async function proposeOne(
    lesson: RecordedLesson,
    round: Round,
    made: ImprovementRow[],
    statements: ReadonlyMap<string, string>,
  ): Promise<string | null> {
    let kind = improvementKind(lesson);
    const shape = proposalShape(lesson.target);
    if (!kind || !shape) return null;
    const found = context(lesson, [...repo.list(["open", "failed"]), ...made], statements);
    const id = deps.id();
    let drafted: Result<Drafted, string>;
    if (shape === "issue") {
      const input = issueInput(lesson, kind);
      if (kind === "strengthen" && input.previousIssue === null) kind = input.kind = "add";
      drafted = await draftIssue(input, round, id, found).catch(() =>
        err("改善案を作れませんでした。"),
      );
    } else {
      const target = await repository(lesson.target, lesson.project?.id ?? null);
      if (target.isErr()) return `作業場所を作れませんでした: ${target.error}`;
      if (!target.value) return null;
      drafted = await draft({ lesson, kind }, round, target.value, id, found).catch(() =>
        err<Drafted, string>("改善案を作れませんでした。"),
      );
    }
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
    const diffRow = isDiffImprovement(row) ? row : null;
    const paths = diffRow
      ? await git.changedPaths(diffRow.repositoryPath, diffRow.baseCommit, diffRow.headCommit)
      : [];
    const contents = diffRow ? await defaultContents(diffRow, paths) : [];
    const diff = diffRow
      ? (await git.diff(diffRow.repositoryPath, diffRow.baseCommit, diffRow.headCommit)).unwrapOr(
          "",
        )
      : null;
    const found = context(
      lesson,
      pool.filter((other) => other.id !== row.id),
      statements,
    );
    const shape = diffRow ? "diff" : "issue";
    const skips = skipContext(shape, lesson, found, new Set(contents.map((item) => item.path)));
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
    if (diffRow) await git.deleteBranch(diffRow.repositoryPath, diffRow.branch);
    deps.changed(row.id);
  }

  async function propose(
    targets: RecordedLesson[],
    round: Round,
    step: StepProgress,
    review = false,
  ): Promise<string | null> {
    let failure: string | null = null;
    const reviewing = review
      ? repo.list(["open", "failed"]).filter((row) => comparable(row) && !row.checked)
      : [];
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

  function judgmentOf(row: ImprovementRow): CriteriaRecord {
    const lesson = row.lessonId ? repo.lesson(row.lessonId) : null;
    return {
      improvementId: row.id,
      judgment:
        row.state === "superseded"
          ? "regenerated"
          : row.rejectedBy === "ai"
            ? "excluded"
            : "rejected",
      category: row.rejectedBy === "ai" ? row.rejectCategory : null,
      note: (row.state === "superseded" ? row.revisionNote : row.rejectReason) ?? "",
      title: row.title,
      body: row.body,
      lesson: lesson
        ? {
            statement: lesson.statement,
            appliesWhen: lesson.appliesWhen,
            kind: lesson.kind,
            target: lesson.target,
          }
        : null,
    };
  }

  function parseDraft(text: string) {
    return checkIssueDraft(text, { allowed: [], duplicates: [], readPaths: new Set() }).andThen(
      (value) => ("draft" in value ? ok(value.draft) : err("issue の下書きの形で返してください。")),
    );
  }

  async function draftCriteria(
    stage: ImprovementStage,
    records: readonly ImprovementRow[],
    round: Round,
    revision?: { title: string; body: string; note: string },
  ): Promise<Result<IssueDraft, string>> {
    const oldest = Math.min(...records.map((record) => record.createdAt));
    const applied = repo
      .list(["applied"])
      .filter((row) => comparable(row) && row.createdAt >= oldest).length;
    const ask = revision
      ? { ...lessons, repo: { ...lessons.repo, enabled: () => true }, round }
      : { ...lessons, round };
    const result = await askLessons(
      ask,
      "improvement_criteria",
      criteriaPrompt({
        stage,
        criteria: criteriaTexts[stage],
        records: records.map(judgmentOf),
        applied,
        ...(revision ? { revision } : {}),
      }),
      parseDraft,
    );
    return result.mapErr((error) => error.message);
  }

  function criteriaRow(id: string, stage: ImprovementStage, draft: IssueDraft) {
    return improvementRow({
      id,
      kind: "criteria",
      target: "sukuna",
      stage,
      title: draft.title,
      body: draft.body,
      issueKind: draft.issueKind,
      issueBody: draft.issueBody,
      createdAt: now(),
    });
  }

  async function criteria(round: Round, step: StepProgress): Promise<string | null> {
    let failure: string | null = null;
    const targets = criteriaStages(repo.criteriaRows(), repo.settings().sukunaProject !== null);
    step.start(targets.length);
    for (const { stage, records } of targets) {
      if (round.limit || lessons.shutdown.aborted || !lessons.repo.enabled()) break;
      try {
        const drafted = await draftCriteria(stage, records, round);
        if (drafted.isErr()) {
          failure = `基準を直す案を作れませんでした: ${drafted.error}`;
          continue;
        }
        const id = deps.id();
        repo.saveCriteria(
          criteriaRow(id, stage, drafted.value),
          records.map((record) => record.id),
        );
        deps.changed(id);
      } catch {
        failure = "基準を直す案を作れませんでした。";
      } finally {
        step.done();
      }
    }
    return failure;
  }

  async function regenerate(
    previous: ImprovementRow,
    note: string,
  ): Promise<Result<string, string>> {
    if (previous.kind === "revert") return err("戻す改善案は作り直せません。");
    const id = deps.id();
    if (previous.kind === "criteria") {
      const records = repo
        .criteriaRows()
        .filter((row) => row.criteriaId === previous.id)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const drafted = await draftCriteria(
        previous.stage ?? "propose",
        records,
        {},
        {
          title: previous.title,
          body: previous.issueBody ?? previous.body,
          note,
        },
      );
      if (drafted.isErr()) return err(drafted.error);
      return finishRegenerate(
        previous,
        criteriaRow(id, previous.stage ?? "propose", drafted.value),
        note,
      );
    }
    const lesson = previous.lessonId ? repo.lesson(previous.lessonId) : null;
    if (!lesson) return err("教訓が見つかりません。");
    if (!isDiffImprovement(previous)) {
      const drafted = await draftIssue(
        {
          ...issueInput(lesson, previous.kind),
          revision: {
            title: previous.title,
            body: previous.body,
            diff: previous.issueBody ?? "",
            note,
          },
        },
        {},
        id,
      );
      if (drafted.isErr()) return err(drafted.error);
      if (!("row" in drafted.value)) return err("issue の下書きを作れませんでした。");
      return finishRegenerate(previous, drafted.value.row, note);
    }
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

  async function revert(
    applied: DiffImprovementRow,
    worsened: WatchResult["worsened"],
  ): Promise<Result<void, string>> {
    const id = deps.id();
    const target = { path: applied.repositoryPath, defaultBranch: applied.defaultBranch };
    const created = await withWorkspace(target, id, async (workspace, baseCommit) => {
      const body = revertBody(worsened);
      const title = revertTitle(applied.title);
      const head = await git.revert(
        workspace,
        applied.appliedCommit ?? applied.headCommit,
        commitMessage(title, body, applied.lessonId),
      );
      if (head.isErr()) return err(head.error.message);
      return ok<ImprovementRow, string>(
        improvementRow({
          id,
          lessonId: applied.lessonId,
          revertsId: applied.id,
          kind: "revert",
          target: applied.target,
          projectId: applied.projectId,
          repositoryPath: applied.repositoryPath,
          defaultBranch: applied.defaultBranch,
          branch: `sukuna/improve-${id}`,
          baseCommit,
          headCommit: head.value,
          title,
          body,
          createdAt: now(),
        }),
      );
    });
    if (created.isErr()) return err(created.error);
    repo.insert(created.value);
    deps.changed(id);
    return ok(undefined);
  }

  async function watch(round: Round, step: StepProgress): Promise<string | null> {
    let failure: string | null = null;
    const watched = repo
      .list(["applied"])
      .filter(isDiffImprovement)
      .filter((applied) => applied.kind !== "revert");
    step.start(watched.length);
    for (const applied of watched) {
      try {
        failure = (await watchOne(applied, round)) ?? failure;
      } finally {
        step.done();
      }
    }
    return failure;
  }

  async function watchOne(applied: DiffImprovementRow, round: Round): Promise<string | null> {
    if (round.limit || lessons.shutdown.aborted) return null;
    const at = now();
    const action = watchAction(applied, at);
    if (action === "none" || applied.appliedAt === null) return null;
    let result = applied.watchResult;
    if (action === "judge") {
      const range = (from: number, to: number) =>
        repo.metrics({
          from,
          to,
          projectId: applied.target === "project" ? applied.projectId : null,
        });
      result = judgeWatch(
        applied.appliedAt,
        at,
        range(applied.appliedAt - 7 * day, applied.appliedAt),
        range(applied.appliedAt, applied.appliedAt + 7 * day),
      );
    }
    if (!result) return null;
    let failure: string | null = null;
    if (result.worsened.length) {
      const reverted = await revert(applied, result.worsened);
      result = {
        ...result,
        revertError: reverted.isErr() ? reverted.error.split("\n")[0]! : null,
      };
      if (reverted.isErr()) failure = `戻す改善案を作れませんでした: ${result.revertError}`;
    }
    repo.update(applied.id, { watchResult: result, updatedAt: at });
    deps.changed(applied.id);
    return failure;
  }

  return { propose, regenerate, criteria, watch };
}
