import type { Result } from "neverthrow";
import { closeWhileWorkingMessage } from "../../../../shared/lifecycle";
import type { RunState } from "../../../../shared/events";
import type {
  ClosedWorktree,
  ClosingSummary,
  ListedConversation,
  SearchResult,
} from "../../../../shared/lifecycle";

export const lifecycleMissing = { code: "not_found" as const, message: "会話が見つかりません。" };
export const lifecycleConflict = {
  code: "conflict" as const,
  message: "会話の状態が変わりました。読み直してから操作してください。",
};
export const closingConflict = {
  code: "conflict" as const,
  message: "締めくくれるのは会話です。",
};
export const workingConflict = {
  code: "conflict" as const,
  message: closeWhileWorkingMessage,
};

export function isWorking(state: RunState): boolean {
  return state === "working" || state === "waiting_answer" || state === "waiting_permission";
}

export type ConversationRecord = ListedConversation & {
  kind: string;
  projectId: string;
  cwd: string;
  parentId: string | null;
};
export type ClosingSource = {
  conversation: ConversationRecord;
  stock: ClosingSummary["remaining"]["stock"];
};

type NonGitRemaining = Pick<ClosingSummary["remaining"], "stock" | "runningThreads">;
export type ClosingGitSummary = {
  git: boolean;
  remaining: Omit<ClosingSummary["remaining"], keyof NonGitRemaining>;
};
export type Reservation = { id: string; token: string; complete(): Promise<void> };
export type LifecycleError = {
  code: "not_found" | "conflict" | "runner_unavailable" | "internal";
  message: string;
};

export interface LifecycleRepository {
  conversation(id: string): ConversationRecord | undefined;
  threads(id: string): ConversationRecord[];
  summary(id: string): ClosingSource | undefined;
  project(id: string): { conversations: ConversationRecord[] } | undefined;
  search(query: string, limit: number, workspaceId?: string): SearchResult[];
  transaction<T>(run: () => T): T;
  activeReservations(reservations: Reservation[]): boolean;
  close(id: string, at: number, conversationIds: string[]): { queueChanged: string[] };
  pendingWithdrawal(id: string, at: number): string[] | undefined;
  completeWithdrawal(id: string, at: number): void;
  delete(ids: string[]): void;
  relatedConversationIds(ids: string[]): string[];
  mergedApprovalCommits(cwd: string): string[];
  preparationState(id: string): "preparing" | "ready" | "failed" | null;
}

export type WithdrawalTarget =
  | { kind: "conversations"; ids: string[] }
  | { kind: "notifications"; ids: string[]; includeDismissed?: true };

export type ClosingWorkspace = { worktreeId: string | null; background: boolean };
export interface ClosedWorktreePort {
  workspace(conversationId: string): ClosingWorkspace;
  removeClosed(conversationId: string, background: boolean): Promise<ClosedWorktree | null>;
  removeDeleted(
    conversationId: string,
    workspace: ClosingWorkspace,
  ): Promise<ClosedWorktree | null>;
}

export interface MergeCleanupPort {
  processPending(): Promise<void>;
  processConversation(conversationId: string): Promise<void>;
}

export interface LifecycleDependencies {
  repository: LifecycleRepository;
  worktree: ClosedWorktreePort;
  git(cwd: string, mergedCommits?: readonly string[]): Promise<ClosingGitSummary>;
  reserve(id: string, onlyIdle: boolean): Promise<Result<Reservation, LifecycleError>>;
  withdraw(target: WithdrawalTarget): Promise<void>;
  removeImages(id: string): Promise<void>;
  changed(projectId: string, conversationIds: string[], parentId?: string): void;
  conversationChanged(conversationIds: string[]): void;
  scheduleDetach(conversationIds: string[]): void;
  mergeChanged?(conversationIds: string[]): void;
  mergeCleanup?: MergeCleanupPort;
  logWithdrawalFailure(id: string, error: unknown): void;
  now(): number;
  serial<T>(id: string, run: () => Promise<T>): Promise<T>;
}
