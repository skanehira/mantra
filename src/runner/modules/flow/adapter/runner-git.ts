import {
  createGitCli,
  createWorktreeGit,
} from "../../../../server/modules/workspace/adapter/git-cli";
import type { RestoreWorktreeGit } from "../../conversation/usecase/restore-worktree";
import type { ImprovementGit } from "../domain/improvement-git-port";

export type RunnerGitPorts = {
  workspace: RestoreWorktreeGit;
  improvement?: ImprovementGit;
};

export function createRunnerGitPorts(): RunnerGitPorts {
  return { workspace: createWorktreeGit(createGitCli()) };
}
