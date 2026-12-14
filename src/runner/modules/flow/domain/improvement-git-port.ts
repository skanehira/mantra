import type { Result } from "neverthrow";

export type ImprovementGitError = { message: string };
export type ImprovementFile = { path: string; size: number };

export interface ImprovementGit {
  clone(input: {
    target: "harness" | "personal";
    repository: string;
  }): Promise<Result<string, ImprovementGitError>>;
  defaultBranch(repositoryPath: string): Promise<Result<string, ImprovementGitError>>;
  addWorkspace(input: {
    repositoryPath: string;
    defaultBranch: string;
    path: string;
    branch: string;
  }): Promise<Result<{ baseCommit: string }, ImprovementGitError>>;
  listFiles(workspace: string): Promise<Result<ImprovementFile[], ImprovementGitError>>;
  readFile(workspace: string, path: string): Promise<string | null>;
  commit(
    workspace: string,
    changes: ReadonlyMap<string, string | null>,
    message: string,
  ): Promise<Result<string, ImprovementGitError>>;
  revert(
    workspace: string,
    commit: string,
    message: string,
  ): Promise<Result<string, ImprovementGitError>>;
  removeWorkspace(repositoryPath: string, path: string): Promise<void>;
  deleteBranch(repositoryPath: string, branch: string): Promise<void>;
  fetchTip(
    repositoryPath: string,
    defaultBranch: string,
  ): Promise<Result<{ tip: string; origin: boolean }, ImprovementGitError & { fetch: boolean }>>;
  merge(
    repositoryPath: string,
    input: { tip: string; base: string; head: string; message: string },
  ): Promise<Result<string, ImprovementGitError & { conflict: boolean }>>;
  diff(
    repositoryPath: string,
    from: string,
    to: string,
  ): Promise<Result<string, ImprovementGitError>>;
  changedPaths(repositoryPath: string, from: string, to: string): Promise<string[]>;
  push(
    repositoryPath: string,
    commit: string,
    defaultBranch: string,
  ): Promise<Result<void, ImprovementGitError>>;
  advance(
    repositoryPath: string,
    input: { defaultBranch: string; from: string; to: string },
  ): Promise<Result<void, ImprovementGitError & { kind: "moved" | "dirty" | "failed" }>>;
  fastForward(repositoryPath: string, defaultBranch: string): Promise<boolean>;
  contains(repositoryPath: string, defaultBranch: string, commit: string): Promise<boolean>;
}
