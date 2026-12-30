import { messageRetractionWindowMs } from "../../../shared/conversation/api";
import {
  changesAgentSettings,
  endsPartialReply,
  eventSchema,
  startsAssistantResponse,
  type Answers,
} from "../../../shared/events";
import { isSubagentRecord, SubagentOwners } from "../../../shared/conversation/subagents";
import { countsFromEvent, turnProgress } from "../../../shared/activity/last-action";
import type { Agent, ApiProvider } from "../../../shared/agent";
import { staleAgentMessage } from "../../../shared/conversation/agent-switch";
import { ConversationApiError } from "./api";
import type { OutputDecode, ServerMessage } from "../../../shared/ws";
import { DraftSync } from "./draft-sync";
import { outputRate } from "./output-rate";
import type { ConversationApi, Event, Snapshot } from "./types";

export type MessageAttempt = { clientId: string; after: number };

export type ConversationEnvironment = {
  clientId: string;
  id(): string;
  now(): number;
  monotonicNow?(): number;
  schedule(callback: () => void, ms: number): () => void;
};
export type WorkingSignals = {
  online: boolean;
  runnerConnected: boolean;
  outputTokens: number | null;
  decode: OutputDecode | null;
  decodeReceivedAt: number | null;
  heldRate: number | null;
};
export type QuestionEvent = Extract<Event, { type: "question" }>;
export type ArchivedQuestion = {
  question: QuestionEvent;
  answers?: Answers;
  chronological: boolean;
  cancelled?: true;
};
export type EventApplication = {
  event: Event;
  owner: string | null;
  archived: readonly ArchivedQuestion[];
};
export type ConversationStoreHooks = {
  adopt?(data: Snapshot, preserveDraft: boolean, readVersion: number): void;
  event?(event: Event, owner: string | null, archived: readonly ArchivedQuestion[]): void;
  rebuild?(applications: readonly EventApplication[]): void;
  received?(): void;
  agentChanged?(revision: number): void;
  delta?(): void;
  changed?(): void;
};

type ReadFailure = "not_found" | "failed" | null;

function classifyReadFailure(error: unknown): ReadFailure {
  return error instanceof ConversationApiError && error.code === "not_found"
    ? "not_found"
    : "failed";
}

