import {
  Fragment,
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: スレッドの行を Buffer へ差し替え、モーダルの入力欄の後片付けとキーの受け口の解除を行う
import { useEffect } from "react";
import {
  maxMessageLength,
  maxQuoteCharacters,
  maxQuoteLines,
  quoteCharacterCount,
  quoteLimitMessage,
  type Improvement,
  type ImprovementItemView,
  type ImprovementQuote,
} from "../../../shared/api/improvements";
import { Buffer } from "../../buffer/Buffer";
import { Frame } from "../../buffer/Frame";
import type { BufferController, FeatureModal, PromptSpec } from "../../buffer/controller";
import type { LineInfo } from "../../buffer/line";
import { PromptEditor } from "../../buffer/PromptEditor";
import type { ImprovementsStore } from "../../lib/improvements-api";
import {
  backgroundModalTitle,
  canOperateItem,
  commentAuthor,
  itemStateWords,
  quoteHeading,
  rangeText,
  threadEmptyMessage,
} from "../../lib/improvement-words";
import {
  backgroundModalTransition,
  type BackgroundModalEffect,
  type BackgroundModalEvent,
  type BackgroundModalState,
} from "./background-modal";
import { buildThreadLines } from "./improvement-thread";

export type DraftStore = {
  get(key: string): string;
  set(key: string, text: string): void;
  clear(key: string): void;
};

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "操作に失敗しました。";
}

export function Spinner() {
  return (
    <span aria-hidden="true" className="mr-1 inline-block animate-spin">
      ◌
    </span>
  );
}

const QUOTE_SHOWN = 5;

export function QuoteCard({
  quote,
  onJump,
}: {
  quote: ImprovementQuote;
  onJump?: (quote: ImprovementQuote) => void;
}) {
  return (
    <div className="my-1 rounded-md bg-ground py-1 pr-3 pl-2 text-[13px] leading-[22px] text-muted">
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span>{quoteHeading(quote)}</span>
        {onJump ? (
          <button
            type="button"
            className="rounded border border-line bg-surface px-1.5 text-[12px] text-accent"
            onClick={() => onJump(quote)}
          >
            元の箇所へ
          </button>
        ) : null}
      </div>
      <div className="border-l-2 border-line pl-2">
        {quote.lines.slice(0, QUOTE_SHOWN).map((line, index) => (
          <div key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {line}
          </div>
        ))}
        {quote.lines.length > QUOTE_SHOWN ? (
          <div>…ほか {quote.lines.length - QUOTE_SHOWN} 行</div>
        ) : null}
      </div>
    </div>
  );
}

