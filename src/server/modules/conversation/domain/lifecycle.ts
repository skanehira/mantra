import type { Result } from "neverthrow";
import {
  completeWhileWorkingMessage,
  withdrawWhileWorkingMessage,
  type EndedWorktree,
  type ListedConversation,
  type RemainingSummary,
  type SearchResult,
} from "../../../../shared/lifecycle";
import {
  decideConversationStage,
  isCompletedStage,
  isEndedStage,
  type ConversationStage,
  type ConversationStageEventStage,
  type StagePullRequest,
} from "../../../../shared/activity/stage";
import type { RunState } from "../../../../shared/events";
import type { EndWorktreeTarget } from "../../workspace/domain/worktree-ports";
export type { EndWorktreeTarget };

export const lifecycleMissing = { code: "not_found" as const, message: "会話が見つかりません。" };
export const lifecycleConflict = {
  code: "conflict" as const,
  message: "会話の状態が変わりました。読み直してから操作してください。",
};
export const completeChatConflict = {
  code: "conflict" as const,
  message: "完了にできるのは会話です。",
};
export const withdrawChatConflict = {
  code: "conflict" as const,
  message: "取り下げられるのは会話です。",
};
export const remainingChatConflict = {
  code: "conflict" as const,
  message: "残っているものを確かめられるのは会話です。",
};
export const completedWithdrawConflict = {
  code: "conflict" as const,
  message:
    "完了した会話は取り下げられません。続きを送るか、ステータスを変えてから取り下げてください",
};
export const completeWorkingConflict = {
  code: "conflict" as const,
  message: completeWhileWorkingMessage,
};
export const withdrawWorkingConflict = {
  code: "conflict" as const,
  message: withdrawWhileWorkingMessage,
};

export function isWorking(state: RunState): boolean {
  return state === "working" || state === "waiting_answer" || state === "waiting_permission";
}

export type ConversationRecord = Omit<ListedConversation, "stage"> & {
  kind: string;
  projectId: string;
  cwd: string;
  parentId: string | null;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  closedAt: number | null;
  pullRequests: StagePullRequest[];
};
export type RemainingSource = {
  conversation: ConversationRecord;
  stock: RemainingSummary["remaining"]["stock"];
};

type NonGitRemaining = Pick<RemainingSummary["remaining"], "stock" | "runningThreads">;
export type RemainingGitSummary = {
  git: boolean;
  remaining: Omit<RemainingSummary["remaining"], keyof NonGitRemaining>;
};
export type Reservation = { id: string; token: string; complete(): Promise<void> };
export type LifecycleError = {
  code: "not_found" | "conflict" | "runner_unavailable" | "internal";
  message: string;
};

export function resolvedConversationStage(
  conversation: Pick<ConversationRecord, "kind" | "stage" | "stageChangedAt" | "stageManual"> & {
    pullRequests: readonly StagePullRequest[];
  },
): ConversationStageEventStage {
  return decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
  }).stage;
}

export function isEndedConversation(conversation: ConversationRecord): boolean {
  if (conversation.kind === "thread") return conversation.closedAt !== null;
  return isEndedStage(resolvedConversationStage(conversation));
}

export function isCompletedConversation(conversation: ConversationRecord): boolean {
  if (conversation.kind !== "chat") return false;
  return isCompletedStage(resolvedConversationStage(conversation));
}

export function isWithdrawnConversation(conversation: ConversationRecord): boolean {
  return conversation.kind === "chat" && resolvedConversationStage(conversation) === "withdrawn";
}

export type PendingWithdrawal = {
  conversationId: string;
  stageChangedAt: number;
  notificationIds: string[];
};

export interface LifecycleRepository {
  conversation(id: string): ConversationRecord | undefined;
  threads(id: string): ConversationRecord[];
  remainingSource(id: string): RemainingSource | undefined;
  project(id: string): { conversations: ConversationRecord[] } | undefined;
  search(query: string, limit: number, workspaceId?: string): SearchResult[];
  transaction<T>(run: () => T): T;
  activeReservations(reservations: Reservation[]): boolean;
  end(
    id: string,
    input: { at: number; stage: "done" | "withdrawn"; conversationIds: string[] },
  ): { queueChanged: string[] };
  pendingWithdrawal(id: string, at: number): string[] | undefined;
  pendingWithdrawalRecord(id: string): PendingWithdrawal | null;
  pendingWithdrawals(): PendingWithdrawal[];
  completeWithdrawal(id: string, at: number): void;
  delete(ids: string[]): void;
  relatedConversationIds(ids: string[]): string[];
  mergedApprovalCommits(cwd: string): string[];
  preparationState(id: string): "preparing" | "ready" | "failed" | null;
}

export type WithdrawalTarget =
  | { kind: "conversations"; ids: string[] }
  | { kind: "notifications"; ids: string[]; includeDismissed?: true };

export type EndWorkspace = { worktreeId: string | null; background: boolean };
export interface EndWorktreePort {
  workspace(conversationId: string): EndWorkspace;
  removeEnded(target: EndWorktreeTarget): Promise<EndedWorktree | null>;
}

export interface MergeCleanupPort {
  processPending(): Promise<void>;
  processConversation(conversationId: string): Promise<void>;
}

export interface EndCleanupPort {
  processPending(): Promise<void>;
  processConversation(conversationId: string): Promise<void>;
}

export interface LifecycleDependencies {
  repository: LifecycleRepository;
  worktree: EndWorktreePort;
  git(cwd: string, mergedCommits?: readonly string[]): Promise<RemainingGitSummary>;
  reserve(
    id: string,
    onlyIdle: boolean,
    workingMessage?: string,
  ): Promise<Result<Reservation, LifecycleError>>;
  withdraw(target: WithdrawalTarget): Promise<void>;
  removeImages(id: string): Promise<void>;
  changed(projectId: string, conversationIds: string[], parentId?: string): void;
  conversationChanged(conversationIds: string[]): void;
  scheduleDetach(conversationIds: string[]): void;
  mergeChanged?(conversationIds: string[]): void;
  mergeCleanup?: MergeCleanupPort;
  endCleanup?: EndCleanupPort;
  logWithdrawalFailure(id: string, error: unknown): void;
  logWorktreeKept(conversationId: string, worktree: EndedWorktree): void;
  now(): number;
  serial<T>(id: string, run: () => Promise<T>): Promise<T>;
}
