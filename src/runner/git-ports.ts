import { createDiffGit, createGitCli, createWorktreeGit } from "../shared/workspace/git-cli";
import type { DiffFile } from "../shared/api/improvements";
import type { DiffFileLines } from "../shared/workspace/git-cli";
import type { RestoreWorktreeGit } from "./modules/conversation/usecase/restore-worktree";
import type { ImprovementGit } from "./modules/flow/domain/improvement-git-port";
import type { ImplementationGit } from "./modules/conversation/usecase/start-implementation";
import { createImplementationGit } from "./modules/conversation/adapter/implementation-git";
import type { WorktreeChanges } from "./modules/conversation/adapter/worktree-changes";
import type { MergeGit } from "./modules/conversation/domain/merge-approval";

export type RunnerGitPorts = {
  workspace: RestoreWorktreeGit;
  improvement?: ImprovementGit;
  implementation?: ImplementationGit;
  worktreeChanges?: WorktreeChanges;
  merge?: MergeGit;
  diff?: (cwd: string, base: string, head: string) => Promise<DiffFile[] | null>;
  fileLines?: (
    cwd: string,
    base: string,
    head: string,
    path: string,
  ) => Promise<DiffFileLines | null>;
};

export function createRunnerGitPorts(): RunnerGitPorts {
  const git = createGitCli();
  const diff = createDiffGit(git);
  return {
    workspace: createWorktreeGit(git),
    implementation: createImplementationGit(git),
    diff: (cwd, base, head) => diff.diff(cwd, base, head),
    fileLines: (cwd, base, head, path) => diff.file(cwd, base, head, path),
  };
}
