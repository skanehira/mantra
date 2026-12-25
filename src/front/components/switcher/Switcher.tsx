import { useId, useSyncExternalStore } from "react";
import { allWorkspacesId } from "../../../shared/api/workspaces";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { CardSign, SwitcherResponse } from "../../../shared/inbox/schema";
import { agentNames } from "../../../shared/agent";
import type { BufferController, FeatureModal } from "../../buffer/controller";
import type { SplitDirection } from "../../buffer/window-layout";
import { projectColor } from "../../lib/project-color";
import type { SwitcherApi } from "../../lib/switcher/api";
import {
  buildCandidates,
  kindFilters,
  mergeOrder,
  orderCandidates,
  planOpen,
  planSplitOpen,
  visibleCandidates,
  type Candidate,
  type KindFilter,
  type OpenPlan,
} from "../../lib/switcher/candidates";
import type { RecentLog } from "../../lib/switcher/recent";
import {
  initialSwitcher,
  stepSwitcher,
  type SwitcherEvent,
  type SwitcherPhase,
} from "../../lib/switcher/transition";
import { WorkingMark, type MotionPreference, type Schedule } from "../working-line";

export type SwitcherCache = { response: SwitcherResponse | null; readAt: number };
export type SwitcherShown = {
  workspaceId: string;
  workspaceName: string;
  focusedSplitId: string;
  current: readonly { key: string; splitId: string }[];
};
export type SwitcherDeps = {
  api: SwitcherApi;
  cache: SwitcherCache;
  recent: RecentLog;
  now: () => number;
  shown: () => SwitcherShown;
  open: (plan: OpenPlan, candidate: Candidate) => void;
  subscribeUpdates: (receive: () => void) => () => void;
  watchResize: (receive: () => void) => () => void;
  motion: MotionPreference;
  schedule: Schedule;
};
type View = {
  phase: SwitcherPhase;
  query: string;
  kind: KindFilter;
  order: Candidate[];
  ordered: boolean;
  selected: string | null;
  updateFailed: boolean;
  readAt: number;
  shown: SwitcherShown;
  current: ReadonlySet<string>;
  owners: ReadonlyMap<string, string>;
};

const kindNames: Record<KindFilter, string> = {
  conversation: "会話",
  workspace: "ワークスペース",
  project: "プロジェクト",
};
const signs: Partial<Record<CardSign, { mark: string; tone: string; word: string }>> = {
  decision: { mark: "?", tone: "text-wait", word: "判断待ち" },
  instruction: { mark: "›", tone: "text-accent", word: "指示待ち" },
  working: { mark: "✻", tone: "text-doing", word: "作業中" },
  waiting: { mark: "○", tone: "text-muted", word: "待ち" },
};
const counted = ["decision", "instruction", "working"] as const;

export class SwitcherWindow {
  readonly modal: FeatureModal;
  readonly motion: MotionPreference;
  readonly schedule: Schedule;
  private readonly controller: BufferController;
  private readonly deps: SwitcherDeps;
  private machine = initialSwitcher;
  private state: View;
  private readonly watches = new Set<() => void>();
  private request: AbortController | null = null;
  private nextRequest = 0;
  private stops: (() => void)[] = [];
  search: HTMLInputElement | null = null;
  list: HTMLElement | null = null;

