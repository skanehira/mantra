import type { Result } from "neverthrow";
import type {
  ConversationStage,
  ConversationStageEventStage,
} from "../../../../shared/activity/stage";
import type { MergePhase } from "../../../../shared/conversation/merge-status";
export { mergeInterruptedMessage } from "../../../../shared/conversation/merge-status";

export type MergeApprovalRow = {
  conversationId: string;
  worktreeId: string;
  branch: string;
  commit: string;
  issues: number[];
  createdAt: number;
  mergedAt: number | null;
  mergeCommit: string | null;
  mergingStartedAt: number | null;
  mergePhase: MergePhase | null;
  mergeIssue: number | null;
  mergeError: string | null;
  mergeFailedIssues: number[];
};

export type MergeQueueRow = {
  conversationId: string;
  queuedAt: number | null;
  resolvingSince: number | null;
  autoMerges: number;
};

export type MergeApprovalConversation = {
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
  lastSeq: number;
};

export type MergeApprovalWorktree = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  removedAt: number | null;
};

export type MergeApprovalStore = {
  transaction<T>(operation: () => T): T;
  conversation(id: string): MergeApprovalConversation | null;
  worktree(id: string): MergeApprovalWorktree | null;
  approval(conversationId: string): MergeApprovalRow | null;
  saveApproval(row: {
    conversationId: string;
    worktreeId: string;
    branch: string;
    commit: string;
    issues: number[];
    createdAt: number;
  }): void;
  setMergeCommit(conversationId: string, commit: string): void;
  clearMergeCommit(conversationId: string): void;
  startMerging(input: { conversationId: string; at: number }): void;
  setMergePhase(input: {
    conversationId: string;
    phase: MergePhase;
    issue: number | null;
  }): boolean;
  failMerge(input: { conversationId: string; message: string }): void;
  clearMergeProgress(conversationId: string): void;
  recoverInterruptedMerges(): string[];
  deleteUnmerged(conversationId: string): void;
  countedPullRequests(conversationId: string): number;
  markMerged(input: { conversationId: string; at: number; mergeCommit: string }): void;
  markConflict(input: { conversationId: string; at: number }): void;
  sourceConversationFor(targetId: string): string | null;
  hasPendingQuestion(conversationId: string): boolean;
  decidedStage(conversationId: string): string;
  queueRow(conversationId: string): MergeQueueRow | null;
  queuedHead(projectId: string): string | null;
  queuedInProject(projectId: string): string[];
  enqueue(input: {
    conversationId: string;
    at: number;
    autoMerges?: number;
    deletePrMerge?: boolean;
  }): void;
  deleteQueue(conversationId: string): boolean;
  takeHead(input: { conversationId: string; at: number }): boolean;
  finishMerged(input: { conversationId: string; failedIssues: number[] }): void;
  projectsWithQueuedRows(): string[];
  deleteIdleQueueRows(): void;
  projectOf(conversationId: string): string | null;
  hasPrMergeRow(conversationId: string): boolean;
  prMergeRow(conversationId: string): {
    state: "creating" | "waiting_ci" | "fixing" | "merging" | "waiting_human";
  } | null;
  openPullRequestCount(conversationId: string): number;
};

export type DefaultBranchWorktree = {
  path: string;
  temporary: boolean;
};

export type MergeGit = {
  worktreeHead(cwd: string): Promise<Result<string, string>>;
  findDefaultBranchWorktree(
    projectPath: string,
    defaultBranch: string,
  ): Promise<Result<DefaultBranchWorktree | null, string>>;
  createTemporaryWorktree(
    projectPath: string,
    defaultBranch: string,
  ): Promise<Result<DefaultBranchWorktree, string>>;
  removeTemporaryWorktree(projectPath: string, path: string): Promise<Result<void, string>>;
  uncommittedChanges(cwd: string): Promise<Result<string[], string>>;
  inMergeOrRebase(worktreePath: string): Promise<Result<boolean, string>>;
  defaultBranchTip(
    projectPath: string,
    defaultBranch: string,
  ): Promise<Result<string | null, string>>;
  mergeTree(
    projectPath: string,
    ours: string,
    theirs: string,
  ): Promise<Result<{ conflict: boolean; tree: string | null }, string>>;
  commitMessage(projectPath: string, from: string, to: string): Promise<Result<string, string>>;
  commitTree(
    projectPath: string,
    tree: string,
    parent: string,
    message: string,
  ): Promise<Result<string, string>>;
  resetHard(worktreePath: string, commit: string): Promise<Result<void, string>>;
  parentOf(projectPath: string, commit: string): Promise<Result<string | null, string>>;
  hasOrigin(projectPath: string): Promise<Result<boolean, string>>;
  dependencyDefinitionsChanged(
    cwd: string,
    from: string,
    to: string,
  ): Promise<Result<boolean, string>>;
  hasPackageJson(cwd: string): Promise<boolean>;
  hasNodeModules(cwd: string): Promise<boolean>;
  installDependencies(cwd: string): Promise<Result<void, string>>;
  pushDefaultBranch(
    cwd: string,
    defaultBranch: string,
    commit: string,
  ): Promise<Result<void, string>>;
  fetchDefaultBranch(
    projectPath: string,
    defaultBranch: string,
  ): Promise<Result<string | null, string>>;
  isAncestor(
    projectPath: string,
    ancestor: string,
    descendant: string,
  ): Promise<Result<boolean, string>>;
};

export type GhIssues = {
  close(
    numbers: readonly number[],
    cwd: string,
    beforeClose?: (number: number) => void,
  ): Promise<{ closed: number[]; failed: number[] }>;
};

export type { StageApprovalInput } from "../../../../shared/activity/stage";

export type MergeApprovalEventStage = ConversationStageEventStage;
