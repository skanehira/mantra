import { err, ok, type Result } from "neverthrow";
import type { GitRunner } from "../../../../server/modules/workspace/adapter/git-cli";
import { parseUncommittedPaths } from "../../../../shared/conversation/uncommitted-paths";

export type WorktreeChanges = (cwd: string) => Promise<Result<string[], string>>;

export function createWorktreeChanges(
  git: GitRunner,
  deadline = () => AbortSignal.timeout(10_000),
): WorktreeChanges {
  return async (cwd) => {
    const result = await git.run(
      ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
      { cwd, signal: deadline() },
    );
    if (result.exitCode !== 0)
      return err(result.stderr.trim().split(/\r?\n/)[0] || "git status を実行できませんでした");
    try {
      return ok(parseUncommittedPaths(result.stdout));
    } catch (error) {
      return err(
        error instanceof Error ? error.message : "git status の結果を読み取れませんでした",
      );
    }
  };
}
