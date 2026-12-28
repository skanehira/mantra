import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { ImprovementTarget } from "../../../../shared/api/improvements";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  criteriaPath,
  editableRange,
  readableRange,
  truncateCriteria,
  type WorkspacePrompt,
} from "../domain/improvements";

export type CriteriaRepository = {
  path: string;
  defaultBranch: string;
  tip: string;
  text: string;
};

export type WorkspaceScope = {
  target: ImprovementTarget;
  personalPaths: readonly string[];
};

export function commentWorkspaceId(itemId: string) {
  return `comment-${itemId}`;
}

export function failureWorkspaceId(improvementId: string) {
  return `failure-${improvementId}`;
}

export function workspacePrompt(
  workspace: string,
  scope: WorkspaceScope,
  options: {
    additionalPaths?: readonly string[];
    editable?: string;
    readable?: string;
  } = {},
): WorkspacePrompt {
  return {
    path: workspace,
    ...(options.additionalPaths?.length ? { additionalPaths: options.additionalPaths } : {}),
    editable: options.editable ?? editableRange(scope.target, "lessons", scope.personalPaths),
    readable: options.readable ?? readableRange(scope.target, scope.personalPaths),
  };
}

export function workspaceRoots(workspace: string, scope: WorkspaceScope): string[] {
  return scope.target === "personal" && scope.personalPaths.length > 0
    ? scope.personalPaths.map((path) => join(workspace, path))
    : [workspace];
}

export function improvementWorkspace(deps: {
  git: ImprovementGit;
  state: string;
  id: () => string;
  appRepository: string;
}) {
  const { git, state, id } = deps;
  async function withWorkspace<T, E = string>(
    repositoryPath: string,
    workspaceId: string,
    commit: string,
    work: (workspace: string) => Promise<Result<T, E>>,
    scope?: WorkspaceScope,
  ): Promise<Result<T, E | string>> {
    const workspace = join(state, "improvements", "worktrees", workspaceId);
    let added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    if (added.isErr()) {
      await git.removeWorkspace(repositoryPath, workspace);
      added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    }
    if (added.isErr()) return err(`作業場所を作れませんでした: ${added.error.message}`);
    try {
      if (scope?.target === "personal" && scope.personalPaths.length > 0) {
        const sparse = await git.sparseCheckout(workspace, scope.personalPaths);
        if (sparse.isErr()) return err(`作業場所を作れませんでした: ${sparse.error.message}`);
      }
      return await work(workspace);
    } finally {
      await git.removeWorkspace(repositoryPath, workspace);
    }
  }
  async function readAtTip(
    repositoryPath: string,
    defaultBranch: string,
    path: string,
  ): Promise<Result<{ tip: string; content: string }, string>> {
    const fetched = await git.fetchTip(repositoryPath, defaultBranch);
    if (fetched.isErr()) return err(fetched.error.message);
    const result = await withWorkspace(
      repositoryPath,
      `read-${id()}`,
      fetched.value.tip,
      async (workspace): Promise<Result<string, string>> => {
        const content = await git.readFile(workspace, path);
        return content === null ? err(`${path} を読めませんでした。`) : ok(content);
      },
    );
    return result.map((content) => ({ tip: fetched.value.tip, content }));
  }
  async function loadCriteria(): Promise<Result<CriteriaRepository, string>> {
    const branch = await git.defaultBranch(deps.appRepository);
    if (branch.isErr()) return err("改善案を作る基準のファイルを読めませんでした。");
    const read = await readAtTip(deps.appRepository, branch.value, criteriaPath);
    if (read.isErr()) return err("改善案を作る基準のファイルを読めませんでした。");
    return ok({
      path: deps.appRepository,
      defaultBranch: branch.value,
      tip: read.value.tip,
      text: truncateCriteria(read.value.content),
    });
  }
  return { withWorkspace, readAtTip, loadCriteria };
}

export type ImprovementWorkspace = ReturnType<typeof improvementWorkspace>;
