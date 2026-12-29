import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import useSWR from "swr";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import {
  compareClosedCards,
  compareInboxRows,
  compareUrgentCards,
} from "../../../shared/inbox/order";
import type { ColumnName, InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import { cardStatus } from "../../components/board/inbox-board";
import { NfIcon } from "../../components/NfIcon";
import { WorkingMark, type MotionPreference, type Schedule } from "../../components/working-line";
import {
  conversationStageLabels,
  formatStageElapsed,
  isEndedStage,
} from "../../../shared/activity/stage";
import { mergeElapsed, mergePhaseText } from "../../../shared/conversation/merge-status";
import { formatWorkTime } from "../../../shared/activity/work-time";
import type { Timeline } from "../../../shared/progress/schema";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { taskRows, taskStates, timelineFailure } from "../../lib/timeline-lines";
import type { InboxStore, ListingResource } from "../../lib/inbox-store";
import { transitionTasks, type TaskEvent, type TaskState } from "../list-tasks/transition";
import type { SearchResult } from "../../lib/lifecycle/api";
import type { ConversationHistory } from "../../lib/conversation/types";
import { searchTerms, searchTitleText } from "../../lib/conversation/search-picker";
import { openTarget } from "../open-target";
import { sectionDisplay, type SectionKind } from "../list-sections";
import type { SectionStore } from "../section-store";
import {
  HighlightedText,
  LinkRow,
  WorkLink,
  notFoundMessage,
  RowProject,
  RowStatus,
  ScreenMessage,
  Section,
  TopBar,
} from "../parts";
import { SearchPreviewSheet } from "./ConversationScreen";
import type { PhoneNavigation } from "../routes";
import "./ListScreens.css";

type Listed = { card: InboxCard; column: ColumnName };

function shownPercent(value: number) {
  return value >= 100 ? 100 : Math.min(99, Math.round(value));
}

export function inboxSections(data: InboxResponse | null) {
  const listed = (data?.columns ?? []).flatMap((column) =>
    column.cards.map((card) => ({ card, column: column.name })),
  );
  const doneTotal = data?.columns.find((column) => column.name === "done")?.total ?? 0;
  const urgent = listed
    .filter(({ card }) => card.section === "decision" || card.section === "instruction")
    .sort((a, b) => compareUrgentCards(a.card, b.card));
  const rest = listed.filter(
    ({ card }) => card.section !== "decision" && card.section !== "instruction",
  );
  const done = rest
    .filter(({ column }) => column === "done")
    .sort((a, b) => compareClosedCards(a.card, b.card));
  const remaining = rest.filter(({ column }) => column !== "done");
  const merge = remaining
    .filter(
      ({ card, column }) =>
        column === "merge" &&
        (card.section === null ||
          card.merge?.state === "queued" ||
          card.prMerge?.state === "creating"),
    )
    .sort((a, b) => compareInboxRows(a.card, b.card));
  const mergeKeys = new Set(merge.map(({ card }) => card.key));
  const working = remaining
    .filter(({ card }) => card.section === "working" && !mergeKeys.has(card.key))
    .sort((a, b) => compareInboxRows(a.card, b.card));
  return {
    listed: [...urgent, ...working, ...merge, ...done],
    urgent,
    working,
    merge,
    done,
    doneTotal,
  };
}

function hasProgress(column: ColumnName, card: InboxCard) {
  return column === "implement" && card.progress !== null;
}

function createListTasks(board: ListingResource<InboxResponse>, progress: ProgressApi | undefined) {
  let state: TaskState = { kind: "closed", request: 0 };
  const listeners = new Set<() => void>();

  function dispatch(event: TaskEvent) {
    let next = transitionTasks(state, event);
    if (next.state.kind === "loading" && !next.state.sent) {
      next = transitionTasks(next.state, { type: "send" });
    }
    state = next.state;
    listeners.forEach((listener) => listener());
    if (!next.read) return;
    const { target, request } = next.read;
    if (!progress) {
      dispatch({ type: "failure", request, conversationId: null });
      return;
    }
    void progress(target).then(
      ({ conversationId, timeline, readError }) =>
        dispatch(
          readError !== null
            ? { type: "failure", request, conversationId }
            : { type: "success", request, data: { conversationId, timeline } },
        ),
      () => dispatch({ type: "failure", request, conversationId: null }),
    );
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    let previous = board.snapshot().data;
    const stop = board.subscribe(() => {
      const data = board.snapshot().data;
      if (data === previous) return;
      const before = previous;
      previous = data;
      if (state.kind === "closed") return;
      const { target } = state;
      const shown = (listing: InboxResponse | null) =>
        listing?.columns
          .flatMap((column) =>
            column.cards.filter((card) => card.id === target.id && hasProgress(column.name, card)),
          )
          .at(0);
      const card = shown(data);
      const last = shown(before);
      if (
        board.readByPoll() &&
        card !== undefined &&
        card.progress === last?.progress &&
        card.tree?.task === last.tree?.task
      )
        return;
      dispatch({ type: "update", available: card !== undefined });
    });
    return () => {
      stop();
      listeners.delete(listener);
      if (!listeners.size) dispatch({ type: "navigate" });
    };
  }
  return { subscribe, snapshot: () => state, dispatch };
}

function isMergeRow(card: InboxCard, column: ColumnName): boolean {
  if (column !== "merge") return false;
  if (card.section === null) return true;
  return (
    card.section === "working" &&
    (card.merge?.state === "queued" || card.prMerge?.state === "creating")
  );
}

function CreatingRowStatus({ motion, schedule }: { motion: MotionPreference; schedule: Schedule }) {
  const reduced = useSyncExternalStore(motion.subscribe, motion.snapshot);
  return (
    <span className="text-doing">
      <span aria-hidden="true" className="inline-block w-[1em] text-center">
        <WorkingMark still={reduced} schedule={schedule} />
      </span>{" "}
      PR を作っています…
    </span>
  );
}

function rowStatus(
  card: InboxCard,
  column: ColumnName,
  now: number,
  runnerConnected: boolean,
  motion: MotionPreference,
  schedule: Schedule,
) {
  const mergeRow = isMergeRow(card, column);
  if (mergeRow && card.merge?.state === "merging") {
    return {
      primary: (
        <>
          <b className="text-[13px] text-doing">マージ中</b>{" "}
          {mergeElapsed(card.merge.startedAt, now)} ·{" "}
          {mergePhaseText(card.merge.phase, card.merge.issue)}
        </>
      ),
      secondary: null,
    };
  }
  if (mergeRow && card.merge?.state === "queued") {
    return {
      primary: <span className="text-muted">マージ待ち ({card.merge.position}番目)</span>,
      secondary: null,
    };
  }
  if (mergeRow && card.prMerge?.state === "creating") {
    return {
      primary: <CreatingRowStatus motion={motion} schedule={schedule} />,
      secondary: null,
    };
  }
  if (mergeRow && card.merge?.state === "failed") {
    const status = cardStatus({ ...card, threadAnswers: 0 }, column, now, runnerConnected);
    return {
      primary: <span className="text-muted">{status}</span>,
      secondary: "マージに失敗しました",
    };
  }
  const busy =
    card.reason === "working" ||
    (column === "implement" && card.reason === "background_waiting") ||
    (column === "done" && card.sign === "working");
  if (busy && card.activity) {
    const { stageLabel, lastAction } = card.activity;
    const workTime =
      card.workTime === null ? null : formatWorkTime(card.workTime, now, runnerConnected);
    const detail =
      column === "implement"
        ? (card.tree?.task ?? workTime)
        : [workTime, lastAction].filter(Boolean).join(" · ");
    return {
      primary: (
        <>
          <b className="text-[13px] text-doing">{stageLabel}</b>
          {detail ? <> {detail}</> : null}
        </>
      ),
      secondary: card.pullRequests,
    };
  }
  const status =
    column === "merge" && card.section !== null
      ? card.status
      : cardStatus({ ...card, threadAnswers: 0 }, column, now, runnerConnected);
  if (card.reason === "pr_waiting")
    return {
      primary: <span className="text-muted">○ {card.pullRequests ?? status}</span>,
      secondary: null,
    };
  if (card.section === "instruction" && card.prMerge?.state === "waiting_human")
    return {
      primary: <span className="text-wait">{card.prMerge.reason ?? status}</span>,
      secondary: card.pullRequests,
    };
  if (card.section === "instruction" && card.pullRequests !== null)
    return {
      primary: <span className="text-wait">{card.pullRequests}</span>,
      secondary: status,
    };
  if (card.section === "decision")
    return {
      primary: <span className="text-wait">{status}</span>,
      secondary: card.pullRequests,
    };
  if (card.section === "instruction")
    return {
      primary: <span className="text-ink">{status}</span>,
      secondary: null,
    };
  if (column === "done") {
    const secondary = [
      card.status === "PR を残して取り下げの会話" || card.status === "PR を残して完了にした会話"
        ? card.status
        : null,
      card.pullRequests,
    ]
      .filter((value): value is string => value !== null)
      .join(" · ");
    return {
      primary: <span className="text-muted">{status}</span>,
      secondary: secondary || null,
    };
  }
  return {
    primary: <span className="text-muted">{status}</span>,
    secondary: card.pullRequests,
  };
}

function selectedPlan(timeline: Timeline | null | undefined) {
  if (!timeline) return null;
  const tree = timeline.trees.find((t) => t.id === timeline.defaultTreeId) ?? timeline.trees.at(-1);
  if (!tree) return null;
  const rows = taskRows(timeline, tree.id);
  if (!rows.length) return null;
  const tasks = rows.length > 1 ? rows.filter((row) => row.depth > 0) : rows;
  const active = tasks.find(
    ({ task, depth }, i) => task.status === "in_progress" && (tasks[i + 1]?.depth ?? 0) <= depth,
  );
  return {
    progress: tree.completed * 100,
    tree: { task: active?.task.title ?? null, startedAt: tree.startedAt },
    tasks,
  };
}

export const taskTones = {
  pending: "text-muted",
  in_progress: "text-doing",
  completed: "text-done",
  blocked: "text-wait",
};

function revealStart(element: HTMLElement | null) {
  const main = element?.closest("main");
  if (!main || !element) return;
  const hidden = element.getBoundingClientRect().bottom - main.getBoundingClientRect().bottom;
  if (hidden > 0) main.scrollTop += hidden;
}

function TaskPanel({
  title,
  state,
  plan,
  dispatch,
}: {
  title: string;
  state: TaskState;
  plan: ReturnType<typeof selectedPlan>;
  dispatch: (event: TaskEvent) => void;
}) {
  const failed = state.kind === "failed";
  const message = failed
    ? timelineFailure(plan !== null)
    : plan
      ? null
      : state.kind === "loading" && !state.data
        ? "タスクを読み込んでいます"
        : "タスクの木はまだありません。";
  return (
    <div className="bg-accent/[4%] py-2 pr-4 pl-5">
      {message ? (
        <div ref={revealStart} className="flex items-center gap-2 text-[13px] text-muted">
          <span className="flex-1" role="status">
            {message}
          </span>
          {failed ? (
            <button
              type="button"
              className="h-11 px-2 font-bold text-accent"
              onClick={() => dispatch({ type: "retry" })}
            >
              再読み込み
            </button>
          ) : null}
        </div>
      ) : null}
      {plan ? (
        <ol aria-label={`${title}のタスク`}>
          {plan.tasks.map(({ task, depth }, index) => {
            const status = taskStates[task.status];
            const tone = taskTones[task.status];
            return (
              <li
                key={task.id}
                ref={index === 0 ? revealStart : undefined}
                className={`phone-task ${task.status === "in_progress" ? "font-bold text-ink" : "text-muted"}`}
                style={{ marginLeft: Math.min(36, Math.max(0, depth - 1) * 12) }}
              >
                <span className={`text-center text-[15px] ${tone}`} aria-hidden="true">
                  {status.mark}
                </span>
                <span className="line-clamp-2 min-w-0 wrap-anywhere">{task.title}</span>
                <span className={`text-xs ${tone}`}>{status.label}</span>
                <span className="text-right text-xs">{shownPercent(task.completed * 100)}%</span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

function CardRow({
  listed: { card, column },
  now,
  navigation,
  showProject,
  runnerConnected,
  state,
  dispatch,
  motion,
  schedule,
}: {
  listed: Listed;
  now: number;
  navigation: Pick<PhoneNavigation, "open">;
  showProject: boolean;
  runnerConnected: boolean;
  state: TaskState;
  dispatch: (event: TaskEvent) => void;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const open =
    hasProgress(column, card) &&
    state.kind !== "closed" &&
    state.target.kind === "conversation" &&
    state.target.id === card.id;
  const plan = open ? selectedPlan(state.data?.timeline) : null;
  const lastResult = state.kind === "loading" ? state.previous : state.kind;
  const display =
    plan && lastResult === "shown" ? { ...card, progress: plan.progress, tree: plan.tree } : card;
  const value = hasProgress(column, card) ? display.progress : null;
  const shown = value === null ? null : shownPercent(value);
  const status = rowStatus(display, column, now, runnerConnected, motion, schedule);
  const startedAt = display.tree?.startedAt;
  const elapsed =
    startedAt == null ? "" : `${formatStageElapsed(startedAt, { now: () => now })}経過`;
  const sign =
    card.section === "decision"
      ? { mark: "?", tone: "text-wait" }
      : card.section === "instruction"
        ? { mark: "›", tone: "text-accent" }
        : null;
  return (
    <div className="border-b border-line bg-surface">
      <WorkLink
        {...openTarget(card)}
        navigation={navigation}
        title={card.title}
        sign={sign}
        unread={card.unread && (card.section === "decision" || card.section === "instruction")}
        updated={column === "done" ? null : formatElapsed(card.lastActivityAt, { now: () => now })}
        updatePrefix={
          column !== "done" &&
          card.section === "working" &&
          card.reason !== "pr_waiting" &&
          !isMergeRow(card, column)
        }
        project={showProject ? card.project.name : null}
        answers={card.threadAnswers}
        secondary={status.secondary}
        secondaryTone={
          column === "merge" && card.section === null && card.merge?.state === "failed"
            ? "wait"
            : undefined
        }
        withProgress={shown !== null}
        scheduleMark={
          card.sign !== "done" && (card.scheduleTaskCount ?? 0) > 0 ? (
            <span
              role="img"
              aria-label={`定期タスク ${card.scheduleTaskCount} 件`}
              className="nf shrink-0 text-muted"
              style={{ fontSize: 13 }}
            >
              <NfIcon name="clock" size={13} />
            </span>
          ) : null
        }
      >
        {status.primary}
      </WorkLink>
      {shown !== null ? (
        <button
          type="button"
          className="phone-meter text-left text-accent"
          aria-expanded={open}
          aria-label={`${card.title}のタスク、計画全体 ${shown}%${elapsed ? "、" + elapsed : ""}${open ? "、閉じる" : ""}`}
          onClick={() =>
            dispatch(
              open
                ? { type: "close" }
                : { type: "open", target: { kind: "conversation", id: card.id } },
            )
          }
        >
          <b>{shown}%</b>
          <span
            role="progressbar"
            aria-label="計画全体"
            aria-valuenow={shown}
            className="h-1.5 rounded-full bg-sel"
          >
            <span className="block h-full rounded-full bg-accent" style={{ width: `${shown}%` }} />
          </span>
          <span className="text-right text-xs text-muted">{elapsed}</span>
          <span className="flex items-center justify-end gap-1 text-[13px] font-bold">
            {open ? "閉じる" : "タスク"}
            <NfIcon name={open ? "chevron_up" : "chevron_down"} size={12} />
          </span>
        </button>
      ) : null}
      {open ? <TaskPanel title={card.title} state={state} plan={plan} dispatch={dispatch} /> : null}
    </div>
  );
}

function Sections({
  board,
  progress,
  data,
  now,
  navigation,
  showProject,
  runnerConnected,
  sectionStore,
  screen,
  expandClosed,
  motion,
  schedule,
}: {
  board: ListingResource<InboxResponse>;
  progress: ProgressApi | undefined;
  data: InboxResponse;
  now: number;
  navigation: Pick<PhoneNavigation, "open">;
  showProject: boolean;
  runnerConnected: boolean;
  sectionStore: SectionStore;
  screen: string;
  expandClosed: () => Promise<void>;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const tasks = useMemo(() => createListTasks(board, progress), [board, progress]);
  const state = useSyncExternalStore(tasks.subscribe, tasks.snapshot);
  const sections = inboxSections(data);
  const [open, setOpen] = useState<Record<SectionKind, boolean>>(() => ({
    urgent: sectionStore.isOpen(screen, "urgent"),
    working: sectionStore.isOpen(screen, "working"),
    merge: sectionStore.isOpen(screen, "merge"),
    done: sectionStore.isOpen(screen, "done"),
  }));
  const toggle = (kind: SectionKind) => {
    const next = !open[kind];
    sectionStore.setOpen(screen, kind, next);
    setOpen((current) => ({ ...current, [kind]: next }));
  };
  const row = (listed: Listed) => (
    <CardRow
      key={listed.card.key}
      listed={listed}
      now={now}
      navigation={navigation}
      showProject={showProject}
      runnerConnected={runnerConnected}
      state={state}
      dispatch={tasks.dispatch}
      motion={motion}
      schedule={schedule}
    />
  );
  const urgent = sectionDisplay("urgent", {
    count: sections.urgent.length,
    collapsed: !open.urgent,
  });
  const working = sectionDisplay("working", {
    count: sections.working.length,
    collapsed: !open.working,
  });
  const merge = sectionDisplay("merge", {
    count: sections.merge.length,
    collapsed: !open.merge,
  });
  const done = sectionDisplay("done", {
    count: sections.done.length,
    total: sections.doneTotal,
    collapsed: !open.done,
  });
  const work = sections.working.filter(({ card }) => card.reason !== "pr_waiting").length;
  const prWait = sections.working.length - work;
  const sub = [work > 0 ? `作業 ${work}` : "", prWait > 0 ? `PR 待ち ${prWait}` : ""]
    .filter(Boolean)
    .join("・");
  return (
    <>
      <Section
        title="要対応"
        icon="decision"
        count={urgent.count}
        open={urgent.rows}
        onToggle={() => toggle("urgent")}
        empty={urgent.emptyNote ? "要対応はありません" : undefined}
      >
        {sections.urgent.map(row)}
      </Section>
      <Section
        title="進行中"
        icon="working"
        sub={sub}
        count={working.count}
        open={working.rows}
        onToggle={() => toggle("working")}
      >
        {sections.working.map(row)}
      </Section>
      <Section
        title="マージ承認"
        icon="waiting"
        count={merge.count}
        open={merge.rows}
        onToggle={() => toggle("merge")}
      >
        {sections.merge.map(row)}
      </Section>
      <Section
        title="完了"
        icon="done"
        count={done.count}
        open={done.rows}
        onToggle={() => toggle("done")}
        more={done.more > 0 ? { count: done.more, onPress: () => void expandClosed() } : undefined}
      >
        {sections.done.map(row)}
      </Section>
    </>
  );
}

function ListingState({
  loading,
  error,
  navigation,
  onReload,
}: {
  loading: boolean;
  error: { code: string; message: string } | null;
  navigation: Pick<PhoneNavigation, "replace">;
  onReload: () => void;
}) {
  if (error)
    return (
      <ScreenMessage
        message={error.code === "not_found" ? notFoundMessage : error.message}
        navigation={navigation}
        onReload={onReload}
      />
    );
  return loading ? (
    <p role="status" className="p-4 text-[13px] text-muted">
      読み込んでいます
    </p>
  ) : null;
}

export function InboxScreen({
  inbox,
  progress,
  navigation,
  actions,
  header,
  sectionStore,
  expandClosed,
  motion,
  schedule,
}: {
  inbox: Pick<InboxStore, "inbox" | "runnerConnected" | "subscribeRunner">;
  navigation: PhoneNavigation;
  actions?: ReactNode;
  progress?: ProgressApi;
  header?: ReactNode;
  sectionStore: SectionStore;
  expandClosed: () => Promise<void>;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const state = useSyncExternalStore(inbox.inbox.subscribe, inbox.inbox.snapshot);
  const runnerConnected = useSyncExternalStore(inbox.subscribeRunner, inbox.runnerConnected);
  return (
    <>
      <TopBar title="一覧" actions={actions} />
      <main className="phone-work-list flex-1 overflow-y-auto">
        {header}
        {state.data ? (
          <Sections
            board={inbox.inbox}
            progress={progress}
            data={state.data}
            now={state.now}
            navigation={navigation}
            showProject
            runnerConnected={runnerConnected}
            sectionStore={sectionStore}
            screen="inbox"
            expandClosed={expandClosed}
            motion={motion}
            schedule={schedule}
          />
        ) : (
          <ListingState
            loading={state.loading}
            error={state.error}
            navigation={navigation}
            onReload={() => void inbox.inbox.refresh()}
          />
        )}
      </main>
    </>
  );
}

export function ProjectsScreen({
  inbox,
  navigation,
  actions,
}: {
  inbox: Pick<InboxStore, "projects">;
  navigation: PhoneNavigation;
  actions?: ReactNode;
}) {
  const state = useSyncExternalStore(inbox.projects.subscribe, inbox.projects.snapshot);
  return (
    <>
      <TopBar title="プロジェクト" actions={actions} />
      <main className="flex-1 overflow-y-auto">
        {state.data ? (
          state.data.projects.map((project) => (
            <LinkRow
              key={project.id}
              url={`/projects/${encodeURIComponent(project.id)}`}
              navigation={navigation}
              first={{
                title: project.name,
                ...(project.counts.decision > 0
                  ? { aside: `判断待ち ${project.counts.decision}` }
                  : {}),
              }}
              second={<RowStatus text={`会話 ${project.conversationTotal} 件`} />}
            />
          ))
        ) : (
          <ListingState
            loading={state.loading}
            error={state.error}
            navigation={navigation}
            onReload={() => void inbox.projects.refresh()}
          />
        )}
      </main>
    </>
  );
}

export function ProjectScreen({
  inbox,
  progress,
  id,
  navigation,
  actions,
  sectionStore,
  expandClosed,
  motion,
  schedule,
}: {
  inbox: Pick<InboxStore, "board" | "projects" | "runnerConnected" | "subscribeRunner">;
  id: string;
  navigation: PhoneNavigation;
  actions?: ReactNode;
  progress?: ProgressApi;
  sectionStore: SectionStore;
  expandClosed: () => Promise<void>;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const board = inbox.board(id);
  const state = useSyncExternalStore(board.subscribe, board.snapshot);
  const projects = useSyncExternalStore(inbox.projects.subscribe, inbox.projects.snapshot);
  const runnerConnected = useSyncExternalStore(inbox.subscribeRunner, inbox.runnerConnected);
  const name = projects.data?.projects.find((project) => project.id === id)?.name ?? "プロジェクト";
  const { listed } = inboxSections(state.data);
  const empty = listed.length === 0;
  return (
    <>
      <TopBar title={name} onBack={navigation.back} actions={actions} />
      <main className="phone-work-list flex-1 overflow-y-auto">
        {!state.data ? (
          <ListingState
            loading={state.loading}
            error={state.error}
            navigation={navigation}
            onReload={() => void board.refresh()}
          />
        ) : empty ? (
          <p className="p-4 text-[13px] text-muted">
            会話はありません。右上の + で会話を始めます。
          </p>
        ) : (
          <Sections
            board={board}
            progress={progress}
            data={state.data}
            now={state.now}
            navigation={navigation}
            showProject={false}
            runnerConnected={runnerConnected}
            sectionStore={sectionStore}
            screen={`project:${id}`}
            expandClosed={expandClosed}
            motion={motion}
            schedule={schedule}
          />
        )}
      </main>
    </>
  );
}

function searchKind(result: SearchResult): string {
  if (result.kind === "thread") return "スレッド";
  if (result.stage !== null && isEndedStage(result.stage))
    return `会話 · ${conversationStageLabels[result.stage]}`;
  return "会話";
}

function searchUrl(result: SearchResult): string {
  if (result.kind === "thread")
    return `/conversations/${encodeURIComponent(result.parentId)}?thread=${encodeURIComponent(result.id)}`;
  return `/conversations/${encodeURIComponent(result.id)}`;
}

function searchScheduleMark(result: SearchResult) {
  const count = result.scheduleTaskCount ?? 0;
  if (result.kind !== "chat" || isEndedStage(result.stage) || count <= 0) return null;
  return (
    <span
      role="img"
      aria-label={`定期タスク ${count} 件`}
      className="nf shrink-0 text-muted"
      style={{ fontSize: 13 }}
    >
      <NfIcon name="clock" size={13} />
    </span>
  );
}

function SearchResults({
  query,
  search,
  projectName,
  navigation,
  now,
  onPreview,
}: {
  query: string;
  search: (query: string) => Promise<{ results: SearchResult[] }>;
  projectName: (id: string) => string;
  navigation: PhoneNavigation;
  now: () => number;
  onPreview: (result: SearchResult) => void;
}) {
  const { data, error } = useSWR(["phone-search", query], ([, value]) => search(value));
  if (error) return <p className="p-4 text-[13px] text-wait">{(error as Error).message}</p>;
  if (!data) return null;
  if (data.results.length === 0)
    return <p className="p-4 text-[13px] text-muted">「{query}」を含む会話はありません</p>;
  const terms = searchTerms(query);
  return data.results.map((result) => (
    <LinkRow
      key={`${result.type}:${result.id}`}
      url={searchUrl(result)}
      navigation={navigation}
      first={{
        title: (
          <>
            {result.kind === "thread" ? "スレッド: " : ""}
            <HighlightedText text={result.title} terms={terms} />
          </>
        ),
        aside: formatElapsed(result.lastActivityAt, { now }),
      }}
      scheduleMark={searchScheduleMark(result)}
      second={
        <>
          <RowStatus text={searchKind(result)} />
          <RowProject name={projectName(result.projectId)} />
        </>
      }
      action={
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-lg border border-accent px-3 text-[13px] font-bold text-accent"
          onClick={() => onPreview(result)}
        >
          プレビュー
        </button>
      }
    />
  ));
}

export function SearchScreen({
  query,
  search,
  preview,
  inbox,
  navigation,
  now,
}: {
  query: string;
  search: (query: string) => Promise<{ results: SearchResult[] }>;
  preview: (id: string, signal?: AbortSignal) => Promise<ConversationHistory>;
  inbox: Pick<InboxStore, "projects">;
  navigation: PhoneNavigation;
  now: () => number;
}) {
  const projects = useSyncExternalStore(inbox.projects.subscribe, inbox.projects.snapshot);
  const projectName = (id: string) =>
    projects.data?.projects.find((project) => project.id === id)?.name ?? "";
  const term = query.trim();
  const sheet = useSyncExternalStore(navigation.subscribe, navigation.sheet);
  const [previewing, setPreviewing] = useState<SearchResult | null>(null);
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setPreviewing(null);
  }
  const closePreview = () => {
    setPreviewing(null);
    if (navigation.sheet() === "search-preview") navigation.closeSheet();
  };
  const shown = previewing && sheet === "search-preview" ? previewing : null;
  return (
    <>
      <TopBar title="検索" />
      <div className="shrink-0 border-b border-line bg-surface p-2">
        <input
          data-1p-ignore=""
          type="search"
          aria-label="探す語"
          defaultValue={query}
          className="h-11 w-full rounded border border-line px-3 text-base"
          onChange={(event) => {
            setPreviewing(null);
            navigation.replaceClosingSheet(
              event.target.value
                ? `/search?${new URLSearchParams({ q: event.target.value })}`
                : "/search",
            );
          }}
        />
      </div>
      <main className="flex-1 overflow-y-auto">
        {term ? (
          <SearchResults
            query={term}
            search={search}
            projectName={projectName}
            navigation={navigation}
            now={now}
            onPreview={(result) => {
              setPreviewing(result);
              navigation.openSheet("search-preview");
            }}
          />
        ) : (
          <p className="p-4 text-[13px] text-muted">会話の題名や本文から探します</p>
        )}
      </main>
      {shown ? (
        <SearchPreviewSheet
          target={{
            id: shown.id,
            title: searchTitleText(shown),
            terms: searchTerms(term),
          }}
          load={preview}
          onOpen={() => {
            setPreviewing(null);
            navigation.open(searchUrl(shown));
          }}
          onClose={closePreview}
          onOpenImages={navigation.openViewer}
        />
      ) : null}
    </>
  );
}
