import { err, ok } from "neverthrow";
import { z } from "zod";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { deleteConversationImages } from "../../../../shared/images/store";
import { releaseReservationSchema } from "../../../../shared/ipc";
import type { EndedWorktree } from "../../../../shared/lifecycle";
import type { Logger } from "../../../../shared/log";
import { runnerUnavailable, type RunnerLink } from "../../../runner-link";
import { createGitCli } from "../../../../shared/workspace/git-cli";
import { createClosingGitCli } from "./closing-git-cli";
import type { WorktreeDependencies } from "../../workspace/domain/worktree-ports";
import { removeClosedWorktree } from "../../workspace/usecase/remove-closed-worktree";
import {
  lifecycleConflict,
  lifecycleMissing,
  type LifecycleDependencies,
} from "../domain/lifecycle";
import { createLifecycleRepository } from "./lifecycle-repository";
import { createEndCleanup } from "../usecase/end-cleanup";
import { createMergeCleanup } from "../../workspace/usecase/merge-cleanup";

const ipcError = z.object({ error: z.object({ message: z.string() }) });

export function createLifecycleDependencies(options: {
  database: () => OpenedDatabase;
  runner: Pick<RunnerLink, "forward">;
  worktrees: WorktreeDependencies;
  git?: LifecycleDependencies["git"];
  log: Logger;
  now: LifecycleDependencies["now"];
  withdraw: LifecycleDependencies["withdraw"];
  changed: LifecycleDependencies["changed"];
  conversationChanged: LifecycleDependencies["conversationChanged"];
  mergeChanged?: LifecycleDependencies["mergeChanged"];
  workspaceChanged?: (conversationIds: string[]) => void;
  clock?: { setTimeout(callback: () => void | Promise<void>, milliseconds: number): () => void };
  serial?: LifecycleDependencies["serial"];
}): LifecycleDependencies {
  const running = new Map<string, Promise<unknown>>();
  const repository = createLifecycleRepository(options.database, (conversationId, message, error) =>
    options.log({
      level: "warn",
      component: "server.conversation",
      conversation_id: conversationId,
      message,
      error,
    }),
  );
  const worktrees = options.worktrees;
  const serial: LifecycleDependencies["serial"] = async (id, run) => {
    if (options.serial) return options.serial(id, run);
    const previous = running.get(id);
    const task = (previous ?? Promise.resolve()).then(run, run);
    running.set(id, task);
    try {
      return await task;
    } finally {
      if (running.get(id) === task) running.delete(id);
    }
  };
  const mergeCleanup = createMergeCleanup({
    worktrees,
    serial,
    now: options.now,
    setTimeout: options.clock
      ? (callback, milliseconds) => options.clock!.setTimeout(callback, milliseconds)
      : (callback, milliseconds) => {
          const timer = setTimeout(callback, milliseconds);
          return () => clearTimeout(timer);
        },
    log: (conversationId, message, error) =>
      options.log({
        level: error === undefined ? "info" : "warn",
        component: "server.worktree",
        conversation_id: conversationId,
        message,
        ...(error === undefined ? {} : { error }),
      }),
    changed: (projectId, conversationIds) => {
      if (conversationIds.length > 0) {
        if (options.workspaceChanged) options.workspaceChanged(conversationIds);
        else options.conversationChanged(conversationIds);
      }
      options.changed(projectId, conversationIds);
    },
  });
  const logWorktree = (conversationId: string, message: string, error?: unknown) =>
    options.log({
      level: error === undefined ? "info" : "warn",
      component: "server.worktree",
      conversation_id: conversationId,
      message,
      ...(error === undefined ? {} : { error }),
    });
  const deps: LifecycleDependencies = {
    repository,
    worktree: {
      workspace(conversationId) {
        const current = worktrees.repository.conversationWorkspace(conversationId);
        return current.isOk() && current.value
          ? { worktreeId: current.value.worktreeId, background: current.value.liveBackground }
          : { worktreeId: null, background: false };
      },
      removeEnded: async (target) => {
        const removed = await removeClosedWorktree(target, worktrees);
        return target.kind === "delete"
          ? logKeptBranch(options.log, target.conversationId, removed)
          : removed;
      },
    },
    git: options.git ?? createClosingGitCli(createGitCli()),
    async reserve(id, onlyIdle, workingMessage) {
      const path = `/conversations/${encodeURIComponent(id)}/release`;
      const response = await options.runner.forward("POST", path + "/reserve", {
        only_idle: onlyIdle,
        ...(workingMessage ? { working_message: workingMessage } : {}),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 503) return err(runnerUnavailable);
        if (response.status === 404) return err(lifecycleMissing);
        const parsed = ipcError.safeParse(data);
        if (response.status === 409)
          return err({
            ...lifecycleConflict,
            message: parsed.success ? parsed.data.error.message : lifecycleConflict.message,
          });
        return err({
          code: "internal",
          message: "会話の実行を手放せませんでした。もう一度操作してください。",
        });
      }
      const reservation = releaseReservationSchema.safeParse(data);
      if (!reservation.success) return err(runnerUnavailable);
      const { token } = reservation.data;
      return ok({
        id,
        token,
        complete: async () => {
          await options.runner.forward("POST", path + "/complete", { token });
        },
      });
    },
    async removeImages(id) {
      try {
        if (!id || id === "." || id === ".." || /[\\/]/.test(id))
          throw new Error("画像の保存先が正しくありません");
        deleteConversationImages(options.database().sqlite, id);
      } catch (error) {
        options.log({
          level: "error",
          component: "server.conversation",
          conversation_id: id,
          message: "会話の画像を削除できませんでした。",
          error,
        });
      }
    },
    withdraw: options.withdraw,
    logWithdrawalFailure: (id, error) =>
      options.log({
        level: "error",
        component: "server.conversation",
        conversation_id: id,
        message: "終了した会話の通知を取り下げられませんでした。",
        error,
      }),
    logWorktreeKept: (conversationId, worktree) => {
      if (worktree.keptBranch)
        logWorktree(
          conversationId,
          `ブランチ ${worktree.keptBranch.name} は残しました: ${worktree.keptBranch.message}`,
        );
      if (worktree.result === "blocked")
        logWorktree(conversationId, `worktree ${worktree.name} は残しました: ${worktree.message}`);
      else if (worktree.result === "unknown")
        logWorktree(conversationId, `worktree ${worktree.name} を消せるか確かめられませんでした`);
    },
    changed: options.changed,
    conversationChanged: options.conversationChanged,
    scheduleDetach(conversationIds) {
      const failure = (error: unknown) =>
        options.log({
          level: "warn",
          component: "server.conversation",
          message: "定期タスクの紐付けを解除できませんでした。",
          error,
        });
      void options.runner
        .forward("POST", "/schedule/detach", { conversation_ids: conversationIds })
        .then((response) => {
          if (!response.ok) failure(`HTTP ${response.status}`);
        })
        .catch(failure);
    },
    ...(options.mergeChanged ? { mergeChanged: options.mergeChanged } : {}),
    mergeCleanup,
    now: options.now,
    serial,
  };
  deps.endCleanup = createEndCleanup(deps);
  return deps;
}

export function logKeptBranch(log: Logger, conversationId: string, worktree: EndedWorktree | null) {
  if (worktree?.keptBranch)
    log({
      level: "info",
      component: "server.worktree",
      conversation_id: conversationId,
      message: `ブランチ ${worktree.keptBranch.name} は残しました: ${worktree.keptBranch.message}`,
    });
  return worktree;
}
