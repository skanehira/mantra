import { err, ok, type Result } from "neverthrow";
import type { GitRunner } from "../../../../server/modules/workspace/adapter/git-cli";
import { createWorktreeGit } from "../../../../server/modules/workspace/adapter/git-cli";
import type { ImplementationGit } from "../usecase/start-implementation";

type Failure = { message: string };
type GitTree = { path: string; branch: string | null; head: string; locked: string | null };

function failure(message: string): Failure {
  return { message };
}

function gitMessage(stderr: string, stdout: string, fallback: string): string {
  const lines = (stderr || stdout).trim().split(/\r?\n/);
  return lines.find((line) => /^(fatal|error):/i.test(line)) ?? lines[0] ?? fallback;
}

export function createImplementationGit(runner: GitRunner): ImplementationGit {
  const port = createWorktreeGit(runner);
  const run = async (cwd: string, args: string[]) => {
    try {
      return await runner.run(args, { cwd });
    } catch (error) {
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: 1,
      };
    }
  };
  const map = <T>(result: Promise<Result<T, { message: string }>>): Promise<Result<T, Failure>> =>
    result.then((value) => (value.isErr() ? err(failure(value.error.message)) : ok(value.value)));
  const regularFileAt = async (
    cwd: string,
    rev: string,
    path: string,
  ): Promise<Result<boolean, Failure>> => {
    const result = await run(cwd, ["ls-tree", "-z", rev, "--", path]);
    if (result.exitCode !== 0)
      return err(
        failure(gitMessage(result.stderr, result.stdout, "git のファイルを確認できませんでした")),
      );
    const entries = result.stdout.split("\0").filter(Boolean);
    if (entries.length !== 1) return ok(false);
    const tab = entries[0]!.indexOf("\t");
    if (tab < 0) return ok(false);
    const meta = entries[0]!.slice(0, tab).split(" ");
    const entryPath = entries[0]!.slice(tab + 1);
    return ok(
      entryPath === path && meta[1] === "blob" && (meta[0] === "100644" || meta[0] === "100755"),
    );
  };
  return {
    list: (cwd) => map(port.list(cwd)),
    exists: (path) => map(port.exists(path)),
    branchExists: (cwd, branch) => map(port.branchExists(cwd, branch)),
    exclude: (cwd) => map(port.exclude(cwd)),
    fetch: (cwd, branch, signal) => map(port.fetch(cwd, branch, signal)),
    add: async (cwd, path, branch, start, lockReason) => {
      const result = await port.add(cwd, path, branch, start, lockReason);
      return result.isErr() ? err(failure(result.error.message)) : ok(undefined);
    },
    remove: async (cwd, path) => {
      const result = await port.remove(cwd, path);
      return result.isErr() ? err(failure(result.error.message)) : ok(undefined);
    },
    async deleteBranch(cwd, branch, tip) {
      const result = await port.deleteBranch(cwd, branch, tip);
      return result.isErr() ? err(failure(result.error.message)) : ok(undefined);
    },
    async status(project, tree: GitTree) {
      const result = await port.status(
        { id: project.id, path: project.path, defaultBranch: project.defaultBranch },
        tree,
        [],
      );
      return result.isErr()
        ? err(failure(result.error.message))
        : ok({ uncommittedCount: result.value.uncommittedCount });
    },
    async resolveCommit(cwd, ref) {
      const result = await run(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      if (result.exitCode === 0) return ok(result.stdout.trim());
      if (result.exitCode === 1) return ok(null);
      return err(
        failure(gitMessage(result.stderr, result.stdout, "git のコミットを確認できませんでした")),
      );
    },
    async isAncestor(cwd, ancestor, descendant) {
      const result = await run(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
      if (result.exitCode === 0) return ok(true);
      if (result.exitCode === 1) return ok(false);
      return err(
        failure(gitMessage(result.stderr, result.stdout, "git の履歴を確認できませんでした")),
      );
    },
    regularFileAt,
    async readFileAt(cwd, rev, path) {
      const regular = await regularFileAt(cwd, rev, path);
      if (regular.isErr()) return err(regular.error);
      if (!regular.value) return ok(null);
      const result = await run(cwd, ["cat-file", "-p", `${rev}:${path}`]);
      if (result.exitCode !== 0)
        return err(
          failure(gitMessage(result.stderr, result.stdout, "git のファイルを読めませんでした")),
        );
      return ok(result.stdout);
    },
    worktreeCreationComplete: (path, identity, lockReason) =>
      port.worktreeCreationComplete(path, identity, lockReason),
    releaseCreationLock: (path, identity, lockReason) =>
      port.releaseCreationLock(path, identity, lockReason),
  };
}
