import { sideFileViewNames } from "../files/display";
import { firstKeys } from "../../buffer/hints";
import { findSeqLine } from "../../buffer/seq-index";
import { QUOTE_FLASH_MS } from "../../buffer/flash";
import type { Quote, StockItem } from "../../../shared/stock";
import { SCHEDULE_CONVERSATION_SIDE, type BufferController } from "../../buffer/controller";
import type { ActionContext, ActionDef } from "../../buffer/keymap/registry";
import { isThreadRight, type RightView } from "../../buffer/right-window";
import { StockWindow, stockView } from "../../components/stock/StockWindow";
import {
  StockItemWindow,
  StockQuoteOpen,
  stockItemView,
} from "../../components/stock/StockItemWindow";
import { ThreadList, threadListView } from "../../components/stock/ThreadList";
import { ThreadWindow, stockThreadView } from "../../components/stock/ThreadWindow";
import {
  observeOverflow as observeOverflowOnScreen,
  type ObserveOverflow,
} from "../../components/stock/thread-parts";
import type { LifecycleFeed } from "../../components/lifecycle/use-lifecycle";
import {
  stockItemViews,
  stockQuoteViews as quoteViews,
  stockUndoViews as undoViews,
} from "../conversation/keymap";
import { ConversationApiError } from "../conversation/api";
import type { ConversationApi, Conversation } from "../conversation/types";
import { ConversationSession, type ConversationEnvironment } from "../conversation/session";
import type { ConversationCompletion } from "../conversation/completion";
import type { MotionPreference } from "../../components/working-line";
import { relativeFilePath } from "../files/path-at-cursor";
import { parseRoute, routeUrl } from "../routes";
import type { StockApi } from "./api";
import { strongestSymbol, type StockMark } from "./marks";
import { conversationSource, fileSource, makeQuote } from "./quote";
import { StockSession, type QuoteSources } from "./session";

type Scope = Pick<Conversation, "id" | "title" | "agentRevision"> & {
  kind?: Conversation["kind"];
  projectId?: string;
  cwd?: string;
  agent?: Conversation["agent"];
  apiProvider?: Conversation["apiProvider"];
};
type UndoEntry = {
  order: number;
  stock: StockSession;
  id: string;
  waiting: boolean;
  restoring: boolean;
  claim?: number;
};
const definitiveCancelFailure = (error: unknown) =>
  error instanceof ConversationApiError && [400, 401, 403, 404, 409].includes(error.status);

