import { err, ok, type Result } from "neverthrow";
import {
  apiProviderKeyMissingMessage,
  defaultModelFor,
  isCloudApiProvider,
  type Agent,
  type ApiProvider,
} from "../../../../shared/agent";
import {
  scheduleMessages,
  type ScheduleApiError,
  type ScheduleErrorDetails,
  type ScheduleTaskView,
} from "../../../../shared/schedule/api";
import {
  checkTaskAgentGroup,
  deliveryIntervalMs,
  sortTasksForList,
  validatePrompt,
  validateTitle,
  type ScheduleTargetInput,
  type ScheduleToolTarget,
  type StoredTask,
  type TaskAgentGroup,
} from "../../../../shared/schedule/task";
import { type StoredTiming } from "../../../../shared/schedule/timing-schema";
import { latestDueOccurrence, nextOccurrence } from "../../../../shared/schedule/occurrence";
import { validateTiming, withAnchor } from "../../../../shared/schedule/timing-validation";
import {
  nextRunAfterDelivery,
  runNowNextRunAt,
  taskOperationOutcome,
  type TaskOperationOutcome,
} from "../domain/task";
import { editConversationTitle } from "../domain/edit-conversation";
import {
  checkDeliveryTarget,
  conversationChangedReason,
  conversationClosedReason,
  conversationMissingReason,
  conversationSendMissingReason,
  conversationThreadReason,
  deliverTaskInstruction,
  projectRemovedReason,
  type DeliverDependencies,
  type DeliveryRepository,
} from "./deliver";
import { discardScheduleWorktree, type ScheduleWorktreeRepository } from "./deliver-worktree";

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
  agent?: Agent | null;
  apiProvider?: ApiProvider | null;
  model?: string | null;
  editConversationId?: string;
  actorConversationId?: string;
};

export type EditTaskInput = {
  expectedRevision?: number;
  title?: unknown;
  prompt?: unknown;
  timing?: unknown;
  target?: ScheduleTargetInput;
  agent?: Agent | null;
  apiProvider?: ApiProvider | null;
  model?: string | null;
  active?: boolean;
  actorConversationId?: string;
};

