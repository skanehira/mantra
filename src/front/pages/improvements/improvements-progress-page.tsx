import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type {
  ImprovementsProgress,
  ProposalEvent,
  RoundEvent,
} from "../../../shared/api/improvements";
import type { ServerMessage } from "../../../shared/ws";
import type { ReadyScreen } from "../../App";
import {
  SplitWindowContext,
  type BufferController,
  type ItemKeyTarget,
  type WindowHandle,
} from "../../buffer/controller";
import { Frame } from "../../buffer/Frame";
import { eventKey } from "../../buffer/keymap/notation";
import { WorkProgressBar } from "../../components/working-line";
import {
  proposalEventWords,
  roundEventWords,
  roundKindText,
  roundStepCountText,
  roundStepName,
  roundStepStateWords,
} from "../../lib/improvement-words";
import { roundWorkFromSteps } from "../../lib/improvement-work";
import type { ImprovementsApi } from "../../lib/improvements-api";
import {
  initialProgressState,
  progressTransition,
  type ProgressEvent,
  type ProgressState,
} from "./improvements-progress-state";

export const improvementsProgressTitle = "改善案の進捗";
const frameTitle = "改善案";

type Subscribe = (topic: string, receive: (message?: ServerMessage) => void) => () => void;

export type ProgressStore = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => ProgressState;
  dispatch: (event: ProgressEvent) => void;
};

export function createImprovementsProgressStore(deps: {
  api: Pick<ImprovementsApi, "progress">;
  subscribe: Subscribe;
}): ProgressStore {
  let state = initialProgressState;
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  const dispatch = (event: ProgressEvent) => {
    const result = progressTransition(state, event);
    state = result.state;
    listeners.forEach((listener) => listener());
    for (const effect of result.effects) {
      if (effect.type !== "request") continue;
      const request = effect.request;
      deps.api.progress().then(
        (data) => dispatch({ type: "response", request, data }),
        () => dispatch({ type: "failure", request }),
      );
    }
  };
  return {
    snapshot: () => state,
    dispatch,
    subscribe: (listener) => {
      listeners.add(listener);
      if (stops.length === 0) {
        stops = [
          deps.subscribe("improvements", () => dispatch({ type: "externalUpdate" })),
          deps.subscribe("app", (message) => {
            if (!message || message.type === "settings_changed")
              dispatch({ type: "externalUpdate" });
          }),
        ];
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stops.forEach((stop) => stop());
          stops = [];
        }
      };
    },
  };
}

type ProgressElement =
  | { kind: "back"; id: "back" }
  | { kind: "round"; id: string; event: RoundEvent }
  | { kind: "proposal"; id: string; event: ProposalEvent };

function buildElements(data: ImprovementsProgress | null): ProgressElement[] {
  const elements: ProgressElement[] = [{ kind: "back", id: "back" }];
  if (!data) return elements;
  for (const event of data.round?.events ?? [])
    elements.push({ kind: "round", id: event.id, event });
  for (const event of data.proposalEvents) elements.push({ kind: "proposal", id: event.id, event });
  return elements;
}

const itemKeyTarget: ItemKeyTarget = {
  visual: () => false,
  exitVisual() {},
  escape() {},
  builtin: () => false,
  openField: () => false,
  editField: () => false,
  stepField: () => false,
  search: () => false,
  endSearch() {},
};

function selectedClass(active: boolean) {
  return active ? "outline outline-2 outline-accent -outline-offset-2" : "";
}

function stepStateClass(tone: "muted" | "doing-strong" | "wait") {
  if (tone === "doing-strong") return "font-bold text-doing";
  if (tone === "wait") return "text-wait";
  return "text-muted";
}

function proposalToneClass(tone: "done" | "wait" | null) {
  if (tone === "done") return "text-done";
  if (tone === "wait") return "text-wait";
  return "";
}

