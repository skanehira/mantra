import { spawn } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { runGitCommand } from "./self-update-git";
import type { SelfUpdateWorktree } from "../domain/self-update-ports";

export type { SelfUpdateWorktree };

export type UpdateCommandResult = { code: number | null; error?: string; stderr?: string };

export type UpdateCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal },
) => Promise<UpdateCommandResult>;

function withoutAppBin(path: string | undefined, appBin: string | undefined): string | undefined {
  if (path === undefined || appBin === undefined) return path;
  return path
    .split(delimiter)
    .filter((entry) => entry !== appBin)
    .join(delimiter);
}

const commandTimeoutMs = 10 * 60_000;

function withTimeout(signal: AbortSignal, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: AbortSignal.any([signal, controller.signal]),
    timedOut: () => controller.signal.aborted && !signal.aborted,
    dispose: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    },
  };
}

const runCommand: UpdateCommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4_000);
    });
    child.stdout?.resume();
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (result: UpdateCommandResult) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      options.signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {}
      }
      killTimer = setTimeout(() => {
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {}
        }
      }, 5_000);
      killTimer.unref();
    };
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => finish({ code: null, error: error.message, stderr }));
    child.once("close", (code) => finish({ code, stderr }));
  });

export function createSelfUpdateWorktree(options: {
  appBin?: string;
  run?: UpdateCommandRunner;
  gitRun?: typeof runGitCommand;
}): SelfUpdateWorktree {
  const run = options.run ?? runCommand;
  const gitRun = options.gitRun ?? runGitCommand;
  const environment = (): NodeJS.ProcessEnv => {
    const path = withoutAppBin(process.env.PATH, options.appBin);
    const { MANTRA_BUILD_OUT_DIR: _buildOutDir, ...rest } = process.env;
    return { ...rest, ...(path === undefined ? {} : { PATH: path }) };
  };
  const paths = (repository: string) => {
    const base = join(repository, ".mantra-update");
    return {
      base,
      worktree: join(base, "worktree"),
      new: join(base, "new"),
      nextDist: join(base, "new", "dist"),
      nextNodeModules: join(base, "new", "node_modules"),
    };
  };
  async function cleanupLeftover(repository: string): Promise<void> {
    const { worktree, new: next } = paths(repository);
    await gitRun(repository, ["worktree", "remove", "--force", worktree], 30_000);
    await gitRun(repository, ["worktree", "prune"], 30_000);
    rmSync(worktree, { recursive: true, force: true });
    rmSync(next, { recursive: true, force: true });
  }
  return {
    cleanupLeftover,
    async prepare(input) {
      const { base, worktree, nextDist, nextNodeModules } = paths(input.repository);
      await cleanupLeftover(input.repository);
      rmSync(base, { recursive: true, force: true });
      mkdirSync(base, { recursive: true });
      const added = await gitRun(
        input.repository,
        ["worktree", "add", "--detach", worktree, input.target],
        60_000,
      );
      if (!added.ok)
        return { ok: false, reason: `一時の作業場所を作れませんでした: ${added.stderr.trim()}` };
      if (input.signal.aborted) return { ok: false, reason: "ランナーの終了で準備を止めました。" };
      if (input.dependenciesChanged) {
        const limit = withTimeout(input.signal, commandTimeoutMs);
        let installed: UpdateCommandResult;
        try {
          installed = await run("vp", ["install"], {
            cwd: worktree,
            env: environment(),
            signal: limit.signal,
          });
        } finally {
          limit.dispose();
        }
        if (input.signal.aborted)
          return { ok: false, reason: "ランナーの終了で準備を止めました。" };
        if (limit.timedOut())
          return { ok: false, reason: "依存のインストールの待ちが上限を越えました。" };
        if (installed.code !== 0)
          return {
            ok: false,
            reason:
              `依存のインストールに失敗しました: ${installed.error ?? installed.stderr ?? ""}`.trim(),
          };
      } else {
        const repositoryModules = join(input.repository, "node_modules");
        if (existsSync(repositoryModules))
          symlinkSync(repositoryModules, join(worktree, "node_modules"), "dir");
      }
      const buildLimit = withTimeout(input.signal, commandTimeoutMs);
      let built: UpdateCommandResult;
      try {
        built = await run("vp", ["build"], {
          cwd: worktree,
          env: environment(),
          signal: buildLimit.signal,
        });
      } finally {
        buildLimit.dispose();
      }
      if (input.signal.aborted) return { ok: false, reason: "ランナーの終了で準備を止めました。" };
      if (buildLimit.timedOut()) return { ok: false, reason: "ビルドの待ちが上限を越えました。" };
      if (built.code !== 0)
        return {
          ok: false,
          reason: `ビルドに失敗しました: ${built.error ?? built.stderr ?? ""}`.trim(),
        };
      const builtDist = join(worktree, "dist");
      if (!existsSync(builtDist))
        return { ok: false, reason: "ビルドの成果物の dist がありません。" };
      mkdirSync(join(base, "new"), { recursive: true });
      renameSync(builtDist, nextDist);
      if (input.dependenciesChanged) {
        const builtModules = join(worktree, "node_modules");
        if (!existsSync(builtModules))
          return { ok: false, reason: "インストールした node_modules がありません。" };
        renameSync(builtModules, nextNodeModules);
      }
      return { ok: true };
    },
    async cleanup(repository) {
      await cleanupLeftover(repository);
      rmSync(paths(repository).base, { recursive: true, force: true });
    },
  };
}
