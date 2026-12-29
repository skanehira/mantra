import { useState, useSyncExternalStore } from "react";
import type { ConversationCompletion } from "../lib/conversation/completion";
import type {
  ConversationEnvironment,
  ConversationStore,
} from "../lib/conversation/conversation-store";
import type { Quote, StockItem, StockSendInput, Thread } from "../../shared/stock";
import type { ServerMessage } from "../../shared/ws";
import type { StockApi } from "../lib/stock/api";
import { excerpt, remainingLines } from "../lib/stock/excerpt";
import { label, StockSession, type StockHost, type StockPrompt } from "../lib/stock/session";
import { FlashLine, Sheet } from "./parts";
import { AttachedImages } from "./images";
import { Markdown } from "./Markdown";
import {
  stockItemKindLabel,
  stockItemMark,
  stockItemPosition,
} from "../components/stock/stock-item-parts";
import { ThreadCard, ThreadSectionHead, threadGroups } from "../components/stock/thread-parts";
import { usePromptCompletion } from "./PromptCompletion";
import type { PhoneNavigation } from "./routes";
import { quoteBetween, selectionPoints, type QuoteLines } from "./quote";

export type PhoneSelection = {
  current(this: void): Range | null;
  subscribe(this: void, listener: () => void): () => void;
  clear(this: void): void;
};
export type PhoneStockServices = {
  completion: ConversationCompletion;
  api: StockApi;
  upload(this: void, id: string, file: File): Promise<{ image: { id: string } }>;
  id(this: void): string;
  watch(this: void, id: string, receive: (message?: ServerMessage) => void): () => void;
};
export type PhoneStockContext = {
  stock: PhoneStockServices;
  selection: PhoneSelection;
  env: Pick<ConversationEnvironment, "now" | "schedule">;
  visibility: { subscribe(this: void, listener: (visible: boolean) => void): () => void };
};
export function documentSelection(document: Document): PhoneSelection {
  return {
    current: () => {
      const selection = document.getSelection();
      return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    },
    subscribe: (listener) => {
      document.addEventListener("selectionchange", listener);
      return () => document.removeEventListener("selectionchange", listener);
    },
    clear: () => {
      document.getSelection()?.removeAllRanges();
    },
  };
}