export function ImprovementsProgressPage({
  controller,
  store,
  formatTime,
  place,
}: {
  controller: BufferController;
  store: ProgressStore;
  formatTime: (at: number) => string;
  place: { read: () => string | null; remember: (id: string) => void };
}) {
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const host = useRef<HTMLDivElement | null>(null);
  const lastGRef = useRef(0);
  const [pickedId, setPickedId] = useState(() => place.read() ?? "back");
  const data = state.data;
  const round = data?.round ?? null;
  const elements = useMemo(() => buildElements(data), [data]);
  const selectedId = elements.some((element) => element.id === pickedId)
    ? pickedId
    : (elements[0]?.id ?? null);
  const selectedIndex = Math.max(
    0,
    elements.findIndex((element) => element.id === selectedId),
  );
  const loading = state.kind === "loading" || state.kind === "reloading";
  const roundWork = round?.running ? roundWorkFromSteps(round.steps) : null;

  const select = useCallback(
    (id: string) => {
      setPickedId(id);
      place.remember(id);
    },
    [place],
  );

  useLayoutEffect(() => {
    const element = host.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (element && typeof element.scrollIntoView === "function")
      element.scrollIntoView({ block: "nearest" });
  }, [selectedId, data]);

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      host.current = element;
      const document = element.ownerDocument;
      const unattended = () =>
        (splitId === undefined || controller.snapshot().splitId === splitId) &&
        controller.snapshot().active === "main" &&
        (document.activeElement === document.body || document.activeElement === element);
      const handle: WindowHandle = {
        name: frameTitle,
        view: "improvements-progress",
        temporary: true,
        posKey: "improvements-progress",
        url: controller.splitUrl(splitId) ?? "/improvements/progress",
        opening: controller.splitOpening(splitId),
        contains: (target) => target instanceof Node && element.contains(target),
        focus: () => {
          if (!element.contains(document.activeElement)) element.focus();
        },
        lines: () => [],
        position: () => ({ line: 0, column: 0, topLine: 0 }),
        place() {},
        scrollCursor() {},
      };
      const unregister = controller.registerWindow("main", handle, undefined, splitId);
      store.dispatch({ type: "open" });
      if (unattended()) element.focus();
      return () => {
        store.dispatch({ type: "leave" });
        host.current = null;
        unregister();
      };
    },
    [controller, splitId, store],
  );

  const keydown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (controller.snapshot().resize !== null) {
      controller.receiveItemKey(event.nativeEvent, "main", "improvements-progress", itemKeyTarget);
      return;
    }
    const key = eventKey(event);
    if (key === null) return;
    if (controller.snapshot().prefix) {
      controller.receiveItemKey(event.nativeEvent, "main", "improvements-progress", itemKeyTarget);
      return;
    }
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const moveTo = (index: number) => {
      const next = elements[Math.max(0, Math.min(index, elements.length - 1))];
      if (next && next.id !== selectedId) select(next.id);
    };
    if (key === "j" || key === "<Down>") {
      handled();
      moveTo(selectedIndex + 1);
      return;
    }
    if (key === "k" || key === "<Up>") {
      handled();
      moveTo(selectedIndex - 1);
      return;
    }
    if (key === "g") {
      const now = Date.now();
      if (lastGRef.current !== 0 && now - lastGRef.current < 600) {
        lastGRef.current = 0;
        handled();
        moveTo(0);
      } else {
        lastGRef.current = now;
        handled();
      }
      return;
    }
    if (key === "G") {
      handled();
      moveTo(elements.length - 1);
      return;
    }
    if (key === "<CR>") {
      if ((event.target as Element | null)?.closest?.("button, a")) return;
      const element = elements[selectedIndex];
      if (!element) return;
      if (element.kind === "back") {
        handled();
        void controller.navigate("/improvements");
        return;
      }
      if (element.kind === "proposal") {
        handled();
        const target = element.event.improvement;
        if (target.state === "open" || target.state === "adopted" || target.state === "applying")
          void controller.navigate(`/improvements/${encodeURIComponent(target.id)}`);
        return;
      }
      handled();
      return;
    }
    if (key === "r") {
      handled();
      store.dispatch({ type: "send" });
      return;
    }
    controller.receiveItemKey(event.nativeEvent, "main", "improvements-progress", itemKeyTarget);
  };

  return (
    <Frame title={frameTitle} side="main">
      <div
        ref={attach}
        tabIndex={-1}
        role="group"
        aria-label="バッファ"
        className="flex min-h-0 flex-1 flex-col outline-none"
        onKeyDown={keydown}
        onFocus={() => {
          const snapshot = controller.snapshot();
          const id = splitId ?? snapshot.splitId;
          if (snapshot.splitId !== id || snapshot.active !== "main")
            controller.focusWindow(id, "main");
        }}
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="mx-auto flex max-w-[72rem] flex-col gap-6">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 className="text-[15px] font-bold">{improvementsProgressTitle}</h2>
              {loading ? (
                <span role="status" className="text-[12px] text-doing">
                  読み込んでいます…
                </span>
              ) : null}
              <span className="ml-auto text-[12px] text-muted">
                j / k 選ぶ　Enter 開く　r 読み直す
              </span>
              <button
                type="button"
                aria-current={selectedId === "back" ? "true" : undefined}
                onClick={() => {
                  select("back");
                  void controller.navigate("/improvements");
                }}
                className={`rounded border border-line bg-surface px-2 py-1 text-[12px] text-accent ${selectedClass(selectedId === "back")}`}
              >
                改善案の画面へ
              </button>
            </div>
            {state.kind === "failed" ? (
              <p
                role="alert"
                className="rounded-lg border border-line bg-surface p-4 text-[13px] text-wait"
              >
                進捗を読み込めませんでした。r で読み直します。
              </p>
            ) : data ? (
              <>
                <section>
                  <h3 className="text-[13px] font-bold">回の進捗</h3>
                  {round === null ? (
                    <p className="mt-2 text-[13px] text-muted">まとめている回はありません</p>
                  ) : (
                    <>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                        <span>
                          {roundKindText(round.kind)} · {formatTime(round.startedAt)} に開始
                        </span>
                        {round.running ? (
                          <span
                            role="status"
                            className="inline-flex items-center font-bold text-doing"
                          >
                            <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                              ◌
                            </span>
                            {roundWork!.text}
                            {roundWork!.count ? ` ${roundWork!.count}` : ""}
                          </span>
                        ) : (
                          <span className="font-bold text-wait">失敗しました</span>
                        )}
                      </div>
                      {round.running && roundWork && roundWork.percent !== null ? (
                        <WorkProgressBar
                          percent={roundWork.percent}
                          className="mt-1 max-w-[24rem]"
                        />
                      ) : null}
                      {round.error ? (
                        <>
                          <p className="mt-1 text-[13px] text-wait [overflow-wrap:anywhere]">
                            最後の回の失敗: {round.error}
                          </p>
                          <p className="mt-0.5 text-[12px] text-muted">次の回が始まると消えます</p>
                        </>
                      ) : null}
                      <div className="mt-3 flex flex-col gap-1">
                        {round.steps.map((step) => {
                          const words = roundStepStateWords(step.state);
                          return (
                            <div key={step.step} className="flex items-baseline gap-3 text-[13px]">
                              <span className="font-medium">{roundStepName(step.step)}</span>
                              <span className={stepStateClass(words.tone)}>{words.text}</span>
                              <span className="ml-auto font-mono text-[12px] text-muted tabular-nums">
                                {roundStepCountText(step)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="mt-3">
                        <h4 className="text-[12px] font-bold text-muted">できごと</h4>
                        {round.events.length === 0 ? (
                          <p className="mt-1 text-[13px] text-muted">まだできごとはありません</p>
                        ) : (
                          <div className="mt-1 flex flex-col">
                            {round.events.map((event) => {
                              const words = roundEventWords(event);
                              const active = selectedId === event.id;
                              return (
                                <div
                                  key={event.id}
                                  aria-current={active ? "true" : undefined}
                                  onClick={() => select(event.id)}
                                  className={`flex gap-3 rounded px-2 py-1 text-[13px] leading-6 ${selectedClass(active)}`}
                                >
                                  <span className="shrink-0 font-mono text-[12px] text-muted tabular-nums">
                                    {formatTime(event.at)}
                                  </span>
                                  <span
                                    className={`min-w-0 [overflow-wrap:anywhere] ${words.wait ? "text-wait" : ""}`}
                                  >
                                    {words.text}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </section>
                <section>
                  <h3 className="text-[13px] font-bold">改善案の動き</h3>
                  <p className="mt-0.5 text-[12px] text-muted">
                    改善案ができたとき、採用・却下を選んだとき、反映したときの記録です。新しいものが上です
                  </p>
                  {data.proposalEvents.length === 0 ? (
                    <p className="mt-2 text-[13px] text-muted">まだ改善案の動きはありません</p>
                  ) : (
                    <div className="mt-2 flex flex-col">
                      {data.proposalEvents.map((event) => {
                        const words = proposalEventWords(event);
                        const active = selectedId === event.id;
                        return (
                          <div
                            key={event.id}
                            aria-current={active ? "true" : undefined}
                            onClick={() => select(event.id)}
                            className={`flex gap-3 rounded px-2 py-1 text-[13px] leading-6 ${selectedClass(active)}`}
                          >
                            <span className="shrink-0 font-mono text-[12px] text-muted tabular-nums">
                              {formatTime(event.at)}
                            </span>
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              <span className={proposalToneClass(words.tone)}>{words.text}</span>
                              {words.where ? (
                                <span className="ml-2 text-[12px] text-muted">{words.where}</span>
                              ) : null}
                              {words.detail ? (
                                <span className="block text-[12px] text-muted">{words.detail}</span>
                              ) : null}
                              {words.failures.map((failure, index) => (
                                <span
                                  key={index}
                                  className="block text-[12px] text-wait [overflow-wrap:anywhere]"
                                >
                                  {failure}
                                </span>
                              ))}
                            </span>
                          </div>
                        );
                      })}
                      {data.proposalEventsMore ? (
                        <p className="mt-1 px-2 text-[12px] text-muted">古い動きは省いています</p>
                      ) : null}
                    </div>
                  )}
                </section>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Frame>
  );
}

export function loadImprovementsProgressScreen({
  controller,
  api,
  subscribe,
  formatTime,
  place,
}: {
  controller: BufferController;
  api: Pick<ImprovementsApi, "progress">;
  subscribe: Subscribe;
  formatTime: (at: number) => string;
  place: { read: () => string | null; remember: (id: string) => void };
}): Promise<ReadyScreen> {
  const store = createImprovementsProgressStore({ api, subscribe });
  return Promise.resolve({
    kind: "ready",
    title: frameTitle,
    fullWindow: true,
    content: (
      <ImprovementsProgressPage
        controller={controller}
        store={store}
        formatTime={formatTime}
        place={place}
      />
    ),
  });
}
