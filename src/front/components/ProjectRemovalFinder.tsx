import { useId, useSyncExternalStore } from "react";
import type { BufferController, FeatureModal } from "../buffer/controller";
import type { ActionContext } from "../buffer/keymap/registry";
import { projectColor } from "../lib/project-color";
import {
  acceptRemovalCandidates,
  buildRemovalCandidates,
  filterRemovalSelection,
  initialRemovalSelection,
  moveRemovalSelection,
  pickRemovalSelection,
  selectedRemovalIds,
  stepRemovalFinder,
  toggleRemovalSelection,
  visibleRemovalCandidates,
  type RemovalCandidate,
  type RemovalFinderEffect,
  type RemovalFinderEvent,
  type RemovalFinderPhase,
  type RemovalSelection,
} from "../lib/projects/removal-finder";
import { parseRoute } from "../lib/routes";
import type { SwitcherApi } from "../lib/switcher/api";

export type ProjectRemovalFinderDeps = {
  api: SwitcherApi;
  remove: (ids: readonly string[], context: ActionContext) => void | Promise<void>;
  subscribeUpdates: (receive: () => void) => () => void;
  watchResize: (receive: () => void) => () => void;
};

export function removalContextProject(
  controller: BufferController,
  context: ActionContext,
): string | null {
  if (context.window === "tree") {
    const match = /^project:([^:]+)$/.exec(controller.windowPosition("tree")?.id ?? "");
    return match?.[1] ?? null;
  }
  if (context.window !== "main") return null;
  if (context.view === "settings") {
    const view = controller.settingsView(controller.splitWindows.focused);
    return view?.tab === "project" ? view.projectId : null;
  }
  const route = parseRoute(controller.splitUrl(controller.splitWindows.focused));
  return route.kind === "project" ? (route.id ?? null) : null;
}

type View = {
  phase: RemovalFinderPhase;
  selection: RemovalSelection;
  candidates: RemovalCandidate[];
  ordered: boolean;
  updateFailed: boolean;
};

export class RemovalFinderWindow {
  readonly modal: FeatureModal;
  private readonly controller: BufferController;
  private readonly deps: ProjectRemovalFinderDeps;
  private readonly context: ActionContext;
  private readonly contextProject: string | null;
  private machine = { phase: "closed" as RemovalFinderPhase, request: null as number | null };
  private state: View;
  private readonly watches = new Set<() => void>();
  private request: AbortController | null = null;
  private nextRequest = 0;
  private stops: (() => void)[] = [];
  search: HTMLInputElement | null = null;
  list: HTMLElement | null = null;

