import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部ライブラリのライフサイクル連携 (CodeMirror への行の反映・フォーカス) と DOM API (フォーカス・スクロール) と画面を離れる通知の購読のため
import { useEffect } from "react";
import { Decoration, EditorView } from "@codemirror/view";
import {
  maxMessageLength,
  maxRejectReasonLength,
  type Improvement,
  type ImprovementItemView,
} from "../../../shared/api/improvements";
import type { ReadyScreen } from "../../App";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import {
  BufferControllerContext,
  type BufferController,
  type PromptSpec,
} from "../../buffer/controller";
import { Frame } from "../../buffer/Frame";
import { eventKey } from "../../buffer/keymap/notation";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
  type ImprovementsStore,
} from "../../lib/improvements-api";
import { canOperateItem, rangeText } from "../../lib/improvement-words";
import {
  buildImprovementBuffer,
  findMatch,
  searchMatches,
  improvementsSummary,
} from "./improvement-buffer";
import {
  confirmTransition,
  initialConfirm,
  type ConfirmEvent,
  type ConfirmState,
} from "./apply-confirm";
import { ItemActionBar } from "./improvement-rows";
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
  const data = snapshot.data;
  const round = snapshot.round;
  const improvements = data?.improvements ?? [];
  const lastApply = data?.lastApply ?? null;
  const summary = useMemo(() => improvementsSummary(improvements), [improvements]);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [openThreads, setOpenThreads] = useState<Set<string>>(new Set());
  const [cursorLine, setCursorLine] = useState(0);
  const [confirmState, setConfirmState] = useState<ConfirmState>(initialConfirm);
  const [notice, setNotice] = useState<string | null>(null);
  const [roundSending, setRoundSending] = useState(false);
  const [retrySending, setRetrySending] = useState(false);
  const [hiddenApplyId, setHiddenApplyId] = useState<string | null>(null);
  const [failureChatOpen, setFailureChatOpen] = useState(false);
  const [failurePendingCount, setFailurePendingCount] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [searchStart, setSearchStart] = useState(0);
  const [composer, setComposer] = useState<Composer>(null);
  const draftsRef = useRef<Record<string, string>>({});

  const rootRef = useRef<HTMLDivElement | null>(null);
  const bufferHandle = useRef<BufferHandle | null>(null);
  const metaRef = useRef<ReturnType<typeof buildImprovementBuffer>["meta"]>([]);
  const linesRef = useRef<ReturnType<typeof buildImprovementBuffer>["lines"]>([]);
  const confirmRef = useRef<ConfirmState>(initialConfirm);
  const sendGeneration = useRef(0);
  const applyButtonRef = useRef<HTMLButtonElement | null>(null);
  const noButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingLineId = useRef<string | null>(null);
  const previousData = useRef<typeof data>(null);
  const previousVisibleItems = useRef<string[]>([]);
  const relocateAfterAction = useRef(false);
  const restored = useRef(false);
  const currentLineIdRef = useRef<string | null>(null);
  const activeSearchRef = useRef("");
  activeSearchRef.current = activeSearch;
  const failureReplyArrived =
    failurePendingCount !== null &&
    (lastApply?.messages.length ?? 0) > failurePendingCount &&
    lastApply?.messages.at(-1)?.author === "ai";
  const failureReplying = failurePendingCount !== null && !failureReplyArrived;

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

  const buffer = useMemo(
    () =>
      buildImprovementBuffer({
        improvements,
        expanded,
        openThreads,
        onExpand: (itemId) => setExpanded((prev) => new Set(prev).add(itemId)),
        onToggleThread: (itemId) =>
          setOpenThreads((prev) => {
            const next = new Set(prev);
            if (next.has(itemId)) next.delete(itemId);
            else next.add(itemId);
            return next;
          }),
        formatTime,
      }),
    [improvements, expanded, openThreads, formatTime],
  );
  linesRef.current = buffer.lines;
  metaRef.current = buffer.meta;
  currentLineIdRef.current = buffer.lines[cursorLine]?.id ?? currentLineIdRef.current;

  const jumpToLine = useCallback((index: number) => {
    const lines = linesRef.current;
    if (index < 0 || index >= lines.length) return;
    bufferHandle.current?.jumpTo(index, { remember: false });
    setCursorLine(index);
  }, []);

  const updateCursor = useCallback(() => {
    const position = controller.windowPosition("main");
    if (position) setCursorLine(position.line);
  }, [controller]);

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
          controller.replaceViewUrl("/improvements");
          return;
        }
        const first = improvement.items.find(
          (item) => item.state !== "applied" && item.state !== "rejected",
        );
        if (first) pendingLineId.current = `item:${first.id}`;
      } else if (remembered?.lineId) {
        pendingLineId.current = remembered.lineId;
      }
      if (remembered?.search) {
        setSearchTerm(remembered.search);
        setActiveSearch(remembered.search);
      }
    }
    if (relocateAfterAction.current) {
      relocateAfterAction.current = false;
      const oldOrder = previousVisibleItems.current;
      const currentId = currentLineIdRef.current;
      const line = controller.windowPosition("main")?.line ?? 0;
      const row = metaRef.current[line];
      const focusedItemId = row?.itemId ?? currentId;
      if (focusedItemId && !visibleIds.includes(focusedItemId)) {
        const oldIndex = oldOrder.indexOf(focusedItemId);
        const nextIds = oldOrder
          .slice(oldIndex + 1)
          .concat(oldOrder.slice(0, Math.max(0, oldIndex)));
        const nextId = nextIds.find((candidate) => visibleIds.includes(candidate));
        if (nextId) pendingLineId.current = `item:${nextId}`;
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
      place?.remember({ lineId: currentLineIdRef.current, search: activeSearchRef.current });
      dispatchConfirmRef.current({ type: "leaveScreen" });
    });
    return () => {
      unsubscribe();
      sendGeneration.current++;
    };
  }, [controller, place]);

  useEffect(() => {
    bufferHandle.current?.replaceAll(buffer.lines);
  }, [buffer.lines]);

  useEffect(() => {
    const lineId = pendingLineId.current;
    if (!lineId || buffer.lines.length === 0) return;
    const index = buffer.lines.findIndex((line) => line.id === lineId);
    if (index >= 0) {
      pendingLineId.current = null;
      jumpToLine(index);
    }
  }, [buffer.lines, jumpToLine]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const openComposer = useCallback(
    (next: Exclude<Composer, null>) => {
      const nextItemId = "itemId" in next ? next.itemId : null;
      const item = nextItemId
        ? (visible.find(({ item: candidate }) => candidate.id === nextItemId)?.item ?? null)
        : null;
      const draftKey = next.kind === "failure" ? "failure" : `${next.kind}:${nextItemId}`;
      if (next.kind === "reply" && nextItemId) {
        setOpenThreads((prev) => new Set(prev).add(nextItemId));
        setFailureChatOpen(false);
      }
      if (next.kind === "reject") setFailureChatOpen(false);
      if (next.kind === "failure") setFailureChatOpen(true);
      setComposer(next);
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
          target: { projectId: null, worktreeId: null, conversationId: null },
          max: next.kind === "reject" ? maxRejectReasonLength : maxMessageLength,
        },
        initialText: draftsRef.current[draftKey] ?? "",
        emptyMessage:
          next.kind === "reject"
            ? "理由を書くと却下できます"
            : next.kind === "failure"
              ? "メッセージを書いてから送ってください"
              : "コメントを書いてから送ってください",
        change(text) {
          setDraft(draftKey, text);
        },
        close(text) {
          setDraft(draftKey, text);
          setComposer(null);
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
            setComposer(null);
            await store.reloadList();
            return true;
          } catch (error) {
            throw new Error(`送れませんでした: ${errorMessage(error)}`);
          }
        },
      };
      controller.openPrompt(spec);
    },
    [api, controller, improvements, lastApply, store, visible],
  );

  const closeFailurePanel = useCallback(() => {
    setHiddenApplyId(lastApply?.id ?? null);
    setFailureChatOpen(false);
    if (composer?.kind === "failure") controller.closePrompt();
  }, [composer, controller, lastApply]);

  const currentRow = buffer.meta[cursorLine] ?? null;
  const currentItemId = currentRow?.itemId ?? null;
  const currentEntry = currentItemId
    ? (visible.find(({ item }) => item.id === currentItemId) ?? null)
    : null;

  const searchHighlight = useMemo(() => {
    const term = (searchOpen ? searchTerm : activeSearch).trim();
    if (term === "") return [];
    const sensitive = /[A-Z]/.test(term);
    const needle = sensitive ? term : term.toLowerCase();
    return EditorView.decorations.compute(["doc"], (state) => {
      const ranges: ReturnType<Decoration["range"]>[] = [];
      for (let number = 1; number <= state.doc.lines; number++) {
        const line = state.doc.line(number);
        const hay = sensitive ? line.text : line.text.toLowerCase();
        let at = hay.indexOf(needle);
        while (at >= 0) {
          ranges.push(
            Decoration.mark({
              style: "background-color: rgb(79 70 229 / 24%); border-radius: 2px",
            }).range(line.from + at, line.from + at + term.length),
          );
          at = hay.indexOf(needle, at + term.length);
        }
      }
      return Decoration.set(ranges, true);
    });
  }, [searchOpen, searchTerm, activeSearch]);

  const showSearch = searchOpen;
  const searchQuery = searchOpen ? searchTerm : activeSearch;
  const matches = searchMatches(buffer.meta, searchQuery);
  const currentMatchIndex = matches.indexOf(cursorLine);
  const openThreadForMatch = (index: number) => {
    const row = buffer.meta[index];
    if (row?.type === "thread" && row.itemId) {
      setOpenThreads((prev) => new Set(prev).add(row.itemId!));
    }
  };
  const jumpToMatch = (index: number) => {
    openThreadForMatch(index);
    jumpToLine(index);
  };
  const onSearchChange = (value: string) => {
    setSearchTerm(value);
    const term = value.trim();
    if (!term) {
      jumpToLine(searchStart);
      controller.notify("", "info");
      return;
    }
    const found = findMatch(buffer.meta, term, searchStart - 1, 1);
    if (!found) {
      controller.notify(`見つかりません: ${term}`, "info");
      return;
    }
    jumpToMatch(found.index);
  };
  const confirmSearch = () => {
    const term = searchTerm.trim();
    if (!term) {
      setSearchOpen(false);
      controller.focus("main");
      return;
    }
    if (matches.length === 0) {
      controller.notify(`見つかりません: ${term}`, "info");
      return;
    }
    setActiveSearch(term);
    setSearchOpen(false);
    setCursorLine((line) => line);
    controller.focus("main");
  };
  const cancelSearch = () => {
    setSearchOpen(false);
    setActiveSearch("");
    setSearchTerm("");
    jumpToLine(searchStart);
    controller.focus("main");
  };
  const repeatSearch = (direction: 1 | -1) => {
    const term = activeSearch.trim();
    if (!term) return;
    const from = controller.windowPosition("main")?.line ?? cursorLine;
    const found = findMatch(buffer.meta, term, from, direction);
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

  const liveCursorLine = () => controller.windowPosition("main")?.line ?? cursorLine;
  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const key = eventKey(event.nativeEvent);
    const target = event.target as HTMLElement;
    const typing =
      target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
    if (confirmState.status === "confirming") {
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
    }
    const snapshot = controller.snapshot();
    if (snapshot.prompt) {
      if (key === "/" && snapshot.mode === "NORMAL") {
        event.preventDefault();
        event.stopPropagation();
        controller.closePrompt();
        setSearchStart(liveCursorLine());
        setSearchTerm("");
        setSearchOpen(true);
      }
      return;
    }
    if (typing) return;
    if (key === "/" && !searchOpen) {
      event.preventDefault();
      event.stopPropagation();
      setSearchStart(cursorLine);
      setSearchTerm("");
      setSearchOpen(true);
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
    const line = liveCursorLine();
    const row = buffer.meta[line];
    if (key === "<CR>") {
      if (row?.type === "thread" && row.itemId) {
        event.preventDefault();
        event.stopPropagation();
        setOpenThreads((prev) => {
          const next = new Set(prev);
          if (next.has(row.itemId!)) next.delete(row.itemId!);
          else next.add(row.itemId!);
          return next;
        });
      } else if (row?.type === "more" && row.itemId) {
        event.preventDefault();
        event.stopPropagation();
        setExpanded((prev) => new Set(prev).add(row.itemId!));
      }
      return;
    }
    const liveEntry = row?.itemId
      ? (visible.find(({ item }) => item.id === row.itemId) ?? null)
      : null;
    if (!liveEntry) return;
    if (key === "i") {
      if (
        row &&
        row.itemId &&
        (row.type === "thread" ||
          row.type === "background" ||
          row.type === "comment" ||
          (row.type === "note" && openThreads.has(row.itemId)))
      ) {
        event.preventDefault();
        event.stopPropagation();
        openComposer({ kind: "reply", itemId: row.itemId, improvementId: row.improvementId });
      }
      return;
    }
    if (key === "a") {
      event.preventDefault();
      event.stopPropagation();
      void openAdopt(liveEntry.improvement, liveEntry.item);
      return;
    }
    if (key === "x") {
      if (!canOperateItem(liveEntry.item)) return;
      event.preventDefault();
      event.stopPropagation();
      openComposer({ kind: "reject", itemId: liveEntry.item.id });
    }
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    const disclosure = target?.closest?.("[data-buffer-disclosure]");
    if (!disclosure) return;
    const lineId = disclosure.getAttribute("data-buffer-disclosure");
    if (!lineId) return;
    if (lineId.startsWith("more:")) {
      const itemId = lineId.slice("more:".length);
      setExpanded((prev) => new Set(prev).add(itemId));
      event.preventDefault();
      event.stopPropagation();
    } else if (lineId.startsWith("thread:")) {
      const itemId = lineId.slice("thread:".length);
      setOpenThreads((prev) => {
        const next = new Set(prev);
        if (next.has(itemId)) next.delete(itemId);
        else next.add(itemId);
        return next;
      });
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onRound = async () => {
    if (roundSending) return;
    setRoundSending(true);
    try {
      await api.round();
      await store.reloadRound();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
    } finally {
      setRoundSending(false);
    }
  };

  const openFailureChat = () => {
    setFailureChatOpen(true);
    if (!failureReplying) openComposer({ kind: "failure" });
  };

  const lastApplyHidden = !lastApply || lastApply.id === hiddenApplyId;
  const conflictItems = visible.filter(({ item }) => item.conflictResolved).map(({ item }) => item);
  const diffFixed =
    lastApply?.messages.some((message) => message.author === "ai" && message.changedDiff) ?? false;

  return (
    <Frame title={improvementsTitle} side="main">
      <div
        ref={rootRef}
        className="flex min-h-0 flex-1 flex-col"
        onKeyDownCapture={onKeyDownCapture}
        onClickCapture={onClickCapture}
        onKeyUp={updateCursor}
        onMouseUp={updateCursor}
      >
        <HeaderBar
          summary={summary}
          round={round}
          formatTime={formatTime}
          roundSending={roundSending}
          onRound={() => void onRound()}
          adoptedCount={adoptedItems.length}
          applyDisabled={adoptedItems.length === 0 || confirmState.status === "sending"}
          onApply={() => dispatchConfirm({ type: "request", adoptedCount: adoptedItems.length })}
          confirmStatus={confirmState.status}
          onYes={() => dispatchConfirm({ type: "request", adoptedCount: adoptedItems.length })}
          onNo={() => dispatchConfirm({ type: "close" })}
          applyRef={applyButtonRef}
          noRef={noButtonRef}
          onConfirmBlur={(focusOutside) => dispatchConfirm({ type: "close", focusOutside })}
          notice={confirmState.status === "sending" ? "反映しています" : notice}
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
            onToggleChat={() => {
              if (failureChatOpen) setFailureChatOpen(false);
              else openFailureChat();
            }}
            failureReplying={failureReplying}
            onReply={() => openComposer({ kind: "failure" })}
            diffFixed={diffFixed}
          />
        ) : null}
        <ConflictPanel items={conflictItems} />
        <div className="relative z-0 min-h-0 flex-1 overflow-hidden">
          {snapshot.data === null ? (
            <p className="p-4 text-[13px] text-muted">
              {snapshot.error ? snapshot.error : "読み込み中"}
            </p>
          ) : (
            <BufferControllerContext value={controller}>
              <Buffer
                side="main"
                viewName="improvements"
                posKey="/improvements:main"
                lines={buffer.lines}
                display={searchHighlight}
                restorePosition
                onReady={(handle) => {
                  bufferHandle.current = handle;
                  const pending = pendingLineId.current;
                  if (pending) {
                    const index = buffer.lines.findIndex((line) => line.id === pending);
                    if (index >= 0) {
                      pendingLineId.current = null;
                      handle.jumpTo(index, { remember: false });
                      setCursorLine(index);
                    }
                  }
                  updateCursor();
                }}
              />
            </BufferControllerContext>
          )}
        </div>
        {showSearch ? (
          <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-4 py-1 text-[13px]">
            <span className="text-muted">/</span>
            <input
              ref={searchInputRef}
              aria-label="検索"
              className="min-w-0 flex-1 bg-transparent font-mono outline-none"
              value={searchQuery}
              onChange={(event) => {
                if (searchOpen) onSearchChange(event.target.value);
                else setSearchTerm(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirmSearch();
                } else if (event.key === "Escape" || (event.ctrlKey && event.key === "[")) {
                  event.preventDefault();
                  cancelSearch();
                }
              }}
            />
            <span className="whitespace-nowrap text-muted tabular-nums">
              {matches.length === 0
                ? "0 件"
                : `${currentMatchIndex >= 0 ? currentMatchIndex + 1 : 1}/${matches.length}`}
            </span>
            <span className="whitespace-nowrap text-muted">Enter 確定　Esc やめる</span>
          </div>
        ) : null}
        <ItemActionBar
          item={currentEntry?.item ?? null}
          onAdopt={() => {
            if (currentEntry) void openAdopt(currentEntry.improvement, currentEntry.item);
          }}
          onReject={() => {
            if (currentEntry) openComposer({ kind: "reject", itemId: currentEntry.item.id });
          }}
          onReply={() => {
            if (currentEntry)
              openComposer({
                kind: "reply",
                itemId: currentEntry.item.id,
                improvementId: currentEntry.improvement.id,
              });
          }}
          replyingPrompt={composer?.kind === "reply"}
        />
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
