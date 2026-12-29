import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import {
  worktreeConversationCompleted,
  type CleanupRequest,
  type WorktreeDependencies,
  type WorktreeSnapshot,
} from "../domain/worktree-ports";
import { removeWorktree } from "./remove-worktree";

const retryIntervalMs = 100;
const leaseTimeoutMs = 5_000;
const unknownRetryMs = 30_000;

export type MergeCleanupDependencies = {
  worktrees: WorktreeDependencies;
  serial<T>(id: string, run: () => Promise<T>): Promise<T>;
  now(): number;
  setTimeout(callback: () => void | Promise<void>, milliseconds: number): () => void;
  log(conversationId: string, message: string, error?: unknown): void;
  changed(projectId: string, conversationIds: string[]): void;
};

export type MergeCleanup = {
  processPending(): Promise<void>;
  processConversation(conversationId: string): Promise<void>;
};

export function createMergeCleanup(deps: MergeCleanupDependencies): MergeCleanup {
  const retries = new Map<string, () => void>();
  const wait = (milliseconds: number) =>
    new Promise<void>((resolve) => {
      deps.setTimeout(() => resolve(), milliseconds);
    });
  const cancelRetry = (id: string) => {
    const cancel = retries.get(id);
    if (!cancel) return;
    cancel();
    retries.delete(id);
  };
  const scheduleRetry = (id: string) => {
    cancelRetry(id);
    const cancel = deps.setTimeout(async () => {
      retries.delete(id);
      try {
        await runConversation(id);
      } catch (error) {
        deps.log(id, "マージが済んだときの片付けの再試行に失敗しました。", error);
      }
    }, unknownRetryMs);
    retries.set(id, cancel);
  };
  const requestFor = (id: string): CleanupRequest | null => {
    const result = deps.worktrees.repository.cleanupRequests();
    if (result.isErr()) {
      deps.log(id, "片付けの依頼を読めませんでした。", result.error);
      return null;
    }
    return result.value.find((request) => request.conversationId === id) ?? null;
  };
  const clear = (request: CleanupRequest) => {
    const result = deps.worktrees.repository.clearCleanupRequest(
      request.conversationId,
      request.requestedAt,
    );
    if (result.isErr())
      deps.log(request.conversationId, "片付けの依頼を空にできませんでした。", result.error);
  };
  const unknown = (request: CleanupRequest, reason: string) => {
    deps.log(
      request.conversationId,
      `マージが済んだときの片付けで worktree を消せるか確かめられませんでした: ${reason}`,
    );
    scheduleRetry(request.conversationId);
  };
  const acquireLease = async (worktreeId: string): Promise<WorktreeActivityLease | null> => {
    const start = deps.now();
    for (;;) {
      const lease = deps.worktrees.activity.acquire([worktreeId]);
      if (lease.isOk()) return lease.value;
      if (lease.error.code !== "conflict" || deps.now() - start >= leaseTimeoutMs) return null;
      await wait(retryIntervalMs);
    }
  };
  const runConversation = async (id: string): Promise<void> => {
    cancelRetry(id);
    const request = requestFor(id);
    if (!request) return;
    const before = deps.worktrees.repository.snapshot(request.projectId);
    if (before.isErr()) {
      if (before.error.code === "not_found") {
        clear(request);
        deps.log(id, "マージが済んだときの片付けをしませんでした: プロジェクトがありません。");
        return;
      }
      unknown(request, `プロジェクトを読めませんでした: ${before.error.message}`);
      return;
    }
    if (!cleanupAllowed(before.value, request)) {
      clear(request);
      deps.log(id, "マージが済んだときの片付けをしませんでした: 会話か承認の状態が変わりました。");
      return;
    }
    const record = deps.worktrees.repository.find(request.worktreeId, true);
    if (record.isErr()) {
      if (record.error.code === "not_found") {
        clear(request);
        deps.log(id, "マージが済んだときの片付けをしませんでした: worktree の記録がありません。");
        return;
      }
      unknown(request, record.error.message);
      return;
    }
    if (record.value.removedAt != null) {
      clear(request);
      deps.log(id, "マージが済んだときの片付けをしませんでした: worktree はもう消えています。");
      return;
    }
    const lease = await acquireLease(request.worktreeId);
    if (!lease) {
      unknown(request, "worktree の排他を取れませんでした。");
      return;
    }
    try {
      const current = deps.worktrees.repository.snapshot(request.projectId);
      if (current.isErr()) {
        unknown(request, `worktree の状態を読めませんでした: ${current.error.message}`);
        return;
      }
      if (!cleanupAllowed(current.value, request)) {
        clear(request);
        deps.log(
          id,
          "マージが済んだときの片付けをしませんでした: 会話か承認の状態が変わりました。",
        );
        return;
      }
      const latest = deps.worktrees.repository.find(request.worktreeId, true);
      if (latest.isErr()) {
        if (latest.error.code === "not_found") {
          clear(request);
          deps.log(id, "マージが済んだときの片付けをしませんでした: worktree の記録がありません。");
          return;
        }
        unknown(request, latest.error.message);
        return;
      }
      if (latest.value.removedAt != null) {
        clear(request);
        deps.log(id, "マージが済んだときの片付けをしませんでした: worktree はもう消えています。");
        return;
      }
      const removed = await removeWorktree(
        request.worktreeId,
        deps.worktrees,
        { kind: "cleanup", conversationId: id },
        lease,
      );
      if (removed.isErr()) {
        if (removed.error.code === "conflict" && removed.error.details?.reason) {
          clear(request);
          deps.log(
            id,
            `マージが済んだときの片付けで worktree を残しました: ${removed.error.message}`,
          );
        } else if (removed.error.code === "not_found") {
          clear(request);
          deps.log(id, "マージが済んだときの片付けをしませんでした: worktree がありません。");
        } else {
          unknown(request, removed.error.message);
        }
        return;
      }
      const outcome = removed.value;
      if (outcome.kind === "removed") {
        clear(request);
        if (outcome.keptBranch)
          deps.log(
            id,
            `マージが済んだときの片付けでブランチ ${outcome.keptBranch.name} は残しました: ${outcome.keptBranch.message}`,
          );
        deps.log(id, "マージが済んだときの片付けで worktree を消しました。");
        deps.changed(request.projectId, outcome.moved ?? []);
        return;
      }
      clear(request);
      const reason =
        outcome.kind === "shared"
          ? "ほかの会話が使っています"
          : outcome.kind === "background"
            ? "裏の作業が動いているため消していません"
            : outcome.kind === "protected"
              ? "CLI の履歴から引き継いだ worktree です"
              : "会話か承認の状態が変わりました";
      deps.log(id, `マージが済んだときの片付けで worktree を残しました: ${reason}`);
    } finally {
      lease.release();
    }
  };

  const processConversation = async (conversationId: string): Promise<void> => {
    await deps.serial(conversationId, () => runConversation(conversationId));
  };

  return {
    async processPending() {
      const requests = deps.worktrees.repository.cleanupRequests();
      if (requests.isErr()) {
        deps.log("", "片付けの依頼を読めませんでした。", requests.error);
        return;
      }
      await Promise.all(
        requests.value.map((request) => processConversation(request.conversationId)),
      );
    },
    processConversation,
  };
}

function cleanupAllowed(snapshot: WorktreeSnapshot, request: CleanupRequest) {
  const conversation = snapshot.conversations.find(
    (conversation) => conversation.id === request.conversationId,
  );
  return (
    !!conversation &&
    worktreeConversationCompleted(conversation) &&
    conversation.worktreeId === request.worktreeId &&
    conversation.approvalMergedAt !== null
  );
}
