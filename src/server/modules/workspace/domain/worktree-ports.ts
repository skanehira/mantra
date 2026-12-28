import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";
import type { ConversationStage } from "../../../../shared/activity/stage";
import type { Result } from "neverthrow";
import type { WorktreeItem } from "../../../../shared/api/worktree";
import type {
  WorktreeError,
  WorktreeGitPort,
  WorktreeProject,
} from "../../../../shared/workspace/git-types";
import type { TerminalDependencies } from "./terminal-ports";
import type { WorktreePreparationRepositoryPort } from "./worktree-preparation";

export type {
  GitWorktree,
  WorktreeError,
  WorktreeGitPort,
  WorktreeProject,
  WorktreeStatus,
} from "../../../../shared/workspace/git-types";
export { WORKTREE_CONFLICT, WORKTREE_CHANGED } from "../../../../shared/workspace/git-types";

export type WorktreeRecord = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  branchCreated: boolean;
  origin: "user";
  removedAt?: number | null;
  keepAfterConversation?: boolean;
};
export type WorktreeConversation = WorktreeItem["conversations"][number] & {
  cwd: string;
  worktreeId: string | null;
  closedAt: number | null;
  parentId: string | null;
  liveBackground: boolean;
  stage: ConversationStage | null;
  approvalMergedAt: number | null;
  mergedPrHeads: string[];
};
export type ConversationWorkspace = {
  worktreeId: string | null;
  liveBackground: boolean;
};
export type CleanupRequest = {
  conversationId: string;
  requestedAt: number;
  worktreeId: string;
  projectId: string;
};
export type WorktreeSnapshot = {
  project: WorktreeProject;
  worktrees: WorktreeRecord[];
  conversations: WorktreeConversation[];
};
export interface WorktreeRepositoryPort {
  snapshot(projectId: string): Result<WorktreeSnapshot, WorktreeError>;
  find(id: string, includeRemoved?: boolean): Result<WorktreeRecord, WorktreeError>;
  conversationWorkspace(id: string): Result<ConversationWorkspace | null, WorktreeError>;
  cleanupRequests(): Result<CleanupRequest[], WorktreeError>;
  clearCleanupRequest(conversationId: string, requestedAt: number): Result<void, WorktreeError>;
  discover(record: WorktreeRecord): Result<WorktreeRecord, WorktreeError>;
  reserve(record: WorktreeRecord): Result<void, WorktreeError>;
  abandon(id: string, now: number): Result<void, WorktreeError>;
  remove(
    record: WorktreeRecord,
    project: WorktreeProject,
    now: number,
  ): Result<string[], WorktreeError>;
}
export interface WorktreeUnitOfWorkPort {
  run<T>(
    operation: (repository: WorktreeRepositoryPort) => Result<T, WorktreeError>,
  ): Result<T, WorktreeError>;
}
export type WorktreeRemovalPlan = {
  worktreeRemoved: boolean;
  identity: string | null;
};
export interface WorktreeRemovalStoragePort {
  load(
    project: WorktreeProject,
    id: string,
  ): Promise<Result<WorktreeRemovalPlan | null, WorktreeError>>;
  save(
    project: WorktreeProject,
    id: string,
    plan: WorktreeRemovalPlan,
  ): Promise<Result<void, WorktreeError>>;
  clear(project: WorktreeProject, id: string): Promise<Result<void, WorktreeError>>;
  identity(project: WorktreeProject, path: string): Promise<Result<string | null, WorktreeError>>;
}
export type WorktreeDependencies = {
  repository: WorktreeRepositoryPort;
  preparations: WorktreePreparationRepositoryPort;
  activity: Pick<WorktreeActivity, "acquire">;
  unitOfWork: WorktreeUnitOfWorkPort;
  removals: WorktreeRemovalStoragePort;
  git: WorktreeGitPort;
  now: () => number;
  id: () => string;
  inboxChanged: (projectIds: string[]) => void;
  log?: (message: string, error?: unknown) => void;
  terminals?: TerminalDependencies;
};