type Listeners = Set<() => void>;
const emit = (listeners: Listeners) => listeners.forEach((listener) => listener());
const subscribeTo = (listeners: Listeners) => (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const reason = (error: unknown) => (error instanceof Error ? error.message : "操作に失敗しました");
const firstLine = (text: string) => text.split("\n", 1)[0];

const messageMs = 3000;

export class PhoneStockHost implements StockHost {
  private readonly listeners: Listeners = new Set();
  private state: {
    prompt: StockPrompt | null;
    promptId: number;
    text: string;
    pending: boolean;
    error: string | null;
  } = { prompt: null, promptId: 0, text: "", pending: false, error: null };
  private readonly message: (text: string) => void;
  private reportFailure: ((text: string) => void) | null = null;
  private failure: string | null = null;
  readonly sheet: PhoneNavigation;
  constructor(message: (text: string) => void, sheet: PhoneNavigation) {
    this.message = message;
    this.sheet = sheet;
  }
  subscribe = subscribeTo(this.listeners);
  snapshot = () => this.state;
  readonly failures = { subscribe: this.subscribe, snapshot: () => this.failure };
  promptText = () => this.state.text;
  notify = (message: string) => this.message(message);
  private update(patch: Partial<PhoneStockHost["state"]>) {
    this.state = { ...this.state, ...patch };
    emit(this.listeners);
  }
  openPrompt(prompt: StockPrompt): void {
    this.update({
      prompt,
      promptId: this.state.promptId + 1,
      text: prompt.initialText ?? "",
      error: null,
      pending: false,
    });
    this.sheet.openSheet("prompt");
  }
  patchPrompt(patch: Partial<StockPrompt>): void {
    const prompt = this.state.prompt;
    if (!prompt) return;
    this.update({ prompt: { ...prompt, ...patch } });
  }
  private hide(): void {
    this.update({ prompt: null, pending: false });
    if (this.sheet.sheet() === "prompt") this.sheet.closeSheet();
  }
  watchNavigation({ env, visibility }: PhoneStockContext) {
    const screen = this.sheet.current();
    const queue: string[] = [];
    let visible = true;
    let remaining = messageMs;
    let expires = 0;
    let cancel: (() => void) | null = null;
    const display = () => {
      const readable =
        visible && !this.sheet.sheet() && !this.sheet.overlay() && screen === this.sheet.current();
      if (!readable && cancel) {
        cancel();
        cancel = null;
        remaining = Math.max(0, expires - env.now());
      }
      if (readable && !cancel && queue.length > 0) {
        expires = env.now() + remaining;
        cancel = env.schedule(() => {
          queue.shift();
          cancel = null;
          remaining = messageMs;
          display();
        }, remaining);
      }
      const text = readable ? (queue[0] ?? null) : null;
      if (text === this.failure) return;
      this.failure = text;
      emit(this.listeners);
    };
    this.reportFailure = (text) => {
      queue.push(text);
      display();
    };
    const stopVisibility = visibility.subscribe((value) => {
      visible = value;
      display();
    });
    const stop = this.sheet.subscribe(() => {
      if (this.state.prompt && this.sheet.sheet() !== "prompt") this.close();
      display();
    });
    return () => {
      stop();
      stopVisibility();
      cancel?.();
      this.reportFailure = null;
      this.failure = null;
      if (screen === this.sheet.current()) this.close();
    };
  }
  edit(text: string): void {
    this.update({ text, error: null });
  }
  async submit(): Promise<boolean> {
    const { prompt, text, pending } = this.state;
    if (!prompt || pending) return false;
    this.update({ pending: true, error: null });
    try {
      const result = await prompt.submit(text);
      if (result === false || this.state.prompt !== prompt || this.state.text !== text)
        return false;
      this.hide();
      return true;
    } catch (error) {
      if (this.state.prompt === prompt) this.update({ error: reason(error) });
      else this.reportFailure?.(reason(error));
      return false;
    } finally {
      if (this.state.prompt === prompt) this.update({ pending: false });
    }
  }
  close(): void {
    const { prompt, text } = this.state;
    if (!prompt) return;
    this.hide();
    prompt.close(text);
  }
}

type Area = { root: Element; lines: () => QuoteLines };

export class SelectionTracker {
  private readonly listeners: Listeners = new Set();
  private readonly areas = new Set<Area>();
  private chosen: Quote | null = null;
  private stop: (() => void) | null = null;
  private readonly selection: PhoneSelection;
  constructor(selection: PhoneSelection) {
    this.selection = selection;
  }
  snapshot = () => this.chosen;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.stop ??= this.selection.subscribe(this.update);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.stop?.();
      this.stop = null;
    };
  };
  area = (lines: () => QuoteLines) => (root: Element | null) => {
    if (!root) return;
    const area = { root, lines };
    this.areas.add(area);
    return () => {
      this.areas.delete(area);
    };
  };
  clear = () => {
    if (this.chosen === null) return;
    this.chosen = null;
    emit(this.listeners);
  };
  clearOnTap = () => {
    const range = this.selection.current();
    if (!range || range.collapsed) this.clear();
  };
  private update = () => {
    const range = this.selection.current();
    if (!range || range.collapsed) return;
    const areas = [...this.areas].sort((a, b) =>
      a.root.compareDocumentPosition(b.root) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    for (const { root, lines } of areas) {
      if (!range.intersectsNode(root)) continue;
      const points = selectionPoints(range, root);
      const quote = points && quoteBetween({ lines: lines(), ...points });
      if (!quote) continue;
      this.chosen = quote;
      emit(this.listeners);
      return;
    }
    this.clear();
  };
}

