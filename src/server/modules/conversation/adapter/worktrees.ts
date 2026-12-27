import { stat } from "node:fs/promises";
import { err, ok, type Result } from "neverthrow";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import type { WorktreeDependencies } from "../../workspace/domain/worktree-ports";
import { reserveWorktree } from "../../workspace/usecase/create-worktree";
import type {
  ConversationError,
  ConversationWorktrees,
  WorktreeReservation,
} from "../domain/ports";

const missingWorktree: ConversationError = { code: "not_found", message: "worktree がありません" };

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
  deps: WorktreeDependencies,
  preparation?: ConversationPreparationRunner,
): ConversationWorktrees {
  return {
    async find(projectId, id) {
      const found = deps.repository.find(id);
      if (found.isErr()) return err(found.error);
      const { path } = found.value;
      if (found.value.projectId !== projectId) return err(missingWorktree);
      const state = deps.preparations.preparationState(id);
      if (state.isErr()) return err({ code: "internal", message: state.error.message });
      if (state.value === "preparing" || state.value === "failed") return err(missingWorktree);
      try {
        return (await stat(path)).isDirectory() ? ok({ id, path }) : err(missingWorktree);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "ENOTDIR"].includes(String(error.code))
        )
          return err(missingWorktree);
        return err({ code: "internal", message: "worktree のフォルダを確認できませんでした" });
      }
    },
    async reserve(projectId, name): Promise<Result<WorktreeReservation, ConversationError>> {
      const reserved = await reserveWorktree(projectId, name, deps);
      if (reserved.isErr()) return err(reserved.error);
      const record = reserved.value;
      const lease = deps.activity.acquire([record.id]);
      if (lease.isErr()) {
        deps.repository.abandon(record.id, deps.now());
        return err({ code: "conflict", message: "worktree を作成中です。" });
      }
      return ok({ id: record.id, path: record.path, branch: record.branch, lease: lease.value });
    },
    async abandon(worktreeId) {
      const abandoned = deps.repository.abandon(worktreeId, deps.now());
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
