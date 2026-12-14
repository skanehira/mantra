import type { GhRunner } from "../../../../shared/gh/gh-runner";
import { createWorktreeGit } from "../../../../server/modules/workspace/adapter/git-cli";
import {
  createGitCli,
  createImplementationGit,
  createRunnerDesignGit,
  type GitRunner,
} from "../../workspace/adapter/git-cli";
import type { DesignGit, DesignWorkspaceGit } from "../domain/design-ports";
import type { ImplementationGit } from "../domain/impl-ports";
import type { RestoreWorktreeGit } from "../../conversation/usecase/restore-worktree";
import type { ImprovementGit } from "../domain/improvement-git-port";

export type RunnerGitPorts = {
  workspace: DesignWorkspaceGit & RestoreWorktreeGit;
  design: DesignGit;
  implementation: ImplementationGit;
  improvement?: ImprovementGit;
};

export function createRunnerGitPorts(
  gh: GhRunner,
  runner: GitRunner = createGitCli(),
): RunnerGitPorts {
  const workspace = createWorktreeGit(runner, gh);
  return {
    workspace,
    design: createRunnerDesignGit(runner, workspace),
    implementation: createImplementationGit(runner, gh),
  };
}
