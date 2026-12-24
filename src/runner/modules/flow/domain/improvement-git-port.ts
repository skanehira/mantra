import type { Result } from "neverthrow";

export type ImprovementGitError = { message: string };
export type ImprovementFile = { path: string; size: number };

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
  listFiles(workspace: string): Promise<Result<ImprovementFile[], ImprovementGitError>>;
  readFile(workspace: string, path: string): Promise<string | null>;
  commit(
    workspace: string,
    changes: ReadonlyMap<string, string | null>,
    message: string,
  ): Promise<Result<string, ImprovementGitError>>;
  amend(
    workspace: string,
  ): Promise<Result<{ commit: string; changed: boolean }, ImprovementGitError>>;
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
  changedPaths(repositoryPath: string, from: string, to: string): Promise<string[]>;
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
  deleteRemoteBranch(repositoryPath: string, branch: string): Promise<void>;
  advance(
    repositoryPath: string,
    input: { defaultBranch: string; from: string; to: string },
  ): Promise<Result<void, ImprovementGitError & { kind: "moved" | "dirty" | "failed" }>>;
  fastForward(repositoryPath: string, defaultBranch: string): Promise<boolean>;
  contains(repositoryPath: string, defaultBranch: string, commit: string): Promise<boolean>;
}
