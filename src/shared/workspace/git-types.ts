import type { Result } from "neverthrow";
import type { CommandOptions, CommandResult } from "../command";
import type { LockObserver } from "./recorded-lock";
import type { WorktreeConflict } from "./worktree-safety";

export type WorktreeError = {
  code: "invalid_input" | "not_found" | "conflict" | "internal" | "worktree_failed";
  message: string;
  details?: WorktreeConflict["details"];
};
export type WorktreeProject = {
  id: string;
  path: string;
  defaultBranch: string;
};
export type GitWorktree = {
  path: string;
  branch: string | null;
  head: string;
  locked: string | null;
};
export interface IgnorePort {
  ignored(cwd: string, paths: string[], signal: AbortSignal): Promise<Set<string>>;
}
export interface GitRunner {
  run(args: string[], opts: CommandOptions): Promise<CommandResult>;
}
export interface WorktreeGitPort {
  list(cwd: string): Promise<Result<GitWorktree[], WorktreeError>>;
  status(
    project: WorktreeProject,
    worktree: GitWorktree,
    mergedPrHeads: string[],
  ): Promise<Result<WorktreeStatus, WorktreeError>>;
  exists(path: string): Promise<Result<boolean, WorktreeError>>;
  branchExists(cwd: string, branch: string): Promise<Result<boolean, WorktreeError>>;
  exclude(cwd: string): Promise<Result<void, WorktreeError>>;
  fetch(cwd: string, branch: string, signal?: AbortSignal): Promise<Result<void, WorktreeError>>;
  remoteBranchExists(cwd: string, branch: string): Promise<Result<boolean, WorktreeError>>;
  add(
    cwd: string,
    path: string,
    branch: string,
    start: string | null,
    lockReason?: string,
    signal?: AbortSignal,
  ): Promise<Result<void, WorktreeError>>;
  remove(cwd: string, path: string): Promise<Result<void, WorktreeError>>;
  removeForce(
    cwd: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Result<void, WorktreeError>>;
  resolveStart(cwd: string, ref: string): Promise<Result<string, WorktreeError>>;
  branchTip(cwd: string, branch: string): Promise<Result<string | null, WorktreeError>>;
  unpushedAt(
    project: WorktreeProject,
    tip: string,
    mergedPrHeads?: string[],
  ): Promise<Result<number, WorktreeError>>;
  unmergedAt(
    project: WorktreeProject,
    tip: string,
    mergedPrHeads?: string[],
  ): Promise<Result<number, WorktreeError>>;
  hasOrigin(cwd: string): Promise<Result<boolean, WorktreeError>>;
  remoteBranchTip(
    cwd: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<Result<string | null, { message: string; timedOut?: boolean }>>;
  deleteRemoteBranch(
    cwd: string,
    branch: string,
    tip: string,
    signal?: AbortSignal,
  ): Promise<Result<void, { changed: boolean; message: string; timedOut?: boolean }>>;
  deleteBranch(
    cwd: string,
    branch: string,
    tip: string,
  ): Promise<Result<void, { changed: boolean; message: string }>>;
  prune(cwd: string): Promise<Result<void, WorktreeError>>;
  protect(
    project: WorktreeProject,
    current: { path: string; head: string; branch: string | null } | null,
    observer?: LockObserver,
  ): Promise<
    Result<{ release(): Promise<void>; files?: { path: string; key: string }[] }, WorktreeError>
  >;
  commonDir(cwd: string): Promise<Result<string, WorktreeError>>;
}
export type ProjectError = {
  code: "invalid_input" | "conflict" | "not_found" | "internal" | "runner_unavailable";
  message: string;
};
export type ProjectLocation = { git: true; path: string; repositoryPath: string } | { git: false };
export type ProjectGit = {
  locate(cwd: string): Promise<Result<ProjectLocation, ProjectError>>;
  defaultBranch(cwd: string): Promise<Result<string, ProjectError>>;
  hasBranch(cwd: string, branch: string): Promise<boolean>;
};
export type WorktreeStatus = {
  uncommittedCount: number;
  uncommittedSample: string[];
  unpushedCount: number;
  missing: boolean;
  head: string;
  branch: string | null;
};
export const WORKTREE_CONFLICT: WorktreeError = {
  code: "conflict",
  message: "同じ名前の worktree、フォルダ、または使用中のブランチがあります",
};

export const WORKTREE_CHANGED: WorktreeError = {
  code: "conflict",
  message: "worktree またはブランチの状態が変わりました。もう一度操作してください",
};
