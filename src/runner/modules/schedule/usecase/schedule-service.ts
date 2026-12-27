import { err, ok, type Result } from "neverthrow";
import {
  scheduleMessages,
  type ScheduleApiError,
  type ScheduleErrorDetails,
  type ScheduleTaskView,
} from "../../../../shared/schedule/api";
import {
  deliveryIntervalMs,
  sortTasksForList,
  validatePrompt,
  validateTitle,
  type ScheduleTargetInput,
  type ScheduleToolTarget,
  type StoredTask,
} from "../../../../shared/schedule/task";
import {
  latestDueOccurrence,
  nextOccurrence,
  validateTiming,
  withAnchor,
  type StoredTiming,
} from "../../../../shared/schedule/timing";
import {
  nextRunAfterDelivery,
  runNowNextRunAt,
  taskOperationOutcome,
  type TaskOperationOutcome,
} from "../domain/task";
import {
  checkDeliveryTarget,
  conversationClosedReason,
  conversationMissingReason,
  conversationThreadReason,
  deliverTaskInstruction,
  projectRemovedReason,
  type DeliverDependencies,
  type DeliveryRepository,
} from "./deliver";

export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export type ScheduleServiceError = {
  status: number;
  body: { error: ScheduleApiError };
};

const fail = (
  status: number,
  code: ScheduleApiError["code"],
  message: string,
  details?: ScheduleErrorDetails,
): ScheduleServiceError => ({
  status,
  body: { error: { code, message, ...(details ? { details } : {}) } },
});

export type CreateTaskInput = {
  title: unknown;
  prompt: unknown;
  timing: unknown;
  target: ScheduleTargetInput;
  actorConversationId?: string;
};

export type EditTaskInput = {
  expectedRevision?: number;
  title?: unknown;
  prompt?: unknown;
  timing?: unknown;
  target?: ScheduleTargetInput;
  active?: boolean;
  actorConversationId?: string;
};

export type ScheduleServiceRepository = DeliveryRepository & {
  get(id: string): StoredTask | null;
  list(): StoredTask[];
  insert(task: StoredTask): void;
  update(task: StoredTask): void;
  remove(id: string): boolean;
  clearEnded(): number;
  addInvolvement(taskId: string, conversationId: string): void;
  addDelivery(input: {
    taskId: string;
    occurrenceAt: number;
    deliveredAt: number;
    conversationId: string;
    prompt: string;
  }): number;
  pruneDeliveries(taskId: string, now: number): boolean;
  dueTasks(now: number): StoredTask[];
  timerCandidate(): number | null;
  retryTargets(conversationId: string): StoredTask[];
  taskView(task: StoredTask): ScheduleTaskView;
  transaction<T>(operation: () => T): T;
};

export type ScheduleServiceDependencies = Omit<DeliverDependencies, "repo"> & {
  repo: ScheduleServiceRepository;
  changed: () => void;
  log: (message: string, error?: unknown) => void;
};

type ResolvedTarget = {
  targetKind: StoredTask["targetKind"];
  targetConversationId: string | null;
  targetProjectId: string;
};

const targetReasons = new Set([
  conversationClosedReason,
  conversationMissingReason,
  conversationThreadReason,
  projectRemovedReason,
]);

