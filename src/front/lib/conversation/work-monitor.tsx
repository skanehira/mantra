import { useMemo, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 右に表示する会話の配信を、表示を閉じるまで購読する
import { useEffect } from "react";
import { StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { TaskDetailPane, taskDetailLines } from "../../components/task-detail-pane";
import {
  TimelinePane,
  nextTree,
  selectedTree,
  timelineLines,
} from "../../components/timeline-pane";
import {
  WorkingLine,
  WorkingMark,
  fullMotion,
  useTicks,
  type MotionPreference,
} from "../../components/working-line";
import {
  mergeElapsed,
  mergePhaseText,
  type MergeStatus,
} from "../../../shared/conversation/merge-status";
import {
  prMergeSpinning,
  prMergeStateText,
  type PrMergeStatus,
} from "../../../shared/conversation/pr-merge-status";
import { WaitingLine } from "../../components/waiting-line";
import { firstKeys } from "../../buffer/hints";
import { turnProgress } from "../../../shared/activity/last-action";
import { formatTurnElapsed } from "../../../shared/activity/stage";
import { workTimeFromEvents, type WorkTime } from "../../../shared/activity/work-time";
import {
  worktreePreparationPhaseText,
  type WorktreePreparation,
} from "../../../shared/workspace/worktree-preparation";
import { progressResponseSchema, type ProgressResponse } from "../../../shared/progress/schema";
import type { Event } from "./types";
import type { ServerMessage } from "../../../shared/ws";
import type { ActionContext, ActionInfo } from "../../buffer/keymap/registry";
import { isTimelineView } from "../../buffer/right-window";
import { bufferField } from "../../buffer/state";
import { tailPartRange } from "../../buffer/tail";
import { changesTaskWorkTime, timelineFailure, timelineNote } from "../timeline-lines";
import type { TabStorage } from "../recap/read-tracking";
import { timelineActions } from "../work-actions";
import type { ConversationSession } from "./session";

export type ProgressTarget = { kind: "conversation"; id: string };
export type ProgressApi = (target: ProgressTarget) => Promise<ProgressResponse>;
export function createProgressApi(fetcher: typeof fetch): ProgressApi {
  return async ({ id }) => {
    const response = await fetcher(`/api/conversations/${encodeURIComponent(id)}/progress`);
    const value: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = value as { error?: { message?: string } } | undefined;
      throw new Error(
        error?.error?.message ?? "作業の状況を取得できませんでした。もう一度開いてください。",
      );
    }
    return progressResponseSchema.parse(value);
  };
}

type TimelineView = "timeline" | "timeline-task";
type TimelineSnapshot = { data: ProgressResponse | null; error: string | null; version: number };

export type WorkMonitorOptions = {
  api: ProgressApi;
  storage: TabStorage;
  now: () => number;
  schedule: (fn: () => void, milliseconds: number) => () => void;
  motion?: MotionPreference;
};

export class WorkMonitor {
  private state: TimelineSnapshot = { data: null, error: null, version: 0 };
  private taskId: string | null;
  private treeId: string | null;
  private request = 0;
  private users = 0;
  private splitConnections = new Map<string | undefined, { users: number; remove: () => void }>();
  private stop: (() => void) | undefined;
  private listeners = new Set<() => void>();
  private cancelTimer: (() => void) | undefined;
  private readonly url: string;
  private readonly positionScope: string;
  readonly target: ProgressTarget;
  private readonly conversation: ConversationSession;
  private readonly options: WorkMonitorOptions;

  constructor(
    conversation: ConversationSession,
    options: WorkMonitorOptions,
    target: ProgressTarget = { kind: "conversation", id: conversation.id },
  ) {
    this.conversation = conversation;
    this.options = options;
    this.target = target;
    this.url = `/conversations/${encodeURIComponent(target.id)}`;
    this.positionScope = this.url;
    this.treeId = this.options.storage.getItem(`mantra:timeline:tree:${this.positionScope}`);
    this.taskId = this.options.storage.getItem(`mantra:timeline:task:${this.url}`);
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  now = () => this.options.now();
  schedule = (fn: () => void, milliseconds: number) => this.options.schedule(fn, milliseconds);
  get motion(): MotionPreference {
    return this.options.motion ?? fullMotion;
  }
  get conversationId(): string {
    return this.conversation.id;
  }
  subscribeConversation = (listener: () => void) => this.conversation.subscribe(listener);
  subscribeWorking = (listener: () => void) => this.conversation.subscribeWorking(listener);
  working = () => this.conversation.snapshot().data?.conversation.runState === "working";
  runnerConnected = () => this.conversation.workingSnapshot().runnerConnected;

  connect(splitId?: string): () => void {
    const target =
      splitId ?? this.conversation.splitId ?? this.conversation.controller.snapshot().splitId;
    const own = this.splitConnections.get(target);
    if (own) own.users++;
    else this.splitConnections.set(target, { users: 1, remove: this.registerSplitActions(target) });
    if (this.users++ === 0) this.stop = this.start();
    let disconnected = false;
    return () => {
      if (disconnected) return;
      disconnected = true;
      const entry = this.splitConnections.get(target);
      if (entry) {
        entry.users--;
        if (entry.users === 0) {
          this.splitConnections.delete(target);
          entry.remove();
        }
      }
      if (--this.users !== 0) return;
      this.stop?.();
      this.stop = undefined;
    };
  }

  private registerSplitActions(splitId?: string): () => void {
    const { controller } = this.conversation;
    const register = (info: ActionInfo, run: (context: ActionContext) => void | Promise<void>) =>
      controller.actions.register({ ...info, run }, splitId);
    const removers = [
      this.conversation.registerStop(splitId),
      register(timelineActions.next, () => this.shift(1)),
      register(timelineActions.prev, () => this.shift(-1)),
      register(timelineActions.task, ({ window }) => {
        const taskId = controller.currentLine(window)?.id;
        if (
          taskId === undefined ||
          !this.state.data?.timeline?.tasks.some((task) => task.id === taskId)
        )
          return;
        this.taskId = taskId;
        this.options.storage.setItem(`mantra:timeline:task:${this.url}`, taskId);
        controller.openRight({ view: "timeline-task", target: this.target.id });
      }),
      controller.actions.register(
        {
          ...timelineActions.continue,
          menuTarget: timelineActions.continue.name,
          run: async () => {
            const tree = selectedTree(this.state.data?.timeline ?? null, this.treeId);
            if (tree) await this.conversation.continueTimeline(tree.title);
          },
        },
        splitId,
      ),
      register(timelineActions.consult, async () => {
        const selected = this.selectedTask();
        const task = this.state.data?.timeline?.tasks.find(({ id }) => id === selected);
        if (!task) return;
        const opening = controller.right.openingRevision();
        const promptId = controller.snapshot().promptId;
        await this.conversation.consultTimeline(
          task,
          () =>
            controller.right.openingRevision() === opening &&
            controller.snapshot().promptId === promptId,
        );
      }),
    ];
    return () => removers.forEach((remove) => remove());
  }

  private start(): () => void {
    const { controller } = this.conversation;
    let opening = controller.right.openingRevision();
    let screen = controller.screenOpening();
    const unsubscribeRight = controller.subscribe(() => {
      const next = controller.right.openingRevision();
      if (next === opening) return;
      const nextScreen = controller.screenOpening();
      const navigating = nextScreen !== screen;
      opening = next;
      screen = nextScreen;
      if (!navigating && this.visible()) void this.refresh();
    });
    const request = this.request;
    queueMicrotask(() => {
      if (request === this.request) this.loaded();
    });
    this.scheduleTick();
    return () => {
      unsubscribeRight();
      this.cancelTimer?.();
      this.cancelTimer = undefined;
      this.request++;
    };
  }

  private scheduleTick(): void {
    this.cancelTimer = this.options.schedule(() => {
      if (this.visible() || this.conversation.snapshot().data?.conversation.runState === "working")
        this.paint();
      this.scheduleTick();
    }, 30_000);
  }

  private visible(): boolean {
    const right = this.conversation.controller.right.current;
    return right?.target === this.target.id && isTimelineView(right.view);
  }

  loaded(): void {
    if (this.users === 0) return;
    if (this.visible() || this.conversation.snapshot().data?.conversation.runState === "working")
      void this.refresh();
  }

  receive(message: ServerMessage): void {
    if (message.type === "event" && this.visible()) {
      const event = {
        seq: message.payload.seq,
        type: message.payload.type,
        payload: message.payload.payload,
        createdAt: message.payload.created_at,
      };
      if (changesTaskWorkTime(this.conversation.eventRecords(), event)) {
        void this.refresh();
        return;
      }
    }
    if (
      (message.type === "changed" &&
        (message.payload.parts?.includes("timeline") || message.payload.parts?.length === 0) &&
        this.visible()) ||
      (message.type === "changed" && message.payload.parts?.includes("stage")) ||
      (message.type === "state" &&
        message.payload.run_state === "working" &&
        this.conversation.snapshot().data?.conversation.runState !== "working")
    )
      void this.refresh();
  }

  open(): void {
    this.conversation.controller.openRight({ view: "timeline", target: this.target.id });
  }

  private async refresh(): Promise<void> {
    const request = ++this.request;
    try {
      const result = await this.options.api({ kind: "conversation", id: this.conversation.id });
      if (request !== this.request) return;
      const previous = this.state.data;
      const data =
        result.readError && !result.timeline && previous?.conversationId === result.conversationId
          ? { ...result, timeline: previous.timeline }
          : result;
      this.state = { ...this.state, data, error: null };
      if (
        data.timeline &&
        this.treeId !== null &&
        !data.timeline.trees.some(({ id }) => id === this.treeId)
      ) {
        this.treeId = null;
        this.options.storage.removeItem(`mantra:timeline:tree:${this.positionScope}`);
      }
      const tree =
        this.visible() && this.treeId === null ? selectedTree(data.timeline, null) : null;
      if (tree) this.rememberTree(tree.id);
    } catch (error) {
      if (request !== this.request) return;
      this.state = {
        ...this.state,
        error: this.visible()
          ? timelineFailure(
              this.state.data?.conversationId === this.conversation.id &&
                this.state.data?.timeline != null,
            )
          : error instanceof Error
            ? error.message
            : "作業の状況を取得できませんでした",
      };
    }
    this.paint();
  }

  private shift(direction: -1 | 1): void {
    const data = this.state.data?.timeline;
    if (!data) return;
    const id = nextTree(data, this.treeId, direction);
    if (id === null || id === this.treeId) return;

    this.rememberTree(id);
    this.paint();
  }

  private rememberTree(id: string): void {
    this.treeId = id;
    this.options.storage.setItem(`mantra:timeline:tree:${this.positionScope}`, id);
  }

  private paint(): void {
    this.state = { ...this.state, version: this.state.version + 1 };
    this.listeners.forEach((listener) => listener());
  }

  private selectedTask(): string | null {
    if (this.target.kind === "conversation") return this.taskId;
    const right = this.conversation.controller.right.current;
    return right?.view === "timeline-task" &&
      right.target === this.target.id &&
      right.task?.conversationId === this.conversation.id
      ? right.task.id
      : null;
  }

  lines(
    view: TimelineView,
    { data, error }: TimelineSnapshot,
    working: boolean,
    runnerConnected = true,
  ) {
    if (!data) return error ? [timelineNote(error)] : null;
    const now = new Date(this.now());
    const rows =
      view === "timeline"
        ? timelineLines(
            data.timeline,
            this.treeId,
            data.readError !== null,
            now,
            working,
            runnerConnected,
          )
        : taskDetailLines(
            data.timeline,
            this.selectedTask(),
            data.readError !== null,
            now,
            runnerConnected,
          );
    return error ? [timelineNote(error), ...rows] : rows;
  }

  positionKey(view: string): string {
    return `${this.positionScope}:${view}${view === "timeline-task" ? `:${encodeURIComponent(this.selectedTask() ?? "")}` : ""}`;
  }
}

export function MonitorPane({
  monitor,
  view,
  splitId,
  subscribe,
}: {
  monitor: WorkMonitor;
  view: TimelineView;
  splitId?: string;
  subscribe?: (monitor: WorkMonitor, splitId?: string) => () => void;
}) {
  useEffect(() => subscribe?.(monitor, splitId), [monitor, splitId, subscribe]);
  const snapshot = useSyncExternalStore(monitor.subscribe, monitor.snapshot);
  const working = useSyncExternalStore(monitor.subscribeConversation, monitor.working);
  const runnerConnected = useSyncExternalStore(monitor.subscribeWorking, monitor.runnerConnected);
  const lines = useMemo(
    () => monitor.lines(view, snapshot, working, runnerConnected),
    [monitor, view, snapshot, working, runnerConnected],
  );
  const posKey = monitor.positionKey(view);
  return view === "timeline" ? (
    <TimelinePane posKey={posKey} lines={lines} />
  ) : (
    <TaskDetailPane key={posKey} posKey={posKey} lines={lines} />
  );
}

export function WaitingActivity({
  monitor,
  session,
}: {
  monitor: WorkMonitor;
  session: ConversationSession;
}) {
  const { data } = useSyncExternalStore(session.subscribe, session.snapshot);
  const bindings = useSyncExternalStore(
    session.controller.subscribe,
    session.controller.bindingSnapshot,
  );
  const wait = data?.backgroundWait;
  if (data?.conversation.runState !== "idle" || !wait) return null;
  return (
    <div
      className="shrink-0 border-t border-line px-4 py-2 text-[13px] text-muted"
      aria-label="裏の作業を待っている状況"
    >
      <WaitingLine
        tasks={wait.tasks}
        now={monitor.now}
        schedule={monitor.schedule}
        commandKey={firstKeys(bindings, "normal", "command.list")}
      />
    </div>
  );
}

export type WorkingSource = {
  subscribe(this: void, listener: () => void): () => void;
  snapshot(this: void): { data: { activity?: ProgressResponse["activity"] } | null };
  now: () => number;
  schedule: (fn: () => void, ms: number) => () => void;
  motion: MotionPreference;
};

const noProgress = { data: null };
const fallbackSources = new WeakMap<ConversationSession, Map<MotionPreference, WorkingSource>>();

export function workingSource(
  session: ConversationSession,
  motion: MotionPreference = fullMotion,
): WorkingSource {
  if (session.monitor) return session.monitor;
  let sources = fallbackSources.get(session);
  if (!sources) {
    sources = new Map();
    fallbackSources.set(session, sources);
  }
  let source = sources.get(motion);
  if (!source) {
    source = {
      subscribe: () => () => {},
      snapshot: () => noProgress,
      now: () => session.clock.now(),
      schedule: (fn, ms) => session.clock.schedule(fn, ms),
      motion,
    };
    sources.set(motion, source);
  }
  return source;
}

const workTimeCache = new WeakMap<
  readonly Event[],
  { length: number; lastSeq: number; workTime: WorkTime }
>();

export function displayedWorkTime(events: readonly Event[]): WorkTime {
  const lastSeq = events.at(-1)?.seq ?? 0;
  const cached = workTimeCache.get(events);
  if (cached && cached.length === events.length && cached.lastSeq === lastSeq)
    return cached.workTime;
  const workTime = workTimeFromEvents(events);
  workTimeCache.set(events, { length: events.length, lastSeq, workTime });
  return workTime;
}

function MergeProgress({
  merge,
  monitor,
}: {
  merge: Extract<MergeStatus, { state: "merging" }>;
  monitor: WorkingSource;
}) {
  const { motion } = monitor;
  const reducedMotion = useSyncExternalStore(motion.subscribe, motion.snapshot);
  useTicks(monitor.schedule, 1000, true);
  const elapsed = mergeElapsed(merge.startedAt, monitor.now());
  return (
    <span aria-label="マージ中の状況">
      <span className="block text-doing tabular-nums">
        <span aria-hidden="true" className="inline-block w-[1em] text-center">
          <WorkingMark still={reducedMotion} schedule={monitor.schedule} />
        </span>{" "}
        マージしています… (<span aria-live="off">{elapsed}</span>)
      </span>
      <span role="status" className="block text-[12px] text-muted">
        {mergePhaseText(merge.phase, merge.issue)}
      </span>
    </span>
  );
}

function PrMergeProgress({ prMerge, monitor }: { prMerge: PrMergeStatus; monitor: WorkingSource }) {
  const { motion } = monitor;
  const reducedMotion = useSyncExternalStore(motion.subscribe, motion.snapshot);
  const spinning = prMergeSpinning(prMerge);
  return (
    <span role="status" className={spinning ? "text-doing" : "text-muted"}>
      {spinning ? (
        <>
          <span aria-hidden="true" className="inline-block w-[1em] text-center">
            <WorkingMark still={reducedMotion} schedule={monitor.schedule} />
          </span>{" "}
        </>
      ) : null}
      {prMergeStateText(prMerge)}
    </span>
  );
}

function WorktreePreparationProgress({
  preparation,
  monitor,
}: {
  preparation: WorktreePreparation;
  monitor: WorkingSource;
}) {
  const { motion } = monitor;
  const reducedMotion = useSyncExternalStore(motion.subscribe, motion.snapshot);
  useTicks(monitor.schedule, 1000, true);
  const elapsed = formatTurnElapsed(preparation.startedAt, { now: () => monitor.now() });
  return (
    <span aria-label="worktree の準備の状況">
      <span className="block text-doing tabular-nums">
        <span aria-hidden="true" className="inline-block w-[1em] text-center">
          <WorkingMark still={reducedMotion} schedule={monitor.schedule} />
        </span>{" "}
        worktree を作成しています… <span aria-live="off">({elapsed})</span>
      </span>
      <span role="status" className="block text-[12px] text-muted">
        {worktreePreparationPhaseText(preparation.phase)}
      </span>
    </span>
  );
}

export function WorkingActivity({
  monitor,
  session,
}: {
  monitor: WorkingSource;
  session: ConversationSession;
}) {
  const { data: progress } = useSyncExternalStore(monitor.subscribe, monitor.snapshot);
  const { data } = useSyncExternalStore(session.subscribe, session.snapshot);
  const signals = useSyncExternalStore(session.subscribeWorking, session.workingSnapshot);
  const { motion } = monitor;
  const reducedMotion = useSyncExternalStore(motion.subscribe, motion.snapshot);
  const preparation = data?.worktreePreparation ?? null;
  if (preparation?.state === "preparing")
    return <WorktreePreparationProgress preparation={preparation} monitor={monitor} />;
  const merge = data?.conversation.closedAt === null ? data?.merge : null;
  if (merge?.state === "merging") return <MergeProgress merge={merge} monitor={monitor} />;
  const prMerge = data?.conversation.closedAt === null ? (data?.prMerge ?? null) : null;
  if (prMerge && prMerge.state !== "waiting_human")
    return <PrMergeProgress prMerge={prMerge} monitor={monitor} />;
  if (data?.conversation.runState !== "working") return null;
  const turn = turnProgress(session.eventRecords());
  const activity = progress?.activity;
  const workTime =
    session.receivedThrough() >= data.conversation.lastSeq
      ? displayedWorkTime(session.eventRecords())
      : null;
  return (
    <span
      className="shrink-0 whitespace-nowrap text-doing tabular-nums"
      aria-label="作業中の状況"
      aria-live="off"
    >
      <WorkingLine
        status={{
          action: turn.action,
          turnStartedAt: turn.startedAt,
          outputTokens: signals.outputTokens,
          decode: signals.decode,
          decodeReceivedAt: signals.decodeReceivedAt,
          heldRate: signals.heldRate,
          online: signals.online,
          runnerConnected: signals.runnerConnected,
          stage:
            activity && activity.stage !== "reply"
              ? { label: activity.stageLabel, workTime }
              : null,
        }}
        still={reducedMotion || !signals.online}
        now={monitor.now}
        schedule={monitor.schedule}
      />
    </span>
  );
}

class WorkingWidget extends WidgetType {
  private readonly host: HTMLElement;

  constructor(host: HTMLElement) {
    super();
    this.host = host;
  }

  eq(other: WorkingWidget): boolean {
    return other.host === this.host;
  }

  toDOM(): HTMLElement {
    return this.host;
  }
}

function workingDecorations(state: EditorState, widget: WorkingWidget): DecorationSet {
  const { content } = state.field(bufferField);
  const index = tailPartRange(content, "queue").from;
  const range =
    index === 0
      ? Decoration.widget({
          widget,
          block: true,
          side: state.doc.length === 0 ? 1 : -1,
        }).range(0)
      : Decoration.widget({ widget, block: true, side: 1 }).range(
          state.doc.line(Math.min(index, state.doc.lines)).to,
        );
  return Decoration.set([range], true);
}

export type WorkingTarget = { session: ConversationSession; source: WorkingSource };

export function workingDisplay(host: HTMLElement): Extension {
  const widget = new WorkingWidget(host);
  return StateField.define<DecorationSet>({
    create: (state) => workingDecorations(state, widget),
    update: (current, { state, startState }) =>
      state.field(bufferField).content === startState.field(bufferField).content
        ? current
        : workingDecorations(state, widget),
    provide: (field) => EditorView.decorations.from(field),
  });
}
