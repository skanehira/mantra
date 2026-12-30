import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { err, ok } from "neverthrow";
import { runCommand, type CommandResult } from "../../../../shared/command";
import type { GitRunner } from "../../../../shared/workspace/git-cli";
import { gitMessage, isolatedMergeTree } from "../../../../shared/workspace/isolated-merge-tree";
import { createWorktreeChanges } from "./worktree-changes";
import type { MergeGit } from "../../../../shared/conversation/merge-approval";

const outputLineLimit = 20;
const outputCharLimit = 2000;

export type MergeCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string },
) => Promise<CommandResult>;

export type MergeGitOptions = {
  run?: MergeCommandRunner;
  appBin?: string;
};

export function withoutAppBin(
  path: string | undefined,
  appBin: string | undefined,
): string | undefined {
  if (path === undefined || appBin === undefined) return path;
  return path
    .split(delimiter)
    .filter((entry) => entry !== appBin)
    .join(delimiter);
}

function environmentWithoutAppBin(appBin: string | undefined): NodeJS.ProcessEnv | undefined {
  if (appBin === undefined) return undefined;
  const path = withoutAppBin(process.env.PATH, appBin);
  return path === undefined ? undefined : { PATH: path };
}

function failure(result: { stderr: string; stdout: string }, fallback: string): string {
  return gitMessage({ stdout: result.stdout, stderr: result.stderr, exitCode: 1 }) || fallback;
}

export function outputSummary(result: { stderr: string; stdout: string }): string {
  const source = result.stderr.trim() !== "" ? result.stderr : result.stdout;
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
  const tail = lines.slice(-outputLineLimit);
  const chars = Array.from(tail.join(" / "));
  const truncated = lines.length > outputLineLimit || chars.length > outputCharLimit;
  const text = chars.slice(-outputCharLimit).join("");
  return truncated ? `…${text}` : text;
}

function pushOutputSummary(result: { stderr: string; stdout: string }): string {
  return outputSummary({
    stdout: result.stdout,
    stderr: result.stderr
      .split(/\r?\n/)
      .filter((line) => !/^error: failed to push some refs\b/.test(line))
      .join("\n"),
  });
}

