import type { Clock } from "../../../../shared/clock";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementGitHub } from "../domain/improvement-github-port";
import {
  parsePaths,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";
import { diffHashFromItems } from "../../../../shared/improvements/item-diff";
import type { ItemDiff } from "../../../../shared/improvements/diff-content";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSerializer } from "./improvement-serializer";
import type { ImprovementSessionRunner } from "./improvement-session";
import type { ImprovementMigrationService } from "./improvement-migration";
import type { ImprovementWorkspaceService, WorkspaceScope } from "./improvement-workspace";
import {
  createLandedChecker,
  finishLandedImprovement,
  type ImprovementLandedDependencies,
} from "./improvement-landed";

export const rebaseCheckIntervalMs = 5 * 60_000;

export type ImprovementRebaseDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  session: ImprovementSessionRunner;
  workspace: ImprovementWorkspaceService;
  migration: Pick<ImprovementMigrationService, "migrateAll">;
  queue: ImprovementQueue;
  serializer: ImprovementSerializer;
  clock: Clock;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  log: (message: string, error?: unknown) => void;
  rebasing: Set<string>;
  appRepository: string;
};

function byCreatedAt(left: ImprovementRow, right: ImprovementRow) {
  return left.createdAt - right.createdAt || left.id.localeCompare(right.id);
}

function diffsOf(items: readonly { path: string; before: string | null; after: string | null }[]) {
  return items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map((item): ItemDiff => ({ path: item.path, before: item.before, after: item.after }));
}

