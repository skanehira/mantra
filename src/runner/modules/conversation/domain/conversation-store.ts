import type { ConversationDraft, QueueDeliveryContext } from "../../../../shared/conversation/api";
import type { TimelineAnchor } from "../../../../shared/progress/draft";
import type { WorktreeActivityReservation } from "../../../../shared/workspace/worktree-activity";
import type { Result } from "neverthrow";
import type { WorkspaceSwitchAttempt } from "../../../../shared/ipc";
import type {
  Answers,
  ConversationEvent,
  RunState,
  StopReason,
  StoredEvent,
} from "../../../../shared/events";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import type { ConversationStage } from "../../../../shared/activity/stage";
import type { TimelineEntry, TimelineInputComment } from "../../../../shared/progress/schema";
import type { TimelineRecap } from "../../../../shared/progress/timeline-recap";
import type {
  ConversationStatusLine,
  UsageWindows,
  UsageProvider,
} from "../../../../shared/status-line";
import type { Agent, ApiProvider } from "../../../../shared/agent";
import type { OpenParams } from "./agent-port";
export type ConversationKind = "chat" | "thread";
export type Conversation = {
  id: string;
  projectId: string;
  kind: ConversationKind;
  parentConversationId: string | null;
  title: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride?: string | null;
  sessionCwd?: string | null;
  sessionId: string | null;
  codexImportTools?: boolean;
  previousImportCwd?: string;
  cwd: string;
  worktreeId: string | null;
  removedWorktreeId?: string | null;
  runState: RunState;
  stopReason: StopReason | null;
  resetsAt: number | null;
  lastSeq: number;
  lastActivityAt: number | null;
  backgroundTasks: number;
  closedAt: number | null;
  inheritedTimeline?: TimelineEntry[];
};
export type ConversationWorkspace = Pick<Conversation, "cwd" | "worktreeId">;
export type WorktreeRestoreTarget = {
  conversation: Pick<Conversation, "id" | "projectId" | "cwd" | "worktreeId"> & {
    removedWorktreeId: string;
  };
  project: { id: string; path: string; defaultBranch: string };
  removedPath: string | null;
};
export interface WorktreeRestoreStore {
  restoreTarget(id: string): WorktreeRestoreTarget | null;
  clearRemovedWorktree(id: string): void;
  liveWorktreeAt(projectId: string, path: string): { id: string } | null;
  markWorktreeRemoved(id: string, now: number): void;
  addRestoredWorktree(record: {
    id: string;
    projectId: string;
    path: string;
    branch: string;
  }): boolean;
  returnRestoredConversations(input: {
    worktreeId: string;
    path: string;
    projectPath: string;
    removedWorktreeId: string;
    conversationId: string;
  }): string[] | null;
}
export type QueuedInstruction = {
  id: string;
  conversationId: string;
  text: string;
  images: string[];
  timelineComments?: TimelineInputComment[];
  timelineAnchors?: TimelineAnchor[];
  position: number;
  clientId: string | null;
  createdAt: number;
  stockItemId?: string;
  deliveryContext?: QueueDeliveryContext;
  origin?: "child_merged" | "command_stopped";
};
export type AcceptedInstruction = Omit<QueuedInstruction, "position" | "stockItemId">;
export type CreatedConversationStatus = {
  id: string;
  title: string;
  stage: string;
  runState: string;
  closed: boolean;
};
export type SendResult =
  | { result: "delivered"; seq: number }
  | { result: "queued"; queuedId: string };