  constructor(controller: BufferController, deps: SwitcherDeps) {
    this.controller = controller;
    this.deps = deps;
    this.motion = deps.motion;
    this.schedule = deps.schedule;
    const shown = deps.shown();
    this.state = {
      phase: "closed",
      query: "",
      kind: "conversation",
      order: [],
      ordered: false,
      selected: null,
      updateFailed: false,
      readAt: 0,
      shown,
      current: new Set(),
      owners: new Map(),
    };
    this.modal = { content: <SwitcherDialog switcher={this} />, receiveKey: this.receiveKey };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.watches.add(listener);
    return () => {
      this.watches.delete(listener);
    };
  };
  private set(patch: Partial<View>) {
    this.state = { ...this.state, ...patch };
    this.watches.forEach((listener) => listener());
  }
  private step(event: SwitcherEvent) {
    const { state, effects } = stepSwitcher(this.machine, event);
    this.machine = state;
    if (effects.includes("abort")) {
      this.request?.abort();
      this.request = null;
    }
    if (effects.includes("reset")) this.reset();
    if (state.phase !== this.state.phase) this.set({ phase: state.phase });
    if (effects.includes("showUpdateFailure")) this.set({ updateFailed: true });
    if (effects.includes("reveal")) this.reveal();
    if (effects.includes("load")) void this.load();
    return effects;
  }
  visible() {
    return visibleCandidates(this.state.order, this.state.query, this.state.kind);
  }
  private firstKey() {
    return this.visible()[0]?.candidate.key ?? null;
  }
  open() {
    if (!this.controller.openModal(this.modal)) return;
    this.controller.setModalInsert(this.modal, true);
    this.stops = [
      this.controller.subscribe(() => {
        if (this.controller.snapshot().modal !== this.modal) this.dismiss("navigate");
      }),
      this.deps.subscribeUpdates(() => this.step({ kind: "update" })),
      this.deps.watchResize(() => this.step({ kind: "resize" })),
    ];
    this.step({ kind: "open", cached: this.deps.cache.response !== null });
  }
  private reset() {
    const shown = this.deps.shown();
    const current = new Set([
      `workspace:${shown.workspaceId}`,
      ...shown.current.map(({ key }) => key),
    ]);
    const owners = new Map(shown.current.map(({ key, splitId }) => [key, splitId]));
    const cached = this.deps.cache.response;
    this.set({
      query: "",
      kind: "conversation",
      shown,
      current,
      owners,
      updateFailed: false,
      readAt: this.deps.cache.readAt,
      ordered: cached !== null,
      order: cached
        ? orderCandidates(buildCandidates(cached), this.deps.recent.read(), current)
        : [],
    });
    this.set({ selected: this.firstKey() });
  }
  private async load() {
    const id = ++this.nextRequest;
    this.step({ kind: "request", id });
    if (this.machine.request !== id) return;
    const request = new AbortController();
    this.request = request;
    try {
      const response = await this.deps.api.load(request.signal);
      if (request.signal.aborted) return;
      if (this.step({ kind: "response", id }).includes("accept")) this.accept(response);
    } catch {
      if (!request.signal.aborted) this.step({ kind: "failure", id });
    }
  }
  private accept(response: SwitcherResponse) {
    const readAt = this.deps.now();
    this.deps.cache.response = response;
    this.deps.cache.readAt = readAt;
    const { order, ordered, current, selected } = this.state;
    const candidates = buildCandidates(response);
    const recent = this.deps.recent.read();
    this.set({
      order: ordered
        ? mergeOrder(
            order.map(({ key }) => key),
            candidates,
            recent,
            current,
          )
        : orderCandidates(candidates, recent, current),
      ordered: true,
      updateFailed: false,
      readAt,
    });
    const kept = this.visible().some(({ candidate }) => candidate.key === selected);
    this.set({ selected: kept ? selected : this.firstKey() });
  }
  input = (query: string) => {
    this.set({ query });
    this.set({ selected: this.firstKey() });
  };
  chooseKind = (kind: KindFilter) => {
    this.set({ kind });
    this.set({ selected: this.firstKey() });
    this.search?.focus();
  };
  private shiftKind(backwards: boolean) {
    const at = kindFilters.indexOf(this.state.kind);
    const next = (at + (backwards ? -1 : 1) + kindFilters.length) % kindFilters.length;
    this.chooseKind(kindFilters[next]!);
  }
  private move(down: boolean) {
    const rows = this.visible();
    if (!rows.length) return;
    const at = rows.findIndex(({ candidate }) => candidate.key === this.state.selected);
    const index =
      at < 0 ? (down ? 0 : rows.length - 1) : (at + (down ? 1 : -1) + rows.length) % rows.length;
    this.set({ selected: rows[index]!.candidate.key });
  }
  private reveal() {
    this.list
      ?.querySelector<HTMLElement>("[aria-selected=true]")
      ?.scrollIntoView?.({ block: "nearest" });
  }
  retry = () => {
    this.search?.focus();
    void this.load();
  };
  pick = (key: string) => {
    this.set({ selected: key });
    this.confirm();
  };
  confirm = () => {
    if (this.state.phase === "failed") {
      this.retry();
      return;
    }
    if (this.state.phase === "loading") return;
    const candidate = this.visible().find(
      ({ candidate }) => candidate.key === this.state.selected,
    )?.candidate;
    if (!candidate) return;
    const plan = planOpen(
      candidate,
      this.state.shown.workspaceId,
      this.state.current.has(candidate.key),
      this.state.owners.get(candidate.key),
      this.state.shown.focusedSplitId,
    );
    this.dismiss("close", plan.kind === "stay");
    this.deps.open(plan, candidate);
  };
  private split(direction: SplitDirection) {
    if (this.state.phase !== "shown") return;
    const candidate = this.visible().find(
      ({ candidate }) => candidate.key === this.state.selected,
    )?.candidate;
    if (!candidate) return;
    const plan = planSplitOpen(
      candidate,
      direction,
      this.state.shown.workspaceId,
      this.state.current.has(candidate.key),
      this.state.owners.get(candidate.key),
      this.state.shown.focusedSplitId,
    );
    if (!plan) return;
    this.dismiss("close", plan.kind === "stay");
    this.deps.open(plan, candidate);
  }
  close = () => this.dismiss("close", true);
  detach = () => this.dismiss("navigate");
  private dismiss(reason: "close" | "navigate", restore = false) {
    if (this.machine.phase === "closed") return;
    this.stops.forEach((stop) => stop());
    this.stops = [];
    this.step({ kind: reason });
    if (reason === "close") this.controller.closeModal(this.modal, restore);
  }
  private receiveKey = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    const { key, ctrlKey, shiftKey } = event;
    const handled = () => event.preventDefault();
    if (key === "Escape" || (ctrlKey && key === "[")) {
      handled();
      this.close();
    } else if (key === "Tab" || (ctrlKey && key.toLowerCase() === "i")) {
      handled();
      this.shiftKind(shiftKey);
    } else if (key === "ArrowDown" || (ctrlKey && key === "n")) {
      handled();
      this.move(true);
    } else if (key === "ArrowUp" || (ctrlKey && key === "p")) {
      handled();
      this.move(false);
    } else if (
      ctrlKey &&
      !shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      (key.toLowerCase() === "v" || key.toLowerCase() === "x")
    ) {
      handled();
      if (!event.repeat) this.split(key.toLowerCase() === "v" ? "horizontal" : "vertical");
    } else if (key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      handled();
      if (!event.repeat) this.confirm();
    }
  };
  elapsed(at: number) {
    return formatElapsed(at, { now: () => this.state.readAt });
  }
}

