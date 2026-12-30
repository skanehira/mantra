import { err, ok, type Result } from "neverthrow";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type {
  ImprovementGroupAction,
  ImprovementSkip,
  ImprovementTarget,
} from "../../../../shared/api/improvements";
import { improvementClonePath } from "../../../../shared/settings/improvement";
import type { ItemDiff } from "../../../../shared/improvements/diff-content";
import { diffHashFromItems } from "../../../../shared/improvements/item-diff";
import {
  checkCriteriaOutcome,
  checkProposal,
  criteriaPath,
  criteriaPrompt,
  editablePath,
  editableRange,
  editsPrompt,
  groupingPrompt,
  hasFlaggedEvidence,
  insidePaths,
  newImprovementRow,
  parsePaths,
  readableRange,
  skipEffect,
  skipReason,
  truncateCriteria,
  validateGrouping,
  type GroupingExisting,
  type GroupingLesson,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
  type FileChanges,
  type ProposalContext,
  type SkipContext,
} from "../domain/improvements";
import type { CriteriaOutcome } from "../../../../shared/api/improvements";
import type { RecordedLesson } from "../domain/lessons";
import type { StepProgress } from "./lesson-round";
import type { LessonDependencies } from "./lesson-queue";
import type { ImprovementSessionRunner } from "./improvement-session";
import type { ImprovementSerializer } from "./improvement-serializer";
import {
  workspacePrompt,
  workspaceRoots,
  type ImprovementWorkspaceService,
  type WorkspaceScope,
} from "./improvement-workspace";

type CriteriaChangeOutcome = Extract<CriteriaOutcome, { change: true }> & {
  changes: FileChanges;
};

type CriteriaReview =
  | { change: false }
  | {
      change: true;
      outcome: CriteriaChangeOutcome;
      items: ItemDiff[];
    };