export function createImprovementRebase(deps: ImprovementRebaseDependencies) {
  const { repo, git, github, workspace, id, rebasing } = deps;
  const retryTips = new Set<string>();
  const landedDeps: ImprovementLandedDependencies = {
    repo,
    git,
    github,
    appRepository: deps.appRepository,
    now: deps.now,
    changed: deps.changed,
  };

  async function rebaseOne(
    improvementId: string,
    tip?: string,
    options: { landedChecked?: boolean } = {},
  ): Promise<boolean> {
    const improvement = repo.get(improvementId);
    if (!improvement) return true;
    if (improvement.state !== "open" && improvement.state !== "adopted") return true;
    if (repo.items(improvement.id).some((item) => item.replyingSince !== null)) return false;
    if (
      improvement.target === "project" &&
      repo.project(improvement.projectId ?? "")?.removedAt !== null
    )
      return false;
    if (repo.applyingRuns().length > 0) return false;
    if (repo.allRuns().some((run) => run.replyingSince !== null)) return false;
    const repositoryPath = improvement.repositoryPath;
    const defaultBranch = improvement.defaultBranch;
    if (!repositoryPath || !defaultBranch) return true;
    rebasing.add(improvement.id);
    try {
      let targetTip = tip;
      if (targetTip === undefined) {
        const fetched = await workspace.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) {
          deps.log("改善案の載せ替えで既定ブランチを取得できませんでした。", fetched.error.message);
          return false;
        }
        targetTip = fetched.value.tip;
      }
      if (!options.landedChecked) {
        const checker = createLandedChecker({ git, github });
        checker.useTip(repositoryPath, defaultBranch, targetTip);
        const checked = await checker.check(improvement);
        if (checked.isErr()) {
          deps.log(
            `改善案 ${improvement.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
            checked.error,
          );
          return false;
        }
        if (checked.value.landed) {
          await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
          return true;
        }
      }
      const items = repo.items(improvement.id);
      const itemDiffs = diffsOf(items);
      if (itemDiffs.length === 0) return true;
      const snapshotHash = diffHashFromItems(itemDiffs);
      const personalPaths = parsePaths(repo.settings().personalPaths);
      const scope: WorkspaceScope = { target: improvement.target, personalPaths };
      const applied = await workspace.withWorkspace(
        repositoryPath,
        `rebase-${id()}`,
        targetTip,
        async (ws) =>
          workspace.applyDiffToWorkspace({
            improvement,
            items,
            workspace: ws,
            scope,
            purpose: "improvement_rebase",
          }),
        scope,
      );
      if (applied.isErr()) {
        deps.log(
          `改善案 ${improvement.id} を載せ替えられませんでした。`,
          typeof applied.error === "string" ? applied.error : "載せ替えに失敗しました。",
        );
        return false;
      }
      const value = applied.value;
      const at = deps.now();
      let aborted = false;
      let landed = false;
      let notify = false;
      repo.transaction(() => {
        const latest = repo.get(improvement.id);
        const latestItems = latest ? repo.items(improvement.id) : [];
        if (
          !latest ||
          (latest.state !== "open" && latest.state !== "adopted") ||
          diffHashFromItems(diffsOf(latestItems)) !== snapshotHash ||
          latestItems.some((item) => item.replyingSince !== null)
        ) {
          aborted = true;
          return;
        }
        if (!value.changed) {
          if (value.items.length === 0) {
            landed = true;
            return;
          }
          repo.syncItems(improvement.id, value.items, at, id);
          if (
            latest.loosensVerification !== value.loosensVerification ||
            latest.justification !== value.justification
          )
            repo.update(improvement.id, {
              loosensVerification: value.loosensVerification,
              justification: value.justification,
              updatedAt: at,
            });
          notify = diffHashFromItems(value.items) !== snapshotHash;
          return;
        }
        const wasAdopted = latest.state !== "open";
        repo.syncItems(improvement.id, value.items, at, id);
        repo.update(improvement.id, {
          state: "open",
          appliedCommit: null,
          loosensVerification: value.loosensVerification,
          justification: value.justification,
          updatedAt: at,
        });
        if (value.aiFixed) {
          for (const path of value.changedPaths) {
            const item = repo.items(improvement.id).find((entry) => entry.path === path);
            if (!item) continue;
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
      if (aborted) return false;
      if (landed) {
        const latest = repo.get(improvement.id);
        if (latest && (latest.state === "open" || latest.state === "adopted"))
          await finishLandedImprovement(landedDeps, latest, targetTip, {
            strengthPaths: itemDiffs.map((item) => item.path),
            clearItems: true,
          });
        return true;
      }
      if (value.changed || notify) deps.changed(improvement.id);
      return true;
    } finally {
      rebasing.delete(improvement.id);
    }
  }

  async function checkRepository(
    repositoryPath: string,
    options: { tip?: string; force?: boolean } = {},
  ): Promise<void> {
    await deps.serializer.runMany([repositoryPath, deps.appRepository], () =>
      checkRepositoryWork(repositoryPath, options),
    );
  }

  async function checkRepositoryWork(
    repositoryPath: string,
    options: { tip?: string; force?: boolean } = {},
  ): Promise<void> {
    const rows = repo
      .list(["open", "adopted"])
      .filter((row) => row.repositoryPath === repositoryPath)
      .sort(byCreatedAt);
    if (rows.length === 0) return;
    if (repo.applyingRuns().length > 0) return;
    if (repo.allRuns().some((run) => run.replyingSince !== null)) return;
    const byBranch = new Map<string, ImprovementRow[]>();
    for (const row of rows) {
      if (!row.defaultBranch) continue;
      byBranch.set(row.defaultBranch, [...(byBranch.get(row.defaultBranch) ?? []), row]);
    }
    for (const [defaultBranch, list] of byBranch) {
      let tip = options.tip;
      if (tip === undefined) {
        const fetched = await workspace.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) {
          deps.log("改善案の載せ替えで既定ブランチを取得できませんでした。", fetched.error.message);
          continue;
        }
        tip = fetched.value.tip;
      }
      const tipKey = `${repositoryPath}\0${defaultBranch}`;
      const previous = workspace.lastTip(repositoryPath, defaultBranch);
      const advanced = options.force === true || previous !== tip || retryTips.has(tipKey);
      const checker = createLandedChecker({ git, github });
      checker.useTip(repositoryPath, defaultBranch, tip);
      let allDone = true;
      for (const row of list) {
        const current = repo.get(row.id);
        if (!current || (current.state !== "open" && current.state !== "adopted")) continue;
        const checked = await checker.check(current);
        if (checked.isErr()) {
          deps.log(
            `改善案 ${current.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
            checked.error,
          );
          allDone = false;
          continue;
        }
        if (checked.value.landed) {
          await finishLandedImprovement(landedDeps, current, checked.value.appliedCommit!);
          continue;
        }
        if (!advanced) continue;
        const done = await rebaseOne(current.id, tip, { landedChecked: true });
        if (!done) allDone = false;
      }
      if (allDone) {
        retryTips.delete(tipKey);
        workspace.noteTip(repositoryPath, defaultBranch, tip);
      } else {
        retryTips.add(tipKey);
      }
    }
  }

  async function rebaseRepository(
    repositoryPath: string,
    tip?: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    await checkRepository(repositoryPath, { tip, force: options.force });
  }

  function scheduleRepository(repositoryPath: string, tip?: string): void {
    void deps.queue.enqueue(() => rebaseRepository(repositoryPath, tip, { force: true }));
  }

  async function checkTips(): Promise<void> {
    await deps.queue.enqueue(async () => {
      await deps.migration.migrateAll();
      const rows = repo
        .list(["open", "adopted"])
        .filter((row) => row.repositoryPath && row.defaultBranch);
      const repositories = new Set(rows.map((row) => row.repositoryPath!));
      for (const repositoryPath of [...repositories].sort())
        await checkRepository(repositoryPath, { force: false });
    });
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
