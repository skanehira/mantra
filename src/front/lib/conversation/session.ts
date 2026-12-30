import { diffKeys, firstKeys, foldedDiff } from "../../buffer/hints";
import type { ActionContext, ActionInfo } from "../../buffer/keymap/registry";
import {
  numberedConversationAction,
  conversationActions,
  conversationCommands,
  timelineStopAction,
} from "./keymap";
import {
  draftReceipt,
  queuedDraftContent,
  queuedStockIds,
  sameDraftReceipt,
  type ConversationDraft,
  type ConversationMessage,
} from "../../../shared/conversation/api";
import { answersChanged, sendsOnConfirm } from "../../../shared/conversation/answers";
import {
  worktreePreparationFailureText,
  worktreePreparingEmptyHint,
} from "../../../shared/workspace/worktree-preparation";
import { expiredStockSendMessage, type Quote, type StockItem } from "../../../shared/stock";
import { sentQuoteHeading, sentQuoteRanges } from "../stock/sent-quotes";
import { conversationSource, makeQuote, type QuoteSource } from "../stock/quote";
import {
  NO_QUOTE_MESSAGE,
  QUOTE_TOO_LONG_MESSAGE,
  REPLY_TOO_LONG_MESSAGE,
  quoteReply,
} from "./quote-reply";
import type { ChangeDesc } from "@codemirror/state";
import {
  commentsFromAnchors,
  hasUnlocatedEdits,
  joinDraftContent,
  queueDraftContent,
  unlocatedConsultationNotice,
  type TimelineAnchor,
} from "../../../shared/progress/draft";
import { consultationContent, mapTimelineAnchors, replaceRange } from "./timeline-draft";
import { consultationPrefix, continueWork } from "../work-actions";
import { changesAgentSettings, endsPartialReply, type Answers } from "../../../shared/events";
import { isLaunchTool, isSubagentRecord } from "../../../shared/conversation/subagents";
import type { ServerMessage } from "../../../shared/ws";
import type { BufferHandle } from "../../buffer/Buffer";
import { QUOTE_FLASH_MS } from "../../buffer/flash";
import type {
  BufferController,
  PastedImage,
  PromptSpec,
  RecordTarget,
} from "../../buffer/controller";
import { withImageModal, type LineInfo } from "../../buffer/line";
import { canPlaceCursor } from "../../buffer/no-cursor";
import type { WorkMonitor } from "./work-monitor";
import type { RecapSession } from "../recap/session";
import type { ShownRead } from "../recap/shown-read";
import { openConversationSettings } from "../../components/conversation/ConversationSettings";
import {
  failedIssuesMessage,
  mergeConversation,
  mergedMessage,
  prMergeConversation,
} from "./merge-approval";
import { registerMergeCommand } from "./merge-command";
import {
  mergeInProgressMessage,
  mergeQueuedMessage,
  mergeWaitingText,
} from "../../../shared/conversation/merge-status";
import { DraftSync, mergePromptImages, sameDraftContent } from "./draft-sync";
import {
  ConversationStore,
  type ArchivedQuestion,
  type ConversationEnvironment,
  type EventApplication,
  type MessageAttempt,
} from "./conversation-store";
import { createConversationActions, type ConversationActions } from "./actions";
import {
  appendCancelledDraft,
  mapCancelledDraft,
  ownsCancelledDraft,
  removeCancelledDraft,
  type CancelledDraft,
} from "./queue-undo";
import { ConversationApiError } from "./api";
import {
  conversationImageUrl,
  eventLines,
  groupedLines,
  historyToolLines,
  retractedMessageSeq,
  resultSummaryId,
  stoppedText,
  retiredPermissionRequests,
  retiredPermissionLine,
  questionDisplayLines,
  splitLines,
  withSentQuotes,
  quoteMoreId,
  type ConversationLine,
  type ResultSource,
  type ToolResultEvent,
} from "./lines";
import { ConversationCompletion } from "./completion";
import { relatedLinkPrefix, relatedTargets } from "./related";
import type {
  ConversationApi,
  DraftContent,
  DraftRequest,
  Event,
  QueueItem,
  Snapshot,
} from "./types";

export type { ConversationEnvironment };
function replyQuoteSource(lines: readonly LineInfo[]): QuoteSource {
  const source = conversationSource(lines);
  if (source.kind !== "conversation") return source;
  return {
    ...source,
    positions: source.positions.map((position, index) =>
      lines[index]?.band === "you" ? undefined : position,
    ),
  };
}
type Block = {
  event: Event;
  lines: LineInfo[];
  shown: LineInfo[];
  source?: ResultSource;
  head?: Block | null;
  layout?: string;
};
type Redraw = { block: Block; previous: number };
type UndoRequest = { message: ConversationMessage; local: DraftSync };
type DeferredDraftSave = {
  local: DraftSync;
  expected?: NonNullable<Snapshot["draft"]>;
  conflicted: boolean;
  saving?: Promise<boolean>;
  pending?: DraftRequest;
  queued?: boolean;
};
type QueueUndo = {
  item: QueueItem;
  draft: CancelledDraft | null;
  pending?: UndoRequest;
  stockRequest?: { clientRequestId: string; expectedAgentRevision?: number };
};
type QueueEdit = {
  item: QueueItem;
  base: DraftContent;
  content: DraftContent;
  head: string;
  tail: string;
  messageId?: string;
  work: Set<Promise<unknown>>;
  judgeRequested: boolean;
  sentByThisTab: boolean;
};
function authoredRange(item: QueueItem): { from: number; to: number } | null {
  const context = item.deliveryContext;
  if (context) {
    const original = context.original?.text ?? "";
    const ranges =
      context.originalRanges ??
      (original && item.text.endsWith(original)
        ? [{ from: item.text.length - original.length, to: item.text.length }]
        : []);
    return ranges.length === 1 ? ranges[0] : null;
  }
  if (!item.stockItemId) return null;
  const lines = item.text.split("\n");
  let body = 1;
  while (body < lines.length && lines[body].startsWith("> ")) body++;
  if (lines[body] === "") body++;
  if (body === lines.length) return null;
  return { from: lines.slice(0, body).join("\n").length + 1, to: item.text.length };
}
function shiftAnchors(anchors: readonly TimelineAnchor[], offset: number): TimelineAnchor[] {
  return anchors.map((anchor) => ({
    ...anchor,
    from: anchor.from + offset,
    to: anchor.to + offset,
    ...("bodyFrom" in anchor ? { bodyFrom: anchor.bodyFrom + offset } : {}),
  }));
}
function queueEdit(item: QueueItem): QueueEdit {
  const whole = queueDraftContent(item);
  const range = authoredRange(item);
  const anchors = whole.timeline_anchors;
  const tracking = {
    work: new Set<Promise<unknown>>(),
    judgeRequested: false,
    sentByThisTab: false,
  };
  if (!range || anchors?.some((anchor) => anchor.from < range.from || anchor.to > range.to))
    return { item, base: whole, content: whole, head: "", tail: "", ...tracking };
  const content = {
    text: item.text.slice(range.from, range.to),
    images: item.images,
    ...(anchors === undefined ? {} : { timeline_anchors: shiftAnchors(anchors, -range.from) }),
  };
  return {
    item,
    base: content,
    content,
    head: item.text.slice(0, range.from),
    tail: item.text.slice(range.to),
    ...tracking,
  };
}
const undoPending =
  "預けた指示を戻しています。対象の編集や送信は、復帰の結果が出てから行ってください。";
const undoConflict = "戻した指示を書きかけの中で確認できません。書きかけはそのまま残しました。";
const retractPending = "送った発言を取り消しています。入力欄は、取り消しの結果が出てから使えます";
const retractNoticeMs = 5_000;
const allowedAnswerImageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const maxAnswerImageBytes = 5 * 1024 * 1024;
const maxAnswerImages = 20;
type AnswerPromptState = {
  questionSeq: number;
  index: number;
  text: string;
  promptId: number;
  splitId: string;
  images: string[];
  baseImages: string[];
  uploads: Map<string, Promise<void>>;
  uploadSequence: number;
};
type SavedLinePosition = {
  seq?: number;
  seqLine?: number;
  seqs?: readonly number[];
  id?: string;
  text: string;
  column: number;
};

function saveLinePosition(
  lines: readonly LineInfo[],
  index: number,
  column: number,
): SavedLinePosition | undefined {
  const line = lines[index];
  if (!line) return undefined;
  return {
    ...(line.seq === undefined ? {} : { seq: line.seq }),
    ...(line.seqLine === undefined ? {} : { seqLine: line.seqLine }),
    ...(line.seqs === undefined ? {} : { seqs: line.seqs }),
    ...(line.id === undefined ? {} : { id: line.id }),
    text: line.text,
    column,
  };
}

function locateLinePosition(
  lines: readonly LineInfo[],
  saved: SavedLinePosition | undefined,
): number | null {
  if (!saved) return null;
  if (saved.seq !== undefined) {
    const exact: number[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.seqs === undefined && line.seq === saved.seq && line.seqLine === saved.seqLine)
        exact.push(index);
    }
    if (exact.length > 0)
      return exact.find((index) => lines[index].text === saved.text) ?? exact[0]!;
    const group = lines.findIndex((line) => line.seqs?.includes(saved.seq!));
    if (group >= 0) return group;
  }
  if (saved.seqs !== undefined && saved.seqs.length > 0) {
    const group = lines.findIndex((line) => line.seqs?.some((seq) => saved.seqs!.includes(seq)));
    if (group >= 0) return group;
  }
  if (saved.id !== undefined) {
    const byId = lines.findIndex((line) => line.id === saved.id);
    if (byId >= 0) return byId;
  }
  return null;
}

export class ConversationSession {
  recap?: RecapSession;
  shownRead?: ShownRead;
  monitor?: WorkMonitor;
  private activeMonitor?: WorkMonitor;
  unreadSeq: number | null = null;
  private tailLines: Record<string, LineInfo[]> = {};
  readonly store: ConversationStore;
  private handle: BufferHandle | null = null;
  private head: LineInfo[] = [];
  private blocks: Block[] = [];
  private readonly firstToolUses = new Map<string, Block>();
  private loadingUnboundHistory = false;
  private openResults = new Set<number>();
  private openGroups = new Set<number>();
  private openDiffs = new Set<number>();
  private resultContents = new Map<number, string>();
  private loadingResults = new Map<number, Promise<string>>();
  private sentQuotes = new Map<number, StockItem[]>();
  private openQuotes = new Set<string>();
  openQuote?: (quote: Quote) => void;
  private subagentSeqs = new Set<number>();
  private recordOwners = new Map<number, string>();
  openSubagent?: (agentId: string, record?: RecordTarget) => void;
  private removers: (() => void)[] = [];
  private removeRecordOpener: (() => void) | null = null;
  private removeUnfoldedLines: (() => void) | null = null;
  private finishingDraft = false;
  private readonly draftWrites = new Set<Promise<boolean>>();
  private cancelSave: (() => void) | null = null;
  private message: MessageAttempt | null = null;
  private undo: QueueUndo | null = null;
  private sent: {
    clientId: string;
    acceptedSeq?: number;
    after: number;
    responseReceivedAt: number;
    targetSeq?: number;
    responseDate?: number;
    agentRevision: number;
    retried: boolean;
    available: boolean;
    order: number;
  } | null = null;
  private retractableNotice = "";
  private readonly defaultBranches = new Map<string, string>();
  private readonly defaultBranchLoading = new Set<string>();
  private cancelRetractNotice: (() => void) | null = null;
  private retracting = false;
  private deferredDraftSave: DeferredDraftSave | null = null;
  private queueOperation = false;
  private queueEditing: QueueEdit | null = null;
  private readonly queueEdits = new Set<QueueEdit>();
  private heldDraftNotice: string | null = null;
  private readonly uploads = new Set<Promise<unknown>>();
  private readonly mainPrompts = new WeakMap<PromptSpec["close"], string[] | undefined>();
  private readonly queueEditWatchers = new Set<() => void>();
  private viewConnection: symbol | null = null;
  private autoOpenPending = false;
  private eventsLoaded = false;
  private emptyHintText: string | null = null;
  readonly id: string;
  readonly api: ConversationApi;
  private readonly actions: ConversationActions;
  readonly controller: BufferController;
  private env: ConversationEnvironment;
  readonly clock: Pick<ConversationEnvironment, "now" | "schedule">;
  private permissionBinding?: {
    seq: number;
    requestId: string;
    remove(): void;
  };
  private readonly questionRemovers: (() => void)[] = [];
  private merging = false;
  private answerPrompt: AnswerPromptState | undefined;
  private answerConfirmation: { questionSeq: number; dismiss: () => void } | undefined;
  private readonly view: "conversation" | "stock-thread";
  private readonly completion: ConversationCompletion;
  constructor(
    id: string,
    api: ConversationApi,
    controller: BufferController,
    env: ConversationEnvironment,
    {
      initial,
      view = "conversation",
      completion = new ConversationCompletion(api, env),
    }: {
      initial?: Snapshot;
      view?: "conversation" | "stock-thread";
      completion?: ConversationCompletion;
    } = {},
  ) {
    this.id = id;
    this.api = api;
    this.actions = createConversationActions(api);
    this.controller = controller;
    this.env = env;
    this.clock = {
      now: () => env.now(),
      schedule: (callback, ms) => env.schedule(callback, ms),
    };
    this.store = new ConversationStore(id, api, env, {
      initial,
      hooks: {
        adopt: (data, preserveDraft, readVersion) => this.adopt(data, preserveDraft, readVersion),
        event: (event, owner, archived) => this.applyEvent(event, owner, archived),
        rebuild: (applications) => this.rebuildBlocks(applications),
        agentChanged: (revision) => {
          this.dismissRetiredAnswers(revision, "回答する質問が変わりました。読み直してください。");
          if (this.store.question && !this.question) {
            this.installQuestionActions();
            this.refreshTail();
          }
        },
        received: () => {
          this.updateRetractable();
          this.recap?.received();
          this.shownRead?.received(this.store.receivedThrough());
        },
        delta: () => this.showReply(),
        changed: () =>
          void this.refresh().catch((error: unknown) =>
            this.controller.notify(this.reason(error), "error"),
          ),
      },
    });
    this.view = view;
    this.completion = completion;
  }
  private get state() {
    return this.store.state;
  }
  private set state(value: { data: Snapshot | null; version: number }) {
    this.store.state = value;
  }
  private get draft(): DraftSync {
    return this.store.draft;
  }
  private set draft(value: DraftSync) {
    this.store.draft = value;
  }
  private get events(): Event[] {
    return this.store.events;
  }
  private get online(): boolean {
    return this.store.online;
  }
  private get question() {
    const question = this.store.question;
    return question && question.seq > this.store.latestAgentRevision ? question : null;
  }
  get snapshot() {
    return this.store.snapshot;
  }
  get workingSnapshot() {
    return this.store.workingSnapshot;
  }
  get subscribeWorking() {
    return this.store.subscribeWorking;
  }
  get subscribe() {
    return this.store.subscribe;
  }
  private emit(): void {
    this.store.emit();
  }
  async load(current?: () => boolean, throughSeq?: number): Promise<string> {
    if (this.handle === null && this.blocks.length === 0) this.loadingUnboundHistory = true;
    try {
      if (!(await this.store.read(current, throughSeq))) return this.id;
    } finally {
      if (this.loadingUnboundHistory) {
        this.loadingUnboundHistory = false;
        this.restyle();
      }
    }
    this.eventsLoaded = true;
    this.refreshTail();
    this.recap?.loaded(this.state.data!, this.events);
    (this.activeMonitor ?? this.monitor)?.loaded();
    this.autoOpenPrompt();
    this.emit();
    return this.id;
  }
  async loadOlder(): Promise<boolean> {
    if (!this.store.hasOlder || this.store.isLoadingOlder) return false;
    try {
      await this.store.loadOlder();
      return true;
    } catch {
      this.controller.notify("前の記録を読み込めませんでした。もう一度読み込んでください", "error");
      return false;
    }
  }
  async ensureAllLoaded(): Promise<void> {
    try {
      while (this.store.hasOlder) await this.store.loadOlder();
    } catch (error) {
      this.controller.notify(this.reason(error), "error");
      throw error;
    }
  }
  private committedLines(): LineInfo[] {
    return [...this.head, ...this.blocks.flatMap((block) => block.shown)];
  }
  private rebuildBlocks(applications: readonly EventApplication[]): void {
    const data = this.state.data;
    if (!data) return;
    const before = this.handle?.position?.();
    const previous = this.committedLines();
    const cursorAt = before ? saveLinePosition(previous, before.line, before.column) : undefined;
    const topAt = before ? saveLinePosition(previous, before.topLine, 0) : undefined;
    const cwd = data.conversation.cwd;
    const blocks: Block[] = [];
    const firstToolUses = new Map<string, Block>();
    const recordOwners = new Map<number, string>();
    const subagentSeqs = new Set<number>();
    const retired = retiredPermissionRequests(this.events);
    for (const { event, owner, archived } of applications) {
      if (owner !== null) recordOwners.set(event.seq, owner);
      for (const archivedQuestion of archived) {
        const question = archivedQuestion.question;
        const lines = questionDisplayLines(
          question,
          archivedQuestion.answers ?? {},
          archivedQuestion.answers ? "answered" : "retired",
          this.id,
          (urls, index, descriptions) =>
            this.controller.openImageModal(urls, index, "image", descriptions),
        );
        const block: Block = { event: question, lines, shown: [] };
        if (archivedQuestion.chronological) {
          const index = blocks.findIndex((entry) => entry.event.seq > question.seq);
          if (index >= 0) blocks.splice(index, 0, block);
          else blocks.push(block);
        } else blocks.push(block);
      }
      if (isSubagentRecord(event, owner)) {
        subagentSeqs.add(event.seq);
        continue;
      }
      if (event.type === "question") continue;
      let source: ResultSource | undefined;
      if (event.type === "tool_result") {
        const use = firstToolUses.get(event.payload.tool_use_id);
        const follows =
          use !== undefined && blocks.findLast((block) => block.lines.length > 0) === use;
        if (use?.event.type === "tool_use") {
          use.lines = this.toolUseLines(use.event, cwd, event);
          source = { use: use.event, follows };
        } else source = { follows };
      }
      const lines = this.hidesOpening(event)
        ? []
        : event.type === "diff"
          ? this.diffLines(event, cwd, this.openDiffs.has(event.seq))
          : event.type === "tool_result"
            ? this.resultLines(event, source!)
            : event.type === "tool_use"
              ? this.toolUseLines(event, cwd, null)
              : event.type === "permission_request" && retired.has(event.seq)
                ? [retiredPermissionLine(event)]
                : this.messageLines(event, cwd);
      const block: Block = { event, lines, shown: [], ...(source ? { source } : {}) };
      blocks.push(block);
      if (event.type === "tool_use" && !firstToolUses.has(event.payload.tool_use_id))
        firstToolUses.set(event.payload.tool_use_id, block);
    }
    const related = data.relatedConversations ?? [];
    if (related.length) {
      const targets = relatedTargets(related, this.events);
      for (const block of blocks) {
        const extra = targets.get(block.event.seq);
        if (extra?.length)
          block.lines = [
            ...block.lines.filter((line) => !line.id?.startsWith(relatedLinkPrefix)),
            ...extra,
          ];
      }
    }
    this.blocks = blocks;
    this.firstToolUses.clear();
    for (const [key, value] of firstToolUses) this.firstToolUses.set(key, value);
    this.recordOwners.clear();
    for (const [key, value] of recordOwners) this.recordOwners.set(key, value);
    this.subagentSeqs.clear();
    for (const seq of subagentSeqs) this.subagentSeqs.add(seq);
    this.restyle();
    const next = this.committedLines();
    let same = 0;
    while (
      same < previous.length &&
      same < next.length &&
      JSON.stringify(previous[previous.length - 1 - same]) ===
        JSON.stringify(next[next.length - 1 - same])
    )
      same += 1;
    const clearHint = this.emptyHintText !== null && next.length > 0;
    if (clearHint) this.emptyHintText = null;
    if (!clearHint && same === previous.length && next.length >= previous.length) {
      const prefix = next.slice(0, next.length - previous.length);
      if (prefix.length > 0) this.handle?.prepend(prefix);
    } else {
      const cursorLine = locateLinePosition(next, cursorAt);
      const topLine = locateLinePosition(next, topAt);
      this.handle?.replaceAll(next, {
        ...(cursorLine !== null && cursorAt
          ? { position: { line: cursorLine, column: cursorAt.column } }
          : {}),
        ...(topLine !== null ? { topLine } : {}),
      });
    }
    this.installQuestionActions();
    for (const block of blocks)
      if (block.event.type === "diff") this.installDiffAction(block.event.seq);
    this.refreshTail();
    this.emit();
  }

