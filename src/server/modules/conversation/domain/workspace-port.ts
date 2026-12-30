import type { Result } from "neverthrow";
import type { EndedWorktree } from "../../../../shared/lifecycle";
import type { EndWorktreeTarget } from "../../../../shared/workspace/end-worktree-target";
import type { EndWorkspace, MergeCleanupPort } from "./lifecycle";
import type { ConversationError, WorktreeReservation } from "./ports";

export type ConversationWorktree = { id: string; path: string };

export type ConversationMergeCleanupOptions = {
  serial<T>(id: string, run: () => Promise<T>): Promise<T>;
  now(): number;
  setTimeout(callback: () => void | Promise<void>, milliseconds: number): () => void;
  log(conversationId: string, message: string, error?: unknown): void;
  changed(projectId: string, conversationIds: string[]): void;
};

export interface ConversationWorkspacePort {
  find(projectId: string, id: string): Promise<Result<ConversationWorktree, ConversationError>>;
  reserve(
    projectId: string,
    name?: string,
  ): Promise<Result<WorktreeReservation, ConversationError>>;
  abandon(worktreeId: string): Promise<Result<void, ConversationError>>;
  workspace(conversationId: string): EndWorkspace;
  removeEnded(target: EndWorktreeTarget): Promise<EndedWorktree | null>;
  mergeCleanup(options: ConversationMergeCleanupOptions): MergeCleanupPort;
}
