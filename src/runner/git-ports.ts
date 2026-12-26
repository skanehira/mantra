import { createGitCli, createWorktreeGit } from "../shared/workspace/git-cli";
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
};

export function createRunnerGitPorts(): RunnerGitPorts {
  const git = createGitCli();
  return {
    workspace: createWorktreeGit(git),
    implementation: createImplementationGit(git),
  };
}