export function registerSwitcher(controller: BufferController, deps: SwitcherDeps): () => void {
  let shown: SwitcherWindow | null = null;
  const unregister = controller.actions.register({
    name: "switcher.open",
    label: "切り替えの窓を開く",
    group: "開く・戻る",
    where: "どこでも",
    run: () => {
      shown = new SwitcherWindow(controller, deps);
      shown.open();
    },
  });
  return () => {
    unregister();
    shown?.detach();
  };
}

function KindIcon({ candidate }: { candidate: Candidate }) {
  const box = "inline-flex h-5 w-5 shrink-0 items-center justify-center text-muted";
  if (candidate.kind === "conversation")
    return (
      <span role="img" aria-label="会話" className={box}>
        <svg
          viewBox="0 0 24 24"
          className="h-4 w-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M4 5h16v11H9l-5 4z" />
        </svg>
      </span>
    );
  if (candidate.kind === "project")
    return (
      <span role="img" aria-label="プロジェクト" className={box}>
        <span
          className="h-2.5 w-2.5 rounded-[2px]"
          style={{ background: projectColor(candidate.colorIndex) }}
        />
      </span>
    );
  return (
    <span role="img" aria-label="ワークスペース" className={box}>
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5" />
      </svg>
    </span>
  );
}

function Title({ title, marks }: { title: string; marks: number[] }) {
  if (!marks.length) return <>{title}</>;
  const picked = new Set(marks);
  return (
    <>
      {Array.from(title).map((character, index) =>
        picked.has(index) ? (
          <span key={index} className="text-accent underline underline-offset-2">
            {character}
          </span>
        ) : (
          character
        ),
      )}
    </>
  );
}

