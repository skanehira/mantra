import {
  createGitCli,
  createWorktreeGit,
} from "../../../../server/modules/workspace/adapter/git-cli";
import type { RestoreWorktreeGit } from "../../conversation/usecase/restore-worktree";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImplementationGit } from "../../conversation/usecase/start-implementation";
import { createImplementationGit } from "../../conversation/adapter/implementation-git";
import type { WorktreeChanges } from "../../conversation/adapter/worktree-changes";
import type { MergeGit } from "../../conversation/domain/merge-approval";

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
