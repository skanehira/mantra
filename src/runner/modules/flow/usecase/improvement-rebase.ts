import { err, ok, type Result } from "neverthrow";
import type { Clock } from "../../conversation/domain/clock";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementGitHub } from "../domain/improvement-github-port";
import {
  checkReapply,
  commitMessage,
  editableRange,
  loosensByFullChanges,
  overlappingPaths,
  parsePaths,
  readableRange,
  rebasePrompt,
  verificationFile,
  type ImprovementRepository,
  type ImprovementRow,
  type ReapplyContext,
} from "../domain/improvements";
import {
  changedDiffPaths,
  diffPaths,
  sameDiffTexts,
} from "../../../../shared/improvements/diff-hash";
import {
  diffItemPaths,
  improvementLessons,
  itemBackground,
  itemEditPaths,
} from "./improvement-context";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSessionRunner } from "./improvement-session";
import {
  improvementWorkspace,
  workspacePrompt,
  workspaceRoots,
  type WorkspaceScope,
} from "./improvement-workspace";
import type { HarnessBuild } from "../domain/harness-build-port";
import {
  createLandedChecker,
  finishLandedImprovement,
  type ImprovementLandedDependencies,
} from "./improvement-landed";

export const rebaseCheckIntervalMs = 5 * 60_000;

export type RebaseOutcome = {
  newHead: string;
  same: boolean;
  aiFixed: boolean;
  comment: string | null;
  loosensVerification: boolean;
  justification: string | null;
  changedPaths: string[];
};

export type RebaseFailure = { reason: string };

export type ImprovementRebaseDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  session: ImprovementSessionRunner;
  harnessBuild: HarnessBuild;
  queue: ImprovementQueue;
  clock: Clock;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  state: string;
  appRepository: string;
  log: (message: string, error?: unknown) => void;
  rebasing: Set<string>;
};

const cannotRebase =
  "最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください";
const rebaseAiFailed = "最新の内容に変更を当て直す AI の呼び出しに失敗しました。";

