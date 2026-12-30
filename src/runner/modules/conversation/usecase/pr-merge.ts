import { err, ok, type Result } from "neverthrow";
import { resolve } from "node:path";
import {
  mergeInProgressMessage,
  mergeQueuedMessage,
} from "../../../../shared/conversation/merge-status";
import {
  prMergeActiveMessage,
  prMergeWaitingReasons,
} from "../../../../shared/conversation/pr-merge-status";
import { type OperationError } from "../../../../shared/conversation/operation";
import type { ConversationRuntime } from "./runtime";
import type { Clock } from "../../../../shared/clock";
import {
  updateGateMessage,
  updateGateRetryMs,
  type UpdateGate,
} from "../../../../shared/settings/update-gate";
import type { GhIssues, PrMergeGh, PrMergeStore } from "../domain/pr-merge";
import type { MergeGit } from "../../../../shared/conversation/merge-approval";

export type PrMergeStartResult = { result: "started" | "resumed" };

export type PrMergeDependencies = {
  runtime: ConversationRuntime;
  store: PrMergeStore;
  git: MergeGit;
  gh: PrMergeGh;
  ghIssues: GhIssues;
  now(): number;
  clock?: Clock;
  gate?: UpdateGate;
  mergeCompleted?(conversationId: string): void;
  log(conversationId: string, message: string, error?: unknown): void;
};

export type PrMerge = {
  startOrResume(id: string): Promise<Result<PrMergeStartResult, OperationError>>;
  process(conversationId: string, trigger: "check" | "turnEnded"): Promise<void>;
  bindPullRequest(conversationId: string, url: string, number: number): void;
  recover(): void;
  stop(): void;
};

const workInProgressMessage =
  "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。";

const createPrMessage =
  "マージ承認の会話で「PRマージ」が選ばれました。/workflow-create-pr の非対話モード (--yes) を使って、この会話のブランチから PR を作成してください。開発者はボタンで PR の作成を承認済みなので、作成の確認は取りません。PR の題名は会話の題名、本文は会話の変更内容と証跡から作ってください。作成した PR の URL を report_pull_request で知らせたら、この番を終えてください。PR のマージと issue の close はアプリが行います。自分で PR をマージしないでください。";

function fixMessage(
  pr: { number: number; checks: string | null; mergeable: string | null },
  defaultBranch: string,
): string {
  const messages: string[] = [];
  if (pr.checks === "failed")
    messages.push(
      `PR #${pr.number} の CI が失敗しています。gh pr checks や gh pr view で失敗の内容を確かめ、依頼の範囲で直してコミットし、PR のブランチへ push してください。振る舞いや仕様の判断が要るときは、勝手に変えずに開発者に質問してください。PR をマージしたり issue を閉じたりしないでください。push したらこの番を終えてください。CI がパスしたらアプリが PR をマージします。`,
    );
  if (pr.mergeable === "conflicting")
    messages.push(
      `PR #${pr.number} が既定ブランチ ${defaultBranch} とコンフリクトしています。PR のブランチで origin の既定ブランチを取り込み (git fetch origin ${defaultBranch} のあと git merge origin/${defaultBranch})、コンフリクトを解いてコミットし、PR のブランチへ push してください。振る舞いや仕様の判断が要るときは、勝手に変えずに開発者に質問してください。PR をマージしたり issue を閉じたりしないでください。push したらこの番を終えてください。CI がパスしたらアプリが PR をマージします。`,
    );
  return messages.join("\n\n");
}

const stateChanged = (uncommittedCount?: number): OperationError => ({
  code: "conflict",
  message: `マージ承認したときと作業場所の状態が変わっています。${
    uncommittedCount ? `作業場所に未コミットの変更が ${uncommittedCount} 件あります。` : ""
  }証跡を取り直して、もう一度マージ承認を知らせてください。`,
});

const internalError = (reason: string): OperationError => ({
  code: "internal",
  message: `PR を出してマージを始められませんでした。${reason}`,
});

