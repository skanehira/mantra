import type { GitRunner } from "../../../../shared/workspace/git-cli";
import type { CommandResult } from "../../../../shared/command";
import { parseUncommittedPaths } from "../../../../shared/conversation/uncommitted-paths";
import { limitRemainingItems, parseRemainingCount } from "../domain/remaining-summary";
import type { LifecycleDependencies, RemainingGitSummary } from "../domain/lifecycle";

export function createClosingGitCli(
  git: GitRunner,
  deadline = () => AbortSignal.timeout(10_000),
): LifecycleDependencies["git"] {
  const timed = async <T extends object>(operation: (signal: AbortSignal) => Promise<T>) => {
    const signal = deadline();
    const timeoutError = "10 秒で取得を打ち切りました";
    let abort = () => {};
    const timeout = new Promise<never>((_, reject) => {
      abort = () => reject(new Error(timeoutError));
    });
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) throw new Error(timeoutError);
      return { ok: true as const, ...(await Promise.race([operation(signal), timeout])) };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : "取得できませんでした",
      };
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
  const output = (result: CommandResult) => {
    if (result.exitCode !== 0)
      throw new Error(result.stderr.trim().split(/\r?\n/)[0] || "コマンドを実行できませんでした");
    return result.stdout;
  };
  return async (cwd, mergedCommits = []): Promise<RemainingGitSummary> => {
    const repo = await timed(async (signal) => {
      const result = await git.run(["rev-parse", "--is-inside-work-tree"], { cwd, signal });
      if (result.exitCode !== 0 && /not a git repository/i.test(result.stderr))
        return { git: false };
      return { git: output(result).trim() === "true" };
    });
    if (repo.ok && !repo.git) return { git: false, remaining: {} };
    if (!repo.ok) return { git: true, remaining: { uncommitted: repo, unpushed: repo } };
    const run = (signal: AbortSignal, args: string[]) => git.run(args, { cwd, signal });
    const presentCommits = async (signal: AbortSignal) => {
      const present: string[] = [];
      for (const commit of mergedCommits) {
        const resolved = await run(signal, [
          "rev-parse",
          "--verify",
          "--quiet",
          `${commit}^{commit}`,
        ]);
        if (resolved.exitCode === 0 && resolved.stdout.trim()) present.push(commit);
      }
      return present;
    };
    const [uncommitted, unpushed] = await Promise.all([
      timed(async (signal) => {
        const result = await run(signal, [
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=all",
        ]);
        return limitRemainingItems(parseUncommittedPaths(output(result)), 20);
      }),
      timed(async (signal): Promise<{ count: number; upstream: boolean } | { remote: false }> => {
        const remotes = await run(signal, ["remote"]);
        if (output(remotes).trim() === "") return { remote: false };
        const head = await run(signal, ["rev-parse", "--verify", "--quiet", "HEAD"]);
        if (head.exitCode === 1) return { count: 0, upstream: false };
        output(head);
        const upstream = await run(signal, ["rev-parse", "--verify", "--quiet", "@{u}"]);
        if (upstream.exitCode === 0) {
          const result = await run(signal, [
            "rev-list",
            "--count",
            "HEAD",
            "--not",
            "@{u}",
            ...(await presentCommits(signal)),
          ]);
          return { count: parseRemainingCount(output(result)), upstream: true };
        }
        if (
          !/no upstream configured|HEAD does not point to a branch|upstream branch .* not stored/.test(
            upstream.stderr,
          ) &&
          upstream.exitCode !== 1
        )
          output(upstream);
        const result = await run(signal, [
          "rev-list",
          "--count",
          "HEAD",
          "--not",
          "--remotes",
          ...(await presentCommits(signal)),
        ]);
        return { count: parseRemainingCount(output(result)), upstream: false };
      }),
    ]);
    return {
      git: true,
      remaining: { uncommitted, ...("remote" in unpushed ? {} : { unpushed }) },
    };
  };
}
