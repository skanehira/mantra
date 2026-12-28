import { acquireRecordedGitLock, releaseRecordedGitLock } from "./recorded-lock";
import {
  checkoutIdentity,
  filesystemKey,
  physicalFile,
  worktreeGitDirectory,
} from "./git-registration";
import { isolatedMergeTree } from "./isolated-merge-tree";
import { parseDiffFiles } from "./diff-files";
import { runCommand } from "../command";
import { readFileSync } from "node:fs";
import { lstat, readFile, appendFile, open, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { err, ok, Result, ResultAsync } from "neverthrow";
import {
  WORKTREE_CONFLICT,
  WORKTREE_CHANGED,
  type GitRunner,
  type GitWorktree,
  type IgnorePort,
  type ProjectGit,
  type WorktreeError,
  type WorktreeGitPort,
  type WorktreeProject,
} from "./git-types";

export type { GitRunner } from "./git-types";

export function createGitCli(
  runner: GitRunner = { run: (args, opts) => runCommand("git", args, opts) },
): GitRunner {
  return runner;
}

function gitError(output: string): WorktreeError {
  const lines = output.trim().split(/\r?\n/);
  return {
    code: "worktree_failed",
    message:
      lines.find((line) => /^(fatal|error):/i.test(line)) ??
      lines[0] ??
      "git を実行できませんでした",
  };
}

function parseWorktrees(output: string): GitWorktree[] {
  const entries: GitWorktree[] = [];
  let current: GitWorktree | undefined;
  for (const token of output.split("\0")) {
    if (token.startsWith("worktree ")) {
      current = { path: token.slice(9), head: "", branch: null, locked: null };
      entries.push(current);
    } else if (current && token.startsWith("HEAD ")) current.head = token.slice(5);
    else if (current && token.startsWith("branch "))
      current.branch = token.slice(7).replace(/^refs\/heads\//, "");
    else if (current && (token === "locked" || token.startsWith("locked ")))
      current.locked = token === "locked" ? "" : token.slice(7);
  }
  return entries;
}

const worktreeRootArgs = ["rev-parse", "--show-toplevel"];

function creationLock(path: string, identity: string, reason: string) {
  const admin = worktreeGitDirectory(path);
  if (!admin || checkoutIdentity(path, true) !== identity) return null;
  const lockPath = resolve(admin, "locked");
  const key = physicalFile(lockPath);
  if (!key) return null;
  try {
    if (readFileSync(lockPath, "utf8") !== `${reason}\n`) return null;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  return physicalFile(lockPath) === key && checkoutIdentity(path, true) === identity
    ? { path: lockPath, key, admin }
    : null;
}

export function createWorktreeGit(git: GitRunner): WorktreeGitPort & {
  worktreeRoot(cwd: string): Promise<Result<string, WorktreeError>>;
  resolveStart(cwd: string, ref: string): Promise<Result<string, WorktreeError>>;
  worktreeCreationComplete(path: string, identity: string, lockReason: string): boolean;
  releaseCreationLock(path: string, identity: string, lockReason: string): void;
} {
  const runWith = (cwd: string, args: string[], signal?: AbortSignal) =>
    ResultAsync.fromPromise(git.run(args, { cwd, ...(signal ? { signal } : {}) }), (error) =>
      gitError(String(error)),
    ).andThen((result): Result<string, WorktreeError> =>
      result.exitCode === 0 ? ok(result.stdout) : err(gitError(result.stderr || result.stdout)),
    );
  const run = (cwd: string, args: string[]) => runWith(cwd, args);
  const exists = (path: string) =>
    ResultAsync.fromPromise(lstat(path), (error): WorktreeError => ({
      code: "internal",
      message: String(error),
    }))
      .map(() => true)
      .orElse((error) => (error.message.includes("ENOENT") ? ok(false) : err(error)));
  const defaultBranches = async (project: WorktreeProject) => {
    const refs = [
      `refs/heads/${project.defaultBranch}`,
      `refs/remotes/origin/${project.defaultBranch}`,
    ];
    const existing: string[] = [];
    const tips: string[] = [];
    for (const ref of refs) {
      const resolved = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
        cwd: project.path,
      });
      if (resolved.exitCode === 0) {
        existing.push(ref);
        const tip = resolved.stdout.trim();
        if (tip) tips.push(tip);
      } else if (resolved.exitCode !== 1) return err(gitError(resolved.stderr));
    }
    return ok({ refs: existing, tips });
  };
  const mergedInto = async (project: WorktreeProject, tip: string, head: string) => {
    const merged = await isolatedMergeTree(git, project.path, tip, null, head, "temporary");
    if (merged.isErr()) return err(gitError(merged.error.message));
    if (merged.value.exitCode !== 0) return ok(false);
    const tree = await run(project.path, ["rev-parse", "--verify", `${tip}^{tree}`]);
    return tree.map((value) => value.trim() === merged.value.stdout.split("\0")[0]);
  };
  const countUnmerged = async (
    project: WorktreeProject,
    head: string,
    mergedPrHeads: string[],
    includeRemotes: boolean,
  ): Promise<Result<number, WorktreeError>> => {
    const published: string[] = [];
    for (const candidate of mergedPrHeads) {
      const resolved = await git.run(
        ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
        { cwd: project.path },
      );
      if (resolved.exitCode === 0 && resolved.stdout.trim()) published.push(candidate);
    }
    const defaults = await defaultBranches(project);
    if (defaults.isErr()) return err(defaults.error);
    const negations = [
      ...(includeRemotes ? ["--remotes"] : []),
      ...defaults.value.refs,
      ...published,
    ];
    const listed = await run(
      project.path,
      negations.length ? ["rev-list", head, "--not", ...negations] : ["rev-list", head],
    );
    if (listed.isErr()) return err(listed.error);
    let remaining = listed.value.split("\n").filter(Boolean);
    if (!remaining.length) return ok(0);
    for (const tip of defaults.value.tips) {
      const cherry = await run(project.path, ["cherry", tip, head]);
      if (cherry.isErr()) return err(cherry.error);
      const applied = new Set(
        cherry.value
          .split("\n")
          .filter((line) => line.startsWith("- "))
          .map((line) => line.slice(2)),
      );
      remaining = remaining.filter((commit) => !applied.has(commit));
    }
    for (const tip of defaults.value.tips) {
      const merged = await mergedInto(project, tip, head);
      if (merged.isErr()) return err(merged.error);
      if (merged.value) return ok(0);
    }
    return ok(remaining.length);
  };
  const unpushed = (
    project: WorktreeProject,
    head: string,
    mergedPrHeads: string[] = [],
  ): Promise<Result<number, WorktreeError>> => countUnmerged(project, head, mergedPrHeads, true);
  const runRemote = async (cwd: string, args: string[], signal?: AbortSignal) => {
    const result = await ResultAsync.fromPromise(
      git.run(args, { cwd, ...(signal ? { signal } : {}) }),
      (error) => ({
        code: "worktree_failed" as const,
        message: gitError(String(error)).message,
        timedOut: signal?.aborted ?? false,
        stderr: "",
      }),
    );
    if (result.isErr()) return err(result.error);
    return ok(result.value);
  };
  return {
    resolveStart: async (cwd, ref) =>
      (await run(cwd, ["rev-parse", "--verify", `${ref}^{commit}`])).map((sha) => sha.trim()),
    list: async (cwd) =>
      (await run(cwd, ["worktree", "list", "--porcelain", "-z"])).map(parseWorktrees),
    exists: async (path) => exists(path),
    branchExists: async (cwd, branch) => {
      const result = await git.run(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd,
      });
      return result.exitCode === 0
        ? ok(true)
        : result.exitCode === 1
          ? ok(false)
          : err(gitError(result.stderr));
    },
    async status(project, worktree, mergedPrHeads) {
      const present = await exists(worktree.path);
      if (present.isErr()) return err(present.error);
      const paths: string[] = [];
      if (present.value) {
        const status = await run(worktree.path, ["status", "--porcelain=v1", "-z"]);
        if (status.isErr()) return err(status.error);
        const tokens = status.value.split("\0");
        for (let i = 0; i < tokens.length; i += 1) {
          const token = tokens[i]!;
          if (!token) continue;
          paths.push(token.slice(3));
          if (token[0] === "R" || token[0] === "C" || token[1] === "R" || token[1] === "C") i += 1;
        }
      }
      let head = worktree.head;
      let branch = worktree.branch;
      if (present.value) {
        const current = await run(worktree.path, ["rev-parse", "--verify", "HEAD"]);
        if (current.isErr()) return err(current.error);
        head = current.value.trim();
        const symbolic = await git.run(["symbolic-ref", "--quiet", "HEAD"], {
          cwd: worktree.path,
        });
        if (symbolic.exitCode !== 0 && symbolic.exitCode !== 1)
          return err(gitError(symbolic.stderr));
        branch =
          symbolic.exitCode === 0 ? symbolic.stdout.trim().replace(/^refs\/heads\//, "") : null;
      }
      const count = await unpushed(project, head, mergedPrHeads);
      if (count.isErr()) return err(count.error);
      return ok({
        uncommittedCount: paths.length,
        uncommittedSample: paths.slice(0, 5),
        unpushedCount: count.value,
        missing: !present.value,
        head,
        branch,
      });
    },
    async exclude(cwd) {
      const pathResult = await run(cwd, ["rev-parse", "--git-path", "info/exclude"]);
      if (pathResult.isErr()) return err(pathResult.error);
      const path = resolve(cwd, pathResult.value.trim());
      const contents = await ResultAsync.fromPromise(readFile(path, "utf8"), (error) =>
        gitError(String(error)),
      ).orElse((error) => (error.message.includes("ENOENT") ? ok("") : err(error)));
      if (contents.isErr()) return err(contents.error);
      if (contents.value.split(/\r?\n/).includes(".claude/worktrees/")) return ok(undefined);
      return ResultAsync.fromPromise(
        appendFile(
          path,
          `${contents.value && !contents.value.endsWith("\n") ? "\n" : ""}.claude/worktrees/\n`,
        ),
        (error) => gitError(String(error)),
      );
    },
    async fetch(cwd, branch, signal) {
      if (!signal) return (await run(cwd, ["fetch", "origin", branch])).map(() => undefined);
      const fetched = await ResultAsync.fromPromise(
        git.run(["fetch", "origin", branch], { cwd, signal }),
        (error) => gitError(String(error)),
      );
      if (fetched.isErr()) return err(fetched.error);
      return fetched.value.exitCode === 0
        ? ok(undefined)
        : err(gitError(fetched.value.stderr || fetched.value.stdout));
    },
    async remoteBranchExists(cwd, branch) {
      const listed = await run(cwd, [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        `refs/remotes/*/${branch}`,
      ]);
      return listed.map((output) => output.trim().length > 0);
    },
    async add(cwd, path, branch, start, lockReason, signal) {
      const result = await runWith(
        cwd,
        [
          "worktree",
          "add",
          ...(lockReason ? ["--lock", "--reason", lockReason] : []),
          ...(start === null ? [path, branch] : ["-b", branch, path, start]),
        ],
        signal,
      );
      if (
        result.isErr() &&
        /already exists|already checked out|already used|already registered/.test(
          result.error.message,
        )
      )
        return err(WORKTREE_CONFLICT);
      return result.map(() => undefined);
    },
    worktreeCreationComplete(path, identity, lockReason) {
      const lock = creationLock(path, identity, lockReason);
      return lock !== null && physicalFile(resolve(lock.admin, "index")) !== null;
    },
    releaseCreationLock(path, identity, lockReason) {
      const lock = creationLock(path, identity, lockReason);
      if (lock) releaseRecordedGitLock(lock);
    },
    remove: async (cwd, path) =>
      (await run(cwd, ["worktree", "remove", path])).map(() => undefined),
    removeForce: async (cwd, path, signal) =>
      (await runWith(cwd, ["worktree", "remove", "--force", path], signal)).map(() => undefined),
    async branchTip(cwd, branch) {
      const result = await git.run(
        ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
        { cwd },
      );
      if (result.exitCode === 0) return ok(result.stdout.trim());
      return result.exitCode === 1 ? ok(null) : err(gitError(result.stderr));
    },
    unpushedAt: (project, tip, mergedPrHeads = []) => unpushed(project, tip, mergedPrHeads),
    unmergedAt: (project, tip, mergedPrHeads = []) =>
      countUnmerged(project, tip, mergedPrHeads, false),
    async hasOrigin(cwd) {
      const result = await git.run(["remote"], { cwd });
      if (result.exitCode !== 0) return err(gitError(result.stderr || result.stdout));
      return ok(result.stdout.split(/\r?\n/).includes("origin"));
    },
    async remoteBranchTip(cwd, branch, signal) {
      const result = await runRemote(
        cwd,
        ["ls-remote", "--heads", "origin", `refs/heads/${branch}`],
        signal,
      );
      if (result.isErr())
        return err({
          message: result.error.message,
          ...(result.error.timedOut ? { timedOut: true } : {}),
        });
      if (result.value.exitCode !== 0)
        return err({
          message: gitError(result.value.stderr || result.value.stdout).message,
          ...(signal?.aborted ? { timedOut: true } : {}),
        });
      const ref = `refs/heads/${branch}`;
      const line = result.value.stdout.split(/\r?\n/).find((row) => row.split(/\s+/)[1] === ref);
      if (!line) return ok(null);
      const sha = line.split(/\s+/)[0];
      return ok(sha || null);
    },
    async deleteRemoteBranch(cwd, branch, tip, signal) {
      const ref = `refs/heads/${branch}`;
      const result = await runRemote(
        cwd,
        ["push", `--force-with-lease=${ref}:${tip}`, "origin", "--delete", branch],
        signal,
      );
      if (result.isErr())
        return err({
          changed: false,
          message: result.error.message,
          ...(result.error.timedOut ? { timedOut: true } : {}),
        });
      if (result.value.exitCode !== 0) {
        const stderr = result.value.stderr || result.value.stdout;
        return err({
          changed: /stale info/.test(stderr),
          message: gitError(stderr).message,
          ...(signal?.aborted ? { timedOut: true } : {}),
        });
      }
      const tracking = `refs/remotes/origin/${branch}`;
      const exists = await git.run(["rev-parse", "--verify", "--quiet", `${tracking}^{commit}`], {
        cwd,
      });
      if (exists.exitCode === 0) {
        const removed = await git.run(["update-ref", "-d", tracking], { cwd });
        if (removed.exitCode !== 0)
          return err({
            changed: false,
            message: gitError(removed.stderr || removed.stdout).message,
          });
      } else if (exists.exitCode !== 1) {
        return err({ changed: false, message: gitError(exists.stderr).message });
      }
      return ok(undefined);
    },
    async deleteBranch(cwd, branch, tip) {
      const deleted = await git.run(["update-ref", "-d", `refs/heads/${branch}`, tip], { cwd });
      if (deleted.exitCode !== 0)
        return err({
          changed: /is at [0-9a-f]+ but expected/.test(deleted.stderr),
          message: gitError(deleted.stderr || deleted.stdout).message,
        });
      await git.run(["config", "--remove-section", `branch.${branch}`], { cwd });
      return ok(undefined);
    },
    prune: async (cwd) =>
      (await run(cwd, ["worktree", "prune", "--expire", "now"])).map(() => undefined),
    async protect(project, current, observer) {
      if (observer) {
        const format = await run(project.path, ["rev-parse", "--show-ref-format"]);
        if (format.isErr() || format.value.trim() !== "files") return err(WORKTREE_CHANGED);
      }
      const requested: { cwd: string; ref: string }[] = [];
      if (current) {
        requested.push({ cwd: current.path, ref: "HEAD" });
        if (current.branch)
          requested.push({ cwd: project.path, ref: `refs/heads/${current.branch}` });
      }
      const handles: { path: string; key: string; release(): Promise<void> }[] = [];
      const release = async () => {
        for (const held of handles.reverse()) {
          await ResultAsync.fromPromise(held.release(), () => undefined);
        }
      };
      for (const request of requested) {
        const resolved = await run(request.cwd, ["rev-parse", "--git-path", request.ref]);
        if (resolved.isErr()) {
          await release();
          return err(resolved.error);
        }
        const path = `${resolve(request.cwd, resolved.value.trim())}.lock`;
        if (handles.some((held) => held.path === path)) continue;
        if (observer) {
          try {
            const held = acquireRecordedGitLock(path, observer);
            handles.push({
              path,
              key: held.file.key,
              release: async () => {
                held.release();
              },
            });
          } catch {
            await release();
            return err(WORKTREE_CHANGED);
          }
          continue;
        }
        const opened = await ResultAsync.fromPromise(
          (async () => {
            await mkdir(resolve(path, ".."), { recursive: true });
            return open(path, "wx");
          })(),
          () => WORKTREE_CHANGED,
        );
        if (opened.isErr()) {
          await release();
          return err(opened.error);
        }
        const handle = opened.value;
        const key = filesystemKey(await handle.stat({ bigint: true }));
        handles.push({
          path,
          key,
          release: async () => {
            try {
              const actual = await lstat(path, { bigint: true }).catch(() => null);
              if (actual && filesystemKey(actual) === key) await rm(path);
            } finally {
              await handle.close();
            }
          },
        });
      }
      if (current) {
        const head = await run(current.path, ["rev-parse", "--verify", "HEAD"]);
        const symbolic = await git.run(["symbolic-ref", "--quiet", "HEAD"], {
          cwd: current.path,
        });
        if (
          head.isErr() ||
          (symbolic.exitCode !== 0 && symbolic.exitCode !== 1) ||
          head.value.trim() !== current.head ||
          (symbolic.exitCode === 0
            ? symbolic.stdout.trim().replace(/^refs\/heads\//, "")
            : null) !== current.branch
        ) {
          await release();
          return err(WORKTREE_CHANGED);
        }
      }
      return ok({ release, files: handles.map(({ path, key }) => ({ path, key })) });
    },
    commonDir: async (cwd) =>
      (await run(cwd, ["rev-parse", "--git-common-dir"])).map((output) =>
        resolve(cwd, output.trim()),
      ),
    worktreeRoot: async (cwd) =>
      (await run(cwd, worktreeRootArgs)).map((output) => output.replace(/\n$/, "")),
  };
}

export function createProjectGit(git: GitRunner): ProjectGit {
  const read = async (cwd: string, ...args: string[]) => {
    const result = await git.run(args, { cwd });
    return result.exitCode === 0 ? result.stdout.replace(/\n$/, "") : null;
  };
  const symbolic = (cwd: string, ref: string) => read(cwd, "symbolic-ref", "--quiet", ref);
  const refResolves = async (cwd: string, ref: string) =>
    (await read(cwd, "show-ref", "--verify", "--quiet", ref)) !== null &&
    (await read(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)) !== null;
  return {
    async locate(cwd) {
      const root = await git.run(worktreeRootArgs, { cwd });
      if (root.exitCode !== 0) {
        if (/not a git repository/i.test(root.stderr)) return ok({ git: false });
        return err({
          code: "invalid_input",
          message:
            root.stderr.trim().split(/\r?\n/)[0] || "Git のリポジトリかを確認できませんでした。",
        });
      }
      const path = root.stdout.replace(/\n$/, "");
      const [gitDir, commonDir] = await Promise.all([
        read(path, "rev-parse", "--path-format=absolute", "--git-dir"),
        read(path, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      ]);
      if (!gitDir || !commonDir)
        return err({ code: "invalid_input", message: "Git の作業場所を確認できませんでした。" });
      if (gitDir === commonDir) return ok({ git: true, path, repositoryPath: path });
      const listing = await read(path, "worktree", "list", "--porcelain", "-z");
      const first = listing?.split("\0", 1)[0];
      if (!first?.startsWith("worktree "))
        return err({
          code: "invalid_input",
          message: "Git のリポジトリ本体を確認できませんでした。",
        });
      return ok({ git: true, path, repositoryPath: first.slice("worktree ".length) });
    },
    async defaultBranch(cwd) {
      const remoteRoot = "refs/remotes/origin/";
      const remote = await symbolic(cwd, `${remoteRoot}HEAD`);
      if (remote?.startsWith(remoteRoot) && (await refResolves(cwd, remote)))
        return ok(remote.slice(remoteRoot.length));
      const head = await symbolic(cwd, "HEAD");
      return head?.startsWith("refs/heads/")
        ? ok(head.slice("refs/heads/".length))
        : err({
            code: "invalid_input",
            message: "既定ブランチが見つかりません。リポジトリ本体でブランチを開いてください。",
          });
    },
    async hasBranch(cwd, branch) {
      if (branch === "HEAD") return false;
      return (
        (await refResolves(cwd, `refs/heads/${branch}`)) ||
        (await refResolves(cwd, `refs/remotes/origin/${branch}`))
      );
    },
  };
}

export function createIgnoreCheck(git: GitRunner = createGitCli()): IgnorePort {
  return {
    async ignored(cwd, paths, signal) {
      const result = await git.run(["check-ignore", "-z", "--stdin"], {
        cwd,
        stdin: `${paths.join("\0")}\0`,
        signal,
      });
      if (result.exitCode > 1) return new Set();
      return new Set(result.stdout.split("\0").filter(Boolean));
    },
  };
}

export type DiffFileLine = {
  kind: "add" | "del" | "ctx";
  lineNo: number;
  text: string;
};

export type DiffFileLines = {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  lines: DiffFileLine[];
};

export function parseFileDiff(output: string, path: string): DiffFileLines {
  const binary = /^(?:Binary files .* differ|GIT binary patch)$/m.test(output);
  const status: DiffFileLines["status"] = /^new file mode /m.test(output)
    ? "added"
    : /^deleted file mode /m.test(output)
      ? "deleted"
      : /^rename from /m.test(output)
        ? "renamed"
        : "modified";
  if (binary) return { path, status, binary: true, lines: [] };
  const lines: DiffFileLine[] = [];
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  for (const row of output.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (header) {
      inHunk = true;
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      continue;
    }
    if (!inHunk) continue;
    if (row.startsWith("\\ No newline at end of file")) continue;
    if (row.startsWith("+")) lines.push({ kind: "add", lineNo: newNo++, text: row.slice(1) });
    else if (row.startsWith("-")) lines.push({ kind: "del", lineNo: oldNo++, text: row.slice(1) });
    else if (row.startsWith(" ")) {
      lines.push({ kind: "ctx", lineNo: newNo++, text: row.slice(1) });
      oldNo++;
    } else break;
  }
  return { path, status, binary: false, lines };
}

export function createDiffGit(git: GitRunner) {
  return {
    async diff(cwd: string, base: string, head: string) {
      const result = await git.run(
        [
          "-c",
          "diff.suppressBlankEmpty=false",
          "diff",
          "--patch-with-raw",
          "-z",
          "--find-renames",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--no-relative",
          "--submodule=short",
          "--no-indent-heuristic",
          "--output-indicator-new=+",
          "--output-indicator-old=-",
          "--output-indicator-context= ",
          base,
          head,
          "--",
        ],
        { cwd },
      );
      return result.exitCode === 0 ? parseDiffFiles(result.stdout) : null;
    },
    async file(
      cwd: string,
      base: string,
      head: string,
      path: string,
    ): Promise<DiffFileLines | null> {
      const result = await git.run(
        [
          "-c",
          "diff.suppressBlankEmpty=false",
          "diff",
          "--patch",
          "--find-renames",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--no-relative",
          "--submodule=short",
          "--no-indent-heuristic",
          "--output-indicator-new=+",
          "--output-indicator-old=-",
          "--output-indicator-context= ",
          "-U1000000",
          base,
          head,
          "--",
          path,
        ],
        { cwd },
      );
      return result.exitCode === 0 ? parseFileDiff(result.stdout, path) : null;
    },
  };
}
