import type { Result } from "neverthrow";

export type ImprovementGitError = { message: string };

export type ImprovementRebaseConflict = { path: string; content: string };

export interface ImprovementGit {
  clone(input: {
    target: "personal";
    repository: string;
  }): Promise<Result<string, ImprovementGitError>>;
  defaultBranch(repositoryPath: string): Promise<Result<string, ImprovementGitError>>;
  addWorkspace(input: {
    repositoryPath: string;
    path: string;
    commit: string;
  }): Promise<Result<void, ImprovementGitError>>;
  updateBranch(
    repositoryPath: string,
    branch: string,
    commit: string,
  ): Promise<Result<void, ImprovementGitError>>;
  sparseCheckout(
    workspace: string,
    paths: readonly string[],
  ): Promise<Result<void, ImprovementGitError>>;
  readFile(workspace: string, path: string): Promise<string | null>;
  readFileAt(workspace: string, commit: string, path: string): Promise<string | null>;
  commitMessage(workspace: string, commit: string): Promise<string | null>;
  commit(
    workspace: string,
    changes: ReadonlyMap<string, string | null>,
    message: string,
  ): Promise<Result<string, ImprovementGitError>>;
  amend(
    workspace: string,
  ): Promise<Result<{ commit: string; changed: boolean }, ImprovementGitError>>;
  rebase(input: {
    repositoryPath: string;
    workspace: string;
    baseCommit: string;
    headCommit: string;
    message: string;
  }): Promise<
    Result<{ commit: string | null; conflicts: ImprovementRebaseConflict[] }, ImprovementGitError>
  >;
  removeWorkspace(repositoryPath: string, path: string): Promise<void>;
  removeBranch(repositoryPath: string, branch: string): Promise<void>;
  fetchTip(
    repositoryPath: string,
    defaultBranch: string,
  ): Promise<Result<{ tip: string; origin: boolean }, ImprovementGitError & { fetch: boolean }>>;
  diff(
    repositoryPath: string,
    from: string,
    to: string,
    path?: string,
  ): Promise<Result<string, ImprovementGitError>>;
  changedPaths(
    repositoryPath: string,
    from: string,
    to: string,
  ): Promise<Result<string[], ImprovementGitError>>;
  push(
    repositoryPath: string,
    commit: string,
    defaultBranch: string,
  ): Promise<Result<void, ImprovementGitError>>;
  hasOrigin(repositoryPath: string): Promise<boolean>;
  pushBranch(
    repositoryPath: string,
    branch: string,
    commit: string,
    forceWithLease: boolean,
  ): Promise<Result<void, ImprovementGitError>>;
  hasRemoteBranch(repositoryPath: string, branch: string): Promise<boolean>;
  deleteRemoteBranch(repositoryPath: string, branch: string): Promise<void>;
  advance(
    repositoryPath: string,
    input: { defaultBranch: string; from: string; to: string },
  ): Promise<Result<void, ImprovementGitError & { kind: "moved" | "dirty" | "failed" }>>;
  fastForward(repositoryPath: string, defaultBranch: string): Promise<boolean>;
  isAncestor(
    repositoryPath: string,
    commit: string,
    tip: string,
  ): Promise<Result<boolean, ImprovementGitError>>;
}