export type ScheduleServiceRepository = DeliveryRepository &
  ScheduleWorktreeRepository & {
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
    tasksTargetingConversations(conversationIds: string[]): StoredTask[];
    tasksEditingConversations(conversationIds: string[]): StoredTask[];
    tasksWithMissingTargetConversation(): StoredTask[];
    tasksWithMissingEditConversation(): StoredTask[];
    editTasksForConversation(conversationId: string): StoredTask[];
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
const conversationErrorReasons = new Set([
  conversationClosedReason,
  conversationMissingReason,
  conversationThreadReason,
  conversationSendMissingReason,
  conversationChangedReason,
]);
const keyMissingReasons = new Set<string>(Object.values(apiProviderKeyMissingMessage));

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
    return target.kind === task.targetKind && target.projectId === task.targetProjectId;
  }

  function validateEditConversation(
    conversationId: string,
    projectId: string,
  ): Result<void, ScheduleServiceError> {
    const conversation = repo.conversation(conversationId);
    if (!conversation) return err(fail(400, "invalid_input", "編集の会話が見つかりません。"));
    if (conversation.kind !== "chat")
      return err(fail(400, "invalid_input", "編集の会話は通常の会話にしてください。"));
    if (conversation.projectId !== projectId)
      return err(
        fail(400, "invalid_input", "編集の会話はタスクのプロジェクトの会話にしてください。"),
      );
    if (conversation.ended)
      return err(fail(400, "invalid_input", "終了した会話は編集の会話にできません。"));
    return ok(undefined);
  }

  async function validateAgentGroup(input: {
    agent?: Agent | null;
    apiProvider?: ApiProvider | null;
    model?: string | null;
    savedModel: string | null;
  }): Promise<Result<TaskAgentGroup, ScheduleServiceError>> {
    const checked = checkTaskAgentGroup({
      agent: input.agent,
      apiProvider: input.apiProvider,
      model: input.model,
    });
    if (!checked.ok) return err(fail(400, "invalid_input", checked.message));
    const group = checked.group;
    if (group.agent === null) return ok(group);
    if (group.agent === "claude" && isCloudApiProvider(group.apiProvider)) {
      const provider = group.apiProvider;
      const availability = await deps.models("claude");
      const available =
        availability.isOk() &&
        availability.value.apiProviders.find((entry) => entry.id === provider)?.available === true;
      if (!available)
        return err(fail(400, "invalid_input", apiProviderKeyMissingMessage[provider]));
    }
    if (group.model !== null && (group.agent === "codex" || group.apiProvider === "ollama-cloud")) {
      const provider = group.agent === "claude" ? (group.apiProvider ?? undefined) : undefined;
      const listed = await deps.models(group.agent, provider);
      const candidateMessage =
        group.agent === "codex"
          ? "Codex の候補に無いモデルです。モデルを選び直してください。"
          : "Ollama Cloud の候補に無いモデルです。モデルを選び直してください。";
      if (listed.isOk()) {
        if (!listed.value.models.some((entry) => entry.id === group.model))
          return err(fail(400, "invalid_input", candidateMessage));
      } else {
        const accepted = new Set<string>();
        const defaultModel = defaultModelFor(group.agent, group.apiProvider);
        if (defaultModel !== null) accepted.add(defaultModel);
        if (input.savedModel !== null) accepted.add(input.savedModel);
        if (!accepted.has(group.model)) return err(fail(400, "invalid_input", candidateMessage));
      }
    }
    return ok(group);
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

  async function ensureEditConversation(
    taskId: string,
  ): Promise<Result<{ conversationId: string; created: boolean }, ScheduleServiceError>> {
    return enqueue(async () => {
      const task = repo.get(taskId);
      if (!task) return err(fail(404, "not_found", scheduleMessages.notFound));
      if (task.editConversationId !== null) {
        const existing = repo.conversation(task.editConversationId);
        if (existing) return ok({ conversationId: existing.id, created: false });
      }
      const project = repo.project(task.targetProjectId);
      if (!project || project.removedAt !== null)
        return err(
          fail(409, "conflict", `${projectRemovedReason}。`, { reason: "target_unavailable" }),
        );
      const title = editConversationTitle(task.title);
      let started: Awaited<ReturnType<typeof deps.runtime.start>>;
      try {
        started = await deps.runtime.start({
          projectId: project.id,
          kind: "chat",
          cwd: project.path,
          title,
          worktreeId: null,
          onCreated: (conversationId) => {
            const current = repo.get(taskId);
            if (!current) throw new Error("定期タスクが見つかりません。");
            repo.update({ ...current, editConversationId: conversationId });
          },
        });
      } catch (error) {
        deps.log(`定期タスクの編集の会話を作れませんでした: ${taskId}`, error);
        return err(fail(500, "internal", "編集の会話を作れませんでした。もう一度お試しください。"));
      }
      if (started.isErr()) {
        if (started.error.code === "conflict")
          return err(fail(409, "conflict", started.error.message));
        deps.log(`定期タスクの編集の会話を作れませんでした: ${taskId}`, started.error);
        return err(
          fail(
            500,
            "internal",
            started.error.message || "編集の会話を作れませんでした。もう一度お試しください。",
          ),
        );
      }
      notify();
      scheduleTimer();
      return ok({ conversationId: started.value.conversationId, created: true });
    });
  }

  async function createTask(
    input: CreateTaskInput,
  ): Promise<Result<StoredTask, ScheduleServiceError>> {
    return enqueue(async () => {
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
      const group = await validateAgentGroup({
        agent: input.agent,
        apiProvider: input.apiProvider,
        model: input.model,
        savedModel: null,
      });
      if (group.isErr()) return err(group.error);
      const editConversationId = input.editConversationId ?? input.actorConversationId ?? null;
      if (editConversationId !== null) {
        const checked = validateEditConversation(
          editConversationId,
          target.value.targetProjectId ?? "",
        );
        if (checked.isErr()) return err(checked.error);
      }
      const id = deps.id();
      const task: StoredTask = {
        id,
        title: title.value,
        prompt: prompt.value,
        timing: timing.timing,
        targetKind: target.value.targetKind,
        targetConversationId: target.value.targetConversationId,
        targetProjectId: target.value.targetProjectId,
        agent: group.value.agent,
        apiProvider: group.value.apiProvider,
        model: group.value.model,
        status: "active",
        nextRunAt: next,
        revision: 1,
        lastDeliveredAt: null,
        lastOccurrenceAt: null,
        lastDeliveryConversationId: null,
        lastError: null,
        historyPruned: false,
        editConversationId,
        createdAt: now,
        updatedAt: now,
      };
      repo.transaction(() => {
        repo.insert(task);
        if (input.actorConversationId) repo.addInvolvement(task.id, input.actorConversationId);
      });
      notify();
      scheduleTimer();
      return ok(task);
    });
  }

  async function applyEdit(
    task: StoredTask,
    input: EditTaskInput,
    now: number,
  ): Promise<Result<StoredTask, ScheduleServiceError>> {
    const hasTitle = input.title !== undefined;
    const hasPrompt = input.prompt !== undefined;
    const hasTiming = input.timing !== undefined;
    const hasTarget = input.target !== undefined;
    const hasGroup =
      input.agent !== undefined || input.apiProvider !== undefined || input.model !== undefined;
    if (
      !hasTitle &&
      !hasPrompt &&
      !hasTiming &&
      !hasTarget &&
      !hasGroup &&
      input.active === undefined
    )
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
    if (hasTarget && input.target && !sameTarget(task, input.target)) {
      const resolved = resolveNewTarget(input.target);
      if (resolved.isErr()) return err(resolved.error);
      newTarget = resolved.value;
      targetChanged = true;
    }
    const resultingTargetKind = targetChanged ? newTarget.targetKind : task.targetKind;
    let newGroup: TaskAgentGroup = {
      agent: task.agent,
      apiProvider: task.apiProvider,
      model: task.model,
    };
    if (hasGroup) {
      const checked = await validateAgentGroup({
        agent: input.agent,
        apiProvider: input.apiProvider,
        model: input.model,
        savedModel: task.model,
      });
      if (checked.isErr()) return err(checked.error);
      newGroup = checked.value;
    }
    const groupChanged =
      newGroup.agent !== task.agent ||
      newGroup.apiProvider !== task.apiProvider ||
      newGroup.model !== task.model;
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
    const nextTargetConversationId = targetChanged
      ? newTarget.targetConversationId
      : task.targetConversationId;
    return ok({
      ...task,
      title: newTitle,
      prompt: newPrompt,
      timing: newTiming,
      targetKind: resultingTargetKind,
      targetConversationId:
        resultingTargetKind === "new_once" && groupChanged ? null : nextTargetConversationId,
      targetProjectId: targetChanged ? newTarget.targetProjectId : task.targetProjectId,
      agent: newGroup.agent,
      apiProvider: newGroup.apiProvider,
      model: newGroup.model,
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
      const updated = await applyEdit(task, input, now);
      if (updated.isErr()) return err(updated.error);
      if (updated.value.targetProjectId !== task.targetProjectId)
        await discardScheduleWorktree(deps.worktree, repo, task.id);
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
        if (keyMissingReasons.has(result.error.reason))
          return err(fail(409, "conflict", result.error.reason, { reason: "target_unavailable" }));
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
    return enqueue(async () => {
      const task = repo.get(id);
      if (!task) return err(fail(404, "not_found", scheduleMessages.notFound));
      if (input.expectedRevision !== undefined && task.revision !== input.expectedRevision)
        return err(
          fail(409, "conflict", scheduleMessages.revisionMismatch, {
            reason: "revision_mismatch",
          }),
        );
      await discardScheduleWorktree(deps.worktree, repo, task.id);
      repo.remove(id);
      notify();
      scheduleTimer();
      return ok({ id, deleted: true as const });
    });
  }

  async function clearEnded(): Promise<Result<{ deleted: number }, ScheduleServiceError>> {
    return enqueue(async () => {
      for (const task of repo.list()) {
        if (task.status === "ended") await discardScheduleWorktree(deps.worktree, repo, task.id);
      }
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

  function writeDetach(
    findTargets: () => StoredTask[],
    findEdits: () => StoredTask[] = () => [],
  ): StoredTask[] {
    const now = clock.now();
    const changed: StoredTask[] = [];
    let anyChanged = false;
    repo.transaction(() => {
      const targets = new Set(findTargets().map((task) => task.id));
      const edits = new Set(findEdits().map((task) => task.id));
      for (const id of new Set([...targets, ...edits])) {
        const task = repo.get(id);
        if (!task) continue;
        const targetChanged =
          targets.has(id) && task.targetKind === "new_once" && task.targetConversationId !== null;
        const editChanged = edits.has(id) && task.editConversationId !== null;
        if (!targetChanged && !editChanged) continue;
        const updated: StoredTask = {
          ...task,
          ...(targetChanged
            ? {
                targetConversationId: null,
                lastError:
                  task.lastError !== null && conversationErrorReasons.has(task.lastError)
                    ? null
                    : task.lastError,
                revision: task.revision + 1,
                updatedAt: now,
              }
            : {}),
          ...(editChanged ? { editConversationId: null } : {}),
        };
        repo.update(updated);
        anyChanged = true;
        if (targetChanged) changed.push(updated);
      }
    });
    if (anyChanged) notify();
    return changed;
  }

  async function retryDetached(changed: StoredTask[]): Promise<void> {
    const now = clock.now();
    const due = changed
      .filter(
        (task) => task.status === "active" && task.nextRunAt !== null && task.nextRunAt <= now,
      )
      .sort(
        (a, b) =>
          (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
          a.id.localeCompare(b.id),
      );
    for (const task of due) await deliverDue(task.id, task.nextRunAt);
  }

  async function detachConversations(conversationIds: string[]): Promise<void> {
    await enqueue(async () => {
      const changed = writeDetach(
        () => repo.tasksTargetingConversations(conversationIds),
        () => repo.tasksEditingConversations(conversationIds),
      );
      await retryDetached(changed);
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
    context: { projectId: string },
  ): ScheduleTargetInput {
    return { kind: target.kind, projectId: context.projectId };
  }

  return {
    repo,
    timeZone,
    createTask,
    ensureEditConversation,
    editTask,
    runNow,
    removeTask,
    clearEnded,
    retryForConversation,
    detachConversations,
    listTasks,
    totalTasks,
    resolveToolTarget,
    async start(): Promise<void> {
      stopped = false;
      await enqueue(async () => {
        try {
          writeDetach(
            () => repo.tasksWithMissingTargetConversation(),
            () => repo.tasksWithMissingEditConversation(),
          );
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
