import { err, ok, type Result } from "neverthrow";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import type {
  ConversationError,
  ConversationWorktrees,
  WorktreeReservation,
} from "../domain/ports";
import type { ConversationWorkspacePort } from "../domain/workspace-port";

export type ConversationPreparationRunner = {
  start(input: {
    conversationId: string;
    worktreeId: string;
    projectId: string;
    lease: WorktreeActivityLease;
  }): void;
  retry(
    conversationId: string,
  ): Promise<Result<{ result: "started" }, { code: string; message: string }>>;
};

export function createConversationWorktrees(
  deps: ConversationWorkspacePort,
  preparation?: ConversationPreparationRunner,
): ConversationWorktrees {
  return {
    async find(projectId, id) {
      const found = await deps.find(projectId, id);
      return found.isErr() ? err(found.error) : ok(found.value);
    },
    async reserve(projectId, name): Promise<Result<WorktreeReservation, ConversationError>> {
      const reserved = await deps.reserve(projectId, name);
      return reserved.isErr() ? err(reserved.error) : ok(reserved.value);
    },
    async abandon(worktreeId) {
      const abandoned = await deps.abandon(worktreeId);
      return abandoned.isErr() ? err(abandoned.error) : ok(undefined);
    },
    begin(input) {
      if (!preparation) throw new Error("worktree の準備の実行が組み立てられていません。");
      preparation.start(input);
    },
    async retry(conversationId) {
      if (!preparation)
        return err({
          code: "internal",
          message: "worktree の準備の実行が組み立てられていません。",
        });
      return preparation.retry(conversationId);
    },
  };
}
