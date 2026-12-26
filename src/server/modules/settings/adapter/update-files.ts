import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Directories } from "../../../../shared/env";
import type { UpdateResult } from "../../../../shared/settings/update-result";
import { createUpdateResultFile } from "../../../../shared/settings/update-result-file";

export type UpdateFiles = {
  trackedChanges(): boolean;
  headIsAncestorOf(commit: string): boolean;
  mergeFastForward(target: string): boolean;
  resetHard(commit: string): boolean;
  installDist(): boolean;
  installNodeModules(): boolean;
  restoreOld(): void;
  removeNew(): void;
  removeOld(): void;
  writeFailure(result: UpdateResult): void;
};

export type GitResult = { ok: boolean; stdout: string; stderr: string };

type GitRunner = (args: string[]) => GitResult;

const runGit =
  (repository: string): GitRunner =>
  (args) => {
    try {
      const stdout = execFileSync("git", ["-C", repository, ...args], {
        encoding: "utf8",
        timeout: 120_000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        maxBuffer: 16 * 1024 * 1024,
      });
      return { ok: true, stdout, stderr: "" };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? failure.message ?? String(error),
      };
    }
  };

export function createUpdateFiles(
  repository: string,
  directories: Directories,
  options: {
    git?: GitRunner;
    move?: (from: string, to: string) => void;
  } = {},
): UpdateFiles {
  const git = options.git ?? runGit(repository);
  const move =
    options.move ??
    ((from: string, to: string) => {
      renameSync(from, to);
    });
  const base = join(repository, ".mantra-update");
  const newDist = join(base, "new", "dist");
  const newModules = join(base, "new", "node_modules");
  const dist = join(repository, ".mantra-prod", "dist");
  const modules = join(repository, "node_modules");
  const oldDir = join(base, "old");
  const oldDist = join(oldDir, "dist");
  const oldModules = join(oldDir, "node_modules");
  const results = createUpdateResultFile(directories.state);
  let installAttempted = false;
  let distExisted = false;
  let prodDirectoryExisted = false;
  const restore = (oldPath: string, currentPath: string) => {
    if (!existsSync(oldPath)) return;
    rmSync(currentPath, { recursive: true, force: true });
    mkdirSync(dirname(currentPath), { recursive: true });
    renameSync(oldPath, currentPath);
  };
  return {
    trackedChanges() {
      const result = git(["status", "--porcelain", "--untracked-files=no"]);
      return !result.ok || result.stdout.trim().length > 0;
    },
    headIsAncestorOf(commit) {
      return git(["merge-base", "--is-ancestor", "HEAD", commit]).ok;
    },
    mergeFastForward(target) {
      return git(["merge", "--ff-only", target]).ok;
    },
    resetHard(commit) {
      return git(["reset", "--hard", commit]).ok;
    },
    installDist() {
      try {
        mkdirSync(oldDir, { recursive: true });
        installAttempted = true;
        distExisted = existsSync(dist);
        prodDirectoryExisted = existsSync(dirname(dist));
        if (distExisted) move(dist, oldDist);
        mkdirSync(dirname(dist), { recursive: true });
        move(newDist, dist);
        return true;
      } catch {
        return false;
      }
    },
    installNodeModules() {
      if (!existsSync(newModules)) return true;
      try {
        mkdirSync(oldDir, { recursive: true });
        if (existsSync(modules)) move(modules, oldModules);
        move(newModules, modules);
        return true;
      } catch {
        return false;
      }
    },
    restoreOld() {
      if (installAttempted && !distExisted) {
        rmSync(dist, { recursive: true, force: true });
        if (!prodDirectoryExisted) rmSync(dirname(dist), { recursive: true, force: true });
      } else {
        restore(oldDist, dist);
      }
      restore(oldModules, modules);
    },
    removeNew() {
      rmSync(join(base, "new"), { recursive: true, force: true });
    },
    removeOld() {
      rmSync(oldDir, { recursive: true, force: true });
    },
    writeFailure(result) {
      results.write(result);
    },
  };
}