export class ConversationStore {
  readonly id: string;
  state: { data: Snapshot | null; version: number };
  readonly events: Event[] = [];
  draft: DraftSync;
  reply = "";
  replyBreaks: readonly number[] = [];
  question: QuestionEvent | null = null;
  online = true;
  private signals: WorkingSignals = {
    online: true,
    runnerConnected: true,
    outputTokens: null,
    decode: null,
    decodeReceivedAt: null,
    heldRate: null,
  };
  private owners = new SubagentOwners();
  private responseInputSeq: number | null = null;
  private contiguousSeq = 0;
  private oldest: number | null = null;
  private hasOlderEvents = false;
  private loadingOlder: Promise<void> | null = null;
  private loadedEvents = false;
  private readonly pendingEvents = new Map<number, Event>();
  private readonly observedMessages = new WeakMap<Event, number>();
  private subscribed = false;
  private nextFetch = 0;
  private nextRead = 0;
  private readonly readListeners = new Set<() => void>();
  private readonly failed = { detail: false, events: false };
  private missing = false;
  private appliedFetch = 0;
  private supersededThrough = 0;
  private agentRevision = 0;
  private lastAssistantResponse = 0;
  private latestRefresh: Promise<void> | undefined;
  private boundaryRefresh: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly draftNoticeListeners = new Set<(notice: string) => void>();
  private readonly workingListeners = new Set<() => void>();
  private readonly api: ConversationApi;
  private readonly env: ConversationEnvironment;
  private readonly hooks: ConversationStoreHooks;
  constructor(
    id: string,
    api: ConversationApi,
    env: ConversationEnvironment,
    { initial, hooks = {} }: { initial?: Snapshot; hooks?: ConversationStoreHooks } = {},
  ) {
    this.id = id;
    this.api = api;
    this.env = env;
    this.hooks = hooks;
    this.state = { data: initial ?? null, version: 0 };
    this.agentRevision = initial?.conversation.agentRevision ?? 0;
    this.draft = new DraftSync(env.clientId, initial?.draft ?? null);
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  emit(): void {
    this.state = { ...this.state, version: this.state.version + 1 };
    this.listeners.forEach((listener) => listener());
  }
  subscribeDraftNotice = (listener: (notice: string) => void): (() => void) => {
    this.draftNoticeListeners.add(listener);
    return () => {
      this.draftNoticeListeners.delete(listener);
    };
  };
  workingSnapshot = () => this.signals;
  subscribeWorking = (listener: () => void): (() => void) => {
    this.workingListeners.add(listener);
    return () => {
      this.workingListeners.delete(listener);
    };
  };
  private updateWorking(change: Partial<WorkingSignals>): void {
    this.signals = { ...this.signals, ...change };
    this.workingListeners.forEach((listener) => listener());
  }
  subscribeRead = (listener: () => void) => {
    this.readListeners.add(listener);
    return () => {
      this.readListeners.delete(listener);
    };
  };
  readFailure = (): ReadFailure => {
    if (this.missing) return "not_found";
    return this.failed.detail || this.failed.events ? "failed" : null;
  };
  private setFailure(part: "detail" | "events", failure: ReadFailure) {
    const previous = this.readFailure();
    this.failed[part] = failure !== null;
    if (failure === "not_found") {
      this.missing = true;
      this.nextRead++;
      this.supersedeFetches();
    }
    if (part === "events" && !failure && !this.failed.detail) this.missing = false;
    if (previous !== this.readFailure()) this.readListeners.forEach((listener) => listener());
  }
  async load(current?: () => boolean, throughSeq?: number): Promise<boolean> {
    if (!(await this.read(current, throughSeq))) return false;
    this.emit();
    return true;
  }
  async read(current?: () => boolean, throughSeq?: number): Promise<boolean> {
    const read = ++this.nextRead;
    const record = (failure: ReadFailure) => {
      if (read === this.nextRead && (!current || current())) this.setFailure("events", failure);
    };
    const eventsPage = (range: { after: number } | { before: number }) =>
      this.api.events(this.id, range).catch((error: unknown) => {
        record(classifyReadFailure(error));
        throw error;
      });
    let detailError: { error: unknown } | null = null;
    try {
      await this.refresh(false, current);
    } catch (error) {
      if (!this.state.data || this.missing) throw error;
      if (this.failed.detail) record("failed");
      detailError = { error };
    }
    if (read !== this.nextRead || (current && !current())) return false;
    const snapshotSeq = this.state.data?.conversation.lastSeq ?? 0;
    if (!this.loadedEvents) {
      const lastSeq = this.state.data?.conversation.lastSeq ?? 0;
      const lastRead = this.state.data?.conversation.lastReadSeq ?? 0;
      const target = Math.min(lastRead + 1, throughSeq ?? Number.POSITIVE_INFINITY);
      const collected: Event[] = [];
      let hasMore = false;
      let serverLastSeq = lastSeq;
      let before = lastSeq + 1;
      for (;;) {
        const page = await eventsPage({ before });
        if (read !== this.nextRead || (current && !current())) return false;
        const events = [...page.events].sort((a, b) => a.seq - b.seq);
        collected.unshift(...events);
        hasMore = page.hasMore;
        serverLastSeq = Math.max(serverLastSeq, page.lastSeq);
        if (!page.hasMore) break;
        const earliest = events[0]?.seq;
        if (earliest === undefined) break;
        if (earliest <= target) break;
        if (earliest >= before) {
          record("failed");
          throw new Error("会話の記録が読み込めませんでした");
        }
        before = earliest;
      }
      this.loadedEvents = true;
      this.oldest = collected[0]?.seq ?? null;
      this.hasOlderEvents = hasMore;
      this.contiguousSeq = 0;
      this.applyInitialEvents(collected);
      if (this.contiguousSeq < Math.max(serverLastSeq, snapshotSeq)) {
        if (!(await this.catchUp(eventsPage, snapshotSeq, current, read, record))) return false;
      } else {
        record(null);
      }
      while (
        throughSeq !== undefined &&
        this.hasOlderEvents &&
        (this.oldest === null || this.oldest > throughSeq)
      ) {
        await this.loadOlder();
        if (read !== this.nextRead || (current && !current())) return false;
      }
      if (detailError) throw detailError.error;
      await this.refreshAgentBoundary(current);
      return !current || current();
    }
    if (!(await this.catchUp(eventsPage, snapshotSeq, current, read, record))) return false;
    while (
      throughSeq !== undefined &&
      this.hasOlderEvents &&
      (this.oldest === null || this.oldest > throughSeq)
    ) {
      await this.loadOlder();
      if (read !== this.nextRead || (current && !current())) return false;
    }
    if (detailError) throw detailError.error;
    await this.refreshAgentBoundary(current);
    return !current || current();
  }
  private async catchUp(
    eventsPage: (range: { after: number } | { before: number }) => Promise<{
      events: Event[];
      lastSeq: number;
      hasMore: boolean;
    }>,
    snapshotSeq: number,
    current: (() => boolean) | undefined,
    read: number,
    record: (failure: ReadFailure) => void,
  ): Promise<boolean> {
    let after = this.contiguousSeq;
    let firstPage = true;
    let page = await eventsPage({ after });
    for (;;) {
      if (read !== this.nextRead || (current && !current())) return false;
      for (const event of [...page.events].sort((a, b) => a.seq - b.seq)) this.receiveEvent(event);
      const next = page.events.at(-1)?.seq ?? after;
      const needsCatchUp =
        this.contiguousSeq < page.lastSeq || (firstPage && this.contiguousSeq < snapshotSeq);
      if (!page.hasMore && !needsCatchUp) {
        record(null);
        return true;
      }
      if ((page.hasMore && next <= after) || (!firstPage && this.contiguousSeq <= after)) {
        record("failed");
        throw new Error("会話の続きが読み込めませんでした");
      }
      after = page.hasMore ? next : this.contiguousSeq;
      firstPage = false;
      page = await eventsPage({ after });
    }
  }
  get oldestSeq(): number | null {
    return this.oldest;
  }
  get hasOlder(): boolean {
    return this.hasOlderEvents;
  }
  get isLoadingOlder(): boolean {
    return this.loadingOlder !== null;
  }
  async loadOlder(): Promise<void> {
    if (!this.hasOlderEvents) return;
    if (this.loadingOlder) return this.loadingOlder;
    const before = this.oldest;
    if (before === null || before <= 1) {
      this.hasOlderEvents = false;
      return;
    }
    const task = (async () => {
      const page = await this.api.events(this.id, { before });
      const retracted = new Set<number>();
      for (const event of this.events)
        if (event.type === "retracted") retracted.add(event.payload.seq);
      for (const event of page.events)
        if (event.type === "retracted") retracted.add(event.payload.seq);
      const existing = new Set(this.events.map((event) => event.seq));
      const prepend = [...page.events]
        .sort((a, b) => a.seq - b.seq)
        .filter(
          (event) =>
            event.seq < before &&
            !existing.has(event.seq) &&
            !(event.type === "user_message" && retracted.has(event.seq)),
        );
      if (prepend.length > 0) this.events.unshift(...prepend);
      const earliest = page.events.reduce<number | null>(
        (min, event) => (min === null || event.seq < min ? event.seq : min),
        null,
      );
      if (earliest !== null && (this.oldest === null || earliest < this.oldest))
        this.oldest = earliest;
      this.hasOlderEvents = page.hasMore && page.events.length > 0;
      const applications = this.replay();
      if (this.hooks.rebuild) this.hooks.rebuild(applications);
      else this.emit();
    })();
    this.loadingOlder = task;
    try {
      await task;
    } finally {
      if (this.loadingOlder === task) this.loadingOlder = null;
    }
  }
  private replay(): EventApplication[] {
    const owners = new SubagentOwners();
    const applications: EventApplication[] = [];
    let question: QuestionEvent | null = null;
    let responseInputSeq: number | null = null;
    let lastAssistantResponse = 0;
    let agentRevision = 0;
    const archive = (
      current: QuestionEvent,
      answers?: Answers,
      chronological = false,
      cancelled = false,
    ): ArchivedQuestion => {
      question = null;
      if (this.state.data?.pendingAnswers?.questionSeq === current.seq)
        this.state.data.pendingAnswers = null;
      return {
        question: current,
        chronological,
        ...(answers ? { answers } : {}),
        ...(cancelled ? { cancelled: true as const } : {}),
      };
    };
    for (const event of this.events) {
      const owner = owners.owner(event);
      const subagent = isSubagentRecord(event, owner);
      const archived: ArchivedQuestion[] = [];
      if (!subagent) {
        if (event.type === "user_message")
          responseInputSeq = event.payload.origin === "answer_text" ? null : event.seq;
        else if (event.type === "turn_end" || event.type === "stopped") responseInputSeq = null;
        else if (
          question &&
          responseInputSeq !== null &&
          question.seq < responseInputSeq &&
          startsAssistantResponse(event.type)
        )
          archived.push(archive(question, undefined, true));
        if (changesAgentSettings(event.type) && question)
          archived.push(archive(question, undefined, true));
        if (event.type === "question") {
          if (question) archived.push(archive(question));
          question = event;
        } else if (
          event.type === "answer" &&
          event.payload.request_id === question?.payload.request_id
        )
          archived.push(archive(question!, event.payload.answers));
        else if (event.type === "stopped" && event.payload.question_cancelled === true && question)
          archived.push(archive(question, undefined, false, true));
      }
      if (startsAssistantResponse(event.type))
        lastAssistantResponse = Math.max(lastAssistantResponse, event.seq);
      if (changesAgentSettings(event.type)) agentRevision = Math.max(agentRevision, event.seq);
      applications.push({ event, owner, archived });
    }
    this.owners = owners;
    this.question = question;
    this.responseInputSeq = responseInputSeq;
    this.lastAssistantResponse = lastAssistantResponse;
    if (agentRevision > this.agentRevision) this.agentRevision = agentRevision;
    return applications;
  }
  private applyInitialEvents(events: readonly Event[]): void {
    for (const event of events) {
      if (event.seq <= this.contiguousSeq) continue;
      if (this.pendingEvents.has(event.seq)) this.pendingEvents.delete(event.seq);
      this.contiguousSeq = event.seq;
      this.applyIncoming(event);
      let next = this.pendingEvents.get(this.contiguousSeq + 1);
      while (next) {
        this.pendingEvents.delete(next.seq);
        this.contiguousSeq = next.seq;
        this.applyIncoming(next);
        next = this.pendingEvents.get(this.contiguousSeq + 1);
      }
    }
    this.hooks.received?.();
  }
  private applyIncoming(event: Event): void {
    if (event.type === "user_message") this.observedMessages.set(event, this.retractionTime());
    const assistantResponse = startsAssistantResponse(event.type);
    const settingsChange = changesAgentSettings(event.type);
    if (settingsChange) this.advanceAgentRevision(event.seq);
    if (assistantResponse)
      this.lastAssistantResponse = Math.max(this.lastAssistantResponse, event.seq);
    this.applyRecorded(event);
  }
  private async refreshAgentBoundary(current?: () => boolean): Promise<void> {
    while ((!current || current()) && this.agentRevision > (this.expectedAgentRevision ?? 0)) {
      const revision = this.agentRevision;
      await this.refresh(false, current);
      if (this.agentRevision === revision) return;
    }
  }
  refresh(preserveDraft = false, current?: () => boolean): Promise<void> {
    const request = ++this.nextFetch;
    const draft = this.draft;
    const version = draft.readVersion();
    const pending = this.api.get(this.id).then(
      (data) => {
        const revision = data.conversation.agentRevision ?? 0;
        if (request <= this.supersededThrough || (current && !current())) return;
        if (
          revision < this.agentRevision ||
          (revision === this.agentRevision && request < this.appliedFetch)
        )
          return;
        const changed = revision > (this.state.data?.conversation.agentRevision ?? 0);
        this.advanceAgentRevision(revision);
        this.appliedFetch = request;
        if (
          !this.state.data &&
          !preserveDraft &&
          this.draft === draft &&
          draft.readVersion() === version &&
          !draft.dirty()
        )
          draft.loadInitial(data.draft);
        this.adopt(data, changed || preserveDraft || this.draft !== draft, version);
        if (request === this.nextFetch) this.setFailure("detail", null);
      },
      (error: unknown) => {
        if (
          request === this.nextFetch &&
          request > this.supersededThrough &&
          (!current || current())
        )
          this.setFailure("detail", classifyReadFailure(error));
        throw error;
      },
    );
    this.latestRefresh = pending;
    return pending;
  }
  private advanceAgentRevision(revision: number): void {
    if (revision <= this.agentRevision) return;
    this.agentRevision = revision;
    this.hooks.agentChanged?.(revision);
  }
  get latestAgentRevision(): number {
    return this.agentRevision;
  }
  get expectedAgentRevision(): number | undefined {
    return this.state.data?.conversation.agentRevision;
  }
  retractionTime(): number {
    return this.env.monotonicNow?.() ?? this.env.now();
  }
  startMessageAttempt(): MessageAttempt {
    return {
      clientId: this.env.id(),
      after: Math.max(this.contiguousSeq, this.state.data?.conversation.lastSeq ?? 0),
    };
  }
  retractionState({
    clientId,
    after,
    agentRevision,
    acceptedSeq,
    beforeRecord,
    retried,
    responseReceivedAt,
    responseDate,
  }: MessageAttempt & {
    agentRevision: number;
    acceptedSeq?: number;
    beforeRecord?: boolean;
    retried?: boolean;
    responseReceivedAt?: number;
    responseDate?: number;
  }): { kind: "pending" | "open" | "closed"; seq?: number; retractForMs?: number } {
    if (beforeRecord === false) return { kind: "closed" };
    const waitingForReceipt = retried && acceptedSeq === undefined;
    const now = this.retractionTime();
    const waitForMs =
      waitingForReceipt && responseReceivedAt !== undefined
        ? messageRetractionWindowMs - Math.max(0, now - responseReceivedAt)
        : undefined;
    if (waitForMs !== undefined && waitForMs <= 0) return { kind: "closed" };
    const pending = { kind: "pending", retractForMs: waitForMs } as const;
    const ineligible = waitingForReceipt ? pending : ({ kind: "closed" } as const);
    if (waitingForReceipt && this.contiguousSeq < (this.state.data?.conversation.lastSeq ?? 0))
      return pending;
    const message = this.events.findLast(
      (event) =>
        event.type === "user_message" &&
        (acceptedSeq === undefined ? event.seq > after : event.seq === acceptedSeq) &&
        event.payload.client_ids?.includes(clientId),
    );
    const seq = acceptedSeq ?? message?.seq;
    if (seq === undefined) {
      if (!beforeRecord) return pending;
      return this.agentRevision > agentRevision || this.lastAssistantResponse > after
        ? { kind: "closed" }
        : { kind: "open" };
    }
    let retractForMs = waitForMs;
    if (waitingForReceipt && message?.type === "user_message") {
      const receipt = message.payload.client_receipts?.find(
        (entry) => entry.client_id === clientId,
      );
      const acceptedAt = receipt?.received_at ?? message.createdAt;
      const observedAt = this.observedMessages.get(message) ?? now;
      const elapsedUntilNow = Math.max(0, now - observedAt);
      const estimatedAge =
        responseDate === undefined || responseReceivedAt === undefined
          ? elapsedUntilNow
          : Math.max(
              elapsedUntilNow,
              responseDate - acceptedAt + Math.max(0, now - responseReceivedAt),
            );
      retractForMs = Math.min(
        messageRetractionWindowMs - estimatedAge,
        waitForMs ?? messageRetractionWindowMs,
      );
      if (retractForMs <= 0) return pending;
    }
    if (seq <= this.agentRevision || seq < this.lastAssistantResponse) return ineligible;
    if (message?.type === "user_message")
      return message.payload.retract ? { kind: "open", seq, retractForMs } : ineligible;
    if (seq <= this.contiguousSeq) return ineligible;
    return beforeRecord ? { kind: "open", seq, retractForMs } : pending;
  }
  models = (agent: Agent, apiProvider?: ApiProvider) => this.api.models(agent, apiProvider);
  projectSettings = (projectId: string) => this.api.projectSettings(projectId);
  async switchAgent(
    agent: Agent,
    expectedRevision: number,
    apiProvider: ApiProvider | null = null,
    modelOverride: string | null = null,
  ): Promise<void> {
    try {
      const saved = await this.api.switchAgent(
        this.id,
        agent,
        expectedRevision,
        apiProvider,
        modelOverride,
      );
      if (saved.agentRevision > this.agentRevision) {
        this.advanceAgentRevision(saved.agentRevision);
        this.emit();
      }
    } catch (error) {
      await this.refresh(true).catch(() => {});
      throw error;
    }
    await this.refresh(true);
  }
  async renameTitle(title: string): Promise<string> {
    const saved = await this.api.renameTitle(this.id, title);
    const request = this.nextFetch + 1;
    await this.refresh(true).catch(() => {});
    const data = this.state.data;
    if (!data) return saved.title;
    if (this.appliedFetch >= request) return data.conversation.title;
    this.state = {
      ...this.state,
      data: { ...data, conversation: { ...data.conversation, title: saved.title } },
    };
    this.emit();
    return saved.title;
  }
  async syncAgentOnConflict(error: unknown): Promise<boolean> {
    if (
      error instanceof ConversationApiError &&
      error.status === 409 &&
      error.message === staleAgentMessage
    ) {
      await this.refresh(true).catch(() => {});
      return true;
    }
    return false;
  }
  async settleRefresh(current: () => boolean): Promise<void> {
    while (current()) {
      const latest = this.latestRefresh;
      try {
        await latest;
      } catch (error) {
        if (latest === this.latestRefresh && current()) throw error;
      }
      if (latest === this.latestRefresh) return;
    }
  }
  async saveDraft(): Promise<boolean> {
    const draft = this.draft;
    if (!draft.dirty()) return true;
    const request = draft.request();
    const result = await this.api.saveDraft(this.id, request);
    const saved = draft.saved(request, result.draft);
    this.emit();
    return saved;
  }
  supersedeFetches(): void {
    this.supersededThrough = this.nextFetch;
  }
  private adopt(data: Snapshot, preserveDraft: boolean, readVersion: number): void {
    if (this.hooks.adopt) {
      this.hooks.adopt(data, preserveDraft, readVersion);
      return;
    }
    this.state = { ...this.state, data };
    const notice = preserveDraft ? null : this.draft.receive(data.draft, readVersion).notice;
    this.emit();
    if (notice) this.draftNoticeListeners.forEach((listener) => listener(notice));
  }
  receiveEvent(event: Event): void {
    if (event.seq <= this.contiguousSeq || this.pendingEvents.has(event.seq)) return;
    this.pendingEvents.set(event.seq, event);
    if (event.type === "user_message") this.observedMessages.set(event, this.retractionTime());
    const assistantResponse = startsAssistantResponse(event.type);
    const settingsChange = changesAgentSettings(event.type);
    if (settingsChange) this.advanceAgentRevision(event.seq);
    if (assistantResponse)
      this.lastAssistantResponse = Math.max(this.lastAssistantResponse, event.seq);
    let next = this.pendingEvents.get(this.contiguousSeq + 1);
    if (!next && (assistantResponse || settingsChange)) this.emit();
    while (next) {
      this.pendingEvents.delete(next.seq);
      this.contiguousSeq = next.seq;
      this.applyRecorded(next);
      next = this.pendingEvents.get(this.contiguousSeq + 1);
    }
    this.hooks.received?.();
  }
  receivedThrough(): number {
    return this.contiguousSeq;
  }
  private applyRecorded(event: Event): void {
    if (event.type === "retracted") {
      const index = this.events.findIndex(
        (recorded) => recorded.seq === event.payload.seq && recorded.type === "user_message",
      );
      if (index >= 0) this.events.splice(index, 1);
    }
    this.events.push(event);
    const owner = this.owners.owner(event);
    const subagent = isSubagentRecord(event, owner);
    const archived = subagent ? [] : this.trackQuestion(event);
    if (!subagent && event.type !== "question") {
      if (endsPartialReply(event)) {
        this.reply = "";
        this.replyBreaks = [];
      }
    }
    if (this.hooks.event) this.hooks.event(event, owner, archived);
    else this.emit();
  }
  private trackQuestion(event: Event): ArchivedQuestion[] {
    const archived: ArchivedQuestion[] = [];
    if (event.type === "user_message")
      this.responseInputSeq = event.payload.origin === "answer_text" ? null : event.seq;
    else if (event.type === "turn_end" || event.type === "stopped") this.responseInputSeq = null;
    else if (
      this.question &&
      this.responseInputSeq !== null &&
      this.question.seq < this.responseInputSeq &&
      startsAssistantResponse(event.type)
    )
      archived.push(this.archiveQuestion(this.question, undefined, true));
    if (changesAgentSettings(event.type) && this.question)
      archived.push(this.archiveQuestion(this.question, undefined, true));
    if (event.type === "question") {
      if (this.question) archived.push(this.archiveQuestion(this.question));
      this.question = event;
    } else if (
      event.type === "answer" &&
      event.payload.request_id === this.question?.payload.request_id
    )
      archived.push(this.archiveQuestion(this.question, event.payload.answers));
    else if (event.type === "stopped" && event.payload.question_cancelled === true && this.question)
      archived.push(this.archiveQuestion(this.question, undefined, false, true));
    return archived;
  }
  private archiveQuestion(
    question: QuestionEvent,
    answers?: Answers,
    chronological = false,
    cancelled = false,
  ): ArchivedQuestion {
    this.question = null;
    const data = this.state.data;
    if (data?.pendingAnswers?.questionSeq === question.seq) data.pendingAnswers = null;
    return {
      question,
      chronological,
      ...(answers ? { answers } : {}),
      ...(cancelled ? { cancelled: true as const } : {}),
    };
  }
  pendingPermission() {
    const permission = this.state.data?.pendingPermission;
    return permission && permission.seq > this.agentRevision ? permission : null;
  }
  pendingAnswers(): Answers {
    const pending = this.state.data?.pendingAnswers;
    return pending && pending.questionSeq === this.question?.seq ? pending.answers : {};
  }
  receive(message?: ServerMessage): void {
    if (!message) {
      void this.load().catch(() => {});
      return;
    }
    if (message.topic !== `conversation:${this.id}`) return;
    if (
      message.type === "changed" &&
      message.payload.parts?.length === 1 &&
      message.payload.parts[0] === "timeline"
    )
      return;
    if (message.type === "delta") this.appendReply(message.payload.text);
    else if (message.type === "output_tokens") {
      const receivedAt = this.env.now();
      const change: Partial<WorkingSignals> = {
        outputTokens: message.payload.tokens,
        decode: message.payload.decode,
        decodeReceivedAt: receivedAt,
      };
      if (
        turnProgress(this.events).action === "ツールを実行中" &&
        message.payload.decode &&
        !message.payload.decode.streaming
      )
        change.heldRate = outputRate(message.payload.decode, receivedAt, receivedAt);
      this.updateWorking(change);
    } else if (message.type === "event") this.receiveRecorded(message);
    else if (message.type === "state" || message.type === "changed") {
      if (this.hooks.changed) this.hooks.changed();
      else void this.refresh().catch(() => {});
    }
  }
  private receiveRecorded(message: Extract<ServerMessage, { type: "event" }>): void {
    const value = eventSchema.safeParse(message.payload);
    if (!value.success) return;
    const running =
      value.data.type === "tool_result" && turnProgress(this.events).action === "ツールを実行中";
    const thinking =
      value.data.type === "tool_use" && turnProgress(this.events).action === "考え中";
    this.receiveEvent({ ...value.data, seq: message.seq, createdAt: message.payload.created_at });
    if (!this.boundaryRefresh && this.agentRevision > (this.expectedAgentRevision ?? 0)) {
      this.boundaryRefresh = Promise.resolve()
        .then(() => this.refreshAgentBoundary())
        .catch(() => {})
        .finally(() => {
          this.boundaryRefresh = undefined;
        });
    }
    if (countsFromEvent(value.data.type))
      this.updateWorking({
        outputTokens: null,
        decode: null,
        decodeReceivedAt: null,
        heldRate: null,
      });
    else if (running && turnProgress(this.events).action === "考え中")
      this.updateWorking({ decode: null, decodeReceivedAt: null });
    else if (thinking && turnProgress(this.events).action === "ツールを実行中") {
      const now = this.env.now();
      const measured =
        this.signals.decodeReceivedAt === null
          ? null
          : outputRate(this.signals.decode, this.signals.decodeReceivedAt, now);
      this.updateWorking({ heldRate: measured ?? this.signals.heldRate });
    }
  }
  appendReply(text: string): void {
    this.reply += text;
    if (this.hooks.delta) this.hooks.delta();
    else this.emit();
  }
  markReplyBreak(): void {
    if (this.replyBreaks.at(-1) !== this.reply.length)
      this.replyBreaks = [...this.replyBreaks, this.reply.length];
  }
  breakReply(reconnected?: boolean): void {
    if (this.reply || (reconnected ?? this.subscribed)) this.markReplyBreak();
    this.subscribed = true;
  }
  connection(online: boolean): void {
    if (!online && this.online) this.markReplyBreak();
    this.online = online;
    this.updateWorking(
      online
        ? { online, outputTokens: null, decode: null, decodeReceivedAt: null, heldRate: null }
        : { online },
    );
  }
  runnerConnection(connected: boolean): void {
    if (this.signals.runnerConnected === connected) return;
    this.updateWorking({ runnerConnected: connected });
  }
  working(): boolean {
    return ["working", "waiting_answer", "waiting_permission"].includes(
      this.state.data?.conversation.runState ?? "idle",
    );
  }
}
