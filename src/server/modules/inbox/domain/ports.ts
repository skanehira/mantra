import type { NotificationItem } from "../../../../shared/inbox/notification";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import type { ConversationStage } from "../../../../shared/activity/stage";
import type { MergeStatus } from "../../../../shared/conversation/merge-status";
import type { PrMergeStatus } from "../../../../shared/conversation/pr-merge-status";
import type { WorkTime } from "../../../../shared/activity/work-time";
import type { ColumnName, RowPlacement } from "../../../../shared/inbox/schema";
import type { Result } from "neverthrow";
import type { ProgressEvent } from "../../../../shared/progress/events";
import type { Agent } from "../../../../shared/agent";
import type { WorktreePreparationState } from "../../../../shared/workspace/worktree-preparation";
import type { ScheduleTaskSummary } from "../../../../shared/schedule/task";
export type InboxConversation = {
  id: string;
  projectId: string;
  kind: string;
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
  ended?: boolean;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  pullRequests: InboxPullRequest[];
  workTime: WorkTime | null;
  backgroundWait: BackgroundWait | null;
  backgroundTasks: number;
  events: ProgressEvent[];
  questions: string[];
  merge?: MergeStatus | null;
  prMerge?: PrMergeStatus | null;
  worktreePreparation?: { state: WorktreePreparationState; error: string | null } | null;
  scheduleTasks?: ScheduleTaskSummary[];
  scheduleTaskCount?: number;
};
export type InboxDoneWork = { completedAt: number; workDurationMs: number | null };
export type InboxPullRequest = {
  url: string;
  number: number;
  state: "open" | "merged" | "closed" | "not_found" | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  mergeable: "mergeable" | "conflicting" | "unknown" | null;
  checks: "none" | "running" | "failed" | "passed" | null;
  mergedAt: number | null;
  headCommit: string | null;
  fetchError: string;
};
export type InboxProject = {
  id: string;
  name: string;
  closedChatCount: number;
  colorIndex?: number;
  conversations: InboxConversation[];
};
export type InboxSnapshot = { projects: InboxProject[]; columnOrder?: ColumnName[] };
export type InboxError = { code: "not_found" | "internal"; message: string };
export type SwitcherSources = {
  snapshot: InboxSnapshot;
  workspaces: { id: string; name: string; projectIds: string[] }[];
  conversations: ReadonlyMap<string, { agent: Agent; worktreeName: string | null }>;
};
export type ConversationPlacement = { projectId: string; placement: RowPlacement | null };
export interface InboxRepositoryPort {
  load(
    projectId?: string,
    options?: { workspaceId?: string; includeClosedStandaloneChats?: boolean },
  ): Result<InboxSnapshot, InboxError>;
  loadSwitcher(): Result<SwitcherSources, InboxError>;
  loadDoneWork(conversationIds: readonly string[]): Result<Map<string, InboxDoneWork>, InboxError>;
  loadPlacement?(conversationId: string): Result<ConversationPlacement | null, InboxError>;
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
