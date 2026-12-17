import type { NotificationItem } from "../../../../shared/inbox/notification";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import type { ConversationStage } from "../../../../shared/activity/stage";
import type { Result } from "neverthrow";
import type { IssueState, IssueStopReason } from "../../../../shared/issue/state";
import type { ProgressEvent } from "../../conversation/domain/progress-port";
import type { Agent } from "../../../../shared/agent";
export type InboxConversation = {
  id: string;
  projectId: string;
  kind: string;
  issueId: string | null;
  parentConversationId: string | null;
  title: string | null;
  cwd: string;
  runState: string;
  stopReason: string | null;
  resetsAt: number | null;
  lastSeq: number;
  lastReadSeq: number;
  lastActivityAt: number | null;
  closedAt: number | null;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  pullRequests: InboxPullRequest[];
  stageEvents: InboxStageEvent[];
  backgroundWait: BackgroundWait | null;
  backgroundTasks: number;
  events: ProgressEvent[];
  questions: string[];
};
export type InboxPullRequest = {
  url: string;
  number: number;
  state: "open" | "merged" | "closed" | "not_found" | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  checks: "none" | "running" | "failed" | "passed" | null;
  mergedAt: number | null;
  headCommit: string | null;
  fetchError: string;
};
export type InboxStageEvent = {
  stage: string;
  at: number;
};
export type InboxIssue = {
  id: string;
  projectId: string;
  number: number;
  title: string;
  state: IssueState;
  stopReason: IssueStopReason | null;
  parentId: string | null;
  priority: "high" | "medium" | "low" | null;
  createdAt: number;
  closedAt: number | null;
  events: ProgressEvent[];
};
export type InboxProject = {
  id: string;
  name: string;
  flowPaused: boolean;
  autoStages: ("triage" | "design" | "impl")[];
  conversations: InboxConversation[];
  issues: InboxIssue[];
  dependencies: { issueId: string; dependsOnId: string }[];
  worktrees: { id: string; path: string; removedAt: number | null }[];
};
export type InboxSnapshot = { projects: InboxProject[]; flowPaused: boolean };
export type InboxError = { code: "not_found" | "internal"; message: string };
export type SwitcherSources = {
  snapshot: InboxSnapshot;
  workspaces: { id: string; name: string; projectIds: string[] }[];
  conversations: ReadonlyMap<string, { agent: Agent; worktreeName: string | null }>;
};
export interface InboxRepositoryPort {
  load(
    projectId?: string,
    options?: { workspaceId?: string; includeClosedStandaloneChats?: boolean },
  ): Result<InboxSnapshot, InboxError>;
  loadSwitcher(): Result<SwitcherSources, InboxError>;
}
export type InboxTerminal = {
  id: string;
  projectId: string | null;
  worktreeId: string | null;
  name: string;
};
export type CardProgress = { progress: number; task: string | null; startedAt: number | null };
export type InboxDependencies = {
  repository: InboxRepositoryPort;
  terminals?: () => InboxTerminal[];
  resetTime(at: number): string;
  progress?: (conversationIds: readonly string[]) => ReadonlyMap<string, CardProgress>;
  closedShown?: number;
  notifications?: {
    list(limit: number, workspaceId?: string): NotificationItem[];
    dismiss(ids: string[]): string[];
  };
};