export function usePhoneStock(
  id: string | null,
  services: PhoneStockContext,
  notify: (text: string) => void,
  navigation: PhoneNavigation,
  conversation?: ConversationStore,
) {
  const [value] = useState(() => {
    const host = new PhoneStockHost(notify, navigation);
    const session = id
      ? new StockSession(
          id,
          services.stock.api,
          host,
          services.stock.id,
          services.stock.completion,
          {
            current: () => conversation?.snapshot().data?.conversation,
            sync: (error) => conversation?.syncAgentOnConflict(error),
          },
          undefined,
          (file) => services.stock.upload(id, file),
        )
      : null;
    const subscribe = (listener: () => void) => {
      if (!session) return () => {};
      const stopSession = session.subscribe(listener);
      const { completion } = services.stock;
      if (!conversation) completion.agentChanged(session.id);
      const stopWatch = services.stock.watch(session.id, (message) => {
        if (
          !conversation &&
          (!message ||
            message.type === "resync" ||
            (message.type === "event" &&
              (message.payload.type === "agent_changed" ||
                message.payload.type === "api_provider_changed")))
        )
          completion.agentChanged(session.id);
        session.receive(message);
      });
      const stopNavigation = host.watchNavigation(services);
      void session.load();
      return () => {
        stopSession();
        stopWatch();
        stopNavigation();
      };
    };
    const snapshot = () => session?.snapshot() ?? null;
    return {
      host,
      failure: <FlashLine flash={host.failures} className="phone-stock-failure" />,
      tracker: new SelectionTracker(services.selection),
      session,
      subscribe,
      snapshot,
    };
  });
  useSyncExternalStore(value.subscribe, value.snapshot);
  return value;
}

const keepSelection = (event: { preventDefault(): void }) => event.preventDefault();

export function SelectionBar({
  tracker,
  onCompose,
  onQuote,
}: {
  tracker: SelectionTracker;
  onCompose: ((kind: StockItem["kind"], quote: Quote) => void) | null;
  onQuote?: ((quote: Quote) => void) | null;
}) {
  const quote = useSyncExternalStore(tracker.subscribe, tracker.snapshot);
  if (!quote || (!onCompose && !onQuote)) return null;
  if (onQuote && quote.text.trim() === "") return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-line bg-raised px-3 py-1 text-[13px]">
      <span className="min-w-0 flex-1 truncate text-muted">
        選んだ範囲: {firstLine(quote.text)}
      </span>
      {onQuote ? (
        <button
          type="button"
          className="h-11 rounded border border-line bg-surface px-3 font-bold"
          onPointerDown={keepSelection}
          onMouseDown={keepSelection}
          onClick={() => onQuote(quote)}
        >
          引用
        </button>
      ) : (
        (["question", "instruction"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            className="h-11 rounded border border-line bg-surface px-3 font-bold"
            onPointerDown={keepSelection}
            onMouseDown={keepSelection}
            onClick={() => onCompose!(kind, quote)}
          >
            {label(kind)}
          </button>
        ))
      )}
    </div>
  );
}

function StockInput({
  host,
  prompt,
  text,
  pending,
  onStocked,
}: {
  host: PhoneStockHost;
  prompt: StockPrompt;
  text: string;
  pending: boolean;
  onStocked: () => void;
}) {
  const viewer = useSyncExternalStore(host.sheet.subscribe, host.sheet.viewer);
  const completion = usePromptCompletion(prompt.completion!, (value) => host.edit(value), !viewer);
  const pasted = prompt.pastedImages ?? [];
  const images = pasted
    .filter((image) => !image.loading)
    .map((image, index, all) => ({
      url: image.url,
      alt: `画像 ${index + 1} / ${all.length}`,
    }));
  const uploading = pasted.length - images.length;
  return (
    <div className="phone-stock-input col-span-full contents compact-prompt:flex compact-prompt:shrink-0 compact-prompt:flex-col compact-prompt:gap-1 compact-prompt:px-4 compact-prompt:py-1 inline-prompt:flex-row inline-prompt:items-center inline-prompt:px-1 inline-prompt:py-0">
      {completion.panel}
      <div className="flex min-h-24 flex-col gap-2 compact-prompt:h-11 compact-prompt:min-h-11 compact-prompt:flex-row inline-prompt:min-w-0 inline-prompt:flex-1 inline-prompt:gap-1">
        <label className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded border border-line text-[20px] font-bold text-accent">
          <span aria-hidden="true">+</span>
          <input
            type="file"
            aria-label="画像を足す"
            accept="image/*"
            multiple
            className="sr-only"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              if (files.length) prompt.paste?.(files);
            }}
          />
        </label>
        <textarea
          data-1p-ignore=""
          {...completion.input}
          aria-label={prompt.label}
          rows={3}
          value={text}
          className="min-h-11 min-w-0 resize-none compact-prompt:flex-1 inline-prompt:min-w-11 rounded border border-line p-2 text-base"
        />
        <button
          type="button"
          disabled={pending}
          className="h-11 shrink-0 rounded bg-accent px-3 text-[15px] font-bold text-surface inline-prompt:px-1 disabled:opacity-50"
          onClick={() =>
            void host.submit().then((stocked) => {
              if (stocked) onStocked();
            })
          }
        >
          {prompt.verb}
        </button>
      </div>
      {pasted.length > 0 ? (
        <div className="shrink-0 px-4 pt-1 compact-prompt:px-0 inline-prompt:px-1">
          <AttachedImages
            images={images}
            uploading={uploading}
            disabled={false}
            onOpen={(index) => host.sheet.openViewer(images, index)}
            onRemove={(index) => prompt.removeImage?.(pasted[index].id)}
          />
        </div>
      ) : null}
    </div>
  );
}

