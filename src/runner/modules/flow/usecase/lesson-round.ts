import { isImprovementTarget } from "../../../../shared/lessons/status";
import type { ImprovementRoundEventKind } from "../../../../shared/api/improvements";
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
  type PendingCandidate,
  type RecordedLesson,
  type RetryItem,
  type RoundEventWrite,
} from "../domain/lessons";
import {
  askLessons,
  createLessonQueue,
  type LessonDependencies,
  type RoundEventDraft,
} from "./lesson-queue";
import { updateGateRetryMs, type UpdateGate } from "../../../../shared/settings/update-gate";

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
  hasPendingImprovements?: () => boolean;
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
  const pendingEvents: RoundEventWrite[] = [];
  let roundStartedAt: number | null = null;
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

  function settingsSkipped(lesson: RecordedLesson) {
    if (lesson.target === "personal") return !repo.personalConfigured();
    if (lesson.target === "harness") return !repo.harnessAvailable();
    return false;
  }

  function retryCounts(items: readonly RetryItem[]): ImprovementState["retry"] {
    const candidates = items.filter((item) => item.kind === "candidate").length;
    const lessons = items.filter((item) => item.kind === "lesson").length;
    return candidates === 0 && lessons === 0 ? null : { candidates, lessons };
  }

  function validRetryItems(
    items: readonly RetryItem[],
    pendingIds: ReadonlySet<string>,
    targetIds: ReadonlySet<string>,
  ) {
    return items.filter((item) =>
      item.kind === "candidate" ? pendingIds.has(item.refId) : targetIds.has(item.refId),
    );
  }

  function retryItemsForRound(input: {
    kind: RoundKind;
    pickLimit: number | undefined;
    picked: ReadonlySet<string> | undefined;
    priorRetry: readonly RetryItem[];
    step3Targets: ReadonlySet<string> | undefined;
    retryCandidates: ReadonlySet<string>;
    touched: ReadonlySet<string>;
    proposedTargets: readonly string[];
    proposeRan: boolean;
    skippedForSettings: ReadonlySet<string>;
  }): RetryItem[] {
    const active = repo.activeProjectIds();
    const pendingNow = new Map(
      repo
        .pending()
        .filter((item) => active.has(item.projectId))
        .map((item) => [item.id, item]),
    );
    const targetLessons = repo
      .lessons()
      .filter((lesson) => isImprovementTarget(lesson) && !settingsSkipped(lesson));
    const targetIds = new Set(targetLessons.map((lesson) => lesson.id));
    const candidates = new Set<string>();
    const lessons = new Set<string>();
    for (const item of validRetryItems(input.priorRetry, new Set(pendingNow.keys()), targetIds)) {
      if (item.kind === "candidate") candidates.add(item.refId);
      else lessons.add(item.refId);
    }
    let step3 = input.step3Targets;
    if (!step3) {
      const all = repo.pending();
      if (input.kind === "urgent")
        step3 = new Set(
          all
            .filter(
              (item) => !deferred.has(item.id) && (item.urgency === "high" || retry.has(item.id)),
            )
            .map((item) => item.id),
        );
      else if (input.kind === "retry")
        step3 = new Set(
          all.filter((item) => input.retryCandidates.has(item.id)).map((item) => item.id),
        );
      else if (input.kind === "manual" && input.pickLimit !== undefined)
        step3 = new Set(
          all
            .filter((item) => input.picked?.has(item.conversationId) === true)
            .map((item) => item.id),
        );
      else step3 = new Set(all.map((item) => item.id));
    }
    for (const id of step3) if (pendingNow.has(id)) candidates.add(id);
    if (!input.proposeRan) {
      if (input.kind === "daily" || (input.kind === "manual" && input.pickLimit === undefined)) {
        for (const id of targetIds) lessons.add(id);
      } else {
        for (const id of input.touched) if (targetIds.has(id)) lessons.add(id);
      }
    } else {
      for (const id of input.proposedTargets) {
        if (targetIds.has(id) && !input.skippedForSettings.has(id)) lessons.add(id);
      }
    }
    return [
      ...[...candidates].sort().map((refId): RetryItem => ({ kind: "candidate", refId })),
      ...[...lessons].sort().map((refId): RetryItem => ({ kind: "lesson", refId })),
    ];
  }

  function startupRetryItems(state: ImprovementState): RetryItem[] {
    const active = repo.activeProjectIds();
    const pending = repo.pending().filter((item) => active.has(item.projectId));
    const targetLessons = repo
      .lessons()
      .filter((lesson) => isImprovementTarget(lesson) && !settingsSkipped(lesson));
    const pendingIds = new Set(pending.map((item) => item.id));
    const targetIds = new Set(targetLessons.map((lesson) => lesson.id));
    const candidates = new Set<string>();
    const lessons = new Set<string>();
    for (const item of validRetryItems(repo.retryItems(), pendingIds, targetIds)) {
      if (item.kind === "candidate") candidates.add(item.refId);
      else lessons.add(item.refId);
    }
    const since = state.lastStartedAt ?? 0;
    const updatedAt = repo.lessonUpdatedAt();
    const updatedSince = (lesson: RecordedLesson) =>
      (updatedAt.get(lesson.id) ?? lesson.createdAt) >= since;
    const kind = state.lastKind;
    if (kind === "daily" || kind === null || (kind === "manual" && !repo.roundPickLimit())) {
      for (const id of pendingIds) candidates.add(id);
      for (const id of targetIds) lessons.add(id);
    } else if (kind === "manual") {
      for (const item of pending) if (item.createdAt >= since) candidates.add(item.id);
      for (const lesson of targetLessons) if (updatedSince(lesson)) lessons.add(lesson.id);
    } else if (kind === "urgent") {
      for (const item of pending) if (item.urgency === "high") candidates.add(item.id);
      for (const lesson of targetLessons) if (updatedSince(lesson)) lessons.add(lesson.id);
    } else {
      for (const lesson of targetLessons) if (updatedSince(lesson)) lessons.add(lesson.id);
    }
    return [
      ...[...candidates].sort().map((refId): RetryItem => ({ kind: "candidate", refId })),
      ...[...lessons].sort().map((refId): RetryItem => ({ kind: "lesson", refId })),
    ];
  }

  function write(
    state: ImprovementState,
    mode: { clearEvents?: boolean; retryItems?: readonly RetryItem[] } = {},
  ) {
    cancelProgress?.();
    cancelProgress = undefined;
    progressWrittenAt = clock.now();
    const events = pendingEvents.splice(0);
    if (mode.clearEvents || events.length > 0 || mode.retryItems !== undefined)
      repo.writeState(state, {
        clear: mode.clearEvents === true,
        events: mode.clearEvents ? [] : events,
        ...(mode.retryItems !== undefined ? { retryItems: mode.retryItems } : {}),
      });
    else repo.writeState(state);
    options.changed();
  }
  function writeProgress() {
    write({ ...repo.state(), progress });
  }
  function flushProgress() {
    try {
      writeProgress();
    } catch {
      log("教訓をまとめる回の進み具合を保存できませんでした。");
    }
  }
  function scheduleFlush() {
    if (cancelProgress) return;
    const delay = progressWrittenAt + progressInterval - clock.now();
    cancelProgress = clock.setTimeout(flushProgress, Math.max(0, delay));
  }
  function pushEvent(
    step: RoundStep,
    kind: ImprovementRoundEventKind,
    fields: Omit<RoundEventDraft, "step" | "kind"> = {},
  ) {
    if (roundStartedAt === null) return;
    pendingEvents.push({
      roundStartedAt,
      at: clock.now(),
      step,
      kind,
      refId: fields.refId ?? null,
      subject: fields.subject ?? null,
      detail: fields.detail ?? null,
      count: fields.count ?? null,
      total: fields.total ?? null,
    });
  }
  function recordEvent(event: RoundEventDraft) {
    pushEvent(event.step, event.kind, event);
    scheduleFlush();
  }
  function startStep(step: RoundStep, total: number) {
    if (progress)
      pushEvent(progress.step, "step_finished", { count: progress.done, total: progress.total });
    progress = { step, done: 0, total };
    pushEvent(step, "step_started", { total });
    writeProgress();
  }
  function count(step: RoundStep, field: "done" | "total") {
    if (progress?.step !== step) return;
    progress = { ...progress, [field]: progress[field] + 1 };
    scheduleFlush();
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
    if (consolidationTooLarge(existing)) {
      recordEvent({
        step: "summarize",
        kind: "summarize_failed",
        detail: tooManyLessons,
        total: group.length,
      });
      return { message: tooManyLessons };
    }
    const result = await askLessons(
      deps,
      "lesson_consolidate",
      consolidationPrompt(group, existing),
      (text) => validateConsolidation(text, group, existing),
    );
    if (result.isErr()) {
      recordEvent({
        step: "summarize",
        kind: "summarize_failed",
        detail: result.error.message,
        total: group.length,
      });
      return result.error;
    }
    if (!stop.signal.aborted && (deps.round?.allowStopped || repo.enabled())) {
      const ids = repo.transaction(() => repo.apply(group, result.value, clock.now()));
      for (const id of ids) touched.add(id);
      recordEvent({
        step: "summarize",
        kind: "summarized",
        count: new Set(ids).size,
        total: group.length,
      });
    }
    return null;
  }
  async function run(kind: RoundKind, pickLimit: number | undefined, allowStopped: boolean) {
    const urgent = kind === "urgent";
    const retrying = kind === "retry";
    const now = clock.now();
    roundStartedAt = now;
    pendingEvents.length = 0;
    const before = repo.state();
    const state: ImprovementState = {
      ...before,
      lastStartedAt: now,
      lastKind: kind,
      running: true,
      lastFullStartedAt: urgent || retrying ? before.lastFullStartedAt : now,
      lastError: null,
      progress: null,
    };
    if (kind === "manual") repo.setRoundPickLimit(pickLimit !== undefined);
    write(state, { clearEvents: true });
    deps.round = { allowStopped, events: recordEvent };
    const skippedForSettings = new Set<string>();
    deps.round.skippedForSettings = (id) => skippedForSettings.add(id);
    const canContinue = () =>
      !deps.round?.limit && !stop.signal.aborted && (deps.round?.allowStopped || repo.enabled());
    const priorRetry = repo.retryItems();
    const retryCandidateIds = new Set(
      priorRetry.filter((item) => item.kind === "candidate").map((item) => item.refId),
    );
    const retryLessonIds = new Set(
      priorRetry.filter((item) => item.kind === "lesson").map((item) => item.refId),
    );
    let step3Targets: Set<string> | undefined;
    if (urgent)
      step3Targets = new Set(
        repo
          .pending()
          .filter(
            (item) => !deferred.has(item.id) && (item.urgency === "high" || retry.has(item.id)),
          )
          .map((item) => item.id),
      );
    else if (retrying)
      step3Targets = new Set(
        repo
          .pending()
          .filter((item) => retryCandidateIds.has(item.id))
          .map((item) => item.id),
      );
    let picked: Set<string> | undefined;
    const touched = new Set<string>();
    let proposedTargets: string[] = [];
    let proposeRan = false;
    try {
      if (!urgent && !retrying) {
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
      const pendingAll = repo.pending();
      let pending: PendingCandidate[];
      if (retrying) {
        pending = pendingAll.filter((item) => step3Targets!.has(item.id));
      } else if (urgent) {
        pending = pendingAll.filter((item) => !deferred.has(item.id) && step3Targets!.has(item.id));
      } else {
        pending = pendingAll.filter((item) => !picked || picked.has(item.conversationId));
        step3Targets = new Set(pending.map((item) => item.id));
      }
      const groups = lessonGroups(pending, urgent, retry, options.groupSize);
      if (!retrying || groups.length > 0) startStep("summarize", groups.length);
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
      const targetLessons = repo.lessons().filter(isImprovementTarget);
      let targets: RecordedLesson[];
      if (retrying) {
        targets = targetLessons.filter(
          (lesson) => retryLessonIds.has(lesson.id) || touched.has(lesson.id),
        );
      } else if (urgent || picked !== undefined) {
        targets = targetLessons.filter((lesson) => touched.has(lesson.id));
      } else {
        targets = targetLessons;
      }
      proposedTargets = targets.map((lesson) => lesson.id);
      proposeRan = true;
      state.lastError =
        (await options.propose(targets, deps.round, stepProgress("propose"))) ?? state.lastError;
    } catch {
      state.lastError = "教訓をまとめられませんでした。次の回でやり直します。";
    } finally {
      const finalError = deps.round.limit?.message ?? state.lastError;
      if (progress)
        pushEvent(progress.step, "step_finished", { count: progress.done, total: progress.total });
      delete deps.round;
      progress = null;
      const lastError = finalError?.split(/\r?\n/)[0] ?? null;
      let retryItems: RetryItem[];
      try {
        retryItems = retryItemsForRound({
          kind,
          pickLimit,
          picked,
          priorRetry,
          step3Targets,
          retryCandidates: retryCandidateIds,
          touched,
          proposedTargets,
          proposeRan,
          skippedForSettings,
        });
      } catch {
        retryItems = priorRetry;
      }
      try {
        write(
          {
            ...state,
            criteriaCheckedAt: repo.state().criteriaCheckedAt,
            lastFinishedAt: clock.now(),
            running: false,
            lastError,
            progress: null,
            retry: retryCounts(retryItems),
          },
          { clearEvents: !lastError, retryItems },
        );
      } finally {
        if (kind === "manual") repo.setRoundPickLimit(false);
      }
      roundStartedAt = null;
      running = undefined;
      if (due) {
        const next = due;
        due = undefined;
        begin(next);
      } else if (
        !stop.signal.aborted &&
        repo.enabled() &&
        options.hasPendingImprovements?.() !== true &&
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
    if (options.hasPendingImprovements?.() === true) return false;
    const stopped = !repo.enabled();
    if (stopped && !(kind === "manual" && pickLimit !== undefined) && kind !== "retry")
      return false;
    if (options.gate?.isActive()) {
      if (kind !== "manual" && kind !== "retry") scheduleGateRetry(kind);
      return false;
    }
    if (running) {
      if (kind !== "manual" && kind !== "retry" && due !== "daily") due = kind;
      return false;
    }
    if (kind !== "urgent" && kind !== "retry") {
      cancelUrgent?.();
      cancelUrgent = undefined;
      deferred.clear();
      retry.clear();
    }
    running = Promise.resolve()
      .then(() => run(kind, pickLimit, stopped || kind === "retry"))
      .catch(() => {
        running = undefined;
        log("教訓をまとめる回の状態を保存できませんでした。");
      });
    return true;
  }
  function hasRetryWork() {
    const active = repo.activeProjectIds();
    const pendingIds = new Set(
      repo
        .pending()
        .filter((item) => active.has(item.projectId))
        .map((item) => item.id),
    );
    const targetIds = new Set(
      repo
        .lessons()
        .filter((lesson) => isImprovementTarget(lesson) && !settingsSkipped(lesson))
        .map((lesson) => lesson.id),
    );
    return validRetryItems(repo.retryItems(), pendingIds, targetIds).length > 0;
  }
  function retryRound(): "started" | "running" | "empty" {
    if (stop.signal.aborted || running) return "running";
    if (!hasRetryWork()) {
      write({ ...repo.state(), retry: null }, { retryItems: [] });
      return "empty";
    }
    return begin("retry") ? "started" : "running";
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
      if (state.running) {
        const retryItems = startupRetryItems(state);
        write(
          { ...state, running: false, progress: null, retry: retryCounts(retryItems) },
          { clearEvents: true, retryItems },
        );
      }
      repo.setRoundPickLimit(false);
      scheduleDaily();
      if (state.lastFullStartedAt === null || clock.now() - state.lastFullStartedAt >= 86400000)
        begin("daily");
      else if (repo.hasHigh() && options.hasPendingImprovements?.() !== true) scheduleUrgent();
    },
    conversationCompleted(id: string) {
      queue.add(repo.conversationIds(id));
    },
    turnFinished: queue.turnFinished,
    manual: (pickLimit?: number) => begin("manual", pickLimit),
    retryRound,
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
