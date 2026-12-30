import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 配信の更新の購読のため
import { useEffect } from "react";
import type {
  Improvement,
  ImprovementFailureMessage,
  ImprovementFile,
} from "../../../shared/api/improvements";
import type { ReadyScreen } from "../../App";
import type { BufferController } from "../../buffer/controller";
import { usePageKeys } from "../../buffer/page-keys";
import {
  createImprovementsStore,
  createUnconsumedConversationsStore,
  ImprovementApiError,
  type ImprovementsApi,
  type ImprovementsStore,
  type UnconsumedConversationsStore,
} from "../../lib/improvements-api";
import {
  canAdoptOrReject,
  canComment,
  commentEmptyText,
  commentAuthor,
  conflictResolvedDescription,
  conflictResolvedTitle,
  emptyMessage,
  failureText as failureLineText,
  fileChange,
  fileFailedText,
  fileLoadingText,
  improvementFileCount,
  inputLabels,
  inputPlaceholders,
} from "../../lib/improvement-words";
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
  inputTarget,
  inputTransition,
  initialInput,
  type InputEffect,
  type InputEvent,
  type InputKind,
  type InputState,
} from "./improvement-input";
import {
  Background,
  CommentCard,
  CommentForm,
  ConflictBlock,
  DiffRows,
  FileRows,
  ImprovementHeading,
  ImprovementOperations,
  RejectForm,
  evidenceKey,
  type ConflictEntry,
} from "./improvement-parts";

export const improvementsTitle = "改善案";

type Props = {
  controller: BufferController;
  store: ImprovementsStore;
  unconsumed: UnconsumedConversationsStore;
  api: ImprovementsApi;
  formatTime: (at: number) => string;
  id?: string;
};

type FileViewRecord = { state: FileViewState; file: ImprovementFile | null };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "操作に失敗しました。";
}