export function createScheduleService(deps: ScheduleServiceDependencies) {
  const { repo, clock, timeZone } = deps;
  let chain: Promise<unknown> = Promise.resolve();
  let timerCancel: (() => void) | null = null;
  let stopped = true;

  const enqueue = <T>(operation: () => Promise<T> | T): Promise<T> => {
    const next = chain.then(operation, operation);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const notify = () => deps.changed();

  function resolveNewTarget(
    target: ScheduleTargetInput,
  ): Result<ResolvedTarget, ScheduleServiceError> {
    if (target.kind === "conversation") {
      const conversation = repo.conversation(target.conversationId);
      if (!conversation)
        return err(
          fail(409, "conflict", `${conversationMissingReason}。別の会話を選んでください。`, {
            reason: "target_unavailable",
          }),
        );
      if (conversation.closedAt !== null)
        return err(
          fail(409, "conflict", `${conversationClosedReason}。別の会話を選んでください。`, {
            reason: "target_unavailable",
          }),
        );
      if (conversation.kind !== "chat")
        return err(
          fail(409, "conflict", `${conversationThreadReason}。別の会話を選んでください。`, {
            reason: "target_unavailable",
          }),
        );
      const project = repo.project(conversation.projectId);
      if (!project || project.removedAt !== null)
        return err(
          fail(409, "conflict", `${projectRemovedReason}。`, { reason: "target_unavailable" }),
        );
      return ok({
        targetKind: "conversation",
        targetConversationId: conversation.id,
        targetProjectId: conversation.projectId,
      });
    }
    const project = repo.project(target.projectId);
    if (!project || project.removedAt !== null)
      return err(
        fail(409, "conflict", `${projectRemovedReason}。`, { reason: "target_unavailable" }),
      );
    return ok({
      targetKind: target.kind,
      targetConversationId: null,
      targetProjectId: project.id,
    });
  }

  function sameTarget(task: StoredTask, target: ScheduleTargetInput): boolean {
    if (target.kind !== task.targetKind) return false;
    if (target.kind === "conversation") return target.conversationId === task.targetConversationId;
    return target.projectId === task.targetProjectId;
  }

  function recordFailure(task: StoredTask, reason: string, now: number): StoredTask {
    const updated: StoredTask = {
      ...task,
      lastError: reason,
      revision: task.revision + 1,
      updatedAt: now,
    };
    repo.update(updated);
    notify();
    scheduleTimer();
    return updated;
  }

  async function deliverDue(taskId: string, expectedNextRunAt: number | null): Promise<void> {
    const task = repo.get(taskId);
    if (!task || task.status !== "active" || task.nextRunAt !== expectedNextRunAt) return;
    const now = clock.now();
    if (task.nextRunAt === null || task.nextRunAt > now) return;
    if (task.lastDeliveredAt !== null && now < task.lastDeliveredAt + deliveryIntervalMs) {
      const rescheduled = task.lastDeliveredAt + deliveryIntervalMs;
      if (rescheduled > task.nextRunAt) repo.update({ ...task, nextRunAt: rescheduled });
      return;
    }
    const occurrence = latestDueOccurrence(task.timing, now, timeZone);
    if (
      occurrence === null ||
      (task.lastOccurrenceAt !== null && occurrence <= task.lastOccurrenceAt)
    ) {
      const base = Math.max(now, task.lastOccurrenceAt ?? 0);
      let next = nextOccurrence(task.timing, base, timeZone);
      if (next !== null && task.lastDeliveredAt !== null)
        next = Math.max(next, task.lastDeliveredAt + deliveryIntervalMs);
      const updated: StoredTask = {
        ...task,
        status: next === null ? "ended" : "active",
        nextRunAt: next,
        revision: task.revision + 1,
        updatedAt: now,
      };
      repo.update(updated);
      notify();
      return;
    }
    const ruleNext = nextOccurrence(task.timing, occurrence, timeZone);
    const nextRun = nextRunAfterDelivery({
      ruleNext,
      deliveredAt: now,
      intervalMs: deliveryIntervalMs,
    });
    const result = await deliverTaskInstruction(deps, {
      task,
      occurrenceAt: occurrence,
      deliveredAt: now,
      commit: (conversationId) => {
        const nextTask: StoredTask = {
          ...task,
          targetConversationId:
            task.targetKind === "new_once" ? conversationId : task.targetConversationId,
          status: nextRun.ended ? "ended" : "active",
          nextRunAt: nextRun.nextRunAt,
          revision: task.revision + 1,
          lastDeliveredAt: now,
          lastOccurrenceAt: occurrence,
          lastDeliveryConversationId: conversationId,
          lastError: null,
          updatedAt: now,
        };
        repo.addDelivery({
          taskId: task.id,
          occurrenceAt: occurrence,
          deliveredAt: now,
          conversationId,
          prompt: task.prompt,
        });
        if (repo.pruneDeliveries(task.id, now)) nextTask.historyPruned = true;
        repo.update(nextTask);
      },
    });
    if (result.isOk()) {
      notify();
      return;
    }
    deps.log(`定期タスクの配達に失敗しました: ${task.id} (${result.error.reason})`);
    recordFailure(task, result.error.reason, now);
  }

  async function processDue(): Promise<void> {
    const now = clock.now();
    const due = repo.dueTasks(now);
    for (const listed of due) await deliverDue(listed.id, listed.nextRunAt);
    scheduleTimer();
  }

  function scheduleTimer(): void {
    timerCancel?.();
    timerCancel = null;
    if (stopped) return;
    const candidate = repo.timerCandidate();
    if (candidate === null) return;
    const delay = Math.max(0, candidate - clock.now());
    const capped = Math.min(delay, MAX_TIMER_DELAY_MS);
    timerCancel = clock.setTimeout(() => {
      timerCancel = null;
      return enqueue(async () => {
        if (stopped) return;
        try {
          await processDue();
        } catch (error) {
          deps.log("定期タスクのタイマーの処理に失敗しました。", error);
          scheduleTimer();
        }
      });
    }, capped);
  }

  function enqueueRetryAfterOperation(task: StoredTask): void {
    if (task.status !== "active" || task.lastError === null || task.nextRunAt === null) return;
    const now = clock.now();
    if (task.nextRunAt > now) return;
    const taskId = task.id;
    const expected = task.nextRunAt;
    void enqueue(async () => {
      const current = repo.get(taskId);
      if (
        !current ||
        current.status !== "active" ||
        current.lastError === null ||
        current.nextRunAt === null ||
        current.nextRunAt > clock.now()
      )
        return;
      await deliverDue(taskId, current.nextRunAt === expected ? expected : current.nextRunAt);
      scheduleTimer();
    });
  }

  async function createTask(
    input: CreateTaskInput,
  ): Promise<Result<StoredTask, ScheduleServiceError>> {
    return enqueue(() => {
      const now = clock.now();
      const title = validateTitle(input.title);
      if (!title.ok) return err(fail(400, "invalid_input", title.message));
      const prompt = validatePrompt(input.prompt);
      if (!prompt.ok) return err(fail(400, "invalid_input", prompt.message));
      const timing = validateTiming(input.timing, now, timeZone);
      if (!timing.ok) return err(fail(400, "invalid_input", timing.message));
      const next = nextOccurrence(timing.timing, now, timeZone);
      if (next === null)
        return err(
          fail(
            400,
            "invalid_input",
            "次の実行時刻を求められません。時刻の指定を確認してください。",
          ),
        );
      const target = resolveNewTarget(input.target);
      if (target.isErr()) return err(target.error);
      const id = deps.id();
      const task: StoredTask = {
        id,
        title: title.value,
        prompt: prompt.value,
        timing: timing.timing,
        targetKind: target.value.targetKind,
        targetConversationId: target.value.targetConversationId,
        targetProjectId: target.value.targetProjectId,
        status: "active",
        nextRunAt: next,
        revision: 1,
        lastDeliveredAt: null,
        lastOccurrenceAt: null,
        lastDeliveryConversationId: null,
        lastError: null,
        historyPruned: false,
        createdAt: now,
        updatedAt: now,
      } as StoredTask;
      repo.transaction(() => {
        repo.insert(task);
        if (input.actorConversationId) repo.addInvolvement(task.id, input.actorConversationId);
      });
      notify();
      scheduleTimer();
      return ok(task);
    });
  }

  function applyEdit(
    task: StoredTask,
    input: EditTaskInput,
    now: number,
  ): Result<StoredTask, ScheduleServiceError> {
    const hasTitle = input.title !== undefined;
    const hasPrompt = input.prompt !== undefined;
    const hasTiming = input.timing !== undefined;
    const hasTarget = input.target !== undefined;
    if (!hasTitle && !hasPrompt && !hasTiming && !hasTarget && input.active === undefined)
      return err(fail(400, "invalid_input", "変える項目を 1 つ以上指定してください。"));
    let newTitle = task.title;
    if (hasTitle) {
      const validated = validateTitle(input.title);
      if (!validated.ok) return err(fail(400, "invalid_input", validated.message));
      newTitle = validated.value;
    }
    let newPrompt = task.prompt;
    if (hasPrompt) {
      const validated = validatePrompt(input.prompt);
      if (!validated.ok) return err(fail(400, "invalid_input", validated.message));
      newPrompt = validated.value;
    }
    let newTiming: StoredTiming = task.timing;
    let timingNext: number | null = null;
    if (hasTiming) {
      const validated = validateTiming(input.timing, now, timeZone);
      if (!validated.ok) return err(fail(400, "invalid_input", validated.message));
      newTiming = withAnchor(validated.timing, task.timing, now);
      timingNext = nextOccurrence(newTiming, now, timeZone);
      if (timingNext === null)
        return err(
          fail(
            400,
            "invalid_input",
            "新しい規則から次の実行時刻を求められません。時刻の指定を確認してください。",
          ),
        );
    }
    let targetChanged = false;
    let newTarget: ResolvedTarget = {
      targetKind: task.targetKind,
      targetConversationId: task.targetConversationId,
      targetProjectId: task.targetProjectId ?? "",
    };
    if (
      hasTarget &&
      input.target &&
      (!sameTarget(task, input.target) || input.target.kind === "new_once")
    ) {
      const resolved = resolveNewTarget(input.target);
      if (resolved.isErr()) return err(resolved.error);
      newTarget = resolved.value;
      targetChanged = true;
    }
    let status: StoredTask["status"] = task.status;
    let nextRunAt = task.nextRunAt;
    if (hasTiming) {
      const outcome = taskOperationOutcome(task.status, "change_timing", {
        hasNextOccurrence: timingNext !== null,
      });
      if (outcome.kind === "error")
        return err(
          fail(
            outcome.code === "invalid_input" ? 400 : 409,
            outcome.code === "invalid_input" ? "invalid_input" : "conflict",
            outcome.message,
          ),
        );
      if (outcome.kind !== "proceed") return err(fail(409, "conflict", "状態に合わない操作です。"));
      status = outcome.nextStatus;
      nextRunAt = status === "active" ? timingNext : null;
    }
    if (input.active !== undefined) {
      if (!input.active) {
        const outcome: TaskOperationOutcome = taskOperationOutcome(status, "pause");
        if (outcome.kind === "error")
          return err(fail(409, "conflict", outcome.message, { reason: "state_mismatch" }));
        if (outcome.kind !== "proceed")
          return err(
            fail(409, "conflict", "状態に合わない操作です。", { reason: "state_mismatch" }),
          );
        status = outcome.nextStatus;
        nextRunAt = null;
      } else if (hasTiming && task.status === "ended" && status === "active") {
        status = "active";
        nextRunAt = timingNext;
      } else {
        const resumeTiming = hasTiming ? newTiming : task.timing;
        const resumeNext = hasTiming ? timingNext : nextOccurrence(resumeTiming, now, timeZone);
        const outcome = taskOperationOutcome(status, "resume", {
          hasNextOccurrence: resumeNext !== null,
          hasLastError: task.lastError !== null,
        });
        if (outcome.kind === "error")
          return err(
            fail(409, "conflict", outcome.message, {
              reason:
                outcome.code === "no_next_occurrence" ? "no_next_occurrence" : "state_mismatch",
            }),
          );
        if (outcome.kind !== "proceed")
          return err(
            fail(409, "conflict", "状態に合わない操作です。", { reason: "state_mismatch" }),
          );
        status = outcome.nextStatus;
        nextRunAt = task.lastError !== null ? now : resumeNext;
      }
    }
    return ok({
      ...task,
      title: newTitle,
      prompt: newPrompt,
      timing: newTiming,
      targetKind: targetChanged ? newTarget.targetKind : task.targetKind,
      targetConversationId: targetChanged
        ? newTarget.targetConversationId
        : task.targetConversationId,
      targetProjectId: targetChanged ? newTarget.targetProjectId : task.targetProjectId,
      status,
      nextRunAt,
      revision: task.revision + 1,
      updatedAt: now,
    });
  }

  async function editTask(
    id: string,
    input: EditTaskInput,
  ): Promise<Result<StoredTask, ScheduleServiceError>> {
    return enqueue(() => {
      const now = clock.now();
      const task = repo.get(id);
      if (!task) return err(fail(404, "not_found", scheduleMessages.notFound));
      if (input.expectedRevision !== undefined && task.revision !== input.expectedRevision)
        return err(
          fail(409, "conflict", scheduleMessages.revisionMismatch, {
            reason: "revision_mismatch",
          }),
        );
      const updated = applyEdit(task, input, now);
      if (updated.isErr()) return err(updated.error);
      repo.transaction(() => {
        repo.update(updated.value);
        if (input.actorConversationId)
          repo.addInvolvement(updated.value.id, input.actorConversationId);
      });
      notify();
      scheduleTimer();
      enqueueRetryAfterOperation(updated.value);
      return ok(updated.value);
    });
  }

  async function runNow(
    id: string,
    input: { expectedRevision?: number },
  ): Promise<
    Result<
      { conversationId: string; conversationTitle: string; deliveredAt: number },
      ScheduleServiceError
    >
  > {
    return enqueue(async () => {
      const now = clock.now();
      const task = repo.get(id);
      if (!task) return err(fail(404, "not_found", scheduleMessages.notFound));
      if (input.expectedRevision !== undefined && task.revision !== input.expectedRevision)
        return err(
          fail(409, "conflict", scheduleMessages.revisionMismatch, {
            reason: "revision_mismatch",
          }),
        );
      if (task.lastDeliveredAt !== null && now < task.lastDeliveredAt + deliveryIntervalMs) {
        const availableAt = task.lastDeliveredAt + deliveryIntervalMs;
        return err(
          fail(
            409,
            "conflict",
            "前の配達から 60 秒たっていません。少し待ってから実行してください。",
            {
              reason: "delivery_interval",
              availableAt,
            },
          ),
        );
      }
      const target = checkDeliveryTarget(repo, task);
      if (!target.ok) {
        recordFailure(task, target.reason, now);
        return err(
          fail(409, "conflict", `${target.reason}。配達先を確認してください。`, {
            reason: "target_unavailable",
          }),
        );
      }
      const ruleNext = nextOccurrence(task.timing, now, timeZone);
      const nextRunAt =
        task.status === "active"
          ? runNowNextRunAt({
              currentNextRunAt: task.nextRunAt,
              ruleNext,
              deliveredAt: now,
              intervalMs: deliveryIntervalMs,
            })
          : task.nextRunAt;
      const result = await deliverTaskInstruction(deps, {
        task,
        occurrenceAt: now,
        deliveredAt: now,
        commit: (conversationId) => {
          const nextTask: StoredTask = {
            ...task,
            targetConversationId:
              task.targetKind === "new_once" ? conversationId : task.targetConversationId,
            nextRunAt,
            revision: task.revision + 1,
            lastDeliveredAt: now,
            lastOccurrenceAt: now,
            lastDeliveryConversationId: conversationId,
            lastError: null,
            updatedAt: now,
          };
          repo.addDelivery({
            taskId: task.id,
            occurrenceAt: now,
            deliveredAt: now,
            conversationId,
            prompt: task.prompt,
          });
          if (repo.pruneDeliveries(task.id, now)) nextTask.historyPruned = true;
          repo.update(nextTask);
        },
      });
      if (result.isErr()) {
        recordFailure(task, result.error.reason, now);
        if (targetReasons.has(result.error.reason))
          return err(
            fail(409, "conflict", `${result.error.reason}。配達先を確認してください。`, {
              reason: "target_unavailable",
            }),
          );
        return err(fail(500, "internal", "配達できませんでした。もう一度お試しください。"));
      }
      notify();
      scheduleTimer();
      return ok({
        conversationId: result.value.conversationId,
        conversationTitle: result.value.conversationTitle,
        deliveredAt: now,
      });
    });
  }

  async function removeTask(
    id: string,
    input: { expectedRevision?: number },
  ): Promise<Result<{ id: string; deleted: true }, ScheduleServiceError>> {
    return enqueue(() => {
      const task = repo.get(id);
      if (!task) return err(fail(404, "not_found", scheduleMessages.notFound));
      if (input.expectedRevision !== undefined && task.revision !== input.expectedRevision)
        return err(
          fail(409, "conflict", scheduleMessages.revisionMismatch, {
            reason: "revision_mismatch",
          }),
        );
      repo.remove(id);
      notify();
      scheduleTimer();
      return ok({ id, deleted: true as const });
    });
  }

  async function clearEnded(): Promise<Result<{ deleted: number }, ScheduleServiceError>> {
    return enqueue(() => {
      const deleted = repo.clearEnded();
      if (deleted > 0) notify();
      scheduleTimer();
      return ok({ deleted });
    });
  }

  async function retryForConversation(conversationId: string): Promise<void> {
    await enqueue(async () => {
      const now = clock.now();
      const targets = repo.retryTargets(conversationId);
      for (const listed of targets) {
        const current = repo.get(listed.id);
        if (
          !current ||
          current.status !== "active" ||
          current.lastError === null ||
          current.nextRunAt === null ||
          current.nextRunAt > now
        )
          continue;
        await deliverDue(current.id, current.nextRunAt);
      }
      scheduleTimer();
    });
  }

  function listTasks(options: { active?: boolean; limit: number; offset: number }): StoredTask[] {
    const sorted = sortTasksForList(repo.list()).filter((task) =>
      options.active === undefined
        ? true
        : options.active
          ? task.status === "active"
          : task.status !== "active",
    );
    return sorted.slice(options.offset, options.offset + options.limit);
  }

  function totalTasks(active?: boolean): number {
    return repo
      .list()
      .filter((task) =>
        active === undefined ? true : active ? task.status === "active" : task.status !== "active",
      ).length;
  }

  function resolveToolTarget(
    target: ScheduleToolTarget,
    context: { conversationId: string; projectId: string },
  ): ScheduleTargetInput {
    if (target.kind === "this_conversation")
      return { kind: "conversation", conversationId: context.conversationId };
    return { kind: target.kind, projectId: context.projectId };
  }

  return {
    repo,
    timeZone,
    createTask,
    editTask,
    runNow,
    removeTask,
    clearEnded,
    retryForConversation,
    listTasks,
    totalTasks,
    resolveToolTarget,
    async start(): Promise<void> {
      stopped = false;
      await enqueue(async () => {
        try {
          await processDue();
        } catch (error) {
          deps.log("定期タスクの起動時の処理に失敗しました。", error);
          scheduleTimer();
        }
      });
    },
    stop(): void {
      stopped = true;
      timerCancel?.();
      timerCancel = null;
    },
    async settle(): Promise<void> {
      await enqueue(() => undefined);
    },
  };
}

export type ScheduleService = ReturnType<typeof createScheduleService>;
