import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 画面を土台のウィンドウとして登録し、離れたら外す。DOM のフォーカスとスクロールのため
import { useEffect } from "react";
import {
  maxMessageLength,
  maxRejectReasonLength,
  type Improvement,
  type ImprovementItemView,
} from "../../../shared/api/improvements";
import type { ReadyScreen } from "../../App";
import { SplitWindowContext } from "../../buffer/controller";
import type {
  BufferController,
  ItemKeyTarget,
  PromptSpec,
  WindowHandle,
} from "../../buffer/controller";
import { Frame } from "../../buffer/Frame";
import { eventKey } from "../../buffer/keymap/notation";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
  type ImprovementsStore,
} from "../../lib/improvements-api";
import { canOperateItem, emptyMessage, rangeText } from "../../lib/improvement-words";
import {
  buildHeaderStops,
  buildImprovementBuffer,
  buildLastApplyStops,
  findMatch,
  improvementsSummary,
  regionOrder,
  searchMatches,
  type ImprovementStop,
  type RegionId,
} from "./improvement-buffer";
import {
  confirmTransition,
  initialConfirm,
  type ConfirmEvent,
  type ConfirmState,
} from "./apply-confirm";
import { ImprovementSection, type Highlight } from "./improvement-rows";
import { ConflictPanel, HeaderBar, LastApplyPanel } from "./improvement-panels";

export const improvementsTitle = "改善案";

export type ImprovementsPlace = { lineId: string | null; search: string };

type Props = {
  controller: BufferController;
  store: ImprovementsStore;
  api: ImprovementsApi;
  formatTime: (at: number) => string;
  id?: string;
  place?: {
    read: () => ImprovementsPlace | null;
    remember: (place: ImprovementsPlace) => void;
  };
};

type Composer =
  | { kind: "reply"; itemId: string; improvementId: string }
  | { kind: "reject"; itemId: string }
  | { kind: "failure" }
  | null;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "操作に失敗しました。";
}

