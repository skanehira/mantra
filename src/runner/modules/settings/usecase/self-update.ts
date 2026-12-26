import type { Clock } from "../../conversation/domain/clock";
import type {
  SelfUpdateGit,
  SelfUpdateSupervisor,
  SelfUpdateWorktree,
  UpdateResultStore,
} from "../domain/self-update-ports";
import type { UpdateGate } from "../../../../shared/settings/update-gate";
import { decideSelfUpdatePlan, selectSelfUpdateTarget } from "../domain/self-update-plan";

export type SelfUpdateDeps = {
  clock: Clock;
  repository: string;
  runningCommit: string | null;
  intervalMinutes: () => number;
  gate: UpdateGate;
  isIdle: () => boolean;
  git: SelfUpdateGit;
  worktree: SelfUpdateWorktree;
  supervisor: SelfUpdateSupervisor;
  result: UpdateResultStore;
  log: (message: string, level?: "info" | "warn" | "error", error?: unknown) => void;
};

export type SelfUpdate = {
  start(): void;
  stop(): Promise<void>;
  checkNow(): Promise<void>;
  gate: UpdateGate;
};

export function createSelfUpdate(deps: SelfUpdateDeps): SelfUpdate {
  const { clock, gate, log } = deps;
  let timer: (() => void) | undefined;
  let stopped = false;
  let running: Promise<void> | undefined;
  let abort = new AbortController();

  function scheduleNext() {
    if (stopped) return;
    timer?.();
    timer = undefined;
    const delay = Math.max(1, deps.intervalMinutes()) * 60_000;
    timer = clock.setTimeout(() => {
      timer = undefined;
      return runCheck();
    }, delay);
  }

  async function checkOnce(): Promise<void> {
    const { repository, git, clock: now } = deps;
    const runningCommit = deps.runningCommit;
    if (runningCommit === null) {
      log("動いている版のコミットが分からないので、自動の更新をしません。", "warn");
      return;
    }
    const branch = await git.defaultBranch(repository);
    const onDefaultBranch = (await git.currentBranch(repository)) === branch;
    const trackedChanges = await git.hasTrackedChanges(repository);
    const fetched = await git.fetchOrigin(repository, branch);
    const localTip = await git.tip(repository, `refs/heads/${branch}`);
    const originTip = fetched ? await git.tip(repository, `refs/remotes/origin/${branch}`) : null;
    const localIsAncestorOfOrigin =
      fetched && localTip !== null && originTip !== null
        ? await git.isAncestor(repository, localTip, originTip)
        : false;
    const originIsAncestorOfLocal =
      fetched && localTip !== null && originTip !== null
        ? await git.isAncestor(repository, originTip, localTip)
        : false;
    const selection = selectSelfUpdateTarget({
      runningCommit,
      onDefaultBranch,
      trackedChanges,
      fetched,
      localTip,
      originTip,
      localIsAncestorOfOrigin,
      originIsAncestorOfLocal,
    });
    const failure = deps.result.read();
    if (selection.target === null) {
      if (selection.reason) log(selection.reason);
      const defaultTip = fetched && originTip !== null ? originTip : localTip;
      if (failure !== undefined && defaultTip !== null && defaultTip !== failure.target)
        deps.result.clear();
      return;
    }
    const target = selection.target;
    const targetDescendsFromRunning = await git.isAncestor(repository, runningCommit, target);
    const targetDescendsFromHead = await git.isAncestor(repository, "HEAD", target);
    const plan = decideSelfUpdatePlan({
      target,
      runningCommit,
      targetDescendsFromRunning,
      targetDescendsFromHead,
      failure: failure ?? null,
      now: now.now(),
    });
    if (plan.clearFailure) deps.result.clear();
    if (plan.action === "none") {
      if (plan.reason) log(plan.reason);
      return;
    }
    if (!gate.tryAcquire(deps.isIdle)) {
      log("AI とアプリの作業が動いているので、更新を見送りました。");
      return;
    }
    log(`最新の既定ブランチ ${target} を取り込む準備を始めます。`);
    const signal = abort.signal;
    try {
      await deps.worktree.cleanupLeftover(repository);
      const dependenciesChanged = await git.dependencyDefinitionChanged(
        repository,
        runningCommit,
        target,
      );
      const prepared = await deps.worktree.prepare({
        repository,
        from: runningCommit,
        target,
        dependenciesChanged,
        signal,
      });
      if (!prepared.ok) {
        if (!stopped) {
          const reason = prepared.reason;
          deps.result.write({ target, from: runningCommit, at: now.now(), reason });
          await deps.worktree.cleanup(repository);
          gate.release();
          log(`更新の準備に失敗しました: ${reason}`, "warn");
        }
        return;
      }
      if (stopped) return;
      const verified = await git.verifySwitchable(repository, branch, target);
      if (!verified.ok) {
        await deps.worktree.cleanup(repository);
        gate.release();
        log(verified.reason, "warn");
        return;
      }
      const response = await deps.supervisor.request({ from: runningCommit, target });
      if (response !== "accepted") {
        await deps.worktree.cleanup(repository);
        gate.release();
        log(
          response === "denied"
            ? "親が更新を受け付けなかったので、更新をやめました。"
            : "親とつながっていないので、更新をやめました。",
          "warn",
        );
        return;
      }
      log("親に更新を依頼しました。");
    } catch (error) {
      if (!stopped) {
        try {
          await deps.worktree.cleanup(repository);
        } catch {}
        gate.release();
      }
      log("自動の更新の準備に失敗しました。", "warn", error);
    }
  }

  async function runCheck(): Promise<void> {
    if (stopped || running) return;
    const task = (async () => {
      try {
        await checkOnce();
      } catch (error) {
        log("自動の更新の確認に失敗しました。", "warn", error);
      } finally {
        running = undefined;
        scheduleNext();
      }
    })();
    running = task;
    await task;
  }

  return {
    gate,
    start() {
      if (stopped) return;
      void deps.worktree
        .cleanupLeftover(deps.repository)
        .catch((error: unknown) => log("前の準備の後始末に失敗しました。", "warn", error));
      scheduleNext();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      timer?.();
      timer = undefined;
      abort.abort();
      await running;
      abort = new AbortController();
    },
    checkNow: async () => {
      if (running) await running;
      else await runCheck();
    },
  };
}
