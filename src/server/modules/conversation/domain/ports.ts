import type { MessageRetractionReads } from "./message-port";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import type { PublicStatusLine } from "../../../../shared/status-line";
import type { Result } from "neverthrow";
import type {
  ConversationContent,
  QueueDeliveryContext,
  ConversationDraft,
  PublicConversation,
  PendingAnswers,
  RelatedConversation,
} from "../../../../shared/conversation/api";
import type { StoredEvent } from "../../../../shared/events";
import type {
  ConversationStageEventStage,
  ConversationStatus,
  StageTrigger,
} from "../../../../shared/activity/stage";
import type { MergeStatus } from "../../../../shared/conversation/merge-status";
import type { PrMergeStatus } from "../../../../shared/conversation/pr-merge-status";
import type { QueueItem, MessageDependencies } from "./message-port";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import type { WorktreePreparation } from "../../../../shared/workspace/worktree-preparation";
import type { ScheduleTaskSummary } from "../../../../shared/schedule/task";
export type ConversationError = {
  code:
    | "not_found"
    | "invalid_input"
    | "conflict"
    | "unanswered_questions"
    | "answers_changed"
    | "internal"
    | "runner_unavailable"
    | "worktree_failed";
  message: string;
};
type ConversationWorktree = { id: string; path: string };
export type WorktreeReservation = ConversationWorktree & {
  branch: string;
  lease: WorktreeActivityLease;
};
export interface ConversationWorktrees {
  find(projectId: string, id: string): Promise<Result<ConversationWorktree, ConversationError>>;
  reserve(
    projectId: string,
    name?: string,
  ): Promise<Result<WorktreeReservation, ConversationError>>;
  abandon(worktreeId: string): Promise<Result<void, ConversationError>>;
  begin(input: {
    conversationId: string;
    worktreeId: string;
    projectId: string;
    lease: WorktreeActivityLease;
  }): void;
  retry(
    conversationId: string,
  ): Promise<Result<{ result: "started" }, { code: string; message: string }>>;
}
export type PendingAnswerDraft = PendingAnswers & { revision: number };
export interface ConversationRepository extends MessageRetractionReads {
  transaction<T>(operation: () => T): T;
  project(id: string): { id: string; path: string } | null;
  readSnapshot<T>(operation: () => T): T;
  conversation(id: string): PublicConversation | null;
  agentSwitchPreview(id: string, lastSeq: number): { handoff: boolean; discardsAnswers: boolean };
  draft(id: string): ConversationDraft | null;
  writeDraft(id: string, draft: ConversationDraft): void;
  queue(id: string): QueueItem[];
  editQueue(
    id: string,
    itemId: string,
    input: ConversationContent,
    context?: QueueDeliveryContext,
  ): QueueItem | null;
  removeQueue(id: string, itemId: string): QueueItem | null;
  returnStock(id: string): void;
  events(id: string, query?: { after?: number; before?: number; limit?: number }): StoredEvent[];
  toolResultContent(id: string, seq: number): string | null;
  latestPermissionRequest(
    id: string,
  ): Pick<Extract<StoredEvent, { type: "permission_request" }>, "seq" | "payload"> | null;
  unansweredQuestion(id: string): Extract<StoredEvent, { type: "question" }> | null;
  hasQuestionBefore(id: string, beforeSeq: number): boolean;
  pendingAnswers(id: string): PendingAnswerDraft | null;
  backgroundWait(id: string): BackgroundWait | null;
  statusLine(id: string): PublicStatusLine;
  saveAnswers(id: string, pending: PendingAnswers, now: number, secret?: number[]): void;
  discardSecretAnswers(id: string, questionSeq: number): void;
  discardSecretAnswersBefore(id: string, agentRevision: number): void;
  reconcileSecretAnswers(id?: string): void;
  pullRequestState(id: string): { state: string | null; mergedAt: number | null }[];
  stageEvents(id: string): { stage: string; at: number }[];
  currentStage(id: string): ConversationStageEventStage | null;
  mergeStatus(id: string): MergeStatus | null;
  prMergeStatus(id: string): PrMergeStatus | null;
  relatedConversations(id: string): RelatedConversation[];
  saveConversationStage(id: string, stage: string, at: number): void;
  appendStageEvent(
    id: string,
    stage: ConversationStageEventStage,
    trigger: StageTrigger,
    at: number,
  ): void;
  conversationStageState(id: string): {
    projectId: string;
    kind: string;
    stage: string | null;
    stageChangedAt: number | null;
    stageManual: boolean;
  } | null;
  saveConversationStatus(id: string, status: ConversationStatus, at: number): void;
  deleteUnmergedMergeApproval(id: string): void;
  deleteMergeQueue(id: string): boolean;
  queuedConversationIds(projectId: string): string[];
  deletePrMerge(id: string): boolean;
  worktreePreparation(id: string): WorktreePreparation | null;
  worktreePreparationByWorktree(worktreeId: string): { conversationId: string } | null;
  scheduleTasks(id: string): ScheduleTaskSummary[];
}
export type ImageStorage = {
  save(
    conversationId: string,
    imageId: string,
    mediaType: string,
    data: Uint8Array,
  ): Promise<Result<{ mediaType: string; bytes: number }, ConversationError>>;
  read(
    conversationId: string,
    imageId: string,
  ): Result<{ mediaType: string; data: Uint8Array<ArrayBuffer> }, ConversationError>;
};
export type ConversationDependencies = {
  repository: ConversationRepository;
  runner: MessageDependencies["runner"];
  images: ImageStorage;
  id(): string;
  now(): number;
  changed(
    id: string,
    parts: ("draft" | "queue" | "answers" | "stock" | "stage" | "merge" | "workspace")[],
  ): void;
  inboxChanged?(projectIds: string[]): void;
  reopened(ids: string[]): void;
  scheduleRetry?(conversationId: string): void;
};
export const emptyDraft = (draft: ConversationDraft | null): ConversationDraft | null =>
  draft && (draft.text || draft.images.length) ? draft : null;
export const missingConversation: ConversationError = {
  code: "not_found",
  message: "会話が見つかりません。",
};
export const missingImage: ConversationError = {
  code: "not_found",
  message: "画像が見つかりません。",
};