  constructor(
    controller: BufferController,
    deps: ProjectRemovalFinderDeps,
    context: ActionContext,
    contextProject: string | null,
  ) {
    this.controller = controller;
    this.deps = deps;
    this.context = context;
    this.contextProject = contextProject;
    this.state = {
      phase: "closed",
      selection: initialRemovalSelection(contextProject),
      candidates: [],
      ordered: false,
      updateFailed: false,
    };
    this.modal = { content: <RemovalFinderDialog finder={this} />, receiveKey: this.receiveKey };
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
  private step(event: RemovalFinderEvent): RemovalFinderEffect[] {
    const { state, effects } = stepRemovalFinder(this.machine, event);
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
    return visibleRemovalCandidates(this.state.candidates, this.state.selection.query);
  }
  open(): boolean {
    if (!this.controller.openModal(this.modal)) return false;
    this.controller.setModalInsert(this.modal, true);
    this.stops = [
      this.controller.subscribe(() => {
        if (this.controller.snapshot().modal !== this.modal) this.dismiss("navigate");
      }),
      this.deps.subscribeUpdates(() => this.step({ kind: "update" })),
      this.deps.watchResize(() => this.step({ kind: "resize" })),
    ];
    this.step({ kind: "open" });
    return true;
  }
  private reset() {
    this.set({
      selection: initialRemovalSelection(this.contextProject),
      candidates: [],
      ordered: false,
      updateFailed: false,
    });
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
  private accept(response: Parameters<typeof buildRemovalCandidates>[0]) {
    const candidates = buildRemovalCandidates(response);
    const visibleIds = visibleRemovalCandidates(candidates, this.state.selection.query).map(
      ({ candidate }) => candidate.id,
    );
    const first = !this.state.ordered;
    const selection = acceptRemovalCandidates(this.state.selection, candidates, visibleIds, first);
    this.set({ candidates, ordered: true, updateFailed: false, selection });
    this.reveal();
  }
  input = (query: string) => {
    const visibleIds = visibleRemovalCandidates(this.state.candidates, query).map(
      ({ candidate }) => candidate.id,
    );
    this.set({ selection: filterRemovalSelection(this.state.selection, query, visibleIds) });
    this.reveal();
  };
  private move(down: boolean) {
    const visibleIds = this.visible().map(({ candidate }) => candidate.id);
    this.set({
      selection: moveRemovalSelection(this.state.selection, visibleIds, down ? 1 : -1),
    });
    this.reveal();
  }
  private toggle() {
    const visibleIds = this.visible().map(({ candidate }) => candidate.id);
    this.set({ selection: toggleRemovalSelection(this.state.selection, visibleIds) });
  }
  pick = (id: string) => {
    this.set({ selection: pickRemovalSelection(this.state.selection, id) });
  };
  private reveal() {
    this.list
      ?.querySelector<HTMLElement>('[role="option"][aria-current="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }
  retry = () => {
    this.search?.focus();
    void this.load();
  };
  confirm = () => {
    if (this.state.phase === "failed") {
      this.retry();
      return;
    }
    if (this.state.phase !== "shown") return;
    const ids = selectedRemovalIds(this.state.selection, this.state.candidates);
    if (!ids.length) return;
    this.dismiss("close", true);
    void this.deps.remove(ids, this.context);
  };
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
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    const { key, ctrlKey, shiftKey } = event;
    const handled = () => event.preventDefault();
    if (key === "Escape" || (ctrlKey && key === "[")) {
      handled();
      this.close();
    } else if (key === "Tab" || (ctrlKey && key.toLowerCase() === "i")) {
      handled();
      if (!shiftKey) this.toggle();
    } else if (key === "ArrowDown" || (ctrlKey && key === "n")) {
      handled();
      this.move(true);
    } else if (key === "ArrowUp" || (ctrlKey && key === "p")) {
      handled();
      this.move(false);
    } else if (key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      handled();
      if (!event.repeat) this.confirm();
    }
  };
}

export function registerProjectRemoval(
  controller: BufferController,
  deps: ProjectRemovalFinderDeps,
): () => void {
  let current: RemovalFinderWindow | null = null;
  const unregister = controller.actions.register({
    name: "project.remove",
    label: "プロジェクトの登録を解除する",
    group: "そのほか",
    where: "どこでも",
    run: (context) => {
      if (context.view === "keymap") return;
      const finder = new RemovalFinderWindow(
        controller,
        deps,
        context,
        removalContextProject(controller, context),
      );
      if (finder.open()) current = finder;
    },
  });
  return () => {
    unregister();
    current?.detach();
  };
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

function RemovalFinderDialog({ finder }: { finder: RemovalFinderWindow }) {
  const state = useSyncExternalStore(finder.subscribe, finder.snapshot);
  const listId = useId();
  const rows = finder.visible();
  const cursorIndex = rows.findIndex(({ candidate }) => candidate.id === state.selection.cursor);
  const marked = new Set(state.selection.marks);
  return (
    <div
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-start justify-center bg-ink/60 p-3 pt-12"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) finder.close();
      }}
    >
      <section
        role="dialog"
        aria-label="登録を解除する"
        aria-modal="true"
        className="flex max-h-full w-full max-w-[48rem] flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[14px] font-bold">登録を解除する</h2>
        </header>
        <div className="shrink-0 border-b border-line p-3">
          <input
            data-1p-ignore=""
            autoFocus
            role="combobox"
            aria-label="プロジェクトの名前で絞り込む"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={cursorIndex < 0 ? undefined : `${listId}-${cursorIndex}`}
            autoComplete="off"
            spellCheck={false}
            ref={(element) => {
              finder.search = element;
            }}
            value={state.selection.query}
            placeholder="プロジェクトの名前で絞り込む"
            onChange={(event) => finder.input(event.target.value)}
            className="w-full rounded-md border border-accent bg-surface px-2.5 py-1.5 text-[13px] outline-none"
          />
        </div>
        <div
          id={listId}
          role="listbox"
          aria-label="候補"
          aria-multiselectable="true"
          ref={(element) => {
            finder.list = element;
          }}
          className="max-h-[26rem] min-h-0 overflow-y-auto px-2 py-2"
        >
          {state.phase === "loading" ? (
            <p role="status" className="p-2 text-[13px] text-muted">
              候補を読み込んでいます
            </p>
          ) : state.phase === "failed" ? null : rows.length ? (
            rows.map(({ candidate, marks }, index) => {
              const selected = candidate.id === state.selection.cursor;
              const on = marked.has(candidate.id);
              return (
                <div
                  key={candidate.key}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={on}
                  aria-current={selected ? "true" : undefined}
                  ref={(element) => {
                    if (selected) element?.scrollIntoView?.({ block: "nearest" });
                  }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => finder.pick(candidate.id)}
                  className={`cursor-pointer rounded-md px-2.5 py-1 text-[13px] ${selected ? "bg-sel" : "hover:bg-raised"}`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border text-[11px] font-bold ${on ? "border-accent bg-accent text-ground" : "border-line text-transparent"}`}
                    >
                      ✓
                    </span>
                    <span
                      role="img"
                      aria-label="プロジェクト"
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center"
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-[2px]"
                        style={{ background: projectColor(candidate.colorIndex) }}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      <Title title={candidate.title} marks={marks} />
                    </span>
                    <span className="w-[10rem] shrink-0 truncate text-right text-[12px] text-muted">
                      {candidate.workspaceName}
                    </span>
                  </div>
                  {selected ? (
                    <p className="truncate pb-0.5 pl-[3.25rem] text-[12px] text-muted">
                      会話 {candidate.conversationCount} 件
                    </p>
                  ) : null}
                </div>
              );
            })
          ) : state.candidates.length === 0 ? (
            <p className="p-2 text-[13px] text-muted">登録中のプロジェクトはありません</p>
          ) : (
            <p className="p-2 text-[13px] text-muted">一致するプロジェクトはありません</p>
          )}
          {state.phase === "failed" ? (
            <p className="flex items-center gap-3 p-2 text-[13px]">
              <span role="alert" className="text-wait">
                候補を取得できませんでした
              </span>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={finder.retry}
                className="cursor-pointer rounded-md border border-line px-2 py-0.5 text-[12px] hover:bg-raised"
              >
                再試行
              </button>
            </p>
          ) : null}
          {state.updateFailed ? (
            <p role="status" className="p-2 text-[12px] text-wait">
              候補を更新できませんでした
            </p>
          ) : null}
        </div>
        <footer className="flex shrink-0 items-center gap-3 border-t border-line bg-ground px-4 py-2 text-[12px] text-muted">
          <span>選んだ {state.selection.marks.length} 件</span>
          <span className="ml-auto">Tab / Ctrl+i 選ぶ・外す　Enter 解除する　Esc 閉じる</span>
        </footer>
      </section>
    </div>
  );
}