  private adopt(data: Snapshot, preserveDraft: boolean, readVersion: number): void {
    const previousRevision = this.store.expectedAgentRevision ?? 0;
    const previousDraft = this.state.data?.draft;
    this.state = { ...this.state, data };
    if ((data.conversation.agentRevision ?? 0) > previousRevision)
      this.completion.agentChanged(this.id);
    this.updateRetractable();
    const result =
      preserveDraft || this.undo?.pending
        ? { replaced: false, notice: null }
        : this.draft.receive(data.draft, readVersion);
    if (result.notice && this.queueEditing) this.heldDraftNotice = result.notice;
    else if (result.notice) this.controller.notify(result.notice);
    const active = this.splitPrompt();
    if (active?.prompt.scope === this.id) {
      const { prompt, promptId, splitId } = active;
      const binding = prompt.draftBinding;
      if (
        (binding?.kind === "message" || binding?.kind === "finish") &&
        result.notice &&
        !result.replaced
      )
        this.controller.syncPromptSource(
          previousDraft?.text ?? "",
          data.draft?.text ?? "",
          true,
          splitId,
        );
      if (binding?.kind === "queue" && this.queueEditing?.item.id === binding.itemId) {
        const item = data.queue.find((value) => value.id === binding.itemId);
        if (item) this.syncQueueSource(this.queueEditing, item, splitId);
      }
      const answer = this.answerPrompt;
      if (answer && answer.promptId === promptId && answer.questionSeq === this.question?.seq) {
        const remote = this.answersForCurrentQuestion()[answer.index];
        const text = remote?.text ?? "";
        this.controller.syncPromptSource(answer.text, text, false, splitId);
        answer.text = text;
        if (this.question?.payload.source === "ask_developer") {
          const remoteImages = remote?.images ?? [];
          const merged = mergePromptImages(answer.baseImages, answer.images, remoteImages);
          if (
            merged.length !== answer.images.length ||
            merged.some((image, index) => image !== answer.images[index])
          ) {
            answer.images = merged;
            this.syncAnswerPrompt(answer);
          }
          answer.baseImages = [...remoteImages];
        }
      }
    }
    this.syncDraftPrompt({ replaceText: result.replaced });
    for (const editing of this.queueEdits)
      if (!data.queue.some((item) => item.id === editing.item.id)) editing.judgeRequested = true;
    this.settleQueueEdits();
    this.syncRelatedLines();
    this.refreshTail();
    this.emit();
  }
  private syncRelatedLines(): void {
    const related = this.state.data?.relatedConversations ?? [];
    const hasExisting = this.blocks.some((block) =>
      block.lines.some((line) => line.id?.startsWith(relatedLinkPrefix)),
    );
    if (related.length === 0 && !hasExisting) return;
    const targets = relatedTargets(related, this.events);
    const changed: Block[] = [];
    for (const block of this.blocks) {
      const base = block.lines.filter((line) => !line.id?.startsWith(relatedLinkPrefix));
      const next = [...base, ...(targets.get(block.event.seq) ?? [])];
      const before = block.lines;
      if (
        next.length === before.length &&
        next.every(
          (line, index) =>
            line === before[index] ||
            (line.text === before[index].text &&
              line.id === before[index].id &&
              line.target?.url === before[index].target?.url),
        )
      )
        continue;
      block.lines = next;
      changed.push(block);
    }
    if (!changed.length || this.loadingUnboundHistory) return;
    const from = Math.min(...changed.map((block) => this.blocks.indexOf(block)));
    for (const block of changed) block.layout = undefined;
    this.relayout(from, new Set(changed));
    if (this.view === "stock-thread") this.emit();
  }
  refresh(preserveDraft = false, current?: () => boolean): Promise<void> {
    return this.store.refresh(preserveDraft, current);
  }

