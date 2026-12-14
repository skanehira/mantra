import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { CompleteError } from "../../conversation/domain/agent-port";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  checkProposal,
  commitMessage,
  day,
  editsPrompt,
  fileSelectionPrompt,
  improvementKind,
  insidePaths,
  judgeWatch,
  parseFileSelection,
  parsePaths,
  revertBody,
  revertTitle,
  selectContents,
  watchAction,
  type ImprovementRepository,
  type ImprovementRow,
  type ProposalInput,
} from "../domain/improvements";
import type { RecordedLesson } from "../domain/lessons";
import type { StepProgress } from "./lesson-round";
import { askLessons, type LessonDependencies } from "./lesson-queue";
import type { WatchResult } from "../../../../shared/api/improvements";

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
    if (target === "none") return ok(null);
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
      kept = result.isOk();
      return result;
    } finally {
      await git.removeWorkspace(target.path, workspace);
      if (!kept) await git.deleteBranch(target.path, branch);
    }
  }

  async function draft(
    input: ProposalInput,
    round: Round,
    target: Repository,
    id: string,
  ): Promise<Result<ImprovementRow, string>> {
    const { lesson, kind } = input;
    const paths = lesson.target === "personal" ? parsePaths(repo.settings().personalPaths) : [];
    const ask = input.revision
      ? { ...lessons, repo: { ...lessons.repo, enabled: () => true }, round }
      : { ...lessons, round };
    return withWorkspace(target, id, async (workspace, baseCommit) => {
      const listed = await git.listFiles(workspace);
      if (listed.isErr()) return err(listed.error.message);
      const files = listed.value.filter((file) => insidePaths(file.path, paths));
      const tracked = new Set(files.map((file) => file.path));
      const selected = await askLessons(
        ask,
        "improvement_files",
        fileSelectionPrompt(input, files),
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
      const checked = await askLessons(
        ask,
        "improvement_edits",
        editsPrompt(input, files, contents),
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
          return checkProposal(text, attempt, {
            target: lesson.target as ImprovementRow["target"],
            paths,
            read: (path) => read.get(path) ?? null,
          });
        },
      );
      if (checked.isErr()) return err(checked.error.message);
      const { proposal, changes } = checked.value;
      const committed = await git.commit(
        workspace,
        new Map([...changes].map(([path, { after }]) => [path, after])),
        commitMessage(proposal.title, proposal.body, lesson.id),
      );
      if (committed.isErr()) return err(committed.error.message);
      const at = now();
      return ok({
        id,
        lessonId: lesson.id,
        revertsId: null,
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
        state: "open",
        appliedCommit: null,
        appliedAt: null,
        strength: null,
        rejectReason: null,
        revisionNote: null,
        replacedBy: null,
        error: null,
        watchResult: null,
        regeneratingSince: null,
        createdAt: at,
        updatedAt: at,
      });
    });
  }

  async function proposeOne(lesson: RecordedLesson, round: Round): Promise<string | null> {
    const kind = improvementKind(lesson);
    if (!kind) return null;
    const target = await repository(lesson.target, lesson.project?.id ?? null);
    if (target.isErr()) return `作業場所を作れませんでした: ${target.error}`;
    if (!target.value) return null;
    const id = deps.id();
    const drafted = await draft({ lesson, kind }, round, target.value, id).catch(() =>
      err<ImprovementRow, string>("改善案を作れませんでした。"),
    );
    if (drafted.isErr()) return drafted.error;
    repo.insert(drafted.value);
    deps.changed(id);
    return null;
  }

  async function propose(
    targets: RecordedLesson[],
    round: Round,
    step: StepProgress,
  ): Promise<string | null> {
    let failure: string | null = null;
    step.start(targets.length);
    for (const lesson of targets) {
      if (round.limit || lessons.shutdown.aborted || !lessons.repo.enabled()) break;
      failure = (await proposeOne(lesson, round)) ?? failure;
      step.done();
    }
    return failure;
  }

  async function regenerate(
    previous: ImprovementRow,
    note: string,
  ): Promise<Result<string, string>> {
    const lesson = repo.lesson(previous.lessonId);
    if (!lesson || previous.kind === "revert") return err("教訓が見つかりません。");
    const diff = await git.diff(previous.repositoryPath, previous.baseCommit, previous.headCommit);
    const target = await repository(lesson.target, previous.projectId);
    if (target.isErr()) return err(target.error);
    if (!target.value) return err("直す先のリポジトリが設定されていません。");
    const id = deps.id();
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
    repo.supersede(previous, drafted.value, note);
    deps.changed(id);
    deps.changed(previous.id);
    return ok(id);
  }

  async function revert(
    applied: ImprovementRow,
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
      const at = now();
      return ok<ImprovementRow, string>({
        ...applied,
        id,
        revertsId: applied.id,
        kind: "revert",
        branch: `sukuna/improve-${id}`,
        baseCommit,
        headCommit: head.value,
        title,
        body,
        loosensVerification: false,
        justification: null,
        state: "open",
        appliedCommit: null,
        appliedAt: null,
        strength: null,
        rejectReason: null,
        revisionNote: null,
        replacedBy: null,
        error: null,
        watchResult: null,
        regeneratingSince: null,
        createdAt: at,
        updatedAt: at,
      });
    });
    if (created.isErr()) return err(created.error);
    repo.insert(created.value);
    deps.changed(id);
    return ok(undefined);
  }

  async function watch(round: Round, step: StepProgress): Promise<string | null> {
    let failure: string | null = null;
    const watched = repo.list(["applied"]).filter((applied) => applied.kind !== "revert");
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

  async function watchOne(applied: ImprovementRow, round: Round): Promise<string | null> {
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

  return { propose, regenerate, watch };
}
