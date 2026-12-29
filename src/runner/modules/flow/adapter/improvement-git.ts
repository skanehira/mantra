import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { err, ok, type Result } from "neverthrow";
import { runCommand, type CommandResult } from "../../../../shared/command";
import {
  improvementGitTimeoutMs,
  improvementRepositorySource,
} from "../../../../shared/settings/improvement";
import { gitMessage } from "../../../../shared/workspace/isolated-merge-tree";
import type { ImprovementGit, ImprovementGitError } from "../domain/improvement-git-port";

const gitEnv = { GIT_TERMINAL_PROMPT: "0" };

const within = (root: string, path: string) => {
  const rest = relative(root, path);
  return !isAbsolute(rest) && rest.split(sep)[0] !== "..";
};

async function insideWorkspace(workspace: string, path: string): Promise<string | null> {
  const root = await realpath(workspace);
  const file = resolve(root, path);
  if (file === root || !within(root, file)) return null;
  let parent = dirname(file);
  let real = await realpath(parent).catch(() => null);
  while (real === null) {
    parent = dirname(parent);
    real = await realpath(parent).catch(() => null);
  }
  if (!within(root, real)) return null;
  const info = await lstat(file).catch(() => null);
  return info?.isSymbolicLink() ? null : file;
}

export function createImprovementGit(options: {
  state: string;
  home: string;
  stop?: AbortSignal;
}): ImprovementGit {
  const stop = options.stop ?? new AbortController().signal;
  const noHooks = ["-c", "core.hooksPath=/dev/null"];
  const run = (cwd: string, args: string[], stdin?: string) =>
    runCommand("git", [...noHooks, ...args], {
      cwd,
      env: gitEnv,
      stdin,
      signal: AbortSignal.any([stop, AbortSignal.timeout(improvementGitTimeoutMs)]),
    });
  const failure = (result: CommandResult): ImprovementGitError => ({ message: gitMessage(result) });
  const checked = async (
    cwd: string,
    args: string[],
    stdin?: string,
  ): Promise<Result<string, ImprovementGitError>> => {
    const result = await run(cwd, args, stdin);
    return result.exitCode === 0 ? ok(result.stdout.trim()) : err(failure(result));
  };
  const hasOrigin = async (cwd: string) =>
    (await run(cwd, ["remote", "get-url", "origin"])).exitCode === 0;
  const commitHead = async (cwd: string, message: string) => {
    const committed = await checked(cwd, ["commit", "--no-verify", "-q", "-F", "-"], message);
    return committed.isErr() ? err(committed.error) : checked(cwd, ["rev-parse", "HEAD"]);
  };
  const clean = async (cwd: string) => {
    const status = await run(cwd, ["status", "--porcelain"]);
    return status.exitCode === 0 && status.stdout.trim() === "";
  };
  const fetchTip: ImprovementGit["fetchTip"] = async (repositoryPath, defaultBranch) => {
    if (await hasOrigin(repositoryPath)) {
      const fetched = await run(repositoryPath, ["fetch", "-q", "origin", defaultBranch]);
      if (fetched.exitCode !== 0) return err({ ...failure(fetched), fetch: true });
      const tip = await checked(repositoryPath, [
        "rev-parse",
        "--verify",
        `refs/remotes/origin/${defaultBranch}^{commit}`,
      ]);
      return tip.isErr()
        ? err({ ...tip.error, fetch: false })
        : ok({ tip: tip.value, origin: true });
    }
    const tip = await checked(repositoryPath, [
      "rev-parse",
      "--verify",
      `refs/heads/${defaultBranch}^{commit}`,
    ]);
    return tip.isErr()
      ? err({ ...tip.error, fetch: false })
      : ok({ tip: tip.value, origin: false });
  };
  return {
    fetchTip,
    async clone({ target, repository }) {
      if (repository.startsWith("/") || repository.startsWith("~/")) {
        const path = repository.startsWith("~/")
          ? join(options.home, repository.slice(2))
          : repository;
        const opened = await checked(path, ["rev-parse", "--git-dir"]).catch(() =>
          err({ message: `${repository} を開けませんでした` }),
        );
        return opened.map(() => path);
      }
      const source = improvementRepositorySource(repository, options.home);
      const path = join(options.state, "improvements", "repos", target);
      if (existsSync(path)) {
        const url = await run(path, ["config", "--get", "remote.origin.url"]);
        if (url.exitCode === 0 && url.stdout.trim() === source) return ok(path);
        await rm(path, { recursive: true, force: true });
      }
      await mkdir(dirname(path), { recursive: true });
      return (await checked(dirname(path), ["clone", "-q", source, path])).map(() => path);
    },
    async defaultBranch(repositoryPath) {
      const remote = await run(repositoryPath, [
        "symbolic-ref",
        "--quiet",
        "--short",
        "refs/remotes/origin/HEAD",
      ]);
      if (remote.exitCode === 0) return ok(remote.stdout.trim().replace(/^origin\//, ""));
      if (await hasOrigin(repositoryPath)) {
        const listed = await checked(repositoryPath, ["ls-remote", "--symref", "origin", "HEAD"]);
        if (listed.isErr()) return err(listed.error);
        const match = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(listed.value);
        if (match) return ok(match[1]!);
      }
      if (await hasOrigin(repositoryPath)) {
        const branch = await checked(repositoryPath, [
          "symbolic-ref",
          "--quiet",
          "--short",
          "HEAD",
        ]);
        if (branch.isOk()) return branch;
      }
      const head = await checked(repositoryPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      return head.isErr() ? ok("main") : head;
    },
    async addWorkspace({ repositoryPath, path, commit }) {
      await mkdir(dirname(path), { recursive: true });
      const added = await checked(repositoryPath, [
        "worktree",
        "add",
        "-q",
        "--detach",
        path,
        commit,
      ]);
      return added.map(() => undefined);
    },
    async updateBranch(repositoryPath, branch, commit) {
      return (await checked(repositoryPath, ["update-ref", `refs/heads/${branch}`, commit])).map(
        () => undefined,
      );
    },
    async sparseCheckout(workspace, paths) {
      const patterns = await Promise.all(
        paths.map(async (path) => {
          const info = await stat(join(workspace, path)).catch(() => null);
          return info?.isFile() ? `/${path}` : `/${path}/`;
        }),
      );
      return (await checked(workspace, ["sparse-checkout", "set", "--no-cone", ...patterns])).map(
        () => undefined,
      );
    },
    async readFile(workspace, path) {
      const file = await insideWorkspace(workspace, path);
      return file === null ? null : readFile(file, "utf8").catch(() => null);
    },
    async readFileAt(workspace, commit, path) {
      const result = await run(workspace, ["show", `${commit}:${path}`]);
      return result.exitCode === 0 ? result.stdout : null;
    },
    async commitMessage(workspace, commit) {
      const result = await run(workspace, ["log", "-1", "--format=%B", commit]);
      return result.exitCode === 0 ? result.stdout.replace(/\n+$/, "") : null;
    },
    async commit(workspace, changes, message) {
      const writes: [string, string | null][] = [];
      for (const [path, content] of changes) {
        const file = await insideWorkspace(workspace, path);
        if (file === null) return err({ message: `${path} は作業場所の外を指します。` });
        writes.push([file, content]);
      }
      for (const [file, content] of writes) {
        if (content === null) await unlink(file).catch(() => {});
        else {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, content);
        }
      }
      const added = await checked(workspace, ["add", "-A", "--", ...changes.keys()]);
      return added.isErr() ? err(added.error) : commitHead(workspace, message);
    },
    async amend(workspace) {
      const status = await run(workspace, ["status", "--porcelain"]);
      if (status.exitCode !== 0) return err(failure(status));
      if (status.stdout.trim() === "") {
        const head = await checked(workspace, ["rev-parse", "HEAD"]);
        return head.map((commit) => ({ commit, changed: false }));
      }
      const added = await checked(workspace, ["add", "-A"]);
      if (added.isErr()) return err(added.error);
      const amended = await checked(workspace, [
        "commit",
        "--amend",
        "--no-edit",
        "--no-verify",
        "-q",
      ]);
      if (amended.isErr()) return err(amended.error);
      return (await checked(workspace, ["rev-parse", "HEAD"])).map((commit) => ({
        commit,
        changed: true,
      }));
    },
    async rebase({ repositoryPath, workspace, baseCommit, headCommit, message }) {
      const patch = await run(repositoryPath, [
        "diff",
        "--binary",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        baseCommit,
        headCommit,
        "--",
      ]);
      if (patch.exitCode !== 0) return err(failure(patch));
      if (patch.stdout.trim() === "") {
        const head = await checked(workspace, ["rev-parse", "HEAD"]);
        return head.map((commit) => ({ commit, conflicts: [] }));
      }
      const applied = await run(
        workspace,
        ["apply", "--3way", "--index", "--whitespace=nowarn"],
        patch.stdout,
      );
      if (applied.exitCode === 0) {
        const status = await run(workspace, ["status", "--porcelain"]);
        if (status.exitCode === 0 && status.stdout.trim() === "") {
          const head = await checked(workspace, ["rev-parse", "HEAD"]);
          return head.map((commit) => ({ commit, conflicts: [] }));
        }
        const committed = await checked(workspace, ["commit", "--no-verify", "-q", "-m", message]);
        if (committed.isErr()) return err(committed.error);
        return (await checked(workspace, ["rev-parse", "HEAD"])).map((commit) => ({
          commit,
          conflicts: [],
        }));
      }
      const unmerged = await run(workspace, ["diff", "--name-only", "--diff-filter=U", "-z"]);
      const paths = unmerged.stdout.split("\0").filter(Boolean).sort();
      if (unmerged.exitCode !== 0 || paths.length === 0) return err(failure(applied));
      const conflicts: { path: string; content: string }[] = [];
      for (const path of paths) {
        const file = await insideWorkspace(workspace, path);
        const content = file === null ? "" : await readFile(file, "utf8").catch(() => "");
        conflicts.push({ path, content });
      }
      return ok({ commit: null, conflicts });
    },
    async removeWorkspace(repositoryPath, path) {
      await run(repositoryPath, ["worktree", "remove", "--force", path]);
      await rm(path, { recursive: true, force: true });
      await run(repositoryPath, ["worktree", "prune"]);
    },
    async removeBranch(repositoryPath, branch) {
      await run(repositoryPath, ["branch", "-D", branch]);
    },
    async diff(repositoryPath, from, to, path) {
      const result = await run(repositoryPath, [
        "-c",
        "core.quotePath=false",
        "diff",
        "--find-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        from,
        to,
        "--",
        ...(path ? [path] : []),
      ]);
      return result.exitCode === 0 ? ok(result.stdout) : err(failure(result));
    },
    async changedPaths(repositoryPath, from, to) {
      const result = await run(repositoryPath, ["diff", "--name-only", "-z", from, to, "--"]);
      return result.exitCode === 0
        ? ok(result.stdout.split("\0").filter(Boolean))
        : err(failure(result));
    },
    async push(repositoryPath, commit, defaultBranch) {
      return (
        await checked(repositoryPath, [
          "push",
          "-q",
          "origin",
          `${commit}:refs/heads/${defaultBranch}`,
        ])
      ).map(() => undefined);
    },
    hasOrigin: (repositoryPath) => hasOrigin(repositoryPath),
    async pushBranch(repositoryPath, branch, commit, forceWithLease) {
      return (
        await checked(repositoryPath, [
          "push",
          "-q",
          ...(forceWithLease ? ["--force-with-lease"] : []),
          "origin",
          `${commit}:refs/heads/${branch}`,
        ])
      ).map(() => undefined);
    },
    async deleteRemoteBranch(repositoryPath, branch) {
      await run(repositoryPath, ["push", "-q", "origin", "--delete", branch]);
    },
    async hasRemoteBranch(repositoryPath, branch) {
      const listed = await run(repositoryPath, ["ls-remote", "--heads", "origin", branch]);
      return listed.exitCode === 0 && listed.stdout.trim() !== "";
    },
    async advance(repositoryPath, { defaultBranch, from, to }) {
      const current = await checked(repositoryPath, [
        "rev-parse",
        "--verify",
        `refs/heads/${defaultBranch}`,
      ]);
      if (current.isErr()) return err({ ...current.error, kind: "failed" as const });
      if (current.value !== from) return err({ message: "moved", kind: "moved" as const });
      const listed = await checked(repositoryPath, ["worktree", "list", "--porcelain"]);
      if (listed.isErr()) return err({ ...listed.error, kind: "failed" as const });
      const tree = listed.value
        .split(/\n\n/)
        .find((entry) => entry.split("\n").includes(`branch refs/heads/${defaultBranch}`))
        ?.match(/^worktree (.+)$/m)?.[1];
      if (tree) {
        if (!(await clean(tree))) return err({ message: "dirty", kind: "dirty" as const });
        const merged = await checked(tree, ["merge", "-q", "--ff-only", to]);
        return merged.isErr() ? err({ ...merged.error, kind: "failed" as const }) : ok(undefined);
      }
      const updated = await checked(repositoryPath, [
        "update-ref",
        `refs/heads/${defaultBranch}`,
        to,
        from,
      ]);
      return updated.isErr() ? err({ ...updated.error, kind: "failed" as const }) : ok(undefined);
    },
    async fastForward(repositoryPath, defaultBranch) {
      const branch = await run(repositoryPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      if (branch.exitCode !== 0 || branch.stdout.trim() !== defaultBranch) return false;
      if (!(await clean(repositoryPath))) return false;
      if ((await run(repositoryPath, ["fetch", "-q", "origin", defaultBranch])).exitCode !== 0)
        return false;
      return (
        (
          await run(repositoryPath, [
            "merge",
            "-q",
            "--ff-only",
            `refs/remotes/origin/${defaultBranch}`,
          ])
        ).exitCode === 0
      );
    },
    async isAncestor(repositoryPath, commit, tip) {
      const result = await run(repositoryPath, ["merge-base", "--is-ancestor", commit, tip]);
      if (result.exitCode === 0) return ok(true);
      if (result.exitCode === 1) return ok(false);
      return err(failure(result));
    },
  };
}
