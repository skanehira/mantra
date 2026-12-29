import type { Result } from "neverthrow";
import type { ConversationStage, StagePullRequest } from "../../../../shared/activity/stage";
import type {
  WorktreePreparationPhase,
  WorktreePreparationState,
} from "../../../../shared/workspace/worktree-preparation";
import type { WorktreeError } from "./worktree-ports";

export type PreparationRecord = {
  conversationId: string;
  worktreeId: string;
  state: WorktreePreparationState;
  phase: WorktreePreparationPhase | null;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  notice: string | null;
};

export type PreparationConversation = {
  id: string;
  projectId: string;
  kind: string;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  cwd: string;
  worktreeId: string | null;
  pullRequests: StagePullRequest[];
};

export type PreparationProject = {
  id: string;
  path: string;
  defaultBranch: string;
  removedAt: number | null;
};

export type WorktreePreparationRepositoryPort = {
  find(conversationId: string): Result<PreparationRecord | null, WorktreeError>;
  findByWorktree(worktreeId: string): Result<PreparationRecord | null, WorktreeError>;
  conversation(id: string): Result<PreparationConversation | null, WorktreeError>;
  project(id: string): Result<PreparationProject | null, WorktreeError>;
  updatePhase(
    conversationId: string,
    phase: WorktreePreparationPhase,
  ): Result<boolean, WorktreeError>;
  complete(
    conversationId: string,
    notice: string | null,
    finishedAt: number,
  ): Result<boolean, WorktreeError>;
  fail(conversationId: string, error: string, finishedAt: number): Result<boolean, WorktreeError>;
  startRetry(conversationId: string, startedAt: number): Result<boolean, WorktreeError>;
  failRetry(conversationId: string, error: string, finishedAt: number): Result<void, WorktreeError>;
  failPreparing(
    reason: string,
    finishedAt: number,
    projectId?: string,
  ): Result<string[], WorktreeError>;
  preparingForProject(projectId: string): Result<PreparationRecord[], WorktreeError>;
  queuedCount(conversationId: string): Result<number, WorktreeError>;
  otherConversationsUsing(
    worktreeId: string,
    path: string,
    conversationId: string,
  ): Result<boolean, WorktreeError>;
  blockedWorktreeIds(projectId: string): Result<string[], WorktreeError>;
  preparationState(worktreeId: string): Result<WorktreePreparationState | null, WorktreeError>;
};
