import { agentNames, isCloudApiProvider, type ApiProvider } from "../../../../shared/agent";
import { SubagentUsageRecorder } from "./record-subagent-usage";
import { replayTimeline } from "../../../../shared/progress/timeline-replay";
import { TimelineReports } from "./timeline-reports";
import { TimelineReminders } from "./timeline-reminders";
import { usageProvider, type UsageWindows } from "../../../../shared/status-line";
import {
  queuedStockIds,
  type ConversationContent,
  type QueueDeliveryContext,
  type RestoreConversationDraft,
} from "../../../../shared/conversation/api";
import type { TimelineAnchor } from "../../../../shared/progress/draft";
import {
  deferredInstruction,
  deliveryQueueIds,
  legacyDeliveryTexts,
  queueReceipts,
} from "./accepted-delivery";
import { RunOptions } from "./run-options";
import type { Command, CommandCache } from "../domain/agent-port";
import {
  ConversationWorkspaceChanged,
  ConversationWriteBusy,
  ProjectRunBlocked,
} from "../domain/conversation-store";
import { WorktreeActivityBusy } from "../../../../shared/workspace/worktree-activity";
import { RUNNER_IPC_TIMEOUT_MS, STOCK_SEND_SETTLEMENT_TIMEOUT_MS } from "../../../../shared/ipc";
import { deliverQueue } from "./deliver-queue";
import { createConversation, start } from "./start";
import { send, sendUnlocked } from "./send";
import { stop } from "./stop";
import { resume } from "./resume";
import { fork } from "./fork";
import { retract } from "./retract";
import { responseStarted } from "../domain/retract";
import { answer, cancelQuestion } from "./answers";
import {
  askDeveloper as askDeveloperUseCase,
  question as questionUseCase,
  type AskDeveloperImage,
} from "./ask-developer";
import { permission } from "./permissions";
import { release } from "./release";
import { ReleaseReservations } from "./release-reservations";
import { err, ok, type Result } from "neverthrow";
import type {
  AgentPort,
  AgentSession,
  AgentOutput,
  OpenParams,
  QuestionRequest,
  PermissionRequest,
  PermissionDecision,
} from "../domain/agent-port";
import type { ImagePort, ImageWritePort, LoadedImage } from "../domain/image-port";
import type { Clock } from "../domain/clock";
import type {
  AcceptedInstruction,
  Conversation,
  ConversationStore,
  ProjectRunReservation,
  QueuedInstruction,
  SendResult,
} from "../domain/conversation-store";
import { classifyStop, type RateLimit, type StopIntent } from "../domain/stop-reason";
import {
  backgroundRecordChanged,
  backgroundTaskCount,
  backgroundTasksDeadline,
  backgroundTasksRecord,
  backgroundWait,
  backgroundWaitChanged,
  emptyBackgroundTasks,
  hasHeldTasks,
  nextBackgroundTasks,
  stoppedTaskCount,
  type BackgroundTaskInput,
  type BackgroundTasks,
  type BackgroundTasksRecord,
} from "../domain/background-tasks";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import { outputEvents, subagentEvent, toolResultEvents } from "../domain/event-mapping";
import {
  startsAssistantResponse,
  type ConversationEvent,
  type StoredEvent,
  type Origin,
  type RunState,
} from "../../../../shared/events";
import { AppToolRegistry } from "./app-tool-registry";
import { UsageLimitTimer } from "./usage-limit-timer";
import {
  updateGateConflict,
  updateGateRetryMs,
  type UpdateGate,
} from "../../../../shared/settings/update-gate";
import {
  recordRateLimit,
  recordRateLimitWindow,
  recordUsageWindowsEvent,
} from "./record-rate-limit";
import { recordInitStatusLine, recordTurnStatusLine, type ContextUsage } from "./status-line";
import { UsageWindowsQuery, type UsageWindowsDeps } from "./usage-windows";
import type { TimelineInputComment } from "../../../../shared/progress/schema";
import { unavailableRunnerError } from "../../../../shared/ipc";
import { countsFromEvent } from "../../../../shared/activity/last-action";
import { developerMessageOrigins } from "../../../../shared/activity/stage";
import {
  countOutputTokens,
  decodeMaterial,
  emptyOutputTokens,
  outputTokenTotal,
  type CountedOutput,
  type DecodeState,
  type OutputTokens,
} from "../domain/output-tokens";

export type OperationError = {
  code: "conflict" | "not_found" | "internal" | "invalid_input" | "runner_unavailable";
  message: string;
};
export type DeliveryError = OperationError | { code: "worktree_failed"; message: string };
export type RuntimeSignal = { conversationId: string } & (
  | { type: "event"; event: StoredEvent }
  | { type: "turnEnded"; startSeq: number; endSeq: number; subtype: string }
  | { type: "runStateChanged"; previous: RunState; current: RunState }
  | { type: "stopped"; reason: string; previousRunState?: RunState; detail?: string }
  | { type: "inputRecorded"; seq: number; eventType: string; origin?: string }
  | { type: "backgroundTasksChanged"; previous: number; current: number }
  | { type: "delta"; text: string }
  | { type: "outputTokens"; tokens: number; decode: DecodeState }
  | { type: "parts"; parts: ConversationPart[] }
  | { type: "conversationCompleted" }
);
type ConversationPart =
  | "queue"
  | "answers"
  | "stock"
  | "threads"
  | "draft"
  | "background_tasks"
  | "background_wait"
  | "status_line"
  | "stage"
  | "pull_requests"
  | "merge"
  | "timeline"
  | "title";
import { agentPrompt, switchAgent } from "./switch-agent";
import { renameTitle } from "./rename-title";
import {
  backgroundCommandOutput,
  commandEndedEvents,
  stopBackgroundCommand as stopBackgroundCommandUseCase,
} from "./background-commands";

export type RuntimeOptions = {
  store: ConversationStore;
  agent: AgentPort;
  images: ImagePort;
  clock: Clock;
  id: () => string;
  uuid: () => string;
  log: (context: { conversationId: string }, message: string, error?: unknown) => void;
  notice: (conversationId: string, message: string, level: "info" | "error") => void;
  warn?: (context: { conversationId: string }, message: string, error: unknown) => void;
  usageWindowsChanged?: (windows: UsageWindows) => void;
  tools?: AppToolRegistry;
  commands?: CommandCache;
  toolImages?: ImageWritePort;
  updateGate?: UpdateGate;
  childMerge?: {
    source(targetId: string): string | null;
    pendingQuestion(conversationId: string): boolean;
    decidedStage(conversationId: string): string;
  };
  commandStopped?: {
    pendingQuestion(conversationId: string): boolean;
    decidedStage(conversationId: string): string;
  };
};
export type SendInput = {
  text: string;
  images: string[];
  clientId?: string;
  expectedAgentRevision?: number;
  interrupt?: boolean;
  origin: Origin;
  timelineComments?: TimelineInputComment[];
  timelineAnchors?: TimelineAnchor[];
  restoreDraft?: RestoreConversationDraft;
  stockIds?: string[];
  deliveryContext?: QueueDeliveryContext;
  acceptedHook?: (receipt: { seq?: number; queuedId?: string }) => void;
};
type DeliveryOptions = {
  includeQueued?: boolean;
  prefix?: string;
  suffix?: string;
  checkStage?: "owner" | "accepted";
  interrupt?: boolean;
  omitMissingImages?: boolean;
  reopensAfterAcceptance?: boolean | "stock";
  projectRun?: ProjectRunReservation;
  newConversation?: Conversation;
  recordOpeningFailure?: boolean;
  afterAcceptance?: boolean;
  acceptedStockIds?: readonly string[];
  acceptedOriginal?: ConversationContent;
  retractable?: boolean;
};
export type InputAcceptance = {
  workspace?: { path: string; id: string };
  events: ConversationEvent[];
  before?: () => void;
  check?: () => OperationError | null;
  checkBeforeCommit?: () => OperationError | null;
};
export function callerInputAcceptance(
  callerCancelled: (() => boolean) | undefined,
  events: ConversationEvent[] = [],
): InputAcceptance | undefined {
  if (!callerCancelled) return undefined;
  const check = () => (callerCancelled() ? unavailableRunnerError : null);
  return { events, check, checkBeforeCommit: check };
}
export class InputRefused extends Error {
  readonly refusal: OperationError;
  constructor(refusal: OperationError) {
    super(refusal.message);
    this.refusal = refusal;
  }
}
type Reopening = { stage: string | null; stageChangedAt: number | null; until: number };
type BackgroundEntry = {
  state: BackgroundTasks;
  cancelTimer: (() => void) | null;
  wait: BackgroundWait | null;
  record: BackgroundTasksRecord;
  stoppedCommands: string[];
};
type BackgroundEffects = {
  count: { previous: number; current: number } | null;
  wait: boolean;
  events: StoredEvent[];
};
type RequestDecision = "accept" | "refuse" | "wait";
type BackgroundPlan = {
  entry: BackgroundEntry;
  state: BackgroundTasks;
  count: { previous: number; current: number } | null;
  wait: { value: BackgroundWait | null } | null;
  record: BackgroundTasksRecord | null;
};