function Counts({ counts }: { counts: Record<(typeof counted)[number], number> }) {
  return (
    <>
      {counted.map((sign) =>
        counts[sign] ? (
          <span key={sign} className={`ml-1.5 font-mono ${signs[sign]!.tone}`}>
            {signs[sign]!.mark}
            {counts[sign]}
          </span>
        ) : null,
      )}
    </>
  );
}

function statusOf(candidate: Candidate, switcher: SwitcherWindow) {
  if (candidate.kind === "workspace") return <Counts counts={candidate.counts} />;
  if (candidate.kind === "project") return <Counts counts={candidate.counts} />;
  const word = signs[candidate.sign]?.word;
  return [word, switcher.elapsed(candidate.lastActivityAt)].filter(Boolean).join(" · ");
}

function Place({ candidate, shown }: { candidate: Candidate; shown: string }) {
  if (candidate.kind === "workspace") return <span className="w-[12rem] shrink-0" />;
  const other = shown !== allWorkspacesId && candidate.workspaceId !== shown;
  return (
    <span
      className={`flex w-[12rem] shrink-0 items-center justify-end gap-1 text-[12px] ${other ? "text-accent" : "text-muted"}`}
    >
      {candidate.kind === "project" ? null : (
        <span
          className="h-2 w-2 shrink-0 rounded-[2px]"
          style={{ background: projectColor(candidate.colorIndex) }}
        />
      )}
      {candidate.kind === "conversation" ? (
        <span className="truncate">{candidate.projectName}</span>
      ) : null}
      {other ? <span aria-label="別のワークスペース">↗</span> : null}
    </span>
  );
}

function detailOf(candidate: Candidate): string {
  const parts =
    candidate.kind === "conversation"
      ? [
          candidate.status,
          candidate.worktreeName === null
            ? "プロジェクトのディレクトリ"
            : `worktree: ${candidate.worktreeName}`,
          agentNames[candidate.agent],
        ]
      : candidate.kind === "project"
        ? [`会話 ${candidate.conversationCount} 件`]
        : [
            candidate.projectNames.length
              ? candidate.projectNames.join(" · ")
              : "プロジェクトはありません",
          ];
  return parts.filter(Boolean).join(" · ");
}

