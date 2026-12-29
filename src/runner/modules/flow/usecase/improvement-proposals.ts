import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import { commitBackground } from "../../../../shared/improvements/background";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type {
  ImprovementGroupAction,
  ImprovementSkip,
  ImprovementTarget,
} from "../../../../shared/api/improvements";
import {
  checkCriteriaOutcome,
  checkProposal,
  commitMessage,
  criteriaPath,
  criteriaPrompt,
  editablePath,
  editableRange,
  editsPrompt,
  groupingPrompt,
  hasFlaggedEvidence,
  insidePaths,
  overlappingPaths,
  parsePaths,
  readableRange,
  skipEffect,
  skipReason,
  truncateCriteria,
  validateGrouping,
  type GroupingExisting,
  type GroupingLesson,
  type ImprovementRepository,
  type ImprovementRow,
  type FileChanges,
  type ProposalContext,
  type SkipContext,
} from "../domain/improvements";
import type { CriteriaOutcome } from "../../../../shared/api/improvements";

type CriteriaChangeOutcome = Extract<CriteriaOutcome, { change: true }> & {
  changes: FileChanges;
};
import type { RecordedLesson } from "../domain/lessons";
import type { StepProgress } from "./lesson-round";
import type { LessonDependencies } from "./lesson-queue";
import type { ImprovementSessionRunner } from "./improvement-session";
import { workspacePrompt, workspaceRoots, type WorkspaceScope } from "./improvement-workspace";

export type ProposalDependencies = {
  lessons: Omit<LessonDependencies, "round">;
  session: ImprovementSessionRunner;
  improvements: ImprovementRepository;
  git: ImprovementGit;
  id: () => string;
  state: string;
  appRepository: string;
  harnessAvailable: () => boolean;
  changed: (id: string) => void;
  stateChanged: () => void;
  rebasing?: ReadonlySet<string>;
};

type Round = NonNullable<LessonDependencies["round"]>;
type Repository = { path: string; defaultBranch: string };
type DraftOutcome =
  | { kind: "proposal"; improvement: ImprovementRow; lessonIds: string[] }
  | { kind: "skip"; skip: ImprovementSkip }
  | { kind: "defer" };

