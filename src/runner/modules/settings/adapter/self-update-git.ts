import { execFile } from "node:child_process";
import type { SelfUpdateGit } from "../domain/self-update-ports";

export type { SelfUpdateGit };

const commitIdPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fetchTimeoutMs = 60_000;
const commandTimeoutMs = 30_000;

type GitResult = { ok: boolean; stdout: string; stderr: string };

export type GitCommandRunner = (
  repository: string,
  args: string[],
  timeoutMs: number,
) => Promise<GitResult>;

export const runGitCommand: GitCommandRunner = (repository, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      "git",
      ["-C", repository, ...args],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({ ok: error === null, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });

export function createSelfUpdateGit(run: GitCommandRunner = runGitCommand): SelfUpdateGit {
  async function currentBranch(repository: string): Promise<string | null> {
    const result = await run(
      repository,
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      commandTimeoutMs,
    );
    const branch = result.stdout.trim();
    return result.ok && branch ? branch : null;
  }
  async function hasTrackedChanges(repository: string): Promise<boolean> {
    const result = await run(
      repository,
      ["status", "--porcelain", "--untracked-files=no"],
      commandTimeoutMs,
    );
    return result.ok && result.stdout.trim().length > 0;
  }
  async function defaultBranch(repository: string): Promise<string> {
    const result = await run(
      repository,
      ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
      commandTimeoutMs,
    );
    const name = result.stdout.trim();
    if (result.ok && name.startsWith("origin/")) return name.slice("origin/".length);
    return "main";
  }
  return {
    defaultBranch,
    currentBranch,
    hasTrackedChanges,
    async fetchOrigin(repository, branch) {
      const result = await run(repository, ["fetch", "origin", branch], fetchTimeoutMs);
      return result.ok;
    },
    async tip(repository, ref) {
      const result = await run(
        repository,
        ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
        commandTimeoutMs,
      );
      const commit = result.stdout.trim();
      return result.ok && commitIdPattern.test(commit) ? commit : null;
    },
    async isAncestor(repository, ancestor, descendant) {
      const result = await run(
        repository,
        ["merge-base", "--is-ancestor", ancestor, descendant],
        commandTimeoutMs,
      );
      return result.ok;
    },
    async dependencyDefinitionChanged(repository, from, target) {
      const result = await run(
        repository,
        [
          "diff",
          "--name-only",
          from,
          target,
          "--",
          "package.json",
          "pnpm-lock.yaml",
          "pnpm-workspace.yaml",
          "patches",
        ],
        commandTimeoutMs,
      );
      return result.ok && result.stdout.trim().length > 0;
    },
    async verifySwitchable(repository, branch, target) {
      if ((await currentBranch(repository)) !== branch)
        return { ok: false, reason: "既定ブランチで動いていないので、切り替えをやめます。" };
      if (await hasTrackedChanges(repository))
        return { ok: false, reason: "追跡しているファイルに変更があるので、切り替えをやめます。" };
      const added = await run(
        repository,
        ["diff", "--name-only", "--diff-filter=A", "-z", "HEAD", target],
        commandTimeoutMs,
      );
      if (!added.ok)
        return {
          ok: false,
          reason: "対象で増えるファイルを確かめられなかったので、切り替えをやめます。",
        };
      const untracked = await run(
        repository,
        ["ls-files", "--others", "--exclude-standard", "-z"],
        commandTimeoutMs,
      );
      if (!untracked.ok)
        return {
          ok: false,
          reason: "追跡していないファイルを確かめられなかったので、切り替えをやめます。",
        };
      const untrackedSet = new Set(untracked.stdout.split("\0").filter(Boolean));
      const collisions = added.stdout
        .split("\0")
        .filter(Boolean)
        .filter((path) => untrackedSet.has(path));
      if (collisions.length > 0)
        return {
          ok: false,
          reason: `対象で増えるファイルと同じ名前の追跡していないファイルがあるので、切り替えをやめます: ${collisions.join(", ")}`,
        };
      return { ok: true };
    },
  };
}