export function createImprovementRebase(deps: ImprovementRebaseDependencies) {
  const { repo, git, session, id, rebasing } = deps;
  const landedDeps: ImprovementLandedDependencies = {
    repo,
    git,
    github: deps.github,
    appRepository: deps.appRepository,
    now: deps.now,
    changed: deps.changed,
  };
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });

  async function rebaseOnto(
    improvement: ImprovementRow,
    options: {
      onto: string;
      purpose: "improvement_rebase" | "improvement_reapply_edits";
      otherFiles: readonly string[];
    },
  ): Promise<Result<RebaseOutcome, RebaseFailure>> {
    const repositoryPath = improvement.repositoryPath;
    const branch = improvement.branch;
    const baseCommit = improvement.baseCommit;
    const headCommit = improvement.headCommit;
    if (!repositoryPath || !branch || !baseCommit || !headCommit)
      return err({ reason: "改善案のブランチがありません。" });
    const oldDiff = (await git.diff(repositoryPath, baseCommit, headCommit)).unwrapOr("");
    const lessonIds = repo.lessonIds(improvement.id);
    const lessons = improvementLessons(repo, improvement.id);
    const targetPaths = itemEditPaths(improvement, repo.settings(), parsePaths);
    const personalPaths = parsePaths(repo.settings().personalPaths);
    const scope: WorkspaceScope = { target: improvement.target, personalPaths };
    const editable = editableRange(
      improvement.target,
      improvement.source,
      personalPaths,
      targetPaths,
    );
    const readable = readableRange(improvement.target, personalPaths);
    const message = commitMessage(improvement.title, improvement.body, lessonIds);
    const result = await workspace.withWorkspace<RebaseOutcome, RebaseFailure>(
      repositoryPath,
      `rebase-${id()}`,
      options.onto,
      async (ws): Promise<Result<RebaseOutcome, RebaseFailure>> => {
        const rebased = await git.rebase({
          repositoryPath,
          workspace: ws,
          baseCommit,
          headCommit,
          message,
        });
        if (rebased.isErr()) return err({ reason: rebased.error.message });
        let newHead = rebased.value.commit;
        let aiFixed = false;
        let comment: string | null = null;
        let loosensVerification = improvement.loosensVerification;
        let justification = improvement.justification;
        if (rebased.value.conflicts.length > 0) {
          const criteria = await workspace.loadCriteria();
          if (criteria.isErr()) return err({ reason: criteria.error });
          const conflictMap = new Map(
            rebased.value.conflicts.map((conflict) => [conflict.path, conflict.content]),
          );
          const baseContents = new Map<string, string | null>();
          const currentContents = new Map<string, string | null>();
          if (improvement.target === "harness") {
            const paths = new Set(
              [
                ...diffPaths(oldDiff),
                ...rebased.value.conflicts.map((conflict) => conflict.path),
              ].filter(verificationFile),
            );
            for (const path of paths) {
              baseContents.set(path, await git.readFileAt(ws, options.onto, path));
              currentContents.set(path, await git.readFile(ws, path));
            }
          }
          const context: ReapplyContext = {
            criteria: criteria.value.text,
            lessons,
            target: improvement.target,
            projectName: improvement.projectId
              ? (repo.project(improvement.projectId)?.name ?? null)
              : null,
            personalPaths: targetPaths,
            source: improvement.source,
            existingFiles: options.otherFiles,
            judgments: (improvement.judgments ?? []).map((judgment) => ({
              title: judgment.title,
              reason: judgment.reason,
            })),
            revision: { title: improvement.title, body: improvement.body, diff: oldDiff, note: "" },
            background: itemBackground(repo, improvement, lessons),
          };
          const checked = await session.run({
            purpose: options.purpose,
            cwd: ws,
            roots: workspaceRoots(ws, scope),
            context: {
              improvementId: improvement.id,
              projectId: improvement.projectId ?? "",
            },
            saved: null,
            freshPrompt: rebasePrompt(
              context,
              workspacePrompt(ws, scope, { editable, readable }),
              rebased.value.conflicts,
              options.purpose,
            ),
            resumePrompt: "",
            requireEnabled: false,
            validate: async (text, attempt) => {
              const read = new Map<string, string | null>();
              const beforeRead = new Map<string, string | null>();
              const editedPaths: string[] = [];
              try {
                const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
                for (const edit of Array.isArray(value.edits) ? value.edits : []) {
                  if (typeof edit?.path === "string") {
                    editedPaths.push(edit.path);
                    read.set(
                      edit.path,
                      conflictMap.get(edit.path) ?? (await git.readFile(ws, edit.path)),
                    );
                    if (conflictMap.has(edit.path))
                      beforeRead.set(
                        edit.path,
                        (await git.readFileAt(ws, options.onto, edit.path)) ??
                          (await git.readFile(ws, edit.path)),
                      );
                    if (
                      improvement.target === "harness" &&
                      verificationFile(edit.path) &&
                      !baseContents.has(edit.path)
                    ) {
                      baseContents.set(
                        edit.path,
                        await git.readFileAt(ws, options.onto, edit.path),
                      );
                      currentContents.set(edit.path, read.get(edit.path) ?? null);
                    }
                  }
                }
              } catch {
                read.clear();
                beforeRead.clear();
              }
              const outside = editedPaths.filter((path) => !conflictMap.has(path));
              if (outside.length > 0)
                return err(
                  `衝突したファイルだけを変えてください: ${[...new Set(outside)].join(", ")}`,
                );
              const result = checkReapply(text, attempt, {
                target: improvement.target,
                source: improvement.source,
                paths: targetPaths,
                read: (path) => read.get(path) ?? null,
                readBefore: (path) => beforeRead.get(path) ?? null,
                appLoosens: (changes) =>
                  loosensByFullChanges(improvement.target, baseContents, currentContents, changes),
              });
              if (result.isErr()) return result;
              const changed = [...result.value.changes.keys()];
              const overlap = overlappingPaths(changed, options.otherFiles);
              if (overlap.length > 0)
                return err(
                  `変えるファイルが同じリポジトリのほかの未反映の案と重なります: ${overlap.join(", ")}`,
                );
              const unresolved = [...conflictMap.keys()].filter((path) => {
                const change = result.value.changes.get(path);
                const content = change ? change.after : conflictMap.get(path)!;
                return content !== null && /^(?:<<<<<<<|=======|>>>>>>>)/m.test(content);
              });
              if (unresolved.length > 0)
                return err(`衝突の目印が残っています: ${unresolved.join(", ")}`);
              return result;
            },
          });
          if (checked.isErr())
            return err({
              reason: checked.error.message.includes("2 回とも反映できませんでした")
                ? cannotRebase
                : rebaseAiFailed,
            });
          const outcome = checked.value;
          const committed = await git.commit(
            ws,
            new Map([...outcome.changes].map(([path, change]) => [path, change.after])),
            message,
          );
          if (committed.isErr()) return err({ reason: committed.error.message });
          newHead = committed.value;
          aiFixed = true;
          comment = outcome.comment;
          loosensVerification = outcome.loosensVerification;
          justification = outcome.justification;
        }
        if (newHead === null) return err({ reason: cannotRebase });
        if (improvement.target === "harness" && newHead !== options.onto) {
          const built = await deps.harnessBuild.build(ws);
          if (built.isErr())
            return err({
              reason: `ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: ${built.error.message}`,
            });
          const amended = await git.amend(ws);
          if (amended.isErr())
            return err({
              reason: `ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: ${amended.error.message}`,
            });
          if (amended.value.changed) newHead = amended.value.commit;
        }
        const newDiff = (await git.diff(repositoryPath, options.onto, newHead)).unwrapOr("");
        const same = sameDiffTexts(oldDiff, newDiff);
        const changedPaths = changedDiffPaths(oldDiff, newDiff);
        return ok({
          newHead,
          same,
          aiFixed,
          comment,
          loosensVerification,
          justification,
          changedPaths,
        });
      },
      scope,
    );
    if (result.isErr()) {
      const error = result.error;
      return err(typeof error === "string" ? { reason: error } : error);
    }
    return ok(result.value);
  }

  function pendingInRepository(repositoryPath: string, exclude?: string) {
    return repo
      .existing()
      .filter((row) => row.repositoryPath === repositoryPath && row.id !== exclude);
  }

  async function rebaseOne(improvementId: string, tip?: string): Promise<void> {
    const improvement = repo.get(improvementId);
    if (!improvement) return;
    if (improvement.state !== "open" && improvement.state !== "adopted") return;
    if (repo.items(improvement.id).some((item) => item.replyingSince !== null)) return;
    if (
      improvement.target === "project" &&
      repo.project(improvement.projectId ?? "")?.removedAt !== null
    )
      return;
    if (repo.applyingRuns().length > 0) return;
    const repositoryPath = improvement.repositoryPath;
    const defaultBranch = improvement.defaultBranch;
    const branch = improvement.branch;
    if (
      !repositoryPath ||
      !defaultBranch ||
      !branch ||
      !improvement.baseCommit ||
      !improvement.headCommit
    )
      return;
    rebasing.add(improvement.id);
    try {
      let targetTip = tip;
      if (targetTip === undefined) {
        const fetched = await git.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) {
          deps.log("改善案の載せ替えで既定ブランチを取得できませんでした。", fetched.error.message);
          return;
        }
        targetTip = fetched.value.tip;
      }
      const checker = createLandedChecker({ git, github: deps.github });
      checker.useTip(repositoryPath, defaultBranch, targetTip);
      const checked = await checker.check(improvement);
      if (checked.isErr()) {
        deps.log(
          `改善案 ${improvement.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
          checked.error,
        );
        return;
      }
      if (checked.value.landed) {
        await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
        return;
      }
      if (targetTip === improvement.baseCommit) return;
      const snapshot = { state: improvement.state, headCommit: improvement.headCommit };
      const otherFiles = pendingInRepository(repositoryPath, improvement.id).flatMap(
        (row) => row.files,
      );
      const rebased = await rebaseOnto(improvement, {
        onto: targetTip,
        purpose: "improvement_rebase",
        otherFiles,
      });
      if (rebased.isErr()) {
        deps.log(`改善案 ${improvement.id} を載せ替えられませんでした。`, rebased.error.reason);
        return;
      }
      const value = rebased.value;
      const unchanged = () => {
        const latest = repo.get(improvement.id);
        return (
          !latest ||
          latest.state !== snapshot.state ||
          latest.headCommit !== snapshot.headCommit ||
          repo.items(improvement.id).some((item) => item.replyingSince !== null)
        );
      };
      if (unchanged()) return;
      if (value.same) {
        const updatedBranch = await git.updateBranch(repositoryPath, branch, value.newHead);
        if (updatedBranch.isErr()) {
          deps.log(
            `改善案 ${improvement.id} のブランチを付け替えられませんでした。`,
            updatedBranch.error.message,
          );
          return;
        }
        if (unchanged()) return;
        repo.update(improvement.id, {
          baseCommit: targetTip,
          headCommit: value.newHead,
          updatedAt: deps.now(),
        });
        return;
      }
      const updatedBranch = await git.updateBranch(repositoryPath, branch, value.newHead);
      if (updatedBranch.isErr()) {
        deps.log(
          `改善案 ${improvement.id} のブランチを付け替えられませんでした。`,
          updatedBranch.error.message,
        );
        return;
      }
      const at = deps.now();
      const itemPaths = await diffItemPaths(git, improvement, targetTip, value.newHead);
      let aborted = false;
      repo.transaction(() => {
        const latest = repo.get(improvement.id);
        if (
          !latest ||
          latest.state !== snapshot.state ||
          latest.headCommit !== snapshot.headCommit ||
          repo.items(improvement.id).some((item) => item.replyingSince !== null)
        ) {
          aborted = true;
          return;
        }
        const wasAdopted = latest.state !== "open";
        const changedSet = new Set(value.changedPaths);
        repo.update(improvement.id, {
          baseCommit: targetTip,
          headCommit: value.newHead,
          state: "open",
          appliedCommit: null,
          loosensVerification: value.loosensVerification,
          justification: value.justification,
          updatedAt: at,
        });
        if (itemPaths !== null) repo.syncItemPaths(improvement.id, itemPaths, at, id);
        if (value.aiFixed) {
          for (const item of repo.items(improvement.id)) {
            if (!changedSet.has(item.path)) continue;
            repo.updateItem(item.id, {
              conflictResolved: true,
              error: value.comment,
              updatedAt: at,
            });
            if (value.comment !== null)
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: value.comment,
                quote: null,
                changedDiff: true,
                failed: false,
                createdAt: at,
              });
            repo.addEvent({
              improvementId: improvement.id,
              at,
              kind: "conflict_resolved",
              path: item.path,
            });
          }
        }
        if (wasAdopted) repo.addEvent({ improvementId: improvement.id, at, kind: "unadopted" });
      });
      if (aborted) return;
      deps.changed(improvement.id);
    } finally {
      rebasing.delete(improvement.id);
    }
  }

  async function rebaseRepository(repositoryPath: string, tip?: string): Promise<void> {
    const rows = repo
      .list(["open", "adopted"])
      .filter((row) => row.repositoryPath === repositoryPath);
    if (rows.length === 0) return;
    if (repo.applyingRuns().length > 0) return;
    const byBranch = new Map<string, ImprovementRow[]>();
    for (const row of rows) {
      if (!row.defaultBranch) continue;
      byBranch.set(row.defaultBranch, [...(byBranch.get(row.defaultBranch) ?? []), row]);
    }
    for (const [defaultBranch, list] of byBranch) {
      let targetTip = tip;
      if (targetTip === undefined) {
        const fetched = await git.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) {
          deps.log("改善案の載せ替えで既定ブランチを取得できませんでした。", fetched.error.message);
          continue;
        }
        targetTip = fetched.value.tip;
      }
      for (const row of list) await rebaseOne(row.id, targetTip);
    }
  }

  function scheduleRepository(repositoryPath: string, tip?: string): void {
    void deps.queue.enqueue(() => rebaseRepository(repositoryPath, tip));
  }

  async function checkTips(): Promise<void> {
    await deps.queue.enqueue(async () => {
      const rows = repo
        .list(["open", "adopted"])
        .filter((row) => row.repositoryPath && row.defaultBranch);
      const byRepository = new Map<string, ImprovementRow[]>();
      for (const row of rows)
        byRepository.set(row.repositoryPath!, [
          ...(byRepository.get(row.repositoryPath!) ?? []),
          row,
        ]);
      for (const [repositoryPath, list] of byRepository) {
        if (repo.applyingRuns().length > 0) return;
        const byBranch = new Map<string, ImprovementRow[]>();
        for (const row of list)
          byBranch.set(row.defaultBranch!, [...(byBranch.get(row.defaultBranch!) ?? []), row]);
        for (const [defaultBranch, branchRows] of byBranch) {
          const fetched = await git.fetchTip(repositoryPath, defaultBranch);
          if (fetched.isErr()) {
            deps.log(
              "改善案の載せ替えで既定ブランチを取得できませんでした。",
              fetched.error.message,
            );
            continue;
          }
          const tip = fetched.value.tip;
          for (const row of branchRows) await rebaseOne(row.id, tip);
        }
      }
    });
  }

  async function buildHarness(
    repositoryPath: string,
    headCommit: string,
  ): Promise<Result<string, string>> {
    const result = await workspace.withWorkspace(
      repositoryPath,
      `harness-build-${id()}`,
      headCommit,
      async (ws): Promise<Result<string, string>> => {
        const built = await deps.harnessBuild.build(ws);
        if (built.isErr())
          return err(
            `ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: ${built.error.message}`,
          );
        const amended = await git.amend(ws);
        if (amended.isErr())
          return err(
            `ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: ${amended.error.message}`,
          );
        return ok(amended.value.changed ? amended.value.commit : headCommit);
      },
    );
    return result;
  }

  let timer: (() => void) | null = null;
  let stopped = false;
  function schedule() {
    if (stopped) return;
    timer = deps.clock.setTimeout(() => {
      timer = null;
      if (stopped) return;
      schedule();
      void checkTips();
    }, rebaseCheckIntervalMs);
  }

  return {
    rebaseOnto,
    buildHarness,
    rebaseOne,
    rebaseRepository,
    scheduleRepository,
    checkTips,
    start() {
      if (stopped || timer) return;
      schedule();
    },
    stop() {
      stopped = true;
      timer?.();
      timer = null;
    },
  };
}

export type ImprovementRebaseService = ReturnType<typeof createImprovementRebase>;
