import { err, ok, type Result } from "neverthrow";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementGitHub } from "../domain/improvement-github-port";
import {
  strengthOf,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";

const staleClone =
  "手元の clone が古いので、新しい版はまだ取り込めません。手元で pull してください";
const staleHarnessClone =
  "手元の clone が古いので、新しいハーネスはまだ会話に使えません。手元で pull してください";
const staleAppClone =
  "手元の clone が古いので、新しいアプリの変更はまだ使えません。手元で pull してください";

export function landedCheckFailedReason(message: string) {
  return `既定ブランチに変更が入っているかを確かめられませんでした: ${message}。時間をおいて、もう一度反映してください`;
}

export function criteriaBranch(improvementId: string) {
  return `mantra/improve-${improvementId}`;
}

function isAbsoluteClone(value: string) {
  return value.startsWith("/") || value.startsWith("~/");
}

export type ImprovementLandedDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  appRepository: string;
  now: () => number;
  changed: (id: string) => void;
};

export type LandedCheck = { landed: boolean; appliedCommit: string | null };

export function createLandedChecker(deps: { git: ImprovementGit; github: ImprovementGitHub }) {
  const tips = new Map<string, Promise<Result<string, string>>>();
  const keyOf = (repositoryPath: string, defaultBranch: string) =>
    `${repositoryPath}\0${defaultBranch}`;
  function tipOf(repositoryPath: string, defaultBranch: string) {
    const key = keyOf(repositoryPath, defaultBranch);
    let pending = tips.get(key);
    if (!pending) {
      pending = deps.git
        .fetchTip(repositoryPath, defaultBranch)
        .then((result) => (result.isOk() ? ok(result.value.tip) : err(result.error.message)));
      tips.set(key, pending);
    }
    return pending;
  }
  function useTip(repositoryPath: string, defaultBranch: string, tip: string) {
    tips.set(keyOf(repositoryPath, defaultBranch), Promise.resolve(ok(tip)));
  }
  async function check(improvement: ImprovementRow): Promise<Result<LandedCheck, string>> {
    const repositoryPath = improvement.repositoryPath;
    if (!repositoryPath || !improvement.appliedCommit)
      return ok({ landed: false, appliedCommit: null });
    if (improvement.source === "criteria") {
      const merged = await deps.github.mergedPullRequest(
        repositoryPath,
        criteriaBranch(improvement.id),
      );
      if (merged.isErr()) return err(merged.error.message);
      if (!merged.value) return ok({ landed: false, appliedCommit: null });
      if (merged.value.headRefOid !== improvement.appliedCommit)
        return ok({ landed: false, appliedCommit: null });
      if (!merged.value.mergeCommit) return err("merge 済みの PR の merge のコミットがありません");
      return ok({ landed: true, appliedCommit: merged.value.mergeCommit });
    }
    const defaultBranch = improvement.defaultBranch;
    if (!defaultBranch) return ok({ landed: false, appliedCommit: null });
    const tip = await tipOf(repositoryPath, defaultBranch);
    if (tip.isErr()) return err(tip.error);
    const ancestor = await deps.git.isAncestor(
      repositoryPath,
      improvement.appliedCommit,
      tip.value,
    );
    if (ancestor.isErr()) return err(ancestor.error.message);
    return ancestor.value
      ? ok({ landed: true, appliedCommit: improvement.appliedCommit })
      : ok({ landed: false, appliedCommit: null });
  }
  return { check, useTip };
}

export async function fastForwardClone(
  deps: ImprovementLandedDependencies,
  improvement: ImprovementRow,
) {
  const settings = deps.repo.settings();
  const appLessons = improvement.target === "app" && improvement.source === "lessons";
  const configured =
    improvement.target === "harness" || appLessons
      ? deps.appRepository
      : improvement.target === "personal"
        ? settings.personalRepository
        : null;
  if (
    !configured ||
    (improvement.target === "personal" && !isAbsoluteClone(configured)) ||
    !improvement.repositoryPath ||
    !improvement.defaultBranch
  )
    return;
  if (!(await deps.git.hasOrigin(improvement.repositoryPath))) return;
  if (await deps.git.fastForward(improvement.repositoryPath, improvement.defaultBranch)) return;
  const at = deps.now();
  const message =
    improvement.target === "harness" ? staleHarnessClone : appLessons ? staleAppClone : staleClone;
  for (const item of deps.repo.items(improvement.id))
    deps.repo.updateItem(item.id, { error: message, updatedAt: at });
  deps.changed(improvement.id);
}

export async function finishLandedImprovement(
  deps: ImprovementLandedDependencies,
  improvement: ImprovementRow,
  appliedCommit: string,
  options: { strengthPaths?: readonly string[]; clearItems?: boolean } = {},
) {
  const repositoryPath = improvement.repositoryPath;
  let paths: string[] = [];
  if (options.strengthPaths) paths = [...options.strengthPaths];
  else if (repositoryPath) {
    const direct = await deps.git.changedPaths(repositoryPath, `${appliedCommit}^`, appliedCommit);
    if (direct.isOk()) paths = direct.value;
  }
  if (paths.length === 0) paths = deps.repo.items(improvement.id).map((item) => item.path);
  const at = deps.now();
  deps.repo.transaction(() => {
    const items = deps.repo.items(improvement.id);
    deps.repo.update(improvement.id, {
      appliedCommit,
      state: "applied",
      appliedAt: at,
      updatedAt: at,
    });
    if (options.clearItems) for (const item of items) deps.repo.deleteItem(item.id);
    else for (const item of items) deps.repo.updateItem(item.id, { error: null, updatedAt: at });
    if (improvement.source === "lessons")
      deps.repo.applyLessons(deps.repo.lessonIds(improvement.id), strengthOf(paths), at);
    deps.repo.addEvent({
      improvementId: improvement.id,
      at,
      kind: "apply_succeeded",
      count: items.length,
    });
  });
  deps.changed(improvement.id);
  if (repositoryPath && improvement.source === "criteria") {
    const branch = criteriaBranch(improvement.id);
    await deps.git.deleteRemoteBranch(repositoryPath, branch);
    await deps.git.removeBranch(repositoryPath, branch);
  }
  await fastForwardClone(deps, improvement);
}