const reopenWaitMs = RUNNER_IPC_TIMEOUT_MS + 5_000;
type SeparateQueuedOrigin = "child_merged" | "command_stopped" | "schedule";
type SeparateQueuedInstruction = QueuedInstruction & { origin: SeparateQueuedOrigin };
function isSeparateQueuedInstruction(entry: QueuedInstruction): entry is SeparateQueuedInstruction {
  return (
    entry.origin === "child_merged" ||
    entry.origin === "command_stopped" ||
    entry.origin === "schedule"
  );
}
function separateQueuedEvent(row: SeparateQueuedInstruction): ConversationEvent {
  return {
    type: "user_message",
    payload: {
      text: row.text,
      images: [],
      origin: row.origin,
      client_ids: [],
      queued_ids: [row.id],
      client_receipts: [],
      ...(row.origin === "schedule" && row.deliveryContext?.schedule
        ? { schedule: row.deliveryContext.schedule }
        : {}),
    },
  };
}
type SubagentStart = {
  startSeq: number;
  runId: string | null;
  toolUseId: string | null;
  agentToolUseId: string | null;
  background: boolean;
  sessionId: string | null;
  cwd: string;
  apiProvider: ApiProvider | null;
  messageIds: Set<string>;
};
export type Execution = Pick<OpenParams, "model" | "permissionMode" | "agent" | "apiProvider"> & {
  reports: TimelineReports;
  reminders: TimelineReminders;
  cwd: string;
  worktreeId: string | null;
  session: AgentSession;
  consuming: Promise<void>;
  ended: Promise<void>;
  end: () => void;
  intent: StopIntent | null;
  rate: RateLimit | null;
  assistantError: Extract<AgentOutput, { kind: "assistant_error" }> | null;
  startSeq: number;
  question?: {
    request: QuestionRequest;
    resolve: (answer: Record<string, string>, images?: Record<string, AskDeveloperImage[]>) => void;
    reject: (reason: Error) => void;
  };
  asking?: true;
  permission?: { request: PermissionRequest; resolve: (answer: PermissionDecision) => void };
  inputOrigin: Origin;
  responseStarted: boolean;
  reopening: Reopening | null;
  acceptedInputId?: string;
  refusedInterrupt?: { startSeq: number; message: string };
  streamEnded: boolean;
  turnActive: boolean;
  sdkTurnSeq?: number;
  turnWaiters: (() => void)[];
  startedPrompts: Set<string>;
  promptWaiters: (() => void)[];
  retracting?: number;
  awaitingRebuildResult: boolean;
  awaitingPromptStart: boolean;
  firstPromptAfterResume: boolean;
  initialized: boolean;
  subagentStarts: Map<string, SubagentStart[]>;
  taskTypes: Map<string, string>;
  contextUsage?: ContextUsage | null;
  initialModel?: string;
  effort?: string | null;
};
export type CommandsResult = { commands: Command[]; loading: boolean };
export type CommandsError = { code: "commands_failed" | "not_found"; message: string };
function tasksBeforeStop(count: number | null): { background_tasks?: number } {
  return count ? { background_tasks: count } : {};
}
function turnHasEnded(execution: Execution): boolean {
  return !execution.turnActive || execution.streamEnded;
}
export const activeStates: RunState[] = ["working", "waiting_answer", "waiting_permission"];
export const conflict = (
  message = "会話の状態が変わりました。もう一度操作してください。",
): OperationError => ({ code: "conflict", message });
export class ConversationRuntime {
  readonly store: ConversationStore;
  readonly tools: AppToolRegistry;
  readonly runOptions: RunOptions;
  readonly timers: UsageLimitTimer;
  readonly releases: ReleaseReservations;
  executions = new Map<string, Execution>();
  private commandLoads = new Map<string, Promise<void>>();
  private commandFailures = new Map<string, string>();
  private operations = new Map<string, Promise<unknown>>();
  private pendingWork = 0;
  private worktreeRestorer: ((id: string) => Promise<void>) | undefined;
  private acceptedDeliveries = new Map<string, { instructionId: string; job: Promise<void> }>();
  private listeners = new Set<(signal: RuntimeSignal) => void | Promise<void>>();
  private outputTokens = new Map<string, OutputTokens>();
  private background = new Map<string, BackgroundEntry>();
  private backgroundOutbox = new Map<string, BackgroundEffects[]>();
  closing = false;
  options: RuntimeOptions;
  private usageWindows: UsageWindowsDeps;
  private usageQuery: UsageWindowsQuery;
  private subagentUsage: SubagentUsageRecorder;
  constructor(options: RuntimeOptions) {
    this.options = options;
    this.store = options.store;
    this.usageWindows = {
      store: options.store,
      clock: options.clock,
      changed: (windows) => options.usageWindowsChanged?.(windows),
      lastObservations: new Map(),
    };
    this.usageQuery = new UsageWindowsQuery(this.usageWindows);
    this.tools = options.tools ?? new AppToolRegistry();
    this.runOptions = new RunOptions(options.store, this.tools);
    this.timers = new UsageLimitTimer(options.clock);
    this.releases = new ReleaseReservations(this, (conversationId) =>
      this.conversationCompleted(conversationId),
    );
    this.subagentUsage = new SubagentUsageRecorder({
      store: options.store,
      history: () => this.options.agent.subagentHistory,
      clock: options.clock,
      warn: (message, error) => this.log("", message, error),
    });
    this.subagentUsage.recover();
  }
  subscribe(listener: (signal: RuntimeSignal) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private signal(signal: RuntimeSignal): void {
    for (const listener of this.listeners) {
      try {
        void Promise.resolve(listener(signal)).catch((error: unknown) => {
          this.log(signal.conversationId, "会話の合図の受け手が失敗しました。", error);
        });
      } catch (error) {
        this.log(signal.conversationId, "会話の合図の受け手が失敗しました。", error);
      }
    }
  }
  private log(id: string, message: string, error?: unknown): void {
    this.options.log({ conversationId: id }, message, error);
  }
  updateGated(): boolean {
    return this.options.updateGate?.isActive() ?? false;
  }
  updateGateConflict(): OperationError | null {
    return updateGateConflict(this.options.updateGate);
  }
  enterPendingWork(): () => void {
    this.pendingWork += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingWork -= 1;
    };
  }
  busy(): boolean {
    if (this.pendingWork > 0 || this.operations.size > 0 || this.acceptedDeliveries.size > 0)
      return true;
    for (const [id, execution] of this.executions) {
      const waitingForDeveloper =
        execution.question !== undefined || execution.permission !== undefined;
      if (
        !execution.streamEnded &&
        !waitingForDeveloper &&
        (execution.turnActive ||
          execution.sdkTurnSeq !== undefined ||
          execution.session.hasActiveWork?.())
      )
        return true;
      const background = this.background.get(id)?.state;
      if (
        background &&
        (hasHeldTasks(background) || (!waitingForDeveloper && background.turnActive))
      )
        return true;
    }
    return false;
  }
  serial<T, E extends DeliveryError>(
    id: string,
    operation: () => Promise<Result<T, E>>,
    callerCancelled?: () => boolean,
    options: { allowedDuringUpdate?: boolean } = {},
  ): Promise<Result<T, E | OperationError>> {
    const previous = this.operations.get(id) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        if (this.acceptedDeliveries.has(id)) await this.waitForAcceptedDelivery(id);
        if (callerCancelled?.()) return err<T, OperationError>(unavailableRunnerError);
        if (!options.allowedDuringUpdate) {
          const gated = this.updateGateConflict();
          if (gated) return err<T, OperationError>(gated);
        }
        return operation();
      })
      .catch((error: unknown) => {
        if (error instanceof InputRefused) return err<T, OperationError>(error.refusal);
        if (
          error instanceof WorktreeActivityBusy ||
          error instanceof ConversationWorkspaceChanged ||
          error instanceof ProjectRunBlocked
        )
          return err<T, OperationError>(conflict(error.message));
        this.log(id, "会話の操作に失敗しました。", error);
        return err<T, OperationError>({
          code: "internal",
          message: "会話の操作に失敗しました。もう一度操作してください。",
        });
      });
    this.operations.set(id, next);
    void next.finally(() => {
      if (this.operations.get(id) === next) this.operations.delete(id);
    });
    return next;
  }
  record(
    id: string,
    events: ConversationEvent[],
    before: () => void = () => {},
    unchanged: () => boolean = () => true,
    beforeCommit?: (recorded: readonly StoredEvent[]) => void,
  ): StoredEvent[] {
    const previous = this.store.get(id)?.runState;
    const background: { effects: BackgroundEffects[]; session: AgentSession | null } = {
      effects: [],
      session: null,
    };
    this.backgroundOutbox.set(id, background.effects);
    const recorded = this.recordWithin(id, () => {
      if (!unchanged()) return [];
      before();
      const stopping = this.stoppingBackgroundTasks(id, events);
      const records = (stopping?.events ?? events).flatMap((e) => {
        const record = this.store.append(id, e, this.options.clock.now());
        return record ? [record] : [];
      });
      if (stopping) {
        const entry = this.background.get(id);
        if (entry) {
          const stopped = entry.state.held
            .filter((task) => task.taskType === "local_bash")
            .map((task) => task.taskId);
          entry.stoppedCommands.push(...stopped);
        }
        this.applyBackgroundTasks(id, { kind: "stopped" });
        background.session = stopping.session;
      }
      beforeCommit?.(records);
      return records;
    });
    if (background.session && recorded.length)
      void background.session
        .stopBackgroundTasks()
        .catch((error: unknown) =>
          this.log(id, "バックグラウンドのタスクを止められませんでした。", error),
        );
    for (const event of recorded) {
      this.signal({ type: "event", conversationId: id, event });
      if (event.type === "stopped")
        this.signal({
          type: "stopped",
          conversationId: id,
          reason: event.payload.reason,
          ...(event.payload.detail === undefined ? {} : { detail: event.payload.detail }),
          ...(event.payload.previous_run_state
            ? { previousRunState: event.payload.previous_run_state }
            : {}),
        });
      if (
        event.type === "answer" ||
        event.type === "resumed" ||
        (event.type === "user_message" &&
          (developerMessageOrigins as readonly string[]).includes(event.payload.origin))
      )
        this.signal({
          type: "inputRecorded",
          conversationId: id,
          seq: event.seq,
          eventType: event.type,
          ...(event.type === "user_message" && { origin: event.payload.origin }),
        });
    }
    if (recorded.some((event) => countsFromEvent(event.type))) {
      const counted = this.outputTokens.get(id);
      this.outputTokens.delete(id);
      if (counted && outputTokenTotal(counted) > 0)
        this.signal({
          type: "outputTokens",
          conversationId: id,
          tokens: 0,
          decode: emptyOutputTokens.decode,
        });
    }
    const current = this.store.get(id)?.runState;
    if (previous && current && previous !== current)
      this.signal({ type: "runStateChanged", conversationId: id, previous, current });
    if (recorded.some((event) => event.type === "answer")) this.partsChanged(id, ["answers"]);
    let childWrites: ReadonlySet<number> = new Set();
    try {
      const changes = this.store.timelineChanges(id, recorded);
      if (changes.changed) this.partsChanged(id, ["timeline"]);
      childWrites = changes.childWrites;
    } catch (error) {
      this.log(id, "タイムラインの変更を配信できませんでした。", error);
    }
    const execution = this.executions.get(id);
    execution?.reports.record(recorded, childWrites);
    if (
      recorded.some((event) =>
        ["user_message", "resumed", "turn_end", "stopped"].includes(event.type),
      )
    )
      execution?.reminders.startTurn();
    for (const effects of background.effects) this.publishBackground(id, effects);
    return recorded;
  }
  private recordWithin(id: string, operation: () => StoredEvent[]): StoredEvent[] {
    try {
      return this.store.transaction(operation);
    } finally {
      this.backgroundOutbox.delete(id);
    }
  }
  private stoppingBackgroundTasks(
    id: string,
    events: ConversationEvent[],
  ): { events: ConversationEvent[]; session: AgentSession | null } | null {
    const stopped = events.find(
      (event) => event.type === "stopped" && event.payload.reason !== "restarted",
    );
    const c = this.store.get(id);
    if (this.closing || stopped?.type !== "stopped" || !c) return null;
    const execution = this.executions.get(id);
    const live = execution !== undefined && !execution.streamEnded;
    if (stopped.payload.reason !== "user" && live) return null;
    const state = this.background.get(id)?.state;
    const running = state ? hasHeldTasks(state) : false;
    const tasks = state ? stoppedTaskCount(state) : 0;
    return {
      events: events.map((event) =>
        event === stopped
          ? {
              ...stopped,
              payload: {
                ...stopped.payload,
                ...(tasks > 0 ? { background_tasks: tasks } : {}),
                tasks_stopped: true as const,
              },
            }
          : event,
      ),
      session: live && running && execution.intent === null ? execution.session : null,
    };
  }
  private backgroundEntry(id: string): BackgroundEntry {
    const existing = this.background.get(id);
    if (existing) return existing;
    const entry: BackgroundEntry = {
      state: emptyBackgroundTasks(this.options.clock.now()),
      cancelTimer: null,
      wait: this.store.backgroundWait(id),
      record: { tasks: [] },
      stoppedCommands: [],
    };
    this.background.set(id, entry);
    return entry;
  }
  private planBackground(id: string, input: BackgroundTaskInput): BackgroundPlan {
    const entry = this.backgroundEntry(id);
    const state = nextBackgroundTasks(entry.state, input, this.options.clock.now());
    const previous = this.store.get(id)?.backgroundTasks;
    const current = backgroundTaskCount(state);
    const wait = backgroundWait(state);
    const record = backgroundTasksRecord(state);
    return {
      entry,
      state,
      count: previous === undefined || previous === current ? null : { previous, current },
      wait: backgroundWaitChanged(entry.wait, wait) ? { value: wait } : null,
      record:
        input.kind === "tasks" || backgroundRecordChanged(entry.record, record) ? record : null,
    };
  }
  private commitBackground(id: string, plan: BackgroundPlan): BackgroundEffects {
    if (plan.count) this.store.setBackgroundTasks(id, plan.count.current);
    if (plan.wait) this.store.setBackgroundWait(id, plan.wait.value);
    const stored = plan.record
      ? this.store.append(
          id,
          { type: "background_tasks", payload: plan.record },
          this.options.clock.now(),
        )
      : null;
    plan.entry.state = plan.state;
    if (plan.wait) plan.entry.wait = plan.wait.value;
    if (plan.record) plan.entry.record = plan.record;
    return { count: plan.count, wait: plan.wait !== null, events: stored ? [stored] : [] };
  }
  private applyBackgroundTasks(id: string, input: BackgroundTaskInput): void {
    this.backgroundOutbox.get(id)?.push(this.commitBackground(id, this.planBackground(id, input)));
  }
  private publishBackground(id: string, effects: BackgroundEffects): void {
    for (const event of effects.events) this.signal({ type: "event", conversationId: id, event });
    this.announceBackground(id, effects);
    this.scheduleBackgroundTimer(id);
  }
  private announceBackground(id: string, effects: BackgroundEffects): void {
    if (effects.count)
      this.signal({ type: "backgroundTasksChanged", conversationId: id, ...effects.count });
    const parts: ConversationPart[] = [];
    if (effects.count) parts.push("background_tasks");
    if (effects.wait) parts.push("background_wait");
    if (parts.length > 0) this.partsChanged(id, parts);
  }
  private scheduleBackgroundTimer(id: string): void {
    const entry = this.background.get(id);
    if (!entry) return;
    entry.cancelTimer?.();
    entry.cancelTimer = null;
    const deadline = backgroundTasksDeadline(entry.state);
    if (this.closing || deadline === null) return;
    entry.cancelTimer = this.options.clock.setTimeout(
      () => this.expireBackgroundTasks(id),
      Math.max(0, deadline - this.options.clock.now()),
    );
  }
  private updateBackgroundTasks(id: string, input: BackgroundTaskInput): void {
    if (this.closing || !this.store.get(id)) return;
    const plan = this.planBackground(id, input);
    const effects =
      plan.count || plan.wait || plan.record
        ? this.store.transaction(() => this.commitBackground(id, this.planBackground(id, input)))
        : this.commitBackground(id, plan);
    this.publishBackground(id, effects);
  }
  private async expireBackgroundTasks(id: string): Promise<void> {
    try {
      await this.retryWhileWorktreeBusy(async () => {
        if (this.closing) return;
        await this.retryConversationWrite(() =>
          this.updateBackgroundTasks(id, { kind: "elapsed" }),
        );
      });
    } catch (error) {
      this.log(id, "バックグラウンドのタスクの数を更新できませんでした。", error);
    }
  }
  private startBackgroundTurn(id: string, instructed: boolean): void {
    const entry = this.backgroundEntry(id);
    entry.state = nextBackgroundTasks(
      entry.state,
      { kind: "turn_started", instructed },
      this.options.clock.now(),
    );
    this.scheduleBackgroundTimer(id);
  }
  agentSwitchBusy(id: string): boolean {
    const execution = this.executions.get(id);
    const held = this.background.get(id)?.state;
    return Boolean(
      (execution &&
        !execution.streamEnded &&
        (execution.turnActive ||
          execution.sdkTurnSeq !== undefined ||
          execution.question ||
          execution.permission ||
          execution.session.hasActiveWork?.())) ||
      (held && hasHeldTasks(held)),
    );
  }
  turnRunning(id: string): boolean {
    return this.background.get(id)?.state.turnActive ?? false;
  }
  markBackgroundTaskStopped(id: string, taskId: string): void {
    this.applyBackgroundTasks(id, { kind: "task_stopped", taskId });
  }
  recordClosedBackgroundCommands(id: string): void {
    if (this.closing) return;
    const entry = this.background.get(id);
    const held = entry?.state.held.filter((task) => task.taskType === "local_bash") ?? [];
    const taskIds = [
      ...new Set([...held.map((task) => task.taskId), ...(entry?.stoppedCommands ?? [])]),
    ];
    if (!taskIds.length) return;
    try {
      this.record(id, commandEndedEvents(taskIds.map((taskId) => ({ taskId, status: "stopped" }))));
    } catch (error) {
      this.log(id, "バックグラウンドのコマンドの終わりを記録できませんでした。", error);
    }
  }
  forgetBackgroundTasks(id: string): void {
    if (this.executions.has(id)) return;
    this.recordClosedBackgroundCommands(id);
    this.background.get(id)?.cancelTimer?.();
    this.background.delete(id);
    if (this.closing) return;
    const c = this.store.get(id);
    if (!c || (!c.backgroundTasks && this.store.backgroundWait(id) === null)) return;
    try {
      const effects = this.store.transaction((): BackgroundEffects => {
        const previous = this.store.get(id)?.backgroundTasks ?? 0;
        const wait = this.store.backgroundWait(id) !== null;
        if (previous) this.store.setBackgroundTasks(id, 0);
        if (wait) this.store.setBackgroundWait(id, null);
        return { count: previous ? { previous, current: 0 } : null, wait, events: [] };
      });
      this.announceBackground(id, effects);
    } catch (error) {
      this.log(id, "バックグラウンドのタスクの数を戻せませんでした。", error);
    }
  }
  registerWorktreeRestorer(restorer: (id: string) => Promise<void>): void {
    this.worktreeRestorer = restorer;
  }
  async restoreWorktree(id: string): Promise<void> {
    try {
      await this.worktreeRestorer?.(id);
    } catch (error) {
      this.log(id, "worktree を作り直せませんでした。", error);
    }
  }
  partsChanged(id: string, parts: ConversationPart[]): void {
    this.signal({ type: "parts", conversationId: id, parts });
  }
  saveDoneWork(id: string): void {
    try {
      this.store.saveDoneWork(id);
    } catch (error) {
      this.log(id, "完了のカードの作業にかかった時間を保存できませんでした。", error);
    }
  }
  conversationCompleted(id: string): void {
    this.saveDoneWork(id);
    for (const thread of this.store.list()) {
      if (thread.kind !== "thread" || thread.parentConversationId !== id) continue;
      if (!activeStates.includes(thread.runState)) continue;
      void this.stop(thread.id).catch((error: unknown) =>
        this.log(thread.id, "スレッドの AI を止められませんでした。", error),
      );
    }
    this.signal({ type: "conversationCompleted", conversationId: id });
  }
  sendApplicationMessage(
    id: string,
    input: {
      text: string;
      origin: "merge_conflict" | "child_merged" | "command_stopped" | "pr_merge";
    },
  ): Promise<Result<SendResult, DeliveryError>> {
    return sendUnlocked.call(this, id, { text: input.text, images: [], origin: input.origin });
  }
  async notifyChildMerged(input: {
    targetId: string;
    title: string;
    closedIssues: readonly number[];
  }): Promise<void> {
    const deps = this.options.childMerge;
    if (!deps) return;
    const sourceId = deps.source(input.targetId);
    if (!sourceId) return;
    const source = this.store.get(sourceId);
    const target = this.store.get(input.targetId);
    if (!source || !target || source.projectId !== target.projectId) return;
    if (source.ended) return;
    const stage = deps.decidedStage(sourceId);
    if (
      stage === "done" ||
      stage === "design_completed" ||
      stage === "withdrawn" ||
      stage === "pending"
    )
      return;
    if (
      source.runState === "waiting_answer" ||
      source.runState === "waiting_permission" ||
      source.runState === "stopped" ||
      source.runState === "failed" ||
      source.runState === "usage_limited"
    )
      return;
    if (source.runState === "idle" && deps.pendingQuestion(sourceId)) return;
    const text = childMergedText(input.title, input.closedIssues);
    const aliveBackground =
      this.store.backgroundWait(sourceId)?.tasks.some((task) => task.alive) ?? false;
    if (source.runState === "working" || (source.runState === "idle" && aliveBackground)) {
      this.store.transaction(() => {
        const current = this.store.get(sourceId);
        if (!current || current.ended) return;
        const last = this.store.queue(sourceId).at(-1)?.position ?? 0;
        this.store.enqueue({
          id: this.options.id(),
          conversationId: sourceId,
          text,
          images: [],
          position: last + 1,
          clientId: null,
          createdAt: this.options.clock.now(),
          origin: "child_merged",
        });
      });
      return;
    }
    const sent = await this.send(sourceId, { text, images: [], origin: "child_merged" });
    if (sent.isErr())
      this.log(sourceId, "元の会話への知らせを送れませんでした。", sent.error.message);
  }
  deliverQueue = deliverQueue.bind(this);
  start = start.bind(this);
  send = send.bind(this);
  switchAgent = switchAgent.bind(this);
  renameTitle = renameTitle.bind(this);
  activeTurnSeq(id: string): number | undefined {
    const execution = this.executions.get(id);
    return execution?.turnActive ? execution.startSeq : execution?.sdkTurnSeq;
  }
  private execution(
    c: Conversation,
    worktreeId: string | null,
    rebuild?: NonNullable<OpenParams["resumeAt"]> | null,
  ): Execution {
    const opened = this.executions.get(c.id);
    if (opened) return opened;
    const resumeAt = rebuild === undefined ? this.store.pendingRebuild(c.id) : rebuild;
    let execution: Execution | undefined;
    let settings: ReturnType<RunOptions["build"]>;
    let session: AgentSession;
    const reminders = new TimelineReminders();
    const reports = new TimelineReports(c.id, c.agent, c.lastSeq, {
      store: this.store,
      agent: this.options.agent,
      clock: this.options.clock,
      changed: (id) => this.partsChanged(id, ["timeline"]),
      failed: (id, reason) =>
        this.log(id, `タイムラインの定期レポートを生成できませんでした (${reason})。`),
      gate: this.options.updateGate,
    });
    try {
      settings = this.runOptions.build(c);
      session = this.options.agent.open({
        sessionId: c.sessionId ?? this.options.uuid(),
        resume: c.sessionId !== null,
        ...(c.codexImportTools && { codexImportTools: true }),
        ...(resumeAt ? { resumeAt } : {}),
        ...settings,
        context: { conversationId: c.id, projectId: c.projectId },
        ...(this.options.agent.supportsTimelineReminders?.(c.agent) && {
          timeline: {
            requestStarted: () => reminders.requestStarted(),
            toolFinished: (tool) => {
              if (
                !execution ||
                this.executions.get(c.id) !== execution ||
                this.closing ||
                execution.intent !== null ||
                execution.streamEnded
              )
                return;
              const state = this.store.get(c.id)?.runState;
              const automaticTurn = execution.sdkTurnSeq !== undefined;
              const active =
                state === "working"
                  ? execution.turnActive || automaticTurn
                  : state === "idle" && automaticTurn;
              return reminders.toolFinished(tool, active, () => {
                try {
                  const journal = this.store.readTimelineSnapshot((reader) =>
                    reader.timelinePlan(c.id),
                  );
                  return replayTimeline({ journal }).trees.length > 0;
                } catch {
                  return false;
                }
              });
            },
          },
        }),
        onQuestion: (request) => this.question(c.id, execution, request),
        onPermission: (request) => this.askPermission(c.id, execution, request),
      });
    } catch (error) {
      reports.close();
      throw error;
    }
    const close = session.close.bind(session);
    session.close = () => {
      reports.close();
      close();
    };
    execution = {
      reports,
      reminders,
      cwd: c.cwd,
      agent: settings.agent,
      apiProvider: settings.apiProvider,
      model: settings.model,
      permissionMode: settings.permissionMode,
      worktreeId,
      session,
      consuming: Promise.resolve(),
      ended: Promise.resolve(),
      end: () => {},
      intent: null,
      rate: null,
      assistantError: null,
      startSeq: 0,
      inputOrigin: "developer",
      responseStarted: false,
      reopening: null,
      streamEnded: false,
      turnActive: false,
      turnWaiters: [],
      subagentStarts: new Map(),
      taskTypes: new Map(),
      startedPrompts: new Set(),
      promptWaiters: [],
      awaitingRebuildResult: resumeAt !== null,
      awaitingPromptStart: false,
      firstPromptAfterResume: c.sessionId !== null && settings.agent === "claude",
      initialized: false,
    };
    this.executions.set(c.id, execution);
    return execution;
  }
  async deliver(
    id: string,
    input: SendInput,
    acceptance?: InputAcceptance,
    options: DeliveryOptions = {},
  ): Promise<Result<SendResult, OperationError>> {
    const leave = this.enterPendingWork();
    try {
      const c = options.newConversation ?? this.store.get(id);
      if (!c) throw new Error("会話がありません。");
      if (options.projectRun) {
        if (options.projectRun.projectId !== c.projectId)
          throw new Error("プロジェクトが一致しません。");
        return await this.deliverWithProjectRun(id, input, acceptance, options);
      }
      const reservation = this.store.reserveProjectRun(c.projectId);
      let releaseAfterDelivery = false;
      try {
        const result = await this.deliverWithProjectRun(id, input, acceptance, options);
        if (options.afterAcceptance && result.isOk()) {
          releaseAfterDelivery = true;
          void this.waitForAcceptedDelivery(id)
            .finally(() => reservation.release())
            .catch((error: unknown) => this.log(id, "作業の予約を解除できませんでした。", error));
        }
        return result;
      } finally {
        if (!releaseAfterDelivery) reservation.release();
      }
    } finally {
      leave();
    }
  }
  readDeliveryInput(
    id: string,
    input: SendInput,
    options: Pick<
      DeliveryOptions,
      | "afterAcceptance"
      | "includeQueued"
      | "omitMissingImages"
      | "prefix"
      | "suffix"
      | "newConversation"
    > = {},
  ) {
    const includeQueued = options.includeQueued ?? !options.afterAcceptance;
    const allQueued = includeQueued ? this.store.queue(id) : [];
    const queued = allQueued.filter((entry) => !isSeparateQueuedInstruction(entry));
    const separate = allQueued.filter(isSeparateQueuedInstruction);
    const inputs = [...queued, input];
    const text = inputs
      .map((entry) => entry.text)
      .filter((part) => part.length > 0)
      .join("\n\n");
    const imageIds = inputs.flatMap((entry) => entry.images);
    if (!text.length && !imageIds.length && !separate.length)
      return err<never, OperationError>({
        code: "invalid_input",
        message: "入力を確認してください。",
      });
    const images: LoadedImage[] = [];
    let missingImages = 0;
    const conversation = this.store.get(id) ?? options.newConversation;
    const parentId = conversation?.kind === "thread" ? conversation.parentConversationId : null;
    const readImage = (imageId: string) => {
      const own = this.options.images.read(id, imageId);
      if (own.isOk() || own.error.code === "internal" || !parentId) return own;
      return this.options.images.read(parentId, imageId);
    };
    for (const imageId of imageIds) {
      const image = readImage(imageId);
      if (image.isErr()) {
        if (!options.omitMissingImages || image.error.code !== "invalid_input")
          return err<never, OperationError>(image.error);
        missingImages += 1;
      } else images.push(image.value);
    }
    if (!text.length && !images.length && !separate.length)
      return err<never, OperationError>({
        code: "invalid_input",
        message:
          "画像が見つからないため、指示を届けられませんでした。画像を添付し直して、もう一度送ってください。",
      });
    const message = [options.prefix, text, options.suffix].filter(Boolean).join("\n\n");
    return ok({
      includeQueued,
      queued,
      separate,
      allQueued,
      inputs,
      text: message,
      images,
      missingImages,
    });
  }
  private async deliverWithProjectRun(
    id: string,
    input: SendInput,
    acceptance: InputAcceptance | undefined,
    options: DeliveryOptions,
  ): Promise<Result<SendResult, OperationError>> {
    const { newConversation } = options;
    const prepare = () => this.readDeliveryInput(id, input, options);
    const check = () => {
      const gated = this.updateGateConflict();
      if (gated) return gated;
      const refused = acceptance?.check?.();
      if (refused) return refused;
      const conversation = options.checkStage && this.store.get(id);
      return conversation
        ? this.runOptions.checkStart(conversation, options.checkStage === "owner")
        : null;
    };
    const preflight = check();
    if (preflight) return err(preflight);
    if (!newConversation && this.store.get(id)?.removedWorktreeId) await this.restoreWorktree(id);
    const initial = prepare();
    if (initial.isErr()) return err(initial.error);
    const active = this.executions.get(id);
    const previousIntent = active?.intent ?? null;
    const interruptBeforeAcceptance = options.interrupt && !options.afterAcceptance;
    const interruptsSdkTurn =
      interruptBeforeAcceptance &&
      active !== undefined &&
      !active.turnActive &&
      !active.streamEnded &&
      active.sdkTurnSeq !== undefined;
    const interruptedStart =
      interruptBeforeAcceptance && active && (!turnHasEnded(active) || interruptsSdkTurn)
        ? active.startSeq
        : null;
    let retiredThroughSeq: number | undefined;
    let stoppedTasks: number | null = null;
    const finishInterrupted = async (message: string): Promise<void> => {
      if (interruptedStart !== null && active)
        await this.recordInterruptedStop(id, active, interruptedStart, message, {
          retiredThroughSeq,
          stoppedTasks,
        });
    };
    const reject = async (error: OperationError): Promise<Result<never, OperationError>> => {
      await finishInterrupted(error.message);
      return err(error);
    };
    if (interruptBeforeAcceptance && active && !active.streamEnded) {
      const held = this.background.get(id)?.state;
      const tasksBefore = held ? stoppedTaskCount(held) : 0;
      try {
        await Promise.race([this.interrupt(id, "interrupt"), active.consuming]);
        stoppedTasks = tasksBefore;
      } catch (error) {
        if (interruptsSdkTurn) {
          if (this.executions.get(id) === active) active.intent = previousIntent;
          throw error;
        }
        const message = error instanceof Error ? error.message : "AI を停止できませんでした。";
        if (
          !turnHasEnded(active) &&
          active.startSeq === interruptedStart &&
          this.executions.get(id) === active
        ) {
          active.intent = previousIntent;
          active.refusedInterrupt = { startSeq: interruptedStart, message };
        }
        await finishInterrupted(message);
        throw error;
      }
      const refusal = check();
      if (refusal) return reject(refusal);
    }
    const withDeliveryWorkspace = <T>(operation: (worktreeId: string | null) => T) => {
      const workspace = acceptance?.workspace;
      if (!workspace) return this.store.withWorkspace(id, operation);
      return this.store.withWorktreeReservation((reservation) => {
        reservation.acquire([workspace.id]);
        return operation(this.store.get(id)?.worktreeId ?? null);
      });
    };
    const attemptDelivery = () =>
      withDeliveryWorkspace((worktreeId): Result<SendResult, OperationError> | Execution | null => {
        let refusal = check();
        if (refusal) return err(refusal);
        if (this.closing) return err(conflict());
        const c = this.store.get(id) ?? newConversation;
        if (!c) throw new Error("会話がありません。");
        const opened = this.executions.get(id);
        const resuming =
          c.runState === "stopped" || c.runState === "failed" || c.runState === "usage_limited";
        const settings =
          opened && resuming && turnHasEnded(opened) ? this.runOptions.projectSettings(c) : null;
        if (
          opened &&
          (opened.streamEnded ||
            (settings !== null &&
              (opened.model !== settings.model ||
                opened.permissionMode !== settings.permissionMode)) ||
            opened.cwd !== (acceptance?.workspace?.path ?? c.cwd) ||
            opened.worktreeId !== (acceptance?.workspace?.id ?? worktreeId))
        )
          return opened;
        const prepared = prepare();
        if (prepared.isErr()) return err(prepared.error);
        const { includeQueued, queued, separate, allQueued, inputs, text, images, missingImages } =
          prepared.value;
        const separateEvents: ConversationEvent[] = [];
        let eventText = text;
        let eventOrigin = input.origin;
        let promptText = text;
        if (separate.length) {
          if (!text.length && images.length === 0) {
            const first = separate[0]!;
            eventText = first.text;
            eventOrigin = first.origin;
            for (const row of separate.slice(1)) separateEvents.push(separateQueuedEvent(row));
            promptText = separate.map((row) => row.text).join("\n\n");
          } else {
            for (const row of separate) separateEvents.push(separateQueuedEvent(row));
            promptText = [text, ...separate.map((row) => row.text)].filter(Boolean).join("\n\n");
          }
        }
        const prompt = agentPrompt(this, c, promptText, false, null);
        if (prompt.isErr()) return err(prompt.error);
        const hasStructuredComments = inputs.some((entry) => entry.timelineComments !== undefined);
        const legacyTexts = legacyDeliveryTexts(inputs);
        const receipts = queueReceipts(queued);
        const retract = this.retractRecord(c, opened, options.retractable && queued.length === 0);
        const deferred = options.afterAcceptance
          ? deferredInstruction({
              id: this.options.id(),
              conversationId: id,
              createdAt: this.options.clock.now(),
              input,
              queue: queued,
              prefix: options.prefix,
              stockIds: options.acceptedStockIds,
              original: options.acceptedOriginal,
            })
          : undefined;
        const firstSeparate =
          separate.length && !text.length && images.length === 0 ? separate[0] : undefined;
        const schedulePayload =
          input.origin === "schedule"
            ? input.deliveryContext?.schedule
            : firstSeparate?.origin === "schedule"
              ? firstSeparate.deliveryContext?.schedule
              : undefined;
        const event: ConversationEvent = {
          type: "user_message",
          payload: {
            text: eventText,
            images: images.map(({ path, mediaType }) => ({ path, media_type: mediaType })),
            origin: eventOrigin,
            ...(schedulePayload ? { schedule: schedulePayload } : {}),
            ...(hasStructuredComments
              ? {
                  timeline_comments: inputs.flatMap((entry) => entry.timelineComments ?? []),
                  ...(legacyTexts.length ? { timeline_legacy_texts: legacyTexts } : {}),
                }
              : {}),
            client_ids: [
              ...receipts.map(({ clientId }) => clientId),
              ...(input.clientId ? [input.clientId] : []),
            ],
            queued_ids: [
              ...new Set([
                ...deliveryQueueIds(queued),
                ...receipts.map(({ queuedId }) => queuedId),
                ...(deferred ? [deferred.id] : []),
                ...separate.map((row) => row.id),
              ]),
            ],
            client_receipts: [
              ...receipts.map(({ clientId, queuedId, createdAt }) => ({
                client_id: clientId,
                result: "queued" as const,
                queued_id: queuedId,
                received_at: createdAt,
              })),
              ...(input.clientId
                ? [
                    {
                      client_id: input.clientId,
                      ...(deferred
                        ? {
                            result: "queued" as const,
                            queued_id: deferred.id,
                            received_at: deferred.createdAt,
                          }
                        : { result: "delivered" as const, received_at: this.options.clock.now() }),
                    },
                  ]
                : []),
            ],
            ...(retract && !deferred ? { retract } : {}),
          },
        };
        let execution: Execution | undefined;
        let openingError: { cause: unknown } | undefined;
        let resumeReopen: { stage: string | null; stageChangedAt: number | null } | null = null;
        let records: StoredEvent[];
        try {
          records = this.record(
            id,
            [
              ...(acceptance?.events ?? []),
              ...(deferred ? [] : [event]),
              ...(deferred ? [] : separateEvents),
            ],
            () => {
              if (newConversation) createConversation(this.store, newConversation);
              acceptance?.before?.();
              if (options.reopensAfterAcceptance) {
                const before = this.store.get(id);
                resumeReopen = before?.ended
                  ? { stage: before.stage, stageChangedAt: before.stageChangedAt }
                  : null;
              }
              try {
                execution =
                  newConversation || acceptance?.workspace
                    ? this.store.withWorkspace(id, (actualId) =>
                        this.execution(this.store.get(id) ?? c, actualId),
                      )
                    : this.execution(c, worktreeId);
              } catch (error) {
                openingError = { cause: error };
                throw error;
              }
              if (deferred) {
                this.store.stageAccepted(deferred);
                if (queued.length) this.store.dequeue(id);
              } else {
                const seq =
                  (this.store.get(id)?.lastSeq ?? 0) + (acceptance?.events.length ?? 0) + 1;
                if (includeQueued) {
                  this.store.dequeue(id, seq);
                  for (const row of separate) this.store.dequeueOne(id, row.id);
                }
                this.store.recordStockDelivery(id, queuedStockIds(input), seq);
                input.acceptedHook?.({ seq });
              }
            },
            () =>
              withDeliveryWorkspace((actualWorktreeId) => {
                const current = this.store.get(id);
                refusal = check();
                if (refusal !== null || this.closing) return false;
                if (newConversation) {
                  if (current) refusal = conflict();
                  return current === null;
                }
                return (
                  current?.cwd === c.cwd &&
                  actualWorktreeId === worktreeId &&
                  (!includeQueued ||
                    JSON.stringify(this.store.queue(id)) === JSON.stringify(allQueued))
                );
              }),
            () => {
              const rejected = acceptance?.checkBeforeCommit?.();
              if (rejected) throw new InputRefused(rejected);
            },
          );
        } catch (error) {
          if (!opened && execution) {
            this.executions.delete(id);
            try {
              execution.session.close();
            } catch (closeError) {
              this.log(id, "未受理の実行を閉じられませんでした。", closeError);
            }
          }
          if (error instanceof InputRefused) return err(error.refusal);
          if (openingError && !newConversation && options.recordOpeningFailure !== false)
            this.record(id, [
              {
                type: "stopped",
                payload: {
                  reason: "error",
                  detail:
                    openingError.cause instanceof Error
                      ? openingError.cause.message
                      : "AI の実行に失敗しました。",
                  ...tasksBeforeStop(stoppedTasks),
                },
              },
            ]);
          throw error;
        }
        if (refusal) return err(refusal);
        if (!execution) return null;
        if (!opened) execution.consuming = this.consume(id, execution);
        const deliver = (activeExecution: Execution, record: StoredEvent) => {
          this.timers.cancel(id);
          activeExecution.rate = null;
          activeExecution.assistantError = null;
          activeExecution.intent = null;
          delete activeExecution.refusedInterrupt;
          activeExecution.startSeq = record.seq;
          activeExecution.turnActive = true;
          this.startBackgroundTurn(id, true);
          activeExecution.acceptedInputId = deferred?.id;
          activeExecution.inputOrigin = input.origin;
          activeExecution.responseStarted = false;
          activeExecution.reopening = resumeReopen
            ? {
                ...resumeReopen,
                until:
                  record.createdAt +
                  (options.reopensAfterAcceptance === "stock"
                    ? RUNNER_IPC_TIMEOUT_MS + STOCK_SEND_SETTLEMENT_TIMEOUT_MS
                    : reopenWaitMs),
              }
            : null;
          activeExecution.ended = new Promise((resolve) => {
            activeExecution.end = resolve;
          });
          activeExecution.awaitingPromptStart = activeExecution.firstPromptAfterResume;
          activeExecution.firstPromptAfterResume = false;
          this.wakeTurnWaiters(activeExecution);
          activeExecution.session.send({
            ...prompt.value,
            images: images.map(({ data, mediaType }) => ({ data, mediaType })),
            uuid: retract && !deferred ? retract.sdk_uuid : this.options.uuid(),
            ...(c.previousImportCwd && {
              additionalContext: `作業ディレクトリが ${JSON.stringify(c.previousImportCwd)} から ${JSON.stringify(activeExecution.cwd)} に変わりました。今後は新しい作業ディレクトリで作業を続けてください。`,
            }),
          });
          if (missingImages)
            this.options.notice(
              id,
              `画像 ${missingImages} 件が見つからないため、外して届けました`,
              "info",
            );
        };
        if (deferred) {
          this.deliverAccepted(
            id,
            execution,
            deferred,
            Boolean(opened && options.interrupt),
            event,
            deliver,
          );
          if (queued.length) this.partsChanged(id, ["queue"]);
          return ok({ result: "queued", queuedId: deferred.id });
        }
        if (queued.length)
          this.partsChanged(
            id,
            queued.some((entry) => queuedStockIds(entry).length) ? ["queue", "stock"] : ["queue"],
          );
        const record = records[acceptance?.events.length ?? 0];
        if (!record) throw new Error("指示を記録できません。");
        deliver(execution, record);
        return ok({ result: "delivered", seq: record.seq });
      });
    for (;;) {
      let result: ReturnType<typeof attemptDelivery>;
      try {
        result = attemptDelivery();
      } catch (error) {
        await finishInterrupted(
          error instanceof Error ? error.message : "指示を届けられませんでした。",
        );
        throw error;
      }
      if (result === null) continue;
      if (!("session" in result)) return result.isErr() ? reject(result.error) : result;
      try {
        result.session.close();
      } catch (error) {
        if (!result.streamEnded) throw error;
        this.log(id, "終了した実行を閉じられませんでした。", error);
      }
      await result.consuming;
      if (this.executions.get(id) === result) {
        const refusal = check();
        if (refusal) return reject(refusal);
        if (result === active && result.startSeq === interruptedStart)
          retiredThroughSeq = this.store.get(id)?.lastSeq;
        this.executions.delete(id);
        this.forgetBackgroundTasks(id);
      }
    }
  }
  private retractRecord(
    c: Conversation,
    opened: Execution | undefined,
    eligible: boolean | undefined,
  ) {
    const sdkTurn =
      opened !== undefined &&
      !opened.turnActive &&
      !opened.streamEnded &&
      opened.sdkTurnSeq !== undefined;
    const held = this.background.get(c.id)?.state;
    if (!eligible || sdkTurn || c.backgroundTasks > 0 || (held && hasHeldTasks(held)))
      return undefined;
    const first = c.sessionId === null;
    const resumeAt = first ? null : this.store.resumePoint(c.id);
    if (!first && resumeAt === null) return undefined;
    return {
      sdk_uuid: this.options.uuid(),
      resume_at: resumeAt,
      first,
      before: { run_state: c.runState, stop_reason: c.stopReason, resets_at: c.resetsAt },
    };
  }
  waitPromptStarted(execution: Execution, uuid: string): Promise<void> {
    if (execution.startedPrompts.has(uuid) || execution.streamEnded) return Promise.resolve();
    return new Promise((resolve) => {
      execution.promptWaiters.push(() => {
        if (execution.startedPrompts.has(uuid) || execution.streamEnded) resolve();
        else void this.waitPromptStarted(execution, uuid).then(resolve);
      });
    });
  }
  private wakePromptWaiters(execution: Execution): void {
    for (const waiter of execution.promptWaiters.splice(0)) waiter();
  }
  async closeExecution(id: string, execution: Execution): Promise<void> {
    execution.session.close();
    await execution.consuming;
    if (this.executions.get(id) !== execution) return;
    this.executions.delete(id);
    this.forgetBackgroundTasks(id);
  }
  openExecution(c: Conversation, rebuild: NonNullable<OpenParams["resumeAt"]> | null) {
    const execution = this.store.withWorkspace(c.id, (worktreeId) =>
      this.execution(c, worktreeId, rebuild),
    );
    execution.consuming = this.consume(c.id, execution);
    return execution;
  }
  private async recordInterruptedStop(
    id: string,
    execution: Execution,
    startSeq: number,
    message: string,
    {
      retiredThroughSeq,
      stoppedTasks,
    }: { retiredThroughSeq?: number; stoppedTasks: number | null },
  ): Promise<void> {
    if (!turnHasEnded(execution)) return;
    const tasks =
      stoppedTasks === null
        ? {}
        : {
            ...tasksBeforeStop(stoppedTasks),
            tasks_stopped: true as const,
          };
    try {
      await this.retryConversationWrite(() =>
        this.record(
          id,
          [{ type: "stopped", payload: { reason: "error", detail: message, ...tasks } }],
          undefined,
          () => {
            const current = this.store.get(id);
            const running = this.executions.get(id);
            return (
              !this.closing &&
              current != null &&
              !current.ended &&
              activeStates.includes(current.runState) &&
              execution.startSeq === startSeq &&
              turnHasEnded(execution) &&
              (running === execution ||
                (running === undefined && current.lastSeq === retiredThroughSeq))
            );
          },
        ),
      );
    } catch (error) {
      this.log(id, "割り込んだ番の停止を記録できませんでした。", error);
    }
  }
  private deliverAccepted(
    id: string,
    execution: Execution,
    instruction: AcceptedInstruction,
    interrupt: boolean,
    event: ConversationEvent,
    deliver: (execution: Execution, record: StoredEvent) => void,
  ) {
    const { id: instructionId } = instruction;
    let active = execution;
    this.trackAcceptedDelivery(id, instructionId, async () => {
      let stoppedTasks = 0;
      try {
        if (interrupt) {
          stoppedTasks = this.store.get(id)?.backgroundTasks ?? 0;
          await Promise.race([this.interrupt(id, "interrupt"), execution.consuming]);
          if (execution.turnActive) throw new Error("元の番の終了を確認できませんでした。");
          execution.session.close();
          await execution.consuming;
          this.executions.delete(id);
          this.forgetBackgroundTasks(id);
        } else if (execution.streamEnded) {
          throw new Error("AI との接続が切れました。");
        }
        this.store.withWorkspace(id, (worktreeId) => {
          const conversation = this.store.get(id);
          if (
            worktreeId !== execution.worktreeId ||
            conversation?.cwd !== execution.cwd ||
            conversation.ended
          )
            throw new ConversationWorkspaceChanged();
          if (interrupt) {
            active = this.execution(conversation, worktreeId);
            active.consuming = this.consume(id, active);
          }
          const records = this.record(id, [event], () => {
            if (!this.store.removeAccepted(instructionId, (this.store.get(id)?.lastSeq ?? 0) + 1))
              throw new Error("受理済みの指示がありません。");
          });
          if (queuedStockIds(instruction).length) this.partsChanged(id, ["stock"]);
          const record = records.at(-1);
          if (!record) throw new Error("指示を記録できません。");
          deliver(active, record);
        });
      } catch (error) {
        await this.failAcceptedDelivery(
          id,
          active,
          instructionId,
          "差し戻しの指摘を AI に届けられませんでした。会話を開いて、もう一度指示してください。",
          error,
          stoppedTasks,
        );
      }
    });
  }
  private trackAcceptedDelivery(id: string, instructionId: string, action: () => Promise<void>) {
    const job = Promise.resolve()
      .then(action)
      .catch((error: unknown) => this.log(id, "差し戻しの失敗を記録できませんでした。", error))
      .finally(() => {
        if (this.acceptedDeliveries.get(id)?.job === job) this.acceptedDeliveries.delete(id);
      });
    this.acceptedDeliveries.set(id, { instructionId, job });
  }
  private async waitForAcceptedDelivery(id: string): Promise<void> {
    let delivery = this.acceptedDeliveries.get(id);
    while (delivery) {
      await delivery.job;
      delivery = this.acceptedDeliveries.get(id);
    }
  }
  drainAcceptedDeliveries(): Promise<unknown> {
    return Promise.all(
      [...this.acceptedDeliveries.keys()].map((id) => this.waitForAcceptedDelivery(id)),
    );
  }
  private async failAcceptedDelivery(
    id: string,
    execution: Execution,
    instructionId: string,
    message: string,
    error: unknown,
    stoppedTasks = 0,
  ) {
    if (this.executions.get(id) === execution) {
      execution.turnActive = false;
      this.executions.delete(id);
      execution.end();
      try {
        execution.session.close();
      } catch (closeError) {
        this.log(id, "実行を閉じられませんでした。", closeError);
      }
    }
    const stopped = {
      type: "stopped" as const,
      payload: {
        reason: "error" as const,
        detail: message,
        ...tasksBeforeStop(stoppedTasks),
      },
    };
    const restored = await this.retryConversationWrite(() => {
      const current = this.store.get(id);
      if (this.closing || !current || current.ended || this.executions.has(id)) return null;
      let restored = false;
      this.record(id, current.runState === "failed" ? [] : [stopped], () => {
        restored = this.store.recoverAccepted(instructionId);
      });
      return restored;
    });
    this.forgetBackgroundTasks(id);
    if (restored === null) return;
    if (restored) this.partsChanged(id, ["queue"]);
    this.log(id, message, error);
  }
  private async retryWhileWorktreeBusy(operation: () => Promise<void>): Promise<void> {
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof WorktreeActivityBusy) || this.closing) throw error;
        await new Promise<void>((resolve) => {
          this.options.clock.setTimeout(resolve, 100);
        });
      }
    }
  }
  private async retryConversationWrite<T>(write: () => T): Promise<T> {
    for (;;) {
      try {
        return write();
      } catch (error) {
        if (!(error instanceof ConversationWriteBusy)) throw error;
        await new Promise<void>((resolve) => {
          this.options.clock.setTimeout(resolve, 100);
        });
      }
    }
  }
  private failExecution(id: string, execution: Execution, message: string) {
    if (this.executions.get(id) !== execution) return;
    try {
      execution.session.close();
    } catch (error) {
      this.log(id, "実行を閉じられませんでした。", error);
      return;
    }
    execution.end();
    this.executions.delete(id);
    this.record(id, [{ type: "stopped", payload: { reason: "error", detail: message } }]);
    this.forgetBackgroundTasks(id);
  }
  prepareStop(id: string, intent: "user" | "dependency_withdrawn" = "user") {
    const execution = this.executions.get(id);
    const accepted = this.acceptedDeliveries.get(id)?.instructionId;
    const seq = execution?.startSeq;
    const last = this.store.get(id)?.lastSeq;
    return () =>
      this.stop(
        id,
        () => {
          const current = this.executions.get(id);
          return accepted
            ? current?.acceptedInputId === accepted
            : execution === current &&
                (current ? current.startSeq === seq : this.store.get(id)?.lastSeq === last);
        },
        () => {
          const current = this.executions.get(id);
          if (current)
            this.failExecution(id, current, "AI の番を停止できなかったため実行を閉じました。");
        },
        undefined,
        intent,
      );
  }
  private retireEndedExecution(id: string, execution: Execution): void {
    if (this.executions.get(id) !== execution) return;
    this.executions.delete(id);
    try {
      execution.session.close();
    } catch (error) {
      this.log(id, "終了した実行を閉じられませんでした。", error);
    }
    this.forgetBackgroundTasks(id);
  }

  private async consume(id: string, execution: Execution): Promise<void> {
    let failure: { error: unknown } | undefined;
    try {
      for await (const output of execution.session.output) {
        await this.retryWhileWorktreeBusy(() => this.output(id, execution, output));
        if (output.kind === "turn_end") {
          execution.contextUsage = null;
          execution.assistantError = null;
        }
      }
    } catch (error) {
      failure = { error };
    } finally {
      execution.streamEnded = true;
      execution.reports.close();
      execution.end();
      this.wakeTurnWaiters(execution);
      this.wakePromptWaiters(execution);
    }
    if (this.executions.get(id) !== execution) return;
    const refusedInterrupt = execution.refusedInterrupt;
    if (refusedInterrupt && refusedInterrupt.startSeq === execution.startSeq) {
      delete execution.refusedInterrupt;
      void this.serial(
        id,
        async () => {
          await this.recordInterruptedStop(
            id,
            execution,
            refusedInterrupt.startSeq,
            refusedInterrupt.message,
            { stoppedTasks: null },
          );
          if (execution.agent !== "claude") this.retireEndedExecution(id, execution);
          return ok(undefined);
        },
        undefined,
        { allowedDuringUpdate: true },
      );
      return;
    }
    const instructionId = execution.acceptedInputId;
    if (instructionId && execution.turnActive && execution.intent === null && !this.closing) {
      const prior = this.acceptedDeliveries.get(id)?.job;
      this.trackAcceptedDelivery(id, instructionId, async () => {
        if (prior) await prior;
        if (
          this.executions.get(id) !== execution ||
          execution.acceptedInputId !== instructionId ||
          !execution.turnActive ||
          execution.intent !== null ||
          this.closing
        )
          return;
        const message = "差し戻しの後に AI との接続が切れました。";
        await this.failAcceptedDelivery(id, execution, instructionId, message, failure?.error);
      });
      return;
    }
    if (execution.agent !== "claude") {
      const message = `${agentNames[execution.agent]} の実行は終了しました。`;
      execution.question?.reject(new Error(message));
      delete execution.question;
      execution.permission?.resolve({ behavior: "deny", message });
      delete execution.permission;
    }
    if (!failure) {
      if (execution.agent !== "claude") this.retireEndedExecution(id, execution);
      return;
    }
    const { error } = failure;
    if (!this.closing)
      try {
        this.record(id, [
          {
            type: "stopped",
            payload: {
              reason: "error",
              detail: error instanceof Error ? error.message : "AI の実行に失敗しました。",
            },
          },
        ]);
      } catch (recordError) {
        this.log(id, "AI の停止を記録できませんでした。", recordError);
      }
    this.log(id, "AI の実行に失敗しました。", error);
    this.retireEndedExecution(id, execution);
  }
  private async output(id: string, execution: Execution, output: AgentOutput): Promise<void> {
    if (this.executions.get(id) !== execution) return;
    if (output.kind === "background_tasks") {
      for (const task of output.tasks) execution.taskTypes.set(task.taskId, task.taskType);
      this.updateBackgroundTasks(id, { kind: "tasks", tasks: output.tasks });
      return;
    }
    if (output.kind === "task_activity") {
      this.updateBackgroundTasks(id, {
        kind: "activity",
        taskId: output.taskId,
        parentToolUseId: output.parentToolUseId,
      });
      return;
    }
    if (output.kind === "background_task") {
      if (output.running && (output.toolUseId !== null || output.parentTaskId !== null))
        this.updateBackgroundTasks(id, {
          kind: "task_started",
          taskId: output.taskId,
          toolUseId: output.toolUseId,
          parentTaskId: output.parentTaskId,
        });
      return;
    }
    if ("parentToolUseId" in output && output.parentToolUseId !== null)
      this.updateBackgroundTasks(id, {
        kind: "activity",
        taskId: null,
        parentToolUseId: output.parentToolUseId,
      });
    if (
      (output.kind === "message_start" ||
        output.kind === "assistant_text" ||
        output.kind === "tool_use") &&
      output.parentToolUseId === null &&
      !this.closing &&
      !this.background.get(id)?.state.turnActive
    ) {
      this.startBackgroundTurn(id, false);
      execution.sdkTurnSeq = this.store.get(id)?.lastSeq ?? 0;
      execution.ended = new Promise((resolve) => {
        execution.end = resolve;
      });
      this.wakeTurnWaiters(execution);
    }
    if (
      output.kind === "prompt_started" ||
      output.kind === "message_start" ||
      output.kind === "assistant_text" ||
      output.kind === "tool_use"
    ) {
      execution.awaitingRebuildResult = false;
      execution.awaitingPromptStart = false;
    }
    if (output.kind === "prompt_started") {
      if (output.turnId !== undefined) this.store.recordTurnId(id, output.uuid, output.turnId);
      execution.startedPrompts.add(output.uuid);
      this.wakePromptWaiters(execution);
      return;
    }
    if (output.kind === "init") {
      const sessionSaved = this.store.get(id)?.sessionId !== output.sessionId;
      this.store.transaction(() => this.store.session(id, output.sessionId));
      execution.initialModel = output.model;
      execution.contextUsage = null;
      recordInitStatusLine(this.statusLineDeps, id, output, sessionSaved);
      execution.initialized = true;
      void this.rememberLiveCommands(id, execution).catch((error: unknown) =>
        this.log(id, "スキルの一覧を取れませんでした。", error),
      );
      return;
    }
    if (
      output.kind === "message_start" ||
      output.kind === "text_delta" ||
      output.kind === "output_chars" ||
      output.kind === "message_usage"
    ) {
      if (output.parentToolUseId !== null) return;
      if (output.kind === "message_start" && output.model !== undefined)
        execution.contextUsage = { model: output.model ?? "", tokens: null };
      if (output.kind === "text_delta")
        this.signal({ type: "delta", conversationId: id, text: output.text });
      this.countOutputTokens(id, output);
      return;
    }
    if (
      (output.kind === "assistant_text" || output.kind === "tool_use") &&
      output.parentToolUseId === null
    )
      this.countOutputTokens(id, { kind: "message_closed" });
    if (output.kind === "assistant_error") {
      execution.assistantError = output;
      return;
    }
    if (output.kind === "subagent_message") {
      this.rememberSubagentMessage(execution, output);
      return;
    }
    if (output.kind === "context_usage") {
      execution.contextUsage = { model: output.model, tokens: output.tokens };
      return;
    }
    if (output.kind === "effort") {
      execution.effort = output.level;
      return;
    }
    if (output.kind === "usage_windows") {
      if (execution.agent === "claude" && execution.apiProvider !== "default") return;
      recordUsageWindowsEvent(this.usageWindows, execution.agent, output);
      return;
    }
    if (output.kind === "rate_limit") {
      if (execution.agent === "claude" && execution.apiProvider !== "default") return;
      execution.rate = output;
      if (execution.agent === "claude") {
        recordRateLimit(this.store, output, this.options.clock.now());
        recordRateLimitWindow(this.usageWindows, execution.agent, output);
        this.log(id, JSON.stringify(output.raw));
      } else {
        recordRateLimitWindow(this.usageWindows, execution.agent, output);
      }
      return;
    }
    if (output.kind === "turn_end") {
      const context = execution.contextUsage ?? null;
      const assistantError = execution.assistantError;
      if (this.closing) {
        execution.end();
        return;
      }
      if (execution.awaitingRebuildResult) {
        execution.awaitingRebuildResult = false;
        if (output.subtype === "success") return;
      }
      if (
        execution.awaitingPromptStart &&
        output.subtype === "success" &&
        output.usage.inputTokens === 0 &&
        output.usage.outputTokens === 0 &&
        output.usage.cacheCreationInputTokens === 0 &&
        output.usage.cacheReadInputTokens === 0
      )
        return;
      if (
        execution.retracting !== undefined &&
        execution.turnActive &&
        execution.startSeq === execution.retracting &&
        !responseStarted(this.store.events(id), execution.retracting)
      ) {
        this.updateBackgroundTasks(id, { kind: "turn_ended" });
        execution.turnActive = false;
        delete execution.sdkTurnSeq;
        execution.end();
        return;
      }
      const stop = classifyStop(
        output,
        execution.rate,
        assistantError?.error ?? null,
        execution.intent,
      );
      if (stop.stopped?.reason === "api_error") {
        const message = output.errorDetail || assistantError?.errorDetail || assistantError?.error;
        const status = output.apiErrorStatus == null ? undefined : `HTTP ${output.apiErrorStatus}`;
        const detail = [message, status].filter(Boolean).join("\n");
        if (detail)
          stop.stopped.detail = detail
            .replace(/\b(Bearer\s+)[\w.~/+=*-]+/gi, "$1[REDACTED]")
            .replace(
              /\b((?:x-api-key|api[_-]key|access[_-]token)"?\s*[:=]\s*"?)[^\s",&]+/gi,
              "$1[REDACTED]",
            )
            .replace(/\bsk-[\w*-]+/g, "[REDACTED]");
      }
      const records = this.record(
        id,
        [
          ...this.turnEndEvents(id, execution, output, stop.state === "idle"),
          ...(stop.stopped ? [{ type: "stopped" as const, payload: stop.stopped }] : []),
        ],
        () => {
          this.applyBackgroundTasks(id, { kind: "turn_ended" });
        },
        undefined,
        (recorded) => {
          const end = recorded.find((event) => event.type === "turn_end");
          if (end) {
            if (
              stop.state === "idle" &&
              output.subtype === "success" &&
              !output.localOnly &&
              execution.turnActive &&
              this.store.get(id)?.previousImportCwd
            )
              this.store.clearPreviousImportCwd(id);
          }
        },
      );
      recordTurnStatusLine(this.statusLineDeps, id, {
        end: output,
        context,
        initialModel: execution.initialModel,
        cloud: isCloudApiProvider(execution.apiProvider),
        effort: execution.effort,
      });
      const provider = usageProvider(execution.agent, execution.apiProvider);
      void this.usageQuery.afterTurn(provider, execution.session, (message, error) =>
        this.options.warn?.({ conversationId: id }, message, error),
      );
      this.subagentUsage.turnEnded(id);
      const end = records.find((e) => e.type === "turn_end");
      if (end)
        this.signal({
          type: "turnEnded",
          conversationId: id,
          startSeq: execution.startSeq,
          endSeq: end.seq,
          subtype: output.subtype,
        });
      this.log(id, `番が終わりました: ${output.subtype}; duration_ms=${output.durationMs}`);
      const intent = execution.intent;
      const finishedSeq = execution.startSeq;
      const reopening = execution.reopening;
      execution.turnActive = false;
      delete execution.sdkTurnSeq;
      execution.end();
      if (stop.state === "usage_limited") {
        const stopped = records.find((record) => record.type === "stopped");
        this.scheduleUsageResume(
          id,
          reopening && stopped ? { ...reopening, stopSeq: stopped.seq } : undefined,
        );
      }
      if (
        output.subtype === "success" &&
        !stop.stopped &&
        intent === null &&
        this.store.queue(id).length
      )
        void this.serial(id, async () => {
          const current = this.store.get(id);
          if (
            !this.closing &&
            !this.releases.has(id) &&
            this.executions.get(id) === execution &&
            execution.startSeq === finishedSeq &&
            current?.runState === "idle" &&
            (!current.ended || this.reopenWait(current, reopening) > 0) &&
            this.store.queue(id).length
          ) {
            const result = await this.deliver(
              id,
              { text: "", images: [], origin: "queued" },
              undefined,
              { omitMissingImages: true, checkStage: "accepted" },
            );
            if (result.isErr()) {
              this.log(id, "預かった指示を届けられませんでした。", result.error.message);
              this.options.notice(id, result.error.message, "error");
            }
            return result.map(() => undefined);
          }
          return ok(undefined);
        });
      return;
    }
    if (output.kind === "subagent_started" || output.kind === "subagent_ended") {
      this.recordSubagent(id, execution, output);
      return;
    }
    if (output.kind === "tool_result") {
      const askDeveloperResult = this.store
        .events(id)
        .some(
          (event) =>
            event.type === "tool_use" &&
            event.payload.tool_use_id === output.toolUseId &&
            event.payload.name === "mcp__mantra__ask_developer",
        );
      const events = await toolResultEvents(
        output,
        (image) => (this.store.recorded(id, output.uuid) ? null : this.writeToolImage(id, image)),
        { skipImages: askDeveloperResult },
      );
      const matched = this.subagentStartsForTool(execution, output.toolUseId);
      const completed: { start: SubagentStart; endSeq: number }[] = [];
      this.recordAssistantOutput(id, execution, events, (recorded) => {
        const result = recorded.find((event) => event.type === "tool_result");
        if (!result) return;
        for (const start of matched) {
          this.createSubagentRow(id, execution, start, result.seq);
          completed.push({ start, endSeq: result.seq });
        }
      });
      this.removeSubagentStarts(
        execution,
        completed.map((entry) => entry.start),
      );
      for (const entry of completed)
        this.subagentUsage.ended(id, entry.start.startSeq, entry.endSeq);
      return;
    }
    this.recordAssistantOutput(id, execution, outputEvents(output));
  }
  private turnEndEvents(
    id: string,
    execution: Execution,
    output: Extract<AgentOutput, { kind: "turn_end" }>,
    normalCompletion: boolean,
  ): ConversationEvent[] {
    const revision = this.store.handoffBoundary(id)?.seq ?? 0;
    const inputSeq =
      normalCompletion && revision > 0 && execution.turnActive && execution.startSeq > revision
        ? execution.startSeq
        : undefined;
    return outputEvents(output).map((event) =>
      event.type === "turn_end"
        ? {
            ...event,
            payload: {
              ...event.payload,
              agent: {
                agent: execution.agent,
                apiProvider: execution.apiProvider,
                model: output.model ?? null,
                effort: execution.effort ?? null,
              },
              ...(inputSeq === undefined ? {} : { input_seq: inputSeq }),
            },
          }
        : event,
    );
  }
  private get statusLineDeps() {
    return { store: this.store, changed: (id: string) => this.partsChanged(id, ["status_line"]) };
  }
  private rememberSubagentMessage(
    execution: Execution,
    output: Extract<AgentOutput, { kind: "subagent_message" }>,
  ): void {
    if (output.messageId === null) return;
    for (const starts of execution.subagentStarts.values())
      for (const start of starts)
        if (
          start.toolUseId === output.parentToolUseId ||
          start.agentToolUseId === output.parentToolUseId
        )
          start.messageIds.add(output.messageId);
  }
  private createSubagentRow(
    id: string,
    execution: Execution,
    start: SubagentStart,
    endSeq: number,
  ): void {
    if (execution.agent !== "claude") return;
    const messageIds = [...start.messageIds];
    const retrievable = start.sessionId !== null && messageIds.length > 0;
    this.store.createSubagentUsage({
      conversationId: id,
      startSeq: start.startSeq,
      endSeq,
      apiProvider: start.apiProvider,
      usageByModel: null,
      sessionId: retrievable ? start.sessionId : null,
      cwd: retrievable ? start.cwd : null,
      messageIds: retrievable ? messageIds : null,
    });
  }
  private subagentStartsForTool(execution: Execution, toolUseId: string): SubagentStart[] {
    const matched: SubagentStart[] = [];
    for (const starts of execution.subagentStarts.values())
      for (const start of starts)
        if (
          !start.background &&
          (start.toolUseId === toolUseId || start.agentToolUseId === toolUseId)
        )
          matched.push(start);
    return matched;
  }
  private removeSubagentStarts(execution: Execution, starts: readonly SubagentStart[]): void {
    if (starts.length === 0) return;
    const removed = new Set(starts);
    for (const [taskId, active] of execution.subagentStarts) {
      const kept = active.filter((entry) => !removed.has(entry));
      if (kept.length) execution.subagentStarts.set(taskId, kept);
      else execution.subagentStarts.delete(taskId);
    }
  }
  private recordSubagent(
    id: string,
    execution: Execution,
    output: Extract<AgentOutput, { kind: "subagent_started" | "subagent_ended" }>,
  ): void {
    if (
      output.kind === "subagent_ended" &&
      execution.taskTypes.get(output.taskId) === "local_bash"
    ) {
      try {
        this.record(id, commandEndedEvents([{ taskId: output.taskId, status: output.status }]));
      } catch (error) {
        this.log(id, "バックグラウンドのコマンドの終わりを記録できませんでした。", error);
      }
      return;
    }
    const starts = this.store.subagentStarts(id, output.taskId);
    const start = starts.at(-1);
    if (output.kind === "subagent_ended") {
      if (!start) return;
      const active = execution.subagentStarts.get(output.taskId) ?? [];
      const index =
        output.runId === null
          ? active.length - 1
          : active.findLastIndex((entry) => entry.runId === output.runId);
      const matched = index >= 0 ? active[index] : active.at(-1);
      let ended: { seq: number } | undefined;
      this.record(
        id,
        [subagentEvent(output, start.agentToolUseId)],
        undefined,
        undefined,
        (records) => {
          const end = records.find((record) => record.type === "subagent_ended");
          if (!end || !matched) return;
          ended = end;
          this.createSubagentRow(id, execution, matched, end.seq);
        },
      );
      if (ended && matched) {
        this.removeSubagentStarts(execution, [matched]);
        this.subagentUsage.ended(id, matched.startSeq, ended.seq);
      }
      return;
    }
    const agent =
      output.toolUseId !== null && this.store.hasLaunchTool(id, output.toolUseId)
        ? output.toolUseId
        : (starts.find((start) => start.agentToolUseId !== null)?.agentToolUseId ?? null);
    if (agent === null)
      this.log(id, `サブエージェントを起動したツールの実行が分かりません: ${output.taskId}`);
    else
      this.updateBackgroundTasks(id, {
        kind: "task_started",
        taskId: output.taskId,
        toolUseId: agent,
        parentTaskId: null,
      });
    const recorded = this.record(id, [subagentEvent(output, agent)]);
    const startRecord = recorded.find((record) => record.type === "subagent_started");
    if (startRecord) {
      const conversation = this.store.get(id);
      const list = execution.subagentStarts.get(output.taskId) ?? [];
      list.push({
        startSeq: startRecord.seq,
        runId: output.runId,
        toolUseId: output.toolUseId,
        agentToolUseId: agent,
        background: output.background,
        sessionId: conversation?.sessionId ?? null,
        cwd: execution.cwd,
        apiProvider: execution.apiProvider,
        messageIds: new Set(),
      });
      execution.subagentStarts.set(output.taskId, list);
    }
  }
  private countOutputTokens(id: string, output: CountedOutput): void {
    const now = this.options.clock.now();
    const previous = this.outputTokens.get(id) ?? emptyOutputTokens;
    const next = countOutputTokens(previous, output, now);
    this.outputTokens.set(id, next);
    const tokens = outputTokenTotal(next);
    if (
      tokens !== outputTokenTotal(previous) ||
      !sameDecode(decodeMaterial(previous.decode, now), decodeMaterial(next.decode, now))
    )
      this.signal({ type: "outputTokens", conversationId: id, tokens, decode: next.decode });
  }
  private async writeToolImage(
    id: string,
    image: { mediaType: string; data: Buffer },
  ): Promise<{ id: string; mediaType: string } | null> {
    const writer = this.options.toolImages;
    if (!writer) return null;
    const imageId = this.options.id();
    const written = await writer.write(id, imageId, image.mediaType, image.data);
    if (written.isOk()) return { id: imageId, mediaType: written.value.mediaType };
    this.log(id, "ツールの結果の画像を保存できませんでした。", written.error.message);
    return null;
  }
  recordAssistantOutput(
    id: string,
    execution: Execution,
    events: ConversationEvent[],
    beforeCommit?: (recorded: readonly StoredEvent[]) => void,
  ) {
    if (
      !execution.turnActive ||
      execution.responseStarted ||
      execution.inputOrigin === "answer_text" ||
      !events.some((event) => startsAssistantResponse(event.type))
    ) {
      this.record(id, events, undefined, undefined, beforeCommit);
      return;
    }

    let started = false;
    let answersChanged = false;
    this.record(id, events, undefined, undefined, (recorded) => {
      started = recorded.some((event) => startsAssistantResponse(event.type));
      if (started) answersChanged = this.store.clearQuestionsBefore(id, execution.startSeq);
      beforeCommit?.(recorded);
    });
    execution.responseStarted = started;
    if (answersChanged) this.partsChanged(id, ["answers"]);
  }
  private commandKey(conversation: Conversation) {
    const settings = this.runOptions.projectSettings(conversation);
    return {
      projectId: conversation.projectId,
      agent: settings.agent,
      apiProvider: settings.apiProvider,
      model: settings.model,
    };
  }
  private async rememberLiveCommands(
    id: string,
    execution: Execution,
  ): Promise<Command[] | undefined> {
    const conversation = this.store.get(id);
    if (!conversation) return undefined;
    const key = this.commandKey(conversation);
    const commands = await execution.session.commands();
    if (execution.streamEnded || this.executions.get(id) !== execution) return undefined;
    this.options.commands?.remember(id, key, commands);
    return commands;
  }
  async commands(id: string): Promise<Result<CommandsResult, CommandsError>> {
    const conversation = this.store.get(id);
    if (!conversation) return err({ code: "not_found", message: "会話がありません。" });
    const { agent } = conversation;
    const key = this.commandKey(conversation);
    const projectKey = JSON.stringify(key);
    const execution = this.executions.get(id);
    if (execution?.initialized && !execution.streamEnded) {
      const live = await this.rememberLiveCommands(id, execution).catch((error: unknown) => {
        this.log(id, "スキルの一覧を取れませんでした。", error);
        return undefined;
      });
      if (live) return ok({ commands: live, loading: false });
    }
    const remembered = this.options.commands?.read(id, key);
    if (remembered) return ok({ commands: remembered, loading: false });
    const failure = this.commandFailures.get(projectKey);
    if (failure !== undefined) {
      this.commandFailures.delete(projectKey);
      return err({
        code: "commands_failed",
        message: `スキルの一覧を読み込めませんでした: ${failure}`,
      });
    }
    if (!this.commandLoads.has(projectKey)) {
      const harness = this.runOptions.harness();
      const load = Promise.resolve()
        .then(() =>
          this.options.agent.commands({
            cwd: conversation.cwd,
            agent,
            apiProvider: key.apiProvider,
            model: key.model,
            ...(harness ? { harness } : {}),
          }),
        )
        .catch((error: unknown) =>
          err({ message: error instanceof Error ? error.message : "一覧を取れませんでした" }),
        )
        .then((result) => {
          if (result.isOk()) this.options.commands?.remember(id, key, result.value);
          else this.commandFailures.set(projectKey, result.error.message);
        })
        .finally(() => {
          this.commandLoads.delete(projectKey);
        });
      this.commandLoads.set(projectKey, load);
    }
    return ok({ commands: [], loading: true });
  }
  private requestDecision(
    id: string,
    execution: Execution | undefined,
    fromSubagent: boolean,
  ): RequestDecision {
    if (!execution || this.executions.get(id) !== execution || execution.streamEnded)
      return "refuse";
    if (execution.turnActive) return execution.intent === null ? "accept" : "refuse";
    if (execution.sdkTurnSeq === undefined) return fromSubagent ? "refuse" : "wait";
    const conversation = this.store.get(id);
    return execution.intent === null &&
      conversation !== null &&
      this.runOptions.acceptsSdkTurnRequest(conversation)
      ? "accept"
      : "refuse";
  }
  private whenTurnStarts(
    id: string,
    execution: Execution,
    fromSubagent: boolean,
    decided: (accepted: boolean) => void,
  ): void {
    execution.turnWaiters.push(() => {
      const decision = this.requestDecision(id, execution, fromSubagent);
      if (decision === "wait") this.whenTurnStarts(id, execution, fromSubagent, decided);
      else decided(decision === "accept");
    });
  }
  private wakeTurnWaiters(execution: Execution): void {
    for (const waiter of execution.turnWaiters.splice(0)) waiter();
  }
  decideRequest<T>(
    id: string,
    execution: Execution | undefined,
    fromSubagent: boolean,
    accept: (execution: Execution) => Promise<T>,
    refuse: () => Promise<T>,
  ): Promise<T> {
    const decision = this.requestDecision(id, execution, fromSubagent);
    if (decision === "refuse" || !execution) return refuse();
    if (decision === "accept") return accept(execution);
    return new Promise<T>((resolve, reject) => {
      this.whenTurnStarts(id, execution, fromSubagent, (accepted) => {
        try {
          (accepted ? accept(execution) : refuse()).then(resolve, reject);
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  question(
    id: string,
    execution: Execution | undefined,
    request: QuestionRequest,
  ): Promise<Record<string, string>> {
    return questionUseCase.call(this, id, execution, request);
  }
  askDeveloper(id: string, questions: QuestionRequest["questions"]) {
    return askDeveloperUseCase.call(this, id, questions);
  }
  private askPermission(
    id: string,
    execution: Execution | undefined,
    request: PermissionRequest,
  ): Promise<PermissionDecision> {
    return this.decideRequest<PermissionDecision>(
      id,
      execution,
      request.fromSubagent === true,
      (accepted) => {
        const revision = this.store.agentRevision(id);
        const requestId = revision > 0 ? `${revision}:${request.requestId}` : request.requestId;
        this.recordAssistantOutput(id, accepted, [
          {
            type: "permission_request",
            payload: {
              request_id: requestId,
              tool_name: request.toolName,
              input: request.input,
              ...(request.title === undefined ? {} : { title: request.title }),
              ...(request.reason === undefined ? {} : { reason: request.reason }),
              ...(request.blockedPath === undefined ? {} : { blocked_path: request.blockedPath }),
            },
          },
        ]);
        return new Promise((resolve) => {
          accepted.permission = { request: { ...request, requestId }, resolve };
        });
      },
      () => Promise.resolve({ behavior: "deny", message: "この番は終了しました。" }),
    );
  }
  async interrupt(id: string, intent: StopIntent): Promise<void> {
    const execution = this.executions.get(id);
    if (!execution) return;
    execution.intent = intent;
    const message =
      intent === "question_cancel" ? "開発者が質問をキャンセルしました" : "開発者が割り込んだ";
    execution.question?.reject(new Error(message));
    delete execution.question;
    execution.permission?.resolve({ behavior: "deny", message });
    delete execution.permission;
    await execution.session.interrupt();
    await execution.ended;
    if (this.closing || this.executions.get(id) !== execution) return;
    try {
      this.updateBackgroundTasks(id, { kind: "stopped" });
    } catch (error) {
      this.log(id, "バックグラウンドのタスクの数を戻せませんでした。", error);
    }
  }
  stop = stop.bind(this);
  stopBackgroundCommand = (id: string, taskId: string, callerCancelled?: () => boolean) =>
    stopBackgroundCommandUseCase(this, id, taskId, callerCancelled);
  backgroundCommandOutput(id: string, taskId: string) {
    return backgroundCommandOutput(this, id, taskId);
  }
  resume = resume.bind(this);
  fork = fork.bind(this);
  retract = retract.bind(this);
  answer = answer.bind(this);
  cancelQuestion = cancelQuestion.bind(this);
  permission = permission.bind(this);
  release = release.bind(this);
  private reopenWait(c: Conversation, reopening: Reopening | null): number {
    return reopening && c.stage === reopening.stage && c.stageChangedAt === reopening.stageChangedAt
      ? Math.max(0, reopening.until - this.options.clock.now())
      : 0;
  }
  scheduleUsageResume(id: string, reopening?: Reopening & { stopSeq: number }): void {
    const c = this.store.get(id);
    if (!c || c.runState !== "usage_limited" || this.store.isUsageTimerRetired(id, c.lastSeq))
      return;
    if (c.ended && this.reopenWait(c, reopening ?? null) === 0) return;
    const stopSeq = reopening?.stopSeq ?? this.store.latestStopSeq(id);
    const sameStop = () => this.store.latestStopSeq(id) === stopSeq;
    this.timers.schedule(
      id,
      c.resetsAt,
      async (current) => {
        if (this.updateGated()) return updateGateRetryMs;
        let projectBusy = false;
        await this.resume(id, "usage_limit", {
          usageTimerCurrent: () => current() && sameStop(),
          onProjectBusy: () => {
            projectBusy = true;
          },
        });
        const latest = this.store.get(id);
        if (projectBusy && latest?.runState === "usage_limited" && sameStop()) return 250;
      },
      reopening
        ? () => {
            if (this.closing || this.releases.has(id)) return null;
            const latest = this.store.get(id);
            if (latest?.runState !== "usage_limited" || !sameStop()) return null;
            const remaining = this.reopenWait(latest, reopening);
            return remaining > 0 ? Math.min(remaining, 100) : null;
          }
        : undefined,
    );
  }
  async shutdown(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.usageQuery.close();
    this.subagentUsage.close();
    this.timers.clear();
    for (const entry of this.background.values()) entry.cancelTimer?.();
    this.background.clear();
    this.releases.clear();
    await Promise.all(
      [...this.executions].map(async ([id, execution]) => {
        if (activeStates.includes(this.store.get(id)?.runState ?? "idle"))
          await this.interrupt(id, "user");
        execution.session.close();
        await execution.consuming;
      }),
    );
    this.executions.clear();
  }
}

export function childMergedText(title: string, closedIssues: readonly number[]): string {
  const lines = [`「${title}」の実装がマージされて完了しました。`];
  if (closedIssues.length)
    lines.push(`issue ${closedIssues.map((number) => `#${number}`).join("、")} を閉じました。`);
  return lines.join("\n");
}

function sameDecode(
  a: { tokens: number; ms: number; streaming: boolean } | null,
  b: { tokens: number; ms: number; streaming: boolean } | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.tokens === b.tokens && a.ms === b.ms && a.streaming === b.streaming;
}
