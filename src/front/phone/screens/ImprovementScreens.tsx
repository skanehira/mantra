// oxlint-disable-next-line no-restricted-imports -- DOM API (入力欄へのフォーカス・端末のスクロール) と画面のライフサイクル (アンマウント時の送信の切り離し) のため
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import type { Improvement, ImprovementComment, LastApply } from "../../../shared/api/improvements";
import type { ServerMessage } from "../../../shared/ws";
import { WorkProgressBar } from "../../components/working-line";
import {
  adoptLabel,
  canAdoptOrReject,
  canComment,
  commentAuthor,
  commentEmptyText,
  conflictResolvedDescription,
  conflictResolvedTitle,
  emptyMessage,
  failureText,
  fileChange,
  improvementStateWords,
  inputLabels,
  inputPlaceholders,
  proposalEventWords,
  roundEventWords,
  roundKindText,
  roundStepCountText,
  roundStepName,
  roundStepStateWords,
  targetWords,
} from "../../lib/improvement-words";
import { roundWorkFromSteps } from "../../lib/improvement-work";
import {
  ImprovementApiError,
  reviewCount,
  type ImprovementsApi,
  type ImprovementsStore,
  type UnconsumedConversationsStore,
} from "../../lib/improvements-api";
import { ScreenMessage, Sheet, TopBar } from "../parts";
import type { PhoneNavigation } from "../routes";
import {
  inputTarget,
  inputTransition,
  initialInput,
  type InputEffect,
  type InputEvent,
  type InputKind,
  type InputState,
} from "../../pages/improvements/improvement-input";
import {
  Background,
  CautionBlock,
  CommentCard,
  ConflictBlock,
  DiffRows,
  evidenceKey,
  type ConflictEntry,
} from "../../pages/improvements/improvement-parts";

export type PhoneImprovementServices = {
  api: ImprovementsApi;
  subscribe: (topic: string, receive: (message?: ServerMessage) => void) => () => void;
  count: ImprovementsStore;
  unconsumed: UnconsumedConversationsStore;
  formatTime: (at: number) => string;
  flash: (text: string) => void;
};

type Props = { services: PhoneImprovementServices; navigation: PhoneNavigation };

export function ImprovementsRow({
  store,
  navigation,
}: {
  store: ImprovementsStore;
  navigation: Pick<PhoneNavigation, "open" | "replace">;
}) {
  const { data, round } = useSyncExternalStore(store.subscribe, store.snapshot);
  const count = reviewCount(data?.improvements ?? []);
  const state = round?.state;
  const failure = state && !state.running && state.lastError ? state.lastError : null;
  const retry = state?.retry != null;
  if (failure === null && count === 0 && !retry) return null;
  return (
    <>
      {failure !== null ? (
        <button
          type="button"
          aria-label={`改善案の回に失敗しました ${failure}`}
          className="flex min-h-11 w-full items-start gap-2 border-b border-line bg-raised px-4 py-2 text-left text-left"
          onClick={() => navigation.open("/improvements/progress")}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-bold text-wait">改善案の回に失敗しました</span>
            <span className="block truncate text-[12px] text-muted">{failure}</span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
            ›
          </span>
        </button>
      ) : null}
      {count > 0 ? (
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-2 border-b border-line bg-raised px-4 text-left text-[15px]"
          onClick={() => navigation.replace("/improvements")}
        >
          <span className="flex-1 font-bold">改善案 {count} 件</span>
          <span className="shrink-0 text-[13px] text-muted">レビューを待っています</span>
          <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
            ›
          </span>
        </button>
      ) : retry ? (
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-2 border-b border-line bg-raised px-4 text-left text-[15px]"
          onClick={() => navigation.replace("/improvements")}
        >
          <span className="flex-1 font-bold">改善案</span>
          <span className="shrink-0 text-[13px] text-muted">作れなかった改善案をやり直せます</span>
          <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
            ›
          </span>
        </button>
      ) : null}
    </>
  );
}

function adoptedRefs(improvements: readonly Improvement[]) {
  return improvements
    .filter((improvement) => improvement.state === "adopted")
    .map((improvement) => ({
      improvementId: improvement.id,
      diffHash: improvement.diffHash,
    }));
}