function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export function createImprovementProposals(deps: ProposalDependencies) {
  const { improvements: repo, git, lessons, session } = deps;
  const now = () => lessons.clock.now();
  const gitQueues = new Map<string, Promise<unknown>>();
  const reservations = new Map<string, Set<string>>();

  function serializedGit<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = gitQueues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    gitQueues.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  function existingPool(target: ImprovementTarget, projectId: string | null) {
    return repo
      .existing()
      .filter(
        (row) =>
          row.source === "lessons" &&
          (row.state === "open" || row.state === "adopted") &&
          row.target === target &&
          (target !== "project" || row.projectId === projectId),
      );
  }

  function existingFilesNow(repositoryPath: string, exclude?: string) {
    return repo
      .existing()
      .filter((row) => row.repositoryPath === repositoryPath && row.id !== exclude)
      .flatMap((row) => row.files);
  }

  function reservedPaths(repositoryPath: string) {
    return reservations.get(repositoryPath) ?? new Set<string>();
  }

  function reserve(repositoryPath: string, paths: readonly string[]) {
    const set = reservations.get(repositoryPath) ?? new Set<string>();
    for (const path of paths) set.add(path);
    reservations.set(repositoryPath, set);
  }

  function releaseReservation(repositoryPath: string, paths: readonly string[]) {
    const set = reservations.get(repositoryPath);
    if (!set) return;
    for (const path of paths) set.delete(path);
    if (set.size === 0) reservations.delete(repositoryPath);
  }

  async function repository(
    target: ImprovementTarget,
    projectId: string | null,
  ): Promise<Result<Repository | null, string>> {
    if (target === "project") {
      const project = projectId ? repo.project(projectId) : null;
      if (!project || project.removedAt !== null) return ok(null);
      return ok({ path: project.path, defaultBranch: project.defaultBranch });
    }
    if (target === "harness" || target === "app") {
      if (!deps.harnessAvailable()) return ok(null);
      const branch = await serializedGit(deps.appRepository, () =>
        git.defaultBranch(deps.appRepository),
      );
      if (branch.isErr()) return err(branch.error.message);
      return ok({ path: deps.appRepository, defaultBranch: branch.value });
    }
    if (target !== "personal") return ok(null);
    const settings = repo.settings();
    const configured = settings.personalRepository;
    if (!configured) return ok(null);
    const cloned = await serializedGit(`${target}:${configured}`, () =>
      git.clone({ target, repository: configured }),
    );
    if (cloned.isErr()) return err(cloned.error.message);
    const branch = await serializedGit(cloned.value, () => git.defaultBranch(cloned.value));
    if (branch.isErr()) return err(branch.error.message);
    return ok({ path: cloned.value, defaultBranch: branch.value });
  }

  async function readAtTip(
    repositoryPath: string,
    defaultBranch: string,
    path: string,
  ): Promise<Result<{ tip: string; content: string }, string>> {
    const fetched = await serializedGit(repositoryPath, () =>
      git.fetchTip(repositoryPath, defaultBranch),
    );
    if (fetched.isErr()) return err(fetched.error.message);
    const workspace = join(deps.state, "improvements", "worktrees", `read-${deps.id()}`);
    const added = await serializedGit(repositoryPath, () =>
      git.addWorkspace({
        repositoryPath,
        path: workspace,
        commit: fetched.value.tip,
      }),
    );
    if (added.isErr()) return err(added.error.message);
    try {
      const content = await serializedGit(repositoryPath, () => git.readFile(workspace, path));
      if (content === null) return err("改善案を作る基準のファイルを読めませんでした。");
      return ok({ tip: fetched.value.tip, content });
    } finally {
      await serializedGit(repositoryPath, () => git.removeWorkspace(repositoryPath, workspace));
    }
  }

  async function loadCriteria(): Promise<
    Result<{ repository: Repository; tip: string; text: string }, string>
  > {
    const branch = await serializedGit(deps.appRepository, () =>
      git.defaultBranch(deps.appRepository),
    );
    if (branch.isErr()) return err("改善案を作る基準のファイルを読めませんでした。");
    const repository = { path: deps.appRepository, defaultBranch: branch.value };
    const read = await readAtTip(repository.path, repository.defaultBranch, criteriaPath);
    if (read.isErr()) return err(read.error);
    return ok({
      repository,
      tip: read.value.tip,
      text: truncateCriteria(read.value.content),
    });
  }

  async function withWorkspace<T>(
    repository: Repository,
    workspaceId: string,
    commit: string,
    work: (workspace: string) => Promise<Result<T, string>>,
    scope?: WorkspaceScope,
  ): Promise<Result<T, string>> {
    const workspace = join(deps.state, "improvements", "worktrees", workspaceId);
    let added = await serializedGit(repository.path, () =>
      git.addWorkspace({
        repositoryPath: repository.path,
        path: workspace,
        commit,
      }),
    );
    if (added.isErr()) {
      await serializedGit(repository.path, () => git.removeWorkspace(repository.path, workspace));
      added = await serializedGit(repository.path, () =>
        git.addWorkspace({ repositoryPath: repository.path, path: workspace, commit }),
      );
    }
    if (added.isErr()) return err(`作業場所を作れませんでした: ${added.error.message}`);
    try {
      if (scope?.target === "personal" && scope.personalPaths.length > 0) {
        const sparse = await serializedGit(repository.path, () =>
          git.sparseCheckout(workspace, scope.personalPaths),
        );
        if (sparse.isErr()) return err(`作業場所を作れませんでした: ${sparse.error.message}`);
      }
      return await work(workspace);
    } finally {
      await serializedGit(repository.path, () => git.removeWorkspace(repository.path, workspace));
    }
  }

  async function draft(options: {
    id: string;
    attach?: ImprovementRow;
    repository: Repository;
    lessons: RecordedLesson[];
    allLessons: RecordedLesson[];
    target: ImprovementTarget;
    projectId: string | null;
    projectName: string | null;
    criteria: string;
    personalPaths: string[];
    round: Round;
  }): Promise<Result<DraftOutcome, string>> {
    const {
      id,
      attach,
      repository: repoDir,
      lessons: targetLessons,
      allLessons,
      criteria,
    } = options;
    const attachMode = attach !== undefined;
    const branch = attach?.branch ?? `mantra/improve-${id}`;
    const scope: WorkspaceScope = {
      target: options.target,
      personalPaths: options.personalPaths,
    };
    const paths =
      options.target === "personal"
        ? options.personalPaths
        : options.target === "harness"
          ? ["harness"]
          : [];
    const fetched = await serializedGit(repoDir.path, () =>
      git.fetchTip(repoDir.path, repoDir.defaultBranch),
    );
    if (fetched.isErr()) return err(fetched.error.message);
    const tip = fetched.value.tip;
    const context: ProposalContext = {
      criteria,
      lessons: allLessons,
      target: options.target,
      projectName: options.projectName,
      personalPaths: paths,
      source: "lessons",
      existingFiles: existingFilesNow(repoDir.path, attach?.id),
    };
    const flagged = hasFlaggedEvidence(targetLessons);
    const ruleExistsAllowed = !attachMode && !flagged;
    const editable = editableRange(options.target, "lessons", options.personalPaths, paths);
    const readable = readableRange(options.target, options.personalPaths);
    return withWorkspace(
      repoDir,
      id,
      tip,
      async (workspace): Promise<Result<DraftOutcome, string>> => {
        const existingFiles = existingFilesNow(repoDir.path, attach?.id);
        const checked = await session.run({
          purpose: "improvement_edits",
          cwd: workspace,
          roots: workspaceRoots(workspace, scope),
          context: {
            improvementId: attach?.id ?? id,
            projectId: options.target === "project" ? (options.projectId ?? "") : "",
          },
          round: options.round,
          requireEnabled: !options.round.allowStopped,
          saved: null,
          freshPrompt: editsPrompt(
            { ...context, existingFiles },
            workspacePrompt(workspace, scope, { editable, readable }),
            ruleExistsAllowed,
          ),
          resumePrompt: "",
          validate: async (text, attempt) => {
            const read = new Map<string, string | null>();
            try {
              const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
              for (const edit of Array.isArray(value.edits) ? value.edits : [])
                if (typeof edit?.path === "string") {
                  const path = edit.path;
                  read.set(
                    path,
                    await serializedGit(repoDir.path, () => git.readFile(workspace, path)),
                  );
                }
            } catch {
              read.clear();
            }
            let readPaths = new Set<string>();
            if (ruleExistsAllowed) {
              try {
                const value = JSON.parse(text) as {
                  skip?: unknown;
                  path?: unknown;
                  edits?: unknown;
                };
                if (
                  value &&
                  value.skip === "rule_exists" &&
                  !("edits" in value) &&
                  typeof value.path === "string"
                ) {
                  const candidate = value.path;
                  const safe =
                    !candidate.startsWith("/") &&
                    !candidate.split("/").some((part) => part === ".." || part === "");
                  const readablePath =
                    options.target !== "personal" || insidePaths(candidate, paths);
                  if (
                    safe &&
                    readablePath &&
                    (await serializedGit(repoDir.path, () =>
                      git.readFile(workspace, candidate),
                    )) !== null
                  )
                    readPaths = new Set([candidate]);
                }
              } catch {
                readPaths = new Set();
              }
            }
            const skipContext: SkipContext | undefined = ruleExistsAllowed
              ? { allowed: ["rule_exists"], duplicates: [], readPaths }
              : undefined;
            const result = checkProposal(text, attempt, {
              target: options.target,
              paths,
              read: (path) => read.get(path) ?? null,
              ...(skipContext ? { skip: skipContext } : {}),
            });
            if (result.isErr()) return result;
            if ("skip" in result.value) return ok(result.value);
            const changed = [...result.value.changes.keys()];
            const overlap = overlappingPaths(changed, existingFilesNow(repoDir.path, attach?.id));
            if (overlap.length > 0)
              return err(
                `変えるファイルが、ほかのレビュー待ちの案と同じです: ${overlap.join(", ")}`,
              );
            if (options.target === "personal" || options.target === "harness") {
              const outside = changed.filter((path) => !editablePath(options.target, path, paths));
              if (outside.length > 0)
                return err(
                  options.target === "harness"
                    ? `ハーネスの原本の外や生成物は変えられません: ${outside.join(", ")}`
                    : `対象のパスの外のファイルは変えられません: ${outside.join(", ")}`,
                );
            }
            return ok(result.value);
          },
        });
        if (checked.isErr()) return err(checked.error.message);
        if ("skip" in checked.value) return ok({ kind: "skip", skip: checked.value.skip });
        const { proposal, changes } = checked.value;
        const draftPaths = [...changes.keys()];
        const preOverlap = overlappingPaths(draftPaths, [...reservedPaths(repoDir.path)]);
        if (preOverlap.length > 0) {
          deps.lessons.log(
            `変えるファイルが他の操作の予約と重なったため、案を保存せずに次の回に回します: ${preOverlap.join(", ")}`,
          );
          return ok({ kind: "defer" });
        }
        reserve(repoDir.path, draftPaths);
        try {
          const background = commitBackground({
            source: "lessons",
            lessons: allLessons.map((lesson) => ({
              id: lesson.id,
              statement: lesson.statement,
              appliesWhen: lesson.appliesWhen,
              createdAt: lesson.createdAt,
            })),
            judgments: [],
          });
          const committed = await serializedGit(repoDir.path, () =>
            git.commit(
              workspace,
              new Map([...changes].map(([path, { after }]) => [path, after])),
              commitMessage({
                title: proposal.title,
                body: proposal.body,
                commitType: proposal.commitType,
                changeType: proposal.changeType,
                background: background === "" ? null : background,
                reasons: [],
              }),
            ),
          );
          if (committed.isErr()) return err(committed.error.message);
          const headCommit = committed.value;
          const changedPathsResult = await serializedGit(repoDir.path, () =>
            git.changedPaths(repoDir.path, tip, headCommit),
          );
          if (changedPathsResult.isErr()) return err(changedPathsResult.error.message);
          const changedPaths = changedPathsResult.value;
          if (changedPaths.length === 0) return err("差分が空です。");
          const saveOverlap = overlappingPaths(
            draftPaths,
            existingFilesNow(repoDir.path, attach?.id),
          );
          if (saveOverlap.length > 0) {
            deps.lessons.log(
              `変えるファイルがほかのレビュー待ちの案と重なったため、案を保存せずに次の回に回します: ${saveOverlap.join(", ")}`,
            );
            return ok({ kind: "defer" });
          }
          if (attach) {
            const current = repo.get(attach.id);
            const busy = repo.items(attach.id).some((item) => item.replyingSince !== null);
            if (!current || current.state !== "open" || busy || deps.rebasing?.has(attach.id))
              return ok({ kind: "defer" });
          }
          const updatedBranch = await serializedGit(repoDir.path, () =>
            git.updateBranch(repoDir.path, branch, headCommit),
          );
          if (updatedBranch.isErr()) return err(updatedBranch.error.message);
          const at = now();
          let saved: ImprovementRow;
          if (attach) {
            saved = {
              ...attach,
              title: proposal.title,
              body: proposal.body,
              commitType: proposal.commitType,
              changeType: proposal.changeType,
              loosensVerification: proposal.loosensVerification,
              justification: proposal.justification,
              baseCommit: tip,
              headCommit,
              appliedCommit: null,
              state: "open",
              updatedAt: at,
            };
            repo.transaction(() => {
              repo.update(attach.id, {
                title: saved.title,
                body: saved.body,
                commitType: saved.commitType,
                changeType: saved.changeType,
                loosensVerification: saved.loosensVerification,
                justification: saved.justification,
                baseCommit: tip,
                headCommit,
                appliedCommit: null,
                state: "open",
                updatedAt: at,
              });
              repo.addLessons(
                attach.id,
                targetLessons.map((lesson) => lesson.id),
              );
              repo.syncItemPaths(attach.id, changedPaths, at, deps.id);
              for (const item of repo.items(attach.id))
                repo.updateItem(item.id, { error: null, updatedAt: at });
              repo.addEvent({
                improvementId: attach.id,
                at,
                kind: "lessons_added",
                count: targetLessons.length,
              });
            });
          } else {
            saved = {
              id,
              source: "lessons",
              target: options.target,
              projectId: options.projectId,
              repositoryPath: repoDir.path,
              defaultBranch: repoDir.defaultBranch,
              branch,
              baseCommit: tip,
              headCommit,
              title: proposal.title,
              body: proposal.body,
              commitType: proposal.commitType,
              changeType: proposal.changeType,
              loosensVerification: proposal.loosensVerification,
              justification: proposal.justification,
              judgments: null,
              state: "open",
              rejectReason: null,
              appliedCommit: null,
              appliedAt: null,
              createdAt: at,
              updatedAt: at,
            };
            repo.transaction(() => {
              repo.insert(saved);
              repo.addLessons(
                id,
                targetLessons.map((lesson) => lesson.id),
              );
              repo.syncItemPaths(id, changedPaths, at, deps.id);
              repo.addEvent({
                improvementId: id,
                at,
                kind: "created",
                count: targetLessons.length,
              });
            });
          }
          return ok({
            kind: "proposal" as const,
            improvement: saved,
            lessonIds: targetLessons.map((lesson) => lesson.id),
          });
        } finally {
          releaseReservation(repoDir.path, draftPaths);
        }
      },
      scope,
    );
  }

  function groupingLesson(lesson: RecordedLesson): GroupingLesson {
    const projectNames = repo.evidenceProjectNames(lesson.id);
    return {
      id: lesson.id,
      statement: lesson.statement,
      appliesWhen: lesson.appliesWhen,
      kind: lesson.kind,
      ruleStatus: lesson.ruleStatus,
      direction: lesson.direction,
      firstFailedStage: lesson.firstFailedStage,
      strength: lesson.strength,
      target: lesson.target as GroupingLesson["target"],
      projectId: lesson.project?.id ?? null,
      flagged: hasFlaggedEvidence([lesson]),
      evidence: lesson.evidence.map((item, index) => ({
        note: item.note,
        flagged: item.flagged,
        project: projectNames[index] ?? null,
      })),
    };
  }

  async function reviewCriteria(
    criteria: { repository: Repository; tip: string; text: string },
    round: Round,
  ): Promise<string | null> {
    const checkedAt = lessons.repo.state().criteriaCheckedAt;
    const judgments = repo.newRejections(checkedAt);
    if (judgments.length === 0) return null;
    const newest = Math.max(...judgments.map((item) => item.rejectedAt));
    const id = deps.id();
    const branch = `mantra/improve-${id}`;
    const fetched = await serializedGit(criteria.repository.path, () =>
      git.fetchTip(criteria.repository.path, criteria.repository.defaultBranch),
    );
    if (fetched.isErr()) return fetched.error.message;
    const tip = fetched.value.tip;
    const scope: WorkspaceScope = { target: "app", personalPaths: [] };
    const result = await withWorkspace(
      criteria.repository,
      id,
      tip,
      async (
        workspace,
      ): Promise<
        Result<
          | { change: false }
          | {
              change: true;
              outcome: CriteriaChangeOutcome;
              headCommit: string;
            },
          string
        >
      > => {
        const current = await serializedGit(criteria.repository.path, () =>
          git.readFile(workspace, criteriaPath),
        );
        if (current === null) return err("改善案を作る基準のファイルを読めませんでした。");
        const checked = await session.run({
          purpose: "criteria_update",
          cwd: workspace,
          roots: [workspace],
          context: { improvementId: "", projectId: "" },
          round,
          requireEnabled: !round.allowStopped,
          saved: null,
          freshPrompt: criteriaPrompt(
            truncateCriteria(current),
            judgments,
            workspacePrompt(workspace, scope, {
              editable: criteriaPath,
              readable: "リポジトリ全体",
            }),
          ),
          resumePrompt: "",
          validate: (text) =>
            checkCriteriaOutcome(text, (path) => (path === criteriaPath ? current : null)),
        });
        if (checked.isErr()) return err(checked.error.message);
        const outcome = checked.value;
        if (!outcome.change) return ok({ change: false as const });
        const changes = new Map<string, string | null>();
        for (const [path, change] of outcome.changes) changes.set(path, change.after);
        if (changes.size === 0) return err("差分が空です。");
        const background = commitBackground({
          source: "criteria",
          lessons: [],
          judgments: judgments.map((judgment) => ({
            title: judgment.title,
            reason: judgment.reason,
          })),
        });
        const committed = await serializedGit(criteria.repository.path, () =>
          git.commit(
            workspace,
            changes,
            commitMessage({
              title: outcome.title,
              body: outcome.body,
              commitType: outcome.commitType,
              changeType: outcome.changeType,
              background: background === "" ? null : background,
              reasons: [],
            }),
          ),
        );
        if (committed.isErr()) return err(committed.error.message);
        return ok({ change: true as const, outcome, headCommit: committed.value });
      },
    );
    if (result.isErr()) return result.error;
    if (!result.value.change) {
      const state = lessons.repo.state();
      lessons.repo.writeState({ ...state, criteriaCheckedAt: newest });
      round.events?.({ step: "propose", kind: "criteria_unchanged" });
      deps.stateChanged();
      return null;
    }
    const { outcome, headCommit } = result.value;
    const changedPathsResult = await serializedGit(criteria.repository.path, () =>
      git.changedPaths(criteria.repository.path, tip, headCommit),
    );
    if (changedPathsResult.isErr()) return changedPathsResult.error.message;
    const changedPaths = changedPathsResult.value;
    if (changedPaths.length === 0) return "差分が空です。";
    const updatedBranch = await serializedGit(criteria.repository.path, () =>
      git.updateBranch(criteria.repository.path, branch, headCommit),
    );
    if (updatedBranch.isErr()) return updatedBranch.error.message;
    const at = now();
    const row: ImprovementRow = {
      id,
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: criteria.repository.path,
      defaultBranch: criteria.repository.defaultBranch,
      branch,
      baseCommit: tip,
      headCommit,
      title: outcome.title,
      body: outcome.body,
      commitType: outcome.commitType,
      changeType: outcome.changeType,
      loosensVerification: false,
      justification: null,
      judgments,
      state: "open",
      rejectReason: null,
      appliedCommit: null,
      appliedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    repo.transaction(() => {
      repo.insert(row);
      repo.syncItemPaths(id, changedPaths, at, deps.id);
      repo.addEvent({ improvementId: id, at, kind: "created", count: null });
    });
    const state = lessons.repo.state();
    lessons.repo.writeState({ ...state, criteriaCheckedAt: newest });
    round.events?.({
      step: "propose",
      kind: "criteria_changed",
      refId: id,
      subject: outcome.title,
    });
    deps.changed(id);
    deps.stateChanged();
    return null;
  }

  async function propose(
    targets: RecordedLesson[],
    round: Round,
    step: StepProgress,
  ): Promise<string | null> {
    const criteriaResult = await loadCriteria();
    if (criteriaResult.isErr()) {
      round.events?.({ step: "propose", kind: "proposal_failed", detail: criteriaResult.error });
      return criteriaResult.error;
    }
    const criteria = criteriaResult.value;
    const newJudgments = repo.newRejections(lessons.repo.state().criteriaCheckedAt);
    step.start(targets.length + (newJudgments.length > 0 ? 1 : 0));
    let failure: string | null = null;
    const stopped = () =>
      !!round.limit ||
      deps.lessons.shutdown.aborted ||
      (!round.allowStopped && !deps.lessons.repo.enabled());
    const limit = createLimiter(3);
    const attachQueues = new Map<string, Promise<unknown>>();
    const groups = new Map<string, RecordedLesson[]>();
    const sorted = [...targets].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );
    for (const lesson of sorted) {
      const key = `${lesson.target}\0${lesson.project?.id ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), lesson]);
    }

    function executeAction(
      action: ImprovementGroupAction,
      group: RecordedLesson[],
      repositoryValue: Repository,
      target: ImprovementTarget,
      projectId: string | null,
      projectName: string | null,
      personalPaths: string[],
    ): Promise<void> {
      const count = action.op === "skip" ? 1 : action.lessons.length;
      const work = async () => {
        try {
          if (action.op === "skip") {
            const lessonById = new Map(group.map((lesson) => [lesson.id, lesson]));
            const lesson = lessonById.get(action.lesson)!;
            const skip = {
              skip: action.skip,
              duplicateOf: action.duplicateOf,
              path: action.path,
              reason: action.reason,
            };
            const effect = skipEffect(
              skip,
              repo.evidenceProjects(lesson.id).map((item) => item.id),
            );
            const at = now();
            repo.transaction(() => repo.excludeLesson(lesson.id, effect, at));
            deps.lessons.log(`教訓 ${lesson.id} を除外しました: ${skipReason(skip)}`);
            round.events?.({
              step: "propose",
              kind: "lesson_skipped",
              refId: lesson.id,
              subject: lesson.statement,
              detail: skipReason(skip),
            });
            return;
          }
          const lessonById = new Map(group.map((lesson) => [lesson.id, lesson]));
          if (action.op === "attach") {
            const targetImprovement = existingPool(target, projectId).find(
              (row) => row.id === action.improvement && row.attachable,
            );
            if (!targetImprovement) return;
            const newLessons = action.lessons
              .map((id) => lessonById.get(id))
              .filter((lesson): lesson is RecordedLesson => lesson !== undefined);
            const existingLessonIds = repo.lessonIds(targetImprovement.id);
            const allLessons = [
              ...existingLessonIds
                .map((id) => repo.lesson(id))
                .filter((lesson): lesson is RecordedLesson => lesson !== null),
              ...newLessons,
            ];
            const drafted = await draft({
              id: deps.id(),
              attach: targetImprovement,
              repository: repositoryValue,
              lessons: newLessons,
              allLessons,
              target,
              projectId,
              projectName,
              criteria: criteria.text,
              personalPaths,
              round,
            }).catch(() => err("改善案を作れませんでした。"));
            if (drafted.isErr()) {
              failure ??= drafted.error;
              round.events?.({
                step: "propose",
                kind: "proposal_failed",
                subject: newLessons[0]?.statement ?? "",
                count: newLessons.length,
                detail: drafted.error,
              });
            } else if (drafted.value.kind === "proposal") {
              deps.changed(targetImprovement.id);
              round.events?.({
                step: "propose",
                kind: "proposal_attached",
                refId: drafted.value.improvement.id,
                subject: drafted.value.improvement.title,
                count: drafted.value.lessonIds.length,
              });
            } else if (drafted.value.kind === "skip") {
              const at = now();
              repo.transaction(() => {
                for (const lesson of newLessons)
                  repo.excludeLesson(lesson.id, { kind: "dismiss" }, at);
              });
              for (const lesson of newLessons)
                round.events?.({
                  step: "propose",
                  kind: "lesson_skipped",
                  refId: lesson.id,
                  subject: lesson.statement,
                  detail: skipReason(drafted.value.skip),
                });
            }
            return;
          }
          const newLessons = action.lessons
            .map((id) => lessonById.get(id))
            .filter((lesson): lesson is RecordedLesson => lesson !== undefined);
          const id = deps.id();
          const drafted = await draft({
            id,
            repository: repositoryValue,
            lessons: newLessons,
            allLessons: newLessons,
            target,
            projectId,
            projectName,
            criteria: criteria.text,
            personalPaths,
            round,
          }).catch(() => err("改善案を作れませんでした。"));
          if (drafted.isErr()) {
            failure ??= drafted.error;
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject: newLessons[0]?.statement ?? "",
              count: newLessons.length,
              detail: drafted.error,
            });
          } else if (drafted.value.kind === "proposal") {
            deps.changed(id);
            round.events?.({
              step: "propose",
              kind: "proposal_created",
              refId: drafted.value.improvement.id,
              subject: drafted.value.improvement.title,
              count: drafted.value.lessonIds.length,
            });
          } else if (drafted.value.kind === "skip") {
            const at = now();
            repo.transaction(() => {
              for (const lesson of newLessons)
                repo.excludeLesson(lesson.id, { kind: "dismiss" }, at);
            });
            for (const lesson of newLessons)
              round.events?.({
                step: "propose",
                kind: "lesson_skipped",
                refId: lesson.id,
                subject: lesson.statement,
                detail: skipReason(drafted.value.skip),
              });
          }
        } finally {
          for (let i = 0; i < count; i++) step.done();
        }
      };
      const run = () =>
        limit(() => work()).catch(() => {
          failure ??= "改善案を作れませんでした。";
          if (action.op !== "skip") {
            const subject =
              group.find((lesson) => lesson.id === action.lessons[0])?.statement ?? "";
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject,
              count: action.lessons.length,
              detail: "改善案を作れませんでした。",
            });
          }
        });
      if (action.op === "attach") {
        const previous = attachQueues.get(action.improvement) ?? Promise.resolve();
        const next = previous.then(run, run);
        attachQueues.set(
          action.improvement,
          next.catch(() => undefined),
        );
        return next;
      }
      return run();
    }

    async function processTarget(lessonsInTarget: RecordedLesson[]) {
      const first = lessonsInTarget[0]!;
      const target = first.target as GroupingLesson["target"];
      const projectId = first.project?.id ?? null;
      const projectName = first.project?.name ?? null;
      const personalPaths = parsePaths(repo.settings().personalPaths);
      for (let index = 0; index < lessonsInTarget.length; index += 100) {
        const group = lessonsInTarget.slice(index, index + 100);
        if (stopped()) {
          for (const _ of group) step.done();
          continue;
        }
        let repositoryValue: Repository | null = null;
        try {
          const repositoryResult = await repository(target, projectId);
          if (repositoryResult.isErr()) {
            const detail = `作業場所を作れませんでした: ${repositoryResult.error}`;
            failure ??= detail;
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject: group[0]?.statement ?? "",
              count: group.length,
              detail,
            });
            for (const _ of group) step.done();
            continue;
          }
          repositoryValue = repositoryResult.value;
          if (!repositoryValue) {
            for (const lesson of group) round.skippedForSettings?.(lesson.id);
            for (const _ of group) step.done();
            continue;
          }
          const targetRepository = repositoryValue;
          const existingForPrompt: GroupingExisting[] = existingPool(target, projectId).map(
            (row) => ({
              id: row.id,
              title: row.title,
              body: row.body,
              target: row.target,
              projectId: row.projectId,
              lessons: row.lessons,
              files: row.files,
              attachable: row.attachable,
            }),
          );
          const groupLessons = group.map(groupingLesson);
          const scope: WorkspaceScope = { target, personalPaths };
          const editable = editableRange(target, "lessons", personalPaths);
          const readable = readableRange(target, personalPaths);
          const fetched = await serializedGit(targetRepository.path, () =>
            git.fetchTip(targetRepository.path, targetRepository.defaultBranch),
          );
          if (fetched.isErr()) {
            failure ??= fetched.error.message;
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject: group[0]?.statement ?? "",
              count: group.length,
              detail: fetched.error.message,
            });
            for (const _ of group) step.done();
            continue;
          }
          const result = await limit(() =>
            withWorkspace(
              targetRepository,
              `group-${deps.id()}`,
              fetched.value.tip,
              async (workspace) =>
                (
                  await session.run({
                    purpose: "improvement_group",
                    cwd: workspace,
                    roots: workspaceRoots(workspace, scope),
                    context: {
                      improvementId: "",
                      projectId: target === "project" ? (projectId ?? "") : "",
                    },
                    round,
                    requireEnabled: !round.allowStopped,
                    saved: null,
                    freshPrompt: groupingPrompt(
                      criteria.text,
                      groupLessons,
                      existingForPrompt,
                      workspacePrompt(workspace, scope, { editable, readable }),
                      existingFilesNow(targetRepository.path),
                    ),
                    resumePrompt: "",
                    validate: (text) => validateGrouping(text, groupLessons, existingForPrompt),
                  })
                ).mapErr((error) => error.message),
              scope,
            ),
          );
          if (result.isErr()) {
            failure ??= result.error;
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject: group[0]?.statement ?? "",
              count: group.length,
              detail: result.error,
            });
            for (const _ of group) step.done();
            continue;
          }
          const pending: Promise<void>[] = [];
          for (const action of result.value) {
            if (stopped()) {
              const count = action.op === "skip" ? 1 : action.lessons.length;
              for (let i = 0; i < count; i++) step.done();
              continue;
            }
            pending.push(
              executeAction(
                action,
                group,
                repositoryValue,
                target,
                projectId,
                projectName,
                personalPaths,
              ),
            );
          }
          await Promise.all(pending);
        } catch {
          failure ??= "改善案を作れませんでした。";
          round.events?.({
            step: "propose",
            kind: "proposal_failed",
            subject: group[0]?.statement ?? "",
            count: group.length,
            detail: "改善案を作れませんでした。",
          });
          for (const _ of group) step.done();
        }
      }
    }

    await Promise.all(
      [...groups.values()].map((lessonsInTarget) => processTarget(lessonsInTarget)),
    );
    if (!stopped() && newJudgments.length > 0) {
      try {
        const criteriaFailure = await reviewCriteria(criteria, round);
        if (criteriaFailure !== null) {
          round.events?.({ step: "propose", kind: "criteria_failed", detail: criteriaFailure });
          failure ??= criteriaFailure;
        }
      } catch {
        const detail = "改善案を作る基準を見直せませんでした。";
        round.events?.({ step: "propose", kind: "criteria_failed", detail });
        failure ??= detail;
      }
      step.done();
    } else if (newJudgments.length > 0) {
      step.done();
    }
    return failure;
  }

  return { propose };
}