export function ImprovementsPage({ controller, store, unconsumed, api, formatTime, id }: Props) {
  const subscribeStore = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const snapshot = useSyncExternalStore(subscribeStore, store.snapshot);
  const subscribeUnconsumed = useCallback(
    (listener: () => void) => unconsumed.subscribe(listener),
    [unconsumed],
  );
  const unconsumedState = useSyncExternalStore(subscribeUnconsumed, unconsumed.snapshot);
  useEffect(() => {
    unconsumed.dispatch({ type: "open" });
    return () => unconsumed.dispatch({ type: "leave" });
  }, [unconsumed]);
  const data = snapshot.data;
  const round = snapshot.round;
  const improvements = useMemo(
    () => [...(data?.improvements ?? [])].sort((a, b) => b.createdAt - a.createdAt),
    [data],
  );
  const lastApply = data?.lastApply ?? null;

  const evidenceKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const improvement of improvements)
      if (improvement.source !== "criteria")
        for (const lesson of improvement.lessons)
          if (lesson.evidence.length > 0) keys.add(evidenceKey(improvement.id, lesson.id));
    return keys;
  }, [improvements]);
  const [openEvidence, setOpenEvidence] = useState<Set<string>>(() => new Set());
  const keptEvidence = [...openEvidence].filter((key) => evidenceKeys.has(key));
  if (keptEvidence.length !== openEvidence.size) setOpenEvidence(new Set(keptEvidence));
  const toggleEvidence = (key: string) => {
    setOpenEvidence((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noticeTimers = useRef<number[]>([]);
  useEffect(
    () => () => {
      for (const timer of noticeTimers.current) clearTimeout(timer);
    },
    [],
  );
  const showNotice = (text: string) => {
    setNotice(text);
    const timer = window.setTimeout(() => {
      setNotice((current) => (current === text ? null : current));
    }, 3000);
    noticeTimers.current.push(timer);
  };

  const reloadList = useCallback(async () => {
    await store.reloadList();
  }, [store]);

  const [closingApply, setClosingApply] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [failureChatOpenId, setFailureChatOpenId] = useState<string | null>(null);
  const failureChatOpen =
    lastApply !== null && failureChatOpenId === lastApply.id && lastApply.closedAt === null;
  const [failureText, setFailureText] = useState("");
  const [failureError, setFailureError] = useState<string | null>(null);
  const [failureSending, setFailureSending] = useState(false);
  const failureTextRef = useRef("");
  failureTextRef.current = failureText;

  const [openItems, setOpenItems] = useState<Set<string> | null>(null);
  const openItemsRef = useRef<Set<string>>(new Set());
  const initialOpenRef = useRef<string | null | undefined>(undefined);
  if (initialOpenRef.current === undefined && data) {
    const target = id ? improvements.find((entry) => entry.id === id) : improvements[0];
    initialOpenRef.current = (target ?? improvements[0])?.items[0]?.id ?? null;
  }
  const effectiveOpen =
    openItems ?? new Set(initialOpenRef.current ? [initialOpenRef.current] : []);
  openItemsRef.current = effectiveOpen;
  const toggleItem = (itemId: string) => {
    setOpenItems((previous) => {
      const next = new Set(previous ?? effectiveOpen);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };
  const [expandedDiff, setExpandedDiff] = useState<Set<string>>(new Set());

  const fileViewsRef = useRef<Record<string, FileViewRecord>>({});
  const fileTokensRef = useRef<Record<string, number>>({});
  const [, setFileTick] = useState(0);
  const refreshFileViews = () => setFileTick((value) => value + 1);

  const fetchFile = async (itemId: string) => {
    const token = (fileTokensRef.current[itemId] ?? 0) + 1;
    fileTokensRef.current[itemId] = token;
    try {
      const file = await api.file(itemId);
      if (fileTokensRef.current[itemId] !== token) return;
      const current = fileViewsRef.current[itemId];
      if (!current) return;
      fileViewsRef.current[itemId] = { ...current, file };
      dispatchFile(itemId, { type: "response" });
    } catch {
      if (fileTokensRef.current[itemId] !== token) return;
      dispatchFile(itemId, { type: "failure" });
    }
  };

  function processFileEffects(itemId: string, effects: FileViewEffect[]) {
    for (const effect of effects) {
      if (effect.type === "fetch") void fetchFile(itemId);
      else if (effect.type === "discard") {
        fileTokensRef.current[itemId] = (fileTokensRef.current[itemId] ?? 0) + 1;
      }
    }
  }

  function dispatchFile(itemId: string, event: FileViewEvent) {
    const current = fileViewsRef.current[itemId] ?? {
      state: initialFileView,
      file: null,
    };
    const { state, effects } = fileViewTransition(current.state, event);
    fileViewsRef.current = {
      ...fileViewsRef.current,
      [itemId]: {
        state,
        file: state.status === "diff" ? null : current.file,
      },
    };
    refreshFileViews();
    processFileEffects(itemId, effects);
  }

  function toggleFile(itemId: string) {
    const current = fileViewsRef.current[itemId] ?? {
      state: initialFileView,
      file: null,
    };
    if (current.state.status === "loading" || current.state.status === "file")
      dispatchFile(itemId, { type: "close" });
    else dispatchFile(itemId, { type: "request" });
  }

  const [confirmState, setConfirmState] = useState<ConfirmState>(initialConfirm);
  const confirmRef = useRef<ConfirmState>(initialConfirm);
  const confirmBoxRef = useRef<HTMLDivElement | null>(null);
  const applyRef = useRef<HTMLButtonElement | null>(null);
  const yesRef = useRef<HTMLButtonElement | null>(null);
  const noRef = useRef<HTMLButtonElement | null>(null);
  const sendingRef = useRef<HTMLParagraphElement | null>(null);

  const adoptedRefs = () =>
    (store.snapshot().data?.improvements ?? [])
      .filter((entry) => entry.state === "adopted")
      .map((entry) => ({ improvementId: entry.id, diffHash: entry.diffHash }));

  async function sendApply(retryRunId?: string) {
    const refs = adoptedRefs();
    if (refs.length === 0) return;
    try {
      await api.apply(refs, retryRunId);
      dispatchConfirm({ type: "response", status: 202 });
    } catch (failure) {
      const status = failure instanceof ImprovementApiError ? failure.status : 0;
      dispatchConfirm({ type: "failure", status, message: errorMessage(failure) });
    }
  }

  function processConfirmEffects(effects: ConfirmEffect[], fromExternal: boolean) {
    for (const effect of effects) {
      if (effect.type === "reload") {
        if (!fromExternal) void reloadList();
      } else if (effect.type === "send") {
        void sendApply();
      } else if (effect.type === "focusApply") {
        queueMicrotask(() => applyRef.current?.focus());
      } else if (effect.type === "message") {
        showNotice(effect.text);
      } else if (effect.type === "error") {
        setError(effect.text);
      }
    }
  }

  function dispatchConfirm(event: ConfirmEvent, fromExternal = false) {
    const { state, effects } = confirmTransition(confirmRef.current, event);
    confirmRef.current = state;
    setConfirmState(state);
    processConfirmEffects(effects, fromExternal);
  }

  useEffect(() => {
    if (confirmState.status === "confirming") noRef.current?.focus();
    else if (confirmState.status === "sending") sendingRef.current?.focus();
  }, [confirmState.status]);

  const [rejectState, setRejectState] = useState<InputState>(initialInput);
  const rejectRef = useRef<InputState>(initialInput);
  const [rejectText, setRejectText] = useState("");
  const rejectTextRef = useRef("");
  rejectTextRef.current = rejectText;
  const rejectInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [commentState, setCommentState] = useState<InputState>(initialInput);
  const commentRef = useRef<InputState>(initialInput);
  const [commentText, setCommentText] = useState("");
  const commentTextRef = useRef("");
  commentTextRef.current = commentText;
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);

  async function sendReject(improvementId: string, text: string) {
    try {
      await api.reject(improvementId, text);
      dispatchInput("reject", { type: "response" });
    } catch (failure) {
      dispatchInput("reject", { type: "failure", message: errorMessage(failure) });
    }
  }

  async function sendComment(itemId: string, text: string) {
    try {
      await api.comment(itemId, text);
      dispatchInput("comment", { type: "response" });
    } catch (failure) {
      dispatchInput("comment", { type: "failure", message: errorMessage(failure) });
    }
  }

  function processInputEffects(kind: InputKind, effects: InputEffect[], fromExternal: boolean) {
    for (const effect of effects) {
      if (effect.type === "focusInput") {
        queueMicrotask(() => {
          if (kind === "reject") rejectInputRef.current?.focus();
          else commentInputRef.current?.focus();
        });
      } else if (effect.type === "clear") {
        if (kind === "reject") {
          setRejectText("");
          rejectTextRef.current = "";
        } else {
          setCommentText("");
          commentTextRef.current = "";
        }
      } else if (effect.type === "send") {
        if (effect.kind === "reject") void sendReject(effect.targetId, rejectTextRef.current);
        else void sendComment(effect.targetId, commentTextRef.current);
      } else if (effect.type === "reload") {
        if (!fromExternal) void reloadList();
      } else if (effect.type === "rejected") {
        showNotice("却下しました");
        void reloadList();
      } else if (effect.type === "commented") {
        void reloadList();
      } else if (effect.type === "message") {
        showNotice(effect.text);
      }
    }
  }

  function dispatchInput(kind: InputKind, event: InputEvent, fromExternal = false) {
    const ref = kind === "reject" ? rejectRef : commentRef;
    const setState = kind === "reject" ? setRejectState : setCommentState;
    const { state, effects } = inputTransition(ref.current, event);
    ref.current = state;
    setState(state);
    processInputEffects(kind, effects, fromExternal);
  }

  useEffect(() => {
    const state = rejectState;
    if (state.status === "rejecting" || state.status === "commenting")
      rejectInputRef.current?.focus();
  }, [rejectState]);
  useEffect(() => {
    const state = commentState;
    if (state.status === "commenting") commentInputRef.current?.focus();
  }, [commentState]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const page = usePageKeys({
    controller,
    view: "improvements",
    title: improvementsTitle,
    url: "/improvements",
    elementRef: scrollRef,
    confirmation: {
      active: confirmState.status === "confirming",
      escape: true,
      container: () => confirmBoxRef.current,
      answer: (key) => {
        if (key === "y") {
          const adoptedCount = (store.snapshot().data?.improvements ?? []).filter(
            (entry) => entry.state === "adopted",
          ).length;
          setError(null);
          dispatchConfirm({ type: "request", adoptedCount });
        } else {
          dispatchConfirm({ type: "close" });
        }
      },
    },
  });
  const prevItemsRef = useRef<{ itemId: string; improvementId: string; index: number }[]>([]);
  useEffect(() => {
    if (!data) return;
    const currentItems = improvements.flatMap((improvement, index) =>
      improvement.items.map((item) => ({
        itemId: item.id,
        improvementId: improvement.id,
        index,
      })),
    );
    const currentIds = new Set(currentItems.map((entry) => entry.itemId));
    const open = openItemsRef.current;
    if (open.size > 0) {
      const existing = [...open].filter((itemId) => currentIds.has(itemId));
      if (existing.length === 0) {
        const previous = prevItemsRef.current.find((entry) => open.has(entry.itemId));
        const nextImprovement =
          previous && previous.index < improvements.length ? improvements[previous.index] : null;
        const nextItem = nextImprovement?.items[0]?.id ?? null;
        if (nextItem) {
          const next = new Set([nextItem]);
          openItemsRef.current = next;
          setOpenItems(next);
        } else {
          openItemsRef.current = new Set();
          setOpenItems(new Set());
          if (scrollRef.current) scrollRef.current.scrollTop = 0;
        }
      } else if (existing.length !== open.size) {
        const next = new Set(existing);
        openItemsRef.current = next;
        setOpenItems(next);
      }
    }
    prevItemsRef.current = currentItems;
  }, [data, improvements]);

  const cardRefs = useRef(new Map<string, HTMLElement>());
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (!id || scrolledRef.current || !data) return;
    const element = cardRefs.current.get(id);
    if (element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "start" });
      scrolledRef.current = true;
    }
  }, [id, data]);

  const prevDataRef = useRef<NonNullable<typeof data> | null>(null);
  const initialisedRef = useRef(false);
  useEffect(() => {
    if (!data) return;
    const previous = prevDataRef.current;
    prevDataRef.current = data;
    if (!initialisedRef.current) {
      initialisedRef.current = true;
      return;
    }
    if (previous === null || previous === data) return;
    const adoptedSet = (list: readonly Improvement[]) =>
      list
        .filter((entry) => entry.state === "adopted")
        .map((entry) => entry.id)
        .sort()
        .join(",");
    const adoptedChanged = adoptedSet(previous.improvements) !== adoptedSet(data.improvements);
    const previousHashes = new Map(
      previous.improvements.map((entry) => [entry.id, entry.diffHash]),
    );
    const diffHashChanged = data.improvements.some(
      (entry) =>
        entry.state === "adopted" &&
        previousHashes.has(entry.id) &&
        previousHashes.get(entry.id) !== entry.diffHash,
    );
    const replyingIds = (list: readonly Improvement[]) =>
      new Set(
        list.flatMap((entry) => entry.items.filter((item) => item.replying).map((item) => item.id)),
      );
    const applyingIds = (list: readonly Improvement[]) =>
      new Set(list.filter((entry) => entry.state === "applying").map((entry) => entry.id));
    const previousReplying = replyingIds(previous.improvements);
    const nextReplying = replyingIds(data.improvements);
    const previousApplying = applyingIds(previous.improvements);
    const nextApplying = applyingIds(data.improvements);
    const replyingOrApplyingAdded =
      [...nextReplying].some((entry) => !previousReplying.has(entry)) ||
      [...nextApplying].some((entry) => !previousApplying.has(entry));
    dispatchConfirm(
      {
        type: "externalUpdate",
        adoptedChanged,
        diffHashChanged,
        replyingOrApplyingAdded,
      },
      true,
    );
    const rejectTarget = inputTarget(rejectRef.current);
    if (rejectTarget) {
      const improvement = data.improvements.find((entry) => entry.id === rejectTarget.targetId);
      dispatchInput(
        "reject",
        {
          type: "externalUpdate",
          operable: improvement ? canAdoptOrReject(improvement) : false,
          replying: improvement?.items.some((item) => item.replying) ?? false,
        },
        true,
      );
    }
    const commentTarget = inputTarget(commentRef.current);
    if (commentTarget) {
      const improvement = data.improvements.find((entry) =>
        entry.items.some((item) => item.id === commentTarget.targetId),
      );
      const item = improvement?.items.find((entry) => entry.id === commentTarget.targetId);
      dispatchInput(
        "comment",
        {
          type: "externalUpdate",
          operable: improvement && item ? canComment(improvement, item) : false,
          replying: item?.replying ?? false,
        },
        true,
      );
    }
    const itemIds = new Set(
      data.improvements.flatMap((entry) => entry.items.map((item) => item.id)),
    );
    for (const itemId of Object.keys(fileViewsRef.current)) {
      if (!itemIds.has(itemId)) dispatchFile(itemId, { type: "delete" });
      else dispatchFile(itemId, { type: "externalUpdate" });
    }
  }, [data]);

  const [adoptingIds, setAdoptingIds] = useState<Set<string>>(new Set());
  const adopt = async (improvement: Improvement) => {
    if (adoptingIds.has(improvement.id)) return;
    setError(null);
    setAdoptingIds((previous) => new Set(previous).add(improvement.id));
    try {
      await api.adopt(improvement.id, improvement.state !== "adopted");
      await reloadList();
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof ImprovementApiError && failure.status === 409) await reloadList();
    } finally {
      setAdoptingIds((previous) => {
        const next = new Set(previous);
        next.delete(improvement.id);
        return next;
      });
    }
  };

  const closeApply = async () => {
    if (!lastApply || closingApply) return;
    setError(null);
    setClosingApply(true);
    try {
      await api.closeApply(lastApply.id);
      await reloadList();
    } catch (failure) {
      setError(errorMessage(failure));
      if (
        failure instanceof ImprovementApiError &&
        (failure.status === 409 || failure.status === 404)
      )
        await reloadList();
    } finally {
      setClosingApply(false);
    }
  };

  const retryApply = async () => {
    if (retrying || !lastApply) return;
    const refs = adoptedRefs();
    if (refs.length === 0) return;
    setError(null);
    setRetrying(true);
    try {
      await api.apply(refs, lastApply.state === "failed" ? lastApply.id : undefined);
      await reloadList();
    } catch (failure) {
      setError(errorMessage(failure));
      await reloadList();
    } finally {
      setRetrying(false);
    }
  };

  const submitFailureMessage = async () => {
    if (!lastApply || failureSending || !failureTextRef.current.trim()) return;
    setFailureSending(true);
    setFailureError(null);
    try {
      await api.failureMessage(lastApply.id, failureTextRef.current);
      setFailureText("");
      failureTextRef.current = "";
      await reloadList();
    } catch (failure) {
      setFailureError(`送れませんでした: ${errorMessage(failure)}`);
    } finally {
      setFailureSending(false);
    }
  };

  const [pickLimit, setPickLimit] = useState("");
  const [pickError, setPickError] = useState<string | null>(null);
  const [roundSending, setRoundSending] = useState(false);
  const roundState = round?.state ?? null;
  const stopped = round !== null && !round.enabled;
  const startRound = async () => {
    if (roundSending) return;
    const raw = pickLimit.trim();
    let limit: number | undefined;
    if (raw === "") {
      if (stopped) {
        setPickError("改善を止めているときは、拾う会話の件数を入れてください");
        return;
      }
      limit = undefined;
    } else if (/^[1-9][0-9]*$/.test(raw)) limit = Number(raw);
    else {
      setPickError("拾う会話の件数は 1 以上の整数で入力してください");
      return;
    }
    setPickError(null);
    setError(null);
    setRoundSending(true);
    try {
      await api.round(limit);
      await store.reloadRound();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setRoundSending(false);
    }
  };
  const retryRound = async () => {
    if (roundSending) return;
    setPickError(null);
    setError(null);
    setRoundSending(true);
    try {
      await api.retry();
      await store.reloadRound();
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof ImprovementApiError && failure.status === 409)
        await store.reloadRound();
    } finally {
      setRoundSending(false);
    }
  };

  const adoptedCount = improvements.filter((entry) => entry.state === "adopted").length;
  const fileCount = improvementFileCount(improvements.flatMap((entry) => entry.items));
  const lastStarted = roundState?.lastStartedAt
    ? formatTime(roundState.lastStartedAt)
    : "まだありません";
  const roundFailure =
    roundState && !roundState.running && roundState.lastError ? roundState.lastError : null;
  const retryAvailable = roundState?.retry != null;
  const conflictEntries: ConflictEntry[] = improvements.flatMap((improvement) =>
    improvement.items
      .filter((item) => item.conflictResolved)
      .map((item) => ({
        improvementId: improvement.id,
        title: improvement.title,
        path: item.path,
        range: item.range,
      })),
  );
  const rejectTarget = inputTarget(rejectState);
  const commentTarget = inputTarget(commentState);
  const applySending = confirmState.status === "sending";

  return (
    <div
      {...page.rootProps}
      data-improvements-scroll=""
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface"
    >
      <div className="mx-auto flex w-full max-w-[56rem] flex-col gap-4 px-6 py-4 text-[15px] leading-6">
        {notice || error ? (
          <div className="sticky top-0 z-10 -mx-6 flex flex-col gap-1 bg-surface px-6 py-1">
            {notice ? (
              <p role="status" className="text-[13px] text-ink">
                {notice}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-[13px] text-wait">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-[15px] font-bold">改善案</h1>
          <span className="text-[12px] text-muted">
            {improvements.length} 件・{fileCount} ファイル
          </span>
          {adoptedCount > 0 ? (
            <span className="text-[12px] font-bold text-done">採用済み {adoptedCount} 件</span>
          ) : null}
          {unconsumedState.status === "fetched" ? (
            <span className="text-[12px] text-muted tabular-nums">
              未処理の会話 {unconsumedState.count} 件
            </span>
          ) : null}
          <span className="ml-auto text-[12px] text-muted">最後にまとめた時刻: {lastStarted}</span>
          <button
            type="button"
            onClick={() => controller.navigate("/improvements/progress")}
            className="rounded border border-line bg-surface px-2 py-1 text-[12px] text-accent"
          >
            進捗の詳細
          </button>
        </div>

        {lastApply && lastApply.closedAt === null ? (
          <div className="rounded-lg border border-line bg-surface p-3 text-[13px]">
            {lastApply.state === "applying" ? (
              <div>
                <p role="status" className="text-doing">
                  <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                    ◌
                  </span>
                  反映しています
                </p>
                <p className="mt-1 text-[12px] text-muted">終わると自動で読み直します</p>
              </div>
            ) : lastApply.state === "done" ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-done">
                  {lastApply.appliedCount > 0
                    ? `${lastApply.appliedCount} 件の改善案を反映しました`
                    : "反映した改善案はありません"}
                </p>
                <button
                  type="button"
                  disabled={closingApply}
                  className="rounded border border-line px-2 py-1 text-[13px] text-accent disabled:opacity-40"
                  onClick={() => void closeApply()}
                >
                  閉じる
                </button>
              </div>
            ) : (
              <div className="rounded border border-wait bg-ground p-3">
                <p className="font-bold text-wait">前回の反映に失敗しました</p>
                <ul className="mt-1 flex flex-col gap-1 text-[13px] leading-5">
                  {lastApply.failures.map((failure, index) => (
                    <li key={index} className="[overflow-wrap:anywhere]">
                      ・{failureLineText(failure)}
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={closingApply}
                    className="h-9 rounded border border-line px-3 disabled:opacity-40"
                    onClick={() => void closeApply()}
                  >
                    閉じる
                  </button>
                  <button
                    type="button"
                    disabled={adoptedCount === 0 || retrying}
                    className="h-9 rounded border border-line px-3 disabled:opacity-40"
                    onClick={() => void retryApply()}
                  >
                    もう一度反映する
                  </button>
                  <button
                    type="button"
                    className="h-9 rounded border border-line px-3"
                    onClick={() =>
                      setFailureChatOpenId((current) =>
                        current === lastApply.id ? null : lastApply.id,
                      )
                    }
                  >
                    {failureChatOpen ? "AI との会話を閉じる" : "AI と直す"}
                  </button>
                </div>
                {failureChatOpen ? (
                  <div className="mt-2">
                    <div className="flex flex-col gap-2">
                      {lastApply.messages.map((message) => (
                        <FailureMessageCard
                          key={message.id}
                          message={message}
                          formatTime={formatTime}
                        />
                      ))}
                    </div>
                    {lastApply.replying ? (
                      <p role="status" className="mt-2 text-doing">
                        <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                          ◌
                        </span>
                        AI が返信しています…
                      </p>
                    ) : (
                      <>
                        <textarea
                          data-1p-ignore=""
                          aria-label={inputLabels.failureChat}
                          rows={3}
                          value={failureText}
                          disabled={failureSending}
                          onChange={(event) => {
                            setFailureText(event.target.value);
                            failureTextRef.current = event.target.value;
                            setFailureError(null);
                          }}
                          placeholder={inputPlaceholders.failureChat}
                          className="mt-2 block w-full rounded border border-line bg-ground p-2 text-[14px]"
                        />
                        {failureError ? (
                          <p role="alert" className="mt-1 text-[12px] text-wait">
                            {failureError}
                          </p>
                        ) : null}
                        <button
                          type="button"
                          disabled={!failureText.trim() || failureSending}
                          className="mt-2 h-9 rounded bg-accent px-4 text-[14px] font-bold text-white disabled:opacity-40"
                          onClick={() => void submitFailureMessage()}
                        >
                          送る
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        <div className="rounded-lg border border-line bg-surface px-4 py-3 text-[13px]">
          {roundState?.running ? (
            <p role="status" className="text-doing">
              <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                ◌
              </span>
              まとめています
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className={`min-w-0 flex-1 text-[13px] ${stopped ? "text-ink" : "text-muted"}`}>
                  {stopped
                    ? "改善を止めています。件数を入れると、その件数だけまとめます"
                    : "毎日 04:00 と、会話が完了したときに教訓をまとめます"}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-[13px] text-muted">
                    拾う会話の件数
                    <input
                      data-1p-ignore=""
                      type="text"
                      inputMode="numeric"
                      placeholder={
                        stopped ? inputPlaceholders.pickLimitStopped : inputPlaceholders.pickLimit
                      }
                      value={pickLimit}
                      disabled={roundSending}
                      onChange={(event) => {
                        setPickLimit(event.target.value);
                        setPickError(null);
                      }}
                      className="h-9 w-28 rounded border border-line bg-ground px-2 text-[14px] text-ink"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={roundSending}
                    className="h-9 rounded border border-line bg-surface px-4 text-[13px] text-accent disabled:opacity-60"
                    onClick={() => void startRound()}
                  >
                    今すぐまとめる
                  </button>
                </div>
              </div>
              {pickError ? (
                <p role="alert" className="text-[12px] text-wait">
                  {pickError}
                </p>
              ) : null}
              {roundFailure !== null || retryAvailable ? (
                <div className="flex flex-col gap-2 rounded border border-wait bg-ground px-3 py-2">
                  {roundFailure !== null ? (
                    <button
                      type="button"
                      onClick={() => controller.navigate("/improvements/progress")}
                      className="flex min-h-[36px] w-full items-center gap-2 text-left text-[13px] text-wait"
                    >
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        最後の回の失敗: {roundFailure}
                      </span>
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-[18px] leading-none text-muted"
                      >
                        ›
                      </span>
                    </button>
                  ) : (
                    <p className="text-[13px] text-ink">作れなかった改善案があります</p>
                  )}
                  {retryAvailable ? (
                    <button
                      type="button"
                      aria-label="作れなかった改善案をやり直す"
                      disabled={roundSending}
                      className="h-9 rounded border border-line bg-surface px-4 text-[13px] text-accent disabled:opacity-60"
                      onClick={() => void retryRound()}
                    >
                      やり直す
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            ref={applyRef}
            disabled={adoptedCount === 0 || confirmState.status !== "idle"}
            className="h-10 rounded bg-accent px-4 text-[14px] font-bold text-white disabled:opacity-40"
            onClick={() => {
              setError(null);
              dispatchConfirm({ type: "request", adoptedCount });
            }}
          >
            {adoptedCount > 0
              ? `採用した ${adoptedCount} 件を反映する`
              : "採用した改善案を反映する"}
          </button>
          {confirmState.status === "confirming" ? (
            <div
              ref={confirmBoxRef}
              className="flex flex-wrap items-center gap-2 rounded border border-line bg-raised px-3 py-2 text-[13px]"
            >
              <span>{confirmMessage(adoptedCount)}</span>
              <button
                type="button"
                ref={yesRef}
                onClick={() => {
                  setError(null);
                  dispatchConfirm({ type: "request", adoptedCount });
                }}
                className="h-8 rounded border border-line bg-surface px-3 text-accent"
              >
                はい (y)
              </button>
              <button
                type="button"
                ref={noRef}
                onClick={() => dispatchConfirm({ type: "close" })}
                className="h-8 rounded border border-line bg-surface px-3"
              >
                いいえ (n)
              </button>
            </div>
          ) : null}
          {applySending ? (
            <p
              role="status"
              tabIndex={-1}
              ref={sendingRef}
              className="text-[13px] text-doing outline-none"
            >
              反映しています
            </p>
          ) : null}
        </div>

        <ConflictBlock
          entries={conflictEntries}
          title={conflictResolvedTitle}
          description={conflictResolvedDescription}
        />

        {data && improvements.length === 0 ? (
          <div data-empty-improvements="" className="px-4 py-6 text-center">
            <p className="text-[15px] font-bold">反映していない改善案はありません</p>
            <p className="mt-2 text-[13px] text-muted">{emptyMessage()}</p>
          </div>
        ) : null}

        {improvements.map((improvement, index) => {
          const isRejectOpen =
            rejectTarget !== null &&
            rejectTarget.kind === "reject" &&
            rejectTarget.targetId === improvement.id;
          const rejectSending = rejectState.status === "sending";
          return (
            <section
              key={improvement.id}
              data-imp={improvement.id}
              ref={(element) => {
                if (element) cardRefs.current.set(improvement.id, element);
                else cardRefs.current.delete(improvement.id);
              }}
              className="rounded-lg border border-line bg-surface"
            >
              <ImprovementHeading improvement={improvement} />
              <ImprovementOperations
                improvement={improvement}
                rejecting={rejectSending}
                adopting={adoptingIds.has(improvement.id)}
                onReject={() =>
                  dispatchInput("reject", {
                    type: "open",
                    kind: "reject",
                    targetId: improvement.id,
                  })
                }
                onAdopt={() => void adopt(improvement)}
              />
              {isRejectOpen ? (
                <RejectForm
                  key={rejectTarget.targetId}
                  text={rejectText}
                  onText={(value) => {
                    setRejectText(value);
                    rejectTextRef.current = value;
                  }}
                  error={"error" in rejectState ? rejectState.error : null}
                  sending={rejectSending}
                  inputRef={rejectInputRef}
                  onSubmit={() => {
                    if (!rejectTextRef.current.trim() || rejectSending) return;
                    dispatchInput("reject", { type: "request" });
                  }}
                  onCancel={() => dispatchInput("reject", { type: "close" })}
                />
              ) : null}
              <Background
                improvement={improvement}
                proposalNumber={index + 1}
                openEvidence={openEvidence}
                onToggleEvidence={toggleEvidence}
              />
              {improvement.items.map((item) => {
                const open = effectiveOpen.has(item.id);
                const fileView = fileViewsRef.current[item.id] ?? {
                  state: initialFileView,
                  file: null,
                };
                const status = fileView.state.status;
                const fileShown =
                  fileView.file !== null &&
                  (status === "file" || status === "loading" || status === "failed");
                const isCommentOpen =
                  commentTarget !== null &&
                  commentTarget.kind === "comment" &&
                  commentTarget.targetId === item.id;
                const commentSending = commentState.status === "sending";
                const expanded = expandedDiff.has(item.id);
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleItem(item.id)}
                      className="flex min-h-[40px] w-full items-center gap-2 border-t border-line bg-raised px-4 text-left"
                    >
                      <span aria-hidden="true" className="text-muted">
                        {open ? "▾" : "▸"}
                      </span>
                      <span className="min-w-0 flex-1 font-mono text-[12px] [overflow-wrap:anywhere]">
                        {item.path}
                      </span>
                      {item.replying ? (
                        <span className="shrink-0 text-[12px] text-doing">AI が返信しています</span>
                      ) : null}
                      <span className="shrink-0 text-[12px] text-muted">
                        {fileChange(item.diff)}
                      </span>
                    </button>
                    {item.error ? (
                      <p className="px-4 py-1 text-[12px] text-wait">{item.error}</p>
                    ) : null}
                    {open ? (
                      <div className="border-b border-line">
                        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
                          <button
                            type="button"
                            className="h-8 rounded border border-line bg-surface px-2 text-[12px] text-accent"
                            onClick={() => toggleFile(item.id)}
                          >
                            {status === "loading" || status === "file"
                              ? "差分だけに戻す"
                              : "ファイル全体を見る"}
                          </button>
                          {status === "failed" ? (
                            <span className="text-[12px] text-wait">{fileFailedText}</span>
                          ) : null}
                        </div>
                        {fileShown && fileView.file ? (
                          <FileRows
                            file={fileView.file}
                            deleted={item.diff.status === "deleted"}
                            expanded={expanded}
                            onExpand={() =>
                              setExpandedDiff((previous) => new Set(previous).add(item.id))
                            }
                          />
                        ) : (
                          <DiffRows
                            item={item}
                            expanded={expanded}
                            onExpand={() =>
                              setExpandedDiff((previous) => new Set(previous).add(item.id))
                            }
                          />
                        )}
                        {status === "loading" ? (
                          <p className="px-4 py-1 text-[12px] text-muted">{fileLoadingText}</p>
                        ) : null}
                        <div className="px-4 py-2 text-[13px]">
                          {item.comments.length === 0 ? (
                            <p className="text-[12px] text-muted">{commentEmptyText}</p>
                          ) : (
                            <div className="flex flex-col gap-2">
                              {item.comments.map((comment) => (
                                <CommentCard
                                  key={comment.id}
                                  comment={comment}
                                  formatTime={formatTime}
                                />
                              ))}
                            </div>
                          )}
                          {item.replying ? (
                            <p role="status" className="mt-2 text-doing">
                              <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                                ◌
                              </span>
                              AI が返信しています…
                            </p>
                          ) : null}
                          {canComment(improvement, item) ? (
                            <button
                              type="button"
                              disabled={commentSending}
                              className="mt-2 h-9 rounded border border-line bg-surface px-3 text-[13px] disabled:opacity-40"
                              onClick={() =>
                                dispatchInput("comment", {
                                  type: "open",
                                  kind: "comment",
                                  targetId: item.id,
                                })
                              }
                            >
                              コメントする
                            </button>
                          ) : null}
                          {isCommentOpen ? (
                            <CommentForm
                              key={commentTarget.targetId}
                              text={commentText}
                              onText={(value) => {
                                setCommentText(value);
                                commentTextRef.current = value;
                              }}
                              error={"error" in commentState ? commentState.error : null}
                              sending={commentSending}
                              inputRef={commentInputRef}
                              onSubmit={() => {
                                if (!commentTextRef.current.trim() || commentSending) return;
                                dispatchInput("comment", { type: "request" });
                              }}
                              onCancel={() => dispatchInput("comment", { type: "close" })}
                            />
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function FailureMessageCard({
  message,
  formatTime,
}: {
  message: ImprovementFailureMessage;
  formatTime: (at: number) => string;
}) {
  return (
    <div
      className={`rounded border border-line p-2 text-[13px] ${message.author === "developer" ? "bg-raised" : "bg-surface"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
        <span
          className={`inline-block rounded px-1.5 text-[12px] leading-4 font-bold ${
            message.author === "developer" ? "bg-accent text-white" : "bg-raised text-ink"
          }`}
        >
          {commentAuthor(message.author)}
        </span>
        <span>{formatTime(message.createdAt)}</span>
        {message.changedDiff ? (
          <span className="inline-block rounded border border-done px-1.5 text-[12px] leading-4 text-done">
            差分を直しました
          </span>
        ) : null}
      </div>
      <p className={`mt-1 whitespace-pre-wrap ${message.failed ? "text-wait" : ""}`}>
        {message.body}
      </p>
    </div>
  );
}

export function loadImprovementsScreen({
  controller,
  api,
  subscribe,
  formatTime,
  id,
}: {
  controller: BufferController;
  api: ImprovementsApi;
  subscribe: Parameters<typeof createImprovementsStore>[0]["subscribe"];
  formatTime: (at: number) => string;
  id: string | undefined;
}) {
  const store = createImprovementsStore({ api, subscribe });
  const unconsumed = createUnconsumedConversationsStore({ api, subscribe });
  return Promise.resolve<ReadyScreen>({
    kind: "ready",
    title: improvementsTitle,
    fullWindow: true,
    content: (
      <ImprovementsPage
        controller={controller}
        store={store}
        unconsumed={unconsumed}
        api={api}
        formatTime={formatTime}
        id={id}
      />
    ),
  });
}
