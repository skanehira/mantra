import { foldOpen, retainFolds, setFold, type FoldStates } from "../../lib/files/markdown-fold";
import { endsPartialReply } from "../../../shared/events";
import { messageRetractionWindowMs } from "../../../shared/conversation/api";
import { staleAgentMessage } from "../../../shared/conversation/agent-switch";
import { Fragment, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 新規作成の画面から開いた会話で、配信を購読してタスクができたら詳細へ移る
import { useEffect } from "react";
import { destinationName } from "../../../shared/agent";
import { ConversationSettings } from "../../components/conversation/ConversationSettings";
import { NfIcon } from "../../components/NfIcon";
import useSWR from "swr";
import {
  answersChanged,
  publicAnswers,
  sendsOnConfirm,
  writtenAnswerText,
} from "../../../shared/conversation/answers";
import type { Answers } from "../../../shared/events";
import { formatTurnElapsed } from "../../../shared/activity/stage";
import {
  worktreePreparationCardStatus,
  worktreePreparationFailureText,
  worktreePreparationPhaseText,
  worktreePreparingEmptyHint,
} from "../../../shared/workspace/worktree-preparation";
import { isSubagentRecord, recordOwners } from "../../../shared/conversation/subagents";
import {
  WorkingMark,
  useTicks,
  type MotionPreference,
  type Schedule,
} from "../../components/working-line";
import {
  mergeElapsed,
  mergePhaseText,
  mergeWaitingText,
  type MergeStatus,
} from "../../../shared/conversation/merge-status";
import {
  prMergeSpinning,
  prMergeStateText,
  type PrMergeStatus,
} from "../../../shared/conversation/pr-merge-status";
import type { ConversationActions } from "../../lib/conversation/actions";
import { ConversationApiError } from "../../lib/conversation/api";
import { failedIssuesMessage, mergedMessage } from "../../lib/conversation/merge-approval";
import { MergeApprovalButton } from "../../components/conversation/merge-approval-button";
import type { CompletionAnswer } from "../../buffer/completion-window";
import { loadingSkills } from "../../lib/conversation/completion";
import { usePromptCompletion } from "../PromptCompletion";
import type {
  ConversationEnvironment,
  ConversationStore,
  QuestionEvent,
  MessageAttempt,
} from "../../lib/conversation/conversation-store";
import { DraftSync } from "../../lib/conversation/draft-sync";
import {
  NO_QUOTE_MESSAGE,
  QUOTE_TOO_LONG_MESSAGE,
  REPLY_TOO_LONG_MESSAGE,
  quoteReply,
  stripLeadingQuote,
} from "../../lib/conversation/quote-reply";
import {
  askedLines,
  conversationImageUrl,
  conversationImageUrlFromPath,
  eventLines,
  retiredPermissionRequests,
  retiredPermissionText,
  stoppedText,
  type ConversationLine,
} from "../../lib/conversation/lines";
import type { ConversationApi, ConversationHistory, Event } from "../../lib/conversation/types";
import {
  optionDisplayName,
  optionSymbol,
  questionCallDisplay,
} from "../../../shared/recap/tool-questions";
import { imageUrl } from "../../lib/files/markdown-images";
import { isExternalVideoUrl } from "../../buffer/image-item";
import type { ViewerImage } from "../routes";
import { hasMatch as textHasMatch } from "../../lib/conversation/search-picker";
import { relatedTargets } from "../../lib/conversation/related";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { useLifecycleData, type LifecycleFeed } from "../../components/lifecycle/use-lifecycle";
import { reportTime } from "../../lib/timeline-lines";
import { noTimelineFeed, timelineChanged } from "./ReadScreens";
import type { RecapApi } from "../../lib/recap/api";
import { openPosition } from "../../lib/recap/open-position";
import {
  forgetOpening,
  ReadTracking,
  rememberOpening,
  type TabStorage,
} from "../../lib/recap/read-tracking";
import { formatStatusLine, statusLineElements } from "../../lib/status-line/format";
import { scheduleTaskLine, sortScheduleTasks } from "../../components/conversation/ScheduleClock";
import { systemTimeZone } from "../../../shared/schedule/occurrence";
import type { ScheduleApi } from "../../lib/schedule/api";
import type { StatusLineSource, StatusLineValues } from "../../lib/status-line/use-status-line";
import type { EndedWorktree } from "../../../shared/lifecycle";
import type { LifecycleApi } from "../../lib/lifecycle/api";
import { remainingRows, type RemainingRow } from "../../lib/lifecycle/remaining-rows";
import { stockMarks, type StockMark } from "../../lib/stock/marks";
import { completedProposal } from "../../lib/stock/proposal";
import type { StockSession } from "../../lib/stock/session";
import type { Quote, StockItem } from "../../../shared/stock";
import {
  sentQuoteHeading,
  sentQuoteRanges,
  shownQuoteLines,
  type SentQuoteRange,
} from "../../lib/stock/sent-quotes";
import {
  observeOverflow,
  openingQuestionBody,
  ThreadHead,
  threadElapsed,
  threadStatus,
  type ObserveOverflow,
  type ThreadImage,
} from "../../components/stock/thread-parts";
import { AttachedImages, ImageStrip, QuestionImageStrip, useViewerScope } from "../images";
import {
  hasWideBlock,
  Markdown,
  MarkdownContent,
  useMarkdownDocument,
  rawLinkLines,
  type OpenImages,
} from "../Markdown";
import { quoteLineAttribute, type QuoteLines } from "../quote";
import {
  SelectionBar,
  stockCount,
  StockPromptSheet,
  StockSheet,
  ThreadSheet,
  usePhoneStock,
  type PhoneSelection,
  type PhoneStockServices,
  type SelectionTracker,
} from "../stock";
import {
  HighlightedText,
  notFoundMessage,
  ScreenMessage,
  Sheet,
  SheetButton,
  TopBar,
  type PhoneNotices,
} from "../parts";
import type { PhoneNavigation } from "../routes";
import { stockBand, threadBand, type ThreadBandView } from "../thread-band";
import { ConversationWorking, StatusRow, StatusSheet } from "../StatusRow";
import { UndoBar, UndoController } from "../undo-bar/UndoBar";
import type { UnsentStore } from "../unsent-store";

export type PhoneConversationServices = {
  store(this: void, id: string): ConversationStore;
  show(this: void, store: ConversationStore): () => void;
  actions: ConversationActions;
  api: Pick<ConversationApi, "upload" | "merge" | "prMerge" | "projectSettings" | "preview">;
  recap: Pick<RecapApi, "read">;
  progress?: ProgressApi;
  watchTimeline?: LifecycleFeed;
  unsent: UnsentStore;
  env: ConversationEnvironment;
  storage: TabStorage;
  visibility: { subscribe(this: void, listener: (visible: boolean) => void): () => void };
  pagehide: { subscribe(this: void, listener: () => void): () => void };
  connection: {
    snapshot(this: void): boolean;
    subscribe(this: void, listener: () => void): () => void;
  };
  windows: Pick<StatusLineSource, "subscribe" | "readWindows"> & {
    snapshot(this: void): Pick<StatusLineValues, "usage" | "now">;
  };
  motion: MotionPreference;
  flash: (text: string) => void;
  stock: PhoneStockServices;
  selection: PhoneSelection;
  lifecycle: Pick<LifecycleApi, "remaining" | "complete" | "withdraw">;
  observeOverflow?: ObserveOverflow;
  schedule?: { timeZone: () => string; api?: Pick<ScheduleApi, "taskForConversation"> };
};
type Opening = ReturnType<typeof openPosition> & { focusSeq?: number | null };
type Item = { kind: "event"; event: Event; asked?: string[] } | { kind: "tools"; events: Event[] };
type Prepared = { item: Item; lines: ConversationLine[]; indexes: (number | undefined)[] };
type EventPrepared = Prepared & { item: Extract<Item, { kind: "event" }> };
type Quoting = {
  marks: ReadonlyMap<number, StockMark>;
  expanded: ReadonlySet<string>;
  toggle: (key: string) => void;
};
type Reply = {
  attempt?: MessageAttempt;
  delivery: Promise<{ queued: boolean } | undefined>;
  agentRevision: number;
  retried: boolean;
  accepted?: {
    seq?: number;
    retractable?: boolean;
    responseDate?: number;
    responseReceivedAt: number;
  };
  targetSeq?: number;
};

const toolTypes = new Set(["tool_use", "tool_result", "diff", "permission_decision"]);
const messageMs = 3000;
const retractPending = "送った発言を取り消しています。入力欄は、取り消しの結果が出てから使えます";
const reason = (error: unknown) => (error instanceof Error ? error.message : "操作に失敗しました");
const allowedAnswerImageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const maxAnswerImageBytes = 5 * 1024 * 1024;
const maxAnswerImages = 20;
const firstInstructionHint =
  "指示を書いて送ると、AI が作業を始めます。入力欄の左の + で、画像とスキルを添えられます。";

class PhoneConversation {
  readonly undo: UndoController;
  private agentRevision = 0;
  readonly nonce: string;
  loaded = false;
  savedReadSeq = 0;
  message: string | null = null;
  unsent: string | null = null;
  imagesLost = false;
  uploading = 0;
  sending = false;
  sendingNow = false;
  retracting = false;
  resuming = false;
  private messageAttempt: MessageAttempt | null = null;
  private reply: Reply | null = null;
  private queueDelivery: Promise<{ queued: boolean }> | null = null;
  private readonly uploads = new Set<Promise<void>>();
  private seenSeq = 0;
  private localAnswers: { seq: number; answers: Answers } | null = null;
  private answerSaving: Promise<boolean> | null = null;
  private cancelAnswerSave: (() => void) | null = null;
  private answerUploads = new Map<string, { count: number; promises: Set<Promise<void>> }>();
  private cancelSave: (() => void) | null = null;
  private cancelMessage: (() => void) | null = null;
  private visible = true;
  private heldMessage: string | null = null;
  private scrolled = false;
  private following = false;
  private loadingOlder = false;
  private topCalled = false;
  private stopShow: (() => void) | null = null;
  private version = 0;
  private view = { store: 0, own: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly tracking: ReadTracking;
  readonly store: ConversationStore;
  readonly services: PhoneConversationServices;
  constructor(store: ConversationStore, services: PhoneConversationServices) {
    this.store = store;
    this.services = services;
    this.nonce = services.env.id();
    const { actions, env } = services;
    this.undo = new UndoController(
      {
        send: {
          stop: async () => {
            await actions.stop(store.id);
            void store.refresh().catch(() => {});
          },
          reply: () => this.reply?.delivery ?? this.queueDelivery ?? Promise.resolve(undefined),
        },
        undo: {
          resume: async () => {
            this.resuming = true;
            this.changed();
            try {
              await actions.resume(store.id);
            } finally {
              this.resuming = false;
              this.changed();
            }
            void store.refresh().catch(() => {});
          },
          retract: async () => {
            const reply = this.reply;
            if (!reply?.attempt) return;
            const { targetSeq } = reply;
            this.retracting = true;
            this.changed();
            try {
              while (this.uploads.size) await Promise.allSettled(this.uploads);
              this.cancelSave?.();
              if (!(await this.saveDraft())) throw new Error("書きかけを保存できませんでした");
              const { draft } = await actions.retract(store.id, reply.attempt.clientId, targetSeq);
              this.store.draft = new DraftSync(env.clientId, draft);
            } finally {
              this.retracting = false;
              this.changed();
            }
            this.store.emit();
            void store.refresh().catch(() => {});
          },
        },
      },
      (callback, ms) => env.schedule(callback, ms),
    );
    this.tracking = new ReadTracking(
      async (body, keepalive) => {
        await services.recap.read(store.id, body, keepalive);
        if (body.readSeq === undefined || body.readSeq <= this.savedReadSeq) return;
        this.savedReadSeq = body.readSeq;
        this.changed();
      },
      (callback, ms) => env.schedule(callback, ms),
    );
  }
  snapshot = () => {
    const store = this.store.snapshot().version;
    if (store !== this.view.store || this.version !== this.view.own)
      this.view = { store, own: this.version };
    return this.view;
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const stopStore = this.store.subscribe(() => {
      this.tracking.received(this.store.receivedThrough());
      this.dispatchUpdates();
      listener();
    });
    const stopDraftNotice = this.store.subscribeDraftNotice((notice) => {
      if (this.loaded) this.notify(notice);
    });
    const stopConnection = this.services.connection.subscribe(() => {
      if (this.services.connection.snapshot()) {
        this.services.stock.completion.agentChanged(this.store.id);
        this.saveUnsaved();
      }
    });
    const stopVisibility = this.services.visibility.subscribe((visible) => {
      this.tracking.visibility(visible);
      this.undo.visibility(visible);
      if (!visible) this.undo.dispatch({ type: "hidden" });
      this.visible = visible;
      const held = this.heldMessage;
      if (visible && held !== null) {
        this.heldMessage = null;
        this.notify(held);
      }
    });
    const stopPagehide = this.services.pagehide.subscribe(() => this.tracking.leave());
    if (this.loaded) this.tracking.open(this.store.receivedThrough());
    this.showWhenLoaded();
    return () => {
      this.listeners.delete(listener);
      stopStore();
      stopDraftNotice();
      this.stopShow?.();
      this.stopShow = null;
      stopConnection();
      stopVisibility();
      stopPagehide();
      this.flushAnswers();
      this.tracking.leave();
      forgetOpening(this.services.storage, this.store.id);
      this.undo.dispatch({ type: "navigate" });
    };
  };
  private showWhenLoaded(): void {
    if (this.stopShow || !this.loaded || this.listeners.size === 0) return;
    this.stopShow = this.services.show(this.store);
  }
  private changed(): void {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }
  async load(tail: boolean, throughSeq?: number): Promise<Opening> {
    this.services.stock.completion.agentChanged(this.store.id);
    this.services.windows.readWindows();
    await this.store.load(undefined, throughSeq);
    const conversation = this.store.state.data!.conversation;
    const opening = rememberOpening(
      this.services.storage,
      this.store.id,
      conversation.lastReadSeq,
      conversation.lastPosition,
    );
    this.savedReadSeq = conversation.lastReadSeq;
    this.restoreUnsent();
    this.restoreUnsentAnswers();
    this.loaded = true;
    this.showWhenLoaded();
    if (this.services.connection.snapshot()) this.saveUnsaved();
    this.tracking.open(this.store.receivedThrough());
    const current = this.store.state.data!;
    const position = openPosition(
      shownEvents(
        this.store.events,
        this.store.id,
        current.conversation.cwd,
        current.pendingPermission?.seq ?? null,
      ),
      opening.lastReadSeq,
      tail || conversation.runState === "working",
    );
    this.following = position.tail;
    return position;
  }
  private restoreUnsent(): void {
    const entry = this.services.unsent.get(this.store.id);
    if (!entry || (entry.text === "" && entry.reason === null)) return;
    const server = this.store.state.data?.draft;
    if (server && server.updatedAt > entry.editedAt) {
      this.services.unsent.keepText(this.store.id, { text: "", reason: null, images: false });
      return;
    }
    this.unsent = entry.reason?.endsWith(
      "が変更されました。送り先を確認して、もう一度送ってください。",
    )
      ? staleAgentMessage
      : entry.reason;
    const saved =
      this.unsent === staleAgentMessage &&
      server?.updatedAt === entry.editedAt &&
      server.text === entry.text;
    if (!saved) this.store.draft.edit({ text: entry.text, images: [] }, this.services.env.now());
    this.imagesLost = entry.images && (!saved || server.images.length === 0);
  }
  private restoreUnsentAnswers(): void {
    const unsent = this.services.unsent.get(this.store.id);
    const entry = unsent?.answers;
    if (!entry) return;
    const question = this.store.question;
    if (question?.seq !== entry.questionSeq) {
      this.services.unsent.keepAnswers(this.store.id, null);
      return;
    }
    const answers = publicAnswers(entry.answers, question.payload.secret);
    const hasAnswers = Object.keys(answers).length > 0;
    if (Object.keys(answers).length !== Object.keys(entry.answers).length)
      this.services.unsent.save(this.store.id, {
        ...unsent,
        answers: hasAnswers ? { ...entry, answers } : null,
      });
    if (!hasAnswers) return;
    const server = this.store.pendingAnswers();
    for (const index of question.payload.secret ?? []) {
      const answer = server[String(index)];
      if (answer) answers[String(index)] = answer;
    }
    this.localAnswers = { seq: entry.questionSeq, answers };
  }
  private saveUnsaved(): void {
    if (this.store.draft.dirty()) void this.saveDraft();
    if (this.localAnswers) void this.saveAnswers();
  }
  scrolledBy = (element: HTMLElement) => {
    this.following = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  };
  async topReached(element: HTMLElement): Promise<void> {
    if (element.scrollTop > 48) {
      this.topCalled = false;
      return;
    }
    if (this.topCalled || this.loadingOlder || this.store.isLoadingOlder || !this.store.hasOlder)
      return;
    this.topCalled = true;
    this.loadingOlder = true;
    try {
      await this.store.loadOlder();
      this.topCalled = false;
    } catch {
      this.notify("前の記録を読み込めませんでした。もう一度読み込んでください");
    } finally {
      this.loadingOlder = false;
    }
  }
  followTail = (element: HTMLElement | null) => {
    if (element && this.following) element.scrollTop = element.scrollHeight - element.clientHeight;
  };
  scrollOnce = (element: HTMLElement | null) => {
    if (!element || this.scrolled) return;
    this.scrolled = true;
    element.scrollIntoView?.({ block: "start" });
  };
  notify(text: string): void {
    if (!this.visible) {
      this.heldMessage = text;
      return;
    }
    this.cancelMessage?.();
    this.message = text;
    this.cancelMessage = this.services.env.schedule(() => {
      this.message = null;
      this.changed();
    }, messageMs);
    this.changed();
  }
  edit(text: string): void {
    if (this.retracting) return this.notify(retractPending);
    const draft = this.store.draft;
    draft.edit({ ...draft.content(), text }, this.services.env.now());
    this.messageAttempt = null;
    if (text === "" && draft.content().images.length === 0) {
      this.unsent = null;
      this.imagesLost = false;
    }
    this.store.emit();
    this.cancelSave?.();
    this.cancelSave = this.services.env.schedule(() => void this.saveDraft(), 500);
  }
  private addImage(id: string): void {
    const draft = this.store.draft;
    draft.edit(
      { ...draft.content(), images: [...draft.content().images, id] },
      this.services.env.now(),
    );
    this.messageAttempt = null;
    this.store.emit();
    void this.saveDraft();
  }
  removeImage(id: string): void {
    if (this.retracting) return this.notify(retractPending);
    const draft = this.store.draft;
    const content = {
      ...draft.content(),
      images: draft.content().images.filter((image) => image !== id),
    };
    draft.edit(content, this.services.env.now());
    this.messageAttempt = null;
    if (content.text === "" && content.images.length === 0) {
      this.unsent = null;
      this.imagesLost = false;
    }
    this.store.emit();
    this.cancelSave?.();
    void this.saveDraft();
  }
  async upload(files: File[]): Promise<void> {
    if (this.retracting) return this.notify(retractPending);
    const upload = this.uploadSelected(files);
    this.uploads.add(upload);
    try {
      await upload;
    } finally {
      this.uploads.delete(upload);
    }
  }
  private async uploadSelected(files: File[]): Promise<void> {
    this.uploading += files.length;
    this.changed();
    for (const file of files)
      try {
        const { image } = await this.services.api.upload(this.store.id, file);
        this.uploading -= 1;
        this.addImage(image.id);
      } catch (error) {
        this.uploading -= 1;
        this.notify(reason(error));
      }
  }
  async deleteQueue(itemId: string): Promise<void> {
    if (this.retracting) return this.notify(retractPending);
    await this.run(() => this.services.actions.deleteQueue(this.store.id, itemId));
  }
  private async saveDraft(): Promise<boolean> {
    this.cancelSave = null;
    const draft = this.store.draft;
    const { text, images, editedAt } = draft.request();
    const version = draft.version();
    const current = () => draft === this.store.draft && draft.version() === version;
    try {
      const saved = await this.store.saveDraft();
      if (saved && current()) {
        const restored =
          this.unsent === staleAgentMessage && draft.receipt()?.updatedAt === editedAt;
        this.services.unsent.keepText(
          this.store.id,
          this.unsent === null
            ? { text: "", reason: null, images: false }
            : {
                text,
                reason: this.unsent,
                images: (!restored && images.length > 0) || this.imagesLost,
              },
          editedAt,
        );
      }
      return true;
    } catch {
      if (current() && draft.request().editedAt === editedAt)
        this.services.unsent.keepText(
          this.store.id,
          { text, reason: this.unsent, images: images.length > 0 || this.imagesLost },
          this.unsent === staleAgentMessage ? editedAt : undefined,
        );
      return false;
    }
  }
  private dispatchUpdates(): void {
    for (const event of this.store.events) {
      if (event.seq <= this.seenSeq) continue;
      this.seenSeq = event.seq;
      if (event.type === "agent_changed" || event.type === "api_provider_changed") {
        if (this.localAnswers && this.localAnswers.seq < event.seq) {
          this.localAnswers = null;
          this.cancelAnswerSave?.();
          this.cancelAnswerSave = null;
        }
        const saved = this.services.unsent.get(this.store.id)?.answers;
        if (saved && saved.questionSeq < event.seq)
          this.services.unsent.keepAnswers(this.store.id, null);
      }
    }
    const revision = this.store.latestAgentRevision;
    if (revision > this.agentRevision) {
      this.agentRevision = revision;
      this.services.stock.completion.agentChanged(this.store.id);
    }
    this.updateReplyUndo();
  }
  private updateReplyUndo(received = false): void {
    const state = this.undo.snapshot().state;
    const reply = this.reply;
    if (state.kind !== "accepting" || state.operation !== "reply" || !reply?.attempt) return;
    const accepted = reply.accepted;
    if (!accepted && reply.retried) return;
    const status = this.store.retractionState({
      ...reply.attempt,
      agentRevision: reply.agentRevision,
      retried: reply.retried,
      acceptedSeq: accepted?.seq,
      responseDate: accepted?.responseDate,
      responseReceivedAt: accepted?.responseReceivedAt,
      beforeRecord:
        accepted?.retractable ??
        (accepted && (!reply.retried || accepted.seq !== undefined) ? true : undefined),
    });
    if (
      status.kind === "closed" ||
      (status.kind === "pending" && status.retractForMs === undefined && state.acknowledged)
    ) {
      this.undo.dispatch({ type: "update", firstRecord: true });
    } else if (status.kind === "open" && accepted) {
      const previous = reply.targetSeq;
      if (accepted.seq !== undefined || reply.retried) reply.targetSeq = status.seq;
      if (state.acknowledged && previous === reply.targetSeq) return;
      this.undo.dispatch({
        type: "response",
        operation: "reply",
        queued: false,
        remainingMs: status.retractForMs ?? (reply.retried ? messageRetractionWindowMs : undefined),
      });
    } else if (received || state.acknowledged) {
      reply.targetSeq = undefined;
      if (!reply.retried) return;
      this.undo.dispatch({
        type: "response",
        operation: "reply",
        queued: false,
        pendingRecord: true,
        remainingMs: status.retractForMs ?? messageRetractionWindowMs,
      });
    }
  }
  private undoableReply(retried: boolean): boolean {
    const data = this.store.state.data;
    return (
      data !== null &&
      (data.conversation.kind === "chat" || data.conversation.kind === "thread") &&
      (retried ||
        (!this.store.working() && data.queue.length === 0 && data.backgroundWait === null))
    );
  }
  async send(): Promise<void> {
    if (this.retracting) return this.notify(retractPending);
    const content = this.store.draft.content();
    if (!content.text.trim() && !content.images.length) return;
    await this.deliverReply(content).catch(() => {});
  }
  async sendQuoted(
    quote: Quote,
    body: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.retracting) {
      this.notify(retractPending);
      return { ok: false, error: retractPending };
    }
    const result = quoteReply(quote.text, body);
    if (!result.ok) {
      return {
        ok: false,
        error:
          result.reason === "quote_too_long"
            ? QUOTE_TOO_LONG_MESSAGE
            : result.reason === "reply_too_long"
              ? REPLY_TOO_LONG_MESSAGE
              : NO_QUOTE_MESSAGE,
      };
    }
    const content = { text: result.text, images: this.store.draft.content().images };
    try {
      await this.deliverReply(content);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: reason(error) };
    }
  }
  private deliverReply(content: ReturnType<ConversationStore["draft"]["content"]>) {
    this.queueDelivery = null;
    const reply: Reply = {
      delivery: Promise.resolve(undefined),
      agentRevision: this.store.expectedAgentRevision ?? 0,
      retried: this.messageAttempt !== null,
    };
    reply.delivery = this.deliver(content, reply);
    this.reply = reply;
    this.undo.dispatch({
      type: "request",
      operation: "reply",
      undoable: this.undoableReply(reply.retried),
      awaitReceipt: reply.retried,
    });
    this.updateReplyUndo();
    return reply.delivery;
  }
  async sendQueueNow(): Promise<void> {
    const delivery = this.deliverQueue();
    this.reply = null;
    this.queueDelivery = delivery;
    this.undo.dispatch({ type: "request", operation: "reply", undoable: false });
    await delivery.catch(() => {});
  }
  private async deliverQueue(): Promise<{ queued: boolean }> {
    this.sendingNow = true;
    this.changed();
    try {
      const { result } = await this.services.actions.send(
        this.store.id,
        { text: "", images: [] },
        {
          interrupt: true,
          clientMessageId: this.services.env.id(),
          expectedAgentRevision: this.store.expectedAgentRevision,
        },
      );
      void this.store.refresh().catch(() => {});
      return { queued: result === "queued" };
    } catch (error) {
      await this.store.syncAgentOnConflict(error);
      throw error;
    } finally {
      this.sendingNow = false;
      this.changed();
    }
  }
  private async deliver(
    content: ReturnType<ConversationStore["draft"]["content"]>,
    reply: Reply,
  ): Promise<{ queued: boolean } | undefined> {
    this.cancelSave?.();
    this.cancelSave = null;
    this.sending = true;
    this.following = true;
    this.changed();
    const draft = this.store.draft;
    const version = draft.version();
    try {
      if (!this.services.connection.snapshot()) throw new Error("サーバーにつながりません");
      this.messageAttempt ??= this.store.startMessageAttempt();
      const attempt = this.messageAttempt;
      reply.attempt = attempt;
      const result = await this.services.actions.send(this.store.id, content, {
        interrupt: false,
        clientMessageId: attempt.clientId,
        expectedAgentRevision: this.store.expectedAgentRevision,
      });
      if (this.reply === reply && result.result === "delivered") {
        reply.accepted = {
          seq: result.deliveredSeq,
          retractable: result.retractable,
          responseDate: result.responseDate,
          responseReceivedAt: this.store.retractionTime(),
        };
        this.updateReplyUndo(true);
      }
      if (this.messageAttempt === attempt) this.messageAttempt = null;
      this.unsent = null;
      this.imagesLost = false;
      if (this.store.draft === draft && draft.version() === version) {
        this.store.draft = new DraftSync(this.services.env.clientId, null);
        this.services.unsent.keepText(this.store.id, { text: "", reason: null, images: false });
      } else {
        if (this.store.draft === draft && draft.content().text === content.text)
          draft.edit(
            {
              text: "",
              images: draft.content().images.filter((id) => !content.images.includes(id)),
            },
            this.services.env.now(),
          );
        await this.saveDraft();
      }
      void this.store.refresh().catch(() => {});
      if (this.reply !== reply) return;
      if (result.result === "queued") return { queued: true };
    } catch (error) {
      const agentConflict = await this.store.syncAgentOnConflict(error);
      this.unsent = reason(error);
      const current = this.store.draft.request();
      this.services.unsent.keepText(
        this.store.id,
        {
          text: current.text,
          reason: this.unsent,
          images: current.images.length > 0 || this.imagesLost,
        },
        agentConflict ? current.editedAt : undefined,
      );
      if (agentConflict) void this.saveDraft();
      throw error;
    } finally {
      this.sending = false;
      this.changed();
      this.store.emit();
    }
  }
  async run(operation: () => Promise<unknown>): Promise<void> {
    try {
      await operation();
      await this.store.refresh();
    } catch (error) {
      this.notify(reason(error));
    }
  }
  answers(question: QuestionEvent): Answers {
    return this.localAnswers?.seq === question.seq
      ? this.localAnswers.answers
      : this.store.pendingAnswers();
  }
  private changeAnswers(question: QuestionEvent, change: (answers: Answers) => Answers): void {
    this.localAnswers = { seq: question.seq, answers: change(this.answers(question)) };
    this.changed();
  }
  choose(question: QuestionEvent, index: number, label: string, multi: boolean): void {
    if (this.sending || this.retracting) return;
    if (sendsOnConfirm(question.payload)) {
      this.cancelAnswerSave?.();
      this.cancelAnswerSave = null;
      this.changeAnswers(question, (answers) => {
        const answer = answers[index] ?? { choices: [], text: null };
        return { ...answers, [index]: { ...answer, choices: [label] } };
      });
      void this.sendConfirmed(question, index, label);
      return;
    }
    this.changeAnswers(question, (answers) => toggle(answers, index, label, multi));
    void this.saveAnswers();
  }
  confirmAnswer(question: QuestionEvent, index: number): void {
    if (this.sending || this.retracting) return;
    this.cancelAnswerSave?.();
    this.cancelAnswerSave = null;
    void this.sendConfirmed(question, index);
  }
  private async sendConfirmed(
    question: QuestionEvent,
    index: number,
    choice?: string,
  ): Promise<void> {
    this.sending = true;
    this.changed();
    try {
      await this.waitAnswerUploads(question);
      if (this.store.question?.seq !== question.seq) return;
      const current = this.answers(question);
      const answer = current[index] ?? { choices: [], text: null };
      if (choice === undefined) {
        const text = answer.text ?? "";
        const images = answer.images ?? [];
        if (!text.trim() && images.length === 0) {
          this.notify(
            question.payload.source === "ask_developer"
              ? "回答を書くか、画像を貼ってください"
              : "内容が空です。書いてから送ってください",
          );
          return;
        }
      } else if (!(answer.choices.length === 1 && answer.choices[0] === choice)) {
        this.changeAnswers(question, () => ({
          ...current,
          [index]: { ...answer, choices: [choice] },
        }));
      }
      if (!(await this.saveAnswers())) return;
      const saved = this.answers(question);
      await this.services.actions.sendAnswers(this.store.id, question.seq, saved);
      this.localAnswers = null;
      await this.store.refresh();
    } catch (error) {
      if (error instanceof ConversationApiError && error.code === answersChanged.code)
        await this.store.refresh().catch(() => {});
      this.notify(reason(error));
    } finally {
      this.sending = false;
      this.changed();
    }
  }
  writeAnswer(question: QuestionEvent, index: number, text: string): void {
    this.changeAnswers(question, (answers) => withText(answers, index, text));
    this.cancelAnswerSave?.();
    this.cancelAnswerSave = this.services.env.schedule(() => {
      this.cancelAnswerSave = null;
      void this.saveAnswers();
    }, 500);
  }
  answerUploading(question: QuestionEvent, index: number): number {
    return this.answerUploads.get(`${question.seq}:${index}`)?.count ?? 0;
  }
  async uploadAnswerImages(question: QuestionEvent, index: number, files: File[]): Promise<void> {
    if (question.payload.source !== "ask_developer" || files.length === 0) return;
    const key = `${question.seq}:${index}`;
    const entry = this.answerUploads.get(key) ?? { count: 0, promises: new Set() };
    this.answerUploads.set(key, entry);
    const task = this.uploadAnswerFiles(question, index, files, entry);
    entry.promises.add(task);
    this.changed();
    try {
      await task;
    } finally {
      entry.promises.delete(task);
      if (entry.count === 0 && entry.promises.size === 0) this.answerUploads.delete(key);
      this.changed();
    }
  }
  private async uploadAnswerFiles(
    question: QuestionEvent,
    index: number,
    files: File[],
    entry: { count: number; promises: Set<Promise<void>> },
  ): Promise<void> {
    const valid: File[] = [];
    for (const file of files) {
      if (!allowedAnswerImageTypes.includes(file.type) || file.size > maxAnswerImageBytes) {
        this.notify("画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです");
        continue;
      }
      if (
        (this.answers(question)[index]?.images?.length ?? 0) + entry.count + valid.length >=
        maxAnswerImages
      ) {
        this.notify("画像は 1 問に 20 枚までです");
        break;
      }
      valid.push(file);
    }
    if (!valid.length) return;
    entry.count += valid.length;
    this.changed();
    for (const file of valid) {
      try {
        const { image } = await this.services.api.upload(this.store.id, file);
        entry.count -= 1;
        this.changeAnswers(question, (answers) => {
          const answer = answers[index] ?? { choices: [], text: null };
          return {
            ...answers,
            [index]: {
              choices: answer.choices,
              text: answer.text,
              images: [...(answer.images ?? []), image.id],
            },
          };
        });
        void this.saveAnswers();
      } catch (error) {
        entry.count -= 1;
        this.notify(reason(error));
      }
      this.changed();
    }
  }
  removeAnswerImage(question: QuestionEvent, index: number, imageId: string): void {
    const current = this.answers(question)[index];
    if (!current?.images?.includes(imageId)) return;
    this.changeAnswers(question, (answers) => {
      const answer = answers[index];
      if (!answer?.images?.includes(imageId)) return answers;
      const images = answer.images.filter((id) => id !== imageId);
      const { images: _, ...rest } = answer;
      return { ...answers, [index]: images.length ? { ...rest, images } : rest };
    });
    void this.saveAnswers();
  }
  private async waitAnswerUploads(question: QuestionEvent): Promise<void> {
    for (;;) {
      const pending = [...this.answerUploads.entries()]
        .filter(([key]) => key.startsWith(`${question.seq}:`))
        .flatMap(([, entry]) => [...entry.promises]);
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  }
  private flushAnswers(): void {
    if (!this.cancelAnswerSave) return;
    this.cancelAnswerSave();
    this.cancelAnswerSave = null;
    void this.saveAnswers();
  }
  private saveAnswers(): Promise<boolean> {
    this.answerSaving ??= this.saveLocalAnswers().finally(() => {
      this.answerSaving = null;
    });
    return this.answerSaving;
  }
  private async saveLocalAnswers(): Promise<boolean> {
    for (;;) {
      const sent = this.localAnswers;
      if (!sent) return true;
      if (this.store.question?.seq !== sent.seq) {
        this.localAnswers = null;
        return true;
      }
      try {
        const pendingAnswers = await this.services.actions.saveAnswers(
          this.store.id,
          sent.seq,
          sent.answers,
        );
        this.services.unsent.keepAnswers(this.store.id, null);
        const data = this.store.state.data;
        if (data && this.store.question?.seq === sent.seq)
          this.store.state.data = { ...data, pendingAnswers };
        if (this.localAnswers === sent) {
          this.localAnswers = null;
          return true;
        }
      } catch (error) {
        const latest = this.localAnswers ?? sent;
        const question = this.store.question;
        const answers =
          question?.seq === latest.seq
            ? publicAnswers(latest.answers, question.payload.secret)
            : {};
        this.services.unsent.keepAnswers(
          this.store.id,
          Object.keys(answers).length ? { questionSeq: latest.seq, answers } : null,
        );
        this.notify(reason(error));
        return false;
      }
    }
  }
  async cancelQuestion(): Promise<void> {
    await this.run(() => this.services.actions.cancelQuestion(this.store.id));
  }
  async sendAnswers(question: QuestionEvent): Promise<void> {
    if (this.sending || this.retracting) return;
    this.cancelAnswerSave?.();
    this.cancelAnswerSave = null;
    this.sending = true;
    this.changed();
    try {
      await this.waitAnswerUploads(question);
      if (!(await this.saveAnswers())) return;
      const answers = this.answers(question);
      const count = answeredCount(answers);
      if (count === 0) {
        this.notify("回答がまだありません。選択肢を選ぶか、回答を書いてください");
        return;
      }
      await this.services.actions.sendAnswers(
        this.store.id,
        question.seq,
        count < question.payload.questions.length ? answers : undefined,
      );
      await this.store.refresh();
    } catch (error) {
      this.notify(reason(error));
    } finally {
      this.sending = false;
      this.changed();
    }
  }
}

function withText(answers: Answers, index: number, text: string): Answers {
  const answer = answers[index];
  return {
    ...answers,
    [index]: { ...answer, choices: answer?.choices ?? [], text },
  };
}

function answeredCount(answers: Answers): number {
  return Object.values(answers).filter(
    (answer) => answer.choices.length || answer.text?.trim() || (answer.images?.length ?? 0) > 0,
  ).length;
}

function toggle(answers: Answers, index: number, label: string, multi: boolean): Answers {
  const answer = answers[index] ?? { choices: [], text: null };
  const choices = answer.choices.includes(label)
    ? answer.choices.filter((choice) => choice !== label)
    : multi
      ? [...answer.choices, label]
      : [label];
  return { ...answers, [index]: { ...answer, choices } };
}

function QuestionBlock({
  question,
  state,
  answers,
  conversation,
  conversationId: conversationIdProp,
  terms,
  onOpenImages,
}: {
  question: QuestionEvent;
  state: "pending" | "answered" | "retired";
  answers: Answers;
  conversation?: PhoneConversation | null;
  conversationId?: string;
  terms?: readonly string[];
  onOpenImages: OpenImages;
}) {
  const pending = state === "pending";
  const [openFree, setOpenFree] = useState<Record<number, boolean>>({});
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(new Set());
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const count = answeredCount(answers);
  const total = question.payload.questions.length;
  const imageAllowed = question.payload.source === "ask_developer";
  const confirmSend = sendsOnConfirm(question.payload);
  const busy = (conversation?.sending ?? false) || (conversation?.retracting ?? false);
  const conversationId = conversation?.store.id ?? conversationIdProp ?? "";
  const base = conversationId ? { conversation: conversationId } : null;
  const questionImagesFor = (
    locations: readonly string[] | undefined,
    alt: (index: number, count: number) => string,
    description?: string,
  ): ViewerImage[] => {
    const urls = (locations ?? []).flatMap((location) => {
      const url = imageUrl(location, base);
      return url === null ? [] : [url];
    });
    return urls.map((url, imageIndex) => ({
      url,
      alt: alt(imageIndex + 1, urls.length),
      ...(description === undefined ? {} : { description }),
    }));
  };
  const openImages = (images: readonly ViewerImage[], clicked: ViewerImage) => {
    const shown = images.filter(({ url }) => !failedImages.has(url) && !isExternalVideoUrl(url));
    const index = shown.indexOf(clicked);
    if (index >= 0) onOpenImages(shown, index);
  };
  const failImage = (url: string) => {
    setFailedImages((current) => new Set(current).add(url));
  };
  return (
    <div id={`event-${question.seq}`} className="flex flex-col px-4 py-2">
      <div>
        {state === "answered" ? <p className="py-2 text-xs font-bold text-done">回答済み</p> : null}
        {question.payload.questions.map((item, index) => {
          const hasOptions = item.options.length > 0;
          const answer = answers[index];
          const text = answer?.text ?? "";
          const images = pending && imageAllowed ? (answer?.images ?? []) : [];
          const viewerImages = conversation
            ? images.map((id, imageIndex) => ({
                url: conversationImageUrl(conversation.store.id, id),
                alt: `画像 ${imageIndex + 1} / ${images.length}`,
              }))
            : [];
          const itemImages = questionImagesFor(
            item.images,
            (imageIndex, imageCount) => `質問の画像 ${imageIndex} / ${imageCount}`,
          );
          const optionImageGroups = item.options.map((option, choice) =>
            questionImagesFor(
              option.images,
              (imageIndex, imageCount) =>
                `案 ${optionSymbol(choice)} の画像 ${imageIndex} / ${imageCount}`,
              option.description.trim() === "" ? undefined : option.description,
            ),
          );
          const allOptionImages = optionImageGroups.flat();
          const showInput =
            pending &&
            (hasOptions ? openFree[index] === true || text !== "" || images.length > 0 : true);
          return (
            <div key={index} role="group" aria-label={`Q${index + 1}`} className="min-w-0 py-2">
              <p className="relative break-words pl-[10px] font-bold">
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-0 font-normal text-muted select-none"
                >
                  •
                </span>
                Q{index + 1}. <HighlightedText text={item.question} terms={terms ?? []} />
              </p>
              {itemImages.length ? (
                <div className="mt-1">
                  <QuestionImageStrip
                    images={itemImages}
                    onOpen={(imageIndex) => openImages(itemImages, itemImages[imageIndex]!)}
                    onFailed={failImage}
                  />
                </div>
              ) : null}
              <div className="mt-1 divide-y divide-line">
                {item.options.map((option, choice) => {
                  const selected = answer?.choices.includes(option.label) ?? false;
                  const optionImages = optionImageGroups[choice]!;
                  return (
                    <div key={option.label} className={selected ? "bg-sel" : ""}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        disabled={!pending || busy}
                        className="flex min-h-[44px] w-full items-start gap-2 px-0 py-2 text-left text-[15px] disabled:text-muted"
                        onClick={() =>
                          conversation?.choose(question, index, option.label, item.multi_select)
                        }
                      >
                        <span className="min-w-0 flex-1 break-words">
                          <span
                            className={`block break-words font-medium ${selected ? "text-accent" : ""}`}
                          >
                            {selected ? "✓ " : ""}
                            <HighlightedText
                              text={optionDisplayName(option, choice)}
                              terms={terms ?? []}
                            />
                          </span>
                          {option.description ? (
                            <span className="block break-words text-[12px] text-muted">
                              <HighlightedText text={option.description} terms={terms ?? []} />
                            </span>
                          ) : null}
                        </span>
                      </button>
                      {optionImages.length ? (
                        <div className="pb-2">
                          <QuestionImageStrip
                            images={optionImages}
                            onOpen={(imageIndex) =>
                              openImages(allOptionImages, optionImages[imageIndex]!)
                            }
                            onFailed={failImage}
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {pending ? (
                  <button
                    type="button"
                    className="flex min-h-[44px] w-full items-start gap-2 px-0 py-2 text-left text-[15px]"
                    onClick={() => setOpenFree((current) => ({ ...current, [index]: true }))}
                  >
                    <span className="min-w-0 flex-1 break-words">
                      <span className="block font-medium">
                        {hasOptions ? "選択肢にない (自由に書く)" : "回答を書く"}
                      </span>
                      <span className="block break-words text-[12px] text-muted">
                        {writtenAnswerText(answer?.text) ||
                          (hasOptions ? "選ぶと入力欄が開く" : "入力欄が開く")}
                      </span>
                    </span>
                  </button>
                ) : null}
                {showInput ? (
                  <>
                    <textarea
                      data-1p-ignore=""
                      aria-label={
                        hasOptions ? `Q${index + 1} に自由に答える` : `Q${index + 1} への回答`
                      }
                      placeholder={hasOptions ? "選択肢にない場合はここに書く" : "回答を書く"}
                      rows={2}
                      defaultValue={text}
                      className="w-full rounded-lg border border-line bg-ground px-3 py-2 text-[16px] leading-6"
                      onChange={(event) =>
                        conversation?.writeAnswer(question, index, event.target.value)
                      }
                    />
                    {imageAllowed ? (
                      <div className="mt-2 flex items-start gap-2">
                        <button
                          type="button"
                          aria-label="画像を足す"
                          disabled={!pending || busy}
                          className="button-content h-11 min-w-11 shrink-0 text-accent disabled:opacity-50"
                          onClick={() => inputRefs.current[index]?.click()}
                        >
                          <span aria-hidden="true" className="button-icon button-icon-add" />
                        </button>
                        <input
                          ref={(element) => {
                            inputRefs.current[index] = element;
                          }}
                          type="file"
                          accept="image/png,image/jpeg,image/gif,image/webp"
                          multiple
                          aria-label={`Q${index + 1} の回答の画像`}
                          className="sr-only"
                          disabled={!pending || busy}
                          onChange={(event) => {
                            const files = [...(event.target.files ?? [])];
                            event.target.value = "";
                            if (conversation && files.length)
                              void conversation.uploadAnswerImages(question, index, files);
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <AttachedImages
                            images={viewerImages}
                            uploading={conversation?.answerUploading(question, index) ?? 0}
                            disabled={!pending || busy}
                            onOpen={(imageIndex) => onOpenImages(viewerImages, imageIndex)}
                            onRemove={(imageIndex) => {
                              const imageId = images[imageIndex];
                              if (conversation && imageId)
                                conversation.removeAnswerImage(question, index, imageId);
                            }}
                          />
                        </div>
                      </div>
                    ) : null}
                    {confirmSend ? (
                      <button
                        type="button"
                        disabled={busy}
                        className="min-h-[44px] w-full px-0 py-2 text-left text-[15px] font-bold text-accent disabled:text-muted"
                        onClick={() => conversation?.confirmAnswer(question, index)}
                      >
                        確定
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
              {!pending && text ? (
                <p className="mt-1 break-words text-[14px]">
                  → あなたの回答: <HighlightedText text={text} terms={terms ?? []} />
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      {pending ? (
        <>
          {!confirmSend ? (
            <>
              <button
                type="button"
                disabled={busy}
                className="min-h-[44px] w-full px-0 py-2 text-left text-[15px] font-bold text-accent disabled:text-muted"
                onClick={() => {
                  if (conversation) void conversation.sendAnswers(question);
                }}
              >
                回答をまとめて送る ({count} / {total} 件)
              </button>
              {count > 0 && count < total ? (
                <p className="py-1 text-[12px] text-wait">
                  答えていない質問が {total - count} 件あります。このまま送ることもできます。
                </p>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            className="min-h-[44px] w-full px-0 py-2 text-left text-[15px] text-wait"
            onClick={() => {
              if (conversation) void conversation.cancelQuestion();
            }}
          >
            質問をキャンセル
          </button>
        </>
      ) : null}
    </div>
  );
}

function Separator({
  text,
  children,
  eventType,
}: {
  text: string;
  children?: ReactNode;
  eventType?: Event["type"];
}) {
  return (
    <div
      data-event-type={eventType}
      className="flex flex-col items-center gap-1 px-4 py-2 text-center text-xs text-muted"
    >
      <span>{text}</span>
      {children}
    </div>
  );
}

const LONG_PRESS_HINT = "文字を長押しで選ぶと質問・指示を書けます";
const THREAD_LONG_PRESS_HINT = "文字を長押しで選ぶと引用できます";

function AiBullet({ children }: { children: ReactNode }) {
  return (
    <div className="relative pl-[10px] text-[15px] leading-relaxed">
      <span aria-hidden="true" className="absolute left-0 top-0 text-muted select-none">
        •
      </span>
      {children}
    </div>
  );
}

function Tag({ label }: { label: string }) {
  return <p className="text-xs text-muted select-none">{label}</p>;
}

const itemKey = (item: Item) =>
  item.kind === "tools" ? `tools:${item.events[0].seq}` : `event:${item.event.seq}`;
const diffKey = (event: Event) => `diff:${event.seq}`;

function diffEventLines(
  event: Extract<Event, { type: "diff" }>,
  id: string,
  cwd: string,
  open: boolean,
) {
  const lines = eventLines(event, id, cwd, true);
  if (lines.length <= 25) return lines;
  return open
    ? [...lines, { kind: "menu" as const, text: "畳む" }]
    : [...lines.slice(0, 10), { kind: "menu" as const, text: `残り ${lines.length - 10} 行` }];
}

const groupedEventLines = (event: Event, id: string, cwd: string, expanded: ReadonlySet<string>) =>
  event.type === "diff"
    ? diffEventLines(event, id, cwd, expanded.has(diffKey(event)))
    : eventLines(event, id, cwd);

function itemLines(item: Item, id: string, cwd: string, expanded: ReadonlySet<string>) {
  if (item.kind === "tools")
    return expanded.has(itemKey(item))
      ? item.events.flatMap((event) => groupedEventLines(event, id, cwd, expanded))
      : [];
  const { event } = item;
  if (item.asked) return askedLines(event.seq, item.asked);
  if (event.type === "assistant_text") return eventLines(event, id, cwd);
  if (event.type !== "diff") return [];
  return groupedEventLines(event, id, cwd, expanded);
}

const quotableKinds = new Set(["text", "tool", "add", "del", "code"]);
const quotable = (line: ConversationLine) =>
  line.seq !== undefined &&
  line.seqLine !== undefined &&
  line.noQuote !== true &&
  quotableKinds.has(line.kind);

function QuotedLine({
  line,
  index,
  mark,
  number,
}: {
  line: ConversationLine;
  index: number | undefined;
  mark: string | undefined;
  number: boolean;
}) {
  const split = number ? line.text.indexOf(" ") + 1 : 0;
  const rest = line.text.slice(split);
  const strong = line.kind === "add" ? "bg-add-strong" : line.kind === "del" ? "bg-del-strong" : "";
  const ranges = (line.diffRanges ?? [])
    .map((range) => {
      const from = Math.max(0, Math.min(rest.length, range.from - split));
      const to = Math.max(0, Math.min(rest.length, range.to - split));
      return { from, to };
    })
    .filter((range) => range.to > range.from);
  const segments: ReactNode[] = [];
  if (ranges.length === 0) {
    segments.push(
      <span key="plain" data-col={split}>
        {rest}
      </span>,
    );
  } else {
    const push = (from: number, to: number, strongPart: boolean) => {
      if (to <= from) return;
      segments.push(
        <span
          key={`${strongPart ? "strong" : "plain"}:${split + from}`}
          data-col={split + from}
          className={strongPart ? strong : undefined}
        >
          {rest.slice(from, to)}
        </span>,
      );
    };
    let at = 0;
    for (const range of ranges) {
      const from = Math.max(at, range.from);
      const to = Math.max(from, range.to);
      if (from > at) push(at, from, false);
      if (to > from) push(from, to, true);
      at = to;
    }
    if (at < rest.length) push(at, rest.length, false);
  }
  return (
    <div className="relative" {...(index === undefined ? {} : { [quoteLineAttribute]: index })}>
      {mark ? (
        <span aria-hidden="true" className="absolute -left-3 text-accent select-none">
          {mark}
        </span>
      ) : null}
      {split > 0 ? (
        <span data-col={0} data-col-end={split} className="select-none text-muted">
          {line.text.slice(0, split)}
        </span>
      ) : null}
      {segments}
    </div>
  );
}

function toolImages(events: readonly Event[], id: string) {
  const results = events.flatMap((event) => (event.type === "tool_result" ? [event.payload] : []));
  const saved = results.flatMap((result) => result.images ?? []);
  return {
    images: saved.map((image, index) => ({
      url: conversationImageUrl(id, image.id),
      alt: `画像 ${index + 1} / ${saved.length}`,
    })),
    omitted: results.reduce((sum, result) => sum + (result.omitted_images ?? 0), 0),
  };
}

type Arrival = { seq: number; scroll: (element: HTMLElement | null) => void };

function ToolGroup({
  prepared: { item, lines, indexes },
  quoting,
  id,
  cwd,
  arrival,
  onOpenImages,
}: {
  prepared: Prepared;
  quoting: Quoting;
  id: string;
  cwd: string;
  arrival: Arrival | null;
  onOpenImages: OpenImages;
}) {
  const open = quoting.expanded.has(itemKey(item));
  const segments = useMemo(
    () =>
      item.kind === "tools" && open
        ? item.events.reduce<{ event: Event; from: number; to: number }[]>((all, event) => {
            const from = all.at(-1)?.to ?? 0;
            const to = from + groupedEventLines(event, id, cwd, quoting.expanded).length;
            return [...all, { event, from, to }];
          }, [])
        : [],
    [open, item, id, cwd, quoting.expanded],
  );
  if (item.kind !== "tools") return null;
  const uses = item.events.filter((event) => event.type === "tool_use");
  const diffs = item.events.filter((event) => event.type === "diff");
  const first = uses[0] ? (eventLines(uses[0], id, cwd)[0]?.text ?? "") : "";
  const label = uses.length
    ? `${first || "● ツールの結果"}${uses.length > 1 ? ` ほか ${uses.length - 1} 件` : ""}`
    : diffs.length
      ? `● 差分 ${diffs[0].payload.path}`
      : "● ツールの結果";
  const { images, omitted } = toolImages(item.events, id);
  const toolLines = (from: number, to: number) =>
    lines
      .slice(from, to)
      .map((line, offset) => (
        <QuotedLine
          key={from + offset}
          line={line}
          index={indexes[from + offset]}
          mark={quoteMark(quoting, indexes[from + offset])}
          number={false}
        />
      ));
  return (
    <div className="px-4 py-1">
      <button
        type="button"
        aria-expanded={open}
        className="min-h-11 w-full flex items-center justify-between gap-2 text-left font-mono text-[13px] text-muted select-none"
        onClick={() => quoting.toggle(itemKey(item))}
      >
        <span className="min-w-0 truncate">{label}</span>
        {images.length ? <span className="shrink-0">画像 {images.length} 件</span> : null}
      </button>
      {open ? (
        <div>
          {segments.map(({ event, from, to }) => {
            const arriving = arrival?.seq === event.seq;
            return (
              <div
                key={event.seq}
                ref={arriving ? arrival.scroll : undefined}
                className={arriving ? "quote-arrival" : undefined}
              >
                {event.type === "diff" ? (
                  <DiffBlock
                    event={event}
                    lines={lines.slice(from, to)}
                    indexes={indexes.slice(from, to)}
                    quoting={quoting}
                  />
                ) : (
                  <div className="overflow-x-auto font-mono text-xs whitespace-pre text-muted">
                    {toolLines(from, to)}
                  </div>
                )}
              </div>
            );
          })}
          {images.length || omitted ? (
            <div className="pl-[2ch] font-mono text-xs">
              {images.length ? (
                <div className="font-sans text-[16px] leading-normal">
                  <ImageStrip
                    images={images}
                    numbered
                    onOpen={(index) => onOpenImages(images, index)}
                  />
                </div>
              ) : null}
              {omitted ? (
                <p className="font-sans text-[13px] leading-normal text-muted select-none">
                  画像 {omitted} 件は保存できなかったため表示できません
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const quoteMark = (quoting: Quoting, index: number | undefined) =>
  index === undefined ? undefined : quoting.marks.get(index)?.symbol;

function DiffBlock({
  event,
  lines,
  indexes,
  quoting,
}: {
  event: Extract<Event, { type: "diff" }>;
  lines: ConversationLine[];
  indexes: (number | undefined)[];
  quoting: Quoting;
}) {
  const tone = { add: "bg-add", del: "bg-del" } as Record<string, string>;
  const key = diffKey(event);
  return (
    <div className="py-1">
      <p className="truncate font-mono text-xs font-bold select-none">{event.payload.path}</p>
      <div className="overflow-x-auto font-mono text-xs whitespace-pre">
        <div className="w-max min-w-full">
          {lines.map((line, index) =>
            line.kind === "menu" ? (
              <button
                key={index}
                type="button"
                className="min-h-11 font-sans text-[13px] text-accent select-none"
                onClick={() => quoting.toggle(key)}
              >
                {line.text}
              </button>
            ) : (
              <div key={index} className={tone[line.kind] ?? ""}>
                <QuotedLine
                  line={line}
                  index={indexes[index]}
                  mark={quoteMark(quoting, indexes[index])}
                  number
                />
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

function askedQuestions(events: readonly Event[]) {
  const uses = new Map<string, Extract<Event, { type: "tool_use" }>>();
  const asked = new Map<number, string[]>();
  const hidden = new Set<number>();
  for (const event of events)
    if (event.type === "tool_use") uses.set(event.payload.tool_use_id, event);
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const use = uses.get(event.payload.tool_use_id);
    if (!use) continue;
    const display = questionCallDisplay(use.payload, event.payload);
    if (!display) continue;
    if (display.format === "new") {
      hidden.add(use.seq);
      hidden.add(event.seq);
    } else {
      asked.set(use.seq, display.texts);
      hidden.add(event.seq);
    }
  }
  return { asked, hidden };
}

function shownEvents(
  events: readonly Event[],
  id: string,
  cwd: string,
  pendingPermissionSeq: number | null,
): Event[] {
  const owners = recordOwners(events);
  const { hidden } = askedQuestions(events);
  const retired = retiredPermissionRequests(events);
  return events.filter(
    (event) =>
      !isSubagentRecord(event, owners.get(event.seq) ?? null) &&
      !hidden.has(event.seq) &&
      (event.type === "question" ||
        event.type === "diff" ||
        (event.type === "permission_request" &&
          (event.seq === pendingPermissionSeq || retired.has(event.seq))) ||
        eventLines(event, id, cwd).length > 0),
  );
}

function eventItems(
  events: readonly Event[],
  id: string,
  cwd: string,
  pendingPermissionSeq: number | null,
  unreadSeq: number | null,
  keepSeqs: ReadonlySet<number>,
): Item[] {
  const owners = recordOwners(events);
  const { asked, hidden } = askedQuestions(events);
  const visible = new Set(
    shownEvents(events, id, cwd, pendingPermissionSeq).map((event) => event.seq),
  );
  const items: Item[] = [];
  for (const event of events) {
    if (!visible.has(event.seq) && !keepSeqs.has(event.seq)) continue;
    if (isSubagentRecord(event, owners.get(event.seq) ?? null) || hidden.has(event.seq)) continue;
    const last = items.at(-1);
    const texts = asked.get(event.seq);
    if (texts) items.push({ kind: "event", event, asked: texts });
    else if (toolTypes.has(event.type)) {
      if (last?.kind === "tools" && event.seq !== unreadSeq) last.events.push(event);
      else items.push({ kind: "tools", events: [event] });
    } else items.push({ kind: "event", event });
  }
  return items;
}

function EventView({
  initialFolds,
  prepared,
  quoting,
  conversation,
  answered,
  retiredPermissions,
  firstUnread,
  hint,
  onOpenImages,
  sent,
  openQuote,
}: {
  initialFolds?: FoldStates;
  prepared: EventPrepared;
  quoting: Quoting;
  conversation: PhoneConversation;
  answered: Map<string, Answers>;
  retiredPermissions: ReadonlySet<number>;
  firstUnread: boolean;
  hint: string;
  onOpenImages: OpenImages;
  sent: readonly StockItem[];
  openQuote: (item: StockItem, seq: number) => void;
}) {
  const event = prepared.item.event;
  const store = conversation.store;
  const { id } = store;
  const cwd = store.state.data?.conversation.cwd ?? "";
  const bodyIndex = (line: number) => prepared.indexes[line];
  if (prepared.item.asked)
    return (
      <AskedQuestions
        prepared={prepared}
        id={id}
        texts={prepared.item.asked}
        quoting={quoting}
        firstUnread={firstUnread}
        hint={hint}
        onOpenImages={onOpenImages}
      />
    );
  if (event.type === "assistant_text")
    return (
      <div id={`event-${event.seq}`} className="mx-4 my-2">
        {firstUnread ? <p className="text-xs text-muted select-none">{hint}</p> : null}
        <AiBullet>
          <Markdown
            initialFolds={initialFolds}
            text={event.payload.text}
            imageConversation={id}
            onOpenImages={onOpenImages}
            quoteLine={bodyIndex}
            markOf={(line) => quoteMark(quoting, bodyIndex(line))}
          />
        </AiBullet>
      </div>
    );
  if (event.type === "question") {
    const answers = answered.get(event.payload.request_id);
    const pending = store.question?.seq === event.seq;
    return (
      <QuestionBlock
        question={event}
        state={pending ? "pending" : answers ? "answered" : "retired"}
        answers={pending ? conversation.answers(event) : (answers ?? {})}
        conversation={conversation}
        onOpenImages={onOpenImages}
      />
    );
  }
  if (event.type === "permission_request" && retiredPermissions.has(event.seq))
    return <Separator text={retiredPermissionText(event)} />;
  const lines = eventLines(event, id, cwd);
  if (lines.length === 0) return null;
  if (lines[0].kind === "separator")
    return <Separator text={lines[0].text} eventType={event.type} />;
  if (
    lines[0].kind === "speaker" &&
    (lines[0].text === "mantra" || lines[0].text === "定期タスク")
  ) {
    const body = lines.slice(1).map((line) => line.text);
    return (
      <div id={`event-${event.seq}`} className="mx-4 my-2">
        <Tag label={lines[0].text} />
        <Markdown text={body.join("\n")} imageConversation={id} onOpenImages={onOpenImages} />
      </div>
    );
  }
  if (lines[0].band === "you") {
    const body = lines;
    const images = body.flatMap((line) => (line.image ? [line.image] : []));
    const text = body.filter((line) => !line.image);
    const source = text.map((line) => line.text).join("\n");
    return (
      <div id={`event-${event.seq}`} className="flex flex-col items-end px-4 py-2">
        {text[0]?.markdown && sent.length ? (
          <SentQuoteBubble
            body={text.map((line) => line.text)}
            items={sent}
            events={store.events}
            conversation={id}
            onOpenImages={onOpenImages}
            onJump={(item) => openQuote(item, event.seq)}
          />
        ) : text[0]?.markdown ? (
          <MarkdownBubble text={source} conversation={id} onOpenImages={onOpenImages} />
        ) : text.length ? (
          <p className="max-w-[85%] bg-raised px-3 py-2 text-[15px] break-words whitespace-pre-wrap">
            {rawLinkLines(
              text.map((line) => line.text),
              "sent",
            ).map((parts, index) => (
              <Fragment key={index}>
                {index ? "\n" : null}
                {parts}
              </Fragment>
            ))}
          </p>
        ) : null}
        {images.length ? (
          <ImageStrip
            images={images}
            numbered
            right
            onOpen={(index) => onOpenImages(images, index)}
          />
        ) : null}
      </div>
    );
  }
  return <Separator text={lines.map((line) => line.text).join(" ")} />;
}

type BubblePart = { kind: "text"; text: string } | { kind: "card"; range: SentQuoteRange };

function SentQuoteBubble({
  body,
  items,
  events,
  conversation,
  onOpenImages,
  onJump,
}: {
  body: readonly string[];
  items: readonly StockItem[];
  events: readonly Event[];
  conversation: string;
  onOpenImages: OpenImages;
  onJump: (item: StockItem) => void;
}) {
  const ranges = sentQuoteRanges(body, items);
  if (ranges.length === 0)
    return (
      <MarkdownBubble
        text={body.join("\n")}
        conversation={conversation}
        onOpenImages={onOpenImages}
      />
    );
  const parts: BubblePart[] = [];
  let at = 0;
  for (const range of ranges) {
    const start = range.head ?? range.first;
    if (start > at) parts.push({ kind: "text", text: body.slice(at, start).join("\n") });
    parts.push({ kind: "card", range });
    at = range.first + range.count;
  }
  if (at < body.length) parts.push({ kind: "text", text: body.slice(at).join("\n") });
  return (
    <div className="w-[85%] min-w-0 bg-raised px-3 py-2">
      {parts.map((part, index) =>
        part.kind === "text" ? (
          part.text.trim() ? (
            <Markdown
              key={index}
              text={part.text}
              bubble
              imageConversation={conversation}
              onOpenImages={onOpenImages}
            />
          ) : null
        ) : (
          <PhoneQuoteCard
            key={part.range.item.id}
            item={items.find(({ id }) => id === part.range.item.id)!}
            lines={body.slice(part.range.first, part.range.first + part.range.count)}
            heading={sentQuoteHeading(part.range.item.quote, events)}
            conversation={conversation}
            onOpenImages={onOpenImages}
            onJump={onJump}
          />
        ),
      )}
    </div>
  );
}

function PhoneQuoteCard({
  item,
  lines,
  heading,
  conversation,
  onOpenImages,
  onJump,
}: {
  item: StockItem;
  lines: readonly string[];
  heading: string;
  conversation: string;
  onOpenImages: OpenImages;
  onJump: (item: StockItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? lines.length : shownQuoteLines(lines.length);
  const text = lines
    .slice(0, shown)
    .map((line) => line.slice(2))
    .join("\n");
  const located = item.quote.kind !== "conversation";
  const target = quoteLocation(item.conversationId, item.quote);
  const fold =
    shown < lines.length ? (
      <button
        type="button"
        className="min-h-11 min-w-0 flex-1 text-left text-[12px] text-muted"
        onClick={() => setOpen(true)}
      >
        … 残り {lines.length - shown} 行 <span className="whitespace-nowrap">(押すと開く)</span>
      </button>
    ) : null;
  const jump = target ? (
    <button
      type="button"
      className={`h-11 shrink-0 px-3 text-[12px] font-bold whitespace-nowrap text-accent ${
        located ? "" : "ml-auto"
      }`}
      onClick={() => onJump(item)}
    >
      元の箇所へ
    </button>
  ) : null;
  return (
    <div
      role="group"
      aria-label={heading}
      className="my-1 select-none rounded-md bg-ground px-2.5 py-2 text-muted"
    >
      {located ? (
        <div className="flex min-h-11 items-center justify-between gap-2 text-[12px]">
          <span className="min-w-0 break-words">
            <span className="font-mono">{heading}</span>
            {item.stale ? <span className="ml-2 text-wait">箇所が古くなっています</span> : null}
          </span>
          {jump}
        </div>
      ) : null}
      <div className="border-l-2 border-line pl-2">
        {located ? (
          <pre className="overflow-x-auto font-mono text-[13px] leading-relaxed whitespace-pre text-muted">
            {text}
          </pre>
        ) : (
          <Markdown
            className="text-[13px] leading-relaxed text-muted"
            text={text}
            imageConversation={conversation}
            onOpenImages={onOpenImages}
          />
        )}
        {located ? (
          fold ? (
            <div className="flex">{fold}</div>
          ) : null
        ) : fold || jump ? (
          <div className="flex items-center gap-1">
            {fold}
            {jump}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MarkdownBubble({
  text,
  conversation,
  onOpenImages,
  highlight,
}: {
  text: string;
  conversation: string;
  onOpenImages: OpenImages;
  highlight?: readonly string[];
}) {
  const wide = useMemo(() => hasWideBlock(text), [text]);
  return (
    <div className={`${wide ? "w-[85%]" : "max-w-[85%]"} min-w-0 bg-raised px-3 py-2`}>
      <Markdown
        text={text}
        bubble
        imageConversation={conversation}
        onOpenImages={onOpenImages}
        highlight={highlight}
      />
    </div>
  );
}

function AskedQuestions({
  prepared,
  id,
  texts,
  quoting,
  firstUnread,
  hint,
  onOpenImages,
}: {
  prepared: EventPrepared;
  id: string;
  texts: readonly string[];
  quoting: Quoting;
  firstUnread?: boolean;
  hint: string;
  onOpenImages: OpenImages;
}) {
  const { event } = prepared.item;
  const starts = texts.map((_, index) =>
    texts.slice(0, index).reduce((sum, text) => sum + text.split("\n").length + 1, 0),
  );
  return (
    <div id={`event-${event.seq}`} className="mx-4 my-2">
      {firstUnread ? <p className="text-xs text-muted select-none">{hint}</p> : null}
      {texts.map((text, index) => (
        <div key={index} id={`event-${event.seq}-${index}`}>
          <AiBullet>
            <Markdown
              text={text}
              imageConversation={id}
              onOpenImages={onOpenImages}
              quoteLine={(line) => prepared.indexes[starts[index] + line]}
              markOf={(line) => quoteMark(quoting, prepared.indexes[starts[index] + line])}
            />
          </AiBullet>
        </div>
      ))}
    </div>
  );
}

function ResumeRow({ conversation }: { conversation: PhoneConversation }) {
  const data = conversation.store.state.data;
  if (!data) return null;
  const { runState, stopReason, resetsAt, ended } = data.conversation;
  const resumable =
    runState === "failed" ||
    runState === "usage_limited" ||
    (runState === "stopped" && stopReason === "restarted");
  if (!resumable) return null;
  const recorded = conversation.store.events.some((event) => event.type === "stopped");
  return (
    <Separator
      text={recorded ? "" : stoppedText(stopReason ?? "error", undefined, resetsAt, ended)}
    >
      <button
        type="button"
        className="min-h-11 rounded border border-line bg-surface px-4 text-[15px] text-accent"
        onClick={() =>
          void conversation.run(() => conversation.services.actions.resume(conversation.store.id))
        }
      >
        {runState === "usage_limited" && !ended ? "いま再開する" : "再開する"}
      </button>
    </Separator>
  );
}

function Composer({
  conversation,
  navigation,
  placeholder,
  onTyping,
}: {
  conversation: PhoneConversation;
  navigation: PhoneNavigation;
  placeholder: string;
  onTyping: (typing: boolean) => void;
}) {
  const store = conversation.store;
  const sheet = useSyncExternalStore(navigation.subscribe, navigation.sheet);
  const viewer = useSyncExternalStore(navigation.subscribe, navigation.viewer);
  const [spec] = useState(() => conversation.services.stock.completion.spec(store.id));
  const completion = usePromptCompletion(
    spec,
    (text) => conversation.edit(text),
    !sheet && !viewer && !conversation.retracting,
    navigation.takeInputFocus,
  );
  const content = store.draft.content();
  const lines = content.text.split("\n").length;
  const upload = async (files: FileList | null) => {
    navigation.closeSheet();
    await conversation.upload([...(files ?? [])]);
  };
  return (
    <div className="phone-composer flex shrink-0 flex-col gap-2 border-t border-line bg-surface p-2 compact-prompt:gap-1 compact-prompt:py-1 inline-prompt:flex-row inline-prompt:items-center inline-prompt:border-0 inline-prompt:p-0 landscape-prompt:w-2/3">
      {completion.panel}
      <div className="flex shrink-0 items-end gap-1 inline-prompt:min-w-0 inline-prompt:flex-1">
        <button
          type="button"
          aria-label="足す"
          disabled={conversation.retracting}
          className="button-content h-11 min-w-11 text-accent disabled:opacity-50"
          onClick={() => navigation.openSheet("add")}
        >
          <span aria-hidden="true" className="button-icon button-icon-add" />
        </button>
        <textarea
          data-1p-ignore=""
          {...completion.input}
          onFocus={(event) => {
            completion.input.onFocus(event);
            onTyping(true);
          }}
          onBlur={() => {
            completion.input.onBlur();
            onTyping(false);
          }}
          aria-label="返事"
          placeholder={placeholder}
          rows={Math.min(6, Math.max(1, lines))}
          value={content.text}
          disabled={conversation.retracting}
          className="max-h-[min(10.125rem,30cqh)] min-h-11 min-w-0 flex-1 field-sizing-content resize-none rounded border border-line px-2 py-2 text-base compact-prompt:max-h-11 inline-prompt:min-w-11 disabled:opacity-50"
        />
        <button
          type="button"
          disabled={conversation.sending || conversation.sendingNow || conversation.retracting}
          className="button-content h-11 min-w-11 shrink-0 rounded bg-accent px-3 text-[15px] font-bold text-surface disabled:opacity-50"
          onClick={() => void conversation.send()}
        >
          送る
        </button>
      </div>
      {sheet === "add" ? (
        <Sheet title="足す" onClose={navigation.closeSheet}>
          <label className="block min-h-11 border-b border-line px-4 py-3 text-[15px] has-disabled:opacity-50">
            画像
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={conversation.retracting}
              className="sr-only"
              onChange={(event) => void upload(event.target.files)}
            />
          </label>
          <SheetButton label="スキル" onPress={() => navigation.openSheet("skills")} />
        </Sheet>
      ) : null}
      {sheet === "skills" ? (
        <SkillSheet
          conversation={conversation}
          skills={completion.skills}
          onClose={navigation.closeSheet}
        />
      ) : null}
    </div>
  );
}

function SkillSheet({
  conversation,
  skills,
  onClose,
}: {
  conversation: PhoneConversation;
  skills?: CompletionAnswer;
  onClose: () => void;
}) {
  return (
    <Sheet title="スキル" onClose={onClose}>
      {skills?.kind === "message" ? (
        <p
          className={`px-4 py-3 text-[13px] ${skills === loadingSkills ? "text-muted" : "text-wait"}`}
        >
          {skills.text}
        </p>
      ) : (
        skills?.items.map((item) => (
          <SheetButton
            key={item.insert}
            label={item.label}
            disabled={conversation.retracting}
            onPress={() => {
              const text = conversation.store.draft.content().text;
              conversation.edit(`${item.insert} ${text}`);
              onClose();
            }}
          />
        ))
      )}
    </Sheet>
  );
}

function QuoteReplySheet({
  quote,
  target,
  conversation,
  navigation,
  onClose,
}: {
  quote: Quote;
  target: string;
  conversation: PhoneConversation;
  navigation: PhoneNavigation;
  onClose: () => void;
}) {
  const { store, services } = conversation;
  const [spec] = useState(() => services.stock.completion.spec(store.id));
  const [error, setError] = useState<string | null>(null);
  const viewer = useSyncExternalStore(navigation.subscribe, navigation.viewer);
  const completion = usePromptCompletion(
    spec,
    (text) => conversation.edit(text),
    !viewer && !conversation.retracting,
  );
  const content = store.draft.content();
  const images = content.images.map((id, index) => ({
    url: conversationImageUrl(store.id, id),
    alt: `画像 ${index + 1} / ${content.images.length}`,
  }));
  const submit = async () => {
    if (conversation.sending || conversation.retracting) return;
    const result = await conversation.sendQuoted(quote, content.text);
    if (result.ok) onClose();
    else setError(result.error);
  };
  return (
    <Sheet
      title="返信"
      fitInput
      onClose={onClose}
      details={
        <div className="flex flex-col gap-2 px-4 pt-2">
          <p className="shrink-0 truncate text-xs text-muted">{target}</p>
          <blockquote className="max-h-24 min-h-5 overflow-y-auto border-l-2 border-line pl-2 text-[13px] whitespace-pre-wrap text-muted">
            {quote.text}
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
                if (files.length) void conversation.upload(files);
              }}
            />
          </label>
          <textarea
            data-1p-ignore=""
            {...completion.input}
            aria-label="返信"
            rows={3}
            value={content.text}
            disabled={conversation.retracting}
            className="min-h-11 min-w-0 resize-none rounded border border-line p-2 text-base compact-prompt:flex-1 inline-prompt:min-w-11 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={conversation.sending || conversation.sendingNow || conversation.retracting}
            className="h-11 shrink-0 rounded bg-accent px-3 text-[15px] font-bold text-surface inline-prompt:px-1 disabled:opacity-50"
            onClick={() => void submit()}
          >
            送る
          </button>
        </div>
        {content.images.length > 0 ? (
          <div className="shrink-0 px-4 pt-1 compact-prompt:px-0 inline-prompt:px-1">
            <AttachedImages
              images={images}
              uploading={conversation.uploading}
              disabled={conversation.retracting}
              onOpen={(index) => navigation.openViewer(images, index)}
              onRemove={(index) => conversation.removeImage(content.images[index])}
            />
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function RecapBand({
  conversation,
  navigation,
}: {
  conversation: PhoneConversation;
  navigation: PhoneNavigation;
}) {
  const { services, store } = conversation;
  const progress = services.progress;
  const { data } = useLifecycleData(
    progress ? ["phone-recap", store.id] : null,
    () => progress!({ kind: "conversation", id: store.id }),
    services.watchTimeline ?? noTimelineFeed,
    `conversation:${store.id}`,
    timelineChanged,
  );
  const working = useSyncExternalStore(
    store.subscribe,
    () => store.snapshot().data?.conversation.runState === "working",
  );
  const recap = data?.timeline?.recap;
  if (!recap) return null;
  const label = (text: string) => (
    <span className="w-12 shrink-0 text-[12px] font-bold text-muted">{text}</span>
  );
  return (
    <div className="shrink-0 border-b border-line bg-surface">
      <button
        type="button"
        className="flex min-h-11 w-full items-start gap-2 px-4 py-2 text-left"
        onClick={() =>
          navigation.openOverlay({
            kind: "timeline",
            target: { kind: "conversation", id: store.id },
          })
        }
      >
        <span className="min-w-0 flex-1 text-[13px] leading-5">
          <span className="flex gap-2">
            {label("目的")}
            <span className="line-clamp-1">{recap.purpose}</span>
          </span>
          <span className="mt-0.5 flex gap-2">
            {label("現状")}
            <span className="line-clamp-2">
              {working ? <span className="font-bold text-doing">(作業中) </span> : null}
              {recap.status}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span aria-hidden="true" className="text-[18px] leading-5 text-muted">
            ›
          </span>
          <span className="text-[11px] whitespace-nowrap text-muted">
            {reportTime(recap.at, new Date(services.env.now()))}
          </span>
        </span>
      </button>
    </div>
  );
}

function ConversationStatus({
  conversation,
  connected,
}: {
  conversation: PhoneConversation;
  connected: boolean;
}) {
  const { services, store } = conversation;
  const { usage, now } = useSyncExternalStore(
    services.windows.subscribe,
    services.windows.snapshot,
  );
  return (
    <StatusRow
      connected={connected}
      text={formatStatusLine({
        conversation: store.state.data?.statusLine ?? null,
        conversationAgent: store.state.data?.conversation.agent,
        conversationApiProvider: store.state.data?.conversation.apiProvider,
        ...usage,
        now,
      })}
    />
  );
}

function WorktreePreparationPanel({ conversation }: { conversation: PhoneConversation }) {
  const { services, store } = conversation;
  const { data } = useSyncExternalStore(store.subscribe, store.snapshot);
  const reduced = useSyncExternalStore(services.motion.subscribe, services.motion.snapshot);
  const preparation = data?.worktreePreparation ?? null;
  const schedule = (callback: () => void, ms: number) => services.env.schedule(callback, ms);
  useTicks(schedule, 1000, preparation?.state === "preparing");
  if (!preparation || preparation.state === "ready" || data?.conversation.ended) return null;
  if (preparation.state === "preparing") {
    const elapsed = formatTurnElapsed(preparation.startedAt, { now: () => services.env.now() });
    return (
      <div className="mx-4 my-2 text-[15px] leading-6">
        <p className="font-bold text-doing tabular-nums">
          <span aria-hidden="true" className="mr-1 inline-block w-[1em] text-center">
            <WorkingMark still={reduced} schedule={schedule} />
          </span>
          worktree を作成しています…{" "}
          <span aria-live="off" className="font-normal">
            ({elapsed})
          </span>
        </p>
        <p className="mt-1 text-[13px] text-muted">
          <span role="status">{worktreePreparationPhaseText(preparation.phase)}</span>
        </p>
      </div>
    );
  }
  return (
    <div className="mx-4 my-2 text-[15px] leading-6">
      <p role="alert" className="text-[13px] text-wait">
        {worktreePreparationFailureText(preparation.error)}
      </p>
      <button
        type="button"
        className="mt-2 min-h-[44px] w-full rounded-lg border border-line bg-raised text-[15px] font-bold"
        onClick={() =>
          void conversation.run(() => conversation.services.actions.retryWorktree(store.id))
        }
      >
        worktree を作り直す
      </button>
    </div>
  );
}

function ConversationWorkingRow({ conversation }: { conversation: PhoneConversation }) {
  const { services, store } = conversation;
  const working = useSyncExternalStore(
    store.subscribe,
    () => store.state.data?.conversation.runState === "working",
  );
  const { data: progress } = useSWR(
    services.progress && working ? ["phone-progress", store.id] : null,
    () => services.progress!({ kind: "conversation", id: store.id }),
  );
  if (!working) return null;
  const activity = progress?.activity;
  return (
    <div className="mx-4 my-2 text-[15px] leading-6">
      <ConversationWorking
        store={store}
        stage={activity && activity.stage !== "reply" ? { label: activity.stageLabel } : null}
        motion={services.motion}
        now={() => services.env.now()}
        schedule={(callback, ms) => services.env.schedule(callback, ms)}
      />
    </div>
  );
}

function MergeProgressPanel({
  merge,
  motion,
  now,
  schedule,
}: {
  merge: Extract<MergeStatus, { state: "merging" }>;
  motion: MotionPreference;
  now: () => number;
  schedule: Schedule;
}) {
  const reduced = useSyncExternalStore(motion.subscribe, motion.snapshot);
  useTicks(schedule, 1000, true);
  const elapsed = mergeElapsed(merge.startedAt, now());
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p className="text-[15px] text-doing tabular-nums">
        <span aria-hidden="true" className="inline-block w-[1em] text-center">
          <WorkingMark still={reduced} schedule={schedule} />
        </span>{" "}
        マージしています… (<span aria-live="off">{elapsed}</span>)
      </p>
      <p role="status" className="mt-1 text-[12px] text-muted">
        {mergePhaseText(merge.phase, merge.issue)}
      </p>
    </div>
  );
}

function MergeFailedPanel({
  error,
  disabled,
  onRetry,
}: {
  error: string;
  disabled: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p role="alert" className="text-[15px] text-wait">
        {error}
      </p>
      <button
        type="button"
        disabled={disabled}
        className="mt-2 min-h-[44px] w-full rounded-lg border border-line bg-raised text-[15px] font-bold disabled:opacity-50"
        onClick={onRetry}
      >
        もう一度マージする
      </button>
    </div>
  );
}

function MergeQueuePanel({ position }: { position: number }) {
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p role="status" className="text-[15px] text-muted">
        {mergeWaitingText(position)}
      </p>
    </div>
  );
}

function MergedPanel({ text, failed }: { text: string; failed: string | null }) {
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p className="text-[15px] text-muted">{text}</p>
      {failed !== null ? <p className="mt-1 text-[15px] text-wait">{failed}</p> : null}
    </div>
  );
}

function PrMergeStatusPanel({
  prMerge,
  motion,
  schedule,
}: {
  prMerge: PrMergeStatus;
  motion: MotionPreference;
  schedule: Schedule;
}) {
  const reduced = useSyncExternalStore(motion.subscribe, motion.snapshot);
  const spinning = prMergeSpinning(prMerge);
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p role="status" className={spinning ? "text-[15px] text-doing" : "text-[15px] text-muted"}>
        {spinning ? (
          <>
            <span aria-hidden="true" className="inline-block w-[1em] text-center">
              <WorkingMark still={reduced} schedule={schedule} />
            </span>{" "}
          </>
        ) : null}
        {prMergeStateText(prMerge)}
      </p>
    </div>
  );
}

function PrMergeWaitingPanel({
  reason,
  hasOpenPr,
  disabled,
  onContinue,
  onMerge,
  onPrMerge,
}: {
  reason: string;
  hasOpenPr: boolean;
  disabled: boolean;
  onContinue: () => void;
  onMerge: () => void;
  onPrMerge: () => void;
}) {
  return (
    <div className="mx-4 my-3 rounded-lg border border-line bg-surface p-3">
      <p role="alert" className="text-[15px] text-wait">
        {reason}
      </p>
      {hasOpenPr ? (
        <button
          type="button"
          disabled={disabled}
          className="mt-2 min-h-[44px] w-full rounded-lg border border-line bg-raised text-[15px] font-bold disabled:opacity-50"
          onClick={onContinue}
        >
          もう一度 PR のマージを続ける
        </button>
      ) : (
        <div className="mt-2">
          <MergeApprovalButton disabled={disabled} onMerge={onMerge} onPrMerge={onPrMerge} />
        </div>
      )}
    </div>
  );
}

function Timeline({
  conversation,
  opening,
  stock,
  tracker,
  hiddenSeq,
  onOpenImages,
  navigation,
  hint,
}: {
  conversation: PhoneConversation;
  opening: Opening;
  stock: StockSession;
  tracker: SelectionTracker;
  hiddenSeq: number | null;
  onOpenImages: OpenImages;
  navigation: PhoneNavigation;
  hint: string;
}) {
  const store = conversation.store;
  const data = store.state.data!;
  const focusSeq = opening.focusSeq ?? null;
  const arrival =
    focusSeq !== null &&
    new URLSearchParams(navigation.current().split("?")[1] ?? "").get("quote") === "1";
  const unreadSeq = opening.tail ? null : opening.unreadSeq;
  const receivedThrough = store.receivedThrough();
  const oldestSeq = store.oldestSeq;
  const related = useMemo(
    () => relatedTargets(data.relatedConversations ?? [], store.events),
    [data.relatedConversations, store, receivedThrough, oldestSeq],
  );
  const items = useMemo(
    () =>
      eventItems(
        store.events,
        store.id,
        data.conversation.cwd,
        data.pendingPermission?.seq ?? null,
        unreadSeq,
        new Set(related.keys()),
      ).filter((item) => item.kind !== "event" || item.event.seq !== hiddenSeq),
    [
      store,
      receivedThrough,
      oldestSeq,
      data.conversation.cwd,
      data.pendingPermission?.seq,
      unreadSeq,
      related,
      hiddenSeq,
    ],
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => {
    const group = arrival
      ? items.find(
          (item) => item.kind === "tools" && item.events.some((event) => event.seq === focusSeq),
        )
      : undefined;
    return new Set(group ? [itemKey(group)] : []);
  });
  const stockState = useSyncExternalStore(stock.subscribe, stock.snapshot);
  const answered = new Map<string, Answers>();
  for (const event of store.events)
    if (event.type === "answer") answered.set(event.payload.request_id, event.payload.answers);
  const lastUser =
    store.events.findLast((event) => event.type === "user_message")?.seq ??
    (store.hasOlder ? (store.oldestSeq ?? undefined) : undefined);
  const scrollTo =
    focusSeq !== null ? null : opening.tail ? null : opening.hasUnread ? "unread" : lastUser;
  const queue = [...data.queue].sort((a, b) => a.position - b.position);
  const reply = useMarkdownDocument(store.reply);
  const after = store.events.findLast(endsPartialReply)?.seq ?? 0;
  const [partial, setPartial] = useState<{ after: number; states: FoldStates }>();
  const completed =
    partial && store.events.find((event) => event.seq > partial.after && endsPartialReply(event));
  const confirmed = completed?.type === "assistant_text" ? completed.seq : null;
  const retiredPermissions = retiredPermissionRequests(store.events);
  const permission = store.pendingPermission();
  const { prepared, texts, positions } = useMemo(() => {
    const texts: string[] = [];
    const positions: { seq: number; line: number }[] = [];
    const prepared = items.map((item): Prepared => {
      const lines = itemLines(item, store.id, data.conversation.cwd, expanded);
      const indexes = lines.map((line) => {
        if (!quotable(line)) return undefined;
        texts.push(line.text);
        positions.push({ seq: line.seq!, line: line.seqLine! });
        return texts.length - 1;
      });
      return { item, lines, indexes };
    });
    return { prepared, texts, positions };
  }, [items, expanded, store.id, data.conversation.cwd]);
  const lines: QuoteLines = { source: { kind: "conversation", positions }, texts, mode: "char" };
  const quoting: Quoting = {
    marks: stockMarks(lines.source, stockState.items, stockState.draft?.quote),
    expanded,
    toggle: (key) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
  const focusIndex =
    focusSeq === null
      ? -1
      : items.findIndex((item) =>
          (item.kind === "tools" ? item.events : [item.event]).some(
            (event) => event.seq >= focusSeq,
          ),
        );
  const unreadIndex =
    unreadSeq === null
      ? -1
      : items.findIndex((item) =>
          (item.kind === "tools" ? item.events : [item.event]).some(
            (event) => event.seq >= unreadSeq,
          ),
        );
  const hintSeq =
    unreadIndex < 0
      ? null
      : (items.slice(unreadIndex).find((item) => item.kind === "event")?.event.seq ?? null);
  return (
    <>
      <div ref={tracker.area(() => lines)}>
        {prepared.map((entry, index) => {
          const { item } = entry;
          const unread = index === unreadIndex;
          const seq = item.kind === "event" ? item.event.seq : null;
          const inner =
            arrival &&
            index === focusIndex &&
            item.kind === "tools" &&
            item.events.some((event) => event.seq === focusSeq) &&
            (!expanded.has(itemKey(item)) || entry.lines.some((line) => line.seq === focusSeq));
          return (
            <Fragment key={itemKey(item)}>
              <div
                ref={
                  (index === focusIndex && !inner) || (!unread && seq !== null && scrollTo === seq)
                    ? conversation.scrollOnce
                    : undefined
                }
                className={arrival && index === focusIndex && !inner ? "quote-arrival" : undefined}
              >
                {unread ? (
                  <div
                    ref={scrollTo === "unread" ? conversation.scrollOnce : undefined}
                    className="mx-4 my-2 border-t border-accent pt-1 text-center text-xs font-bold text-accent select-none"
                  >
                    ここから未読
                  </div>
                ) : null}
                {item.kind === "tools" ? (
                  <ToolGroup
                    prepared={entry}
                    quoting={quoting}
                    id={store.id}
                    cwd={data.conversation.cwd}
                    arrival={
                      inner && focusSeq !== null
                        ? { seq: focusSeq, scroll: conversation.scrollOnce }
                        : null
                    }
                    onOpenImages={onOpenImages}
                  />
                ) : (
                  <EventView
                    initialFolds={seq !== null && seq === confirmed ? partial?.states : undefined}
                    prepared={entry as EventPrepared}
                    quoting={quoting}
                    conversation={conversation}
                    answered={answered}
                    retiredPermissions={retiredPermissions}
                    firstUnread={item.event.seq === hintSeq}
                    hint={hint}
                    onOpenImages={onOpenImages}
                    sent={stockState.items.filter((sent) => sent.sentSeq === item.event.seq)}
                    openQuote={(sent, seq) => openSentQuote(navigation, sent, seq)}
                  />
                )}
              </div>
              {(item.kind === "event"
                ? [item.event.seq]
                : item.events.map((event) => event.seq)
              ).flatMap((seq) =>
                (related.get(seq) ?? []).map((line) => (
                  <button
                    key={line.id}
                    type="button"
                    className="block min-h-11 px-4 py-1 text-left text-[15px] font-medium text-accent underline underline-offset-4 [overflow-wrap:anywhere]"
                    onClick={() => line.target && navigation.open(line.target.url)}
                  >
                    {line.text}
                  </button>
                )),
              )}
            </Fragment>
          );
        })}
      </div>
      {store.reply ? (
        <div className="mx-4 my-2">
          <p className="text-xs text-muted select-none">書いています</p>
          <AiBullet>
            <MarkdownContent
              key={after}
              document={reply}
              imageConversation={store.id}
              onOpenImages={onOpenImages}
              states={partial?.after === after ? partial.states : new Map()}
              toggle={(fold) =>
                setPartial((current) => {
                  const states = retainFolds(
                    current?.after === after ? current.states : new Map(),
                    reply.folds,
                  );
                  return { after, states: setFold(states, fold, !foldOpen(states, fold)) };
                })
              }
            />
          </AiBullet>
        </div>
      ) : null}
      {permission ? (
        <div className="mx-4 my-2 flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
          <p className="text-[15px] font-bold">
            許可の確認: {permission.toolName}({permission.summary})
          </p>
          {(
            [
              ["allow", "許可する"],
              ["deny", "拒否する"],
            ] as const
          ).map(([decision, label]) => (
            <button
              key={decision}
              type="button"
              className="min-h-11 rounded border border-line px-3 text-left text-[15px]"
              onClick={() =>
                void conversation.run(() =>
                  conversation.services.actions.answerPermission(
                    store.id,
                    permission.requestId,
                    decision,
                  ),
                )
              }
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <ResumeRow conversation={conversation} />
      <WorktreePreparationPanel conversation={conversation} />
      <ConversationWorkingRow conversation={conversation} />
      {queue.map((item) => (
        <div
          key={item.id}
          className="mx-4 my-2 flex flex-wrap items-start gap-2 rounded-lg border border-dashed border-line px-2 pt-2"
        >
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[15px]">{item.text}</p>
          <div className="flex basis-full justify-end gap-1">
            {data.worktreePreparation && data.worktreePreparation.state !== "ready" ? null : (
              <button
                type="button"
                disabled={
                  conversation.sendingNow || conversation.retracting || conversation.resuming
                }
                className="h-11 min-w-11 px-2 text-[13px] font-bold text-accent disabled:opacity-50"
                onClick={() => void conversation.sendQueueNow()}
              >
                {queue.length > 1 ? `${queue.length} 件を今すぐ送る` : "今すぐ送る"}
              </button>
            )}
            <button
              type="button"
              disabled={conversation.sendingNow || conversation.retracting}
              className="h-11 min-w-11 px-2 text-[13px] text-accent disabled:opacity-50"
              onClick={() => void conversation.deleteQueue(item.id)}
            >
              取り消す
            </button>
          </div>
        </div>
      ))}
    </>
  );
}

function ThreadCount({ view }: { view: Exclude<ThreadBandView, { kind: "hidden" }> }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-[15px] whitespace-nowrap">
      {view.kind === "unknown" ? (
        "スレッド"
      ) : (
        <>
          <span className="min-w-0 truncate">スレッド</span>
          <span className="shrink-0">
            <b className="font-bold tabular-nums">{view.total}</b> 件
          </span>
        </>
      )}
    </span>
  );
}

function StockCount({ total }: { total: number }) {
  return (
    <span className="text-[15px] whitespace-nowrap">
      ストック <b className="font-bold tabular-nums">{total}</b> 件
    </span>
  );
}

function phoneWithdrawMessage(worktree: EndedWorktree | null): string {
  const reopen = "一覧の完了のカラムから開けます";
  switch (worktree?.result) {
    case "removed": {
      const kept = worktree.keptBranch
        ? `ブランチ ${worktree.keptBranch.name} は残しました: ${worktree.keptBranch.message}。`
        : "";
      return `会話を取り下げ、worktree ${worktree.name} を消しました。${kept}${reopen}`;
    }
    case "blocked":
      return `会話を取り下げました。worktree ${worktree.name} は残しました: ${worktree.message}`;
    case "unknown":
      return `会話を取り下げました。worktree ${worktree.name} を消せるか確かめられなかったので残しました`;
    default:
      return `会話を取り下げました。${reopen}`;
  }
}

function ConversationView({
  conversation,
  opening,
  navigation,
  title,
  parent,
  notices,
}: {
  conversation: PhoneConversation;
  opening: Opening;
  navigation: PhoneNavigation;
  title: (data: NonNullable<ConversationStore["state"]["data"]>) => string;
  parent: string | null;
  notices?: PhoneNotices;
}) {
  const { store, services } = conversation;
  useViewerScope(navigation.closeViewer);
  const sheet = useSyncExternalStore(navigation.subscribe, navigation.sheet);
  const [closing, setClosing] = useState<RemainingRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [merging, setMerging] = useState(false);
  const [typing, setTyping] = useState(false);
  const [questionOverflows, setQuestionOverflows] = useState(false);
  const [replyQuote, setReplyQuote] = useState<Quote | null>(null);
  const notify = (text: string) => conversation.notify(text);
  const { session, host, tracker, failure } = usePhoneStock(
    store.id,
    services,
    notify,
    navigation,
    store,
  );
  const stock = session!;
  const stockState = stock.snapshot();
  const selected = useSyncExternalStore(tracker.subscribe, tracker.snapshot);
  const quoteIntoReply = (quote: Quote) => {
    const draft = store.draft.content().text;
    const result = quoteReply(quote.text, draft);
    if (!result.ok) {
      notify(
        result.reason === "quote_too_long"
          ? QUOTE_TOO_LONG_MESSAGE
          : result.reason === "reply_too_long"
            ? REPLY_TOO_LONG_MESSAGE
            : NO_QUOTE_MESSAGE,
      );
      return;
    }
    const body = stripLeadingQuote(draft);
    if (body !== draft) conversation.edit(body);
    services.selection.clear();
    tracker.clear();
    setReplyQuote(quote);
  };
  const bandHidden = parent !== null || typing || selected !== null;
  const threadView = threadBand({
    threads: stockState.threads,
    loaded: stockState.loaded.threads,
    hidden: bandHidden,
  });
  const stockView = stockBand({
    count: stockCount(stock),
    loaded: stockState.loaded.stock,
    hidden: bandHidden,
  });
  const connected = useSyncExternalStore(
    services.connection.subscribe,
    services.connection.snapshot,
  );
  const { usage, now } = useSyncExternalStore(
    services.windows.subscribe,
    services.windows.snapshot,
  );
  const data = store.state.data!;
  const { data: project } = useSWR(
    data.merge?.state === "merged" ? ["phone-project-settings", data.conversation.projectId] : null,
    () => services.api.projectSettings(data.conversation.projectId),
  );
  const defaultBranch = project?.defaultBranch ?? "";
  const heading = title(data);
  const preparation = data.worktreePreparation ?? null;
  const preparationStatus =
    preparation && preparation.state !== "ready"
      ? worktreePreparationCardStatus(preparation.state)
      : null;
  const firstEvent = store.events[0];
  const scheduleStarted =
    data.conversation.firstEventOrigin !== undefined
      ? data.conversation.firstEventOrigin === "schedule"
      : firstEvent?.type === "user_message" && firstEvent.payload.origin === "schedule";
  const preparationNotice =
    !data.conversation.ended &&
    preparation?.state === "ready" &&
    preparation.notice &&
    (store.events.length === 0 || scheduleStarted)
      ? preparation.notice
      : null;
  const working = store.working();
  const decisionPending =
    ["waiting_answer", "waiting_permission", "failed", "usage_limited"].includes(
      data.conversation.runState,
    ) ||
    (data.conversation.runState === "stopped" && data.conversation.stopReason === "restarted");
  const designCompleted = data.currentStage === "design_completed" && !decisionPending;
  const fresh =
    data.conversation.kind === "chat" &&
    !store.hasOlder &&
    !store.events.some((event) => event.type === "user_message");
  const proposal = parent ? completedProposal(store.events)?.text : undefined;
  const threadHead = usePhoneThreadHead(parent, conversation);
  const firstMessageKnown = !store.hasOlder;
  const firstMessage =
    parent && firstMessageKnown
      ? store.events.find((event) => event.type === "user_message")
      : undefined;
  const asked =
    firstMessage?.type === "user_message" && firstMessage.payload.origin === "stock"
      ? { seq: firstMessage.seq, question: openingQuestionBody(firstMessage.payload.text) }
      : undefined;
  const question = threadHead?.question ?? asked?.question ?? data.conversation.title;
  const hiddenSeq = asked && !questionOverflows ? asked.seq : null;
  const act = async (operation: () => Promise<void>) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      notify(reason(error));
    } finally {
      setBusy(false);
    }
  };
  const close = (stop: boolean) =>
    act(async () => {
      const { worktree } = await services.lifecycle.withdraw(store.id, stop);
      services.flash(phoneWithdrawMessage(worktree));
      navigation.home();
    });
  const conclude = () =>
    act(async () => {
      try {
        const rows = remainingRows(await services.lifecycle.remaining(store.id));
        if (rows.length === 0) {
          const { worktree } = await services.lifecycle.withdraw(store.id, false);
          services.flash(phoneWithdrawMessage(worktree));
          navigation.home();
          return;
        }
        setClosing(rows);
        navigation.openSheet("close");
      } catch (error) {
        navigation.closeSheet();
        throw error;
      }
    });
  const merge = () =>
    act(async () => {
      if (merging) return;
      setMerging(true);
      try {
        await services.api.merge(store.id);
        await store.refresh().catch(() => undefined);
      } catch (error) {
        const message = reason(error);
        await store.refresh().catch(() => undefined);
        const state = store.state.data?.merge;
        if (
          state?.state === "queued" ||
          state?.state === "merging" ||
          state?.state === "failed" ||
          state?.state === "merged"
        )
          return;
        notify(message);
      } finally {
        setMerging(false);
      }
    });
  const requestPrMerge = () =>
    act(async () => {
      if (merging) return;
      setMerging(true);
      try {
        await services.api.prMerge(store.id);
        await store.refresh().catch(() => undefined);
      } catch (error) {
        const message = reason(error);
        await store.refresh().catch(() => undefined);
        if (store.state.data?.prMerge) return;
        notify(message);
      } finally {
        setMerging(false);
      }
    });
  const leaveThread = (operation: () => Promise<unknown>, message: string | null) =>
    act(async () => {
      await operation();
      if (message) services.flash(message);
      navigation.back();
    });
  const threadActions: Record<ThreadAction, { label: string; press: () => void }> = {
    propose: {
      label: "確定事項をまとめて終える",
      press: () =>
        void act(async () => {
          await services.stock.api.propose(store.id);
          await store.refresh();
        }),
    },
    finish: {
      label: "案をストックに入れて終える",
      press: () =>
        void leaveThread(() => services.stock.api.finish(store.id, proposal ?? ""), null),
    },
    close: {
      label: "閉じるだけ",
      press: () =>
        void leaveThread(
          () => services.stock.api.close(store.id),
          "スレッドを閉じました。元の箇所の印から開けます",
        ),
    },
  };
  const threadRow = parent
    ? threadActionRow({
        closed: data.conversation.closedAt !== null,
        moving: working,
        proposal: proposal !== undefined,
        typing,
      })
    : [];
  const more = parent
    ? [{ label: "状況", press: () => navigation.openSheet("status") }]
    : [
        {
          label: "タイムライン",
          press: () =>
            navigation.openOverlay({
              kind: "timeline",
              target: { kind: "conversation", id: store.id },
            }),
        },
        {
          label: "ファイル",
          press: () => navigation.open(`/conversations/${encodeURIComponent(store.id)}/files`),
        },
        { label: `ストック (${stockCount(stock)} 件)`, press: () => navigation.openSheet("stock") },
        {
          label: stockState.loaded.threads
            ? `スレッド (${stockState.threads.length} 件)`
            : "スレッド",
          press: () => navigation.openSheet("threads"),
        },
        { label: "状況", press: () => navigation.openSheet("status") },
        ...(data.conversation.kind === "chat"
          ? [
              {
                label: "会話を取り下げる",
                press: () => {
                  if (!busy) void conclude();
                },
              },
            ]
          : []),
      ];
  const { images } = store.draft.content();
  const attached = images.map((id, index) => ({
    url: conversationImageUrl(store.id, id),
    alt: `画像 ${index + 1} / ${images.length}`,
  }));
  return (
    <>
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_auto_auto] [container:chat/size]">
        <div className="phone-chat-body col-start-1 row-start-1 min-h-0 [container:prompt/size]">
          <div className="phone-chat-layout flex h-full flex-col landscape-prompt:flex-row">
            <div className="phone-chat-scroll flex flex-1 flex-col overflow-y-auto [overflow-anchor:none]">
              {notices?.banner}
              <TopBar
                title={heading}
                sub={preparationStatus ?? undefined}
                onBack={navigation.back}
                actions={
                  <>
                    {designCompleted ? (
                      <span className="shrink-0 text-xs font-bold text-done">設計完了</span>
                    ) : null}
                    <span className="min-w-0 max-w-[40%] text-center text-xs text-muted [overflow-wrap:anywhere]">
                      {destinationName(data.conversation.agent, data.conversation.apiProvider)}
                    </span>
                    {working ? (
                      <button
                        type="button"
                        className="button-content h-11 min-w-11 px-2 text-[15px] font-bold text-wait"
                        onClick={() =>
                          conversation.undo.dispatch({ type: "request", operation: "stop" })
                        }
                      >
                        止める
                      </button>
                    ) : null}
                    {(data.scheduleTasks ?? []).length > 0 ? (
                      <button
                        type="button"
                        aria-label={`定期タスク ${(data.scheduleTasks ?? []).length} 件`}
                        className="button-content h-11 min-w-11 text-muted"
                        onClick={() => navigation.openSheet("schedule")}
                      >
                        <NfIcon name="clock" size={15} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label="この会話"
                      className="button-content h-11 min-w-11"
                      onClick={() => navigation.openSheet("more")}
                    >
                      <span aria-hidden="true" className="button-icon button-icon-more" />
                    </button>
                  </>
                }
              />
              {parent ? null : <RecapBand conversation={conversation} navigation={navigation} />}
              <main
                ref={(element) => conversation.followTail(element)}
                className="min-h-11 flex-1 overflow-y-auto"
                onScroll={(event) => {
                  conversation.scrolledBy(event.currentTarget);
                  void conversation.topReached(event.currentTarget);
                }}
                onClick={tracker.clearOnTap}
              >
                {parent ? (
                  <PhoneThreadHead
                    conversation={conversation}
                    parent={parent}
                    navigation={navigation}
                    head={threadHead}
                    question={question}
                    firstMessageKnown={firstMessageKnown}
                    onQuestionOverflow={setQuestionOverflows}
                  />
                ) : null}
                <Timeline
                  conversation={conversation}
                  opening={opening}
                  stock={stock}
                  tracker={tracker}
                  hiddenSeq={hiddenSeq}
                  onOpenImages={navigation.openViewer}
                  navigation={navigation}
                  hint={parent ? THREAD_LONG_PRESS_HINT : LONG_PRESS_HINT}
                />
                {parent === null && !data.conversation.ended ? (
                  data.merge?.state === "merging" ? (
                    <MergeProgressPanel
                      merge={data.merge}
                      motion={services.motion}
                      now={() => services.env.now()}
                      schedule={(callback, ms) => services.env.schedule(callback, ms)}
                    />
                  ) : data.merge?.state === "queued" ? (
                    <MergeQueuePanel position={data.merge.position} />
                  ) : data.merge?.state === "failed" ? (
                    <MergeFailedPanel
                      error={data.merge.error}
                      disabled={busy || merging}
                      onRetry={() => void merge()}
                    />
                  ) : data.merge?.state === "merged" ? (
                    <MergedPanel
                      text={defaultBranch === "" ? "" : mergedMessage(heading, defaultBranch)}
                      failed={
                        data.merge.failedIssues.length
                          ? failedIssuesMessage(data.merge.failedIssues)
                          : null
                      }
                    />
                  ) : data.prMerge?.state === "waiting_human" ? (
                    <PrMergeWaitingPanel
                      reason={data.prMerge.reason ?? ""}
                      hasOpenPr={data.currentStage === "pr" && data.prMerge.number !== null}
                      disabled={busy || merging}
                      onContinue={() => void requestPrMerge()}
                      onMerge={() => void merge()}
                      onPrMerge={() => void requestPrMerge()}
                    />
                  ) : data.prMerge != null ? (
                    <PrMergeStatusPanel
                      prMerge={data.prMerge}
                      motion={services.motion}
                      schedule={(callback, ms) => services.env.schedule(callback, ms)}
                    />
                  ) : data.currentStage === "merge_approval" ? (
                    <div className="px-4 pb-3">
                      <MergeApprovalButton
                        disabled={busy || merging}
                        onMerge={() => void merge()}
                        onPrMerge={() => void requestPrMerge()}
                      />
                    </div>
                  ) : null
                ) : null}
                {fresh &&
                preparation?.state !== "failed" &&
                !(preparation?.state === "preparing" && data.queue.length > 0) ? (
                  <p className="px-4 py-3 text-[15px] text-muted">
                    {preparation?.state === "preparing"
                      ? worktreePreparingEmptyHint(null, { phone: true })
                      : firstInstructionHint}
                  </p>
                ) : null}
                {preparationNotice ? (
                  <p className="px-4 py-3 text-[15px] text-muted">{preparationNotice}</p>
                ) : null}
              </main>
              <ConversationStatus conversation={conversation} connected={connected} />
              {threadView.kind !== "hidden" && stockView.kind === "hidden" ? (
                <button
                  type="button"
                  aria-label={threadView.label}
                  className="phone-thread-band flex min-h-11 w-full shrink-0 items-center border-t border-line bg-surface text-left text-ink active:bg-sel"
                  onClick={() => navigation.openSheet("threads")}
                >
                  <ThreadCount view={threadView} />
                  <span className="flex-1" />
                  <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
                    ›
                  </span>
                </button>
              ) : null}
              {threadView.kind === "hidden" && stockView.kind === "shown" ? (
                <button
                  type="button"
                  aria-label={stockView.label}
                  className="phone-stock-band flex min-h-11 w-full shrink-0 items-center justify-between border-t border-line bg-surface text-left text-ink active:bg-sel"
                  onClick={() => navigation.openSheet("stock")}
                >
                  <StockCount total={stockView.total} />
                  <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">
                    ›
                  </span>
                </button>
              ) : null}
              {threadView.kind !== "hidden" && stockView.kind === "shown" ? (
                <div className="flex shrink-0 items-stretch border-t border-line bg-surface">
                  <button
                    type="button"
                    aria-label={threadView.label}
                    className="phone-band-split-left flex min-h-11 min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-ink active:bg-sel"
                    onClick={() => navigation.openSheet("threads")}
                  >
                    <ThreadCount view={threadView} />
                    <span className="flex-1" />
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-[18px] leading-none text-muted"
                    >
                      ›
                    </span>
                  </button>
                  <span aria-hidden="true" className="w-px self-stretch bg-line" />
                  <button
                    type="button"
                    aria-label={stockView.label}
                    className="phone-band-split-right flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 py-1 text-left text-ink active:bg-sel"
                    onClick={() => navigation.openSheet("stock")}
                  >
                    <StockCount total={stockView.total} />
                    <span
                      aria-hidden="true"
                      className="shrink-0 self-center text-[18px] leading-none text-muted"
                    >
                      ›
                    </span>
                  </button>
                </div>
              ) : null}
              <SelectionBar
                tracker={tracker}
                onCompose={parent ? null : (kind, quote) => stock.compose(kind, heading, quote)}
                onQuote={parent ? quoteIntoReply : null}
              />
              <div className="shrink-0 bg-surface px-2 pt-2 empty:hidden">
                <AttachedImages
                  images={attached}
                  uploading={conversation.uploading}
                  disabled={conversation.retracting}
                  onOpen={(index) => navigation.openViewer(attached, index)}
                  onRemove={(index) => conversation.removeImage(images[index])}
                />
              </div>
            </div>
            {threadRow.length ? (
              <div
                role="group"
                aria-label="スレッドを終える操作"
                className="flex shrink-0 gap-2 border-t border-line bg-surface px-2 pt-2"
              >
                {threadRow.map((action) => (
                  <button
                    key={action}
                    type="button"
                    disabled={busy}
                    className={`button-content h-11 rounded-lg border border-line px-3 text-[13px] font-bold disabled:opacity-50 ${threadRow.length === 1 || action !== "close" ? "flex-1" : ""}`}
                    onClick={threadActions[action].press}
                  >
                    {threadActions[action].label}
                  </button>
                ))}
              </div>
            ) : null}
            <Composer
              conversation={conversation}
              navigation={navigation}
              placeholder={
                fresh
                  ? "最初の指示を書く"
                  : parent && data.conversation.closedAt !== null
                    ? "続きを書くと再開します"
                    : "返事を書く"
              }
              onTyping={setTyping}
            />
          </div>
        </div>
        <UndoBar controller={conversation.undo}>
          {failure}
          {notices?.flash}
          {conversation.message ? (
            <p
              role="alert"
              className="relative z-[11] max-h-[max(2.75rem,15cqh)] overflow-y-auto bg-ink px-4 py-2 text-[13px] break-all text-surface"
            >
              {conversation.message}
            </p>
          ) : null}
          {conversation.unsent || conversation.imagesLost ? (
            <div className="flex gap-2 bg-surface px-2">
              {conversation.unsent ? (
                <p
                  role="alert"
                  className="min-w-0 max-h-[min(2.75rem,100cqh-46px)] overflow-y-auto break-all text-[13px] text-wait"
                >
                  未送信: {conversation.unsent}
                </p>
              ) : null}
              {conversation.imagesLost ? (
                <p className="min-w-0 max-h-[min(2.75rem,100cqh-46px)] overflow-y-auto break-all text-[13px] text-muted">
                  画像は添え直してください
                </p>
              ) : null}
            </div>
          ) : null}
        </UndoBar>
      </div>
      <StockPromptSheet host={host} onStocked={tracker.clear} />
      {replyQuote ? (
        <QuoteReplySheet
          quote={replyQuote}
          target={threadTitle(data)}
          conversation={conversation}
          navigation={navigation}
          onClose={() => setReplyQuote(null)}
        />
      ) : null}
      {sheet === "more" ? (
        <Sheet title={parent ? "このスレッド" : "この会話"} onClose={navigation.closeSheet}>
          {more.map((item) => (
            <SheetButton key={item.label} label={item.label} onPress={item.press} />
          ))}
        </Sheet>
      ) : null}
      {sheet === "schedule" ? (
        <Sheet title="定期タスク" onClose={navigation.closeSheet}>
          <div className="-mx-4">
            {sortScheduleTasks(data.scheduleTasks ?? []).map((task) => (
              <button
                key={task.id}
                type="button"
                className="block min-h-[48px] w-full border-b border-line px-4 py-2 text-left active:bg-raised"
                onClick={() => {
                  navigation.closeSheet();
                  navigation.open(`/schedule/${encodeURIComponent(task.id)}`);
                }}
              >
                <span className="block text-[15px] font-medium">{task.title}</span>
                <span className="block text-[12px] text-muted">
                  {scheduleTaskLine(
                    task,
                    services.env.now(),
                    services.schedule?.timeZone() ?? systemTimeZone(),
                  )}
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}
      {sheet === "conversation-settings" ? (
        <Sheet title="会話の設定" onClose={navigation.closeSheet}>
          <ConversationSettings store={store} />
        </Sheet>
      ) : null}
      {sheet === "status" ? (
        <StatusSheet
          elements={statusLineElements({
            conversation: data.statusLine ?? null,
            conversationAgent: data.conversation.agent,
            conversationApiProvider: data.conversation.apiProvider,
            ...usage,
            now,
          })}
          onClose={navigation.closeSheet}
          onOpenSettings={() => navigation.openSheet("conversation-settings")}
        />
      ) : null}
      {sheet === "stock" ? (
        <StockSheet
          session={stock}
          title={heading}
          agentRevision={data.conversation.agentRevision}
          notify={notify}
          onClose={navigation.closeSheet}
        />
      ) : null}
      {sheet === "threads" ? (
        <ThreadSheet
          session={stock}
          now={() => services.env.now()}
          onClose={navigation.closeSheet}
          onOpen={(thread) =>
            navigation.open(
              `/conversations/${encodeURIComponent(store.id)}?thread=${encodeURIComponent(thread.id)}`,
            )
          }
        />
      ) : null}
      {sheet === "close" ? (
        <Sheet title="会話を取り下げますか?" closeLabel="やめる" onClose={navigation.closeSheet}>
          <div className="flex flex-col gap-1 px-4 py-2 text-[14px]">
            <p>残っているものがあります。</p>
            <ul aria-label="残っているもの">
              {closing.map(([name, value]) => (
                <li key={name} className="flex justify-between gap-2">
                  <span className="text-muted">{name}</span>
                  <span className="text-right">{value}</span>
                </li>
              ))}
            </ul>
            <p className="pt-2 text-xs text-muted">
              取り下げても、会話の内容と未送信のストックは残ります。続きを送ると応答に戻ります。
            </p>
            <button
              type="button"
              disabled={busy}
              className="button-content h-12 rounded bg-accent font-bold text-surface disabled:opacity-50"
              onClick={() => void close(working)}
            >
              {working ? "AI を止めて、この会話を取り下げる" : "この会話を取り下げる"}
            </button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

export type ThreadAction = "propose" | "finish" | "close";

export function threadActionRow({
  closed,
  moving,
  proposal,
  typing,
}: {
  closed: boolean;
  moving: boolean;
  proposal: boolean;
  typing: boolean;
}): ThreadAction[] {
  if (closed || typing) return [];
  if (moving) return ["close"];
  return [proposal ? "finish" : "propose", "close"];
}

type PhoneThreadHeadData = {
  parentTitle: string;
  question: string | undefined;
  quote: Quote | undefined;
  lastActivityAt: number | null;
  images: ThreadImage[];
};

function usePhoneThreadHead(
  parent: string | null,
  conversation: PhoneConversation,
): PhoneThreadHeadData | undefined {
  const { store, services } = conversation;
  const thread = store.state.data?.conversation;
  const listed = useSWR(
    parent === null
      ? null
      : [
          "phone-thread-listed",
          parent,
          store.id,
          thread?.runState,
          thread?.closedAt,
          conversation.savedReadSeq,
        ],
    async ([, parentId, id]) =>
      (await services.stock.api.threads(parentId)).find((entry) => entry.id === id) ?? null,
    { keepPreviousData: true, revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const origin = useSWR(
    parent === null ? null : ["phone-thread-origin", parent],
    async ([, parentId]) => {
      const parentStore = services.store(parentId);
      const [, items] = await Promise.all([
        parentStore.state.data ? undefined : parentStore.refresh().catch(() => undefined),
        services.stock.api.list(parentId).catch(() => []),
      ]);
      return { parentTitle: parentStore.state.data?.conversation.title ?? "", items };
    },
    { revalidateOnFocus: false },
  );
  if (!origin.data || (listed.data === undefined && listed.error === undefined)) return undefined;
  const entry = listed.data ?? undefined;
  const original = origin.data.items.find((item) => item.id === entry?.stockId);
  return {
    parentTitle: origin.data.parentTitle,
    question: original?.text,
    quote: entry?.quote ?? original?.quote,
    lastActivityAt: entry?.lastActivityAt ?? null,
    images: (original?.images ?? []).map((imageId, index) => ({
      url: conversationImageUrl(parent ?? "", imageId),
      alt: `質問の画像 ${index + 1}`,
    })),
  };
}

function openSentQuote(navigation: PhoneNavigation, item: StockItem, seq: number) {
  const target = quoteLocation(item.conversationId, item.quote);
  if (!target) return;
  if (item.quote.kind !== "conversation") {
    navigation.open(target);
    return;
  }
  const [path, query = ""] = navigation.current().split("?");
  const params = new URLSearchParams(query);
  params.delete("tail");
  params.delete("quote");
  params.set("seq", String(seq));
  navigation.replace(`${path}?${params}`);
  navigation.open(`${target}&quote=1`);
}

function quoteLocation(parent: string, quote: Quote): string | null {
  const conversation = `/conversations/${encodeURIComponent(parent)}`;
  if (quote.kind === "conversation") return `${conversation}?seq=${quote.start.seq}`;
  if (quote.kind === "file")
    return `${conversation}/file?${new URLSearchParams({ path: quote.path, line: String(quote.start.line) })}`;
  return null;
}

function firstQuestionImages(events: readonly Event[]): ThreadImage[] {
  const first = events.find((event) => event.type === "user_message");
  if (first?.type !== "user_message") return [];
  return first.payload.images.flatMap((image, index) => {
    const url = conversationImageUrlFromPath(image.path);
    return url ? [{ url, alt: `質問の画像 ${index + 1}` }] : [];
  });
}

function PhoneThreadHead({
  conversation,
  parent,
  navigation,
  head,
  question,
  firstMessageKnown,
  onQuestionOverflow,
}: {
  conversation: PhoneConversation;
  parent: string;
  navigation: PhoneNavigation;
  head: PhoneThreadHeadData | undefined;
  question: string;
  firstMessageKnown: boolean;
  onQuestionOverflow(this: void, overflowing: boolean): void;
}) {
  if (!head) return null;
  const thread = conversation.store.state.data!.conversation;
  const target = head.quote ? quoteLocation(parent, head.quote) : null;
  const images =
    head.images.length || !firstMessageKnown
      ? head.images
      : firstQuestionImages(conversation.store.events);
  return (
    <ThreadHead
      phone
      status={threadStatus(thread)}
      elapsed={threadElapsed(
        { closedAt: thread.closedAt, lastActivityAt: head.lastActivityAt },
        conversation.services.env.now(),
      )}
      question={question}
      images={images}
      observeQuestion={conversation.services.observeOverflow ?? observeOverflow}
      onQuestionOverflow={onQuestionOverflow}
      onOpenImage={(index) => navigation.openViewer(images, index)}
      parentTitle={head.parentTitle}
      quote={head.quote?.text ?? ""}
      action={
        target ? (
          <button
            type="button"
            className="button-content py-2 font-bold whitespace-nowrap text-accent"
            onClick={() => navigation.open(target)}
          >
            元の箇所へ
          </button>
        ) : null
      }
    />
  );
}

const conversationTitle = (data: NonNullable<ConversationStore["state"]["data"]>) =>
  data.conversation.title || "(題名なし)";

export function ConversationScreen({
  id,
  tail,
  focusSeq = null,
  scheduleNew = false,
  services,
  navigation,
  title = conversationTitle,
  parent = null,
  notices,
}: {
  id: string;
  tail: boolean;
  focusSeq?: number | null;
  scheduleNew?: boolean;
  services: PhoneConversationServices;
  navigation: PhoneNavigation;
  title?: (data: NonNullable<ConversationStore["state"]["data"]>) => string;
  parent?: string | null;
  notices?: PhoneNotices;
}) {
  const [conversation] = useState(() => new PhoneConversation(services.store(id), services));
  useSyncExternalStore(conversation.subscribe, conversation.snapshot);
  const {
    data: opening,
    error,
    mutate,
  } = useSWR(
    ["phone-conversation", id, conversation.nonce],
    async () => ({
      ...(await conversation.load(tail && focusSeq === null, focusSeq ?? undefined)),
      focusSeq,
    }),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
    },
  );
  const watch = services.watchTimeline;
  const taskForConversation = services.schedule?.api?.taskForConversation;
  useEffect(() => {
    if (!scheduleNew || !watch || !taskForConversation) return;
    let cancelled = false;
    const off = watch("app", (message) => {
      if (message && message.type !== "schedule_changed") return;
      void taskForConversation(id)
        .then((task) => {
          if (cancelled || !task) return;
          cancelled = true;
          navigation.replace(`/schedule/${encodeURIComponent(task.id)}`);
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [scheduleNew, watch, taskForConversation, id, navigation]);

  if (error && !opening)
    return (
      <>
        {notices?.banner}
        <TopBar title="会話" onBack={navigation.back} />
        <ScreenMessage
          message={
            error instanceof ConversationApiError && error.code === "not_found"
              ? notFoundMessage
              : reason(error)
          }
          navigation={navigation}
          onReload={() => void mutate()}
        />
        {notices?.flash}
      </>
    );
  if (!opening || !conversation.store.state.data)
    return (
      <>
        {notices?.banner}
        <TopBar title="会話" onBack={navigation.back} />
        <p role="status" className="flex-1 p-4 text-[13px] text-muted">
          読み込んでいます
        </p>
        {notices?.flash}
      </>
    );
  return (
    <>
      <ConversationView
        conversation={conversation}
        opening={opening}
        navigation={navigation}
        title={title}
        parent={parent}
        notices={notices}
      />
    </>
  );
}

export const threadTitle = (data: NonNullable<ConversationStore["state"]["data"]>) =>
  `スレッド: ${data.conversation.title.split("\n")[0]}`;

function previewEventHasMatch(
  event: Event,
  asked: readonly string[] | undefined,
  id: string,
  cwd: string,
  terms: readonly string[],
): boolean {
  if (asked) return asked.some((text) => textHasMatch(text, terms));
  if (event.type === "question")
    return event.payload.questions.some(
      (item) =>
        textHasMatch(item.question, terms) ||
        item.options.some((option) => textHasMatch(option.label, terms)),
    );
  return eventLines(event, id, cwd).some(
    (line) => (line.kind === "text" || line.kind === "ask") && textHasMatch(line.text, terms),
  );
}

function PreviewEvent({
  event,
  asked,
  id,
  cwd,
  terms,
  answeredMap,
  retiredPermissions,
  onOpenImages,
}: {
  event: Event;
  asked: readonly string[] | undefined;
  id: string;
  cwd: string;
  terms: readonly string[];
  answeredMap: ReadonlyMap<string, Answers>;
  retiredPermissions: ReadonlySet<number>;
  onOpenImages: OpenImages;
}) {
  if (asked)
    return (
      <div className="mx-4 my-2">
        <AiBullet>
          <Markdown
            text={asked.join("\n\n")}
            imageConversation={id}
            onOpenImages={onOpenImages}
            highlight={terms}
          />
        </AiBullet>
      </div>
    );
  if (event.type === "assistant_text")
    return (
      <div className="mx-4 my-2">
        <AiBullet>
          <Markdown
            text={event.payload.text}
            imageConversation={id}
            onOpenImages={onOpenImages}
            highlight={terms}
          />
        </AiBullet>
      </div>
    );
  if (event.type === "question") {
    const answers = answeredMap.get(event.payload.request_id);
    return (
      <QuestionBlock
        question={event}
        state={answers ? "answered" : "retired"}
        answers={answers ?? {}}
        conversation={null}
        conversationId={id}
        terms={terms}
        onOpenImages={onOpenImages}
      />
    );
  }
  if (event.type === "permission_request" && retiredPermissions.has(event.seq))
    return <Separator text={retiredPermissionText(event)} />;
  const lines = eventLines(event, id, cwd);
  if (lines.length === 0) return null;
  if (lines[0]!.kind === "separator")
    return <Separator text={lines.map((line) => line.text).join(" ")} />;
  if (
    lines[0]!.kind === "speaker" &&
    (lines[0]!.text === "mantra" || lines[0]!.text === "定期タスク")
  ) {
    const body = lines.slice(1).map((line) => line.text);
    return (
      <div className="mx-4 my-2">
        <Tag label={lines[0]!.text} />
        <Markdown
          text={body.join("\n")}
          imageConversation={id}
          onOpenImages={onOpenImages}
          highlight={terms}
        />
      </div>
    );
  }
  if (lines[0]!.band === "you") {
    const body = lines;
    const images = body.flatMap((line) => (line.image ? [line.image] : []));
    const text = body.filter((line) => !line.image);
    const source = text.map((line) => line.text).join("\n");
    return (
      <div className="flex flex-col items-end px-4 py-2">
        {text[0]?.markdown ? (
          <MarkdownBubble
            text={source}
            conversation={id}
            onOpenImages={onOpenImages}
            highlight={terms}
          />
        ) : text.length ? (
          <p className="max-w-[85%] bg-raised px-3 py-2 text-[15px] break-words whitespace-pre-wrap">
            <HighlightedText text={source} terms={terms} />
          </p>
        ) : null}
        {images.length ? (
          <ImageStrip
            images={images}
            numbered
            right
            onOpen={(index) => onOpenImages(images, index)}
          />
        ) : null}
      </div>
    );
  }
  return <Separator text={lines.map((line) => line.text).join(" ")} />;
}

function SearchPreviewBody({
  preview,
  terms,
  onOpenImages,
}: {
  preview: ConversationHistory;
  terms: readonly string[];
  onOpenImages: OpenImages;
}) {
  const id = preview.id ?? "";
  const cwd = preview.cwd;
  const events = useMemo(() => {
    const retracted = new Set(
      preview.events.flatMap((event) => (event.type === "retracted" ? [event.payload.seq] : [])),
    );
    return preview.events.filter((event) => !retracted.has(event.seq));
  }, [preview]);
  const answered = new Map<string, Answers>();
  for (const event of events)
    if (event.type === "answer") answered.set(event.payload.request_id, event.payload.answers);
  const retired = retiredPermissionRequests(events);
  const items = useMemo(
    () => eventItems(events, id, cwd, null, null, new Set()),
    [events, id, cwd],
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const quoting: Quoting = {
    marks: new Map(),
    expanded,
    toggle: (key) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
  const prepared = useMemo(
    () =>
      items.map((item) => {
        const lines = itemLines(item, id, cwd, expanded);
        const indexes = lines.map(() => undefined);
        return { item, lines, indexes };
      }),
    [items, id, cwd, expanded],
  );
  const firstMatch = prepared.findIndex(
    ({ item }) =>
      item.kind === "event" && previewEventHasMatch(item.event, item.asked, id, cwd, terms),
  );
  const scrolled = useRef(false);
  return (
    <div className="max-h-[60vh] overflow-y-auto px-3 py-3 text-[15px] leading-6">
      {prepared.map((entry, index) => {
        const { item } = entry;
        return (
          <div
            key={itemKey(item)}
            ref={
              index === firstMatch
                ? (element) => {
                    if (!element || scrolled.current) return;
                    const mark = element.querySelector("mark");
                    if (mark) {
                      scrolled.current = true;
                      mark.scrollIntoView?.({ block: "start" });
                    }
                  }
                : undefined
            }
          >
            {item.kind === "tools" ? (
              <ToolGroup
                prepared={entry}
                quoting={quoting}
                id={id}
                cwd={cwd}
                arrival={null}
                onOpenImages={onOpenImages}
              />
            ) : (
              <PreviewEvent
                event={item.event}
                asked={item.asked}
                id={id}
                cwd={cwd}
                terms={terms}
                answeredMap={answered}
                retiredPermissions={retired}
                onOpenImages={onOpenImages}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export type SearchPreviewTarget = {
  id: string;
  title: string;
  terms: readonly string[];
};

export function SearchPreviewSheet({
  target,
  load,
  onOpen,
  onClose,
  onOpenImages,
}: {
  target: SearchPreviewTarget;
  load: (id: string, signal?: AbortSignal) => Promise<ConversationHistory>;
  onOpen: () => void;
  onClose: () => void;
  onOpenImages: OpenImages;
}) {
  const { data, error, mutate } = useSWR(["phone-search-preview", target.id], ([, id]) => load(id));
  return (
    <Sheet
      title={target.title}
      onClose={onClose}
      showClose={false}
      action={
        <button
          type="button"
          className="button-content h-11 min-w-11 px-2 text-[15px] font-bold text-accent"
          onClick={onOpen}
        >
          開く
        </button>
      }
    >
      {error ? (
        <div className="flex flex-col items-start gap-2 px-4 py-3 text-[13px]">
          <p role="status" className="text-muted">
            会話の履歴を取得できませんでした
          </p>
          <button
            type="button"
            className="min-h-11 rounded border border-line px-3 text-accent"
            onClick={() => void mutate()}
          >
            再試行
          </button>
        </div>
      ) : !data ? (
        <p role="status" className="p-4 text-[13px] text-muted">
          読み込み中
        </p>
      ) : data.events.length === 0 ? (
        <p className="p-4 text-[13px] text-muted">表示できる発言はありません</p>
      ) : (
        <SearchPreviewBody
          key={target.id}
          preview={data}
          terms={target.terms}
          onOpenImages={onOpenImages}
        />
      )}
    </Sheet>
  );
}