export function createStockWorkspace({
  api,
  controller,
  conversations,
  env,
  completion,
  subscribe,
  subscribeThread,
  openFile,
  queuedId,
  lookup,
  syncAgent,
  refreshAgent,
  prepareThread: prepareThreadSession,
  ensureLoaded,
  launchSeq,
  observeOverflow = observeOverflowOnScreen,
  sidePath,
  motion,
  removeConversation,
  terminalDestination,
}: {
  api: StockApi;
  controller: BufferController;
  conversations: ConversationApi;
  env: ConversationEnvironment;
  completion: ConversationCompletion;
  subscribe: LifecycleFeed;
  subscribeThread(this: void, session: ConversationSession, reload: () => void): () => void;
  lookup?(this: void, id: string): Scope | undefined;
  syncAgent?(this: void, id: string, error: unknown): Promise<void>;
  refreshAgent?(this: void, id: string, revision?: number): Promise<void>;
  queuedId(this: void, conversation: string, stockId: string): string | undefined;
  openFile(
    this: void,
    id: string,
    path: string,
    line: number,
    col: number,
    end?: number,
  ): void | Promise<void>;
  prepareThread?(this: void, session: ConversationSession, parentId: string): void;
  ensureLoaded?(this: void, conversationId: string): Promise<void>;
  launchSeq?(this: void, conversationId: string, seq: number): number | null;
  observeOverflow?: ObserveOverflow;
  sidePath?: () => string | undefined;
  motion?: MotionPreference;
  removeConversation?: (id: string) => Promise<unknown>;
  terminalDestination?: (terminalId: string) => string | null;
}) {
  const scopes = new Map<string, Scope>();
  const sessions = new Map<string, StockSession>();
  const quoteOpen = new StockQuoteOpen();
  const threadSessions = new WeakMap<StockSession, Map<string, ConversationSession>>();
  type ThreadConnection = {
    views: number;
    reload: () => void;
    stop: (() => void) | null;
    watch: (() => void) | null;
    unwatchQueueEdits: (() => void) | null;
  };
  const threadConnections = new Map<ConversationSession, ThreadConnection>();
  const keepsThreadConnection = (session: ConversationSession) => {
    const prompt = controller.snapshot().prompt;
    return (
      controller.right.current === null &&
      (prompt?.scope === session.id || session.queueEditPending())
    );
  };
  const releaseThreadConnection = (session: ConversationSession, entry: ThreadConnection) => {
    threadConnections.delete(session);
    entry.unwatchQueueEdits?.();
    entry.watch?.();
    entry.stop?.();
  };
  const syncThreadConnection = (session: ConversationSession) => {
    const entry = threadConnections.get(session);
    if (!entry || entry.views > 0) return;
    if (keepsThreadConnection(session)) return;
    releaseThreadConnection(session, entry);
  };
  const connectThread = (session: ConversationSession, reload: () => void) => {
    let entry = threadConnections.get(session);
    if (!entry) {
      entry = { views: 0, reload, stop: null, watch: null, unwatchQueueEdits: null };
      threadConnections.set(session, entry);
      entry.unwatchQueueEdits = session.onQueueEditChange(() => syncThreadConnection(session));
    } else entry.reload = reload;
    entry.views += 1;
    if (!entry.stop) {
      entry.stop = session.connect();
      entry.watch = subscribeThread(session, () => entry!.reload());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry!.views -= 1;
      if (entry!.views > 0) return;
      session.detachBuffer();
      entry!.reload = () => {
        void session.load().catch(() => {});
      };
      syncThreadConnection(session);
    };
  };
  const releaseKeptThreadConnections = () => {
    for (const [session, entry] of threadConnections)
      if (entry.views === 0) releaseThreadConnection(session, entry);
  };
  let active: { id: string; leave: () => void } | undefined;
  let cancellation = 0;
  let latestCancellation = 0;
  let undo: UndoEntry | undefined;
  const unconfirmed = new Map<number, UndoEntry>();
  let listCursor:
    | { stock: StockSession; thread: string; afterLoad: number; key: number }
    | undefined;
  let listCursorKey = 0;

  function confirmCancellation(entry: UndoEntry) {
    if (entry.order <= latestCancellation) return;
    latestCancellation = entry.order;
    entry.claim = controller.claimUndo();
    undo = entry;
    for (const order of unconfirmed.keys())
      if (order <= latestCancellation) unconfirmed.delete(order);
  }

  const session = (id: string) => {
    let value = sessions.get(id);
    if (!value) {
      const stock: StockSession = new StockSession(
        id,
        api,
        controller,
        () => env.id(),
        completion,
        {
          current: () => lookup?.(id) ?? scopes.get(id),
          sync: (error) => syncAgent?.(id, error),
        },
        () => openSentThreads(stock),
        (file) => conversations.upload(id, file),
      );
      value = stock;
      sessions.set(id, value);
    }
    return value;
  };
  const scopeFor = (id: string) => lookup?.(id) ?? scopes.get(id);
  const stockFor = (id: string) => {
    const scope = scopeFor(id);
    if (!scope) return undefined;
    scopes.set(id, scope);
    return { stock: session(id), scope };
  };
  const route = () => parseRoute(controller.options.url ?? "/");
  const focusedScope = () => {
    const id = controller.activeConversation();
    if (!id) return undefined;
    const value = route();
    if (value.kind === "conversation" && value.id === id) {
      if (!scopes.has(id)) return undefined;
      const scope = lookup?.(id) ?? scopes.get(id);
      return scope && scope.kind !== "thread" ? scope : undefined;
    }
    if (value.kind === "terminal" && value.id) {
      if (terminalDestination?.(value.id) !== id) return undefined;
      const scope = lookup?.(id) ?? scopes.get(id);
      return scope && scope.kind !== "thread" ? scope : undefined;
    }
    const scope = lookup?.(id) ?? scopes.get(id);
    return scope && scope.kind !== "thread" ? scope : undefined;
  };
  const current = () => {
    const scope = focusedScope();
    return scope && active?.id === scope.id ? { stock: session(scope.id), scope } : undefined;
  };
  const context = () => {
    const value = current();
    if (!value) controller.notify("会話を開いてから使えます", "error");
    return value;
  };

  function leave() {
    const previous = active;
    active = undefined;
    previous?.leave();
    releaseKeptThreadConnections();
  }

  function enter(value: Scope) {
    scopes.set(value.id, value);
    const store = session(value.id);
    store.adoptDestination(lookup?.(value.id) ?? value);
    if (active?.id === value.id) return;
    leave();
    const stopReceiving = subscribe(`conversation:${value.id}`, (message) => {
      store.receive(message);
      if (!message || message.type === "resync") void refreshAgent?.(value.id).catch(() => {});
      else if (
        message.type === "event" &&
        (message.payload.type === "agent_changed" ||
          message.payload.type === "api_provider_changed")
      )
        void refreshAgent?.(value.id, message.seq).catch(() => {});
    });
    active = {
      id: value.id,
      leave: () => {
        stopReceiving();
        controller.update({});
      },
    };
    controller.update({});
    void store.load();
  }

  function scopeSource(view: string): QuoteSources | undefined {
    if (view === "conversation") {
      const id = current()?.scope.id;
      return (lines: Parameters<typeof conversationSource>[0]) =>
        conversationSource(
          lines,
          id === undefined || !launchSeq ? undefined : (seq) => launchSeq(id, seq),
        );
    }
    const side = sideFileViewNames.includes(view) ? sidePath?.() : undefined;
    if (side) return (lines: Parameters<typeof fileSource>[1]) => fileSource(side, lines);
    if (view === "file" || view === "markdown-file") {
      const file = new URLSearchParams(route().query).get("path");
      const scope = current()?.scope;
      if (file && scope?.cwd) {
        const path = relativeFilePath(file, scope.cwd) ?? file;
        return (lines: Parameters<typeof fileSource>[1]) => fileSource(path, lines);
      }
    }
  }

  function marks(ctx: ActionContext, stock: StockSession): ReadonlyMap<number, StockMark> {
    const lines = controller.windowLines(ctx.window);
    const source = scopeSource(ctx.view);
    return source ? stock.marks(source, lines) : new Map();
  }

  function markedItem(ctx: ActionContext, stock: StockSession) {
    const byLine = marks(ctx, stock);
    const candidates = (ctx.markLines ?? [ctx.line]).map((line) => byLine.get(line));
    const symbol = strongestSymbol(candidates.map((mark) => mark?.symbol));
    return candidates
      .flatMap((mark) => (mark && "item" in mark && mark.symbol === symbol ? [mark.item] : []))
      .sort((a, b) => a.id.localeCompare(b.id))[0];
  }

  function openList(stock: StockSession, item?: string) {
    if (item) stock.setPlacement(item);
    controller.openRight({ view: stockView, target: stock.id });
  }
  function openItem(stock: StockSession, item: StockItem) {
    stock.setPlacement(item.id);
    quoteOpen.reset();
    controller.openRight({ view: stockItemView, target: item.id, parent: stock.id });
  }
  const itemOpeners = new WeakMap<StockSession, (item: StockItem) => void>();
  const opener = (stock: StockSession) => {
    let open = itemOpeners.get(stock);
    if (!open) {
      open = (item) => openItem(stock, item);
      itemOpeners.set(stock, open);
    }
    return open;
  };
  const shownRight = () => {
    const view = controller.right.current;
    return view && JSON.stringify([view.view, view.target, view.parent]);
  };

  function openSentThreads(stock: StockSession) {
    const right = shownRight();
    const focused = controller.focusedPlace();
    return (threadIds: string[]) => {
      const [first, ...others] = [...threadIds].sort().reverse();
      if (
        first === undefined ||
        current()?.stock !== stock ||
        shownRight() !== right ||
        controller.promptOpenedFrom() === "right"
      )
        return;
      const focus = controller.focusedPlace() === focused;
      if (others.length)
        listCursor = { stock, thread: first, afterLoad: stock.threadLoads(), key: ++listCursorKey };
      controller.openRight({ view: threadListView, target: stock.id }, { focus });
      if (!others.length)
        controller.openRight({ view: "thread", target: first, parent: stock.id }, { focus });
    };
  }

  const openThread = (id: string) => {
    const value = current();
    if (value) controller.openRight({ view: "thread", target: id, parent: value.stock.id });
  };

  function compose(kind: StockItem["kind"], ctx: ActionContext) {
    const value = context();
    if (!value) return;
    const { stock, scope } = value;
    const previous = ctx.selection ? undefined : markedItem(ctx, stock);
    if (previous?.state === "stocked") {
      stock.compose(previous.kind, scope.title, previous.quote, previous);
      return;
    }
    const lines = controller.windowLines(ctx.window);
    const selection = ctx.selection ?? {
      mode: "line" as const,
      ranges: [{ line: ctx.line, from: 0, to: lines[ctx.line]?.text.length ?? 0 }],
    };
    const choices = scopeSource(ctx.view)?.(lines) ?? [];
    const selectedSources =
      "kind" in choices
        ? [choices]
        : choices.filter(
            (entry) =>
              entry.kind !== "terminal" &&
              selection.ranges.some(({ line }) => entry.positions[line] !== undefined),
          );
    if (selectedSources.length > 1)
      return controller.notify("ファイルごとに範囲を選んでから指摘を書いてください", "error");
    const [selected] = selectedSources;
    const quote =
      selected &&
      makeQuote(
        selected,
        lines.map((line) => line.text),
        selection,
      );
    if (!quote) return controller.notify("この行には質問と指示を付けられません", "error");
    if (Array.from(quote.text).length > 20_000)
      return controller.notify("選んだ範囲が長すぎます。20,000 文字以内で選んでください", "error");
    stock.compose(kind, scope.title, quote);
  }

  let stopFlash: (() => void) | undefined;
  function flash(side: string, from: number | null, to: number | null) {
    stopFlash?.();
    if (from === null) return;
    controller.flashLines(side, { from, to: Math.max(from, to ?? from) });
    const cancel = env.schedule(() => {
      stopFlash = undefined;
      controller.flashLines(side, null);
    }, QUOTE_FLASH_MS);
    stopFlash = () => {
      cancel();
      stopFlash = undefined;
      controller.flashLines(side, null);
    };
  }
  function arrived() {
    const back = firstKeys(controller.entries(), "normal", "jump.back");
    controller.notify(`引用した箇所へ移りました。${back ? `${back} で戻ります` : ""}`);
  }

  async function jump(scope: Scope, quote: Quote, show = true) {
    const value = route();
    const place = controller.context();
    if (quote.kind === "terminal") {
      controller.notify("ターミナルの出力の引用は、移る先がありません");
      return;
    }
    if (quote.kind === "file") {
      await openFile(
        scope.id,
        quote.path,
        quote.start.line,
        quote.start.col,
        show ? quote.end.line : undefined,
      );
      if (show) arrived();
      return;
    }
    controller.pushJump(place.window, place.line);
    if (quote.kind === "conversation") {
      if (
        controller.embeddedConversationHost(scope.id) !== null &&
        (await controller.placeRecord(
          SCHEDULE_CONVERSATION_SIDE,
          quote.start.seq,
          quote.start.line,
          quote.start.col,
        ))
      ) {
        controller.focus(SCHEDULE_CONVERSATION_SIDE);
        if (!show) return;
        const lines = controller.windowLines(SCHEDULE_CONVERSATION_SIDE);
        flash(
          SCHEDULE_CONVERSATION_SIDE,
          findSeqLine(lines, quote.start.seq, quote.start.line),
          findSeqLine(lines, quote.end.seq, quote.end.line),
        );
        arrived();
        return;
      }
      if (
        value.id === scope.id &&
        !value.view &&
        (await controller.placeRecord("main", quote.start.seq, quote.start.line, quote.start.col))
      ) {
        controller.focus("main");
        if (!show) return;
        const lines = controller.windowLines("main");
        flash(
          "main",
          findSeqLine(lines, quote.start.seq, quote.start.line),
          findSeqLine(lines, quote.end.seq, quote.end.line),
        );
        arrived();
        return;
      }
      await controller.navigate(
        routeUrl({
          kind: "conversation",
          id: scope.id,
          query: new URLSearchParams({
            seq: String(quote.start.seq),
            quoteLine: String(quote.start.line),
            quoteColumn: String(quote.start.col),
            ...(show
              ? { quoteEndSeq: String(quote.end.seq), quoteEndLine: String(quote.end.line) }
              : {}),
          }).toString(),
        }),
        env.id(),
      );
      if (show) arrived();
    }
  }

  function openMarked(ctx: ActionContext): boolean {
    const value = current();
    if (!value) return false;
    const { stock, scope } = value;
    const item = markedItem(ctx, stock);
    if (!item) return false;
    if (item.state === "stocked") openList(stock, item.id);
    else if (item.kind === "question" && item.thread) {
      if (controller.right.current?.view !== threadListView) {
        controller.openRight({ view: threadListView, target: stock.id });
      }
      openThread(item.thread.id);
    } else if (item.sentSeq !== null) {
      void jump(
        scope,
        {
          kind: "conversation",
          mode: "line",
          text: item.text,
          start: { seq: item.sentSeq, line: 0, col: 0 },
          end: { seq: item.sentSeq, line: 0, col: 0 },
        },
        false,
      );
    } else {
      const place = controller.context();
      controller.pushJump(place.window, place.line);
      if (controller.embeddedConversationHost(scope.id) !== null) {
        controller.focus(SCHEDULE_CONVERSATION_SIDE);
        const lines = controller.windowLines(SCHEDULE_CONVERSATION_SIDE);
        const id = queuedId(scope.id, item.id);
        const line = lines.findIndex(
          (entry) => entry.kind === "queued" && entry.id === `queue:${id}`,
        );
        if (line >= 0) controller.place(SCHEDULE_CONVERSATION_SIDE, line, 0);
        else controller.notify("選んだ届く前の指示が見つかりません");
      } else if (route().id === scope.id && !route().view) {
        controller.focus("main");
        const lines = controller.windowLines("main");
        const id = queuedId(scope.id, item.id);
        const line = lines.findIndex(
          (entry) => entry.kind === "queued" && entry.id === `queue:${id}`,
        );
        if (line >= 0) controller.place("main", line, 0);
        else controller.notify("選んだ届く前の指示が見つかりません");
      } else
        void controller.navigate(
          routeUrl({
            kind: "conversation",
            id: scope.id,
            query: new URLSearchParams({ stock: item.id }).toString(),
          }),
        );
    }
    return true;
  }

  function itemAt(ctx: ActionContext, stock: StockSession) {
    if (ctx.view === stockItemView) {
      const right = controller.right.current;
      if (!right || right.view !== stockItemView || !right.parent) return undefined;
      const target = sessions.get(right.parent) ?? session(right.parent);
      return target
        .snapshot()
        .items.find((item) => item.id === right.target && item.state === "stocked");
    }
    if (ctx.view !== stockView) return markedItem(ctx, stock);
    const id = controller.currentLine(ctx.window)?.id;
    return stock.snapshot().items.find((item) => item.id === id && item.state === "stocked");
  }

  function firstMarks(entries: Iterable<[number, StockMark]>) {
    const seen = new Set<string>();
    return [...entries]
      .sort(([a], [b]) => a - b)
      .filter(([, mark]) => {
        if (mark.symbol === "›" || seen.has(mark.item.id)) return false;
        seen.add(mark.item.id);
        return true;
      });
  }

  function foldedMarks(ctx: ActionContext, stock: StockSession): boolean {
    const source = scopeSource(ctx.view);
    const lines = controller.unfoldedLines(ctx.view);
    return source !== undefined && firstMarks(stock.marks(source, lines)).length > 0;
  }

  async function navigateMark(ctx: ActionContext, direction: number) {
    const value = current();
    if (!value) return;
    if (ctx.view === "conversation" && ensureLoaded) {
      try {
        await ensureLoaded(value.scope.id);
      } catch {
        return;
      }
      controller.flushWindow(ctx.window);
    }
    const line = controller.windowPosition(ctx.window)?.line ?? ctx.line;
    const first = firstMarks(marks(ctx, value.stock));
    if (!first.length)
      return controller.notify(
        foldedMarks(ctx, value.stock)
          ? "この画面の印は、畳んだ行の中にあります"
          : "この画面に質問・指示の印はありません",
      );
    const next =
      direction > 0
        ? first.find(([index]) => index > line)
        : first.findLast(([index]) => index < line);
    if (next) {
      controller.pushJump(ctx.window, line);
      controller.place(ctx.window, next[0], 0);
    } else controller.notify("これより先に印はありません");
  }

  const register = (
    name: string,
    label: string,
    run: ActionDef["run"],
    views?: string[],
    range?: boolean,
    requiresConversation?: boolean,
  ) =>
    controller.actions.register({
      name,
      label,
      group: "質問と指示",
      where: views ? "会話・ファイル" : "会話を開いているとき",
      views,
      run,
      ...(range ? { range } : {}),
      ...(requiresConversation ? { requiresConversation } : {}),
    });

  function prepareThread() {
    const view = controller.right.current;
    if (!view || !isThreadRight(view) || !view.parent) return;
    const value = stockFor(view.parent);
    if (!value) return;
    const { stock } = value;
    const entries = threadSessions.get(stock) ?? new Map<string, ConversationSession>();
    threadSessions.set(stock, entries);
    if (!entries.has(view.target)) {
      const thread = new ConversationSession(view.target, conversations, controller, env, {
        view: stockThreadView,
        completion,
      });
      prepareThreadSession?.(thread, stock.id);
      entries.set(view.target, thread);
    }
  }

  function missingThread(id: string, parent: string) {
    const view = controller.right.current;
    if (view && isThreadRight(view) && view.target === id && view.parent === parent)
      controller.closeRight();
  }

  function missingStockItem(id: string, parent: string) {
    const view = controller.right.current;
    if (view && view.view === stockItemView && view.target === id && view.parent === parent)
      controller.previousRight();
  }

  const quoteItem = () => {
    const view = controller.right.current;
    if (!view || view.view !== stockItemView || !view.parent) return undefined;
    const target = sessions.get(view.parent) ?? session(view.parent);
    const item = target
      .snapshot()
      .items.find((entry) => entry.id === view.target && entry.state === "stocked");
    return item && item.quote.text.split(/\r?\n/).length > 2 ? item : undefined;
  };

  function start() {
    let lastFocused: string | undefined = active?.id;
    const stopRoute = controller.subscribe(() => {
      const right = controller.right.current;
      if (listCursor && (right?.view !== threadListView || right.target !== listCursor.stock.id))
        listCursor = undefined;
      const focused = focusedScope();
      if (active && active.id !== focused?.id) leave();
      if (focused && active?.id !== focused.id && lastFocused !== focused.id) enter(focused);
      lastFocused = focused?.id;
      prepareThread();
      for (const session of threadConnections.keys()) syncThreadConnection(session);
    });
    const stopLeave = controller.onLeave(releaseKeptThreadConnections);
    const oldOpen = controller.options.openMarked;
    const open = (ctx: ActionContext) => openMarked(ctx) || oldOpen?.(ctx) || false;
    controller.options.openMarked = open;
    const remove = [
      ...(["question", "instruction"] as const).flatMap((kind) => {
        const name = kind === "question" ? "stock.question" : "stock.instruct";
        const instruction = kind === "instruction";
        const label = instruction
          ? "箇所に指示を書く (スレッドでは引用して返信する)"
          : "箇所に質問を書く";
        return [
          controller.actions.declareHelp([
            {
              name,
              label,
              views: [
                ...quoteViews,
                "terminal-output",
                "subagent",
                ...(instruction ? ["stock-thread"] : []),
              ],
              where: instruction
                ? "会話・スレッド・ファイル・設計・差分・ターミナル"
                : "会話・ファイル・設計・差分・ターミナル",
              range: true,
              group: "質問と指示",
            },
          ]),
          register(name, label, (ctx) => compose(kind, ctx), quoteViews, true),
        ];
      }),
      register(
        "stock.list",
        "ストックの一覧",
        () => {
          const value = context();
          if (value) openList(value.stock);
        },
        undefined,
        undefined,
        true,
      ),
      register(
        "thread.list",
        "スレッドの一覧",
        () => {
          const value = context();
          if (value) controller.openRight({ view: threadListView, target: value.stock.id });
        },
        undefined,
        undefined,
        true,
      ),
      ...(["all", "questions", "instructions"] as const).map((kind) =>
        register(
          `stock.send.${kind}`,
          {
            all: "全部送る",
            questions: "質問だけ送る",
            instructions: "指示だけ送る",
          }[kind],
          () => {
            const value = context();
            if (!value) return;
            const right = controller.right.current;
            const send = () => value.stock.send(kind);
            if (right?.view !== stockView || right.target !== value.stock.id) return send();
            const sendFromList = controller
              .windowLines("right")
              .find((line) => line.id === `stock.send.${kind}`)?.open;
            return controller.runMenu("right", async () => (sendFromList ?? send)());
          },
          undefined,
          undefined,
          true,
        ),
      ),
      register("mark.next", "次の印へ", (ctx) => navigateMark(ctx, 1), quoteViews),
      register("mark.prev", "前の印へ", (ctx) => navigateMark(ctx, -1), quoteViews),
      controller.actions.register({
        name: "stock.quote.expand",
        label: "引用元を開く",
        group: "質問と指示",
        where: "ストックの 1 件の表示",
        views: [stockItemView],
        run: () => {
          const item = quoteItem();
          if (item) quoteOpen.set(item.id, true);
        },
      }),
      controller.actions.register({
        name: "stock.quote.collapse",
        label: "引用元を畳む",
        group: "質問と指示",
        where: "ストックの 1 件の表示",
        views: [stockItemView],
        run: () => {
          const item = quoteItem();
          if (item) quoteOpen.set(item.id, false);
        },
      }),
      controller.registerActionInterceptor("item.edit", {
        views: [...undoViews, ...stockItemViews],
        run(ctx) {
          const value = current();
          const item = value && itemAt(ctx, value.stock);
          if (!item || item.state !== "stocked") return false;
          value.stock.compose(item.kind, value.scope.title, item.quote, item);
          return true;
        },
      }),
      controller.registerActionInterceptor("item.delete", {
        views: [...undoViews, ...stockItemViews],
        async run(ctx) {
          const value = current();
          const item = value && itemAt(ctx, value.stock);
          if (!item || item.state !== "stocked") return false;
          const entry = {
            order: ++cancellation,
            stock: value.stock,
            id: item.id,
            waiting: true,
            restoring: false,
          };
          unconfirmed.set(entry.order, entry);
          try {
            await value.stock.cancel(item);
            confirmCancellation(entry);
          } catch (error) {
            if (definitiveCancelFailure(error)) unconfirmed.delete(entry.order);
            throw error;
          } finally {
            entry.waiting = false;
          }
          return true;
        },
      }),
      ...(removeConversation
        ? [
            controller.registerActionInterceptor("item.delete", {
              views: [threadListView],
              async run(ctx) {
                const value = current();
                if (!value) return false;
                const id = controller.currentLine(ctx.window)?.id;
                const thread = value.stock.snapshot().threads.find((entry) => entry.id === id);
                if (!thread) return false;
                controller.confirm(
                  `「スレッド: ${thread.title || "無題"}」を削除しますか? 取り消せません`,
                  ctx,
                  async () => {
                    await removeConversation(thread.id);
                    await value.stock.load();
                  },
                );
                return true;
              },
            }),
          ]
        : []),
      controller.registerActionInterceptor("item.undo", {
        views: undoViews,
        async run() {
          const uncertain = [...unconfirmed.values()].at(-1);
          if (uncertain) {
            const undoKey = firstKeys(controller.entries(), "normal", "item.undo");
            controller.notify(
              uncertain.waiting
                ? undoKey
                  ? `取り消しの結果を確認してから ${undoKey} で戻せます`
                  : "取り消しの結果を確認しています"
                : "このタブで取り消したことを確認できないため、戻せません",
            );
            return true;
          }
          const entry = undo;
          if (!entry || entry.claim === undefined || !controller.latestUndo(entry.claim))
            return false;
          if (entry.restoring) return true;
          entry.restoring = true;
          try {
            await entry.stock.restore(entry.id);
            if (undo === entry) undo = undefined;
            return true;
          } finally {
            entry.restoring = false;
          }
        },
      }),
    ];
    return () => {
      stopRoute();
      stopLeave();
      leave();
      remove.forEach((dispose) => dispose());
      if (controller.options.openMarked === open) controller.options.openMarked = oldOpen;
    };
  }

  const jumpQuote = (conversationId: string, quote: Quote) => {
    const scope = lookup?.(conversationId) ?? scopes.get(conversationId);
    if (scope) return jump(scope, quote);
  };
  const finishThread = () => {
    const value = current();
    if (value) openList(value.stock);
  };
  const pickThread = (thread: { id: string }) => openThread(thread.id);
  return {
    threadSession(id: string) {
      const stock = current()?.stock;
      return stock ? threadSessions.get(stock)?.get(id) : undefined;
    },
    start,
    jumpQuote,
    enter,
    remember(scope: Scope) {
      scopes.set(scope.id, scope);
    },
    leave,
    forget(id: string) {
      scopes.delete(id);
      if (active?.id === id) leave();
    },
    session,
    updateDestination(id: string, destination: Scope) {
      sessions.get(id)?.adoptDestination(destination);
    },
    right(view: RightView) {
      if (view.view === stockView) {
        const value = stockFor(view.target);
        if (!value) return null;
        return (
          <StockWindow
            key={value.stock.id}
            stock={value.stock}
            title={value.scope.title}
            openItem={opener(value.stock)}
          />
        );
      }
      if (view.view === stockItemView) {
        if (!view.parent) return null;
        const value = stockFor(view.parent);
        if (!value) return null;
        return (
          <StockItemWindow
            key={`${value.stock.id}:${view.target}`}
            stock={value.stock}
            id={view.target}
            parent={value.stock.id}
            title={value.scope.title}
            controller={controller}
            jump={(quote) => jump(value.scope, quote)}
            missing={missingStockItem}
            quoteOpen={quoteOpen}
          />
        );
      }
      if (view.view === threadListView) {
        const value = stockFor(view.target);
        if (!value) return null;
        const cursor = listCursor?.stock === value.stock ? listCursor : undefined;
        return (
          <ThreadList
            key={cursor ? `cursor:${cursor.key}` : "list"}
            stock={value.stock}
            title={value.scope.title}
            open={pickThread}
            now={() => env.now()}
            cursor={cursor}
          />
        );
      }
      if (isThreadRight(view)) {
        if (!view.parent) return null;
        const value = stockFor(view.parent);
        if (!value) return null;
        const thread = threadSessions.get(value.stock)?.get(view.target);
        if (!thread) return null;
        return (
          <ThreadWindow
            key={`${value.stock.id}:${view.target}`}
            session={thread}
            id={view.target}
            stock={value.stock}
            parentTitle={value.scope.title}
            controller={controller}
            conversations={conversations}
            subscribe={subscribe}
            connectThread={connectThread}
            jump={(quote) => jump(value.scope, quote)}
            finished={finishThread}
            missing={missingThread}
            now={() => env.now()}
            {...(motion === undefined ? {} : { motion })}
            observeQuestion={observeOverflow}
          />
        );
      }
      return null;
    },
  };
}