export function StockPromptSheet({
  host,
  onStocked,
}: {
  host: PhoneStockHost;
  onStocked: () => void;
}) {
  const { prompt, promptId, text, pending, error } = useSyncExternalStore(
    host.subscribe,
    host.snapshot,
  );
  if (!prompt) return null;
  return (
    <Sheet
      title={prompt.label}
      fitInput
      onClose={() => host.close()}
      details={
        <div className="flex flex-col gap-2 px-4 pt-2">
          <p className="shrink-0 truncate text-xs text-muted">{prompt.target}</p>
          <blockquote className="max-h-24 min-h-5 overflow-y-auto border-l-2 border-line pl-2 text-[13px] whitespace-pre-wrap text-muted">
            {prompt.quote.join("\n")}
          </blockquote>
        </div>
      }
    >
      {error ? (
        <p
          role="alert"
          className="max-h-[max(1.25rem,20cqh)] shrink-0 overflow-y-auto px-4 text-[13px] leading-5 break-all text-wait"
        >
          {error}
        </p>
      ) : null}
      <StockInput
        key={promptId}
        host={host}
        prompt={prompt}
        text={text}
        pending={pending}
        onStocked={onStocked}
      />
    </Sheet>
  );
}

export function stockCount(session: StockSession | null): number {
  return session?.snapshot().items.filter((item) => item.state === "stocked").length ?? 0;
}

const sendLabels: [StockSendInput["kinds"], string][] = [
  ["questions", "質問だけ"],
  ["instructions", "指示だけ"],
  ["all", "全部送る"],
];

