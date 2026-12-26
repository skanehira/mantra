import { isImprovementTarget } from "../../../../shared/lessons/status";
import type {
  ImprovementState,
  RoundKind,
  RoundStep,
} from "../../../../shared/settings/improvement";
import {
  consolidationPrompt,
  consolidationTooLarge,
  lessonGroups,
  validateConsolidation,
  type RecordedLesson,
  type PendingCandidate,
} from "../domain/lessons";
import { askLessons, createLessonQueue, type LessonDependencies } from "./lesson-queue";
import { updateGateRetryMs, type UpdateGate } from "../../settings/domain/update-gate";

export type StepProgress = { start(total: number): void; done(): void };
type Dependencies = Omit<LessonDependencies, "shutdown" | "round"> & {
  changed(): void;
  propose(
    targets: RecordedLesson[],
    round: NonNullable<LessonDependencies["round"]>,
    step: StepProgress,
  ): Promise<string | null>;
  groupSize?: number;
  gate?: UpdateGate;
};

const tooManyLessons = "教訓が多すぎて、まとめる AI に渡せません";

const progressInterval = 5000;

export function createLessonRound(options: Dependencies) {
  const { repo, clock, log } = options;
  const stop = new AbortController();
  const deps: LessonDependencies = { ...options, shutdown: stop.signal };
  let progress: ImprovementState["progress"] = null;
  let progressWrittenAt = 0;
  let cancelProgress: (() => void) | undefined;
  const queue = createLessonQueue(deps, scheduleUrgent, {
    added: () => count("pick", "total"),
    finished: () => count("pick", "done"),
  });
  let running: Promise<void> | undefined;
  let cancelUrgent: (() => void) | undefined;
  let cancelDaily: (() => void) | undefined;
  let cancelGateRetry: (() => void) | undefined;
  let due: RoundKind | undefined;
  const retry = new Set<string>();
  const deferred = new Set<string>();
  function write(state: ImprovementState) {
    cancelProgress?.();
    cancelProgress = undefined;
    repo.writeState(state);
    options.changed();
  }
  function writeProgress() {
    progressWrittenAt = clock.now();
    write({ ...repo.state(), progress });
  }
  function flushProgress() {
    try {
      writeProgress();
    } catch {
      log("教訓をまとめる回の進み具合を保存できませんでした。");
    }
  }
  function startStep(step: RoundStep, total: number) {
    progress = { step, done: 0, total };
    writeProgress();
  }
  function count(step: RoundStep, field: "done" | "total") {
    if (progress?.step !== step) return;
    progress = { ...progress, [field]: progress[field] + 1 };
    if (cancelProgress) return;
    const delay = progressWrittenAt + progressInterval - clock.now();
    cancelProgress = clock.setTimeout(flushProgress, Math.max(0, delay));
  }
  const stepProgress = (step: RoundStep): StepProgress => ({
    start: (total) => startStep(step, total),
    done: () => count(step, "done"),
  });
  function scheduleDaily() {
    const now = clock.now();
    const next = new Date(now);
    next.setHours(4, 0, 0, 0);
    if (next.getTime() <= now) next.setDate(next.getDate() + 1);
    cancelDaily = clock.setTimeout(() => {
      if (stop.signal.aborted) return;
      scheduleDaily();
      begin("daily");
    }, next.getTime() - now);
  }
  function scheduleUrgent() {
    if (stop.signal.aborted || running || cancelUrgent || !repo.enabled()) return;
    cancelUrgent = clock.setTimeout(() => {
      cancelUrgent = undefined;
      begin("urgent");
    }, 300000);
  }
  async function merge(
    group: PendingCandidate[],
    touched: Set<string>,
  ): Promise<{ message: string } | null> {
    const existing = repo.lessons().filter((lesson) => lesson.status !== "merged");
    if (consolidationTooLarge(existing)) return { message: tooManyLessons };
    const result = await askLessons(
      deps,
      "lesson_consolidate",
      consolidationPrompt(group, existing),
      (text) => validateConsolidation(text, group, existing),
    );
    if (result.isErr()) return result.error;
    if (!stop.signal.aborted && (deps.round?.allowStopped || repo.enabled()))
      for (const id of repo.transaction(() => repo.apply(group, result.value, clock.now())))
        touched.add(id);
    return null;
  }
  async function run(kind: RoundKind, pickLimit: number | undefined, allowStopped: boolean) {
    const urgent = kind === "urgent";
    const now = clock.now();
    const before = repo.state();
    const state: ImprovementState = {
      ...before,
      lastStartedAt: now,
      lastKind: kind,
      running: true,
      lastFullStartedAt: urgent ? before.lastFullStartedAt : now,
      lastError: null,
      progress: null,
    };
    write(state);
    deps.round = { allowStopped };
    const canContinue = () =>
      !deps.round?.limit && !stop.signal.aborted && (deps.round?.allowStopped || repo.enabled());
    let picked: Set<string> | undefined;
    try {
      if (!urgent) {
        const unread = repo.unread();
        const retryIds = kind === "daily" ? repo.retryWaiting() : [];
        const added = queue.add(unread, "round", kind === "manual" ? pickLimit : undefined);
        if (kind === "manual" && pickLimit !== undefined) picked = new Set(added);
        if (kind === "daily") queue.add(retryIds, "round");
        startStep("pick", queue.size());
        const quota = await queue.idle();
        if (quota) deps.round.limit ??= quota;
        if (!canContinue()) return;
      }
      const pending = repo
        .pending()
        .filter((item) => !deferred.has(item.id) && (!picked || picked.has(item.conversationId)));
      const touched = new Set<string>();
      const groups = lessonGroups(pending, urgent, retry, options.groupSize);
      startStep("summarize", groups.length);
      for (const group of groups) {
        if (!canContinue()) return;
        const failure = await merge(group, touched).catch(() => ({
          message: "教訓の組を反映できませんでした。",
        }));
        count("summarize", "done");
        if (!failure) {
          for (const item of group) retry.delete(item.id);
          continue;
        }
        state.lastError = failure.message;
        if (urgent) {
          for (const item of group) {
            if (retry.delete(item.id)) deferred.add(item.id);
            else retry.add(item.id);
          }
        }
      }
      if (!canContinue()) return;
      const onlyTouched = urgent || picked !== undefined;
      const targets = repo
        .lessons()
        .filter(
          (lesson) => (!onlyTouched || touched.has(lesson.id)) && isImprovementTarget(lesson),
        );
      state.lastError =
        (await options.propose(targets, deps.round, stepProgress("propose"))) ?? state.lastError;
    } catch {
      state.lastError = "教訓をまとめられませんでした。次の回でやり直します。";
    } finally {
      state.lastError = deps.round.limit?.message ?? state.lastError;
      delete deps.round;
      progress = null;
      write({
        ...state,
        criteriaCheckedAt: repo.state().criteriaCheckedAt,
        lastFinishedAt: clock.now(),
        running: false,
        lastError: state.lastError?.split(/\r?\n/)[0] ?? null,
        progress: null,
      });
      running = undefined;
      if (due) {
        const next = due;
        due = undefined;
        begin(next);
      } else if (
        !stop.signal.aborted &&
        repo.enabled() &&
        (retry.size > 0 ||
          (deferred.size === 0
            ? repo.hasHigh()
            : repo.pending().some((item) => item.urgency === "high" && !deferred.has(item.id))))
      ) {
        scheduleUrgent();
      }
    }
  }
  function scheduleGateRetry(kind: RoundKind) {
    if (cancelGateRetry || stop.signal.aborted) return;
    cancelGateRetry = clock.setTimeout(() => {
      cancelGateRetry = undefined;
      begin(kind);
    }, updateGateRetryMs);
  }
  function begin(kind: RoundKind, pickLimit?: number) {
    if (stop.signal.aborted) return false;
    const stopped = !repo.enabled();
    if (stopped && !(kind === "manual" && pickLimit !== undefined)) return false;
    if (options.gate?.isActive()) {
      if (kind !== "manual") scheduleGateRetry(kind);
      return false;
    }
    if (running) {
      if (kind !== "manual" && due !== "daily") due = kind;
      return false;
    }
    if (kind !== "urgent") {
      cancelUrgent?.();
      cancelUrgent = undefined;
      deferred.clear();
      retry.clear();
    }
    running = Promise.resolve()
      .then(() => run(kind, pickLimit, stopped))
      .catch(() => {
        running = undefined;
        log("教訓をまとめる回の状態を保存できませんでした。");
      });
    return true;
  }
  async function idle() {
    do {
      await running;
      await queue.idle();
    } while (running);
  }
  return {
    start() {
      const state = repo.state();
      if (state.running) write({ ...state, running: false, progress: null });
      scheduleDaily();
      if (state.lastFullStartedAt === null || clock.now() - state.lastFullStartedAt >= 86400000)
        begin("daily");
      else if (repo.hasHigh()) scheduleUrgent();
    },
    conversationClosed(id: string) {
      queue.add(repo.conversationIds(id));
    },
    turnFinished: queue.turnFinished,
    manual: (pickLimit?: number) => begin("manual", pickLimit),
    busy: () => running !== undefined,
    idle,
    async stop() {
      stop.abort();
      cancelUrgent?.();
      cancelDaily?.();
      cancelGateRetry?.();
      queue.stop();
      await idle();
    },
  };
}