export function ThreadConversation({
  item,
  formatTime,
  onJumpQuote,
}: {
  item: ImprovementItemView;
  formatTime: (at: number) => string;
  onJumpQuote?: (quote: ImprovementQuote) => void;
}) {
  if (item.comments.length === 0 && !item.replying)
    return <p className="text-[13px] leading-6 text-muted">{threadEmptyMessage()}</p>;
  return (
    <div className="flex flex-col gap-2">
      {item.comments.map((comment) => (
        <div
          key={comment.id}
          role="group"
          aria-label={`${commentAuthor(comment.author)} ${formatTime(comment.createdAt)}`}
          className={`rounded-md border-l-[3px] py-1 pr-3 pl-3 ${
            comment.author === "developer" ? "border-accent bg-raised" : "border-line bg-surface"
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-2 text-[12px]">
            <span
              className={`inline-block rounded px-1.5 text-[12px] leading-4 font-bold ${
                comment.author === "developer" ? "bg-accent text-white" : "bg-raised text-ink"
              }`}
            >
              {commentAuthor(comment.author)}
            </span>
            <span className="text-muted">{formatTime(comment.createdAt)}</span>
            {comment.changedDiff ? (
              <span className="rounded border border-done px-1.5 leading-5 text-done">
                差分を変えました
              </span>
            ) : null}
          </div>
          {comment.quote ? <QuoteCard quote={comment.quote} onJump={onJumpQuote} /> : null}
          <p
            className={`mt-1 text-[15px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] ${
              comment.failed ? "text-wait" : ""
            }`}
          >
            {comment.body}
          </p>
        </div>
      ))}
      {item.replying ? (
        <p role="status" className="inline-flex items-center gap-1 text-[13px] text-doing">
          <Spinner />
          AI が返信しています…
        </p>
      ) : null}
    </div>
  );
}

export function findItem(
  improvements: readonly Improvement[],
  itemId: string,
): { improvement: Improvement; item: ImprovementItemView } | null {
  for (const improvement of improvements)
    for (const item of improvement.items) if (item.id === itemId) return { improvement, item };
  return null;
}

export function ImprovementThreadPane({
  controller,
  store,
  api,
  formatTime,
  itemId,
  improvementId,
  drafts,
  onJumpQuote,
  onJumpItem,
}: {
  controller: BufferController;
  store: ImprovementsStore;
  api: { comment(itemId: string, body: string): Promise<unknown> };
  formatTime: (at: number) => string;
  itemId: string;
  improvementId: string;
  drafts: DraftStore;
  onJumpQuote: (itemId: string, quote: ImprovementQuote, line: number) => void;
  onJumpItem: (itemId: string) => void;
}) {
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  const controllerSnapshot = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const found = findItem(snapshot.data?.improvements ?? [], itemId);
  const item = found?.item ?? null;
  const improvement = found?.improvement ?? null;
  const handleRef = useRef<{ replaceAll(lines: LineInfo[]): void } | null>(null);
  const itemRef = useRef(item);
  itemRef.current = item;
  const lines = item
    ? buildThreadLines({
        item,
        formatTime,
        jumpQuote: (quote) =>
          onJumpQuote(item.id, quote, controller.windowPosition("right")?.line ?? 0),
      })
    : [];
  useEffect(() => {
    handleRef.current?.replaceAll(lines);
  }, [lines]);
  const makeSpec = useCallback((): PromptSpec | undefined => {
    const current = itemRef.current;
    if (!current || !canOperateItem(current)) return undefined;
    const key = `reply:${current.id}`;
    return {
      label: "返信する",
      target: `送り先: ${current.path}`,
      verb: "送る",
      shell: { max: maxMessageLength },
      initialText: drafts.get(key),
      emptyMessage: "コメントを書いてから送ってください",
      change(text) {
        drafts.set(key, text);
      },
      close(text) {
        drafts.set(key, text);
      },
      async submit(text) {
        try {
          await api.comment(current.id, text);
          drafts.clear(key);
          await store.reloadList();
          return true;
        } catch (error) {
          throw new Error(`送れませんでした: ${errorMessage(error)}`);
        }
      },
    };
  }, [api, drafts, store]);
  useEffect(
    () => controller.registerWindowPrompt("improvement-thread", makeSpec),
    [controller, makeSpec],
  );
  if (!item || !improvement || improvement.id !== improvementId) return null;
  const state = itemStateWords(item.state);
  const openReply = () => {
    const spec = makeSpec();
    if (!spec) return;
    controller.focus("right");
    controller.openPrompt(spec, "right");
  };
  return (
    <Frame title={`スレッド: ${item.path}`} side="right">
      <div className="shrink-0 border-b border-line px-3 py-2 text-[12px] text-muted">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{rangeText(item.range)}</span>
          <span className="rounded border border-line px-1.5 leading-5">{state.text}</span>
          <button
            type="button"
            className="ml-auto rounded border border-line bg-surface px-1.5 text-[12px] text-accent"
            onClick={() => onJumpItem(item.id)}
          >
            元の箇所へ
          </button>
        </div>
        <p className="mt-0.5">改善案: {improvement.title}</p>
      </div>
      <Buffer
        side="right"
        viewName="improvement-thread"
        lines={lines}
        onReady={(handle) => {
          handleRef.current = handle;
        }}
      />
      {controller.right.current?.view === "improvement-thread" &&
      canOperateItem(item) &&
      !item.replying &&
      controllerSnapshot.prompt === null ? (
        <div className="shrink-0 border-t border-line bg-ground px-3 py-2">
          <button
            type="button"
            className="rounded border border-line bg-surface px-2 py-1 text-[12px] text-accent"
            onClick={openReply}
          >
            返信する
          </button>
        </div>
      ) : null}
    </Frame>
  );
}

function renderInlineMarkdown(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**"))
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`"))
      return (
        <code key={index} className="rounded bg-raised px-1 font-mono text-[13px]">
          {part.slice(1, -1)}
        </code>
      );
    return <Fragment key={index}>{part}</Fragment>;
  });
}

type BackgroundLine = { text: string; caution: boolean };

function backgroundLinesOf(item: ImprovementItemView): BackgroundLine[] {
  const whyLines = item.why.split("\n");
  const lines: BackgroundLine[] = whyLines.map((text) => ({
    text,
    caution:
      text.includes("検証を緩める") ||
      text.startsWith("AI が示した根拠") ||
      text.startsWith("直した理由"),
  }));
  for (const [label, body] of item.cautions) {
    if (item.why.includes(label)) continue;
    lines.push({ text: label, caution: true }, { text: body, caution: true });
  }
  return lines;
}

function findBackgroundLines(lines: readonly string[], target: readonly string[]): number {
  if (target.length === 0) return -1;
  for (let index = 0; index <= lines.length - target.length; index++) {
    let matched = true;
    for (let offset = 0; offset < target.length; offset++)
      if (lines[index + offset] !== target[offset]) {
        matched = false;
        break;
      }
    if (matched) return index;
  }
  return -1;
}

export function BackgroundModal({
  controller,
  store,
  api,
  formatTime,
  itemId,
  improvementId,
  modalKeyRef,
  drafts,
  initialQuote,
  closeModal,
  onJumpQuote,
}: {
  controller: BufferController;
  store: ImprovementsStore;
  api: { comment(itemId: string, body: string, quote: ImprovementQuote | null): Promise<unknown> };
  formatTime: (at: number) => string;
  itemId: string;
  improvementId: string;
  modalKeyRef: { current: ((event: KeyboardEvent) => void) | null };
  drafts: DraftStore;
  initialQuote?: ImprovementQuote;
  closeModal: (restore: boolean) => void;
  onJumpQuote: (itemId: string, quote: ImprovementQuote, from: "modal") => void;
}) {
  const handleStoreChange = useRef<() => void>(() => {});
  const subscribeStore = useCallback(
    (listener: () => void) =>
      store.subscribe(() => {
        handleStoreChange.current();
        listener();
      }),
    [store],
  );
  const snapshot = useSyncExternalStore(subscribeStore, store.snapshot);
  const controllerSnapshot = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const found = findItem(snapshot.data?.improvements ?? [], itemId);
  const item = found?.item ?? null;
  const itemRef = useRef(item);
  itemRef.current = item;

  const stateRef = useRef<BackgroundModalState>({ status: "open" });
  const [state, setState] = useState<BackgroundModalState>(stateRef.current);
  const [cursorState, setCursorState] = useState(() => {
    if (!initialQuote || !item) return 0;
    const at = findBackgroundLines(
      backgroundLinesOf(item).map((line) => line.text),
      initialQuote.lines,
    );
    return at >= 0 ? at : 0;
  });
  const [anchor, setAnchor] = useState<number | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const draftKey = `modal:${itemId}`;
  const draftRef = useRef(drafts.get(draftKey));
  const quoteRef = useRef<ImprovementQuote | null>(null);
  const promptSpecRef = useRef<PromptSpec | null>(null);
  const pendingResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const sendGenRef = useRef(0);
  const spacePendingRef = useRef(false);
  const restoreOnCloseRef = useRef(true);
  const attachDialog = useCallback((element: HTMLDivElement | null) => {
    dialogRef.current = element;
    if (element && document.activeElement !== element) element.focus();
  }, []);
  const backgroundLines = item ? backgroundLinesOf(item) : [];
  const cursor = Math.max(0, Math.min(cursorState, Math.max(0, backgroundLines.length - 1)));

  const runEffects = (effects: BackgroundModalEffect[]) => {
    for (const effect of effects) {
      if (effect.type === "send") {
        const gen = ++sendGenRef.current;
        const body = draftRef.current;
        const quote = quoteRef.current;
        void api.comment(itemId, body, quote).then(
          () => {
            if (gen !== sendGenRef.current) {
              pendingResolveRef.current?.(false);
              pendingResolveRef.current = null;
              return;
            }
            quoteRef.current = null;
            setAlert(null);
            setError(null);
            controller.openRight(
              { view: "improvement-thread", target: itemId, parent: improvementId },
              { focus: false },
            );
            dispatchRef.current({ type: "response" });
            drafts.clear(draftKey);
            draftRef.current = "";
            pendingResolveRef.current?.(true);
            pendingResolveRef.current = null;
          },
          (reason: unknown) => {
            if (gen !== sendGenRef.current) {
              pendingResolveRef.current?.(false);
              pendingResolveRef.current = null;
              return;
            }
            dispatchRef.current({ type: "failure", message: errorMessage(reason) });
            pendingResolveRef.current?.(false);
            pendingResolveRef.current = null;
          },
        );
      } else if (effect.type === "detach") {
        sendGenRef.current++;
        pendingResolveRef.current?.(false);
        pendingResolveRef.current = null;
      } else if (effect.type === "closeModal") {
        const spec = promptSpecRef.current;
        if (spec && controller.snapshot().prompt === spec) controller.closePrompt();
        promptSpecRef.current = null;
        setPromptOpen(false);
        closeModal(restoreOnCloseRef.current);
      } else if (effect.type === "closeInput") {
        const spec = promptSpecRef.current;
        if (spec && controller.snapshot().prompt === spec) controller.closePrompt();
        promptSpecRef.current = null;
        setPromptOpen(false);
        queueMicrotask(() => dialogRef.current?.focus());
      } else if (effect.type === "reload") {
        void store.reloadList();
      } else if (effect.type === "error") {
        setError(effect.text);
      }
    }
  };
  const dispatch = (event: BackgroundModalEvent, options?: { skipReload?: boolean }) => {
    const result = backgroundModalTransition(stateRef.current, event);
    stateRef.current = result.state;
    setState(result.state);
    if (options?.skipReload)
      runEffects(result.effects.filter((effect) => effect.type !== "reload"));
    else runEffects(result.effects);
  };
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  handleStoreChange.current = () => {
    if (stateRef.current.status === "closed") return;
    const current = findItem(store.snapshot().data?.improvements ?? [], itemId);
    if (!current) restoreOnCloseRef.current = false;
    dispatchRef.current(
      { type: "externalUpdate", itemGone: !current, replying: current?.item.replying ?? false },
      { skipReload: true },
    );
  };

  const openInput = (label: "コメント" | "質問" | "指示", quote: ImprovementQuote | null) => {
    const current = itemRef.current;
    if (!current) return;
    quoteRef.current = quote;
    setAlert(null);
    setError(null);
    const spec: PromptSpec = {
      label,
      target: quote ? `送り先: ${current.path}` : `送り先: ${current.path}`,
      verb: "送る",
      shell: { max: maxMessageLength },
      ...(quote ? { quote: quote.lines, quoteHeading: "変更の背景を引用" } : {}),
      modal: true,
      initialText: draftRef.current,
      emptyMessage: "コメントを書いてから送ってください",
      registration: () => null,
      allowChange: () => stateRef.current.status !== "sending",
      preventClose: () => stateRef.current.status === "sending",
      change(text) {
        draftRef.current = text;
        drafts.set(draftKey, text);
        setError(null);
      },
      close(text) {
        draftRef.current = text;
        drafts.set(draftKey, text);
        promptSpecRef.current = null;
        setPromptOpen(false);
        queueMicrotask(() => dialogRef.current?.focus());
      },
      submit(text) {
        draftRef.current = text;
        drafts.set(draftKey, text);
        return new Promise<boolean>((resolve) => {
          pendingResolveRef.current = resolve;
          dispatchRef.current({ type: "request" });
        });
      },
    };
    promptSpecRef.current = spec;
    setPromptOpen(true);
    controller.openPrompt(spec);
  };

  const closeSelf = () => {
    restoreOnCloseRef.current = true;
    dispatch({ type: "close" });
  };

  const quoteBackground = (kind: "question" | "instruct") => {
    const selected =
      anchor === null
        ? [cursor]
        : Array.from(
            { length: Math.abs(cursor - anchor) + 1 },
            (_, offset) => Math.min(anchor, cursor) + offset,
          );
    const lines = selected.map((index) => backgroundLines[index]?.text ?? "");
    if (lines.length > maxQuoteLines || quoteCharacterCount(lines) > maxQuoteCharacters) {
      setAlert(quoteLimitMessage);
      return;
    }
    setAnchor(null);
    openInput(kind === "question" ? "質問" : "指示", { source: "background", lines });
  };

  const moveCursor = (delta: number) => {
    const next = Math.max(0, Math.min(backgroundLines.length - 1, cursor + delta));
    setCursorState(next);
    const scroller = scrollRef.current;
    if (scroller && next !== cursor) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = Math.max(0, Math.min(max, scroller.scrollTop + delta * 64));
    }
  };

  const handleKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (["Shift", "Control", "Alt"].includes(event.key)) {
      event.preventDefault();
      return;
    }
    if (stateRef.current.status === "sending") {
      event.preventDefault();
      return;
    }
    if (spacePendingRef.current) {
      spacePendingRef.current = false;
      if (event.key === "q") {
        event.preventDefault();
        quoteBackground("question");
        return;
      }
      if (event.key === "c") {
        event.preventDefault();
        quoteBackground("instruct");
        return;
      }
    }
    switch (event.key) {
      case "Escape":
      case "q":
        event.preventDefault();
        closeSelf();
        return;
      case "[":
        event.preventDefault();
        if (event.ctrlKey) closeSelf();
        return;
      case "i":
        event.preventDefault();
        openInput("コメント", null);
        return;
      case " ":
        event.preventDefault();
        spacePendingRef.current = true;
        return;
      case "j":
      case "ArrowDown":
        event.preventDefault();
        moveCursor(1);
        return;
      case "k":
      case "ArrowUp":
        event.preventDefault();
        moveCursor(-1);
        return;
      case "v":
      case "V":
        event.preventDefault();
        setAnchor((current) => (current === null ? cursor : null));
        return;
      case "Enter":
        event.preventDefault();
        return;
      default:
        event.preventDefault();
        return;
    }
  };
  const keyHandlerRef = useRef(handleKey);
  keyHandlerRef.current = handleKey;
  useEffect(() => {
    modalKeyRef.current = (event) => keyHandlerRef.current(event);
    const gen = sendGenRef;
    return () => {
      gen.current++;
      pendingResolveRef.current?.(false);
      pendingResolveRef.current = null;
      modalKeyRef.current = null;
    };
  }, [modalKeyRef]);
  const jumpThreadQuote = (quote: ImprovementQuote) => {
    if (quote.source === "background") {
      const at = findBackgroundLines(
        backgroundLines.map((line) => line.text),
        quote.lines,
      );
      if (at >= 0) {
        setCursorState(at);
        setAnchor(null);
      }
      return;
    }
    restoreOnCloseRef.current = false;
    dispatch({ type: "close" });
    onJumpQuote(itemId, quote, "modal");
  };

  if (!item) return null;
  const prompt = promptOpen ? controllerSnapshot.prompt : null;
  const selected =
    anchor === null ? null : { from: Math.min(anchor, cursor), to: Math.max(anchor, cursor) };
  return (
    <div
      ref={attachDialog}
      role="dialog"
      aria-label={backgroundModalTitle}
      tabIndex={-1}
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-center justify-center bg-ink/60 p-6 outline-none"
      onClick={(event) => {
        if (event.target === event.currentTarget && !promptOpen) closeSelf();
      }}
    >
      <div className="flex max-h-full w-full max-w-[52rem] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg">
        <div className="shrink-0 border-b border-line px-4 py-3">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 className="text-[15px] font-bold">{backgroundModalTitle}</h2>
            <span className="font-mono text-[12px] text-muted">{item.path}</span>
            <span className="text-[12px] text-muted">{rangeText(item.range)}</span>
            <span className="ml-auto text-[12px] text-muted">
              j / k 行を移す　v 選んで Space q 質問 / Space c 指示　Esc 閉じる
            </span>
          </div>
          {alert ? (
            <p role="alert" className="mt-1 text-[13px] text-wait">
              {alert}
            </p>
          ) : null}
        </div>
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[15px] leading-6"
        >
          <div className="flex flex-col">
            {backgroundLines.map((line, index) => (
              <div
                key={index}
                className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${
                  line.caution ? "text-wait" : ""
                } ${selected && index >= selected.from && index <= selected.to ? "bg-sel" : ""} ${
                  index === cursor ? "outline outline-1 outline-accent" : ""
                }`}
              >
                {line.text === "" ? "\u00a0" : renderInlineMarkdown(line.text)}
              </div>
            ))}
          </div>
          <h3 className="mt-3 border-t border-line pt-2 text-[13px] font-bold text-muted">
            この変更のやりとり
          </h3>
          <div className="mt-1">
            <ThreadConversation item={item} formatTime={formatTime} onJumpQuote={jumpThreadQuote} />
          </div>
        </div>
        {prompt ? (
          <div className="shrink-0 border-t border-line bg-raised px-3 py-2">
            <PromptEditor
              key={controllerSnapshot.promptId}
              controller={controller}
              spec={prompt}
              active={controllerSnapshot.active === "prompt"}
              selectedImage={null}
            />
            {state.status === "sending" ? (
              <p role="status" className="mt-1 text-[13px] text-doing">
                送っています…
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="mt-1 text-[13px] text-wait">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function modalContent(input: {
  controller: BufferController;
  store: ImprovementsStore;
  api: { comment(itemId: string, body: string, quote: ImprovementQuote | null): Promise<unknown> };
  formatTime: (at: number) => string;
  itemId: string;
  improvementId: string;
  drafts: DraftStore;
  initialQuote?: ImprovementQuote;
  onJumpQuote: (itemId: string, quote: ImprovementQuote, from: "modal") => void;
}): { modal: FeatureModal; keyRef: { current: ((event: KeyboardEvent) => void) | null } } {
  const keyRef: { current: ((event: KeyboardEvent) => void) | null } = { current: null };
  const modal: FeatureModal = {
    content: null as ReactNode,
    receiveKey(event: KeyboardEvent) {
      keyRef.current?.(event);
    },
  };
  modal.content = (
    <BackgroundModal
      controller={input.controller}
      store={input.store}
      api={input.api}
      formatTime={input.formatTime}
      itemId={input.itemId}
      improvementId={input.improvementId}
      modalKeyRef={keyRef}
      drafts={input.drafts}
      initialQuote={input.initialQuote}
      closeModal={(restore) => input.controller.closeModal(modal, restore)}
      onJumpQuote={input.onJumpQuote}
    />
  );
  return { modal, keyRef };
}