  settleRefresh(current: () => boolean): Promise<void> {
    return this.store.settleRefresh(current);
  }
  private mainSplitId?: string;
  get splitId(): string | undefined {
    return this.mainSplitId;
  }
  connect(monitor = this.monitor, splitId?: string): () => void {
    this.mainSplitId = splitId ?? this.controller.snapshot().splitId;
    this.viewConnection = Symbol();
    this.removers.push(this.controller.onKeymapChange(() => this.updateKeyHints()));
    const main = this.view === "conversation";
    const oldPrompt = this.controller.options.prompt?.bind(this.controller.options);
    const removePrompt = main
      ? undefined
      : this.controller.registerWindowPrompt(this.view, () =>
          this.state.data ? this.openablePrompt() : undefined,
        );
    const removeSplitPrompt = main
      ? this.controller.registerSplitPrompt(this.mainSplitId, () => this.openablePrompt())
      : undefined;
    if (main) {
      this.controller.options.prompt = () =>
        this.mainSplitId === this.controller.splitWindows.focused
          ? this.openablePrompt()
          : undefined;
      this.removers.push(this.controller.subscribe(() => this.syncEmptyHint()));
      this.autoOpenPending = true;
      this.autoOpenPrompt();
    }
    this.activeMonitor = monitor;
    const disconnectMonitor = main
      ? (monitor?.connect(this.mainSplitId) ?? this.registerStop(this.mainSplitId))
      : undefined;
    if (!main) {
      this.bindAction(conversationActions.stop, () => this.stopAgent());
      this.removers.push(
        this.controller.registerActionInterceptor("stock.instruct", {
          views: [this.view],
          run: (context) => {
            this.quoteForReply(context);
            return true;
          },
        }),
      );
    }
    this.bindAction(
      {
        ...conversationActions.resume,
        menuTarget: this.menuTarget(conversationActions.resume.name),
      },
      async () => {
        await this.actions.resume(this.id);
        await this.refresh();
      },
    );
    this.bindAction(
      {
        ...conversationActions.retryWorktree,
        menuTarget: this.menuTarget(conversationActions.retryWorktree.name),
      },
      async () => {
        await this.actions.retryWorktree(this.id);
        await this.refresh();
      },
    );
    this.bindAction(conversationActions.settings, () => {
      if (this.state.data) openConversationSettings(this.store, this.controller);
    });
    this.bindAction(
      {
        ...conversationActions.merge,
        menuTarget: this.menuTarget(conversationActions.merge.name),
      },
      () => this.requestMerge(),
    );
    this.bindAction(
      {
        ...conversationActions.prMerge,
        menuTarget: this.menuTarget(conversationActions.prMerge.name),
      },
      () => this.requestPrMerge(),
    );
    this.bindAction(
      {
        ...conversationActions.sendQueue,
        menuTarget: this.menuTarget(conversationActions.sendQueue.name),
      },
      async () => {
        this.requireUndoResult();
        try {
          await this.actions.sendQueue(this.id, this.env.id(), this.store.expectedAgentRevision);
        } catch (error) {
          await this.store.syncAgentOnConflict(error);
          throw error;
        }
        await this.refresh();
      },
    );
    this.bindAction(conversationActions.deleteItem, () => this.deleteQueue());
    this.bindAction(conversationActions.editItem, () => this.editQueue());
    this.bindAction(conversationActions.undoItem, () =>
      this.sent?.available && this.controller.latestUndo(this.sent.order)
        ? this.retractSent(this.sent)
        : this.undoQueue(),
    );
    this.bindAction(conversationActions.expandDiff, () => this.fold(false));
    this.bindAction(conversationActions.collapseDiff, () => this.fold(true));
    if (this.blocks.length) this.updateKeyHints();
    for (const { event } of this.blocks)
      if (event.type === "diff") this.installDiffAction(event.seq);
    this.syncPermissionActions();
    this.bindAction(conversationActions.answered, () => {
      this.controller.notify("この質問には、回答を送ってあります");
    });
    if (main) {
      this.removers.push(
        registerMergeCommand({
          controller: this.controller,
          splitId: this.mainSplitId,
          stage: () => this.state.data?.currentStage,
          merging: () => this.state.data?.merge?.state === "merging",
          queued: () => this.state.data?.merge?.state === "queued",
          merge: () => this.requestMerge(),
        }),
      );
      this.removers.push(
        this.controller.commands.register(
          {
            ...conversationCommands.images,
            run: async (args) => {
              if (args.join(" ") !== "clear") throw new Error("使い方: :images clear");
              const prompt = this.controller.snapshot().prompt;
              if (!prompt?.clearImages)
                throw new Error("画像を貼れる入力欄を開いてから使ってください");
              await prompt.clearImages();
            },
          },
          this.mainSplitId,
        ),
      );
    }
    this.installQuestionActions();
    const disconnectRecap = this.recap?.connect();
    const hideRead = this.shownRead?.show(this.receivedThrough());
    const hideCompletion = this.completion.show(this.id);
    return () => {
      hideCompletion();
      this.autoOpenPending = false;
      this.viewConnection = null;
      this.syncPermissionActions();
      this.dismissRetiredAnswers(Infinity);
      this.questionRemovers.splice(0).forEach((remove) => remove());
      disconnectRecap?.();
      hideRead?.();
      disconnectMonitor?.();
      if (this.activeMonitor === monitor) this.activeMonitor = undefined;
      this.cancelSave?.();
      const prompt = this.controller.snapshot().prompt;
      const keptQueueEdit =
        this.view === "stock-thread" &&
        prompt?.scope === this.id &&
        prompt?.draftBinding?.kind === "queue" &&
        this.controller.right.current === null;
      const ownsFocusedPrompt =
        this.mainSplitId === undefined || this.controller.isActiveHost(this.mainSplitId);
      if (
        !keptQueueEdit &&
        ownsFocusedPrompt &&
        (this.ownsPrompt() ||
          (main &&
            prompt?.scope === undefined &&
            prompt?.label !== "質問" &&
            prompt?.verb !== "ストックする"))
      )
        this.controller.closePrompt();
      if (this.draft.dirty()) void this.saveDraft();
      if (main) this.controller.options.prompt = oldPrompt;
      removeSplitPrompt?.();
      if (main) this.mainSplitId = undefined;
      removePrompt?.();
      this.detachBuffer();
      this.removers.splice(0).forEach((remove) => remove());
    };
  }
  detachBuffer(): void {
    this.handle = null;
    this.removeRecordOpener?.();
    this.removeRecordOpener = null;
    this.removeUnfoldedLines?.();
    this.removeUnfoldedLines = null;
  }
  queueEditPending(): boolean {
    return (
      this.queueEditing !== null || [...this.queueEdits].some((editing) => editing.work.size > 0)
    );
  }
  onQueueEditChange(listener: () => void): () => void {
    this.queueEditWatchers.add(listener);
    return () => {
      this.queueEditWatchers.delete(listener);
    };
  }
  registerStop(splitId = this.mainSplitId): () => void {
    const unbind = this.controller.actions.register(
      {
        ...timelineStopAction,
        run: () => this.stopAgent(),
      },
      splitId,
    );
    const unregister = this.controller.commands.register(
      {
        ...conversationCommands.stop,
        run: () => this.controller.run("agent.stop"),
      },
      splitId,
    );
    return () => {
      unbind();
      unregister();
    };
  }
  private quoteForReply(context: ActionContext): void {
    if (this.controller.snapshot().prompt?.scope === this.id) return;
    const lines = this.controller.windowLines(context.window);
    const selection = context.selection ?? {
      mode: "line" as const,
      ranges: [{ line: context.line, from: 0, to: lines[context.line]?.text.length ?? 0 }],
    };
    const quote = makeQuote(
      replyQuoteSource(lines),
      lines.map((line) => line.text),
      selection,
    );
    if (!quote) {
      this.controller.notify(NO_QUOTE_MESSAGE, "error");
      return;
    }
    const result = quoteReply(quote.text, this.draft.content().text);
    if (!result.ok) {
      this.controller.notify(
        result.reason === "quote_too_long"
          ? QUOTE_TOO_LONG_MESSAGE
          : result.reason === "reply_too_long"
            ? REPLY_TOO_LONG_MESSAGE
            : NO_QUOTE_MESSAGE,
        "error",
      );
      return;
    }
    this.editDraft(result.text);
    this.controller.openPrompt(this.prompt());
  }
  private async stopAgent(): Promise<void> {
    await this.actions.stop(this.id);
    await this.refresh();
  }
  private async cancelQuestion(): Promise<void> {
    await this.actions.cancelQuestion(this.id);
    await this.refresh();
  }
  private installDiffAction(seq: number): void {
    if (!this.viewConnection || this.view !== "conversation") return;
    this.bindAction(numberedConversationAction(`conversation.diff.${seq}`)!, () =>
      this.expandDiff(seq, true),
    );
  }
  private menuTarget(action: string, seq?: number, requestId?: string): string {
    const button =
      action === conversationActions.confirmAnswers.name
        ? conversationActions.sendAnswers.name
        : action;
    return JSON.stringify([this.id, seq, requestId, button]);
  }
  private syncPermissionActions(): void {
    const connection = this.viewConnection;
    const permission = connection && this.store.pendingPermission();
    if (
      this.permissionBinding?.seq === permission?.seq &&
      this.permissionBinding?.requestId === permission?.requestId
    )
      return;
    this.permissionBinding?.remove();
    this.permissionBinding = undefined;
    if (!permission) return;
    const { seq, requestId } = permission;
    const remove = (["allow", "deny"] as const).map((decision) =>
      this.registerConversationAction(
        {
          ...conversationActions[decision],
          menuTarget: this.menuTarget(conversationActions[decision].name, seq, requestId),
        },
        async () => {
          const pending = this.store.pendingPermission();
          if (
            this.viewConnection !== connection ||
            pending?.seq !== seq ||
            pending.requestId !== requestId
          )
            return;
          await this.actions.answerPermission(this.id, requestId, decision);
          await this.refresh();
        },
      ),
    );
    this.permissionBinding = { seq, requestId, remove: () => remove.forEach((unbind) => unbind()) };
  }
  private bindAction(
    info: ActionInfo & { menuTarget?: string },
    run: (context: ActionContext) => void | Promise<void>,
    confirm?: string,
  ): void {
    this.removers.push(this.registerConversationAction(info, run, confirm));
  }
  private registerConversationAction(
    info: ActionInfo & { menuTarget?: string },
    run: (context: ActionContext) => void | Promise<void>,
    confirm?: string,
  ): () => void {
    return this.view === "conversation"
      ? this.controller.actions.register(
          { ...info, run, ...(confirm ? { confirm } : {}) },
          this.mainSplitId,
        )
      : this.controller.registerActionInterceptor(info.name, {
          views: [this.view],
          menuTarget: info.menuTarget,
          run: async (ctx) => {
            if (confirm) this.controller.confirm(confirm, ctx, () => run(ctx));
            else await run(ctx);
            return true;
          },
        });
  }
  eventRecords(): Event[] {
    return this.events;
  }
  shownInBody(seq: number): boolean {
    return !this.subagentSeqs.has(seq);
  }
  bodySeqFrom(seq: number): number | null {
    if (this.shownInBody(seq)) return seq;
    return (
      this.blocks.find((block) => block.event.seq > seq && block.lines.length)?.event.seq ?? null
    );
  }
  private withUnread(lines: LineInfo[]): LineInfo[] {
    const index = lines.findIndex((line) => line.seq === this.unreadSeq && canPlaceCursor(line));
    return index < 0
      ? lines
      : [
          ...lines.slice(0, index),
          { kind: "separator", text: "ここから未読" },
          ...lines.slice(index),
        ];
  }
  searchLines(): LineInfo[] {
    const cwd = this.state.data!.conversation.cwd;
    return [
      ...this.blocks.flatMap((block) => {
        const summary = block.head === block ? block.shown.filter((line) => line.seqs) : [];
        if (block.event.type === "diff")
          return [...summary, ...eventLines(block.event, this.id, cwd, true)];
        if (block.event.type === "user_message" && block.lines.length)
          return this.messageLines(block.event, cwd, true);
        const hidden = block.head ? !this.openGroups.has(block.head.event.seq) : false;
        if (
          block.event.type !== "tool_result" ||
          (this.openResults.has(block.event.seq) && !hidden)
        )
          return [...summary, ...block.lines];
        const id = resultSummaryId(block.event.seq);
        return [
          ...summary,
          ...(this.openResults.has(block.event.seq)
            ? block.lines.filter((line) => line.id === id)
            : block.lines),
          ...eventLines(block.event, this.id, cwd, true, block.source).filter(
            (line) => line.seqLine !== undefined,
          ),
        ];
      }),
      ...["reply", "question", "queue"].flatMap((part) => this.tailLines[part] ?? []),
    ];
  }
  bodyLines(): LineInfo[] {
    return [
      ...this.head,
      ...this.blocks.flatMap((block) => block.shown),
      ...["reply", "question", "queue"].flatMap((part) => this.tailLines[part] ?? []),
    ];
  }
  private setTail(part: "reply" | "question" | "queue", lines: LineInfo[]): void {
    const next = part === "question" ? this.withUnread(lines) : lines;
    if (
      part === "question" &&
      next.length &&
      JSON.stringify(next) === JSON.stringify(this.tailLines[part])
    )
      return;
    this.tailLines[part] = next;
    this.handle?.setTail(
      part,
      this.tailLines[part],
      part === "reply" ? this.store.replyBreaks : undefined,
    );
  }
  hasQuestion = (): boolean => this.question !== null;
  private emptyConversation(): boolean {
    return (
      !this.store.hasOlder &&
      !this.blocks.some((block) => block.lines.length > 0) &&
      !this.question &&
      !this.state.data?.queue.length
    );
  }
  private conversationPromptOpen(): boolean {
    const active = this.splitPrompt();
    return active?.prompt.scope === this.id && active.prompt.draftBinding?.kind === "message";
  }
  private emptyHint(): LineInfo | null {
    const open = firstKeys(this.controller.entries(), "normal", "prompt.open");
    const key = open && !this.conversationPromptOpen() ? open : null;
    const preparation = this.state.data?.worktreePreparation?.state;
    if (preparation === "failed") return null;
    return {
      kind: "note",
      text:
        preparation === "preparing"
          ? worktreePreparingEmptyHint(key)
          : `${key ? `${key} で` : ""}指示を書いて送ると、AI が作業を始めます。`,
    };
  }
  private syncEmptyHint(): void {
    if (this.view !== "conversation") return;
    if (!this.emptyConversation() || this.tailLines.reply?.length) {
      if (this.emptyHintText !== null && this.blocks.length === 0)
        this.handle?.replace(this.head.length, this.head.length + 1, []);
      this.emptyHintText = null;
      return;
    }
    const hint = this.emptyHint();
    if (hint === null) {
      if (this.emptyHintText !== null && this.blocks.length === 0)
        this.handle?.replace(this.head.length, this.head.length + 1, []);
      this.emptyHintText = null;
      return;
    }
    if (this.emptyHintText === hint.text) return;
    this.emptyHintText = hint.text;
    this.handle?.replace(this.head.length, this.head.length + 1, [hint]);
  }
  private autoOpenPrompt(): void {
    if (!this.autoOpenPending || this.view !== "conversation" || !this.eventsLoaded) return;
    if (!this.state.data) return;
    this.autoOpenPending = false;
    const splitId = this.mainSplitId ?? this.controller.splitWindows.focused;
    if (
      this.state.data.conversation.kind !== "chat" ||
      !this.emptyConversation() ||
      this.controller.splitPromptsFor(splitId)
    )
      return;
    const active = this.controller.hostActive(splitId);
    const origin = active === "tree" || active === "side" ? active : "main";
    const spec = this.openablePrompt();
    if (spec) this.controller.openPrompt(spec, origin, splitId);
  }
  private updateKeyHints() {
    if (this.emptyConversation() && !this.tailLines.reply?.length) {
      const hint = this.emptyHint();
      if (hint === null) {
        if (this.emptyHintText !== null)
          this.handle?.replace(this.head.length, this.head.length + 1, []);
        this.emptyHintText = null;
        return;
      }
      this.emptyHintText = hint.text;
      this.handle?.replace(this.head.length, this.head.length + 1, [hint]);
      return;
    }
    this.emptyHintText = null;
    const changed = new Set<Block>();
    for (const block of this.blocks) {
      if (block.lines.some((line) => line.quoteCard?.part === "more") && this.state.data) {
        block.lines = this.messageLines(block.event, this.state.data.conversation.cwd);
        changed.add(block);
        continue;
      }
      if (
        block.event.type !== "diff" ||
        !block.lines.some((line) => line.kind === "menu") ||
        !this.state.data
      )
        continue;
      block.lines = this.diffLines(block.event, this.state.data.conversation.cwd, false);
      changed.add(block);
    }
    if (changed.size) {
      this.relayout(0, changed);
      this.syncRelatedLines();
      if (this.view === "stock-thread") this.emit();
    }
  }
  bind = (handle: BufferHandle, openAtTail = false): void => {
    this.loadingUnboundHistory = false;
    this.handle = handle;
    this.tailLines = {};
    this.removeRecordOpener ??= this.controller.registerRecordOpener(this.view, (seq, seqLine) =>
      this.openRecord(seq, seqLine),
    );
    this.removeUnfoldedLines ??= this.controller.registerUnfoldedLines(this.view, () =>
      this.state.data ? this.searchLines() : [],
    );
    this.restyle();
    const hint = this.view === "conversation" && this.emptyConversation() ? this.emptyHint() : null;
    const body: LineInfo[] =
      this.view === "stock-thread" || !this.emptyConversation()
        ? this.blocks.flatMap((block) => block.shown)
        : hint === null
          ? []
          : [hint];
    this.emptyHintText =
      this.view === "conversation" && this.emptyConversation() && body[0]
        ? String(body[0].text)
        : null;
    handle.replaceAll([...this.head, ...body]);
    this.refreshTail();
    if (this.recap) this.recap.bound(handle);
    else if (openAtTail && this.state.data?.conversation.runState === "working")
      handle.jumpTo(Math.max(0, this.bodyLines().length - 1), { remember: false });
  };
  private layout(from: number, redraw: ReadonlySet<Block> = new Set()): Redraw[] {
    let start = Math.min(from, this.blocks.length);
    while (start > 0 && !this.separatesGroups(this.blocks[start - 1])) start -= 1;
    const placed = groupedLines(
      this.blocks.slice(start),
      this.unreadSeq,
      (seq) => this.openGroups.has(seq),
      (seq) => this.toggleGroup(seq),
    );
    const changed: Redraw[] = [];
    placed.forEach(({ lines, head }, offset) => {
      const index = start + offset;
      const block = this.blocks[index];
      const summary = head === block ? lines[0] : undefined;
      const layout = `${head === null ? "plain" : summary ? `head:${summary.text}:${summary.seqs!.join(",")}` : lines.length ? "open" : "hidden"}`;
      block.head = head;
      if (block.layout === layout && !redraw.has(block)) return;
      block.layout = layout;
      changed.push({ block, previous: block.shown.length });
      block.shown = this.withUnread(lines);
    });
    return changed;
  }
  private separatesGroups(block: Block): boolean {
    return block.lines.length > 0 && block.head === null;
  }
  private draw(changes: readonly Redraw[]): void {
    if (!this.handle) return;
    for (const { block, previous } of changes) {
      const from = this.blockOffset(this.blocks.indexOf(block));
      this.handle.replace(from, from + previous, block.shown);
    }
  }
  private relayout(from: number, redraw: ReadonlySet<Block> = new Set()): void {
    this.draw(this.layout(from, redraw));
  }
  private restyle(): void {
    for (const block of this.blocks) block.layout = undefined;
    this.layout(0);
  }
  private append(event: Event, lines: LineInfo[], clearReply = false, source?: ResultSource): void {
    if (this.blocks.length === 0 || (this.emptyHintText !== null && lines.length > 0)) {
      this.handle?.replaceAll(this.head);
      this.emptyHintText = null;
    }
    const block: Block = {
      event,
      lines,
      shown: [],
      ...(source ? { source } : {}),
    };
    this.blocks.push(block);
    if (event.type === "tool_use" && !this.firstToolUses.has(event.payload.tool_use_id))
      this.firstToolUses.set(event.payload.tool_use_id, block);
    if (this.loadingUnboundHistory) return;
    this.draw(
      this.layout(this.blocks.length - 1, new Set([block])).filter(
        (change) => change.block !== block,
      ),
    );
    this.handle?.append(block.shown, clearReply ? ["reply"] : []);
  }
  private blockOffset(index: number): number {
    return this.blocks
      .slice(0, index)
      .reduce((sum, block) => sum + block.shown.length, this.head.length);
  }
  private insertBlock(index: number, event: Event, lines: LineInfo[]): void {
    const split = this.blocks[index]?.head;
    if (split && this.openGroups.has(split.event.seq)) {
      const rest = this.blocks
        .slice(index)
        .find((block) => block.head === split && block.lines.length > 0);
      if (rest) this.openGroups.add(rest.event.seq);
    }
    const block: Block = { event, lines, shown: [] };
    this.blocks.splice(index, 0, block);
    if (!this.loadingUnboundHistory) this.relayout(index, new Set([block]));
  }
  private showOpening = false;
  private hidesOpening(event: Event): boolean {
    return (
      !this.showOpening &&
      this.view === "stock-thread" &&
      event.type === "user_message" &&
      event.payload.origin === "stock" &&
      this.events.find((record) => record.type === "user_message") === event
    );
  }
  showOpeningQuestion(show: boolean): void {
    if (show === this.showOpening) return;
    this.showOpening = show;
    const block = this.blocks.find(
      (entry) => entry.event.type === "user_message" && entry.event.payload.origin === "stock",
    );
    const data = this.state.data;
    if (
      !block ||
      !data ||
      this.blocks.find((entry) => entry.event.type === "user_message") !== block
    )
      return;
    this.replaceBlock(
      block,
      this.hidesOpening(block.event)
        ? []
        : this.withImageOpeners(eventLines(block.event, this.id, data.conversation.cwd)),
    );
    this.emit();
  }
  private replaceBlock(block: Block, lines: LineInfo[]): void {
    block.lines = lines;
    if (!this.loadingUnboundHistory) this.relayout(this.blocks.indexOf(block), new Set([block]));
  }
  private toggleGroup(seq: number): void {
    if (!this.openGroups.delete(seq)) this.openGroups.add(seq);
    this.relayout(this.blocks.findIndex((block) => block.event.seq === seq));
    if (this.view === "stock-thread") this.emit();
  }
  private openGroupOf(block: Block): boolean {
    const head = block.head;
    if (!head || this.openGroups.has(head.event.seq)) return false;
    this.toggleGroup(head.event.seq);
    return true;
  }
  receiveEvent(event: Event): void {
    this.store.receiveEvent(event);
  }
  receivedThrough(): number {
    return this.store.receivedThrough();
  }
  private applyEvent(event: Event, owner: string | null, archived: readonly ArchivedQuestion[]) {
    if (owner !== null) this.recordOwners.set(event.seq, owner);
    if (changesAgentSettings(event.type)) {
      const retired = retiredPermissionRequests(this.events);
      for (const block of this.blocks) {
        if (block.event.type !== "permission_request" || !retired.has(block.event.seq)) continue;
        this.replaceBlock(block, [retiredPermissionLine(block.event)]);
      }
    }
    const retracted = retractedMessageSeq(event);
    if (retracted !== null) {
      const sent = this.blocks.find(
        (block) => block.event.seq === retracted && block.event.type === "user_message",
      );
      if (sent) this.replaceBlock(sent, []);
    }
    if (isSubagentRecord(event, owner)) {
      this.subagentSeqs.add(event.seq);
      this.emit();
      return;
    }
    archived.forEach((question) => this.archiveQuestion(question));
    if (event.type === "question") {
      this.installQuestionActions();
      this.refreshTail();
      this.emit();
      return;
    }
    const data = this.state.data;
    if (!data) return;
    let source: ResultSource | undefined;
    if (event.type === "tool_result") {
      const use = this.firstToolUses.get(event.payload.tool_use_id);
      const follows =
        use !== undefined && this.blocks.findLast((block) => block.lines.length > 0) === use;
      if (use?.event.type === "tool_use") {
        this.replaceBlock(use, this.toolUseLines(use.event, data.conversation.cwd, event));
        source = { use: use.event, follows };
      } else source = { follows };
    }
    if (event.type === "diff") this.installDiffAction(event.seq);
    this.append(
      event,
      this.hidesOpening(event)
        ? []
        : event.type === "diff"
          ? this.diffLines(event, data.conversation.cwd, false)
          : event.type === "tool_result"
            ? this.resultLines(event, source!)
            : event.type === "tool_use"
              ? this.toolUseLines(event, data.conversation.cwd, null)
              : this.messageLines(event, data.conversation.cwd),
      endsPartialReply(event),
      source,
    );
    this.syncRelatedLines();
    this.refreshTail();
    if (retracted !== null) this.syncEmptyHint();
    this.emit();
  }
  private toolUseLines(
    event: Extract<Event, { type: "tool_use" }>,
    cwd: string,
    result: ToolResultEvent | null,
  ): LineInfo[] {
    const lines = historyToolLines(event, this.id, cwd, result);
    if (!isLaunchTool(event.payload.name)) return lines;
    const id = event.payload.tool_use_id;
    return lines.map((line) => ({ ...line, open: () => this.openLaunch(id) }));
  }
  subagentStarted(id: string): boolean {
    return [...this.recordOwners.values()].includes(id);
  }
  private openLaunch(id: string): void {
    if (!this.subagentStarted(id))
      this.controller.notify("このツールの実行では、サブエージェントが始まっていません");
    else this.openSubagent?.(id);
  }
  private subagentOf(seq: number): string | undefined {
    return this.subagentSeqs.has(seq) ? this.recordOwners.get(seq) : undefined;
  }
  private launchInBody(agent: string): Block | undefined {
    let current: string | undefined = agent;
    const seen = new Set<string>();
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const id: string = current;
      const launch = this.events.find(
        (event) => event.type === "tool_use" && event.payload.tool_use_id === id,
      );
      if (!launch) return undefined;
      const block = this.blocks.find((block) => block.event === launch);
      if (block) return block;
      current = this.recordOwners.get(launch.seq);
    }
    return undefined;
  }
  private withImageOpeners(lines: ConversationLine[]): LineInfo[] {
    return withImageModal(lines, (urls, index) => this.controller.openImageModal(urls, index));
  }
  private archiveQuestion({ question, answers, chronological, cancelled }: ArchivedQuestion): void {
    this.dismissRetiredAnswers(
      question.seq,
      cancelled
        ? undefined
        : answers
          ? "この質問には、回答を送ってあります"
          : "回答する質問が変わりました。読み直してください。",
    );
    this.installQuestionActions();
    this.setTail("question", []);
    const lines = questionDisplayLines(
      question,
      answers ?? {},
      answers ? "answered" : "retired",
      this.id,
      (urls, index, descriptions) =>
        this.controller.openImageModal(urls, index, "image", descriptions),
    );
    const index = chronological
      ? this.blocks.findIndex((block) => block.event.seq > question.seq)
      : -1;
    if (index < 0) {
      this.append(question, lines);
      return;
    }
    this.insertBlock(index, question, lines);
  }
  delta(text: string): void {
    this.store.appendReply(text);
  }
  private showReply(): void {
    if (!this.blocks.length || this.emptyHintText !== null) {
      this.handle?.replaceAll(this.head);
      this.emptyHintText = null;
    }
    this.refreshTail();
  }
  private installQuestionActions(): void {
    if (!this.viewConnection) return;
    this.questionRemovers.splice(0).forEach((remove) => remove());
    const question = this.question;
    if (!question) return;
    const register = (info: ActionInfo, run: (context: ActionContext) => void | Promise<void>) =>
      this.questionRemovers.push(
        this.registerConversationAction(
          {
            ...info,
            views: [this.view],
            menuTarget: this.menuTarget(info.name, question.seq, question.payload.request_id),
          },
          run,
        ),
      );
    register(conversationActions.sendAnswers, async (context) => {
      await this.sendAnswers(context);
    });
    register(conversationActions.confirmAnswers, async (context) => {
      await this.sendAnswers(context);
    });
    register(conversationActions.cancelQuestion, () => this.cancelQuestion());
    question.payload.questions.forEach((item, index) => {
      item.options.forEach((option, choice) =>
        register(
          numberedConversationAction(`conversation.choice.${index}.${choice}`)!,
          async (context) => {
            if (sendsOnConfirm(question.payload)) {
              const prompt = await this.answerPromptContent(question.seq);
              const current = this.answersForCurrentQuestion();
              const base = prompt
                ? {
                    ...current,
                    [prompt.index]: {
                      choices: current[prompt.index]?.choices ?? [],
                      text: prompt.text,
                      ...(prompt.images.length ? { images: prompt.images } : {}),
                    },
                  }
                : current;
              const answer = base[index] ?? { choices: [], text: null };
              const next = { ...base, [index]: { ...answer, choices: [option.label] } };
              if (!(await this.saveAnswers(question.seq, next))) return;
              if (await this.sendAnswers(context, next, question.seq)) {
                if (prompt) this.closeAnswerPrompt(question.seq, prompt.promptId);
              }
              return;
            }
            const current = this.answersForCurrentQuestion();
            const answer = current[index] ?? { choices: [], text: null };
            const choices = answer.choices.includes(option.label)
              ? answer.choices.filter((label) => label !== option.label)
              : item.multi_select
                ? [...answer.choices, option.label]
                : [option.label];
            await this.saveAnswers(question.seq, { ...current, [index]: { ...answer, choices } });
          },
        ),
      );
      register(numberedConversationAction(`conversation.answer.${index}`)!, (context) => {
        const current = this.answersForCurrentQuestion()[index];
        const initialText = current?.text ?? "";
        const imageAllowed = question.payload.source === "ask_developer";
        const images = imageAllowed ? [...(current?.images ?? [])] : [];
        const splitId = this.promptSplitId();
        const answerState: AnswerPromptState = {
          questionSeq: question.seq,
          index,
          text: initialText,
          promptId: 0,
          splitId,
          images,
          baseImages: [...images],
          uploads: new Map(),
          uploadSequence: 0,
        };
        const sync = () => this.syncAnswerPrompt(answerState);
        const paste = (files: File[]) => {
          if (!imageAllowed) return;
          for (const file of files) {
            if (!allowedAnswerImageTypes.includes(file.type) || file.size > maxAnswerImageBytes) {
              this.controller.notify("画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです", "error");
              return;
            }
            if (answerState.images.length >= maxAnswerImages) {
              this.controller.notify("画像は 1 問に 20 枚までです", "error");
              return;
            }
            const uploadId = `upload:${++answerState.uploadSequence}`;
            let resolveUpload!: () => void;
            const uploadPromise = new Promise<void>((resolve) => {
              resolveUpload = resolve;
            });
            answerState.uploads.set(uploadId, uploadPromise);
            answerState.images.push(uploadId);
            sync();
            void this.api
              .upload(this.id, file)
              .then(({ image }) => {
                if (!answerState.uploads.delete(uploadId)) return;
                const position = answerState.images.indexOf(uploadId);
                if (position >= 0) answerState.images[position] = image.id;
                if (this.answerPrompt === answerState) sync();
              })
              .catch((error: unknown) => {
                if (!answerState.uploads.delete(uploadId)) return;
                answerState.images = answerState.images.filter((id) => id !== uploadId);
                if (this.answerPrompt === answerState) {
                  sync();
                  this.controller.notify(this.reason(error), "error");
                }
              })
              .finally(resolveUpload);
          }
        };
        const removeImage = (id: string) => {
          if (!answerState.images.includes(id)) return;
          answerState.uploads.delete(id);
          answerState.images = answerState.images.filter((image) => image !== id);
          sync();
        };
        const clearImages = () => {
          answerState.uploads.clear();
          answerState.images = [];
          sync();
        };
        this.controller.openPrompt(
          {
            label: `Q${index + 1} への回答`,
            target: this.state.data!.conversation.title,
            verb: "決める",
            shell: {},
            scope: this.id,
            initialText,
            ...(imageAllowed
              ? {
                  allowEmpty: true,
                  imageTogether: true,
                  images: images.length,
                  pastedImages: this.answerPastedImages(answerState),
                  removeImage,
                  clearImages,
                  paste,
                }
              : {}),
            submit: async (text) => {
              if (this.controller.busy(context.window)) return false;
              let refused: string | null = null;
              let sent = true;
              await this.controller.runMenu(context.window, async () => {
                while (answerState.uploads.size)
                  await Promise.allSettled(answerState.uploads.values());
                const nextImages = [...answerState.images];
                if (!text.trim() && nextImages.length === 0) {
                  refused = imageAllowed
                    ? "回答を書くか、画像を貼ってください"
                    : "内容が空です。書いてから送ってください";
                  return;
                }
                const latest = this.answersForCurrentQuestion();
                const nextAnswers = {
                  ...latest,
                  [index]: {
                    choices: latest[index]?.choices ?? [],
                    text,
                    ...(nextImages.length ? { images: nextImages } : {}),
                  },
                };
                if (
                  (await this.saveAnswers(question.seq, nextAnswers)) &&
                  sendsOnConfirm(question.payload)
                )
                  sent = await this.sendAnswers(context, nextAnswers, question.seq);
              });
              if (refused) {
                this.controller.notify(refused, "error");
                return false;
              }
              return sent;
            },
            close: () => {
              answerState.uploads.clear();
              if (this.answerPrompt === answerState) this.answerPrompt = undefined;
            },
          },
          undefined,
          splitId,
        );
        answerState.promptId = this.controller.snapshot().promptId;
        this.answerPrompt = answerState;
      });
    });
  }
  private dismissRetiredAnswers(through: number, reason?: string): void {
    const prompt = this.answerPrompt;
    if (prompt && prompt.questionSeq <= through) {
      const current = this.controller.snapshot();
      if (current.prompt && current.promptId === prompt.promptId) {
        this.controller.closePrompt();
        if (reason) this.controller.notify(reason, "error");
      }
      this.answerPrompt = undefined;
    }
    const confirmation = this.answerConfirmation;
    if (confirmation && confirmation.questionSeq <= through) {
      confirmation.dismiss();
      this.answerConfirmation = undefined;
    }
  }
  private answersForCurrentQuestion(): Answers {
    return this.store.pendingAnswers();
  }
  private async saveAnswers(questionSeq: number, answers: Answers): Promise<boolean> {
    if (this.question?.seq !== questionSeq)
      throw new Error("回答する質問が変わりました。読み直してください。");
    if (!this.state.data) return false;
    const pendingAnswers = await this.actions.saveAnswers(this.id, questionSeq, answers);
    if (this.question?.seq !== questionSeq) return false;
    this.state.data = { ...this.state.data, pendingAnswers };
    this.refreshTail();
    this.emit();
    return true;
  }
  private async answerPromptContent(
    questionSeq: number,
  ): Promise<{ index: number; promptId: number; text: string; images: string[] } | null> {
    const answer = this.answerPrompt;
    if (!answer || answer.questionSeq !== questionSeq) return null;
    const state = this.controller.snapshot();
    if (
      answer.promptId !== state.promptId ||
      state.prompt === null ||
      state.prompt.scope !== this.id
    )
      return null;
    while (answer.uploads.size) await Promise.allSettled(answer.uploads.values());
    if (this.answerPrompt !== answer) return null;
    const current = this.controller.snapshot();
    if (current.promptId !== answer.promptId || current.prompt?.scope !== this.id) return null;
    return {
      index: answer.index,
      promptId: answer.promptId,
      text: this.controller.promptText(answer.splitId),
      images: [...answer.images],
    };
  }
  private closeAnswerPrompt(questionSeq: number, promptId: number): void {
    const answer = this.answerPrompt;
    if (!answer || answer.questionSeq !== questionSeq || answer.promptId !== promptId) return;
    if (this.controller.snapshot().promptId === promptId)
      this.controller.closePrompt(undefined, undefined, true, answer.splitId);
  }
  private confirmAnswerSend(
    context: ActionContext,
    questionSeq: number,
    missing: number,
    answers: Answers,
  ): void {
    this.answerConfirmation = {
      questionSeq,
      dismiss: this.controller.confirm(
        `答えていない質問が ${missing} 件あります。このまま送りますか?`,
        context,
        async () => {
          await this.sendAnswers(context, answers, questionSeq);
        },
      ),
    };
  }
  private async sendAnswers(
    context: ActionContext,
    confirmedAnswers?: Answers,
    questionSeq = this.question?.seq,
  ): Promise<boolean> {
    if (questionSeq === undefined) return false;
    const question = this.question;
    if (question?.seq !== questionSeq)
      throw new Error("回答する質問が変わりました。読み直してください。");
    const answerPrompt = this.answerPrompt;
    const promptState = this.controller.snapshot();
    if (
      confirmedAnswers === undefined &&
      answerPrompt &&
      answerPrompt.questionSeq === questionSeq &&
      answerPrompt.promptId === promptState.promptId &&
      promptState.prompt?.scope === this.id &&
      answerPrompt.uploads.size > 0
    ) {
      while (answerPrompt.uploads.size) await Promise.allSettled(answerPrompt.uploads.values());
      if (this.question?.seq !== questionSeq)
        throw new Error("回答する質問が変わりました。読み直してください。");
      const text = this.controller.promptText(answerPrompt.splitId);
      const images = [...answerPrompt.images];
      if (text.trim() || images.length) {
        const current = this.answersForCurrentQuestion();
        await this.saveAnswers(questionSeq, {
          ...current,
          [answerPrompt.index]: {
            choices: current[answerPrompt.index]?.choices ?? [],
            text,
            ...(images.length ? { images } : {}),
          },
        });
        answerPrompt.text = text;
        answerPrompt.baseImages = [...images];
      }
    }
    const answers = confirmedAnswers ?? this.answersForCurrentQuestion();
    const count = Object.values(answers).filter(
      (answer) => answer.choices.length || answer.text?.trim() || (answer.images?.length ?? 0) > 0,
    ).length;
    if (!count) {
      this.controller.notify("回答がまだありません。選択肢を選ぶか、回答を書いてください", "error");
      return false;
    }
    const missing = question.payload.questions.length - count;
    if (missing && !confirmedAnswers) {
      this.confirmAnswerSend(context, questionSeq, missing, answers);
      return false;
    }
    const viewConnection = this.viewConnection;
    try {
      await this.actions.sendAnswers(this.id, questionSeq, confirmedAnswers);
      return true;
    } catch (error) {
      if (
        !(error instanceof ConversationApiError) ||
        (error.code !== "unanswered_questions" && error.code !== answersChanged.code)
      )
        throw error;
      const stillCurrent = () =>
        viewConnection !== null &&
        this.viewConnection === viewConnection &&
        this.question?.seq === questionSeq;
      if (!stillCurrent()) return false;
      try {
        await this.refresh(false, stillCurrent);
      } catch (readError) {
        if (stillCurrent()) throw readError;
        return false;
      }
      if (stillCurrent()) this.controller.notify(answersChanged.message, "error");
      return false;
    }
  }
  private refreshTail(): void {
    const data = this.state.data;
    if (!data) return;
    this.setTail(
      "reply",
      this.store.reply
        ? this.store.reply
            .split("\n")
            .map((text): LineInfo => ({ kind: "text", text, markdown: true, band: "ai" }))
        : [],
    );
    const question = this.question;
    const questionLines = question
      ? questionDisplayLines(
          question,
          this.answersForCurrentQuestion(),
          "pending",
          this.id,
          (urls, index, descriptions) =>
            this.controller.openImageModal(urls, index, "image", descriptions),
        ).map((line) =>
          line.action
            ? {
                ...line,
                menuTarget: this.menuTarget(line.action, question.seq, question.payload.request_id),
              }
            : line,
        )
      : [];
    this.syncPermissionActions();
    const permission = this.store.pendingPermission();
    if (permission) {
      const title = splitLines({
        kind: "ask",
        text: `許可の確認: ${permission.toolName}(${permission.summary})`,
        seq: permission.seq,
        band: "ai",
      }).map((line, seqLine) => ({ ...line, seqLine }));
      questionLines.push(...title);
      const choices = ["allow", "deny"] as const;
      for (const [index, decision] of choices.entries()) {
        const action = conversationActions[decision];
        questionLines.push({
          kind: "menu",
          text: action.label,
          action: action.name,
          menuTarget: this.menuTarget(action.name, permission.seq, permission.requestId),
          seq: permission.seq,
          seqLine: title.length + index,
        });
      }
    }
    this.setTail("question", questionLines);
    const preparation = data.worktreePreparation ?? null;
    const blockedPreparation =
      preparation !== null && preparation.state !== "ready" && !data.conversation.ended
        ? preparation
        : null;
    const queued = [...data.queue]
      .sort((a, b) => a.position - b.position)
      .map((item): LineInfo => ({
        kind: "queued",
        text: `届く前の指示: ${item.text.split("\n")[0]}`,
        id: `queue:${item.id}`,
      }));
    if (data.queue.length && !this.working() && blockedPreparation === null)
      queued.push({
        kind: "menu",
        text: "届く前の指示を送る",
        action: conversationActions.sendQueue.name,
        menuTarget: this.menuTarget(conversationActions.sendQueue.name),
      });
    const { runState, stopReason, resetsAt, ended } = data.conversation;
    if (
      ["failed", "usage_limited"].includes(runState) ||
      (runState === "stopped" && stopReason === "restarted")
    ) {
      if (!this.events.some((event) => event.type === "stopped"))
        queued.push({
          kind: "note",
          text: stoppedText(stopReason ?? "error", undefined, resetsAt, ended),
          tone: "wait",
        });
      queued.push({
        kind: "menu",
        text: runState === "usage_limited" && !ended ? "いま再開する" : "再開する",
        action: conversationActions.resume.name,
        menuTarget: this.menuTarget(conversationActions.resume.name),
      });
    }
    if (data.conversation.kind === "chat") {
      const merge = data.merge ?? null;
      const prMerge = data.prMerge ?? null;
      const title = data.conversation.title || "(題名なし)";
      if (merge?.state === "merged") {
        const defaultBranch = this.ensureDefaultBranch(data.conversation.projectId);
        if (defaultBranch !== undefined)
          queued.push({
            kind: "note",
            text: mergedMessage(title, defaultBranch),
            tone: "muted",
          });
        if (merge.failedIssues.length)
          queued.push({
            kind: "note",
            text: failedIssuesMessage(merge.failedIssues),
            tone: "wait",
          });
      } else if (!data.conversation.ended) {
        if (merge?.state === "queued") {
          queued.push({
            kind: "note",
            text: mergeWaitingText(merge.position),
            tone: "muted",
            status: true,
          });
        } else if (merge?.state === "failed") {
          queued.push({ kind: "note", text: merge.error, tone: "wait", alert: true });
          queued.push({
            kind: "menu",
            text: "もう一度マージする",
            action: conversationActions.merge.name,
            menuTarget: this.menuTarget(conversationActions.merge.name),
            main: true,
          });
        } else if (merge === null) {
          if (prMerge?.state === "waiting_human") {
            queued.push({
              kind: "note",
              text: prMerge.reason ?? "",
              tone: "wait",
              alert: true,
            });
            if (data.currentStage === "pr" && prMerge.number !== null) {
              queued.push({
                kind: "menu",
                text: "もう一度 PR のマージを続ける",
                action: conversationActions.prMerge.name,
                menuTarget: this.menuTarget(conversationActions.prMerge.name),
                main: true,
              });
            } else {
              queued.push({
                kind: "menu",
                text: "マージ",
                action: conversationActions.merge.name,
                menuTarget: this.menuTarget(conversationActions.merge.name),
                main: true,
              });
              queued.push({
                kind: "menu",
                text: "PRマージ",
                action: conversationActions.prMerge.name,
                menuTarget: this.menuTarget(conversationActions.prMerge.name),
                main: true,
              });
            }
          } else if (prMerge === null && data.currentStage === "merge_approval") {
            queued.push({
              kind: "menu",
              text: "マージ",
              action: conversationActions.merge.name,
              menuTarget: this.menuTarget(conversationActions.merge.name),
              main: true,
            });
            queued.push({
              kind: "menu",
              text: "PRマージ",
              action: conversationActions.prMerge.name,
              menuTarget: this.menuTarget(conversationActions.prMerge.name),
              main: true,
            });
          }
        }
      }
    }
    const preparationPrefix: LineInfo[] = [];
    if (blockedPreparation?.state === "failed") {
      preparationPrefix.push({
        kind: "note",
        text: worktreePreparationFailureText(blockedPreparation.error),
        tone: "wait",
        alert: true,
      });
      preparationPrefix.push({
        kind: "menu",
        text: "worktree を作り直す",
        action: conversationActions.retryWorktree.name,
        menuTarget: this.menuTarget(conversationActions.retryWorktree.name),
        main: true,
      });
    }
    const firstEvent = this.events[0];
    const scheduleStarted =
      data.conversation.firstEventOrigin !== undefined
        ? data.conversation.firstEventOrigin === "schedule"
        : firstEvent?.type === "user_message" && firstEvent.payload.origin === "schedule";
    const preparationNotice: LineInfo[] =
      !data.conversation.ended &&
      preparation?.state === "ready" &&
      preparation.notice &&
      (this.events.length === 0 || scheduleStarted)
        ? [{ kind: "note", text: preparation.notice, tone: "muted" }]
        : [];
    this.setTail("queue", [...preparationPrefix, ...queued, ...preparationNotice]);
    this.syncEmptyHint();
  }
  private ensureDefaultBranch(projectId: string): string | undefined {
    const known = this.defaultBranches.get(projectId);
    if (known !== undefined) return known;
    if (typeof this.api.projectSettings !== "function") return undefined;
    if (!this.defaultBranchLoading.has(projectId)) {
      this.defaultBranchLoading.add(projectId);
      void this.api
        .projectSettings(projectId)
        .then((project) => {
          this.defaultBranches.set(projectId, project.defaultBranch);
          this.refreshTail();
        })
        .catch(() => undefined)
        .finally(() => this.defaultBranchLoading.delete(projectId));
    }
    return undefined;
  }
  private requestMerge(): void {
    const data = this.state.data;
    if (!data || this.merging) return;
    if (data.merge?.state === "merging") {
      this.controller.notify(mergeInProgressMessage, "error");
      return;
    }
    if (data.merge?.state === "queued") {
      this.controller.notify(mergeQueuedMessage, "error");
      return;
    }
    if (data.currentStage !== "merge_approval") {
      this.controller.notify("この会話はマージ承認の工程ではありません。", "error");
      return;
    }
    this.merging = true;
    void mergeConversation({
      api: this.api,
      id: this.id,
      controller: this.controller,
      refresh: async () => {
        await this.refresh();
        return this.state.data?.merge ?? null;
      },
    }).finally(() => {
      this.merging = false;
    });
  }
  private requestPrMerge(): void {
    const data = this.state.data;
    if (!data || this.merging) return;
    if (data.merge?.state === "merging") {
      this.controller.notify(mergeInProgressMessage, "error");
      return;
    }
    if (data.merge?.state === "queued") {
      this.controller.notify(mergeQueuedMessage, "error");
      return;
    }
    const prMerge = data.prMerge ?? null;
    if (prMerge !== null && prMerge.state !== "waiting_human") return;
    if (prMerge === null && data.currentStage !== "merge_approval") {
      this.controller.notify("この会話はマージ承認の工程ではありません。", "error");
      return;
    }
    this.merging = true;
    void prMergeConversation({
      api: this.api,
      id: this.id,
      controller: this.controller,
      refresh: async () => {
        await this.refresh();
        return this.state.data?.prMerge ?? null;
      },
    }).finally(() => {
      this.merging = false;
    });
  }
  private working(): boolean {
    return this.store.working();
  }
  openReviewPrompt(stockIds: string[]): boolean {
    if (!this.state.data || this.controller.snapshot().prompt) return false;
    this.controller.openPrompt(this.prompt(stockIds));
    return true;
  }

  private sortedQueue(): QueueItem[] {
    return [...(this.state.data?.queue ?? [])].sort((a, b) => a.position - b.position);
  }
  private promptChrome(stockIds?: string[]): Partial<PromptSpec> {
    const editing = this.queueEditing;
    const queue = this.sortedQueue();
    if (editing) {
      const index = queue.findIndex((item) => item.id === editing.item.id);
      const older = index > 0;
      return {
        shell: { reserved: editing.head.length + editing.tail.length },
        itemId: editing.item.id,
        label: `預けた指示を直す (${index + 1} / ${queue.length} 件目)`,
        verb: "直す",
        escHint: "閉じる (直した内容は残る)",
        interruptVerb: this.working()
          ? "AI を止めて届く前の指示をすぐ送る"
          : "届く前の指示をすぐ送る",
        prev: older ? (text) => this.moveQueueEdit(text, -1) : undefined,
        prevHint: older ? "前の指示へ" : undefined,
        next: (text) => this.moveQueueEdit(text, 1),
        draftBinding: { kind: "queue", itemId: editing.item.id },
        closeWithRight: false,
        images: editing.content.images.length,
        pastedImages: this.pastedImages(editing.content.images),
      };
    }
    const recall = stockIds === undefined && queue.length > 0;
    return {
      shell: {},
      label: this.view === "stock-thread" ? "返信" : "指示",
      verb: "送る",
      escHint: undefined,
      interruptVerb: this.working() ? "AI を止めてすぐ送る" : undefined,
      prev: recall ? () => this.recallQueue() : undefined,
      prevHint: recall ? "届く前の指示を直す" : undefined,
      next: undefined,
      draftBinding: { kind: "message" },
      closeWithRight: this.view === "stock-thread",
      images: this.draft.content().images.length,
      pastedImages: this.pastedImages(this.draft.content().images),
    };
  }
  private openablePrompt(): PromptSpec | undefined {
    if (!this.retracting) return this.prompt();
    this.controller.notify(retractPending, "error");
    return undefined;
  }
  private prompt(stockIds?: string[]): PromptSpec {
    const content = this.queueEditing?.content ?? this.draft.content();
    const close = (text: string) => {
      if (this.queueEditing) this.closeQueueEdit(text);
      else this.closeDraftPrompt(text);
    };
    this.mainPrompts.set(close, stockIds);
    return {
      label: "",
      verb: "",
      ...this.promptChrome(stockIds),
      target: `${this.view === "stock-thread" ? "スレッド: " : ""}${this.state.data!.conversation.title || "(題名なし)"}${stockIds === undefined ? "" : ` (ストックの指示 ${stockIds.length} 件と一緒に送る)`}`,
      scope: this.id,
      initialText: content.text,
      removeImage: (id) => this.removeImage(id),
      clearImages: () => this.clearImages(),
      completion: this.completion.spec(this.id),
      allowEmpty: true,
      allowChange: (text, edits) =>
        this.queueEditing !== null || this.allowUndoEdit({ ...this.draft.content(), text }, edits),
      change: (text, edits) => {
        if (this.queueEditing) this.editQueueContent({ text }, edits);
        else this.editDraft(text, undefined, edits);
      },
      submit: (text) =>
        this.queueEditing ? this.finishQueueEdit(text) : this.send(text, false, stockIds),
      interrupt: (text) =>
        this.queueEditing ? this.sendEditedQueue(text) : this.send(text, true, stockIds),
      close,
      paste: (files) => {
        void this.paste(files).catch((error: unknown) =>
          this.controller.notify(this.reason(error), "error"),
        );
      },
    };
  }
  private closeDraftPrompt(text: string): void {
    if (text !== this.draft.content().text) this.editDraft(text);
    void this.saveDraft();
    if ((text || this.draft.content().images.length) && this.undo?.pending)
      this.controller.notify("書きかけは預け直しが確定したあとに保存します。");
  }
  private async recallQueue(): Promise<void> {
    this.requireUndoResult();
    if (!this.online) throw new Error("サーバーにつながりません");
    const promptId = this.controller.snapshot().promptId;
    if (!(await this.saveDraft())) return;
    if (this.controller.snapshot().promptId !== promptId || this.queueEditing) return;
    const item = this.sortedQueue().at(-1);
    if (!item) return;
    this.heldDraftNotice = null;
    this.showQueueEdit(item);
  }
  private beginQueueEdit(item: QueueItem): void {
    const editing =
      [...this.queueEdits].find((editing) => editing.item.id === item.id) ?? queueEdit(item);
    this.queueEditing = editing;
    this.queueEdits.add(editing);
  }
  private finishQueueEditing(editing: QueueEdit): void {
    if (this.queueEditing === editing) this.queueEditing = null;
    this.queueEdits.delete(editing);
  }
  private showQueueEdit(item: QueueItem): void {
    this.beginQueueEdit(item);
    this.controller.showPromptItem(
      { ...this.promptChrome(), unsent: undefined },
      this.queueEditing!.content.text,
      this.promptSplitId(),
    );
    this.settleQueueEdits();
  }
  private showDraftPrompt(): void {
    this.controller.showPromptItem(
      { ...this.promptChrome(), unsent: undefined },
      this.draft.content().text,
      this.promptSplitId(),
    );
  }
  private editQueueContent(
    next: Partial<DraftContent>,
    edits?: ChangeDesc,
    editing = this.queueEditing!,
  ): void {
    const previous = editing.content;
    const text = next.text ?? previous.text;
    const anchors = previous.timeline_anchors;
    editing.content = {
      text,
      images: next.images ?? previous.images,
      ...(anchors === undefined
        ? {}
        : {
            timeline_anchors: mapTimelineAnchors(
              anchors,
              previous.text,
              text,
              edits ?? replaceRange(previous.text, text),
            ),
          }),
    };
    if (editing.content.images !== previous.images && this.queueEditing === editing)
      this.controller.patchPrompt(
        {
          images: editing.content.images.length,
          pastedImages: this.pastedImages(editing.content.images),
        },
        this.promptSplitId(),
      );
  }
  private syncQueueSource(
    editing: QueueEdit,
    item: QueueItem,
    splitId = this.promptSplitId(),
  ): void {
    const next = queueEdit(item);
    const base = editing.base;
    if (
      sameDraftContent(next.content, base) &&
      editing.head === next.head &&
      editing.tail === next.tail
    )
      return;
    const merged = {
      ...(editing.content.text === base.text ? next.content : editing.content),
      images: mergePromptImages(base.images, editing.content.images, next.content.images),
    };
    if (!sameDraftContent(merged, editing.content)) editing.content = merged;
    editing.base = next.content;
    editing.item = item;
    editing.head = next.head;
    editing.tail = next.tail;
    this.controller.syncPromptSource(base.text, next.content.text, false, splitId);
  }
  private syncQueueText(editing: QueueEdit, text: string): void {
    if (this.queueEditing === editing && text !== editing.content.text)
      this.editQueueContent({ text });
  }
  private holdQueueEdit<T>(editing: QueueEdit, work: Promise<T>): Promise<T> {
    editing.work.add(work);
    const settled = () => {
      editing.work.delete(work);
      this.settleQueueEdits();
    };
    void work.then(settled, settled);
    return work;
  }
  private saveQueueEdit(editing: QueueEdit): Promise<boolean> {
    return this.holdQueueEdit(editing, this.putQueueEdit(editing));
  }
  private async putQueueEdit(editing: QueueEdit): Promise<boolean> {
    const content = editing.content;
    if (sameDraftContent(content, editing.base)) return true;
    if (!content.text.trim() && !content.images.length) {
      const remove = firstKeys(this.controller.entries(), "normal", "item.delete");
      throw new Error(
        "内容が空です。" +
          (remove
            ? `取り消すときは、届く前の指示の行で ${remove === "d d" ? "dd" : remove} を押してください`
            : ""),
      );
    }
    if (hasUnlocatedEdits(content)) throw new Error(unlocatedConsultationNotice);
    try {
      const edited = (await this.api.editQueue(this.id, editing.item.id, {
        ...content,
        text: editing.head + content.text + editing.tail,
        ...(content.timeline_anchors === undefined
          ? {}
          : { timeline_anchors: shiftAnchors(content.timeline_anchors, editing.head.length) }),
      })) as { queueItem?: QueueItem } | undefined;
      editing.base = content;
      const queueItem = edited?.queueItem;
      if (queueItem?.id === editing.item.id && this.state.data) {
        editing.item = queueItem;
        this.store.supersedeFetches();
        this.state = {
          ...this.state,
          data: {
            ...this.state.data,
            queue: this.state.data.queue.map((item) =>
              item.id === queueItem.id ? queueItem : item,
            ),
          },
        };
        this.refreshTail();
        this.emit();
      }
      return true;
    } catch (error) {
      if (error instanceof ConversationApiError && error.status === 404) {
        await this.refresh().catch((error: unknown) =>
          this.controller.notify(this.reason(error), "error"),
        );
        return false;
      }
      throw error;
    }
  }
  private settleQueueEdits(): void {
    for (const editing of this.queueEdits) {
      if (editing.work.size) continue;
      if (!editing.judgeRequested) this.releaseQueueEdit(editing);
      else if (!this.queueOperation) this.judgeQueueEdit(editing);
    }
    this.queueEditWatchers.forEach((listener) => listener());
  }
  private releaseQueueEdit(editing: QueueEdit): void {
    if (editing !== this.queueEditing && sameDraftContent(editing.content, editing.base))
      this.queueEdits.delete(editing);
  }
  private judgeQueueEdit(editing: QueueEdit): void {
    editing.judgeRequested = false;
    if (this.state.data?.queue.some((item) => item.id === editing.item.id)) {
      this.releaseQueueEdit(editing);
      return;
    }
    const showing = this.queueEditing === editing;
    this.finishQueueEditing(editing);
    if (sameDraftContent(editing.content, editing.base))
      this.controller.notify("この指示は、もう届く前の指示にありません");
    else this.moveVanishedEdit(editing);
    if (showing) this.showDraftPrompt();
    else this.syncDraftPrompt({ replaceText: true });
  }
  private moveVanishedEdit(editing: QueueEdit): void {
    const delivered =
      editing.sentByThisTab ||
      this.events.some(
        (event) =>
          event.type === "user_message" && event.payload.queued_ids?.includes(editing.item.id),
      );
    const draft = this.draft.content();
    const original = queuedDraftContent(editing.item);
    const at = delivered || !original ? -1 : draft.text.lastIndexOf(original.text);
    const next =
      at < 0 || !original
        ? joinDraftContent(draft, editing.content)
        : {
            text:
              draft.text.slice(0, at) +
              editing.content.text +
              draft.text.slice(at + original.text.length),
            images: [
              ...draft.images.filter((id) => !original.images.includes(id)),
              ...editing.content.images,
            ],
          };
    this.editDraft(next.text, next.images);
    this.controller.notify(
      delivered
        ? "この指示はもう届いていました。直した内容を書きかけの後ろに足しました"
        : "この指示は取り消されました。直した内容を書きかけに戻しました",
    );
  }
  private queueEditsOf(itemId: string): QueueEdit[] {
    return [...this.queueEdits].filter((editing) => editing.item.id === itemId);
  }
  private async settleQueueEditWork(itemId: string): Promise<void> {
    const work = () => this.queueEditsOf(itemId).flatMap((editing) => [...editing.work]);
    while (work().length) await Promise.allSettled(work());
  }
  private async settleUploads(): Promise<void> {
    while (this.uploads.size) await Promise.allSettled(this.uploads);
  }
  private async moveQueueEdit(text: string, direction: -1 | 1): Promise<void> {
    const editing = this.queueEditing;
    if (!editing) return;
    this.syncQueueText(editing, text);
    const promptId = this.controller.snapshot().promptId;
    const saved = await this.holdQueueEdit(
      editing,
      (async () => {
        if (this.uploads.size) await this.settleUploads();
        const content = editing.content;
        if (!(await this.saveQueueEdit(editing))) return false;
        if (this.uploads.size) await this.settleUploads();
        return editing.content === content;
      })(),
    );
    if (!saved || this.queueEditing !== editing || this.controller.snapshot().promptId !== promptId)
      return;
    const queue = this.sortedQueue();
    const target = queue[queue.findIndex((item) => item.id === editing.item.id) + direction];
    if (target) this.showQueueEdit(target);
    else if (direction > 0) await this.returnToDraft();
  }
  private async returnToDraft(): Promise<void> {
    const notice = this.heldDraftNotice;
    this.heldDraftNotice = null;
    this.queueEditing = null;
    this.showDraftPrompt();
    if (notice) this.controller.notify(notice);
    this.settleQueueEdits();
    await this.refresh().catch((error: unknown) =>
      this.controller.notify(this.reason(error), "error"),
    );
  }
  private finishQueueEdit(text: string): Promise<boolean> {
    const editing = this.queueEditing!;
    this.syncQueueText(editing, text);
    return this.holdQueueEdit(
      editing,
      (async () => {
        if (this.uploads.size) await this.settleUploads();
        const content = editing.content;
        if (!(await this.saveQueueEdit(editing))) return false;
        if (this.uploads.size) await this.settleUploads();
        if (this.queueEditing !== editing || editing.content !== content) return false;
        this.finishQueueEditing(editing);
        return true;
      })(),
    );
  }
  private sendEditedQueue(text: string): Promise<boolean> {
    this.requireUndoResult();
    const expectedAgentRevision = this.store.expectedAgentRevision;
    const editing = this.queueEditing!;
    this.syncQueueText(editing, text);
    return this.holdQueueEdit(
      editing,
      (async () => {
        if (this.uploads.size) await this.settleUploads();
        const content = editing.content;
        if (!(await this.saveQueueEdit(editing))) return false;
        editing.messageId ??= this.env.id();
        try {
          await this.api.send(this.id, {
            text: "",
            images: [],
            mode: "interrupt",
            clientMessageId: editing.messageId,
            ...(expectedAgentRevision === undefined ? {} : { expectedAgentRevision }),
          });
        } catch (error) {
          await this.store.syncAgentOnConflict(error);
          if (this.queueEditing === editing)
            this.controller.patchPrompt({ unsent: this.reason(error) });
          throw error;
        }
        delete editing.messageId;
        if (this.uploads.size) await this.settleUploads();
        const unchanged = editing.content === content;
        if (unchanged) this.finishQueueEditing(editing);
        else editing.sentByThisTab = true;
        void this.refresh().catch((error: unknown) =>
          this.controller.notify(this.reason(error), "error"),
        );
        return unchanged;
      })(),
    );
  }
  private closeQueueEdit(text: string): void {
    const editing = this.queueEditing!;
    this.syncQueueText(editing, text);
    this.queueEditing = null;
    void this.holdQueueEdit(
      editing,
      this.settleUploads()
        .then(() => this.saveQueueEdit(editing))
        .catch((error: unknown) => {
          this.controller.notify(this.reason(error), "error");
          if (!this.viewConnection) return;
          const prompt = this.controller.snapshot().prompt;
          if (!prompt) {
            this.beginQueueEdit(editing.item);
            this.controller.openPrompt(this.prompt());
          } else if (
            !this.queueEditing &&
            this.mainPrompts.has(prompt.close) &&
            this.mainPrompts.get(prompt.close) === undefined
          )
            this.showQueueEdit(editing.item);
        }),
    );
  }
  openDesignRejection(
    target: string,
    submit: (text: string, draft: ConversationDraft | null) => Promise<void>,
    succeeded: () => void,
  ): void {
    const draftPrompt = this.prompt();
    let sending = false;
    let deliveredText: string | undefined;
    this.controller.openPrompt({
      label: "差し戻し",
      verb: "差し戻す",
      shell: {},
      target,
      scope: this.id,
      draftBinding: { kind: "message" },
      initialText: draftPrompt.initialText,
      allowEmpty: true,
      allowChange: (text, edits) => draftPrompt.allowChange?.(text, edits) ?? true,
      change: (text, edits) => draftPrompt.change?.(text, edits),
      close: (text) => {
        if (text !== deliveredText) draftPrompt.close(text);
      },
      submit: async (text) => {
        if (sending) return false;
        this.requireUndoResult();
        const draft = this.draft;
        if (text !== draft.content().text) this.editDraft(text);
        if (text !== draft.content().text) return false;
        sending = true;
        try {
          const version = draft.version();
          if (!(await this.saveDraft())) throw new Error("書きかけを保存できませんでした");
          await Promise.all(this.draftWrites);
          if (this.draft !== draft || draft.version() !== version) return false;
          const receipt = draft.receipt();
          const original =
            receipt && !receipt.images.length && !receipt.timeline_anchors?.length ? receipt : null;
          await submit(text, original);
          deliveredText = text;
          if (original && this.draft === draft && draft.version() === version)
            this.draft = new DraftSync(this.env.clientId, null);
          void this.refresh().catch((error: unknown) =>
            this.controller.notify(this.reason(error), "error"),
          );
          succeeded();
        } finally {
          sending = false;
        }
      },
    });
  }
  openConsultation(task: { id: string; title: string }): void {
    this.controller.closePrompt();
    const previous = this.draft.content();
    if (
      !this.updateDraft(
        joinDraftContent(
          previous,
          consultationContent(consultationPrefix(task.id, task.title), task.id),
        ),
      )
    )
      return;
    this.message = null;
    this.controller.openPrompt(this.prompt());
    void this.saveDraft();
  }
  async consultTimeline(
    task: { id: string; title: string },
    current: () => boolean,
  ): Promise<void> {
    if (!this.viewConnection) await this.refresh(false, current);
    if (current()) this.openConsultation(task);
  }
  async continueTimeline(title: string): Promise<void> {
    this.requireUndoResult();
    const expectedAgentRevision = this.store.expectedAgentRevision;
    await continueWork(title, (text) =>
      this.api
        .send(this.id, {
          ...(expectedAgentRevision === undefined ? {} : { expectedAgentRevision }),
          text,
          images: [],
          mode: "send",
          clientMessageId: this.env.id(),
          preserveDraft: true,
          timeline_comments: [],
        })
        .catch(async (error: unknown) => {
          await this.store.syncAgentOnConflict(error);
          throw error;
        }),
    );
    await this.refresh();
  }
  private editDraft(
    text: string,
    images = this.draft.content().images,
    edits?: ChangeDesc,
    scheduleSave = true,
    uploaded = false,
  ): void {
    const previous = this.draft.content();
    const anchors = previous.timeline_anchors;
    const change = edits ?? replaceRange(previous.text, text);
    if (
      !this.updateDraft(
        {
          text,
          images,
          ...(anchors === undefined
            ? {}
            : { timeline_anchors: mapTimelineAnchors(anchors, previous.text, text, change) }),
        },
        change,
        uploaded,
      )
    )
      return;
    this.message = null;
    if (scheduleSave) {
      this.cancelSave?.();
      this.cancelSave = this.env.schedule(() => {
        void this.saveDraft();
      }, 500);
    }
    this.syncDraftPrompt({ clearUnsent: !text && !images.length });
  }
  private movedCancelledDraft(content: DraftContent, edits: ChangeDesc): CancelledDraft | null {
    const undo = this.undo;
    if (!undo?.draft || undo.draft.version !== this.draft.version()) return null;
    return mapCancelledDraft(
      undo.draft,
      edits,
      content.images,
      undo.item,
      this.draft.version() + 1,
    );
  }
  private allowUndoEdit(content: DraftContent, edits: ChangeDesc, uploaded = false): boolean {
    if (this.retracting && !uploaded) {
      this.controller.notify(retractPending, "error");
      return false;
    }
    const undo = this.undo;
    if (!undo?.pending) return true;
    const moved = this.movedCancelledDraft(content, edits);
    if (moved && ownsCancelledDraft(content, moved, undo.item)) return true;
    this.controller.notify(undoPending, "error");
    return false;
  }
  private updateDraft(content: DraftContent, edits?: ChangeDesc, uploaded = false): boolean {
    const previous = this.draft.content();
    const change = edits ?? replaceRange(previous.text, content.text);
    if (!this.allowUndoEdit(content, change, uploaded)) return false;
    const moved = this.movedCancelledDraft(content, change);
    if (this.undo) this.undo.draft = moved;
    if (this.deferredDraftSave?.conflicted && !sameDraftContent(content, previous))
      this.deferredDraftSave = null;
    this.draft.edit(content, this.env.now());
    return true;
  }
  private requireUndoResult(): void {
    if (this.retracting) throw new Error(retractPending);
    if (this.undo?.pending) throw new Error(undoPending);
  }
  private ownsPrompt(): boolean {
    return this.controller.snapshot().prompt?.scope === this.id;
  }
  private promptSplitId(): string {
    return this.mainSplitId ?? this.controller.splitWindows.focused;
  }
  private splitPrompt(): { prompt: PromptSpec; promptId: number; splitId: string } | undefined {
    const splitId = this.promptSplitId();
    const state = this.controller.promptStateFor(splitId);
    return state ? { prompt: state.prompt, promptId: state.promptId, splitId } : undefined;
  }

  private syncDraftPrompt({
    replaceText,
    clearUnsent,
  }: { replaceText?: boolean; clearUnsent?: boolean } = {}): void {
    const active = this.splitPrompt();
    if (active?.prompt.scope !== this.id) return;
    const { prompt, splitId } = active;
    const main = this.mainPrompts.has(prompt.close);
    const chrome = main ? this.promptChrome(this.mainPrompts.get(prompt.close)) : {};
    const editing = this.queueEditing;
    if (editing) {
      const listed = this.state.data?.queue.some((item) => item.id === editing.item.id);
      if (main && listed) this.controller.patchPrompt(chrome, splitId);
      return;
    }
    if (prompt.draftBinding?.kind === "finish") return;
    if (prompt.draftBinding?.kind !== "message") return;
    const draft = this.draft.content();
    if (replaceText) this.controller.replacePromptText(draft.text, false, splitId);
    this.controller.patchPrompt(
      {
        images: draft.images.length,
        ...(prompt.removeImage ? { pastedImages: this.pastedImages(draft.images) } : {}),
        ...chrome,
        ...(clearUnsent ? { unsent: undefined } : {}),
      },
      splitId,
    );
  }

  proposeFinish(
    text: string,
    submit: (text: string, stillCurrent: () => boolean) => Promise<void>,
  ): void {
    if (this.controller.snapshot().prompt) return;
    if (this.retracting) return this.controller.notify(retractPending, "error");
    if (!this.draft.content().text.trim() && text.trim()) this.editDraft(text);
    const draft = this.draft.content();
    this.controller.openPrompt({
      label: "確定事項",
      target: `スレッド: ${this.state.data!.conversation.title}`,
      verb: "ストックして終える",
      shell: { max: 10000 },
      draftBinding: { kind: "finish", currentText: () => this.draft.content().text },
      closeWithRight: true,
      scope: this.id,
      initialText: draft.text,
      allowEmpty: true,
      change: (text) => this.editDraft(text),
      close: () => {
        void this.saveDraft();
      },
      submit: async (text) => {
        if (this.controller.refreshFinishText()) return false;
        if (!text.trim()) throw new Error("内容が空です。書いてからストックしてください");
        if (this.finishingDraft) return false;
        this.requireUndoResult();
        const draft = this.draft;
        const version = draft.version();
        const promptId = this.controller.snapshot().promptId;
        const opening = this.controller.screenOpening();
        const right = this.controller.right.openingRevision();
        const interaction = this.controller.interactionRevision();
        const sameInput = () => {
          const state = this.controller.snapshot();
          return (
            state.promptId === promptId &&
            state.prompt?.scope === this.id &&
            state.prompt.draftBinding?.kind === "finish" &&
            this.controller.promptText() === text
          );
        };
        const stillCurrent = () => {
          const state = this.controller.snapshot();
          return (
            state.active === "prompt" &&
            sameInput() &&
            this.controller.screenOpening() === opening &&
            this.controller.right.openingRevision() === right &&
            this.controller.interactionRevision() === interaction &&
            !state.confirmation
          );
        };
        this.finishingDraft = true;
        this.cancelSave?.();
        this.cancelSave = null;
        try {
          await Promise.all(this.draftWrites);
          if (!sameInput()) return false;
          if (this.draft !== draft || draft.version() !== version) {
            this.controller.refreshFinishText();
            return false;
          }
          await submit(text, stillCurrent);
          if (this.draft === draft && draft.version() === version)
            this.draft = new DraftSync(this.env.clientId, null);
          return true;
        } finally {
          this.finishingDraft = false;
          if (this.draft.dirty()) void this.saveDraft();
        }
      },
    });
  }
  async saveDraft(): Promise<boolean> {
    this.cancelSave?.();
    this.cancelSave = null;
    if (!this.online || this.undo?.pending || this.finishingDraft) return false;
    if (!this.draft.dirty()) return true;
    const draft = this.draft;
    const deferred = this.deferredDraftSave?.local === draft ? this.deferredDraftSave : null;
    if (deferred?.conflicted) return false;
    if (deferred?.saving) {
      deferred.queued = true;
      return deferred.saving;
    }
    const saving = deferred
      ? this.persistDeferredDraft(draft, deferred)
      : this.persistDraft(draft, null);
    if (deferred) deferred.saving = saving;
    this.draftWrites.add(saving);
    try {
      return await saving;
    } finally {
      this.draftWrites.delete(saving);
    }
  }
  private async persistDeferredDraft(
    draft: DraftSync,
    deferred: DeferredDraftSave,
  ): Promise<boolean> {
    let retried = false;
    try {
      while (deferred === this.deferredDraftSave && draft === this.draft) {
        if (!this.online) return false;
        if (await this.persistDraft(draft, deferred)) {
          if (!draft.dirty()) return true;
          continue;
        }
        if (!deferred.queued || retried || !deferred.pending || deferred.conflicted) return false;
        retried = true;
        deferred.queued = false;
      }
      return true;
    } finally {
      delete deferred.saving;
      delete deferred.queued;
    }
  }
  private async persistDraft(
    draft: DraftSync,
    deferred: DeferredDraftSave | null,
  ): Promise<boolean> {
    const request = deferred
      ? (deferred.pending ??= { ...draft.request(), expectedDraft: deferred.expected })
      : draft.request();
    const version = draft.version();
    const undo = this.undo;
    try {
      const result = await this.api.saveDraft(this.id, request);
      const adopted = draft.saved(request, result.draft) && this.draft === draft;
      const stored = deferred !== null || result.applied || sameDraftContent(request, result.draft);
      if (deferred && deferred === this.deferredDraftSave) {
        delete deferred.pending;
        if (adopted || draft !== this.draft) this.deferredDraftSave = null;
        else deferred.expected = draftReceipt(request);
      }
      if (adopted && this.undo === undo && undo?.draft?.version === version && stored) {
        undo.draft.stored = result.draft;
        undo.draft.version = this.draft.version();
      }
      if (adopted && !stored) {
        this.syncDraftPrompt({ replaceText: true });
        this.controller.notify("別の端末で書いた内容に置き換わりました");
      }
      return true;
    } catch (error) {
      if (
        deferred &&
        deferred === this.deferredDraftSave &&
        error instanceof ConversationApiError &&
        error.status < 500
      ) {
        delete deferred.pending;
        if (error.status === 409) deferred.conflicted = true;
      }
      this.controller.notify(this.reason(error), "error");
      return false;
    }
  }
  private async send(text: string, interrupt: boolean, stockIds: string[] = []): Promise<boolean> {
    this.requireUndoResult();
    const draft = this.draft;
    const version = draft.version();
    const images = [...draft.content().images];
    const anchors = draft.content().timeline_anchors;
    const structured = anchors === undefined ? {} : { timeline_anchors: anchors };
    const promptId = this.controller.snapshot().promptId;
    const submissionIsOpen = () => {
      const state = this.controller.snapshot();
      return (
        state.promptId === promptId &&
        state.prompt?.scope === this.id &&
        state.prompt.draftBinding !== undefined
      );
    };
    if (!text.trim() && !images.length && !stockIds.length && !this.state.data?.queue.length)
      throw new Error("内容が空です。書いてから送ってください");
    this.cancelSave?.();
    try {
      if (!this.online) throw new Error("サーバーにつながりません");
      if (hasUnlocatedEdits({ text, ...structured })) throw new Error(unlocatedConsultationNotice);
      const expectedAgentRevision = this.store.expectedAgentRevision;
      const retried = this.message !== null;
      this.message ??= this.store.startMessageAttempt();
      const submitted = this.message;
      const order = this.controller.reserveUndo();
      const result = await this.actions.send(
        this.id,
        { text, images, ...structured },
        {
          interrupt,
          clientMessageId: submitted.clientId,
          stockIds,
          expectedAgentRevision,
        },
      );
      const responseReceivedAt = this.store.retractionTime();
      if (result.result === "delivered" && !interrupt && (!this.sent || order > this.sent.order)) {
        const target = {
          ...submitted,
          acceptedSeq: result.deliveredSeq,
          responseDate: result.responseDate,
          responseReceivedAt,
          retried,
          agentRevision: expectedAgentRevision ?? 0,
        };
        if (result.retractable !== false && this.store.retractionState(target).kind !== "closed") {
          this.clearRetractable();
          this.sent = { ...target, available: false, order };
          this.updateRetractable();
        }
      }
      const unchanged = this.draft === draft && draft.version() === version;
      if (unchanged) this.draft = new DraftSync(this.env.clientId, null);
      else await this.saveDraft();
      if (this.message === submitted) this.message = null;
      if (submissionIsOpen()) this.controller.patchPrompt({ unsent: undefined });
      void this.refresh().catch((error: unknown) =>
        this.controller.notify(this.reason(error), "error"),
      );
      return unchanged;
    } catch (error) {
      if (await this.store.syncAgentOnConflict(error)) void this.saveDraft();
      if (submissionIsOpen()) this.controller.patchPrompt({ unsent: this.reason(error) });
      throw error;
    }
  }
  private async paste(files: File[]): Promise<void> {
    if (this.retracting) throw new Error(retractPending);
    const pasting = this.uploadPasted(files);
    this.uploads.add(pasting);
    try {
      await pasting;
    } finally {
      this.uploads.delete(pasting);
    }
  }
  private async uploadPasted(files: File[]): Promise<void> {
    for (const file of files) {
      if (
        !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type) ||
        file.size > 5 * 1024 * 1024
      )
        throw new Error("画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです");
      const editing = this.queueEditing;
      if ((editing?.content ?? this.draft.content()).images.length >= 20)
        throw new Error("画像は 1 通に 20 枚までです");
      const upload = this.api.upload(this.id, file).then(({ image }) => {
        if (editing)
          this.editQueueContent(
            { images: [...editing.content.images, image.id] },
            undefined,
            editing,
          );
        else
          this.editDraft(
            this.draft.content().text,
            [...this.draft.content().images, image.id],
            undefined,
            true,
            true,
          );
      });
      if (editing) void this.holdQueueEdit(editing, upload);
      await upload;
    }
  }
  private pastedImages(images: string[]): PastedImage[] {
    return images.map((id) => ({ id, url: conversationImageUrl(this.id, id) }));
  }
  private answerPastedImages(answer: AnswerPromptState): PastedImage[] {
    return answer.images.map((id) =>
      answer.uploads.has(id)
        ? { id, url: "", loading: true as const }
        : { id, url: conversationImageUrl(this.id, id) },
    );
  }
  private syncAnswerPrompt(answer: AnswerPromptState): void {
    if (this.answerPrompt !== answer) return;
    this.controller.patchPrompt(
      { images: answer.images.length, pastedImages: this.answerPastedImages(answer) },
      answer.splitId,
    );
  }
  private removeImage(id: string): void {
    const editing = this.queueEditing;
    if (editing) {
      if (!editing.content.images.includes(id)) return;
      this.editQueueContent({ images: editing.content.images.filter((image) => image !== id) });
      return;
    }
    const { text, images } = this.draft.content();
    if (!images.includes(id)) return;
    this.editDraft(
      text,
      images.filter((image) => image !== id),
    );
    if (this.draft.content().images.includes(id)) return;
    void this.saveDraft();
  }
  private async clearImages(): Promise<void> {
    if (this.queueEditing) return this.editQueueContent({ images: [] });
    this.editDraft(this.draft.content().text, []);
    await this.saveDraft();
  }
  private selectedQueue(): QueueItem | undefined {
    const line = this.controller.currentLine();
    return this.state.data?.queue.find((item) => `queue:${item.id}` === line?.id);
  }
  private async deleteQueue(): Promise<void> {
    const selected = this.selectedQueue();
    if (!selected || this.queueOperation) return;
    this.requireUndoResult();
    this.queueOperation = true;
    const edits = () => this.queueEditsOf(selected.id);
    let deleted = false;
    try {
      await this.settleQueueEditWork(selected.id);
      const item = this.state.data?.queue.find((value) => value.id === selected.id);
      if (!item) return;
      const original = queuedDraftContent(item);
      if (original && !(await this.saveDraft())) throw new Error("書きかけを保存できませんでした");
      const previous = this.draft.content();
      await this.actions.deleteQueue(this.id, item.id);
      deleted = true;
      const undo: QueueUndo = { item, draft: null };
      this.undo = undo;
      this.controller.claimUndo();
      if (this.state.data)
        this.state.data = {
          ...this.state.data,
          queue: this.state.data.queue.filter((queued) => queued.id !== item.id),
        };
      this.refreshTail();
      this.emit();
      if (original) {
        const stored = (await this.api.get(this.id)).draft;
        const current = this.draft.content();
        const { content, addition } = appendCancelledDraft(previous, item);
        if (sameDraftContent(content, stored)) {
          if (sameDraftContent(previous, current))
            this.draft.edit(content, Math.max(this.env.now(), stored?.updatedAt ?? 0));
          if (sameDraftContent(content, this.draft.content()))
            undo.draft = { ...addition, version: this.draft.version(), stored };
        } else if (sameDraftContent(previous, current)) {
          this.draft = new DraftSync(this.env.clientId, stored);
        }
      }
      const undoKey = firstKeys(this.controller.entries(), "normal", "item.undo");
      this.controller.notify(
        "預けた指示を取り消しました。" + (undoKey ? `${undoKey} で戻せます` : ""),
      );
    } catch (error) {
      if (error instanceof ConversationApiError && error.status === 404) {
        await this.refresh();
        if (!edits().length) this.controller.notify("すでに届きました");
      } else {
        if (!edits().length || deleted) throw error;
        await this.refresh().catch((error: unknown) =>
          this.controller.notify(this.reason(error), "error"),
        );
        if (this.state.data?.queue.some((item) => item.id === selected.id)) throw error;
      }
    } finally {
      for (const editing of edits()) editing.judgeRequested = true;
      this.queueOperation = false;
      this.settleQueueEdits();
    }
  }
  private updateRetractable(): void {
    const sent = this.sent;
    if (!sent) return;
    const status = this.store.retractionState(sent);
    if (
      status.kind === "closed" ||
      (status.kind === "pending" && status.retractForMs === undefined && sent.available)
    ) {
      this.clearRetractable();
      return;
    }
    if (status.kind === "pending") {
      if (sent.available) {
        this.controller.dismissNotice(this.retractableNotice);
        sent.available = false;
        sent.targetSeq = undefined;
        this.cancelRetractNotice?.();
        this.cancelRetractNotice = null;
      }
      if (this.cancelRetractNotice === null && status.retractForMs !== undefined)
        this.cancelRetractNotice = this.env.schedule(() => {
          if (this.sent === sent) this.clearRetractable();
        }, Math.ceil(status.retractForMs));
      return;
    }
    if (sent.available && sent.targetSeq === status.seq && this.cancelRetractNotice) return;
    sent.targetSeq = status.seq;
    this.controller.claimUndo(sent.order);
    if (!this.controller.latestUndo(sent.order)) {
      this.clearRetractable();
      return;
    }
    sent.available = true;
    const undoKey = firstKeys(this.controller.entries(), "normal", "item.undo");
    this.retractableNotice = "送りました。" + (undoKey ? `${undoKey} で取り消せます` : "");
    this.controller.notify(this.retractableNotice);
    this.cancelRetractNotice?.();
    this.cancelRetractNotice = this.env.schedule(
      () => {
        if (this.sent !== sent) return;
        this.cancelRetractNotice = null;
        if (sent.retried && sent.acceptedSeq === undefined) this.updateRetractable();
        else this.clearRetractable();
      },
      Math.ceil(Math.min(retractNoticeMs, status.retractForMs ?? retractNoticeMs)),
    );
  }
  private clearRetractable(): void {
    if (this.sent?.available) this.controller.dismissNotice(this.retractableNotice);
    this.sent = null;
    this.cancelRetractNotice?.();
    this.cancelRetractNotice = null;
  }
  private async retractSent(sent: { clientId: string; targetSeq?: number }): Promise<void> {
    if (this.retracting) return;
    const { clientId, targetSeq } = sent;
    this.retracting = true;
    try {
      await this.settleUploads();
      await Promise.all(this.draftWrites);
      if (!(await this.saveDraft())) throw new Error("書きかけを保存できませんでした");
      const { draft } = await this.actions.retract(this.id, clientId, targetSeq);
      if (this.sent === sent && this.sent.targetSeq === targetSeq) this.clearRetractable();
      this.draft = new DraftSync(this.env.clientId, draft);
    } finally {
      this.retracting = false;
    }
    if (this.controller.snapshot().prompt?.scope === this.id)
      this.syncDraftPrompt({ replaceText: true });
    else this.controller.openPrompt(this.prompt());
  }
  private async undoQueue(): Promise<void> {
    const undo = this.undo;
    if (!undo || this.queueOperation) return;
    await this.settleQueueEditWork(undo.item.id);
    if (this.undo !== undo || this.queueOperation) return;
    this.queueOperation = true;
    const expectedAgentRevision = this.store.expectedAgentRevision;
    try {
      const { item } = undo;
      const stocks = queuedStockIds(item);
      const original = queuedDraftContent(item);
      if (this.uploads.size) await this.settleUploads();
      if (original) undo.pending ??= await this.prepareUndoRequest(undo);
      if (undo.pending) {
        await this.api.send(this.id, {
          ...undo.pending.message,
          ...(expectedAgentRevision === undefined ? {} : { expectedAgentRevision }),
          ...(stocks.length ? { stockIds: [...stocks] } : {}),
        });
        this.reconcileRestoredDraft(undo);
      } else if (stocks.length) {
        undo.stockRequest ??= {
          clientRequestId: this.env.id(),
          ...(expectedAgentRevision === undefined ? {} : { expectedAgentRevision }),
        };
        await this.api.sendStock(this.id, {
          kinds: "instructions",
          stockIds: [...stocks],
          ...undo.stockRequest,
        });
      }
      this.undo = null;
      const failedSave = this.deferredDraftSave?.local === this.draft && !(await this.saveDraft());
      await this.refresh(failedSave);
    } catch (error) {
      const agentConflict = await this.store.syncAgentOnConflict(error);
      const expiredStockSend =
        undo.stockRequest &&
        error instanceof ConversationApiError &&
        error.message === expiredStockSendMessage;
      if (agentConflict || expiredStockSend) undo.stockRequest = undefined;
      if (expiredStockSend) await this.refresh().catch(() => {});
      if (
        !agentConflict &&
        error instanceof ConversationApiError &&
        error.status === 409 &&
        undo.pending
      ) {
        this.deferredDraftSave = { local: this.draft, conflicted: true };
        this.undo = null;
      }
      throw error;
    } finally {
      this.queueOperation = false;
      this.settleQueueEdits();
    }
  }
  private reconcileRestoredDraft(undo: QueueUndo): void {
    const pending = undo.pending!;
    const added = undo.draft;
    if (this.draft !== pending.local || !added || added.version !== this.draft.version()) return;
    const remaining = removeCancelledDraft(this.draft.content(), added, undo.item);
    if (!remaining) return;
    const replacement = pending.message.restoreDraft!.replacement;
    this.draft = new DraftSync(this.env.clientId, replacement);
    if (!sameDraftContent(remaining, replacement)) {
      this.draft.edit(remaining, this.env.now());
      this.deferredDraftSave = { local: this.draft, expected: replacement, conflicted: false };
    }
    if (this.viewConnection && this.view === "conversation" && !this.queueEditing)
      this.syncDraftPrompt({ replaceText: true });
  }
  private async prepareUndoRequest(undo: QueueUndo): Promise<UndoRequest> {
    const { draft: added, item } = undo;
    const local = this.draft;
    const version = local.version();
    if (!added || added.version !== version) throw new Error(undoConflict);
    const latest = (await this.api.get(this.id)).draft;
    if (
      this.draft !== local ||
      local.version() !== version ||
      !(
        sameDraftReceipt(added.stored, latest) ||
        (latest?.updatedBy === this.env.clientId && sameDraftContent(local.content(), latest))
      )
    )
      throw new Error(undoConflict);
    const remaining = removeCancelledDraft(local.content(), added, item);
    if (!remaining) throw new Error(undoConflict);
    this.cancelSave?.();
    this.cancelSave = null;
    const original = queuedDraftContent(item);
    if (!original) throw new Error(undoConflict);
    const anchors = original.timeline_anchors;
    const comments = item.deliveryContext
      ? anchors && commentsFromAnchors(original.text, anchors)
      : item.timeline_comments;
    return {
      local,
      message: {
        text: original.text,
        images: original.images,
        mode: "send",
        clientMessageId: this.env.id(),
        ...(comments === undefined ? {} : { timeline_comments: comments }),
        ...(anchors === undefined ? {} : { timeline_anchors: anchors }),
        preserveDraft: true,
        restoreDraft: {
          expected: latest,
          replacement: {
            ...remaining,
            updatedBy: this.env.clientId,
            updatedAt: Math.max(
              this.env.now(),
              local.request().editedAt + 1,
              (latest?.updatedAt ?? 0) + 1,
            ),
          },
        },
      },
    };
  }
  private async editQueue(): Promise<void> {
    this.requireUndoResult();
    const selected = this.selectedQueue();
    if (!selected) return;
    const editing = this.queueEditing;
    if (editing) {
      if (this.queueOperation) return;
      this.syncQueueText(editing, this.controller.promptText());
      this.queueOperation = true;
      try {
        if (this.uploads.size) await this.settleUploads();
        if (!(await this.saveQueueEdit(editing))) return;
      } finally {
        this.queueOperation = false;
        this.settleQueueEdits();
      }
    } else this.heldDraftNotice = null;
    const item = this.state.data?.queue.find((value) => value.id === selected.id);
    if (!item) return;
    this.controller.closePrompt();
    this.beginQueueEdit(item);
    this.controller.openPrompt(this.prompt());
  }
  private fold(collapse: boolean): void {
    const line = this.controller.currentLine();
    const card = line?.quoteCard;
    if (card && line.seq !== undefined) {
      if (!collapse && card.part === "more") this.expandQuote(line.seq, card.itemId);
      else if (collapse && this.openQuotes.has(card.itemId))
        this.collapseQuote(line.seq, card.itemId);
      return;
    }
    if (line?.seq !== undefined && line.seqs === undefined) this.expandDiff(line.seq, !collapse);
  }
  private messageLines(event: Event, cwd: string, openAll = false): LineInfo[] {
    const lines = this.withImageOpeners(eventLines(event, this.id, cwd));
    const items = this.sentQuotes.get(event.seq);
    if (
      this.view !== "conversation" ||
      !items?.length ||
      event.type !== "user_message" ||
      lines[0]?.band === undefined
    )
      return lines;
    const body = lines.flatMap((line) => (line.seqLine === undefined ? [] : [line.text]));
    const cards = sentQuoteRanges(body, items).map((range) => ({
      range,
      heading: sentQuoteHeading(range.item.quote, this.events),
    }));
    const keys = diffKeys(this.controller.entries(), {
      controller: this.controller,
      view: this.view,
    });
    return withSentQuotes(lines, cards, {
      isOpen: (id) => openAll || this.openQuotes.has(id),
      jump: (quote) => this.openQuote?.(quote),
      expand: (id) => this.expandQuote(event.seq, id),
      more: (count) => `… ${foldedDiff(count, keys)}`,
    });
  }
  flashLines(handle: BufferHandle, from: number, to: number): void {
    handle.flash?.({ from, to: Math.max(from, to) });
    this.env.schedule(() => handle.flash?.(null), QUOTE_FLASH_MS);
  }
  showSentQuotes(items: readonly StockItem[]): void {
    const next = new Map<number, StockItem[]>();
    for (const item of items)
      if (item.sentSeq !== null) next.set(item.sentSeq, [...(next.get(item.sentSeq) ?? []), item]);
    const key = (list?: StockItem[]) =>
      JSON.stringify(list?.map(({ id, quote, stale }) => [id, quote, stale]) ?? []);
    const changed = [...new Set([...this.sentQuotes.keys(), ...next.keys()])].filter(
      (seq) => key(this.sentQuotes.get(seq)) !== key(next.get(seq)),
    );
    this.sentQuotes = next;
    this.redrawMessages(changed);
  }
  private redrawMessages(seqs: readonly number[]): void {
    const data = this.state.data;
    if (!data) return;
    for (const seq of seqs) {
      const block = this.blocks.find(
        (entry) => entry.event.seq === seq && entry.event.type === "user_message",
      );
      if (block && block.lines.length)
        this.replaceBlock(block, this.messageLines(block.event, data.conversation.cwd));
    }
    this.syncRelatedLines();
  }
  private openFoldedQuote(block: Block, seqLine: number): boolean {
    const data = this.state.data;
    if (!data || block.lines.some((line) => line.seqLine === seqLine)) return false;
    const itemId = this.messageLines(block.event, data.conversation.cwd, true).find(
      (line) => line.seqLine === seqLine,
    )?.quoteCard?.itemId;
    if (itemId === undefined) return false;
    this.expandQuote(block.event.seq, itemId);
    return true;
  }
  private expandQuote(seq: number, itemId: string): void {
    this.openQuotes.add(itemId);
    this.redrawMessages([seq]);
  }
  private collapseQuote(seq: number, itemId: string): void {
    this.openQuotes.delete(itemId);
    this.redrawMessages([seq]);
    const index = this.blocks.findIndex(
      (entry) => entry.event.seq === seq && entry.event.type === "user_message",
    );
    const more =
      index < 0
        ? -1
        : this.blocks[index].shown.findIndex((line) => line.id === quoteMoreId(itemId));
    if (more >= 0) this.handle?.jumpTo(this.blockOffset(index) + more, { remember: false });
  }
  private diffLines(
    event: Extract<Event, { type: "diff" }>,
    cwd: string,
    open: boolean,
  ): LineInfo[] {
    return eventLines(
      event,
      this.id,
      cwd,
      open,
      undefined,
      diffKeys(this.controller.entries(), { controller: this.controller, view: this.view }),
    ).map((line) =>
      line.kind === "menu" ? { ...line, open: () => this.expandDiff(event.seq, true) } : line,
    );
  }
  expandDiff(seq: number, open: boolean): void {
    const block = this.blocks.find((block) => block.event.seq === seq);
    if (block?.event.type !== "diff" || !this.state.data) return;
    if (open) this.openDiffs.add(seq);
    else this.openDiffs.delete(seq);
    this.replaceBlock(block, this.diffLines(block.event, this.state.data.conversation.cwd, open));
    if (this.view === "stock-thread") this.emit();
  }
  private resultLines(event: ToolResultEvent, source: ResultSource): LineInfo[] {
    const id = resultSummaryId(event.seq);
    return this.withImageOpeners(
      eventLines(
        event,
        this.id,
        this.state.data!.conversation.cwd,
        this.openResults.has(event.seq),
        source,
      ),
    ).map((line) =>
      line.id === id ? { ...line, open: () => this.toggleResult(event.seq) } : line,
    );
  }
  private patchResultContent(seq: number, content: string): void {
    this.resultContents.set(seq, content);
    const patch = (event: Event) => {
      if (event.type !== "tool_result" || event.payload.content !== undefined) return;
      (event.payload as { content?: string }).content = content;
    };
    for (const event of this.events) if (event.seq === seq) patch(event);
    for (const block of this.blocks) if (block.event.seq === seq) patch(block.event);
  }
  async ensureResultContent(seq: number): Promise<string> {
    const event = this.events.find((entry) => entry.seq === seq);
    if (event?.type === "tool_result" && event.payload.content !== undefined)
      return event.payload.content;
    const cached = this.resultContents.get(seq);
    if (cached !== undefined) {
      this.patchResultContent(seq, cached);
      return cached;
    }
    const loading = this.loadingResults.get(seq);
    if (loading) return loading;
    const request = this.api
      .toolResultContent(this.id, seq)
      .then(({ content }) => {
        this.patchResultContent(seq, content);
        this.emit();
        return content;
      })
      .finally(() => {
        this.loadingResults.delete(seq);
      });
    this.loadingResults.set(seq, request);
    return request;
  }
  private showResult(seq: number, open: boolean): Block | undefined {
    const block = this.blocks.find((block) => block.event.seq === seq);
    if (block?.event.type !== "tool_result") return undefined;
    if (open) this.openResults.add(seq);
    else this.openResults.delete(seq);
    this.replaceBlock(block, this.resultLines(block.event, block.source!));
    if (this.view === "stock-thread") this.emit();
    return block;
  }
  private toggleResult(seq: number): Promise<void> | void {
    if (this.openResults.has(seq)) {
      this.showResult(seq, false);
      return;
    }
    const block = this.blocks.find((entry) => entry.event.seq === seq);
    const cached = this.resultContents.get(seq);
    if (
      block?.event.type === "tool_result" &&
      block.event.payload.content === undefined &&
      cached !== undefined
    )
      this.patchResultContent(seq, cached);
    if (block?.event.type === "tool_result" && block.event.payload.content !== undefined) {
      this.showResult(seq, true);
      return;
    }
    return this.ensureResultContent(seq).then(() => {
      this.showResult(seq, true);
    });
  }
  launchSeqInBody(seq: number): number | null {
    const agent = this.subagentOf(seq);
    return agent === undefined ? null : (this.launchInBody(agent)?.event.seq ?? null);
  }
  openRecord(
    seq: number,
    seqLine?: number,
  ): RecordTarget | undefined | Promise<RecordTarget | undefined> {
    if (this.store.hasOlder && (this.store.oldestSeq === null || seq < this.store.oldestSeq)) {
      return this.loadThroughSeq(seq).then(
        () => this.openLoadedRecord(seq, seqLine),
        (error: unknown) => {
          this.controller.notify(this.reason(error), "error");
          return undefined;
        },
      );
    }
    return this.openLoadedRecord(seq, seqLine);
  }
  private async loadThroughSeq(seq: number): Promise<void> {
    while (this.store.hasOlder && (this.store.oldestSeq === null || this.store.oldestSeq > seq))
      await this.store.loadOlder();
  }
  private openLoadedRecord(
    seq: number,
    seqLine?: number,
  ): RecordTarget | undefined | Promise<RecordTarget | undefined> {
    const agent = this.subagentOf(seq);
    if (agent !== undefined) {
      const launch = this.launchInBody(agent);
      if (!launch) return undefined;
      this.openGroupOf(launch);
      this.openSubagent?.(agent, seqLine === undefined ? { seq } : { seq, seqLine });
      return { seq: launch.event.seq };
    }
    const block = this.blocks.find((block) => block.event.seq === seq);
    if (!block) return undefined;
    if (block.event.type === "user_message" && seqLine !== undefined)
      return this.openFoldedQuote(block, seqLine) ? { seq, seqLine } : undefined;
    const opened = this.openGroupOf(block);
    if (seqLine !== undefined && block.event.type === "tool_result") {
      const target = () =>
        seqLine !== undefined && block.lines.some((line) => line.seqLine === seqLine)
          ? { seq, seqLine }
          : { seq };
      const cached = this.resultContents.get(seq);
      if (block.event.payload.content === undefined && cached !== undefined)
        this.patchResultContent(seq, cached);
      if (block.event.payload.content !== undefined) {
        this.showResult(seq, true);
        return target();
      }
      return this.ensureResultContent(seq).then(() => {
        this.showResult(seq, true);
        return target();
      });
    }
    if (!opened) return undefined;
    return seqLine !== undefined && block.lines.some((line) => line.seqLine === seqLine)
      ? { seq, seqLine }
      : { seq };
  }
  collapseResults(): void {
    if (this.handle) return;
    this.openResults.clear();
    this.openGroups.clear();
    for (const block of this.blocks)
      if (block.event.type === "tool_result")
        block.lines = this.resultLines(block.event, block.source!);
    this.restyle();
  }
  receive(message: ServerMessage): void {
    if (message.topic === "app" && message.type === "runner") {
      this.store.runnerConnection(message.payload.connected);
      if (!message.payload.connected) this.store.markReplyBreak();
    }
    if (message.topic !== `conversation:${this.id}`) return;
    (this.activeMonitor ?? this.monitor)?.receive(message);
    if (
      message.type === "changed" &&
      message.payload.parts?.length === 1 &&
      message.payload.parts[0] === "timeline"
    )
      return;
    if (message.type === "changed" || message.type === "state") this.recap?.changed();
    this.store.receive(message);
  }
  breakReply(reconnected?: boolean): void {
    this.store.breakReply(reconnected);
  }
  connection(online: boolean): void {
    this.store.connection(online);
    if (online) void this.saveDraft();
  }
  runnerConnection(connected: boolean): void {
    this.store.runnerConnection(connected);
  }
  private reason(error: unknown): string {
    return error instanceof Error ? error.message : "操作に失敗しました";
  }
}