export type ProposalDependencies = {
  lessons: Omit<LessonDependencies, "round">;
  session: ImprovementSessionRunner;
  improvements: ImprovementRepository;
  git: ImprovementGit;
  workspace: ImprovementWorkspaceService;
  serializer: ImprovementSerializer;
  id: () => string;
  state: string;
  home: string;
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

function diffsOf(items: readonly ImprovementItemRow[]): ItemDiff[] {
  return items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map((item) => ({ path: item.path, before: item.before, after: item.after }));
}

export function createImprovementProposals(deps: ProposalDependencies) {
  const { improvements: repo, git, lessons, session, workspace, serializer } = deps;
  const now = () => lessons.clock.now();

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
      const defaultBranch = await serializer.run(deps.appRepository, () =>
        git.defaultBranch(deps.appRepository),
      );
      if (defaultBranch.isErr()) return err(defaultBranch.error.message);
      return ok({ path: deps.appRepository, defaultBranch: defaultBranch.value });
    }
    if (target !== "personal") return ok(null);
    const settings = repo.settings();
    const configured = settings.personalRepository;
    if (!configured) return ok(null);
    const destination = improvementClonePath(deps.state, deps.home, configured);
    return serializer.run(destination, async () => {
      const cloned = await git.clone({ target, repository: configured });
      if (cloned.isErr()) return err(cloned.error.message);
      const defaultBranch = await git.defaultBranch(cloned.value);
      if (defaultBranch.isErr()) return err(defaultBranch.error.message);
      return ok({ path: cloned.value, defaultBranch: defaultBranch.value });
    });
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
    const fetched = await workspace.fetchTip(repoDir.path, repoDir.defaultBranch);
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
    const attachDiffHash = attach ? diffHashFromItems(diffsOf(repo.items(attach.id))) : null;
    const result = await workspace.withPreparedWorkspace(
      {
        repositoryPath: repoDir.path,
        defaultBranch: repoDir.defaultBranch,
        workspaceId: id,
        tip,
        scope,
        ...(attach ? { upTo: { createdAt: attach.createdAt, id: attach.id } } : {}),
        criteria,
      },
      async (workspacePath): Promise<Result<DraftOutcome, string>> => {
        const checked = await session.run({
          purpose: "improvement_edits",
          cwd: workspacePath,
          roots: workspaceRoots(workspacePath, scope),
          context: {
            improvementId: attach?.id ?? id,
            projectId: options.target === "project" ? (options.projectId ?? "") : "",
          },
          round: options.round,
          requireEnabled: !options.round.allowStopped,
          saved: null,
          freshPrompt: editsPrompt(
            { ...context, existingFiles: existingFilesNow(repoDir.path, attach?.id) },
            workspacePrompt(workspacePath, scope, { editable, readable }),
            ruleExistsAllowed,
            attachMode ? "attach" : "create",
          ),
          resumePrompt: "",
          validate: async (text, attempt) => {
            const read = new Map<string, string | null>();
            try {
              const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
              for (const edit of Array.isArray(value.edits) ? value.edits : [])
                if (typeof edit?.path === "string") {
                  const path = edit.path;
                  read.set(path, await workspace.readFile(workspacePath, path));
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
                    (await workspace.readFile(workspacePath, candidate)) !== null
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
        const items: ItemDiff[] = [...changes]
          .filter(([, change]) => change.before !== change.after)
          .map(([path, change]) => ({ path, before: change.before, after: change.after }))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        if (items.length === 0) return err("差分が空です。");
        const newDiffHash = diffHashFromItems(items);
        if (attach) {
          const current = repo.get(attach.id);
          const busy = repo.items(attach.id).some((item) => item.replyingSince !== null);
          if (
            !current ||
            current.state !== "open" ||
            busy ||
            deps.rebasing?.has(attach.id) ||
            diffHashFromItems(diffsOf(repo.items(attach.id))) !== attachDiffHash
          )
            return ok({ kind: "defer" });
          const at = now();
          const appliedCommit = newDiffHash !== attachDiffHash ? null : current.appliedCommit;
          const saved: ImprovementRow = {
            ...current,
            title: proposal.title,
            body: proposal.body,
            commitType: proposal.commitType,
            changeType: proposal.changeType,
            loosensVerification: proposal.loosensVerification,
            justification: proposal.justification,
            appliedCommit,
            state: "open",
            updatedAt: at,
          };
          repo.transaction(() => {
            repo.update(attach.id, {
              title: proposal.title,
              body: proposal.body,
              commitType: proposal.commitType,
              changeType: proposal.changeType,
              loosensVerification: proposal.loosensVerification,
              justification: proposal.justification,
              appliedCommit,
              state: "open",
              updatedAt: at,
            });
            repo.addLessons(
              attach.id,
              targetLessons.map((lesson) => lesson.id),
            );
            repo.syncItems(attach.id, items, at, deps.id);
            for (const item of repo.items(attach.id))
              repo.updateItem(item.id, { error: null, updatedAt: at });
            repo.addEvent({
              improvementId: attach.id,
              at,
              kind: "lessons_added",
              count: targetLessons.length,
            });
          });
          workspace.noteTip(repoDir.path, repoDir.defaultBranch, tip);
          return ok({
            kind: "proposal" as const,
            improvement: saved,
            lessonIds: targetLessons.map((lesson) => lesson.id),
          });
        }
        const at = now();
        const saved: ImprovementRow = newImprovementRow({
          id,
          source: "lessons",
          target: options.target,
          projectId: options.projectId,
          repositoryPath: repoDir.path,
          defaultBranch: repoDir.defaultBranch,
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
        });
        repo.transaction(() => {
          repo.insert(saved);
          repo.addLessons(
            id,
            targetLessons.map((lesson) => lesson.id),
          );
          repo.syncItems(id, items, at, deps.id);
          repo.addEvent({
            improvementId: id,
            at,
            kind: "created",
            count: targetLessons.length,
          });
        });
        workspace.noteTip(repoDir.path, repoDir.defaultBranch, tip);
        return ok({
          kind: "proposal" as const,
          improvement: saved,
          lessonIds: targetLessons.map((lesson) => lesson.id),
        });
      },
    );
    if (result.isErr()) {
      const error = result.error;
      return err(typeof error === "string" ? error : "改善案を作れませんでした。");
    }
    return ok(result.value);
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
    criteria: { path: string; defaultBranch: string; tip: string; text: string },
    round: Round,
  ): Promise<string | null> {
    const checkedAt = lessons.repo.state().criteriaCheckedAt;
    const judgments = repo.newRejections(checkedAt);
    if (judgments.length === 0) return null;
    const newest = Math.max(...judgments.map((item) => item.rejectedAt));
    const id = deps.id();
    const prepared = await serializer.run(criteria.path, async () => {
      const fetched = await workspace.fetchTip(criteria.path, criteria.defaultBranch);
      if (fetched.isErr()) return err(fetched.error.message);
      const tip = fetched.value.tip;
      const scope: WorkspaceScope = { target: "app", personalPaths: [] };
      const result = await workspace.withPreparedWorkspace(
        {
          repositoryPath: criteria.path,
          defaultBranch: criteria.defaultBranch,
          workspaceId: id,
          tip,
          scope,
          criteria: criteria.text,
        },
        async (workspacePath): Promise<Result<CriteriaReview, string>> => {
          const current = await workspace.readFile(workspacePath, criteriaPath);
          if (current === null) return err("改善案を作る基準のファイルを読めませんでした。");
          const checked = await session.run({
            purpose: "criteria_update",
            cwd: workspacePath,
            roots: [workspacePath],
            context: { improvementId: "", projectId: "" },
            round,
            requireEnabled: !round.allowStopped,
            saved: null,
            freshPrompt: criteriaPrompt(
              truncateCriteria(current),
              judgments,
              workspacePrompt(workspacePath, scope, {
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
          const items = [...outcome.changes]
            .filter(([, change]) => change.before !== change.after)
            .map(([path, change]) => ({ path, before: change.before, after: change.after }));
          if (items.length === 0) return err("差分が空です。");
          return ok({ change: true as const, outcome, items });
        },
      );
      if (result.isErr()) return err(result.error);
      return ok({ tip, value: result.value });
    });
    if (prepared.isErr()) return prepared.error;
    const { tip, value } = prepared.value;
    if (!value.change) {
      const state = lessons.repo.state();
      lessons.repo.writeState({ ...state, criteriaCheckedAt: newest });
      round.events?.({ step: "propose", kind: "criteria_unchanged" });
      deps.stateChanged();
      return null;
    }
    const { outcome, items } = value;
    const at = now();
    const row: ImprovementRow = newImprovementRow({
      id,
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: criteria.path,
      defaultBranch: criteria.defaultBranch,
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
    });
    repo.transaction(() => {
      repo.insert(row);
      repo.syncItems(id, items, at, deps.id);
      repo.addEvent({ improvementId: id, at, kind: "created", count: null });
    });
    workspace.noteTip(criteria.path, criteria.defaultBranch, tip);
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
    const criteriaResult = await serializer.run(deps.appRepository, () => workspace.loadCriteria());
    if (criteriaResult.isErr()) {
      round.events?.({ step: "propose", kind: "proposal_failed", detail: criteriaResult.error });
      return criteriaResult.error;
    }
    const criteria = criteriaResult.value;
    const criteriaRepository = {
      path: criteria.path,
      defaultBranch: criteria.defaultBranch,
      tip: criteria.tip,
      text: criteria.text,
    };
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
        (action.op === "skip"
          ? limit(() => work())
          : serializer.run(repositoryValue.path, () => limit(() => work()))
        ).catch(() => {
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
          const grouped = await limit(() =>
            serializer.run(targetRepository.path, async () => {
              const fetched = await workspace.fetchTip(
                targetRepository.path,
                targetRepository.defaultBranch,
              );
              if (fetched.isErr()) return err(fetched.error.message);
              const result = await workspace.withWorkspace(
                targetRepository.path,
                `group-${deps.id()}`,
                fetched.value.tip,
                async (workspacePath) =>
                  (
                    await session.run({
                      purpose: "improvement_group",
                      cwd: workspacePath,
                      roots: workspaceRoots(workspacePath, scope),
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
                        workspacePrompt(workspacePath, scope, { editable, readable }),
                        existingFilesNow(targetRepository.path),
                      ),
                      resumePrompt: "",
                      validate: (text) => validateGrouping(text, groupLessons, existingForPrompt),
                    })
                  ).mapErr((error) => error.message),
                scope,
              );
              if (result.isErr()) return err(result.error);
              return ok({ tip: fetched.value.tip, actions: result.value });
            }),
          );
          if (grouped.isErr()) {
            failure ??= grouped.error;
            round.events?.({
              step: "propose",
              kind: "proposal_failed",
              subject: group[0]?.statement ?? "",
              count: group.length,
              detail: grouped.error,
            });
            for (const _ of group) step.done();
            continue;
          }
          workspace.noteTip(
            targetRepository.path,
            targetRepository.defaultBranch,
            grouped.value.tip,
          );
          const pending: Promise<void>[] = [];
          for (const action of grouped.value.actions) {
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
        const criteriaFailure = await reviewCriteria(criteriaRepository, round);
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