export function ImprovementsPage({ controller, store, api, formatTime, id, place }: Props) {
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const storeChangeRef = useRef<() => void>(() => {});
  const subscribeStore = useCallback(
    (listener: () => void) =>
      store.subscribe(() => {
        storeChangeRef.current();
        listener();
      }),
    [store],
  );
  const snapshot = useSyncExternalStore(subscribeStore, store.snapshot);
  const controllerSnapshot = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const data = snapshot.data;
  const round = snapshot.round;
  const improvements = data?.improvements ?? [];
  const lastApply = data?.lastApply ?? null;
  const summary = useMemo(() => improvementsSummary(improvements), [improvements]);
  const activeMain =
    (splitId === undefined || controllerSnapshot.splitId === splitId) &&
    controllerSnapshot.active === "main";

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [openThreads, setOpenThreads] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [region, setRegionState] = useState<RegionId>("diff");
  const regionRef = useRef<RegionId>("diff");
  const [panelCursor, setPanelCursorState] = useState<{
    header: { id: string | null; index: number };
    lastApply: { id: string | null; index: number };
  }>({ header: { id: null, index: 0 }, lastApply: { id: null, index: 0 } });
  const panelCursorRef = useRef(panelCursor);
  const [pickLimitFocused, setPickLimitFocused] = useState(false);
  const pickLimitRef = useRef<HTMLInputElement | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState>(initialConfirm);
  const [notice, setNotice] = useState<string | null>(null);
  const [roundSending, setRoundSending] = useState(false);
  const [pickLimit, setPickLimit] = useState("");
  const [retrySending, setRetrySending] = useState(false);
  const [hiddenApplyId, setHiddenApplyId] = useState<string | null>(null);
  const [failureChatOpen, setFailureChatOpen] = useState(false);
  const [failurePendingCount, setFailurePendingCount] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [searchStart, setSearchStart] = useState<{
    region: RegionId;
    id: string | null;
    index: number;
  }>({ region: "diff", id: null, index: 0 });
  const [composer, setComposer] = useState<Composer>(null);
  const [composerText, setComposerText] = useState("");
  const draftsRef = useRef<Record<string, string>>({});

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stopsRef = useRef<ReturnType<typeof buildImprovementBuffer>["stops"]>([]);
  const headerStopsRef = useRef<ImprovementStop[]>([]);
  const lastApplyStopsRef = useRef<ImprovementStop[]>([]);
  const cardsRef = useRef<ReturnType<typeof buildImprovementBuffer>["cards"]>([]);
  const cursorRef = useRef(0);
  const stopIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const pendingStopId = useRef<string | null>(null);
  const initialSelectionDone = useRef(false);
  const hadSelection = useRef(false);
  const composerOrigin = useRef<string | null>(null);
  const confirmRef = useRef<ConfirmState>(initialConfirm);
  const sendGeneration = useRef(0);
  const applyButtonRef = useRef<HTMLButtonElement | null>(null);
  const noButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const previousData = useRef<typeof data>(null);
  const previousVisibleItems = useRef<string[]>([]);
  const relocateAfterAction = useRef(false);
  const restored = useRef(false);
  const activeSearchRef = useRef("");
  activeSearchRef.current = activeSearch;
  const lastGRef = useRef(0);
  const [identity] = useState(() => ({}));
  const [itemKeyTarget] = useState<ItemKeyTarget>(() => ({
    clearPending: () => {
      lastGRef.current = 0;
    },
    visual: () => false,
    escape: () => {
      lastGRef.current = 0;
    },
    exitVisual: () => {},
    openField: () => false,
    editField: () => false,
    stepField: () => false,
    search: () => false,
    endSearch: () => {},
    builtin: () => false,
  }));

  const failureReplyArrived =
    failurePendingCount !== null &&
    (lastApply?.messages.length ?? 0) > failurePendingCount &&
    lastApply?.messages.at(-1)?.author === "ai";
  const failureReplying =
    lastApply?.replying === true || (failurePendingCount !== null && !failureReplyArrived);

  const setDraft = (key: string, text: string) => {
    draftsRef.current = { ...draftsRef.current, [key]: text };
  };
  const clearDraft = (key: string) => {
    const next = { ...draftsRef.current };
    delete next[key];
    draftsRef.current = next;
  };

  const visible = useMemo(
    () =>
      improvements.flatMap((improvement) =>
        improvement.items
          .filter((item) => item.state !== "applied" && item.state !== "rejected")
          .map((item) => ({ improvement, item })),
      ),
    [improvements],
  );

  const adoptedItems = useMemo(
    () =>
      improvements.flatMap((improvement) =>
        improvement.items
          .filter((item) => item.state === "adopted")
          .map((item) => ({
            itemId: item.id,
            headCommit: improvement.headCommit,
          })),
      ),
    [improvements],
  );

  const buffer = useMemo(
    () => buildImprovementBuffer({ improvements, expanded, openThreads, composer }),
    [improvements, expanded, openThreads, composer],
  );
  cardsRef.current = buffer.cards;
  stopsRef.current = buffer.stops;
  const stops = buffer.stops;
  const lastApplyHidden = !lastApply || lastApply.id === hiddenApplyId;
  const headerStops = useMemo(
    () =>
      buildHeaderStops({
        running: round?.state.running === true,
        roundSending,
        retryAvailable: round?.state.retry != null,
        adoptedCount: adoptedItems.length,
        sendingApply: confirmState.status === "sending",
      }),
    [
      round?.state.running,
      round?.state.retry,
      roundSending,
      adoptedItems.length,
      confirmState.status,
    ],
  );
  const lastApplyStops = useMemo(
    () =>
      buildLastApplyStops({
        lastApply,
        hidden: lastApplyHidden,
        adoptedCount: adoptedItems.length,
        retrySending,
        chatOpen: failureChatOpen,
        failureReplying,
      }),
    [
      lastApply,
      lastApplyHidden,
      adoptedItems.length,
      retrySending,
      failureChatOpen,
      failureReplying,
    ],
  );
  headerStopsRef.current = headerStops;
  lastApplyStopsRef.current = lastApplyStops;

  const safeCursor = stops.length === 0 ? 0 : Math.min(Math.max(cursor, 0), stops.length - 1);
  cursorRef.current = safeCursor;

  const setRegion = useCallback((next: RegionId) => {
    regionRef.current = next;
    setRegionState(next);
  }, []);

  const setPanelCursor = useCallback(
    (rid: "header" | "lastApply", value: { id: string | null; index: number }) => {
      panelCursorRef.current = { ...panelCursorRef.current, [rid]: value };
      setPanelCursorState(panelCursorRef.current);
    },
    [],
  );

  const resolvePanelCursor = useCallback(
    (
      rid: "header" | "lastApply",
      list = rid === "header" ? headerStopsRef.current : lastApplyStopsRef.current,
    ) => {
      const cursorValue = panelCursorRef.current[rid];
      if (list.length === 0) return { id: null, index: 0 };
      const found = cursorValue.id ? list.findIndex((el) => el.id === cursorValue.id) : -1;
      const index = found >= 0 ? found : Math.min(Math.max(cursorValue.index, 0), list.length - 1);
      return { id: list[index]!.id, index };
    },
    [],
  );

  const listForRegion = useCallback((rid: RegionId): ImprovementStop[] => {
    if (rid === "header") return headerStopsRef.current;
    if (rid === "lastApply") return lastApplyStopsRef.current;
    return stopsRef.current;
  }, []);

  const currentSelection = useCallback(() => {
    const rid = regionRef.current;
    const list = listForRegion(rid);
    if (rid === "diff") {
      const index =
        list.length === 0 ? 0 : Math.min(Math.max(cursorRef.current, 0), list.length - 1);
      return { region: rid, list, index, element: list[index] ?? null };
    }
    const resolved = resolvePanelCursor(rid, list);
    const index = list.length === 0 ? 0 : Math.min(Math.max(resolved.index, 0), list.length - 1);
    return { region: rid, list, index, element: list[index] ?? null };
  }, [listForRegion, resolvePanelCursor]);

  const setPanelAt = useCallback(
    (rid: "header" | "lastApply", index: number) => {
      const list = rid === "header" ? headerStopsRef.current : lastApplyStopsRef.current;
      if (list.length === 0) {
        setPanelCursor(rid, { id: null, index: 0 });
        return;
      }
      const next = Math.max(0, Math.min(index, list.length - 1));
      setPanelCursor(rid, { id: list[next]!.id, index: next });
    },
    [setPanelCursor],
  );

  const setCursorAt = useCallback((index: number) => {
    const list = stopsRef.current;
    if (list.length === 0) {
      stopIdRef.current = null;
      cursorRef.current = 0;
      setCursor(0);
      return;
    }
    const next = Math.max(0, Math.min(index, list.length - 1));
    stopIdRef.current = list[next]?.id ?? null;
    cursorRef.current = next;
    setCursor(next);
  }, []);

  const selectElement = useCallback(
    (rid: RegionId, id: string) => {
      const list = listForRegion(rid);
      const at = list.findIndex((el) => el.id === id);
      if (at < 0) return false;
      setRegion(rid);
      if (rid === "diff") setCursorAt(at);
      else setPanelCursor(rid, { id, index: at });
      return true;
    },
    [listForRegion, setCursorAt, setPanelCursor, setRegion],
  );

  const panelResolved =
    region === "diff"
      ? null
      : resolvePanelCursor(region, region === "header" ? headerStops : lastApplyStops);
  const currentList =
    region === "diff" ? stops : region === "header" ? headerStops : lastApplyStops;
  const currentIndex = region === "diff" ? safeCursor : (panelResolved?.index ?? 0);
  const currentStop = currentList[currentIndex] ?? null;
  selectedIdRef.current = currentStop?.id ?? null;

  useLayoutEffect(() => {
    const ids = stops.map((stop) => stop.id);
    if (ids.length === 0) {
      stopIdRef.current = null;
      if (cursorRef.current !== 0) {
        cursorRef.current = 0;
        setCursor(0);
      }
      return;
    }
    const wantId = stopIdRef.current;
    const at = wantId ? ids.indexOf(wantId) : -1;
    const next = at >= 0 ? at : Math.max(0, Math.min(cursorRef.current, ids.length - 1));
    setCursorAt(next);
  }, [stops, setCursorAt]);

  useLayoutEffect(() => {
    let nextPanel = panelCursorRef.current;
    let panelChanged = false;
    for (const rid of ["header", "lastApply"] as const) {
      const list = rid === "header" ? headerStops : lastApplyStops;
      const cursorValue = nextPanel[rid];
      if (list.length === 0) {
        if (cursorValue.id !== null || cursorValue.index !== 0) {
          nextPanel = { ...nextPanel, [rid]: { id: null, index: 0 } };
          panelChanged = true;
        }
        continue;
      }
      const found = cursorValue.id ? list.findIndex((el) => el.id === cursorValue.id) : -1;
      const index = found >= 0 ? found : Math.min(Math.max(cursorValue.index, 0), list.length - 1);
      const id = list[index]!.id;
      if (cursorValue.id !== id || cursorValue.index !== index) {
        nextPanel = { ...nextPanel, [rid]: { id, index } };
        panelChanged = true;
      }
    }
    if (panelChanged) {
      panelCursorRef.current = nextPanel;
      setPanelCursorState(nextPanel);
    }

    const findAnywhere = (id: string) => {
      const candidates = [
        ...headerStops.map((el, index) => ({ region: "header" as const, index, id: el.id })),
        ...lastApplyStops.map((el, index) => ({
          region: "lastApply" as const,
          index,
          id: el.id,
        })),
        ...stops.map((el, index) => ({ region: "diff" as const, index, id: el.id })),
      ];
      return candidates.find((candidate) => candidate.id === id) ?? null;
    };
    const anyElements = headerStops.length + lastApplyStops.length + stops.length > 0;
    const pending = pendingStopId.current;
    if (pending) {
      const found = findAnywhere(pending);
      if (found) {
        pendingStopId.current = null;
        setRegion(found.region);
        if (found.region === "diff") setCursorAt(found.index);
        else setPanelCursor(found.region, { id: pending, index: found.index });
        initialSelectionDone.current = true;
        hadSelection.current = true;
        return;
      }
      if (anyElements || snapshot.data !== null) pendingStopId.current = null;
      else return;
    }
    if (!initialSelectionDone.current) {
      if (snapshot.data === null) return;
      initialSelectionDone.current = true;
      const pickLimitStop = headerStops.find((el) => el.type === "pickLimit");
      const progressStop = headerStops.find((el) => el.type === "progress");
      if (stops.length > 0) {
        setRegion("diff");
        setCursorAt(0);
        hadSelection.current = true;
      } else if (pickLimitStop) {
        setRegion("header");
        setPanelCursor("header", { id: pickLimitStop.id, index: pickLimitStop.index });
        hadSelection.current = true;
      } else if (progressStop) {
        setRegion("header");
        setPanelCursor("header", { id: progressStop.id, index: progressStop.index });
        hadSelection.current = true;
      } else if (lastApplyStops.length > 0) {
        const first = lastApplyStops[0]!;
        setRegion("lastApply");
        setPanelCursor("lastApply", { id: first.id, index: 0 });
        hadSelection.current = true;
      }
    }
  }, [headerStops, lastApplyStops, stops, snapshot.data, setCursorAt, setPanelCursor, setRegion]);

  useLayoutEffect(() => {
    if (!initialSelectionDone.current || !hadSelection.current) return;
    const lists: Record<RegionId, ImprovementStop[]> = {
      header: headerStops,
      lastApply: lastApplyStops,
      diff: stops,
    };
    const current = regionRef.current;
    if (lists[current].length > 0) return;
    const at = regionOrder.indexOf(current);
    const candidates = [...regionOrder.slice(at + 1), ...regionOrder.slice(0, at).reverse()];
    const found = candidates.find((rid) => lists[rid].length > 0);
    if (!found) return;
    setRegion(found);
    if (found === "diff") setCursorAt(0);
    else {
      const first = lists[found][0]!;
      setPanelCursor(found, { id: first.id, index: 0 });
    }
  }, [headerStops, lastApplyStops, stops, setCursorAt, setPanelCursor, setRegion]);

  useLayoutEffect(() => {
    const id = selectedIdRef.current;
    if (!id) return;
    const element =
      rootRef.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
      (regionRef.current === "diff"
        ? rootRef.current?.querySelector<HTMLElement>(`[data-diff-stop="${safeCursor}"]`)
        : null);
    if (element && typeof element.scrollIntoView === "function")
      element.scrollIntoView({ block: "nearest" });
  }, [region, currentIndex, stops, headerStops, lastApplyStops, safeCursor]);

  const openAdopt = useCallback(
    async (_improvement: Improvement, item: ImprovementItemView) => {
      if (!canOperateItem(item)) return;
      relocateAfterAction.current = true;
      try {
        await api.adopt(item.id, item.state !== "adopted");
        await store.reloadList();
      } catch (error) {
        controller.notify(errorMessage(error), "error");
      }
    },
    [api, controller, store],
  );

  const runConfirmEffects = useCallback(
    (
      effects: ReturnType<typeof confirmTransition>["effects"],
      options?: { skipReload?: boolean },
    ) => {
      for (const effect of effects) {
        if (effect.type === "reload") {
          if (!options?.skipReload) void store.reloadList();
        } else if (effect.type === "focus") {
          if (effect.target === "no") noButtonRef.current?.focus();
          else applyButtonRef.current?.focus();
        } else if (effect.type === "detach") {
          sendGeneration.current++;
        } else if (effect.type === "send") {
          const generation = ++sendGeneration.current;
          void (async () => {
            try {
              await api.apply(adoptedItems);
              if (generation !== sendGeneration.current) return;
              dispatchConfirmRef.current({ type: "response", status: 202 });
            } catch (error) {
              if (generation !== sendGeneration.current) return;
              const status = error instanceof ImprovementApiError ? error.status : 500;
              dispatchConfirmRef.current({ type: "failure", status, message: errorMessage(error) });
            }
          })();
        } else if (effect.type === "message") {
          setNotice(effect.text);
        } else if (effect.type === "error") {
          controller.notify(effect.text, "error");
        }
      }
    },
    [adoptedItems, api, controller, store],
  );

  const dispatchConfirm = useCallback(
    (event: ConfirmEvent, options?: { skipReload?: boolean }) => {
      const { state, effects } = confirmTransition(confirmRef.current, event);
      confirmRef.current = state;
      setConfirmState(state);
      runConfirmEffects(effects, options);
    },
    [runConfirmEffects],
  );
  const dispatchConfirmRef = useRef(dispatchConfirm);
  dispatchConfirmRef.current = dispatchConfirm;

  useEffect(() => {
    if (confirmState.status === "confirming") noButtonRef.current?.focus();
  }, [confirmState.status]);

  const sendRetry = useCallback(async () => {
    if (!lastApply || retrySending) return;
    setRetrySending(true);
    try {
      await api.apply(adoptedItems, lastApply.state === "failed" ? lastApply.id : undefined);
      setHiddenApplyId(null);
      await store.reloadList();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
    } finally {
      setRetrySending(false);
    }
  }, [adoptedItems, api, controller, lastApply, retrySending, store]);

  const visibleIdsOf = (value: typeof data) =>
    (value?.improvements ?? []).flatMap((improvement) =>
      improvement.items
        .filter((item) => item.state !== "applied" && item.state !== "rejected")
        .map((item) => item.id),
    );
  const handleStoreChange = () => {
    const next = store.snapshot().data;
    const prev = previousData.current;
    if (prev === next) return;
    previousData.current = next;
    const visibleIds = visibleIdsOf(next);
    if (next && !restored.current) {
      restored.current = true;
      previousVisibleItems.current = visibleIds;
      const remembered = place?.read() ?? null;
      if (id) {
        const improvement = next.improvements.find((entry) => entry.id === id);
        if (!improvement) {
          controller.notify("改善案が見つかりません", "error");
          if (splitId !== undefined && splitId !== controller.snapshot().splitId)
            controller.replaceViewUrlInSplit(splitId, "/improvements");
          else controller.replaceViewUrl("/improvements");
          return;
        }
        const first = improvement.items.find(
          (item) => item.state !== "applied" && item.state !== "rejected",
        );
        if (first) pendingStopId.current = `item:${first.id}`;
      } else if (remembered?.lineId) {
        pendingStopId.current = remembered.lineId;
      }
      if (remembered?.search) {
        setSearchTerm(remembered.search);
        setActiveSearch(remembered.search);
      }
    }
    if (relocateAfterAction.current) {
      relocateAfterAction.current = false;
      const oldOrder = previousVisibleItems.current;
      const focusedStop =
        stopsRef.current.find((stop) => stop.id === stopIdRef.current) ??
        stopsRef.current[cursorRef.current];
      const focusedItemId = focusedStop?.itemId ?? null;
      if (focusedItemId && !visibleIds.includes(focusedItemId)) {
        const oldIndex = oldOrder.indexOf(focusedItemId);
        const nextIds = oldOrder
          .slice(oldIndex + 1)
          .concat(oldOrder.slice(0, Math.max(0, oldIndex)));
        const nextId = nextIds.find((candidate) => visibleIds.includes(candidate));
        if (nextId) pendingStopId.current = `item:${nextId}`;
      }
    }
    previousVisibleItems.current = visibleIds;
    if (prev !== null && next !== null) {
      const adoptedKey = (value: typeof data) =>
        new Set(
          (value?.improvements ?? []).flatMap((improvement) =>
            improvement.items
              .filter((item) => item.state === "adopted")
              .map((item) => `${item.id}:${improvement.headCommit}`),
          ),
        );
      const replyingSet = (value: typeof data) =>
        new Set(
          (value?.improvements ?? []).flatMap((improvement) =>
            improvement.items
              .filter((item) => item.replying || item.state === "applying")
              .map((item) => item.id),
          ),
        );
      const beforeAdopted = adoptedKey(prev);
      const afterAdopted = adoptedKey(next);
      const adoptedChanged =
        beforeAdopted.size !== afterAdopted.size ||
        [...afterAdopted].some((key) => !beforeAdopted.has(key));
      const beforeReplying = replyingSet(prev);
      const replyingOrApplyingAdded = [...replyingSet(next)].some(
        (itemId) => !beforeReplying.has(itemId),
      );
      dispatchConfirmRef.current(
        {
          type: "externalUpdate",
          adoptedChanged,
          headCommitChanged: adoptedChanged,
          replyingOrApplyingAdded,
        },
        { skipReload: true },
      );
    }
  };
  storeChangeRef.current = handleStoreChange;

  useEffect(() => {
    const unsubscribe = controller.onLeave(() => {
      place?.remember({ lineId: selectedIdRef.current, search: activeSearchRef.current });
      dispatchConfirmRef.current({ type: "leaveScreen" });
    });
    return () => {
      unsubscribe();
      sendGeneration.current++;
    };
  }, [controller, place]);

  useEffect(() => {
    const handle: WindowHandle = {
      identity,
      ready: () => true,
      name: improvementsTitle,
      url: controller.splitUrl(splitId) ?? "/improvements",
      opening: controller.splitOpening(splitId),
      entry: controller.splitEntry(splitId),
      view: "improvements",
      posKey: "/improvements:main",
      restorePosition: true,
      contains: (target) => target instanceof Node && (rootRef.current?.contains(target) ?? false),
      focus: () => {
        rootRef.current?.focus();
        controller.update({ mode: "NORMAL" });
      },
      lines: () =>
        stopsRef.current.map((stop) => ({
          kind: "text" as const,
          text: stop.searchText.split("\n")[0] ?? "",
          id: stop.id,
        })),
      position: () => {
        const index = cursorRef.current;
        const id = selectedIdRef.current;
        return { line: index, column: 0, topLine: 0, ...(id === null ? {} : { id }) };
      },
      place: (position) => {
        if (position.id) {
          for (const rid of regionOrder) if (selectElement(rid, position.id)) return;
          pendingStopId.current = position.id;
          return;
        }
        setCursorAt(position.line);
      },
      moveCursor: (line) => setCursorAt(line),
      scrollCursor: () => {
        const element = rootRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
        if (element && typeof element.scrollIntoView === "function")
          element.scrollIntoView({ block: "nearest" });
      },
      items: itemKeyTarget,
    };
    return controller.registerWindow("main", handle, undefined, splitId);
  }, [controller, identity, itemKeyTarget, selectElement, setCursorAt, splitId]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const openComposer = useCallback(
    (next: Exclude<Composer, null>, originId?: string | null) => {
      const nextItemId = "itemId" in next ? next.itemId : null;
      const item = nextItemId
        ? (visible.find(({ item: candidate }) => candidate.id === nextItemId)?.item ?? null)
        : null;
      const draftKey = next.kind === "failure" ? "failure" : `${next.kind}:${nextItemId}`;
      const initial = draftsRef.current[draftKey] ?? "";
      composerOrigin.current =
        originId ??
        (next.kind === "reject" && nextItemId
          ? `reject:${nextItemId}`
          : next.kind === "failure"
            ? "lastApply:toggleChat"
            : nextItemId
              ? `thread:${nextItemId}`
              : null);
      if (next.kind === "reply" && nextItemId) {
        setOpenThreads((prev) => new Set(prev).add(nextItemId));
        setFailureChatOpen(false);
      }
      if (next.kind === "reject" && nextItemId) {
        setOpenThreads((prev) => new Set(prev).add(nextItemId));
        setFailureChatOpen(false);
      }
      if (next.kind === "failure") setFailureChatOpen(true);
      setComposer(next);
      setComposerText(initial);
      const spec: PromptSpec = {
        label:
          next.kind === "reject"
            ? "却下の理由"
            : next.kind === "failure"
              ? "失敗を AI と直す"
              : `コメント (${rangeText(item?.range)} への返信)`,
        target:
          next.kind === "reject"
            ? "この変更を却下する"
            : next.kind === "failure"
              ? "失敗の会話"
              : "変更の単位への返信",
        verb: next.kind === "reject" ? "却下する" : "送る",
        shell: {
          max: next.kind === "reject" ? maxRejectReasonLength : maxMessageLength,
        },
        initialText: initial,
        emptyMessage:
          next.kind === "reject"
            ? "理由を書くと却下できます"
            : next.kind === "failure"
              ? "メッセージを書いてから送ってください"
              : "コメントを書いてから送ってください",
        change(text) {
          setDraft(draftKey, text);
          setComposerText(text);
        },
        close(text) {
          setDraft(draftKey, text);
          pendingStopId.current = composerOrigin.current;
          composerOrigin.current = null;
          setComposer(null);
          setComposerText("");
        },
        async submit(text) {
          try {
            if (next.kind === "reject") {
              relocateAfterAction.current = true;
              await api.reject(nextItemId!, text);
            } else if (next.kind === "reply") {
              await api.comment(nextItemId!, text);
            } else {
              if (!lastApply) throw new Error("失敗した反映がありません。");
              await api.failureMessage(lastApply.id, text);
              setFailurePendingCount(lastApply.messages.length);
            }
            clearDraft(draftKey);
            pendingStopId.current = composerOrigin.current;
            composerOrigin.current = null;
            setComposer(null);
            setComposerText("");
            await store.reloadList();
            return true;
          } catch (error) {
            throw new Error(`送れませんでした: ${errorMessage(error)}`);
          }
        },
      };
      controller.openPrompt(spec);
    },
    [api, controller, lastApply, store, visible],
  );

  const closeFailurePanel = useCallback(() => {
    setHiddenApplyId(lastApply?.id ?? null);
    setFailureChatOpen(false);
    if (composer?.kind === "failure") controller.closePrompt();
  }, [composer, controller, lastApply]);

  const searchQuery = searchOpen ? searchTerm : activeSearch;
  const matches = searchMatches(stops, searchQuery);
  const currentMatchIndex = matches.indexOf(safeCursor);
  const highlightTerm = (searchOpen ? searchTerm : activeSearch).trim();
  const highlight = useCallback<Highlight>(
    (text) => {
      if (!highlightTerm) return text;
      const sensitive = /[A-Z]/.test(highlightTerm);
      const hay = sensitive ? text : text.toLowerCase();
      const needle = sensitive ? highlightTerm : highlightTerm.toLowerCase();
      const parts: ReactNode[] = [];
      let pos = 0;
      let at = hay.indexOf(needle);
      if (at < 0) return text;
      while (at >= 0) {
        if (at > pos) parts.push(text.slice(pos, at));
        parts.push(
          <mark
            key={`${at}:${parts.length}`}
            style={{
              backgroundColor: "color-mix(in srgb, var(--color-doing) 24%, transparent)",
              color: "inherit",
              borderRadius: 2,
              padding: "0 1px",
            }}
          >
            {text.slice(at, at + highlightTerm.length)}
          </mark>,
        );
        pos = at + highlightTerm.length;
        at = hay.indexOf(needle, pos);
      }
      if (pos < text.length) parts.push(text.slice(pos));
      return parts;
    },
    [highlightTerm],
  );

  const openSearch = useCallback(() => {
    const selection = currentSelection();
    setSearchStart({
      region: selection.region,
      id: selection.element?.id ?? null,
      index: selection.index,
    });
    setSearchTerm("");
    setSearchOpen(true);
  }, [currentSelection]);
  const openSearchFromPrompt = useCallback(() => {
    controller.closePrompt();
    openSearch();
  }, [controller, openSearch]);

  useEffect(() => {
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const state = controller.snapshot();
      if (!state.prompt || state.active !== "prompt" || state.mode !== "NORMAL") return;
      if (eventKey(event) !== "/") return;
      event.preventDefault();
      event.stopPropagation();
      openSearchFromPrompt();
    };
    window.addEventListener("keydown", onWindowKey, true);
    return () => window.removeEventListener("keydown", onWindowKey, true);
  }, [controller, openSearchFromPrompt]);

  const openThreadForMatch = useCallback((index: number) => {
    const row = stopsRef.current[index];
    if (row?.type === "thread") {
      const itemId = row.itemId;
      setOpenThreads((prev) => new Set(prev).add(itemId));
    }
  }, []);
  const jumpToMatch = useCallback(
    (index: number) => {
      openThreadForMatch(index);
      setRegion("diff");
      setCursorAt(index);
    },
    [openThreadForMatch, setCursorAt, setRegion],
  );
  const restoreSearchStart = () => {
    if (searchStart.id) {
      for (const rid of regionOrder) if (selectElement(rid, searchStart.id)) return;
    }
    if (searchStart.region === "diff") {
      setRegion("diff");
      setCursorAt(searchStart.index);
    } else {
      setRegion(searchStart.region);
      setPanelAt(searchStart.region, searchStart.index);
    }
  };
  const onSearchChange = (value: string) => {
    setSearchTerm(value);
    const term = value.trim();
    if (!term) {
      restoreSearchStart();
      controller.notify("", "info");
      return;
    }
    const from = searchStart.region === "diff" ? searchStart.index : 0;
    const found = findMatch(stopsRef.current, term, from - 1, 1);
    if (!found) {
      restoreSearchStart();
      controller.notify(`見つかりません: ${term}`, "info");
      return;
    }
    jumpToMatch(found.index);
  };
  const confirmSearch = () => {
    const term = searchTerm.trim();
    if (!term) {
      setSearchOpen(false);
      controller.focusWindow(splitId ?? controller.snapshot().splitId, "main");
      return;
    }
    if (matches.length === 0) {
      controller.notify(`見つかりません: ${term}`, "info");
      return;
    }
    setActiveSearch(term);
    setSearchOpen(false);
    controller.focusWindow(splitId ?? controller.snapshot().splitId, "main");
  };
  const cancelSearch = () => {
    setSearchOpen(false);
    setActiveSearch("");
    setSearchTerm("");
    restoreSearchStart();
    controller.focusWindow(splitId ?? controller.snapshot().splitId, "main");
  };
  const repeatSearch = (direction: 1 | -1) => {
    const term = activeSearch.trim();
    if (!term) return;
    const found = findMatch(stopsRef.current, term, cursorRef.current, direction);
    if (!found) {
      controller.notify(`見つかりません: ${term}`, "info");
      return;
    }
    jumpToMatch(found.index);
    if (found.wrapped)
      controller.notify(
        direction === 1
          ? "末尾まで検索したので先頭から続けます"
          : "先頭まで検索したので末尾から続けます",
        "info",
      );
  };

  const moveCurrent = (delta: number) => {
    const selection = currentSelection();
    if (selection.list.length === 0) return;
    const next = Math.max(0, Math.min(selection.index + delta, selection.list.length - 1));
    if (selection.region === "diff") setCursorAt(next);
    else setPanelAt(selection.region, next);
  };
  const moveCurrentTo = (index: number) => {
    const selection = currentSelection();
    if (selection.list.length === 0) return;
    const next = Math.max(0, Math.min(index, selection.list.length - 1));
    if (selection.region === "diff") setCursorAt(next);
    else setPanelAt(selection.region, next);
  };
  const switchRegion = (direction: 1 | -1) => {
    const start = regionOrder.indexOf(regionRef.current);
    for (let step = 1; step < regionOrder.length; step++) {
      const at = start + direction * step;
      if (at < 0 || at >= regionOrder.length) break;
      const candidate = regionOrder[at]!;
      const list = listForRegion(candidate);
      if (list.length === 0) continue;
      setRegion(candidate);
      if (candidate === "diff") {
        setCursorAt(Math.min(Math.max(cursorRef.current, 0), list.length - 1));
      } else {
        setPanelCursor(candidate, resolvePanelCursor(candidate, list));
      }
      return true;
    }
    return false;
  };
  const scrollDiff = (itemId: string, delta: number) => {
    const element = rootRef.current?.querySelector<HTMLElement>(`[data-diff-scroll="${itemId}"]`);
    if (!element) return;
    const max = Math.max(0, element.scrollWidth - element.clientWidth);
    element.scrollLeft = Math.max(0, Math.min(max, element.scrollLeft + delta));
  };
  const closeConfirmForMovement = () => {
    if (confirmRef.current.status !== "confirming") return;
    dispatchConfirm({ type: "close", focusOutside: true });
    rootRef.current?.focus();
  };
  const focusPickLimit = () => {
    selectElement("header", "header:pickLimit");
    pickLimitRef.current?.focus();
  };
  const pressApply = () => {
    if (confirmRef.current.status !== "idle") return;
    if (adoptedItems.length < 1) return;
    dispatchConfirm({ type: "request", adoptedCount: adoptedItems.length });
  };
  const openProgress = () => {
    void controller.navigate("/improvements/progress");
  };
  const onRound = async () => {
    if (roundSending) return;
    const raw = pickLimit.trim();
    const stopped = round !== null && !round.enabled;
    let limit: number | undefined;
    if (raw === "") {
      if (stopped) {
        controller.notify("改善を止めているときは、拾う会話の件数を入れてください", "error");
        return;
      }
      limit = undefined;
    } else if (/^[1-9][0-9]*$/.test(raw)) limit = Number(raw);
    else {
      controller.notify("拾う会話の件数は 1 以上の整数で入力してください", "error");
      return;
    }
    setRoundSending(true);
    try {
      await api.round(limit);
      await store.reloadRound();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
    } finally {
      setRoundSending(false);
    }
  };
  const onRetry = async () => {
    if (roundSending) return;
    setRoundSending(true);
    try {
      await api.retry();
      await store.reloadRound();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
      if (error instanceof ImprovementApiError && error.status === 409) await store.reloadRound();
    } finally {
      setRoundSending(false);
    }
  };
  const openFailureChat = () => {
    setFailureChatOpen(true);
    if (!failureReplying) openComposer({ kind: "failure" }, "lastApply:toggleChat");
  };
  const toggleFailureChat = () => {
    if (failureChatOpen) setFailureChatOpen(false);
    else openFailureChat();
  };
  const onPickLimitKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const key = eventKey(event.nativeEvent);
    if (key === "<CR>") {
      event.preventDefault();
      event.stopPropagation();
      void onRound();
    } else if (key === "<Esc>") {
      event.preventDefault();
      event.stopPropagation();
      rootRef.current?.focus();
    }
  };

  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (controller.snapshot().resize !== null) {
      controller.receiveItemKey(event.nativeEvent, "main", "improvements", itemKeyTarget);
      return;
    }
    const key = eventKey(event.nativeEvent);
    if (key === null) return;
    const target = event.target as HTMLElement;
    const typing =
      target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
    if (confirmRef.current.status === "confirming") {
      if (key === "y") {
        event.preventDefault();
        event.stopPropagation();
        dispatchConfirm({ type: "request", adoptedCount: adoptedItems.length });
        return;
      }
      if (key === "n" || key === "<Esc>") {
        event.preventDefault();
        event.stopPropagation();
        dispatchConfirm({ type: "close" });
        return;
      }
      if (key === "w") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    const live = controller.snapshot();
    if (live.prompt) {
      if (key === "/" && live.mode === "NORMAL") {
        event.preventDefault();
        event.stopPropagation();
        openSearchFromPrompt();
      }
      return;
    }
    if (typing) return;
    if (live.prefix) {
      if (
        (live.prefix === "<C-w>" || live.prefix.endsWith("<C-w>")) &&
        (key === "j" || key === "k")
      ) {
        event.preventDefault();
        event.stopPropagation();
        controller.update({ prefix: "", number: "" });
        closeConfirmForMovement();
        switchRegion(key === "j" ? 1 : -1);
        return;
      }
      controller.receiveItemKey(event.nativeEvent, "main", "improvements", itemKeyTarget);
      return;
    }
    if (key === "/" && !searchOpen) {
      event.preventDefault();
      event.stopPropagation();
      openSearch();
      return;
    }
    if (key === "<Esc>" && activeSearch && !searchOpen) {
      event.preventDefault();
      event.stopPropagation();
      setActiveSearch("");
      setSearchTerm("");
      return;
    }
    if ((key === "n" || key === "N") && activeSearch && !searchOpen) {
      event.preventDefault();
      event.stopPropagation();
      repeatSearch(key === "n" ? 1 : -1);
      return;
    }
    if (searchOpen) return;
    const takeCount = () => {
      const raw = controller.snapshot().number;
      if (raw) controller.update({ number: "" });
      const parsed = raw ? Number(raw) : 1;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    };
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
      if (controller.snapshot().number) controller.update({ number: "" });
    };
    const cardFor = (itemId: string) =>
      cardsRef.current.find((entry) => entry.item.id === itemId) ?? null;
    if (key === "j" || key === "<Down>") {
      const count = takeCount();
      handled();
      closeConfirmForMovement();
      moveCurrent(count);
      return;
    }
    if (key === "k" || key === "<Up>") {
      const count = takeCount();
      handled();
      closeConfirmForMovement();
      moveCurrent(-count);
      return;
    }
    if (key === "g") {
      const currentTime = Date.now();
      if (lastGRef.current !== 0 && currentTime - lastGRef.current < 600) {
        lastGRef.current = 0;
        handled();
        closeConfirmForMovement();
        moveCurrentTo(0);
      } else {
        lastGRef.current = currentTime;
        handled();
      }
      return;
    }
    if (key === "G") {
      const raw = controller.snapshot().number;
      const count = raw ? Number(raw) : null;
      handled();
      closeConfirmForMovement();
      const { list } = currentSelection();
      if (list.length === 0) return;
      moveCurrentTo(count && count > 0 ? count - 1 : list.length - 1);
      return;
    }
    if (key === "h" || key === "<Left>" || key === "l" || key === "<Right>") {
      const selection = currentSelection();
      if (selection.region !== "diff" || !selection.element?.itemId) return;
      const count = takeCount();
      handled();
      scrollDiff(selection.element.itemId, (key === "h" || key === "<Left>" ? -1 : 1) * count * 96);
      return;
    }
    if (key === "m") {
      handled();
      if (round?.state.running) return;
      closeConfirmForMovement();
      if (selectElement("header", "header:pickLimit")) pickLimitRef.current?.focus();
      return;
    }
    if (key === "w") {
      handled();
      if (confirmRef.current.status !== "idle" || adoptedItems.length < 1) return;
      if (selectElement("header", "header:apply")) pressApply();
      return;
    }
    if (key === "r") {
      handled();
      const retryable =
        lastApply !== null &&
        lastApply.state === "failed" &&
        lastApply.id !== hiddenApplyId &&
        adoptedItems.length >= 1 &&
        !retrySending;
      if (!retryable) return;
      closeConfirmForMovement();
      if (selectElement("lastApply", "lastApply:retry")) void sendRetry();
      return;
    }
    if (key === "f") {
      handled();
      if (!lastApply || lastApply.state !== "failed" || lastApply.id === hiddenApplyId) return;
      closeConfirmForMovement();
      if (selectElement("lastApply", "lastApply:toggleChat")) toggleFailureChat();
      return;
    }
    if (key === "c") {
      handled();
      if (!lastApply || lastApply.id === hiddenApplyId || lastApply.state === "applying") return;
      closeConfirmForMovement();
      closeFailurePanel();
      return;
    }
    if (key === "<CR>") {
      if ((target as Element | null)?.closest?.("button, a")) return;
      const { region: rid, element } = currentSelection();
      if (!element) return;
      if (rid === "header") {
        if (element.type === "progress") {
          handled();
          openProgress();
        } else if (element.type === "pickLimit") {
          handled();
          focusPickLimit();
        } else if (element.type === "round") {
          handled();
          void onRound();
        } else if (element.type === "apply") {
          handled();
          pressApply();
        } else if (element.type === "roundRetry") {
          handled();
          void onRetry();
        }
        return;
      }
      if (rid === "lastApply") {
        if (element.type === "closeApply") {
          handled();
          closeFailurePanel();
        } else if (element.type === "retryApply") {
          handled();
          void sendRetry();
        } else if (element.type === "toggleChat") {
          handled();
          toggleFailureChat();
        } else if (element.type === "replyFailure") {
          handled();
          openComposer({ kind: "failure" }, element.id);
        }
        return;
      }
      if (element.type === "thread") {
        handled();
        setOpenThreads((prev) => {
          const next = new Set(prev);
          if (next.has(element.itemId)) next.delete(element.itemId);
          else next.add(element.itemId);
          return next;
        });
        return;
      }
      if (element.type === "more") {
        handled();
        setExpanded((prev) => new Set(prev).add(element.itemId));
        return;
      }
      if (element.type === "adopt") {
        const card = cardFor(element.itemId);
        if (!card || !canOperateItem(card.item)) return;
        handled();
        void openAdopt(card.improvement, card.item);
        return;
      }
      if (element.type === "reject") {
        const card = cardFor(element.itemId);
        if (!card || !canOperateItem(card.item)) return;
        handled();
        openComposer({ kind: "reject", itemId: card.item.id }, `reject:${card.item.id}`);
        return;
      }
      if (element.type === "reply") {
        const card = cardFor(element.itemId);
        if (!card || !canOperateItem(card.item)) return;
        handled();
        openComposer(
          {
            kind: "reply",
            itemId: card.item.id,
            improvementId: card.improvement.id,
          },
          `reply:${card.item.id}`,
        );
        return;
      }
      return;
    }
    if (key === "i") {
      const { region: rid, element } = currentSelection();
      if (rid === "diff" && element) {
        if (
          element.type === "thread" ||
          element.type === "adopt" ||
          element.type === "reject" ||
          element.type === "reply"
        ) {
          handled();
          setOpenThreads((prev) => new Set(prev).add(element.itemId));
          openComposer(
            {
              kind: "reply",
              itemId: element.itemId,
              improvementId: element.improvementId,
            },
            element.type === "reply" ? element.id : `thread:${element.itemId}`,
          );
        }
        return;
      }
      if (rid === "lastApply" && element?.type === "replyFailure") {
        handled();
        openComposer({ kind: "failure" }, element.id);
      }
      return;
    }
    if (key === "a") {
      const { region: rid, element } = currentSelection();
      if (rid !== "diff" || !element?.itemId) return;
      const card = cardFor(element.itemId);
      if (!card || !canOperateItem(card.item)) return;
      handled();
      void openAdopt(card.improvement, card.item);
      return;
    }
    if (key === "x") {
      const { region: rid, element } = currentSelection();
      if (rid !== "diff" || !element?.itemId) return;
      const card = cardFor(element.itemId);
      if (!card || !canOperateItem(card.item)) return;
      handled();
      openComposer({ kind: "reject", itemId: card.item.id }, `reject:${card.item.id}`);
      return;
    }
    controller.receiveItemKey(event.nativeEvent, "main", "improvements", itemKeyTarget);
  };

  const conflictItems = visible.filter(({ item }) => item.conflictResolved);
  const diffFixed =
    lastApply?.messages.some((message) => message.author === "ai" && message.changedDiff) ?? false;

  return (
    <Frame title={improvementsTitle} side="main">
      <div
        ref={rootRef}
        tabIndex={0}
        role="group"
        aria-label="バッファ"
        data-cursor-stop={currentStop?.id ?? ""}
        className="flex min-h-0 flex-1 flex-col outline-none"
        onKeyDownCapture={onKeyDownCapture}
        onFocus={(event) => {
          if (event.target !== rootRef.current) return;
          controller.rememberActive("main", splitId);
          if (splitId === undefined || controller.snapshot().splitId === splitId)
            controller.update({ active: "main", mode: "NORMAL", commandFocused: false });
        }}
      >
        <HeaderBar
          summary={summary}
          round={round}
          formatTime={formatTime}
          roundSending={roundSending}
          pickLimit={pickLimit}
          onPickLimitChange={setPickLimit}
          onPickLimitFocus={() => {
            setPickLimitFocused(true);
            selectElement("header", "header:pickLimit");
          }}
          onPickLimitBlur={() => setPickLimitFocused(false)}
          onPickLimitKeyDown={onPickLimitKeyDown}
          pickLimitRef={pickLimitRef}
          pickLimitFocused={pickLimitFocused}
          onRound={() => void onRound()}
          onRetry={() => void onRetry()}
          onProgress={openProgress}
          adoptedCount={adoptedItems.length}
          applyDisabled={adoptedItems.length === 0 || confirmState.status === "sending"}
          onApply={pressApply}
          confirmStatus={confirmState.status}
          onYes={() => dispatchConfirm({ type: "request", adoptedCount: adoptedItems.length })}
          onNo={() => dispatchConfirm({ type: "close" })}
          applyRef={applyButtonRef}
          noRef={noButtonRef}
          onConfirmBlur={(focusOutside) => dispatchConfirm({ type: "close", focusOutside })}
          notice={confirmState.status === "sending" ? "反映しています" : notice}
          selectedId={region === "header" ? (currentStop?.id ?? null) : null}
          active={activeMain}
          onSelect={(id) => {
            selectElement("header", id);
          }}
        />
        {lastApply && !lastApplyHidden ? (
          <LastApplyPanel
            lastApply={lastApply}
            adoptedCount={adoptedItems.length}
            hidden={false}
            onClose={closeFailurePanel}
            onRetry={() => void sendRetry()}
            retrySending={retrySending}
            chatOpen={failureChatOpen}
            onToggleChat={toggleFailureChat}
            failureReplying={failureReplying}
            onReply={() => openComposer({ kind: "failure" }, "lastApply:reply")}
            diffFixed={diffFixed}
            selectedId={region === "lastApply" ? (currentStop?.id ?? null) : null}
            active={activeMain}
            onSelect={(id) => {
              selectElement("lastApply", id);
            }}
          />
        ) : null}
        <ConflictPanel items={conflictItems} />
        {snapshot.data === null ? (
          <p className="p-4 text-[13px] text-muted">
            {snapshot.error ? snapshot.error : "読み込み中"}
          </p>
        ) : stops.length === 0 ? (
          <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
            <div className="grid h-full place-items-center text-center">
              <div className="max-w-[28rem]">
                <p className="text-[15px] font-bold">反映していない差分はありません</p>
                <p className="mt-2 text-[13px] leading-6 text-muted">{emptyMessage()}</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
            <div className="mx-auto flex max-w-[72rem] flex-col gap-5">
              {buffer.cards.map((card) => (
                <ImprovementSection
                  key={card.item.id}
                  card={card}
                  open={openThreads.has(card.item.id)}
                  selectedStop={region === "diff" ? safeCursor : null}
                  active={activeMain}
                  replyOpen={composer?.kind === "reply" && composer.itemId === card.item.id}
                  rejectOpen={composer?.kind === "reject" && composer.itemId === card.item.id}
                  rejectText={composerText}
                  highlight={highlight}
                  formatTime={formatTime}
                  onSelect={(index) => {
                    setRegion("diff");
                    setCursorAt(index);
                  }}
                  onToggleThread={(itemId) =>
                    setOpenThreads((prev) => {
                      const next = new Set(prev);
                      if (next.has(itemId)) next.delete(itemId);
                      else next.add(itemId);
                      return next;
                    })
                  }
                  onExpand={(itemId) => setExpanded((prev) => new Set(prev).add(itemId))}
                  onAdopt={() => void openAdopt(card.improvement, card.item)}
                  onReject={() =>
                    openComposer({ kind: "reject", itemId: card.item.id }, `reject:${card.item.id}`)
                  }
                  onReply={() =>
                    openComposer(
                      {
                        kind: "reply",
                        itemId: card.item.id,
                        improvementId: card.improvement.id,
                      },
                      `reply:${card.item.id}`,
                    )
                  }
                  onSubmitReject={() => {
                    if (composerText.trim() === "") return;
                    void controller.submitPrompt(controller.promptText());
                  }}
                  onCancelReject={() => controller.closePrompt()}
                />
              ))}
            </div>
          </div>
        )}
        {searchOpen ? (
          <div className="shrink-0 border-t border-line bg-surface px-4 py-1.5">
            <div className="flex items-center gap-2">
              <span
                className="font-mono text-[15px] font-bold text-accent select-none"
                aria-hidden="true"
              >
                /
              </span>
              <input
                data-1p-ignore=""
                ref={searchInputRef}
                aria-label="差分とコメントを検索"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="差分とコメントを検索"
                className="min-w-0 flex-1 bg-transparent font-mono text-[14px] leading-6 text-ink outline-none placeholder:font-sans placeholder:text-muted"
                value={searchQuery}
                onChange={(event) => {
                  if (searchOpen) onSearchChange(event.target.value);
                  else setSearchTerm(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  const key = eventKey(event.nativeEvent);
                  if (key === "<CR>") {
                    event.preventDefault();
                    confirmSearch();
                  } else if (key === "<Esc>") {
                    event.preventDefault();
                    cancelSearch();
                  }
                }}
              />
              {searchTerm.trim() ? (
                <span
                  aria-live="polite"
                  className="shrink-0 font-mono text-[12px] text-muted tabular-nums"
                >
                  {matches.length === 0
                    ? "0 件"
                    : `${currentMatchIndex >= 0 ? currentMatchIndex + 1 : 1}/${matches.length}`}
                </span>
              ) : null}
              <span className="shrink-0 text-[12px] text-muted">Enter 確定　Esc やめる</span>
            </div>
          </div>
        ) : null}
      </div>
    </Frame>
  );
}

export function loadImprovementsScreen({
  controller,
  api,
  subscribe,
  formatTime,
  id,
  place,
}: {
  controller: BufferController;
  api: ImprovementsApi;
  subscribe: Parameters<typeof createImprovementsStore>[0]["subscribe"];
  formatTime: (at: number) => string;
  id: string | undefined;
  place: {
    read: () => ImprovementsPlace | null;
    remember: (place: ImprovementsPlace) => void;
  };
}) {
  const store = createImprovementsStore({ api, subscribe });
  return Promise.resolve<ReadyScreen>({
    kind: "ready",
    title: improvementsTitle,
    fullWindow: true,
    content: (
      <ImprovementsPage
        controller={controller}
        store={store}
        api={api}
        formatTime={formatTime}
        id={id}
        place={place}
      />
    ),
  });
}
