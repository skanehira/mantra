// oxlint-disable-next-line no-restricted-imports -- DOM API (入力欄へのフォーカス・端末のスクロール) と画面のライフサイクル (アンマウント時の送信の切り離し) のため
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import type {
  Improvement,
  ImprovementComment,
  ImprovementItemView,
  LastApply,
} from "../../../shared/api/improvements";
import type { ServerMessage } from "../../../shared/ws";
import { WorkProgressBar } from "../../components/working-line";
import {
  commentAuthor,
  failureText,
  fileChange,
  itemStateWords,
  proposalEventWords,
  quoteHeading,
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
} from "../../lib/improvements-api";
import { ScreenMessage, Sheet, TopBar } from "../parts";
import { Markdown } from "../Markdown";
import type { PhoneNavigation } from "../routes";
import {
  initialSheet,
  sheetTransition,
  type SheetEvent,
  type SheetKind,
  type SheetState,
} from "./improvement-sheet";

export type PhoneImprovementServices = {
  api: ImprovementsApi;
  subscribe: (topic: string, receive: (message?: ServerMessage) => void) => () => void;
  count: ImprovementsStore;
  formatTime: (at: number) => string;
  flash: (text: string) => void;
};

type Props = { services: PhoneImprovementServices; navigation: PhoneNavigation };