function RoundRow({
  store,
  services,
  navigation,
}: {
  store: ImprovementsStore;
  services: PhoneImprovementServices;
  navigation: Pick<PhoneNavigation, "open">;
}) {
  const { round } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [sending, setSending] = useState(false);
  const [pickLimit, setPickLimit] = useState("");
  const [limitError, setLimitError] = useState<string | null>(null);
  const state = round?.state;
  const stopped = round !== null && !round.enabled;
  const failure = state && !state.running && state.lastError ? state.lastError : null;
  const retry = state?.retry != null;
  const start = async () => {
    if (sending) return;
    const raw = pickLimit.trim();
    let limit: number | undefined;
    if (raw === "") {
      if (stopped) {
        setLimitError("改善を止めているときは、拾う会話の件数を入れてください");
        return;
      }
      limit = undefined;
    } else if (/^[1-9][0-9]*$/.test(raw)) limit = Number(raw);
    else {
      setLimitError("拾う会話の件数は 1 以上の整数で入力してください");
      return;
    }
    setLimitError(null);
    setSending(true);
    try {
      await services.api.round(limit);
      await store.reloadRound();
    } catch (error) {
      services.flash(error instanceof Error ? error.message : "回を始められませんでした。");
    } finally {
      setSending(false);
    }
  };
  const retryRound = async () => {
    if (sending) return;
    setLimitError(null);
    setSending(true);
    try {
      await services.api.retry();
      await store.reloadRound();
    } catch (error) {
      services.flash(error instanceof Error ? error.message : "回を始められませんでした。");
      if (error instanceof ImprovementApiError && error.status === 409) await store.reloadRound();
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="border-b border-line px-4 py-3 text-[12px] text-muted">
      {state?.running ? (
        <p role="status" className="text-doing">
          <span aria-hidden="true" className="mr-1 inline-block animate-spin">
            ◌
          </span>
          まとめています
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className={stopped ? "text-ink" : "text-muted"}>
            {stopped
              ? "改善を止めています。件数を入れると、その件数だけまとめます"
              : "毎日 04:00 と、会話が完了したときに教訓をまとめます"}
          </p>
          {failure !== null || retry ? (
            <div className="flex flex-col gap-2 rounded-lg border border-wait bg-ground px-3 py-2">
              {failure !== null ? (
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center gap-2 text-left text-[13px] text-wait"
                  onClick={() => navigation.open("/improvements/progress")}
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    最後の回の失敗: {failure}
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
                    ›
                  </span>
                </button>
              ) : (
                <p className="text-[13px] text-ink">作れなかった改善案があります</p>
              )}
              {retry ? (
                <button
                  type="button"
                  aria-label="作れなかった改善案をやり直す"
                  disabled={sending}
                  className="h-11 w-full rounded-lg border border-line bg-surface px-4 text-[15px] text-accent disabled:opacity-60"
                  onClick={() => void retryRound()}
                >
                  やり直す
                </button>
              ) : null}
            </div>
          ) : null}
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            拾う会話の件数
            <input
              data-1p-ignore=""
              type="text"
              inputMode="numeric"
              placeholder={stopped ? "件数 (必須)" : "空なら全部"}
              value={pickLimit}
              disabled={sending}
              onChange={(event) => {
                setPickLimit(event.target.value);
                setLimitError(null);
              }}
              className="h-11 w-full rounded border border-line bg-ground px-3 text-[15px]"
            />
          </label>
          {limitError ? (
            <p role="alert" className="text-wait">
              {limitError}
            </p>
          ) : null}
          <button
            type="button"
            disabled={sending}
            className="h-11 rounded border border-line bg-surface px-4 text-[15px] text-accent disabled:opacity-60"
            onClick={() => void start()}
          >
            今すぐまとめる
          </button>
        </div>
      )}
    </div>
  );
}

function LastApplyBox({
  lastApply,
  adoptedCount,
  services,
  store,
  onOpenFailure,
}: {
  lastApply: LastApply;
  adoptedCount: number;
  services: PhoneImprovementServices;
  store: ImprovementsStore;
  onOpenFailure: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const close = async () => {
    if (closing) return;
    setClosing(true);
    try {
      await services.api.closeApply(lastApply.id);
      await store.reloadList();
    } catch (error) {
      services.flash(error instanceof Error ? error.message : "操作に失敗しました。");
      if (error instanceof ImprovementApiError && (error.status === 409 || error.status === 404))
        await store.reloadList();
    } finally {
      setClosing(false);
    }
  };
  const retry = async () => {
    if (retrying || adoptedCount === 0) return;
    setRetrying(true);
    try {
      await services.api.apply(
        adoptedRefs(store.snapshot().data?.improvements ?? []),
        lastApply.state === "failed" ? lastApply.id : undefined,
      );
      await store.reloadList();
    } catch (error) {
      services.flash(error instanceof Error ? error.message : "反映できませんでした。");
    } finally {
      setRetrying(false);
    }
  };
  if (lastApply.state === "applying")
    return (
      <div className="border-b border-line bg-ground px-4 py-2">
        <p role="status" className="text-[13px] text-doing">
          <span aria-hidden="true" className="mr-1 inline-block animate-spin">
            ◌
          </span>
          反映しています
        </p>
        <p className="mt-1 text-[12px] text-muted">終わると自動で読み直します</p>
      </div>
    );
  if (lastApply.state === "done")
    return (
      <div
        data-apply-done=""
        className="flex items-center justify-between border-b border-line bg-surface px-4 py-2 text-[13px]"
      >
        <p className="text-done">
          {lastApply.appliedCount > 0
            ? `${lastApply.appliedCount} 件の改善案を反映しました`
            : "反映した改善案はありません"}
        </p>
        <button
          type="button"
          disabled={closing}
          className="h-11 px-2 text-accent disabled:opacity-40"
          onClick={() => void close()}
        >
          閉じる
        </button>
      </div>
    );
  return (
    <div className="border-b border-line bg-ground px-4 py-2 text-[13px]">
      <div className="rounded border border-wait bg-surface p-3">
        <p className="font-bold text-wait">前回の反映に失敗しました</p>
        <ul className="mt-1 flex flex-col gap-1">
          {lastApply.failures.map((failure, index) => (
            <li key={index} className="[overflow-wrap:anywhere]">
              ・{failureText(failure)}
            </li>
          ))}
        </ul>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={closing}
            className="h-11 rounded border border-line px-3 disabled:opacity-40"
            onClick={() => void close()}
          >
            閉じる
          </button>
          <button
            type="button"
            disabled={adoptedCount === 0 || retrying}
            className="h-11 rounded border border-line px-3 disabled:opacity-40"
            onClick={() => void retry()}
          >
            もう一度反映する
          </button>
          <button
            type="button"
            className="h-11 rounded border border-line px-3"
            onClick={onOpenFailure}
          >
            AI と直す
          </button>
        </div>
      </div>
    </div>
  );
}

function FailureSheet({
  lastApply,
  services,
  store,
  onClose,
}: {
  lastApply: LastApply;
  services: PhoneImprovementServices;
  store: ImprovementsStore;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const tokenRef = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const messages = lastApply.messages;
  const replied =
    pendingCount !== null &&
    messages.length > pendingCount &&
    messages[messages.length - 1]?.author === "ai";
  const replying = lastApply.replying || sending || (pendingCount !== null && !replied);
  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      tokenRef.current++;
    };
  }, []);
  const submit = async () => {
    if (!text.trim() || replying) return;
    setSending(true);
    const token = ++tokenRef.current;
    const sentAt = messages.length;
    try {
      await services.api.failureMessage(lastApply.id, text);
      if (token !== tokenRef.current) return;
      await store.reloadList();
      if (token !== tokenRef.current) return;
      setPendingCount(sentAt);
      setSending(false);
      setText("");
      setError(null);
    } catch (failure) {
      if (token !== tokenRef.current) return;
      setSending(false);
      setPendingCount(null);
      setError(`送れませんでした: ${failure instanceof Error ? failure.message : ""}`);
    }
  };
  return (
    <Sheet
      title="失敗を AI と直す"
      closeLabel="やめる"
      describedBy="送信中は閉じられません"
      onClose={() => {
        if (!sending) onClose();
      }}
    >
      <div className="px-4 pt-3">
        {messages.length > 0 ? (
          <div className="flex flex-col gap-2">
            {messages.map((message) => (
              <div
                key={message.id}
                className={`rounded border border-line p-2 text-[13px] ${message.author === "developer" ? "bg-raised" : "bg-surface"}`}
              >
                <p className="text-[11px] text-muted">
                  {commentAuthor(message.author)}
                  {message.changedDiff ? " 差分を直しました" : ""}
                </p>
                <p className={`mt-1 whitespace-pre-wrap ${message.failed ? "text-wait" : ""}`}>
                  {message.body}
                </p>
              </div>
            ))}
          </div>
        ) : null}
        {replying ? (
          <p role="status" className="mt-2 text-[13px] text-doing">
            <span aria-hidden="true" className="mr-1 inline-block animate-spin">
              ◌
            </span>
            AI が返信しています…
          </p>
        ) : (
          <>
            <textarea
              data-1p-ignore=""
              ref={inputRef}
              aria-label="失敗を AI と直す"
              className="mt-2 block h-28 w-full rounded border border-line p-2 text-[15px]"
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={replying}
            />
            {error ? <p className="mt-1 text-[13px] text-wait">{error}</p> : null}
            <button
              type="button"
              disabled={!text.trim() || replying}
              className="mt-2 h-11 w-full rounded bg-accent text-[15px] text-white disabled:opacity-60"
              onClick={() => void submit()}
            >
              送る
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}

function ImprovementsView({ services, navigation, focusId }: Props & { focusId?: string }) {
  const store = services.count;
  const subscribeStore = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const { data, error } = useSyncExternalStore(subscribeStore, store.snapshot);
  const unconsumedStore = services.unconsumed;
  const subscribeUnconsumed = useCallback(
    (listener: () => void) => unconsumedStore.subscribe(listener),
    [unconsumedStore],
  );
  const unconsumed = useSyncExternalStore(subscribeUnconsumed, unconsumedStore.snapshot);
  useEffect(() => {
    unconsumedStore.dispatch({ type: "open" });
    return () => unconsumedStore.dispatch({ type: "leave" });
  }, [unconsumedStore]);
  const improvements = data?.improvements ?? [];
  const adopted = adoptedRefs(improvements);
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
  const [openItems, setOpenItems] = useState<Set<string> | null>(null);
  const openItemsRef = useRef<Set<string>>(new Set());
  const initialOpenRef = useRef<string | null | undefined>(undefined);
  if (initialOpenRef.current === undefined && improvements.length > 0) {
    const target = focusId
      ? improvements.find((improvement) => improvement.id === focusId)
      : improvements[0];
    initialOpenRef.current = (target ?? improvements[0])?.items[0]?.id ?? null;
  }
  const effectiveOpenItems =
    openItems ?? new Set(initialOpenRef.current ? [initialOpenRef.current] : []);
  openItemsRef.current = effectiveOpenItems;
  const [expandedDiff, setExpandedDiff] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [inputState, setInputState] = useState<InputState>(initialInput);
  const inputRef = useRef<InputState>(initialInput);
  const [inputText, setInputText] = useState("");
  const inputTextRef = useRef("");
  inputTextRef.current = inputText;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [failureOpenId, setFailureOpenId] = useState<string | null>(null);
  const focusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (focusId && typeof focusRef.current?.scrollIntoView === "function")
      focusRef.current.scrollIntoView({ block: "start" });
  }, [focusId, improvements.length]);

  const target = inputTarget(inputState);
  const sheetImprovement =
    target === null
      ? null
      : target.kind === "reject"
        ? (improvements.find((improvement) => improvement.id === target.targetId) ?? null)
        : (improvements.find((improvement) =>
            improvement.items.some((item) => item.id === target.targetId),
          ) ?? null);
  const sheetItem =
    target?.kind === "comment"
      ? (sheetImprovement?.items.find((item) => item.id === target.targetId) ?? null)
      : null;

  async function sendReject(improvementId: string, text: string) {
    try {
      await services.api.reject(improvementId, text);
      dispatchInput({ type: "response" });
    } catch (failure) {
      dispatchInput({
        type: "failure",
        message: failure instanceof Error ? failure.message : "送れませんでした",
      });
    }
  }
  async function sendComment(itemId: string, text: string) {
    try {
      await services.api.comment(itemId, text);
      dispatchInput({ type: "response" });
    } catch (failure) {
      dispatchInput({
        type: "failure",
        message: failure instanceof Error ? failure.message : "送れませんでした",
      });
    }
  }
  function processEffects(effects: InputEffect[], fromExternal: boolean) {
    for (const effect of effects) {
      if (effect.type === "focusInput") queueMicrotask(() => textareaRef.current?.focus());
      else if (effect.type === "clear") {
        setInputText("");
        inputTextRef.current = "";
      } else if (effect.type === "send") {
        if (effect.kind === "reject") void sendReject(effect.targetId, inputTextRef.current);
        else void sendComment(effect.targetId, inputTextRef.current);
      } else if (effect.type === "reload") {
        if (!fromExternal) void store.reloadList();
      } else if (effect.type === "rejected") {
        services.flash("却下しました");
        void store.reloadList();
      } else if (effect.type === "commented") {
        void store.reloadList();
      } else if (effect.type === "message") {
        services.flash(effect.text);
      }
    }
  }
  function dispatchInput(event: InputEvent, fromExternal = false) {
    const { state, effects } = inputTransition(inputRef.current, event);
    inputRef.current = state;
    setInputState(state);
    processEffects(effects, fromExternal);
  }
  useEffect(() => {
    if (inputState.status === "rejecting" || inputState.status === "commenting")
      textareaRef.current?.focus();
  }, [inputState]);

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
    const currentTarget = inputTarget(inputRef.current);
    if (currentTarget) {
      if (currentTarget.kind === "reject") {
        const improvement = data.improvements.find((entry) => entry.id === currentTarget.targetId);
        dispatchInput(
          {
            type: "externalUpdate",
            operable: improvement ? canAdoptOrReject(improvement) : false,
            replying: improvement?.items.some((item) => item.replying) ?? false,
          },
          true,
        );
      } else {
        const improvement = data.improvements.find((entry) =>
          entry.items.some((item) => item.id === currentTarget.targetId),
        );
        const item = improvement?.items.find((entry) => entry.id === currentTarget.targetId);
        dispatchInput(
          {
            type: "externalUpdate",
            operable: improvement && item ? canComment(improvement, item) : false,
            replying: item?.replying ?? false,
          },
          true,
        );
      }
    }
  }, [data]);

  const openSheet = (kind: InputKind, targetId: string) => {
    dispatchInput({ type: "open", kind, targetId });
  };
  const closeSheet = () => {
    if (inputState.status === "sending") return;
    dispatchInput({ type: "close" });
  };
  const submitSheet = () => {
    if (!inputText.trim() || inputState.status === "sending") return;
    dispatchInput({ type: "request" });
  };
  const adopt = async (improvement: Improvement) => {
    if (adoptingId !== null) return;
    setAdoptingId(improvement.id);
    try {
      await services.api.adopt(improvement.id, improvement.state !== "adopted");
      await store.reloadList();
    } catch (failure) {
      services.flash(failure instanceof Error ? failure.message : "操作に失敗しました。");
    } finally {
      setAdoptingId(null);
    }
  };
  const apply = async () => {
    if (applying || adopted.length === 0) return;
    setApplying(true);
    try {
      await services.api.apply(adopted);
      await store.reloadList();
    } catch (failure) {
      services.flash(failure instanceof Error ? failure.message : "反映できませんでした。");
    } finally {
      setApplying(false);
    }
  };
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
  const sending = inputState.status === "sending";

  return (
    <>
      <TopBar title="改善案" />
      <main className="flex flex-1 flex-col overflow-y-auto">
        <div className="flex flex-wrap gap-x-2 border-b border-line px-4 py-2 text-[12px] text-muted tabular-nums">
          <span>レビューを待つ {reviewCount(improvements)} 件</span>
          {unconsumed.status === "fetched" ? <span>未処理の会話 {unconsumed.count} 件</span> : null}
        </div>
        {error ? <ScreenMessage message={error} navigation={navigation} /> : null}
        {lastApply && lastApply.closedAt === null && data ? (
          <LastApplyBox
            key={lastApply.id}
            lastApply={lastApply}
            adoptedCount={adopted.length}
            services={services}
            store={store}
            onOpenFailure={() => setFailureOpenId(lastApply.id)}
          />
        ) : null}
        <RoundRow store={store} services={services} navigation={navigation} />
        <div className="border-b border-line px-4 py-2">
          <button
            type="button"
            disabled={adopted.length === 0 || applying}
            className="h-11 w-full rounded bg-accent text-[15px] text-white disabled:opacity-40"
            onClick={() => void apply()}
          >
            未反映分をまとめて反映する
          </button>
        </div>
        {conflictEntries.length > 0 ? (
          <div className="px-4 py-2">
            <ConflictBlock
              entries={conflictEntries}
              title={conflictResolvedTitle}
              description={conflictResolvedDescription}
            />
          </div>
        ) : null}
        {data && improvements.length === 0 ? (
          <div data-empty-improvements="" className="px-4 py-6 text-center">
            <p className="text-[15px] font-bold">反映していない改善案はありません</p>
            <p className="mt-2 text-[13px] text-muted">{emptyMessage()}</p>
          </div>
        ) : null}
        {improvements.length > 0 ? (
          <div data-improvement-cards="" className="flex flex-col gap-3 bg-ground px-3 py-3">
            {improvements.map((improvement, index) => {
              const names = targetWords(improvement);
              const stateWords = improvementStateWords(improvement.state);
              const anyReplying = improvement.items.some((item) => item.replying);
              const operable = canAdoptOrReject(improvement);
              const isFocus = focusId === improvement.id;
              return (
                <section
                  key={improvement.id}
                  ref={isFocus ? focusRef : undefined}
                  className="overflow-hidden rounded-lg border border-line bg-surface"
                >
                  <div className="px-4 pt-3">
                    <h2 className="text-[15px] font-bold leading-6 [overflow-wrap:anywhere]">
                      {improvement.title}
                    </h2>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {stateWords.text}　{names.full}　{names.note}
                    </p>
                    <p className="mt-1 text-[14px] leading-6 [overflow-wrap:anywhere]">
                      {improvement.body}
                    </p>
                    {improvement.cautions.length > 0 ? (
                      <div className="mb-2 mt-2">
                        <CautionBlock cautions={improvement.cautions} />
                      </div>
                    ) : null}
                    {anyReplying ? (
                      <p className="mt-1 text-[12px] text-doing">AI が返信しています</p>
                    ) : null}
                  </div>
                  {operable ? (
                    <div className="flex flex-wrap gap-2 px-4 py-2">
                      <button
                        type="button"
                        disabled={sending}
                        className="h-11 rounded border border-line px-3 text-[15px] disabled:opacity-40"
                        onClick={() => openSheet("reject", improvement.id)}
                      >
                        却下する
                      </button>
                      <button
                        type="button"
                        disabled={adoptingId === improvement.id}
                        className={`h-11 rounded px-3 text-[15px] ${
                          improvement.state === "adopted"
                            ? "border border-done text-done"
                            : "bg-accent text-white"
                        }`}
                        onClick={() => void adopt(improvement)}
                      >
                        {adoptLabel(improvement)}
                      </button>
                    </div>
                  ) : null}
                  <Background
                    improvement={improvement}
                    proposalNumber={index + 1}
                    phone
                    openEvidence={openEvidence}
                    onToggleEvidence={toggleEvidence}
                  />
                  {improvement.items.map((item) => {
                    const open = effectiveOpenItems.has(item.id);
                    const expanded = expandedDiff.has(item.id);
                    return (
                      <div key={item.id}>
                        <button
                          type="button"
                          aria-expanded={open}
                          className="flex min-h-11 w-full items-center gap-2 border-t border-line bg-raised px-4 text-left"
                          onClick={() =>
                            setOpenItems((prev) => {
                              const next = new Set(prev ?? effectiveOpenItems);
                              if (next.has(item.id)) next.delete(item.id);
                              else next.add(item.id);
                              return next;
                            })
                          }
                        >
                          <span aria-hidden="true" className="text-muted">
                            {open ? "▾" : "▸"}
                          </span>
                          <span className="min-w-0 flex-1 font-mono text-[12px] [overflow-wrap:anywhere]">
                            {item.path}
                          </span>
                          {item.replying ? (
                            <span className="shrink-0 text-[12px] text-doing">
                              AI が返信しています
                            </span>
                          ) : null}
                          <span className="shrink-0 text-[12px] text-muted">
                            {fileChange(item.diff)}
                          </span>
                        </button>
                        {item.error ? (
                          <p className="px-4 py-1 text-[12px] text-wait">{item.error}</p>
                        ) : null}
                        {open ? (
                          <div>
                            <DiffRows
                              item={item}
                              expanded={expanded}
                              onExpand={() =>
                                setExpandedDiff((previous) => new Set(previous).add(item.id))
                              }
                            />
                            <div className="px-4 py-2 text-[13px]">
                              {item.comments.length === 0 ? (
                                <p className="text-[12px] text-muted">{commentEmptyText}</p>
                              ) : (
                                <div className="flex flex-col gap-2">
                                  {item.comments.map((comment: ImprovementComment) => (
                                    <CommentCard
                                      key={comment.id}
                                      comment={comment}
                                      formatTime={services.formatTime}
                                    />
                                  ))}
                                </div>
                              )}
                              {item.replying ? (
                                <p role="status" className="mt-2 text-doing">
                                  <span
                                    aria-hidden="true"
                                    className="mr-1 inline-block animate-spin"
                                  >
                                    ◌
                                  </span>
                                  AI が返信しています…
                                </p>
                              ) : null}
                              {canComment(improvement, item) ? (
                                <button
                                  type="button"
                                  disabled={sending}
                                  className="mt-2 h-11 rounded border border-line px-3 text-[15px] disabled:opacity-40"
                                  onClick={() => openSheet("comment", item.id)}
                                >
                                  コメントする
                                </button>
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
        ) : null}
      </main>
      {inputState.status !== "closed" && target && sheetImprovement ? (
        <Sheet
          title={target.kind === "reject" ? "却下の理由" : "コメント"}
          closeLabel="やめる"
          describedBy="送信中は閉じられません"
          onClose={closeSheet}
        >
          <div className="px-4 pt-3">
            <p className="text-[15px] font-bold">{sheetImprovement.title}</p>
            {target.kind === "comment" && sheetItem ? (
              <p className="mt-0.5 font-mono text-[12px] text-muted [overflow-wrap:anywhere]">
                {sheetItem.path}
              </p>
            ) : null}
            {target.kind === "reject" ? (
              <p className="mt-1 text-[13px] text-muted">
                書いた理由は改善案に残り、改善案を作る基準を見直すのに使います
              </p>
            ) : (
              <p className="mt-1 text-[13px] text-muted">変更の単位へのコメントを AI に送ります</p>
            )}
            <textarea
              data-1p-ignore=""
              ref={textareaRef}
              aria-label={target.kind === "reject" ? inputLabels.rejectReason : inputLabels.comment}
              placeholder={
                target.kind === "reject"
                  ? inputPlaceholders.rejectReason
                  : inputPlaceholders.comment
              }
              className="mt-2 block h-28 w-full rounded border border-line p-2 text-[15px]"
              value={inputText}
              onChange={(event) => {
                setInputText(event.target.value);
                inputTextRef.current = event.target.value;
              }}
              disabled={sending}
            />
            {"error" in inputState && inputState.error ? (
              <p role="alert" className="mt-1 text-[13px] text-wait">
                {inputState.error}
              </p>
            ) : null}
            {!inputText.trim() ? (
              <p className="mt-1 text-[12px] text-muted">
                {target.kind === "reject" ? "理由を書くと却下できる" : "コメントを書くと送れる"}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!inputText.trim() || sending}
              className="mt-2 h-11 w-full rounded bg-accent text-[15px] text-white disabled:opacity-60"
              onClick={submitSheet}
            >
              {target.kind === "reject" ? "却下する" : "送る"}
            </button>
          </div>
        </Sheet>
      ) : null}
      {failureOpenId !== null &&
      lastApply &&
      lastApply.id === failureOpenId &&
      lastApply.state === "failed" &&
      lastApply.closedAt === null ? (
        <FailureSheet
          lastApply={lastApply}
          services={services}
          store={store}
          onClose={() => setFailureOpenId(null)}
        />
      ) : null}
    </>
  );
}

export function ImprovementsListScreen({ services, navigation }: Props) {
  return <ImprovementsView services={services} navigation={navigation} />;
}

export function ImprovementScreen({ id, services, navigation }: Props & { id: string }) {
  return <ImprovementsView services={services} navigation={navigation} focusId={id} />;
}

export function ImprovementsProgressScreen({ services, navigation }: Props) {
  const { data, error, isValidating, mutate } = useSWR(["phone-improvements-progress"], () =>
    services.api.progress(),
  );
  // 外部システムとの同期: 配信の improvements と app の更新を受けて進捗を読み直す
  useEffect(() => {
    const reload = () => void mutate();
    const stops = [
      services.subscribe("improvements", () => reload()),
      services.subscribe("app", (message) => {
        if (!message || message.type === "settings_changed") reload();
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, [services, mutate]);
  const round = data?.round ?? null;
  const work = round?.running ? roundWorkFromSteps(round.steps) : null;
  return (
    <>
      <TopBar
        title="改善案の進捗"
        onBack={navigation.back}
        actions={
          <button
            type="button"
            className="h-11 rounded-lg border border-line bg-surface px-3 text-[13px] text-accent"
            onClick={() => navigation.returnToTab("improvements")}
          >
            改善案の画面へ
          </button>
        }
      />
      <main className="flex flex-1 flex-col overflow-y-auto px-4 py-3 text-[14px] leading-6">
        {data ? (
          <>
            <h2 className="text-[13px] font-bold">回の進捗</h2>
            {round === null ? (
              <p className="mt-2 text-[13px] text-muted">まとめている回はありません</p>
            ) : (
              <>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                  <span>
                    {roundKindText(round.kind)} · {services.formatTime(round.startedAt)} に開始
                  </span>
                  {round.running ? (
                    <span role="status" className="inline-flex items-center font-bold text-doing">
                      <span aria-hidden="true" className="mr-1 inline-block animate-spin">
                        ◌
                      </span>
                      {work!.text}
                      {work!.count ? ` ${work!.count}` : ""}
                    </span>
                  ) : (
                    <span className="font-bold text-wait">失敗しました</span>
                  )}
                </div>
                {round.running && work && work.percent !== null ? (
                  <WorkProgressBar percent={work.percent} className="mt-1" />
                ) : null}
                {round.error ? (
                  <>
                    <p className="mt-1 text-[13px] text-wait [overflow-wrap:anywhere]">
                      最後の回の失敗: {round.error}
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted">次の回が始まると消えます</p>
                  </>
                ) : null}
                <div className="mt-3 flex flex-col">
                  {round.steps.map((step) => {
                    const words = roundStepStateWords(step.state);
                    const stateClass =
                      words.tone === "doing-strong"
                        ? "font-bold text-doing"
                        : words.tone === "wait"
                          ? "text-wait"
                          : "text-muted";
                    return (
                      <div
                        key={step.step}
                        className="flex min-h-11 items-center gap-3 border-b border-line text-[13px]"
                      >
                        <span className="font-medium">{roundStepName(step.step)}</span>
                        <span className={stateClass}>{words.text}</span>
                        <span className="ml-auto font-mono text-[12px] text-muted tabular-nums">
                          {roundStepCountText(step)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <h3 className="mt-3 text-[12px] font-bold text-muted">できごと</h3>
                {round.events.length === 0 ? (
                  <p className="mt-1 text-[13px] text-muted">まだできごとはありません</p>
                ) : (
                  <div className="mt-1 flex flex-col">
                    {round.events.map((event) => {
                      const words = roundEventWords(event);
                      return (
                        <div
                          key={event.id}
                          className="flex gap-2 border-b border-line py-1 text-[13px] leading-5"
                        >
                          <span className="shrink-0 font-mono text-[12px] text-muted tabular-nums">
                            {services.formatTime(event.at)}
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
              </>
            )}
            <h2 className="mt-4 text-[13px] font-bold">改善案の動き</h2>
            <p className="mt-0.5 text-[12px] leading-5 text-muted">
              改善案ができたとき、採用・却下を選んだとき、反映したときの記録です。新しいものが上です
            </p>
            {data.proposalEvents.length === 0 ? (
              <p className="mt-2 text-[13px] text-muted">まだ改善案の動きはありません</p>
            ) : (
              <div className="mt-2 flex flex-col">
                {data.proposalEvents.map((event) => {
                  const words = proposalEventWords(event);
                  const tone =
                    words.tone === "done" ? "text-done" : words.tone === "wait" ? "text-wait" : "";
                  return (
                    <div
                      key={event.id}
                      className="flex gap-2 border-b border-line py-1 text-[13px] leading-5"
                    >
                      <span className="shrink-0 font-mono text-[12px] text-muted tabular-nums">
                        {services.formatTime(event.at)}
                      </span>
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className={tone}>{words.text}</span>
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
                  <p className="mt-1 text-[12px] text-muted">古い動きは省いています</p>
                ) : null}
              </div>
            )}
          </>
        ) : error && !isValidating ? (
          <>
            <p role="alert" className="text-[15px]">
              進捗を読み込めませんでした
            </p>
            <button
              type="button"
              className="mt-2 h-11 rounded border border-line bg-surface px-4 text-[15px] text-accent"
              onClick={() => void mutate()}
            >
              再読み込み
            </button>
          </>
        ) : (
          <p role="status" className="text-[13px] text-muted">
            読み込んでいます…
          </p>
        )}
      </main>
    </>
  );
}