function Sign({
  sign,
  motion,
  schedule,
}: {
  sign: CardSign;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const still = useSyncExternalStore(motion.subscribe, motion.snapshot);
  const entry = signs[sign];
  if (!entry) return null;
  return (
    <span
      role="img"
      aria-label={entry.word}
      className={`w-3 shrink-0 text-center font-mono font-bold ${entry.tone}`}
    >
      {sign === "working" ? <WorkingMark still={still} schedule={schedule} /> : entry.mark}
    </span>
  );
}

function Row({
  candidate,
  marks,
  selected,
  state,
  switcher,
  id,
}: {
  candidate: Candidate;
  marks: number[];
  selected: boolean;
  state: View;
  switcher: SwitcherWindow;
  id: string;
}) {
  const unread = candidate.kind === "conversation" && candidate.unread;
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      ref={(element) => {
        if (selected) element?.scrollIntoView?.({ block: "nearest" });
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => switcher.pick(candidate.key)}
      className={`cursor-pointer rounded-md px-2.5 py-1 text-[13px] ${selected ? "bg-sel" : "hover:bg-raised"}`}
    >
      <div className="flex items-center gap-2">
        <KindIcon candidate={candidate} />
        {candidate.kind === "conversation" && signs[candidate.sign] ? (
          <Sign sign={candidate.sign} motion={switcher.motion} schedule={switcher.schedule} />
        ) : (
          <span className="w-3 shrink-0 text-center font-mono font-bold" />
        )}
        <span className={`min-w-0 flex-1 truncate ${unread ? "font-bold" : "font-medium"}`}>
          <Title title={candidate.title} marks={marks} />
          {unread ? (
            <span
              aria-label="未読"
              className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle"
            />
          ) : null}
          {state.current.has(candidate.key) ? (
            <span className="ml-2 rounded border border-line px-1 text-[11px] font-normal text-muted">
              表示中
            </span>
          ) : null}
        </span>
        <span className="w-[10rem] shrink-0 text-right text-[12px] text-muted">
          {statusOf(candidate, switcher)}
        </span>
        <Place candidate={candidate} shown={state.shown.workspaceId} />
      </div>
      {selected ? (
        <p className="truncate pb-0.5 pl-[3.25rem] text-[12px] text-muted">{detailOf(candidate)}</p>
      ) : null}
    </div>
  );
}

function SwitcherDialog({ switcher }: { switcher: SwitcherWindow }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.snapshot);
  const listId = useId();
  const rows = switcher.visible();
  const selectedIndex = rows.findIndex(({ candidate }) => candidate.key === state.selected);
  return (
    <div
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-start justify-center bg-ink/60 p-3 pt-12"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) switcher.close();
      }}
    >
      <section
        role="dialog"
        aria-label="切り替える"
        aria-modal="true"
        className="flex max-h-full w-full max-w-[48rem] flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[14px] font-bold">切り替える</h2>
          <div role="tablist" aria-label="種類" className="flex gap-1 text-[12px]">
            {kindFilters.map((kind) => (
              <button
                type="button"
                key={kind}
                role="tab"
                tabIndex={-1}
                aria-selected={kind === state.kind}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => switcher.chooseKind(kind)}
                className={`cursor-pointer rounded px-2 py-0.5 ${kind === state.kind ? "bg-ink font-bold text-ground" : "text-muted"}`}
              >
                {kindNames[kind]}
              </button>
            ))}
          </div>
          <span className="ml-auto truncate text-[12px] text-muted">
            表示中: {state.shown.workspaceName}
          </span>
        </header>
        <div className="shrink-0 border-b border-line p-3">
          <input
            data-1p-ignore=""
            autoFocus
            role="combobox"
            aria-label="名前や題名で絞り込む"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={selectedIndex < 0 ? undefined : `${listId}-${selectedIndex}`}
            autoComplete="off"
            spellCheck={false}
            ref={(element) => {
              switcher.search = element;
            }}
            value={state.query}
            placeholder="名前や題名で絞り込む"
            onChange={(event) => switcher.input(event.target.value)}
            className="w-full rounded-md border border-accent bg-surface px-2.5 py-1.5 text-[13px] outline-none"
          />
        </div>
        <div
          id={listId}
          role="listbox"
          aria-label="候補"
          ref={(element) => {
            switcher.list = element;
          }}
          className="max-h-[26rem] min-h-0 overflow-y-auto px-2 py-2"
        >
          {state.phase === "failed"
            ? null
            : rows.map(({ candidate, marks }, index) => (
                <Row
                  key={candidate.key}
                  id={`${listId}-${index}`}
                  candidate={candidate}
                  marks={marks}
                  selected={candidate.key === state.selected}
                  state={state}
                  switcher={switcher}
                />
              ))}
          {state.phase === "loading" && !state.order.length ? (
            <p role="status" className="p-2 text-[13px] text-muted">
              候補を読み込んでいます
            </p>
          ) : null}
          {state.phase === "failed" ? (
            <p className="flex items-center gap-3 p-2 text-[13px]">
              <span role="alert" className="text-wait">
                候補を取得できませんでした
              </span>
              <button
                type="button"
                onClick={switcher.retry}
                className="cursor-pointer rounded-md border border-line px-2 py-0.5 text-[12px] hover:bg-raised"
              >
                再試行
              </button>
            </p>
          ) : state.phase === "shown" && !rows.length ? (
            <p className="p-2 text-[13px] text-muted">一致するものはありません</p>
          ) : null}
          {state.updateFailed ? (
            <p role="status" className="p-2 text-[12px] text-wait">
              候補を更新できませんでした
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