export function StockSheet({
  session,
  title,
  agentRevision,
  onClose,
  notify,
}: {
  session: StockSession;
  title: string;
  agentRevision?: number;
  onClose: () => void;
  notify: (text: string) => void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [sending, setSending] = useState(false);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const items = state.items.filter((item) => item.state === "stocked");
  const run = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
    } catch (error) {
      notify(reason(error));
    }
  };
  return (
    <Sheet title={`ストック ${items.length} 件`} onClose={onClose}>
      {state.errors.stock ? (
        <p className="px-4 py-2 text-[13px] text-wait">{state.errors.stock}</p>
      ) : null}
      {items.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-muted">
          ストックはありません。AI の発言の文字を長押しで選んで、質問か指示を書きます。
        </p>
      ) : (
        items.map((item) => {
          const open = openIds.has(item.id);
          const question = item.kind === "question";
          const tone = question ? "var(--color-accent)" : "var(--color-ink)";
          const excerptText = excerpt(item.text);
          const remaining = remainingLines(item.quote.text, item.text);
          return (
            <div key={item.id} className="border-b border-line px-4 py-2 text-[14px]">
              <button
                type="button"
                aria-expanded={open}
                className="block w-full text-left"
                onClick={() =>
                  setOpenIds((current) => {
                    const next = new Set(current);
                    if (next.has(item.id)) next.delete(item.id);
                    else next.add(item.id);
                    return next;
                  })
                }
              >
                <span className="flex items-center gap-1.5 text-[12px] leading-[18px]">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded font-mono text-[11px] font-bold"
                    style={
                      question
                        ? {
                            color: "var(--color-accent)",
                            background: "color-mix(in srgb, var(--color-accent) 11%, transparent)",
                          }
                        : { color: "var(--color-ink)", background: "var(--color-raised)" }
                    }
                  >
                    {stockItemMark(item)}
                  </span>
                  <span className="text-[11px] font-bold" style={{ color: tone }}>
                    {stockItemKindLabel(item)}
                  </span>
                  <span className="ml-auto font-mono text-[11px] text-muted">
                    {stockItemPosition(item)}
                  </span>
                </span>
                {open ? (
                  <span className="mt-1 block border-l-2 border-line pl-2 text-[12px] leading-[18px] whitespace-pre-wrap text-muted">
                    {item.quote.text.split(/\r?\n/).join("\n")}
                  </span>
                ) : (
                  <span className="mt-1 block truncate border-l-2 border-line pl-2 text-[12px] leading-[18px] text-muted">
                    {firstLine(item.quote.text)}
                  </span>
                )}
                {open ? (
                  <span className="mt-1 block">
                    {item.text ? (
                      <Markdown
                        text={item.text}
                        imageConversation={null}
                        onOpenImages={() => {}}
                        className="text-[14px] leading-6"
                      />
                    ) : (
                      <span className="text-[14px] leading-6 text-muted">（本文なし）</span>
                    )}
                  </span>
                ) : (
                  <span className="mt-1 block truncate text-[14px] text-ink">
                    {excerptText || <span className="text-muted">（本文なし）</span>}
                  </span>
                )}
                {open ? (
                  <span className="mt-1 block text-[12px] text-muted">押すと畳む</span>
                ) : remaining > 0 ? (
                  <span className="mt-1 block text-[12px] text-muted">
                    … 残り {remaining} 行 (押すと開く)
                  </span>
                ) : null}
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="h-11 px-2 text-[13px] text-accent"
                  onClick={() => session.compose(item.kind, title, item.quote, item)}
                >
                  編集
                </button>
                <button
                  type="button"
                  className="h-11 px-2 text-[13px] text-accent"
                  onClick={() => void run(() => session.withdraw(item))}
                >
                  削除
                </button>
              </div>
            </div>
          );
        })
      )}
      <div className="flex gap-2 px-4 pt-2">
        {sendLabels.map(([kinds, text]) => (
          <button
            key={kinds}
            type="button"
            disabled={sending}
            className="h-11 flex-1 rounded border border-line text-[13px] font-bold disabled:opacity-50"
            onClick={() => {
              setSending(true);
              void run(() => session.send(kinds, { agentRevision })).finally(() =>
                setSending(false),
              );
            }}
          >
            {text}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function ThreadSection({
  label,
  threads,
  now,
  onOpen,
}: {
  label: string;
  threads: Thread[];
  now: number;
  onOpen: (thread: Thread) => void;
}) {
  return threads.length === 0 ? null : (
    <>
      <div className="flex h-8 items-center border-b border-line bg-ground px-4">
        <ThreadSectionHead label={label} count={threads.length} />
      </div>
      {threads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          className="block min-h-11 w-full border-b border-line text-left active:bg-sel"
          onClick={() => onOpen(thread)}
        >
          <ThreadCard thread={thread} now={now} phone />
        </button>
      ))}
    </>
  );
}

export function ThreadSheet({
  session,
  now,
  onOpen,
  onClose,
}: {
  session: StockSession;
  now: () => number;
  onOpen: (thread: Thread) => void;
  onClose: () => void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const { live, done } = threadGroups(state.threads);
  const at = now();
  return (
    <Sheet title="スレッド" onClose={onClose}>
      <ThreadSection label="進行中" threads={live} now={at} onOpen={onOpen} />
      <ThreadSection label="終了" threads={done} now={at} onOpen={onOpen} />
      {state.errors.threads ? (
        <p className="px-4 py-2 text-[13px] text-wait">{state.errors.threads.split("\n", 1)[0]}</p>
      ) : !state.loaded.threads ? (
        <p className="px-4 py-3 text-[13px] text-muted">読み込み中</p>
      ) : state.threads.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-muted">
          スレッドはありません。質問をストックして送ると、質問ごとに始まります。
        </p>
      ) : null}
    </Sheet>
  );
}