export function createPrMerge(deps: PrMergeDependencies): PrMerge {
  const { runtime, store, git, gh, ghIssues } = deps;
  const locks = new Map<string, Promise<void>>();
  const gateRetries = new Map<string, () => void>();
  let stopped = false;

  function scheduleGateRetry(conversationId: string): void {
    if (stopped || gateRetries.has(conversationId) || !deps.clock) return;
    const cancel = deps.clock.setTimeout(() => {
      gateRetries.delete(conversationId);
      if (!stopped) void process(conversationId, "check");
    }, updateGateRetryMs);
    gateRetries.set(conversationId, cancel);
  }

  async function withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    locks.set(id, settled);
    try {
      return await run;
    } finally {
      if (locks.get(id) === settled) locks.delete(id);
    }
  }

  function publish(id: string): void {
    runtime.partsChanged(id, ["merge"]);
  }

  function setWaiting(
    id: string,
    kind: Parameters<PrMergeStore["setPrMergeWaiting"]>[0]["kind"],
    reason: string,
  ): void {
    const changed = store.transaction(() =>
      store.setPrMergeWaiting({ conversationId: id, kind, reason }),
    );
    if (changed) publish(id);
  }

  function setWaitingCi(id: string, ciSince: number): void {
    const changed = store.transaction(() =>
      store.setPrMergeWaitingCi({ conversationId: id, ciSince }),
    );
    if (changed) publish(id);
  }

  async function checkWorktree(id: string): Promise<OperationError | null> {
    const conversation = store.conversation(id);
    const approval = store.approval(id);
    if (!conversation || !approval) return stateChanged();
    if (conversation.worktreeId !== approval.worktreeId) return stateChanged();
    const worktree = conversation.worktreeId ? store.worktree(conversation.worktreeId) : null;
    if (
      !worktree ||
      worktree.removedAt !== null ||
      worktree.projectId !== conversation.projectId ||
      worktree.branch !== approval.branch ||
      resolve(worktree.path) !== resolve(conversation.cwd)
    )
      return stateChanged();
    const head = await git.worktreeHead(worktree.path);
    if (head.isErr()) return internalError(head.error);
    if (head.value !== approval.commit) return stateChanged();
    const changes = await git.uncommittedChanges(worktree.path);
    if (changes.isErr()) return internalError(changes.error);
    if (changes.value.length > 0) return stateChanged(changes.value.length);
    return null;
  }

  async function complete(id: string): Promise<boolean> {
    const at = deps.now();
    const conversation = store.conversation(id);
    const approval = store.approval(id);
    if (!conversation || !approval) return false;
    let completed = false;
    store.transaction(() => {
      completed = store.completePrMerge({ conversationId: id, at });
    });
    if (!completed) return false;
    deps.mergeCompleted?.(id);
    runtime.partsChanged(id, ["stage", "merge"]);
    runtime.conversationCompleted(id);
    let closedIssues: number[] = [];
    let failedIssues: number[] = [];
    if (approval.issues.length > 0) {
      const closed = await ghIssues.close(approval.issues, conversation.projectPath);
      closedIssues = closed.closed;
      failedIssues = closed.failed;
    }
    store.transaction(() => store.finishPrMergeIssues({ conversationId: id, failedIssues }));
    publish(id);
    await runtime
      .notifyChildMerged({
        targetId: id,
        title: conversation.title || "(題名なし)",
        closedIssues,
      })
      .catch((error: unknown) => deps.log(id, "元の会話への知らせを送れませんでした。", error));
    return true;
  }

  async function processLocked(id: string, trigger: "check" | "turnEnded"): Promise<void> {
    let row = store.prMerge(id);
    if (!row) return;
    const conversation = store.conversation(id);
    if (!conversation) return;
    if (conversation.ended) {
      store.transaction(() => store.deletePrMerge(id));
      publish(id);
      return;
    }
    const at = deps.now();
    const stoppedNow = ["stopped", "failed", "usage_limited"].includes(conversation.runState);
    const aiIdle =
      conversation.runState === "idle" &&
      !conversation.backgroundAlive &&
      !store.hasPendingQuestion(id);

    if (row.state === "fixing") {
      const pr = row.url ? store.pullRequestFor(id, row.url) : null;
      if (pr && pr.state === "merged") {
        await complete(id);
        return;
      }
      if (stoppedNow) {
        setWaiting(id, "ai_stopped", prMergeWaitingReasons.ai_stopped);
        return;
      }
      if (!aiIdle) return;
      if (pr && (pr.headCommit ?? "") !== (row.fixHeadCommit ?? "")) {
        setWaitingCi(id, at);
        row = store.prMerge(id)!;
      } else {
        setWaiting(id, "fix_no_push", prMergeWaitingReasons.fix_no_push);
        return;
      }
    } else if (row.state === "creating") {
      if (stoppedNow) {
        setWaiting(id, "ai_stopped", prMergeWaitingReasons.ai_stopped);
        return;
      }
      const bound = row.url ? store.pullRequestFor(id, row.url) : null;
      if (bound) {
        setWaitingCi(id, row.ciSince ?? at);
        row = store.prMerge(id)!;
      } else {
        if (trigger === "turnEnded" && aiIdle)
          setWaiting(id, "creation_failed", prMergeWaitingReasons.creation_failed);
        return;
      }
    } else if (row.state === "waiting_human") {
      const pr = row.url ? store.pullRequestFor(id, row.url) : null;
      if (pr && pr.state === "merged") {
        await complete(id);
        return;
      }
      const kind = row.waitingKind;
      const resolvable =
        kind === "review_required" || kind === "changes_requested" || kind === "draft";
      if (!resolvable || !pr) return;
      const closedPr = pr.state === "closed" || pr.state === "not_found";
      const resolved =
        closedPr ||
        (kind === "review_required" &&
          pr.reviewDecision !== "REVIEW_REQUIRED" &&
          pr.reviewDecision !== "CHANGES_REQUESTED") ||
        (kind === "changes_requested" && pr.reviewDecision !== "CHANGES_REQUESTED") ||
        (kind === "draft" && !pr.isDraft);
      if (!resolved) return;
      const changed = store.transaction(() => store.clearPrMergeWaiting(id));
      if (changed) publish(id);
      row = store.prMerge(id)!;
    } else if (row.state === "merging") {
      return;
    }

    if (row.state !== "waiting_ci") return;
    const pr = row.url ? store.pullRequestFor(id, row.url) : null;
    if (!pr) return;
    if (pr.state === "merged") {
      await complete(id);
      return;
    }
    if (pr.state === "closed" || pr.state === "not_found") {
      setWaiting(id, "pr_closed", prMergeWaitingReasons.pr_closed);
      return;
    }
    if (
      pr.state === null ||
      pr.checks === null ||
      pr.mergeable === null ||
      pr.mergeable === "unknown"
    )
      return;
    if (pr.isDraft) {
      setWaiting(id, "draft", prMergeWaitingReasons.draft);
      return;
    }
    if (pr.reviewDecision === "CHANGES_REQUESTED") {
      setWaiting(id, "changes_requested", prMergeWaitingReasons.changes_requested);
      return;
    }
    if (pr.reviewDecision === "REVIEW_REQUIRED") {
      setWaiting(id, "review_required", prMergeWaitingReasons.review_required);
      return;
    }
    if (pr.mergeable === "conflicting" || pr.checks === "failed") {
      if (stoppedNow) {
        setWaiting(id, "ai_stopped", prMergeWaitingReasons.ai_stopped);
        return;
      }
      if (!aiIdle) return;
      const current = store.prMerge(id);
      if (!current) return;
      if (current.autoFixes >= 3) {
        setWaiting(id, "auto_fix_limit", prMergeWaitingReasons.auto_fix_limit);
        return;
      }
      const text = fixMessage(pr, conversation.projectDefaultBranch);
      const changed = store.transaction(() =>
        store.startFixing({ conversationId: id, fixHeadCommit: pr.headCommit ?? "" }),
      );
      if (changed) publish(id);
      const sent = await runtime.sendApplicationMessage(id, { text, origin: "pr_merge" });
      if (sent.isErr()) deps.log(id, "PR の修正を会話に頼めませんでした。", sent.error.message);
      return;
    }
    const ciSince = row.ciSince ?? at;
    if (pr.checks === "running" || (pr.checks === "none" && at - ciSince < 60_000)) {
      setWaitingCi(id, ciSince);
      return;
    }
    const merging = store.transaction(() => store.setPrMergeMerging(id));
    if (merging) publish(id);
    const merged = await gh.merge(pr.url, conversation.projectPath);
    if (merged.isErr()) {
      setWaiting(id, "merge_rejected", `${prMergeWaitingReasons.merge_rejected}${merged.error}`);
      return;
    }
    await complete(id);
  }

  async function startOrResumeLocked(
    id: string,
  ): Promise<Result<PrMergeStartResult, OperationError>> {
    if (deps.gate?.isActive()) return err({ code: "conflict", message: updateGateMessage });
    const conversation = store.conversation(id);
    if (!conversation) return err({ code: "not_found", message: "会話が見つかりません。" });
    if (conversation.kind !== "chat")
      return err({ code: "conflict", message: "開発者が始めた会話だけマージできます。" });
    if (conversation.ended)
      return err({
        code: "conflict",
        message:
          "完了または取り下げの会話はマージできません。続きを送って応答に戻してから操作してください。",
      });
    if (conversation.projectRemoved)
      return err({
        code: "conflict",
        message: "プロジェクトの登録が解除されているのでマージできません。",
      });
    const approval = store.approval(id);
    const queue = store.queueRow(id);
    if (approval?.mergingStartedAt != null)
      return err({ code: "conflict", message: mergeInProgressMessage });
    if (queue?.queuedAt != null) return err({ code: "conflict", message: mergeQueuedMessage });
    const row = store.prMerge(id);
    const at = deps.now();
    if (row) {
      if (row.state !== "waiting_human")
        return err({ code: "conflict", message: prMergeActiveMessage });
      if (
        conversation.runState === "working" ||
        conversation.runState === "waiting_answer" ||
        conversation.runState === "waiting_permission" ||
        (conversation.runState === "idle" && conversation.backgroundAlive) ||
        store.hasPendingQuestion(id)
      )
        return err({ code: "conflict", message: workInProgressMessage });
      const pr = row.url ? store.pullRequestFor(id, row.url) : null;
      if (pr && pr.state === "merged") {
        await complete(id);
        return ok({ result: "resumed" });
      }
      if (pr && pr.state !== "closed" && pr.state !== "not_found") {
        const changed = store.transaction(() =>
          store.resumePrMerge({ conversationId: id, at, state: "waiting_ci" }),
        );
        if (changed) publish(id);
        return ok({ result: "resumed" });
      }
      const changed = store.transaction(() =>
        store.resumePrMerge({ conversationId: id, at, state: "creating" }),
      );
      if (changed) publish(id);
      const sent = await runtime.sendApplicationMessage(id, {
        text: createPrMessage,
        origin: "pr_merge",
      });
      if (sent.isErr()) {
        store.transaction(() => store.deletePrMerge(id));
        publish(id);
        return err(internalError(sent.error.message));
      }
      return ok({ result: "resumed" });
    }
    if (conversation.stage !== "merge_approval" || conversation.stageManual)
      return err({
        code: "conflict",
        message: "この会話はマージ承認の工程ではありません。",
      });
    if (!approval)
      return err({
        code: "conflict",
        message: "マージ承認の記録がありません。AI にマージ承認を知らせてもらってください。",
      });
    if (store.countedPullRequests(id) > 0)
      return err({
        code: "conflict",
        message:
          "PR がある会話ではマージできません。PR を merge するか閉じてから、もう一度押してください。",
      });
    if (
      conversation.runState !== "idle" ||
      conversation.backgroundAlive ||
      store.hasPendingQuestion(id)
    )
      return err({ code: "conflict", message: workInProgressMessage });
    const worktree = await checkWorktree(id);
    if (worktree) return err(worktree);
    store.transaction(() => store.startPrMerge({ conversationId: id, at }));
    publish(id);
    const sent = await runtime.sendApplicationMessage(id, {
      text: createPrMessage,
      origin: "pr_merge",
    });
    if (sent.isErr()) {
      store.transaction(() => store.deletePrMerge(id));
      publish(id);
      return err(internalError(sent.error.message));
    }
    return ok({ result: "started" });
  }

  async function process(conversationId: string, trigger: "check" | "turnEnded"): Promise<void> {
    if (stopped) return;
    if (deps.gate?.isActive()) {
      scheduleGateRetry(conversationId);
      return;
    }
    await withLock(conversationId, () => processLocked(conversationId, trigger)).catch(
      (error: unknown) => deps.log(conversationId, "PR の自動マージの処理に失敗しました。", error),
    );
  }

  return {
    async startOrResume(id) {
      const result = await withLock(id, () => startOrResumeLocked(id)).catch((error: unknown) => {
        deps.log(id, "PR の自動マージを始められませんでした。", error);
        return err(
          internalError(
            error instanceof Error
              ? error.message
              : "操作に失敗しました。もう一度操作してください。",
          ),
        ) as Result<PrMergeStartResult, OperationError>;
      });
      if (result.isOk()) void process(id, "check");
      return result;
    },
    process,
    bindPullRequest(conversationId, url, number) {
      const changed = store.transaction(() =>
        store.bindPullRequest({ conversationId, url, number, at: deps.now() }),
      );
      if (changed) publish(conversationId);
    },
    recover() {
      try {
        const { changedIds, cleanupIds } = store.recoverStartup();
        for (const id of [...changedIds, ...cleanupIds]) {
          try {
            runtime.partsChanged(id, ["merge"]);
          } catch (error) {
            deps.log(id, "PR の自動マージの後始末を知らせられませんでした。", error);
          }
        }
      } catch (error) {
        deps.log("", "PR の自動マージの後始末に失敗しました。", error);
      }
    },
    stop() {
      stopped = true;
      for (const cancel of gateRetries.values()) cancel();
      gateRetries.clear();
    },
  };
}
