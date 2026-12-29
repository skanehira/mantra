import type { Result } from "neverthrow";
import type { ConversationStage } from "../../../../shared/activity/stage";
import type {
  PrMergeRow,
  PrMergeWaitingKind,
} from "../../../../shared/conversation/pr-merge-status";
import type {
  PullRequestChecks,
  PullRequestMergeable,
  PullRequestState,
} from "../../../../shared/pull-request/pr-stage";

export type PrMergeConversation = {
  id: string;
  projectId: string;
  projectPath: string;
  projectDefaultBranch: string;
  projectRemoved: boolean;
  kind: string;
  title: string;
  cwd: string;
  worktreeId: string | null;
  runState: string;
  backgroundAlive: boolean;
  closedAt: number | null;
  ended: boolean;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
};

export type PrMergeWorktree = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  removedAt: number | null;
};

export type PrMergeApproval = {
  worktreeId: string;
  branch: string;
  commit: string;
  issues: number[];
  mergedAt: number | null;
  mergingStartedAt: number | null;
  mergeFailedIssues: number[];
};

export type PrMergePullRequest = {
  url: string;
  number: number;
  state: PullRequestState | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  mergeable: PullRequestMergeable | null;
  checks: PullRequestChecks | null;
  mergedAt: number | null;
  headCommit: string | null;
  fetchError: string;
};

export type PrMergeStore = {
  transaction<T>(operation: () => T): T;
  conversation(id: string): PrMergeConversation | null;
  worktree(id: string): PrMergeWorktree | null;
  approval(conversationId: string): PrMergeApproval | null;
  prMerge(conversationId: string): PrMergeRow | null;
  pullRequestFor(conversationId: string, url: string): PrMergePullRequest | null;
  countedPullRequests(conversationId: string): number;
  hasPendingQuestion(conversationId: string): boolean;
  queueRow(conversationId: string): {
    queuedAt: number | null;
    resolvingSince: number | null;
    autoMerges: number;
  } | null;
  startPrMerge(input: { conversationId: string; at: number }): void;
  resumePrMerge(input: {
    conversationId: string;
    at: number;
    state: "waiting_ci" | "creating";
  }): boolean;
  bindPullRequest(input: {
    conversationId: string;
    url: string;
    number: number;
    at: number;
  }): boolean;
  setPrMergeWaiting(input: {
    conversationId: string;
    kind: PrMergeWaitingKind;
    reason: string;
  }): boolean;
  setPrMergeWaitingCi(input: { conversationId: string; ciSince: number }): boolean;
  clearPrMergeWaiting(conversationId: string): boolean;
  startFixing(input: { conversationId: string; fixHeadCommit: string }): boolean;
  setPrMergeMerging(conversationId: string): boolean;
  completePrMerge(input: { conversationId: string; at: number }): boolean;
  finishPrMergeIssues(input: { conversationId: string; failedIssues: number[] }): void;
  deletePrMerge(conversationId: string): void;
  recoverStartup(): { changedIds: string[]; cleanupIds: string[] };
};

export type PrMergeGh = {
  merge(url: string, cwd: string): Promise<Result<void, string>>;
};

export type GhIssues = {
  close(
    numbers: readonly number[],
    cwd: string,
    beforeClose?: (number: number) => void,
  ): Promise<{ closed: number[]; failed: number[] }>;
};
