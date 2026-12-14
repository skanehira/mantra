import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import useSWR from "swr";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import { compareInboxRows } from "../../../shared/inbox/order";
import type { ColumnName, InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import type { IssueState } from "../../../shared/issue/state";
import { cardStatus } from "../../components/board/inbox-board";
import { formatStageElapsed } from "../../../shared/activity/stage";
import type { Timeline } from "../../../shared/progress/schema";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { percent, taskRows, taskStates, timelineFailure } from "../../lib/timeline-lines";
import type { InboxStore, ListingResource } from "../../lib/inbox-store";
import { transitionTasks, type TaskEvent, type TaskState } from "../list-tasks/transition";
import type { SearchResult } from "../../lib/lifecycle/api";
import { openTarget } from "../open-target";
import {
  LinkRow,
  WorkLink,
  notFoundMessage,
  RowProject,
  RowStatus,
  ScreenMessage,
  Section,
  TopBar,
} from "../parts";
import type { PhoneNavigation } from "../routes";
import "./ListScreens.css";

type Listed = { card: InboxCard; column: ColumnName };
const sectionTitles = { decision: "判断待ち", instruction: "指示待ち", working: "作業中" } as const;
const stageHeadings: [ColumnName, string][] = [
  ["prepare", "精査・設計"],
  ["waiting", "実装待ち"],
  ["implementing", "実装中"],
  ["draft", "下書き"],
];
export const issueStates: Record<IssueState, string> = {
  draft: "下書き",
  triage: "精査待ち",
  design: "設計待ち",
  design_review: "設計レビュー",
  ready: "実装待ち",
  implementing: "実装中",
  stopped: "停止中",
  done: "完了",
  withdrawn: "取り下げ",
};

export function inboxSections(data: InboxResponse | null) {
  const listed = (data?.columns ?? []).flatMap((column) =>
    column.cards.map((card) => ({ card, column: column.name })),
  );
  const section = (name: keyof typeof sectionTitles) =>
    listed
      .filter(({ card }) => card.section === name)
      .sort((a, b) => compareInboxRows(a.card, b.card));
  return {
    listed,
    decision: section("decision"),
    instruction: section("instruction"),
    working: section("working"),
  };
}

function hasProgress(column: ColumnName, card: InboxCard) {
  return column === "implementing" && card.waitingAlive !== false && card.progress !== null;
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
            column.cards.filter(
              (card) =>
                card.id === target.id &&
                card.kind === target.kind &&
                hasProgress(column.name, card),
            ),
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

function rowStatus(card: InboxCard, column: ColumnName, now: number) {
  if (card.waitingAlive === false) return <span className="text-wait">{card.status}</span>;
  const busy =
    card.reason === "working" ||
    (column === "implementing" && card.reason === "background_waiting");
  if (busy && card.activity) {
    const { stageLabel, stageStartedAt, lastAction } = card.activity;
    const elapsed = formatStageElapsed(stageStartedAt, { now: () => now });
    return (
      <>
        <b className="text-[13px] text-doing">{stageLabel}</b>{" "}
        {column === "implementing" ? (card.tree?.task ?? elapsed) : `${elapsed} · ${lastAction}`}
      </>
    );
  }
  const status = cardStatus({ ...card, threadAnswers: 0 }, column, now);
  return <span className={card.section === "decision" ? "text-wait" : "text-muted"}>{status}</span>;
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
                <span className="text-right text-xs">{percent(task.completed)}</span>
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
  state,
  dispatch,
}: {
  listed: Listed;
  now: number;
  navigation: Pick<PhoneNavigation, "open">;
  showProject: boolean;
  state: TaskState;
  dispatch: (event: TaskEvent) => void;
}) {
  const open =
    hasProgress(column, card) &&
    state.kind !== "closed" &&
    state.target.kind === card.kind &&
    state.target.id === card.id;
  const plan = open ? selectedPlan(state.data?.timeline) : null;
  const lastResult = state.kind === "loading" ? state.previous : state.kind;
  const display =
    plan && lastResult === "shown" ? { ...card, progress: plan.progress, tree: plan.tree } : card;
  const value = hasProgress(column, card) ? display.progress : null;
  const startedAt = display.tree?.startedAt;
  const elapsed =
    startedAt == null ? "" : `${formatStageElapsed(startedAt, { now: () => now })}経過`;
  return (
    <div className="border-b border-line bg-surface">
      <WorkLink
        {...openTarget(card)}
        navigation={navigation}
        title={card.title}
        unread={card.unread}
        updated={formatElapsed(card.lastActivityAt, { now: () => now })}
        project={showProject ? card.project.name : null}
        answers={card.threadAnswers}
        withProgress={value !== null}
      >
        {rowStatus(display, column, now)}
      </WorkLink>
      {value !== null ? (
        <button
          type="button"
          className="phone-meter text-left text-accent"
          aria-expanded={open}
          aria-label={`${card.title}のタスク、計画全体 ${value.toFixed(2)}%${elapsed ? "、" + elapsed : ""}${open ? "、閉じる" : ""}`}
          onClick={() =>
            dispatch(
              open ? { type: "close" } : { type: "open", target: { kind: card.kind, id: card.id } },
            )
          }
        >
          <b>{value.toFixed(2)}%</b>
          <span
            role="progressbar"
            aria-label="計画全体"
            aria-valuenow={value}
            className="h-1.5 rounded-full bg-sel"
          >
            <span className="block h-full rounded-full bg-accent" style={{ width: `${value}%` }} />
          </span>
          <span className="text-right text-xs text-muted">{elapsed}</span>
          <span className="flex items-center justify-end gap-1 text-[13px] font-bold">
            {open ? "閉じる" : "タスク"}
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
              <path
                d={open ? "M1.5 8L6 3.5 10.5 8" : "M1.5 4L6 8.5 10.5 4"}
                stroke="currentColor"
                fill="none"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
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
}: {
  board: ListingResource<InboxResponse>;
  progress: ProgressApi | undefined;
  data: InboxResponse;
  now: number;
  navigation: Pick<PhoneNavigation, "open">;
  showProject: boolean;
}) {
  const tasks = useMemo(() => createListTasks(board, progress), [board, progress]);
  const state = useSyncExternalStore(tasks.subscribe, tasks.snapshot);
  const sections = inboxSections(data);
  const row = (listed: Listed) => (
    <CardRow
      key={listed.card.key}
      listed={listed}
      now={now}
      navigation={navigation}
      showProject={showProject}
      state={state}
      dispatch={tasks.dispatch}
    />
  );
  return (
    <>
      {(["decision", "instruction", "working"] as const).map((name) => (
        <Section
          key={name}
          title={sectionTitles[name]}
          icon={name}
          empty={`${sectionTitles[name]}はありません`}
        >
          {sections[name].map(row)}
        </Section>
      ))}
      {!showProject
        ? stageHeadings.map(([column, title]) => {
            const rows = sections.listed.filter(
              (item) => item.column === column && item.card.section === null,
            );
            return rows.length ? (
              <Section key={column} title={title} empty="">
                {rows.map(row)}
              </Section>
            ) : null;
          })
        : null}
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
}: {
  inbox: Pick<InboxStore, "inbox">;
  navigation: PhoneNavigation;
  actions?: ReactNode;
  progress?: ProgressApi;
  header?: ReactNode;
}) {
  const state = useSyncExternalStore(inbox.inbox.subscribe, inbox.inbox.snapshot);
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
              second={
                <RowStatus
                  text={`会話 ${project.conversations.length} 件 · issue ${project.issues.length} 件${project.flowPaused ? " · 自動の処理は止めている" : ""}`}
                />
              }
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
}: {
  inbox: Pick<InboxStore, "board" | "projects">;
  id: string;
  navigation: PhoneNavigation;
  actions?: ReactNode;
  progress?: ProgressApi;
}) {
  const board = inbox.board(id);
  const state = useSyncExternalStore(board.subscribe, board.snapshot);
  const projects = useSyncExternalStore(inbox.projects.subscribe, inbox.projects.snapshot);
  const name = projects.data?.projects.find((project) => project.id === id)?.name ?? "プロジェクト";
  const { listed } = inboxSections(state.data);
  const empty = listed.every(({ column }) => column === "done");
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
            会話も issue もありません。右上の + で会話を始めます。
          </p>
        ) : (
          <Sections
            board={board}
            progress={progress}
            data={state.data}
            now={state.now}
            navigation={navigation}
            showProject={false}
          />
        )}
      </main>
    </>
  );
}