function parseWorktrees(output: string) {
  const entries: { path: string; branch: string | null }[] = [];
  let current: { path: string; branch: string | null } | undefined;
  for (const token of output.split("\0")) {
    if (token.startsWith("worktree ")) {
      current = { path: token.slice(9), branch: null };
      entries.push(current);
    } else if (current && token.startsWith("branch "))
      current.branch = token.slice(7).replace(/^refs\/heads\//, "");
  }
  return entries;
}

export function createMergeGit(git: GitRunner, options: MergeGitOptions = {}): MergeGit {
  const vpEnvironment = environmentWithoutAppBin(options.appBin);
  const runCommandFn: MergeCommandRunner =
    options.run ??
    ((command, args, commandOptions) =>
      runCommand(command, args, {
        cwd: commandOptions.cwd,
        ...(vpEnvironment === undefined ? {} : { env: vpEnvironment }),
      }));
  const run = (cwd: string, args: string[]) => git.run(args, { cwd });
  const uncommittedChanges = createWorktreeChanges(git);
  return {
    async worktreeHead(cwd) {
      const result = await run(cwd, ["rev-parse", "--verify", "HEAD"]);
      if (result.exitCode !== 0)
        return err(failure(result, "作業場所の HEAD を確認できませんでした"));
      return ok(result.stdout.trim());
    },
    async findDefaultBranchWorktree(projectPath, defaultBranch) {
      const result = await run(projectPath, ["worktree", "list", "--porcelain", "-z"]);
      if (result.exitCode !== 0) return err(failure(result, "worktree を一覧できませんでした"));
      const entry = parseWorktrees(result.stdout).find((value) => value.branch === defaultBranch);
      return ok(entry ? { path: entry.path, temporary: false } : null);
    },
    async createTemporaryWorktree(projectPath, defaultBranch) {
      const path = await mkdtemp(join(tmpdir(), "mantra-merge-"));
      const cleanup = async () => {
        await run(projectPath, ["worktree", "remove", "--force", path]).catch(() => undefined);
        await rm(path, { recursive: true, force: true }).catch(() => undefined);
      };
      const result = await run(projectPath, ["worktree", "add", path, defaultBranch]);
      if (result.exitCode !== 0) {
        await rm(path, { recursive: true, force: true }).catch(() => undefined);
        return err(failure(result, "一時的な worktree を作れませんでした"));
      }
      const head = await run(path, ["symbolic-ref", "--quiet", "HEAD"]);
      if (head.exitCode !== 0 || head.stdout.trim() !== `refs/heads/${defaultBranch}`) {
        await cleanup();
        return err(
          head.exitCode !== 0
            ? failure(head, "一時的な worktree のブランチを確認できませんでした")
            : `一時的な worktree が既定ブランチ ${defaultBranch} を checkout していません。`,
        );
      }
      return ok({ path, temporary: true });
    },
    async removeTemporaryWorktree(projectPath, path) {
      const result = await run(projectPath, ["worktree", "remove", "--force", path]);
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
      if (result.exitCode !== 0)
        return err(failure(result, "一時的な worktree を消せませんでした"));
      return ok(undefined);
    },
    uncommittedChanges: (cwd) => uncommittedChanges(cwd),
    async inMergeOrRebase(worktreePath) {
      for (const name of ["MERGE_HEAD", "rebase-merge", "rebase-apply"]) {
        const result = await run(worktreePath, [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          name,
        ]);
        if (result.exitCode !== 0)
          return err(failure(result, "作業場所の状態を確認できませんでした"));
        if (existsSync(result.stdout.trim())) return ok(true);
      }
      return ok(false);
    },
    async defaultBranchTip(projectPath, defaultBranch) {
      const result = await run(projectPath, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${defaultBranch}^{commit}`,
      ]);
      if (result.exitCode === 0) return ok(result.stdout.trim());
      if (result.exitCode === 1) return ok(null);
      return err(failure(result, "既定ブランチの先端を確認できませんでした"));
    },
    async mergeTree(projectPath, ours, theirs) {
      const merged = await isolatedMergeTree(git, projectPath, ours, null, theirs, "repository");
      if (merged.isErr()) return err(merged.error.message);
      if (merged.value.exitCode === 0)
        return ok({ conflict: false, tree: merged.value.stdout.split("\0")[0]!.trim() });
      if (merged.value.exitCode === 1) return ok({ conflict: true, tree: null });
      return err(failure(merged.value, "git merge-tree を実行できませんでした"));
    },
    async commitMessage(projectPath, from, to) {
      const result = await run(projectPath, [
        "log",
        "--reverse",
        "--no-merges",
        "--format=%B",
        `${from}..${to}`,
      ]);
      if (result.exitCode !== 0)
        return err(failure(result, "マージのコミットのメッセージを作れませんでした"));
      return ok(result.stdout.trim());
    },
    async commitTree(projectPath, tree, parent, message) {
      const result = await run(projectPath, ["commit-tree", tree, "-p", parent, "-m", message]);
      if (result.exitCode !== 0) return err(failure(result, "マージのコミットを作れませんでした"));
      return ok(result.stdout.trim());
    },
    async resetHard(worktreePath, commit) {
      const result = await run(worktreePath, ["reset", "--hard", commit]);
      if (result.exitCode !== 0) return err(failure(result, "既定ブランチを進められませんでした"));
      return ok(undefined);
    },
    async parentOf(projectPath, commit) {
      const result = await run(projectPath, ["rev-list", "--parents", "-n", "1", commit]);
      if (result.exitCode !== 0) return err(failure(result, "コミットの親を確認できませんでした"));
      const parts = result.stdout.trim().split(/\s+/);
      return ok(parts.length > 1 ? parts[1]! : null);
    },
    async hasOrigin(projectPath) {
      const result = await run(projectPath, ["remote"]);
      if (result.exitCode !== 0) return err(failure(result, "リモートを確認できませんでした"));
      return ok(result.stdout.split(/\r?\n/).includes("origin"));
    },
    async dependencyDefinitionsChanged(cwd, from, to) {
      const result = await run(cwd, [
        "diff",
        "--name-only",
        from,
        to,
        "--",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "patches",
      ]);
      if (result.exitCode !== 0)
        return err(failure(result, "依存の定義の差分を確認できませんでした"));
      return ok(result.stdout.trim().length > 0);
    },
    async hasPackageJson(cwd) {
      return existsSync(join(cwd, "package.json"));
    },
    async hasNodeModules(cwd) {
      return existsSync(join(cwd, "node_modules"));
    },
    async installDependencies(cwd) {
      const result = await runCommandFn("vp", ["install", "--frozen-lockfile"], { cwd });
      if (result.exitCode !== 0)
        return err(
          outputSummary(result) || `vp install が終了コード ${result.exitCode} で終わりました。`,
        );
      return ok(undefined);
    },
    async pushDefaultBranch(cwd, defaultBranch, commit) {
      const result = await run(cwd, ["push", "origin", `${commit}:refs/heads/${defaultBranch}`]);
      if (result.exitCode !== 0) return err(pushOutputSummary(result));
      return ok(undefined);
    },
    async fetchDefaultBranch(projectPath, defaultBranch) {
      const fetched = await run(projectPath, ["fetch", "origin", defaultBranch]);
      if (fetched.exitCode !== 0)
        return err(failure(fetched, "origin から既定ブランチを取得できませんでした"));
      const tip = await run(projectPath, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${defaultBranch}^{commit}`,
      ]);
      if (tip.exitCode === 0) return ok(tip.stdout.trim());
      if (tip.exitCode === 1) return ok(null);
      return err(failure(tip, "origin の既定ブランチの先端を確認できませんでした"));
    },
    async isAncestor(projectPath, ancestor, descendant) {
      const result = await run(projectPath, ["merge-base", "--is-ancestor", ancestor, descendant]);
      if (result.exitCode === 0) return ok(true);
      if (result.exitCode === 1) return ok(false);
      return err(failure(result, "既定ブランチの系譜を確認できませんでした"));
    },
  };
}
