import {
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: Buffer の行の差し替え、画面のウィンドウとキーの動作の登録、モーダルの寿命のため
import { useEffect } from "react";
import {
  maxMessageLength,
  maxRejectReasonLength,
  quoteLimitMessage,
  type Improvement,
  type ImprovementFile,
  type ImprovementItemView,
  type ImprovementQuote,
} from "../../../shared/api/improvements";
import type { ReadyScreen } from "../../App";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import {
  SplitWindowContext,
  type BufferController,
  type PromptSpec,
} from "../../buffer/controller";
import type { ActionContext, HelpGroup } from "../../buffer/keymap/registry";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { RightView } from "../../buffer/right-window";
import {
  createImprovementsStore,
  ImprovementApiError,
  type ImprovementsApi,
  type ImprovementsStore,
} from "../../lib/improvements-api";
import { canOperateItem, quoteHeading } from "../../lib/improvement-words";
import {
  buildImprovementBuffer,
  findQuoteRow,
  quoteFromSelection,
  type ImprovementBufferView,
} from "./improvement-buffer";
import {
  confirmMessage,
  confirmTransition,
  initialConfirm,
  type ConfirmEffect,
  type ConfirmEvent,
  type ConfirmState,
} from "./apply-confirm";
import {
  fileViewTransition,
  initialFileView,
  type FileViewEffect,
  type FileViewEvent,
  type FileViewState,
} from "./file-view";
import {
  errorMessage,
  findItem,
  ImprovementThreadPane,
  modalContent,
  type DraftStore,
} from "./improvement-panels";

export const improvementsTitle = "改善案";

export type ImprovementsPlace = { lineId: string | null; search: string };

const improvementRightRenderers = new WeakMap<BufferController, (view: RightView) => ReactNode>();

export function improvementRight(controller: BufferController, view: RightView): ReactNode | null {
  return improvementRightRenderers.get(controller)?.(view) ?? null;
}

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

type FileViewRecord = { state: FileViewState; file: ImprovementFile | null };

function itemIdOfLineId(lineId: string): string | null {
  if (lineId.startsWith("more:file:")) return lineId.slice("more:file:".length);
  if (lineId.startsWith("more:diff:")) return lineId.slice("more:diff:".length);
  if (lineId.startsWith("file:")) {
    const rest = lineId.slice("file:".length);
    const at = rest.indexOf(":");
    return at >= 0 ? rest.slice(0, at) : rest;
  }
  if (lineId.startsWith("diff:")) {
    const rest = lineId.slice("diff:".length);
    const at = rest.indexOf(":");
    return at >= 0 ? rest.slice(0, at) : rest;
  }
  return null;
}

function nextItemTarget(
  itemId: string,
  data: ImprovementsApiData | null,
  view: ImprovementBufferView | null,
): string {
  if (!data || !view) return "header:title";
  const improvement = data.improvements.find((entry) =>
    entry.items.some((item) => item.id === itemId),
  );
  if (improvement) {
    const ids = view.improvementItems.get(improvement.id) ?? [];
    const at = ids.indexOf(itemId);
    if (at >= 0 && at + 1 < ids.length) return `item:${ids[at + 1]}`;
    const index = data.improvements.findIndex((entry) => entry.id === improvement.id);
    for (let next = index + 1; next < data.improvements.length; next++) {
      const first = view.improvementItems.get(data.improvements[next]!.id)?.[0];
      if (first) return `item:${first}`;
    }
  }
  const order = view.itemOrder;
  const position = order.indexOf(itemId);
  if (position >= 0 && position + 1 < order.length) return `item:${order[position + 1]}`;
  return "header:title";
}

type ImprovementsApiData = NonNullable<ReturnType<ImprovementsStore["snapshot"]>["data"]>;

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
  const lastApplyRef = useRef(lastApply);
  lastApplyRef.current = lastApply;
  const dataRef = useRef(data);
  dataRef.current = data;
  const roundRef = useRef(round);
  roundRef.current = round;

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const [lastApplyHidden, setLastApplyHidden] = useState<string | null>(null);
  const lastApplyHiddenRef = useRef(lastApplyHidden);
  lastApplyHiddenRef.current = lastApplyHidden;
  const [failureChatOpen, setFailureChatOpen] = useState(false);
  const failureChatOpenRef = useRef(failureChatOpen);
  failureChatOpenRef.current = failureChatOpen;
  const [failurePendingCount, setFailurePendingCount] = useState<number | null>(null);
  const [roundSending, setRoundSending] = useState(false);
  const roundSendingRef = useRef(roundSending);
  roundSendingRef.current = roundSending;
  const [retrySending, setRetrySending] = useState(false);
  const retrySendingRef = useRef(retrySending);
  retrySendingRef.current = retrySending;
  const [confirmState, setConfirmState] = useState<ConfirmState>(initialConfirm);
  const confirmRef = useRef<ConfirmState>(initialConfirm);
  const [applyingPending, setApplyingPending] = useState(false);

  const draftsRef = useRef<Record<string, string>>({});
  const drafts = useMemo<DraftStore>(
    () => ({
      get: (key) => draftsRef.current[key] ?? "",
      set: (key, text) => {
        draftsRef.current[key] = text;
      },
      clear: (key) => {
        delete draftsRef.current[key];
      },
    }),
    [],
  );

  const mainHandleRef = useRef<BufferHandle | null>(null);
  const bufferRef = useRef<ImprovementBufferView | null>(null);
  const linesRef = useRef<LineInfo[]>([]);
  const pendingCursorIdRef = useRef<string | null>(null);
  const pendingSearchRef = useRef<string | null>(null);
  const pendingQuoteJumpRef = useRef<{
    itemId: string;
    quote: ImprovementQuote;
    from: "thread" | "modal";
  } | null>(null);
  const restoredRef = useRef(false);
  const previousDataRef = useRef<ImprovementsApiData | null>(null);
  const sendGenRef = useRef(0);
  const confirmCancelRef = useRef<(() => void) | null>(null);
  const confirmAcceptedRef = useRef(false);
  const dispatchConfirmRef = useRef<
    (event: ConfirmEvent, options?: { skipReload?: boolean }) => ConfirmState
  >(() => initialConfirm);
  const handlersRef = useRef<Record<string, (ctx: ActionContext) => void | Promise<void>>>({});
  const rightRenderRef = useRef<(view: RightView) => ReactNode>(() => null);

  const fileViewsRef = useRef<Map<string, FileViewRecord>>(new Map());
  const fileGenRef = useRef<Map<string, number>>(new Map());
  const [fileViewsVersion, setFileViewsVersion] = useState(0);

  const adoptedItems = useMemo(
    () =>
      improvements.flatMap((improvement) =>
        improvement.items
          .filter((item) => item.state === "adopted")
          .map((item) => ({ itemId: item.id, headCommit: improvement.headCommit })),
      ),
    [improvements],
  );
  const adoptedRef = useRef(adoptedItems);
  adoptedRef.current = adoptedItems;

  const failureReplyArrived =
    failurePendingCount !== null &&
    (lastApply?.messages.length ?? 0) > failurePendingCount &&
    lastApply?.messages.at(-1)?.author === "ai";
  const failureReplying =
    lastApply?.replying === true || (failurePendingCount !== null && !failureReplyArrived);

  const fileViewsForBuffer = useMemo(() => {
    void fileViewsVersion;
    return new Map(
      [...fileViewsRef.current].map(([itemId, record]) => [
        itemId,
        { status: record.state.status, file: record.file },
      ]),
    );
  }, [fileViewsVersion]);

  const lastApplyShown = lastApply && lastApply.id !== lastApplyHidden ? lastApply : null;
  const buffer = useMemo(
    () =>
      buildImprovementBuffer({
        improvements,
        lastApply: lastApplyShown,
        lastApplyHidden: lastApply === null || lastApply.id === lastApplyHidden,
        round,
        formatTime,
        expanded,
        fileViews: fileViewsForBuffer,
        failureChatOpen,
        failureReplying,
        roundSending,
        retrySending,
        confirmStatus: confirmState.status,
      }),
    [
      improvements,
      lastApply,
      lastApplyShown,
      lastApplyHidden,
      round,
      formatTime,
      expanded,
      fileViewsForBuffer,
      failureChatOpen,
      failureReplying,
      roundSending,
      retrySending,
      confirmState.status,
    ],
  );
  bufferRef.current = buffer;

  const displayLines: LineInfo[] = useMemo(
    () =>
      snapshot.data === null
        ? [{ kind: "skeleton", text: snapshot.error ?? "読み込み中" }]
        : buffer.lines,
    [snapshot.data, snapshot.error, buffer],
  );
  linesRef.current = displayLines;

  const runFileEffects = (itemId: string, effects: FileViewEffect[]) => {
    for (const effect of effects) {
      if (effect.type === "fetch") startFileFetch(itemId);
      else if (effect.type === "discard") {
        fileGenRef.current.set(itemId, (fileGenRef.current.get(itemId) ?? 0) + 1);
      } else if (effect.type === "message") {
        controller.notify(effect.text, "error");
      }
    }
  };

  const dispatchFileView = (itemId: string, event: FileViewEvent) => {
    const current = fileViewsRef.current.get(itemId) ?? {
      state: initialFileView,
      file: null,
    };
    const result = fileViewTransition(current.state, event);
    fileViewsRef.current.set(itemId, { ...current, state: result.state });
    setFileViewsVersion((value) => value + 1);
    runFileEffects(itemId, result.effects);
  };

  const startFileFetch = (itemId: string) => {
    const generation = (fileGenRef.current.get(itemId) ?? 0) + 1;
    fileGenRef.current.set(itemId, generation);
    void api.file(itemId).then(
      (file) => {
        if (fileGenRef.current.get(itemId) !== generation) return;
        const current = fileViewsRef.current.get(itemId) ?? {
          state: initialFileView,
          file: null,
        };
        fileViewsRef.current.set(itemId, { ...current, file });
        dispatchFileView(itemId, { type: "response" });
      },
      () => {
        if (fileGenRef.current.get(itemId) !== generation) return;
        dispatchFileView(itemId, { type: "failure" });
      },
    );
  };

  const itemIdFromLine = (lineId: string | undefined): string | null => {
    if (!lineId) return null;
    return bufferRef.current?.lineItems.get(lineId) ?? null;
  };

  const menuItemId = (lineId: string | undefined, prefix: string): string | null => {
    if (!lineId?.startsWith(prefix)) return null;
    return lineId.slice(prefix.length);
  };

  const placeCursorById = (lineId: string) => {
    const index = linesRef.current.findIndex((line) => line.id === lineId);
    if (index >= 0) mainHandleRef.current?.jumpTo(index, { remember: false });
  };

  const openCommentPrompt = (
    item: ImprovementItemView,
    improvement: Improvement,
    quote: ImprovementQuote | null,
    kind: "question" | "instruct" | null,
  ) => {
    controller.openPrompt(buildCommentSpec(item, improvement, quote, kind));
  };

  const buildCommentSpec = (
    item: ImprovementItemView,
    improvement: Improvement,
    quote: ImprovementQuote | null,
    kind: "question" | "instruct" | null,
  ): PromptSpec => {
    const key = `comment:${item.id}`;
    const label = quote ? (kind === "question" ? "質問" : "指示") : `コメント (${item.path})`;
    const target = quote
      ? `送り先: ${item.path}${quote.source === "file" ? " のファイル全体" : ""}`
      : `送り先: ${item.path}`;
    return {
      label,
      target,
      verb: "送る",
      shell: { max: maxMessageLength },
      initialText: drafts.get(key),
      ...(quote ? { quote: quote.lines, quoteHeading: quoteHeading(quote) } : {}),
      emptyMessage: "コメントを書いてから送ってください",
      change(text) {
        drafts.set(key, text);
      },
      close(text) {
        drafts.set(key, text);
      },
      async submit(text) {
        try {
          await api.comment(item.id, text, quote);
          drafts.clear(key);
          controller.openRight(
            { view: "improvement-thread", target: item.id, parent: improvement.id },
            { focus: false },
          );
          await store.reloadList();
          return true;
        } catch (error) {
          throw new Error(`送れませんでした: ${errorMessage(error)}`);
        }
      },
    };
  };

  const buildRejectSpec = (item: ImprovementItemView): PromptSpec => {
    const key = `reject:${item.id}`;
    return {
      label: "却下の理由",
      target: "書いた理由は改善案に残り、改善案を作る基準を見直すのに使います",
      verb: "却下する",
      shell: { max: maxRejectReasonLength },
      initialText: drafts.get(key),
      emptyMessage: "理由を書くと却下できます",
      change(text) {
        drafts.set(key, text);
      },
      close(text) {
        drafts.set(key, text);
      },
      async submit(text) {
        const target = nextItemTarget(item.id, dataRef.current, bufferRef.current);
        pendingCursorIdRef.current = target;
        try {
          await api.reject(item.id, text);
          drafts.clear(key);
          await store.reloadList();
          return true;
        } catch (error) {
          pendingCursorIdRef.current = null;
          throw new Error(`送れませんでした: ${errorMessage(error)}`);
        }
      },
    };
  };

  const buildFailureSpec = (): PromptSpec => {
    const key = "failure";
    return {
      label: "失敗を AI と直す",
      target: "「どう直せばよいか」を聞いたり、「直して」と頼んだりできます",
      verb: "送る",
      shell: { max: maxMessageLength },
      initialText: drafts.get(key),
      emptyMessage: "メッセージを書いてから送ってください",
      change(text) {
        drafts.set(key, text);
      },
      close(text) {
        drafts.set(key, text);
      },
      async submit(text) {
        const apply = lastApplyRef.current;
        if (!apply) throw new Error("失敗した反映がありません。");
        try {
          await api.failureMessage(apply.id, text);
          setFailurePendingCount(apply.messages.length);
          drafts.clear(key);
          await store.reloadList();
          return true;
        } catch (error) {
          throw new Error(`送れませんでした: ${errorMessage(error)}`);
        }
      },
    };
  };

  const buildPickLimitSpec = (): PromptSpec => {
    const key = "pickLimit";
    const stopped = roundRef.current !== null && !roundRef.current.enabled;
    return {
      label: "拾う会話の件数",
      target: stopped ? "件数 (必須)" : "空なら全部",
      verb: "まとめる",
      singleLine: true,
      allowEmpty: true,
      initialText: drafts.get(key),
      change(text) {
        drafts.set(key, text);
      },
      close(text) {
        drafts.set(key, text);
      },
      async submit(text) {
        const raw = text.trim();
        let limit: number | undefined;
        if (raw === "") {
          if (stopped) {
            controller.notify("改善を止めているときは、拾う会話の件数を入れてください", "error");
            return false;
          }
          limit = undefined;
        } else if (/^[1-9][0-9]*$/.test(raw)) limit = Number(raw);
        else {
          controller.notify("拾う会話の件数は 1 以上の整数で入力してください", "error");
          return false;
        }
        setRoundSending(true);
        try {
          await api.round(limit);
          drafts.clear(key);
          await store.reloadRound();
          return true;
        } catch (error) {
          throw new Error(errorMessage(error));
        } finally {
          setRoundSending(false);
        }
      },
    };
  };

  const promptForCurrentLine = (): PromptSpec | undefined => {
    const line = controller.currentLine("main");
    if (!line?.id) return undefined;
    if (line.id.startsWith("failure:")) {
      const apply = lastApplyRef.current;
      if (!apply || apply.state !== "failed" || failureReplying) return undefined;
      return buildFailureSpec();
    }
    const itemId = itemIdFromLine(line.id);
    if (!itemId) return undefined;
    const found = findItem(dataRef.current?.improvements ?? [], itemId);
    if (!found || !canOperateItem(found.item)) return undefined;
    return buildCommentSpec(found.item, found.improvement, null, null);
  };

  const jumpToItem = (itemId: string) => {
    if (controller.right.current?.view === "improvement-thread")
      controller.pushJump("right", controller.windowPosition("right")?.line ?? 0);
    controller.focus("main");
    placeCursorById(`item:${itemId}`);
  };

  const attemptQuoteJump = () => {
    const pending = pendingQuoteJumpRef.current;
    if (!pending) return;
    const { itemId, quote, from } = pending;
    if (quote.source === "background") {
      pendingQuoteJumpRef.current = null;
      return;
    }
    const view = bufferRef.current;
    if (!view || !view.itemOrder.includes(itemId)) {
      pendingQuoteJumpRef.current = null;
      return;
    }
    if (quote.source === "file") {
      const record = fileViewsRef.current.get(itemId);
      if (!record || record.state.status === "diff") {
        dispatchFileView(itemId, { type: "request" });
        return;
      }
      if (record.state.status === "loading") return;
      if (record.state.status === "failed" && !record.file) return;
    }
    const index = findQuoteRow({
      lines: linesRef.current,
      quoteRows: view.quoteRows,
      itemId,
      quote,
    });
    if (index === null) {
      const record = fileViewsRef.current.get(itemId);
      if (quote.source === "file" && record?.state.status !== "file") return;
      if (!expandedRef.current.has(itemId)) {
        setExpanded((previous) => new Set(previous).add(itemId));
        return;
      }
      pendingQuoteJumpRef.current = null;
      return;
    }
    pendingQuoteJumpRef.current = null;
    if (from === "thread")
      controller.pushJump("right", controller.windowPosition("right")?.line ?? 0);
    else controller.pushJump("main", controller.windowPosition("main")?.line ?? 0);
    controller.focus("main");
    mainHandleRef.current?.jumpTo(index, { remember: false });
  };

  const jumpToQuote = (itemId: string, quote: ImprovementQuote, from: "thread" | "modal") => {
    if (quote.source === "background") return;
    pendingQuoteJumpRef.current = { itemId, quote, from };
    const record = fileViewsRef.current.get(itemId);
    if (quote.source === "file") {
      if (!record || record.state.status === "diff" || record.state.status === "failed")
        dispatchFileView(itemId, { type: "request" });
    } else if (record) {
      if (record.state.status === "file" || record.state.status === "loading")
        dispatchFileView(itemId, { type: "close" });
      else if (record.state.status === "failed") dispatchFileView(itemId, { type: "open" });
    }
    attemptQuoteJump();
  };

  const openBackgroundModal = (itemId: string, initialQuote?: ImprovementQuote) => {
    const found = findItem(dataRef.current?.improvements ?? [], itemId);
    if (!found) return;
    const { modal } = modalContent({
      controller,
      store,
      api,
      formatTime,
      itemId: found.item.id,
      improvementId: found.improvement.id,
      drafts,
      initialQuote,
      onJumpQuote: (target, quote, from) => jumpToQuote(target, quote, from),
    });
    controller.openModal(modal);
  };

  const dispatchConfirm = (event: ConfirmEvent, options?: { skipReload?: boolean }) => {
    const result = confirmTransition(confirmRef.current, event);
    confirmRef.current = result.state;
    setConfirmState(result.state);
    if (result.state.status !== "confirming") {
      confirmCancelRef.current?.();
      confirmCancelRef.current = null;
    }
    for (const effect of result.effects) runConfirmEffect(effect, options);
    return result.state;
  };
  dispatchConfirmRef.current = dispatchConfirm;

  const runConfirmEffect = (effect: ConfirmEffect, options?: { skipReload?: boolean }) => {
    if (effect.type === "reload") {
      if (!options?.skipReload) void store.reloadList().then(() => setApplyingPending(false));
    } else if (effect.type === "send") {
      const generation = ++sendGenRef.current;
      void (async () => {
        try {
          await api.apply(adoptedRef.current);
          if (generation !== sendGenRef.current) return;
          dispatchConfirmRef.current({ type: "response", status: 202 });
        } catch (error) {
          if (generation !== sendGenRef.current) return;
          const status = error instanceof ImprovementApiError ? error.status : 500;
          dispatchConfirmRef.current({
            type: "failure",
            status,
            message: errorMessage(error),
          });
        }
      })();
    } else if (effect.type === "detach") {
      sendGenRef.current++;
    } else if (effect.type === "message") {
      if (effect.text === "反映しています") setApplyingPending(true);
      else controller.notify(effect.text, "info");
    } else if (effect.type === "error") {
      controller.notify(effect.text, "error");
    }
  };

  const pressApply = () => {
    if (confirmRef.current.status !== "idle") return;
    const adopted = adoptedRef.current;
    if (adopted.length < 1) return;
    const next = dispatchConfirm({ type: "request", adoptedCount: adopted.length });
    if (next.status !== "confirming") return;
    const cancel = controller.confirm(
      confirmMessage(adopted.length),
      controller.context("main"),
      () => {
        confirmAcceptedRef.current = true;
        dispatchConfirmRef.current({ type: "request", adoptedCount: adopted.length });
      },
    );
    confirmCancelRef.current = cancel;
    if (controller.snapshot().confirmation === null) {
      dispatchConfirm({ type: "close" });
      confirmCancelRef.current = null;
    }
  };

  const sendRetryRound = async () => {
    if (roundSendingRef.current) return;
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

  const retryApply = async () => {
    const apply = lastApplyRef.current;
    if (!apply || retrySendingRef.current) return;
    setRetrySending(true);
    try {
      await api.apply(adoptedRef.current, apply.state === "failed" ? apply.id : undefined);
      setLastApplyHidden(null);
      await store.reloadList();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
      if (error instanceof ImprovementApiError && error.status === 409) await store.reloadList();
    } finally {
      setRetrySending(false);
    }
  };

  const closeFailurePanel = () => {
    setLastApplyHidden(lastApplyRef.current?.id ?? null);
    setFailureChatOpen(false);
    if (controller.snapshot().prompt?.label === "失敗を AI と直す") controller.closePrompt();
  };

  const toggleFailureChat = () => {
    if (failureChatOpenRef.current) {
      setFailureChatOpen(false);
      if (controller.snapshot().prompt?.label === "失敗を AI と直す") controller.closePrompt();
      return;
    }
    setFailureChatOpen(true);
    if (!failureReplying) controller.openPrompt(buildFailureSpec());
  };

  const adoptItem = async (item: ImprovementItemView) => {
    if (!canOperateItem(item)) return;
    try {
      await api.adopt(item.id, item.state !== "adopted");
      await store.reloadList();
    } catch (error) {
      controller.notify(errorMessage(error), "error");
    }
  };

  handlersRef.current = {
    "improvement.question": (ctx) => quoteAction(ctx, "question"),
    "improvement.instruct": (ctx) => quoteAction(ctx, "instruct"),
    "improvement.background": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = itemIdFromLine(line?.id);
      if (!itemId) {
        controller.notify("変更の行で押してください", "error");
        return;
      }
      openBackgroundModal(itemId);
    },
    "improvement.expand": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = itemIdFromLine(line?.id);
      if (itemId) setExpanded((previous) => new Set(previous).add(itemId));
    },
    "diff.expand": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = itemIdFromLine(line?.id);
      if (itemId) setExpanded((previous) => new Set(previous).add(itemId));
    },
    "diff.collapse": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = itemIdFromLine(line?.id);
      if (itemId)
        setExpanded((previous) => {
          const next = new Set(previous);
          next.delete(itemId);
          return next;
        });
    },
    "improvement.apply": () => pressApply(),
    "improvement.round": () => controller.openPrompt(buildPickLimitSpec()),
    "improvement.progress": () => void controller.navigate("/improvements/progress"),
    "improvement.retry": () => void sendRetryRound(),
    "improvement.retry-apply": () => void retryApply(),
    "improvement.toggle-chat": () => toggleFailureChat(),
    "improvement.close-apply": () => closeFailurePanel(),
    "improvement.adopt": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = menuItemId(line?.id, "adopt:");
      if (!itemId) return;
      const found = findItem(dataRef.current?.improvements ?? [], itemId);
      if (found) void adoptItem(found.item);
    },
    "improvement.reject": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = menuItemId(line?.id, "reject:");
      if (!itemId) return;
      const found = findItem(dataRef.current?.improvements ?? [], itemId);
      if (!found || !canOperateItem(found.item)) return;
      controller.openPrompt(buildRejectSpec(found.item));
    },
    "improvement.view-file": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = menuItemId(line?.id, "view-file:");
      if (itemId) dispatchFileView(itemId, { type: "request" });
    },
    "improvement.back-to-diff": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = menuItemId(line?.id, "back-to-diff:");
      if (!itemId) return;
      dispatchFileView(itemId, { type: "close" });
      pendingCursorIdRef.current = `item:${itemId}`;
    },
    "improvement.open-thread": (ctx) => {
      const line = linesRef.current[ctx.line];
      const itemId = itemIdFromLine(line?.id);
      if (!itemId) return;
      const found = findItem(dataRef.current?.improvements ?? [], itemId);
      if (found)
        controller.openRight({
          view: "improvement-thread",
          target: found.item.id,
          parent: found.improvement.id,
        });
    },
  };

  function quoteAction(ctx: ActionContext, kind: "question" | "instruct") {
    const view = bufferRef.current;
    if (!view) return;
    const result = quoteFromSelection({
      lines: linesRef.current,
      quoteRows: view.quoteRows,
      selection: ctx.selection,
      cursorLine: ctx.line,
    });
    if (!result.ok) {
      controller.notify(
        result.reason === "limit" ? quoteLimitMessage : "変更の行で押してください",
        "error",
      );
      return;
    }
    const found = findItem(dataRef.current?.improvements ?? [], result.itemId);
    if (!found) return;
    openCommentPrompt(found.item, found.improvement, result.quote, kind);
  }

  const currentLineIdMapped = (): string | null => {
    const id = controller.windowPosition("main")?.id ?? null;
    if (!id) return null;
    if (id.startsWith("file:") || id.startsWith("more:file:")) {
      const itemId = itemIdOfLineId(id);
      if (itemId) return `item:${itemId}`;
    }
    return id;
  };

  const handleStoreChange = () => {
    const next = store.snapshot().data;
    const previous = previousDataRef.current;
    if (previous === next) return;
    previousDataRef.current = next;
    if (next && !restoredRef.current) {
      restoredRef.current = true;
      const remembered = place?.read() ?? null;
      if (id) {
        const improvement = next.improvements.find((entry) => entry.id === id);
        if (!improvement) {
          controller.notify("改善案が見つかりません", "error");
          if (splitId !== undefined && splitId !== controller.snapshot().splitId)
            controller.replaceViewUrlInSplit(splitId, "/improvements");
          else controller.replaceViewUrl("/improvements");
        } else {
          const first = improvement.items.find(
            (item) => item.state !== "applied" && item.state !== "rejected",
          );
          if (first) pendingCursorIdRef.current = `item:${first.id}`;
        }
      } else if (remembered) {
        if (remembered.lineId) {
          const target = remembered.lineId;
          const itemId =
            target.startsWith("file:") || target.startsWith("more:file:")
              ? itemIdOfLineId(target)
              : null;
          pendingCursorIdRef.current = itemId ? `item:${itemId}` : target;
        }
        if (remembered.search) pendingSearchRef.current = remembered.search;
      }
    }
    if (next) {
      const visibleIds = new Set(
        next.improvements.flatMap((improvement) =>
          improvement.items
            .filter((item) => item.state !== "applied" && item.state !== "rejected")
            .map((item) => item.id),
        ),
      );
      for (const [itemId, record] of fileViewsRef.current) {
        if (!visibleIds.has(itemId)) {
          dispatchFileView(itemId, { type: "delete" });
          fileViewsRef.current.delete(itemId);
          if (pendingQuoteJumpRef.current?.itemId === itemId) pendingQuoteJumpRef.current = null;
          setFileViewsVersion((value) => value + 1);
        } else if (record.state.status === "loading" || record.state.status === "file") {
          dispatchFileView(itemId, { type: "externalUpdate" });
        }
      }
      const right = controller.right.current;
      if (right?.view === "improvement-thread" && !visibleIds.has(right.target))
        controller.closeRight();
    }
    if (previous !== null && next !== null) {
      const adoptedKey = (value: ImprovementsApiData) =>
        new Set(
          value.improvements.flatMap((improvement) =>
            improvement.items
              .filter((item) => item.state === "adopted")
              .map((item) => `${item.id}:${improvement.headCommit}`),
          ),
        );
      const replyingSet = (value: ImprovementsApiData) =>
        new Set(
          value.improvements.flatMap((improvement) =>
            improvement.items
              .filter((item) => item.replying || item.state === "applying")
              .map((item) => item.id),
          ),
        );
      const beforeAdopted = adoptedKey(previous);
      const afterAdopted = adoptedKey(next);
      const adoptedChanged =
        beforeAdopted.size !== afterAdopted.size ||
        [...afterAdopted].some((key) => !beforeAdopted.has(key));
      const beforeReplying = replyingSet(previous);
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

  rightRenderRef.current = (view) => {
    if (view.view !== "improvement-thread" || !view.parent) return null;
    return (
      <ImprovementThreadPane
        key={view.target}
        controller={controller}
        store={store}
        api={api}
        formatTime={formatTime}
        itemId={view.target}
        improvementId={view.parent}
        drafts={drafts}
        onJumpQuote={(itemId, quote) => {
          if (quote.source === "background") {
            openBackgroundModal(itemId, quote);
            return;
          }
          jumpToQuote(itemId, quote, "thread");
        }}
        onJumpItem={jumpToItem}
      />
    );
  };

  useEffect(() => {
    improvementRightRenderers.set(controller, (view) => rightRenderRef.current(view));
    return () => {
      improvementRightRenderers.delete(controller);
    };
  }, [controller]);

  useEffect(() => {
    const actions: {
      name: string;
      label: string;
      group: HelpGroup;
      where: string;
      views: string[];
      range?: boolean;
    }[] = [
      {
        name: "improvement.question",
        label: "改善案の箇所に質問を書く",
        group: "質問と指示",
        where: "改善案の差分とファイル全体",
        views: ["improvements"],
        range: true,
      },
      {
        name: "improvement.instruct",
        label: "改善案の箇所に指示を書く",
        group: "質問と指示",
        where: "改善案の差分とファイル全体",
        views: ["improvements"],
        range: true,
      },
      {
        name: "improvement.background",
        label: "変更の背景を開く",
        group: "会話",
        where: "改善案の変更の単位",
        views: ["improvements"],
      },
      {
        name: "diff.expand",
        label: "差分かファイル全体を開く",
        group: "そのほか",
        where: "改善案の差分とファイル全体",
        views: ["improvements"],
      },
      {
        name: "diff.collapse",
        label: "差分かファイル全体を畳む",
        group: "そのほか",
        where: "改善案の差分とファイル全体",
        views: ["improvements"],
      },
      ...(
        [
          ["improvement.apply", "採用した変更を反映する"],
          ["improvement.round", "今すぐまとめる"],
          ["improvement.progress", "進捗の詳細"],
          ["improvement.retry", "作れなかった改善案をやり直す"],
          ["improvement.retry-apply", "もう一度反映する"],
          ["improvement.toggle-chat", "失敗を AI と直す"],
          ["improvement.close-apply", "前回の反映を閉じる"],
          ["improvement.adopt", "変更の単位を採用する"],
          ["improvement.reject", "変更の単位を却下する"],
          ["improvement.view-file", "ファイル全体を見る"],
          ["improvement.back-to-diff", "差分だけに戻す"],
          ["improvement.open-thread", "変更の単位のスレッドを開く"],
          ["improvement.expand", "畳んだ差分を開く"],
        ] as const
      ).map(([name, label]) => ({
        name,
        label,
        group: "そのほか" as const,
        where: "改善案のメニューの行",
        views: ["improvements"],
      })),
    ];
    const unregisters = actions.map((action) =>
      controller.actions.register({
        ...action,
        run: (ctx) => handlersRef.current[action.name]?.(ctx),
      }),
    );
    const unregisterPrompt = controller.registerWindowPrompt("improvements", () =>
      promptForCurrentLine(),
    );
    return () => {
      unregisterPrompt();
      unregisters.forEach((unregister) => unregister());
    };
  }, [controller]);

  useEffect(() => {
    return controller.subscribe(() => {
      if (
        confirmRef.current.status === "confirming" &&
        controller.snapshot().confirmation === null
      ) {
        queueMicrotask(() => {
          if (confirmRef.current.status === "confirming" && !confirmAcceptedRef.current)
            dispatchConfirmRef.current({ type: "close" });
          confirmAcceptedRef.current = false;
        });
      }
    });
  }, [controller]);

  useEffect(() => {
    const unsubscribe = controller.onLeave(() => {
      place?.remember({
        lineId: currentLineIdMapped(),
        search: mainHandleRef.current?.searchQuery?.() ?? "",
      });
      dispatchConfirmRef.current({ type: "leaveScreen" });
      for (const itemId of fileViewsRef.current.keys())
        dispatchFileView(itemId, { type: "leaveScreen" });
      if (controller.right.current?.view === "improvement-thread") controller.closeRight();
    });
    return () => {
      unsubscribe();
      sendGenRef.current++;
      for (const itemId of fileGenRef.current.keys())
        fileGenRef.current.set(itemId, (fileGenRef.current.get(itemId) ?? 0) + 1);
    };
  }, [controller, place]);

  useEffect(() => {
    dispatchConfirmRef.current({ type: "open" }, { skipReload: true });
  }, []);

  useEffect(() => {
    const handle = mainHandleRef.current;
    if (!handle) return;
    const pending = pendingCursorIdRef.current;
    handle.replaceAll(displayLines, pending ? { missingCursorTarget: pending } : {});
    if (pending) {
      let target = pending;
      let index = displayLines.findIndex((line) => line.id === target);
      if (index < 0 && (target.startsWith("diff:") || target.startsWith("more:diff:"))) {
        const itemId = itemIdOfLineId(target);
        if (itemId) {
          target = `item:${itemId}`;
          index = displayLines.findIndex((line) => line.id === target);
        }
      }
      if (index >= 0) {
        pendingCursorIdRef.current = null;
        handle.jumpTo(index, { remember: false });
      }
    }
    const search = pendingSearchRef.current;
    if (search) {
      pendingSearchRef.current = null;
      handle.restoreSearch?.(search);
    }
    attemptQuoteJump();
  }, [displayLines]);

  useEffect(() => {
    void controllerSnapshot;
    const right = controller.right.current;
    if (right?.view === "improvement-thread") {
      const view = bufferRef.current;
      const visible = view?.itemOrder.includes(right.target) ?? false;
      if (!visible && dataRef.current !== null) controller.closeRight();
    }
  }, [controller, controllerSnapshot]);

  const statusText =
    confirmState.status === "sending" || (applyingPending && lastApply?.state !== "applying")
      ? "反映しています"
      : null;

  return (
    <Frame title={improvementsTitle} side="main">
      <Buffer
        side="main"
        viewName="improvements"
        posKey="/improvements:main"
        lines={displayLines}
        menuStart={1}
        onReady={(handle) => {
          mainHandleRef.current = handle;
        }}
      />
      {statusText ? (
        <div
          role="status"
          aria-label="メッセージ"
          className="relative z-30 flex h-7 shrink-0 items-center border-t border-line bg-surface px-4 text-[13px] text-ink"
        >
          {statusText}
        </div>
      ) : null}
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