function searchKind(result: SearchResult): string {
  if (result.type === "issue") return `#${result.number} · ${issueStates[result.state]}`;
  if (result.kind === "thread") return "スレッド";
  return result.closedAt === null ? "会話" : "会話 · 閉じた";
}

function searchUrl(result: SearchResult): string {
  if (result.type === "issue") return `/issues/${encodeURIComponent(result.id)}`;
  if (result.kind === "thread")
    return `/conversations/${encodeURIComponent(result.parentId)}?thread=${encodeURIComponent(result.id)}`;
  return `/conversations/${encodeURIComponent(result.id)}`;
}

function SearchResults({
  query,
  search,
  projectName,
  navigation,
  now,
}: {
  query: string;
  search: (query: string) => Promise<{ results: SearchResult[] }>;
  projectName: (id: string) => string;
  navigation: PhoneNavigation;
  now: () => number;
}) {
  const { data, error } = useSWR(["phone-search", query], () => search(query));
  if (error) return <p className="p-4 text-[13px] text-wait">{(error as Error).message}</p>;
  if (!data) return null;
  if (data.results.length === 0)
    return <p className="p-4 text-[13px] text-muted">「{query}」を含む issue と会話はありません</p>;
  return data.results.map((result) => (
    <LinkRow
      key={`${result.type}:${result.id}`}
      url={searchUrl(result)}
      navigation={navigation}
      first={{ title: result.title, aside: formatElapsed(result.lastActivityAt, { now }) }}
      second={
        <>
          <RowStatus text={searchKind(result)} />
          <RowProject name={projectName(result.projectId)} />
        </>
      }
    />
  ));
}

export function SearchScreen({
  query,
  search,
  inbox,
  navigation,
  now,
}: {
  query: string;
  search: (query: string) => Promise<{ results: SearchResult[] }>;
  inbox: Pick<InboxStore, "projects">;
  navigation: PhoneNavigation;
  now: () => number;
}) {
  const projects = useSyncExternalStore(inbox.projects.subscribe, inbox.projects.snapshot);
  const projectName = (id: string) =>
    projects.data?.projects.find((project) => project.id === id)?.name ?? "";
  const term = query.trim();
  return (
    <>
      <TopBar title="検索" />
      <div className="shrink-0 border-b border-line bg-surface p-2">
        <input
          type="search"
          aria-label="探す語"
          defaultValue={query}
          className="h-11 w-full rounded border border-line px-3 text-base"
          onChange={(event) =>
            navigation.replace(
              event.target.value
                ? `/search?${new URLSearchParams({ q: event.target.value })}`
                : "/search",
            )
          }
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
          />
        ) : (
          <p className="p-4 text-[13px] text-muted">
            issue の番号・題名・本文と、会話の題名から探します
          </p>
        )}
      </main>
    </>
  );
}