export type ProjectRunReservation = { readonly projectId: string; release(): void };
export type ReleaseCleanupFailure = { message: string; unusable: boolean };
export const releaseCleanupFailure: ReleaseCleanupFailure = {
  message: "実行の予約を解除できませんでした。",
  unusable: false,
};
export type ConversationTimelineReader = Pick<ConversationStore, "get" | "events"> & {
  timelinePlan(id: string): TimelineEntry[];
  latestTimelineReport(id: string): {
    throughSeq?: number;
    savedAt?: number;
    text?: string;
    recap?: TimelineRecap;
  };
  reportTitle(id: string): string;
};
export interface ConversationStore extends WorktreeRestoreStore {
  clearPreviousImportCwd(id: string): void;
  transaction<T>(operation: () => T): T;
  withWorktreeReservation<T>(operation: (reservation: WorktreeActivityReservation) => T): T;
  withWorkspace<T>(id: string, operation: (worktreeId: string | null) => T): T;
  reserveProjectRun(projectId: string): ProjectRunReservation;
  withWorkspaceSwitch<T>(
    id: string,
    targetWorktreeId: string | null,
    operation: (fromWorktreeIds: string[]) => T,
  ): T;
  switchWorkspace(
    expected: Conversation,
    target: ConversationWorkspace,
    fromWorktreeIds: string[],
    canUpdate: () => boolean,
  ): boolean;
  workspaceSwitchSettled(attempt: WorkspaceSwitchAttempt, now: number): boolean;
  recordWorkspaceSwitch(attempt: WorkspaceSwitchAttempt, id: string, now: number): void;
  get(id: string): Conversation | null;
  agentRevision(id: string): number;
  handoffBoundary(
    id: string,
  ): { seq: number; type: "agent_changed" | "session_restarted" } | undefined;
  setProviderAndModel(id: string, provider: ApiProvider | null, modelOverride: string | null): void;
  agentSwitchBlocked(id: string, liveWork: boolean): string | null;
  hasAgentTurn(id: string, revision: number): boolean;
  historyMessages(
    id: string,
    boundary?: number,
    direction?: "before" | "from",
  ): Iterable<import("../../../../shared/conversation/agent-handoff").HandoffMessage>;
  resetForAgent(
    id: string,
    agent: Agent,
    provider: ApiProvider | null,
    modelOverride: string | null,
  ): void;
  projectOptions(id: string): {
    agent: Agent;
    apiProvider: ApiProvider | null;
    model: string | null;
    permissionMode: "bypassPermissions" | "acceptEdits" | "default";
  };
  createSubagentUsage(row: {
    conversationId: string;
    startSeq: number;
    endSeq: number;
    apiProvider: ApiProvider | null;
    usageByModel:
      | {
          model: string | null;
          input_tokens: number;
          output_tokens: number;
          cache_creation_input_tokens: number;
          cache_read_input_tokens: number;
        }[]
      | null;
    sessionId: string | null;
    cwd: string | null;
    messageIds: string[] | null;
  }): boolean;
  saveSubagentUsageByModel(
    conversationId: string,
    startSeq: number,
    endSeq: number,
    usageByModel: {
      model: string | null;
      input_tokens: number;
      output_tokens: number;
      cache_creation_input_tokens: number;
      cache_read_input_tokens: number;
    }[],
  ): boolean;
  pendingSubagentUsage(): {
    conversationId: string;
    startSeq: number;
    endSeq: number;
    taskId: string;
    apiProvider: ApiProvider | null;
    sessionId: string;
    cwd: string;
    messageIds: string[];
    endedAt: number;
  }[];
  abandonSubagentUsage(conversationId: string, startSeq: number): void;
  list(): Conversation[];
  create(conversation: Conversation): void;
  session(id: string, sessionId: string): void;
  forgetSession(id: string, preserveTitle?: boolean): void;
  retractedClient(id: string, clientId: string): boolean;
  retractedMessage(id: string, seq: number): boolean;
  pendingRebuild(id: string): NonNullable<OpenParams["resumeAt"]> | null;
  recordTurnId(id: string, uuid: string, turnId: string): void;
  resumePoint(id: string): string | null;
  setBackgroundTasks(id: string, count: number): void;
  backgroundWait(id: string): BackgroundWait | null;
  setBackgroundWait(id: string, wait: BackgroundWait | null): void;
  backgroundCommandsWithoutEnd(id: string): string[];
  events(id: string): StoredEvent[];
  readTimelineSnapshot<T>(read: (reader: ConversationTimelineReader) => T): T;
  saveTimelineReport(
    id: string,
    throughSeq: number,
    at: number,
    text: string,
    recap: TimelineRecap,
  ): boolean;
  timelineChanges(
    id: string,
    events: readonly StoredEvent[],
  ): { changed: boolean; childWrites: ReadonlySet<number> };
  recorded(id: string, sdkUuid: string): boolean;
  hasLaunchTool(id: string, toolUseId: string): boolean;
  subagentStarts(
    id: string,
    taskId: string,
  ): { toolUseId: string | null; agentToolUseId: string | null }[];
  addToolQuestions(id: string, result: StoredEvent): boolean;
  firstInstruction(id: string, seq: number): string | null;
  initialImplementationRequest(id: string): { seq: number; text: string } | null;
  relatedConversationIds(id: string): string[];
  createdConversations(sourceId: string): CreatedConversationStatus[];
  replaceTitle(id: string, from: string, to: string): boolean;
  renameTitle(id: string, title: string, editedAt: number): void;
  conversationStage(
    id: string,
  ): { stage: ConversationStage | null; closedAt: number | null } | null;
  saveConversationStage(id: string, stage: ConversationStage, at: number): void;
  latestStopSeq(id: string): number | null;
  append(id: string, event: ConversationEvent, now: number): StoredEvent | null;
  stageAccepted(instruction: AcceptedInstruction): void;
  removeAccepted(id: string, deliveredSeq?: number): boolean;
  recoverAccepted(id?: string): boolean;
  draft(id: string): ConversationDraft | null;
  writeDraft(id: string, draft: ConversationDraft): void;
  queue(id: string): QueuedInstruction[];
  enqueue(instruction: QueuedInstruction): void;
  dequeueOne(id: string, queuedId: string): void;
  recordStockDelivery(id: string, stocks: readonly string[], seq: number): void;
  dequeue(id: string, deliveredSeq?: number): void;
  duplicate(id: string, clientId: string, since: number): SendResult | null;
  isUnanswered(id: string, questionSeq: number): boolean;
  pendingAnswers(id: string, questionSeq: number): { answers: Answers; revision: number } | null;
  finishAnswers(id: string, questionSeq: number): void;
  clearQuestionsBefore(id: string, startSeq: number): boolean;
  saveRateLimit(value: unknown): void;
  statusLine(id: string): ConversationStatusLine | null;
  saveStatusLine(id: string, value: ConversationStatusLine): void;
  usageWindows(provider: UsageProvider): UsageWindows | null;
  saveUsageWindows(value: UsageWindows | null, provider: UsageProvider): void;
  reserveRelease(id: string, token: string, milliseconds: number): void;
  clearReleaseInTransaction(id: string, token: string): Result<void, ReleaseCleanupFailure>;
  isUsageTimerRetired(id: string, lastSeq: number): boolean;
  clearReleaseReservations(): void;
}

export class ConversationWorkspaceChanged extends Error {
  constructor() {
    super("作業場所が変わりました。worktree の一覧を読み直してから、もう一度操作してください");
  }
}

export class ProjectRunBlocked extends Error {
  constructor() {
    super("プロジェクトの登録を解除しました。または解除中です。登録の状態を確認してください。");
  }
}

export class ProjectRunBusy extends ProjectRunBlocked {}

export class ConversationWriteBusy extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
  }
}
