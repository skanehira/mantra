import type { Result } from "neverthrow";
import type {
  ConversationStage,
  ConversationStageEventStage,
  StageTrigger,
} from "../../../../shared/activity/stage";
import type {
  PullRequestChecks,
  PullRequestSource,
  PullRequestState,
  StoredPullRequest,
} from "../../../../shared/pull-request/pr-stage";

export type StoredPullRequestRow = StoredPullRequest & {
  conversationId: string;
  source: PullRequestSource;
  fetchedAt: number | null;
};

export type PullRequestConversation = {
  id: string;
  projectId: string;
  projectPath: string;
  projectRemoved: boolean;
  projectDefaultBranch: string;
  kind: string;
  cwd: string;
  worktreeId: string | null;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  closedAt: number | null;
  lastSeq: number;
};

export type MergeApprovalWriter = {
  saveApproval(row: {
    conversationId: string;
    worktreeId: string;
    branch: string;
    commit: string;
    issues: number[];
    createdAt: number;
  }): void;
  deleteUnmerged(conversationId: string): void;
};

export type PullRequestStore = {
  transaction<T>(operation: () => T): T;
  conversation(id: string): PullRequestConversation | null;
  pullRequests(id: string): StoredPullRequestRow[];
  stageEvents(id: string): { seq: number; stage: ConversationStageEventStage; at: number }[];
  addPullRequest(row: {
    conversationId: string;
    url: string;
    source: PullRequestSource;
    number: number;
    createdAt: number;
  }): boolean;
  savePullRequest(row: {
    conversationId: string;
    url: string;
    values: {
      state: PullRequestState;
      isDraft: boolean;
      reviewDecision: string;
      reviewRequested: boolean;
      checks: PullRequestChecks;
      mergedAt: number | null;
      headCommit: string;
      fetchedAt: number;
      fetchError: string;
      number?: number;
    };
  }): void;
  saveFetchError(row: {
    conversationId: string;
    url: string;
    fetchError: string;
    fetchedAt: number;
  }): void;
  saveConversationStage(id: string, stage: ConversationStage, at: number): void;
  developerInputAfter(conversationId: string, seq: number): boolean;
  revertFinishedStage(conversationId: string, at: number): boolean;
  appendStageEvent(row: {
    conversationId: string;
    stage: ConversationStageEventStage;
    trigger: StageTrigger;
    at: number;
  }): void;
  duePullRequests(): { conversationId: string; url: string }[];
  openChatConversationIds(): string[];
  migrationBranchScanDone(): boolean;
  markMigrationBranchScanDone(): void;
  worktreeBranch(worktreeId: string): string | null;
  conversationStartedAt(conversationId: string): number;
};

export type GhPullRequestError = {
  kind: "not_found" | "failed";
  message: string;
};

export type GhPullRequestView = {
  url: string;
  number: number;
  state: PullRequestState;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  checks: PullRequestChecks;
  mergedAt: number | null;
  headCommit: string;
};

export type GhPullRequestCandidate = {
  url: string;
  number: number;
  createdAt: number;
};

export type GhPullRequests = {
  view(url: string, cwd: string): Promise<Result<GhPullRequestView, GhPullRequestError>>;
  listByHead(
    head: string,
    cwd: string,
  ): Promise<Result<GhPullRequestCandidate[], GhPullRequestError>>;
};