export function ImprovementsRow({
  store,
  navigation,
}: {
  store: ImprovementsStore;
  navigation: Pick<PhoneNavigation, "open">;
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
          className="flex min-h-11 w-full items-start gap-2 border-b border-line bg-raised px-4 py-2 text-left"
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
          onClick={() => navigation.open("/improvements")}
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
          onClick={() => navigation.open("/improvements")}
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

function visibleItems(improvements: readonly Improvement[]) {
  return improvements.flatMap((improvement) =>
    improvement.items
      .filter((item) => item.state !== "applied" && item.state !== "rejected")
      .map((item) => ({ improvement, item })),
  );
}

function adoptedRefs(improvements: readonly Improvement[]) {
  return visibleItems(improvements)
    .filter(({ item }) => item.state === "adopted")
    .map(({ improvement, item }) => ({
      itemId: item.id,
      headCommit: improvement.headCommit,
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
      <p>
        最後にまとめた時刻:{" "}
        {state?.lastStartedAt ? services.formatTime(state.lastStartedAt) : "まだありません"}
      </p>
      {state?.running ? (
        <p role="status" className="mt-2 text-doing">
          <span aria-hidden="true" className="mr-1 inline-block animate-spin">
            ◌
          </span>
          まとめています
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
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
          {stopped ? (
            <p className="text-[12px] text-muted">
              改善を止めています。件数を入れると、その件数だけまとめます
            </p>
          ) : null}
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            拾う会話の件数
            <input
              data-1p-ignore=""
              type="text"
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

function PhoneDiff({
  item,
  expanded,
  onExpand,
}: {
  item: ImprovementItemView;
  expanded: boolean;
  onExpand: () => void;
}) {
  if (item.diff.binary)
    return <p className="px-4 py-2 text-[13px] text-muted">バイナリのため差分を出しません</p>;
  const lines = item.diff.hunks.flatMap((hunk) => hunk.lines);
  const cut = lines.length > 25 && !expanded;
  const shown = cut ? lines.slice(0, 10) : lines;
  return (
    <div className="border-y border-line font-mono text-[12px] leading-6">
      {shown.map((line, index) => (
        <div
          key={index}
          className={`flex ${line.kind === "add" ? "bg-add" : line.kind === "del" ? "bg-del" : ""}`}
        >
          <span className="w-12 shrink-0 pr-2 text-right text-muted select-none">
            {line.kind === "add" ? line.newNo : line.kind === "del" ? line.oldNo : line.newNo}
          </span>
          <span className="min-w-0 flex-1 pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
            {line.text}
          </span>
        </div>
      ))}
      {cut ? (
        <button
          type="button"
          className="block w-full border-t border-line px-4 py-2 text-left text-[13px] text-accent"
          onClick={onExpand}
        >
          残り {lines.length - 10} 行を開く
        </button>
      ) : null}
    </div>
  );
}

function Comments({
  item,
  formatTime,
}: {
  item: ImprovementItemView;
  formatTime: (at: number) => string;
}) {
  return (
    <div className="border-b border-line px-4 py-3 text-[13px]">
      <div className="text-ink">
        <Markdown text={item.why} imageConversation={null} onOpenImages={() => {}} />
      </div>
      {item.comments.length === 0 ? (
        <p className="mt-2 text-[12px] text-muted">
          まだコメントはありません。コメントを書くと、AI が返信します
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          {item.comments.map((comment: ImprovementComment) => (
            <div
              key={comment.id}
              className={`rounded border border-line p-2 ${comment.author === "developer" ? "bg-raised" : "bg-surface"}`}
            >
              <p className="text-[11px] text-muted">
                {commentAuthor(comment.author)} {formatTime(comment.createdAt)}
                {comment.changedDiff ? " 差分を変えた" : ""}
              </p>
              {comment.quote ? (
                <div className="mt-1 rounded bg-ground py-1 pr-3 pl-2 text-[13px] leading-[22px] text-muted">
                  <div className="text-[12px]">{quoteHeading(comment.quote)}</div>
                  <div className="border-l-2 border-line pl-2">
                    {comment.quote.lines.slice(0, 5).map((line, index) => (
                      <div key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {line}
                      </div>
                    ))}
                    {comment.quote.lines.length > 5 ? (
                      <div>…ほか {comment.quote.lines.length - 5} 行</div>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <p className={`mt-1 whitespace-pre-wrap ${comment.failed ? "text-wait" : ""}`}>
                {comment.body}
              </p>
            </div>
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
  const [hidden, setHidden] = useState(false);
  const [retrying, setRetrying] = useState(false);
  if (hidden) return null;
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
        <p className="text-done">{lastApply.appliedCount} 件の変更を反映しました</p>
        <button type="button" className="h-11 px-2 text-accent" onClick={() => setHidden(true)}>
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
            className="h-11 rounded border border-line px-3"
            onClick={() => setHidden(true)}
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
  const storeChangeRef = useRef<() => void>(() => {});
  const subscribeStore = useCallback(
    (listener: () => void) =>
      store.subscribe(() => {
        storeChangeRef.current();
        listener();
      }),
    [store],
  );
  const { data, error } = useSyncExternalStore(subscribeStore, store.snapshot);
  const improvements = data?.improvements ?? [];
  const items = visibleItems(improvements);
  const adopted = adoptedRefs(improvements);
  const lastApply = data?.lastApply ?? null;
  const [openItems, setOpenItems] = useState<Set<string> | null>(null);
  const initialOpenRef = useRef<string | null | undefined>(undefined);
  if (initialOpenRef.current === undefined && items.length > 0) {
    const target = focusId
      ? items.find(({ improvement }) => improvement.id === focusId)?.item
      : items[0]?.item;
    initialOpenRef.current = target?.id ?? null;
  }
  const effectiveOpenItems =
    openItems ?? new Set(initialOpenRef.current ? [initialOpenRef.current] : []);
  const [expandedDiff, setExpandedDiff] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [sheetState, setSheetState] = useState<SheetState>(initialSheet);
  const sheetStateRef = useRef<SheetState>(initialSheet);
  const [sheetKind, setSheetKind] = useState<SheetKind | null>(null);
  const [sheetItemId, setSheetItemId] = useState<string | null>(null);
  const [sheetText, setSheetText] = useState("");
  const [failureOpen, setFailureOpen] = useState(false);
  const focusRef = useRef<HTMLElement | null>(null);
  const sheetInputRef = useRef<HTMLTextAreaElement | null>(null);
  const sheetTokenRef = useRef(0);
  const sheetOperableRef = useRef<string | null>(null);
  const sheetItem = sheetItemId ? items.find(({ item }) => item.id === sheetItemId) : null;
  useEffect(() => {
    if (focusId && typeof focusRef.current?.scrollIntoView === "function")
      focusRef.current.scrollIntoView({ block: "start" });
  }, [focusId, improvements.length]);
  const dispatchSheet = (event: SheetEvent) => {
    const { state, effects } = sheetTransition(sheetStateRef.current, event);
    sheetStateRef.current = state;
    setSheetState(state);
    if (state.status === "closed") {
      setSheetKind(null);
      setSheetItemId(null);
      setSheetText("");
    }
    for (const effect of effects) {
      if (effect.type === "send") {
        const item = sheetItemId
          ? items.find(({ item: entry }) => entry.id === sheetItemId)?.item
          : null;
        if (!item) continue;
        const token = ++sheetTokenRef.current;
        const text = sheetText;
        void (async () => {
          try {
            if (effect.kind === "reject") await services.api.reject(item.id, text);
            else await services.api.comment(item.id, text);
            if (token !== sheetTokenRef.current) return;
            dispatchSheet({ type: "response" });
          } catch (failure) {
            if (token !== sheetTokenRef.current) return;
            dispatchSheet({
              type: "failure",
              message: failure instanceof Error ? failure.message : "送れませんでした",
            });
          }
        })();
      } else if (effect.type === "navigateList") {
        services.flash(effect.message);
        navigation.replace("/improvements");
      } else if (effect.type === "showComment") {
        void store.reloadList();
      } else if (effect.type === "reload") {
        void store.reloadList();
      } else if (effect.type === "message") {
        services.flash(effect.text);
      } else if (effect.type === "focusInput") {
        queueMicrotask(() => sheetInputRef.current?.focus());
      } else if (effect.type === "detach") {
        sheetTokenRef.current++;
      }
    }
  };
  const dispatchSheetRef = useRef(dispatchSheet);
  dispatchSheetRef.current = dispatchSheet;
  const handleStoreChange = () => {
    if (sheetStateRef.current.status === "closed") {
      sheetOperableRef.current = null;
      return;
    }
    const nextItems = visibleItems(store.snapshot().data?.improvements ?? []);
    const current = sheetItemId ? nextItems.find(({ item }) => item.id === sheetItemId) : undefined;
    const operable = current
      ? (current.item.state === "open" || current.item.state === "adopted") &&
        !current.item.replying
      : false;
    const replying = current?.item.replying ?? false;
    const key = `${operable}:${replying}`;
    const previous = sheetOperableRef.current;
    if (previous === null) {
      sheetOperableRef.current = key;
      return;
    }
    if (previous !== key) {
      sheetOperableRef.current = key;
      dispatchSheetRef.current({ type: "externalUpdate", operable, replying });
    }
  };
  storeChangeRef.current = handleStoreChange;
  useEffect(() => {
    if (sheetState.status === "rejecting" || sheetState.status === "commenting")
      sheetInputRef.current?.focus();
  }, [sheetState.status, sheetKind, sheetItemId]);
  useEffect(
    () => () => {
      sheetTokenRef.current++;
    },
    [],
  );
  const openSheet = (kind: SheetKind, itemId: string) => {
    const item = items.find(({ item: entry }) => entry.id === itemId)?.item;
    sheetOperableRef.current = item
      ? `${(item.state === "open" || item.state === "adopted") && !item.replying}:${item.replying}`
      : null;
    setSheetItemId(itemId);
    setSheetKind(kind);
    setSheetText("");
    dispatchSheet({ type: "open", kind });
  };
  const closeSheet = () => {
    if (sheetState.status === "sending") return;
    dispatchSheet({ type: "close" });
  };
  const submitSheet = () => {
    if (!sheetText.trim() || sheetState.status === "sending") return;
    dispatchSheet({ type: "request" });
  };
  const adopt = async (item: ImprovementItemView) => {
    try {
      await services.api.adopt(item.id, item.state !== "adopted");
      await store.reloadList();
    } catch (failure) {
      services.flash(failure instanceof Error ? failure.message : "操作に失敗しました。");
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
  const closeBlocked = sheetState.status === "sending";
  return (
    <>
      <TopBar title="改善案" onBack={navigation.back} />
      <main className="flex flex-1 flex-col overflow-y-auto">
        <p className="border-b border-line px-4 py-2 text-[12px] text-muted">
          レビューを待つ {reviewCount(improvements)} 件
        </p>
        {error ? <ScreenMessage message={error} navigation={navigation} /> : null}
        {lastApply && data ? (
          <LastApplyBox
            key={lastApply.id}
            lastApply={lastApply}
            adoptedCount={adopted.length}
            services={services}
            store={store}
            onOpenFailure={() => setFailureOpen(true)}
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
        {data && items.length === 0 ? (
          <div data-empty-improvements="" className="px-4 py-6 text-center">
            <p className="text-[15px] font-bold">反映していない改善案はありません</p>
            <p className="mt-2 text-[13px] text-muted">
              閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2
              回見つかると、改善案になります。04:00
              を待たずに作るときは「今すぐまとめる」を押します。
            </p>
          </div>
        ) : null}
        {items.map(({ improvement, item }) => {
          const open = effectiveOpenItems.has(item.id);
          const names = targetWords(improvement);
          const operable = (item.state === "open" || item.state === "adopted") && !item.replying;
          const isFocus =
            focusId === improvement.id &&
            items.findIndex(({ improvement: entry }) => entry.id === improvement.id) ===
              items.findIndex(({ item: entry }) => entry.id === item.id);
          return (
            <section
              key={item.id}
              ref={isFocus ? focusRef : undefined}
              className="border-b border-line bg-surface"
            >
              <button
                type="button"
                aria-expanded={open}
                className="flex min-h-11 w-full flex-col items-start gap-0.5 px-4 py-2 text-left"
                onClick={() =>
                  setOpenItems((prev) => {
                    const next = new Set(prev ?? effectiveOpenItems);
                    if (next.has(item.id)) next.delete(item.id);
                    else next.add(item.id);
                    return next;
                  })
                }
              >
                <span className="text-[15px] font-bold">{improvement.title}</span>
                <span className="text-[12px] text-muted">
                  {itemStateWords(item.state).text}　{names.full}　{item.path}
                  {fileChange(item.diff)}
                </span>
                {item.loosensVerification ? (
                  <span className="text-[12px] text-wait">検証を緩める変更を含む</span>
                ) : null}
                {item.replying ? (
                  <span className="text-[12px] text-doing">AI が返信しています</span>
                ) : null}
              </button>
              {open ? (
                <>
                  <PhoneDiff
                    item={item}
                    expanded={expandedDiff.has(item.id)}
                    onExpand={() => setExpandedDiff((prev) => new Set(prev).add(item.id))}
                  />
                  <Comments item={item} formatTime={services.formatTime} />
                </>
              ) : null}
              {operable ? (
                <div className="flex flex-wrap gap-2 px-4 py-2">
                  <button
                    type="button"
                    className="h-11 rounded border border-line px-3 text-[15px]"
                    onClick={() => openSheet("reject", item.id)}
                  >
                    却下する
                  </button>
                  <button
                    type="button"
                    className={`h-11 rounded px-3 text-[15px] ${item.state === "adopted" ? "border border-done text-done" : "bg-accent text-white"}`}
                    onClick={() => void adopt(item)}
                  >
                    {item.state === "adopted" ? "採用を取り消す" : "採用する"}
                  </button>
                  <button
                    type="button"
                    className="h-11 rounded border border-line px-3 text-[15px]"
                    onClick={() => openSheet("comment", item.id)}
                  >
                    コメントする
                  </button>
                </div>
              ) : null}
            </section>
          );
        })}
      </main>
      {sheetState.status !== "closed" && sheetKind && sheetItem && sheetItemId ? (
        <Sheet
          title={sheetKind === "reject" ? "却下の理由" : "コメント"}
          closeLabel="やめる"
          describedBy="送信中は閉じられません"
          onClose={closeSheet}
        >
          <div className="px-4 pt-3">
            <p className="text-[15px] font-bold">{sheetItem.improvement.title}</p>
            <p className="mt-1 text-[13px] text-muted">
              {sheetKind === "reject"
                ? "書いた理由は改善案に残り、改善案を作る基準を見直すのに使います"
                : "変更の単位へのコメントを AI に送ります"}
            </p>
            <textarea
              data-1p-ignore=""
              ref={sheetInputRef}
              aria-label={sheetKind === "reject" ? "却下の理由 (必須)" : "コメント"}
              placeholder={sheetKind === "reject" ? "却下の理由 (必須)" : "コメント"}
              className="mt-2 block h-28 w-full rounded border border-line p-2 text-[15px]"
              value={sheetText}
              onChange={(event) => setSheetText(event.target.value)}
              disabled={closeBlocked}
            />
            {"error" in sheetState && sheetState.error ? (
              <p className="mt-1 text-[13px] text-wait">{sheetState.error}</p>
            ) : null}
            {!sheetText.trim() ? (
              <p className="mt-1 text-[12px] text-muted">
                {sheetKind === "reject" ? "理由を書くと却下できる" : "コメントを書くと送れる"}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!sheetText.trim() || closeBlocked}
              className="mt-2 h-11 w-full rounded bg-accent text-[15px] text-white disabled:opacity-60"
              onClick={submitSheet}
            >
              {sheetKind === "reject" ? "却下する" : "送る"}
            </button>
          </div>
        </Sheet>
      ) : null}
      {failureOpen && lastApply ? (
        <FailureSheet
          lastApply={lastApply}
          services={services}
          store={store}
          onClose={() => setFailureOpen(false)}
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
            onClick={() => navigation.open("/improvements")}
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
            <p className="mt-0.5 text-[12px] text-muted leading-5">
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
