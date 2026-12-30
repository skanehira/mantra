import { stat } from "node:fs/promises";
import { err, ok } from "neverthrow";
import type { EndWorktreeTarget } from "../../../../shared/workspace/end-worktree-target";
import type { WorktreeDependencies } from "../domain/worktree-ports";
import { reserveWorktree } from "../usecase/create-worktree";
import { removeClosedWorktree } from "../usecase/remove-closed-worktree";
import { createMergeCleanup } from "../usecase/merge-cleanup";

const missingWorktree = { code: "not_found" as const, message: "worktree がありません" };

export function createConversationWorkspacePort(deps: WorktreeDependencies) {
  return {
    async find(projectId: string, id: string) {
      const found = deps.repository.find(id);
      if (found.isErr()) return err(found.error);
      const { path } = found.value;
      if (found.value.projectId !== projectId) return err(missingWorktree);
      const state = deps.preparations.preparationState(id);
      if (state.isErr()) return err({ code: "internal" as const, message: state.error.message });
      if (state.value === "preparing" || state.value === "failed") return err(missingWorktree);
      try {
        if (!(await stat(path)).isDirectory()) return err(missingWorktree);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "ENOTDIR"].includes(String(error.code))
        )
          return err(missingWorktree);
        return err({
          code: "internal" as const,
          message: "worktree のフォルダを確認できませんでした",
        });
      }
      return ok({ id, path });
    },
    async reserve(projectId: string, name?: string) {
      const reserved = await reserveWorktree(projectId, name, deps);
      if (reserved.isErr()) return err(reserved.error);
      const record = reserved.value;
      const lease = deps.activity.acquire([record.id]);
      if (lease.isErr()) {
        deps.repository.abandon(record.id, deps.now());
        return err({ code: "conflict" as const, message: "worktree を作成中です。" });
      }
      return ok({ id: record.id, path: record.path, branch: record.branch, lease: lease.value });
    },
    async abandon(worktreeId: string) {
      const abandoned = deps.repository.abandon(worktreeId, deps.now());
      return abandoned.isErr() ? err(abandoned.error) : ok(undefined);
    },
    workspace(conversationId: string) {
      const current = deps.repository.conversationWorkspace(conversationId);
      return current.isOk() && current.value
        ? { worktreeId: current.value.worktreeId, background: current.value.liveBackground }
        : { worktreeId: null, background: false };
    },
    removeEnded(target: EndWorktreeTarget) {
      return removeClosedWorktree(target, deps);
    },
    mergeCleanup(options: {
      serial<T>(id: string, run: () => Promise<T>): Promise<T>;
      now(): number;
      setTimeout(callback: () => void | Promise<void>, milliseconds: number): () => void;
      log(conversationId: string, message: string, error?: unknown): void;
      changed(projectId: string, conversationIds: string[]): void;
    }) {
      return createMergeCleanup({ worktrees: deps, ...options });
    },
  };
}
