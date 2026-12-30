import { err, ok, type Result } from "neverthrow";
import { resolve } from "node:path";
import {
  mergeInProgressMessage,
  mergeQueuedMessage,
  type MergePhase,
} from "../../../../shared/conversation/merge-status";
import { prMergeActiveMessage } from "../../../../shared/conversation/pr-merge-status";
import { type OperationError } from "../../../../shared/conversation/operation";
import type { ConversationRuntime } from "./runtime";
import type { Clock } from "../../../../shared/clock";
import {
  updateGateMessage,
  updateGateRetryMs,
  type UpdateGate,
} from "../../../../shared/settings/update-gate";
import type {
  GhIssues,
  MergeApprovalConversation,
  MergeApprovalRow,
  MergeApprovalStore,
  MergeGit,
} from "../../../../shared/conversation/merge-approval";

export type MergeQueueResult = { result: "queued"; position: number };

export type MergeApprovalDependencies = {
  runtime: ConversationRuntime;
  store: MergeApprovalStore;
  git: MergeGit;
  ghIssues: GhIssues;
  now(): number;
  clock?: Clock;
  gate?: UpdateGate;
  mergeCompleted?(conversationId: string): void;
  log(conversationId: string, message: string, error?: unknown): void;
};

export type MergeApproval = {
  enqueue(id: string): Promise<Result<MergeQueueResult, OperationError>>;
  recover(): void;
  wake(projectId: string): void;
  wakeForConversation(conversationId: string): void;
  notifyQueueChanged(conversationId: string): void;
  busy(): boolean;
  idle(): Promise<void>;
  stop(): void;
};

class RecheckFailed extends Error {
  readonly error: OperationError;
  constructor(error: OperationError) {
    super(error.message);
    this.error = error;
  }
}

type ReadyCheck =
  | { ok: true; conversation: MergeApprovalConversation; approval: MergeApprovalRow }
  | { ok: false; error: OperationError; writeError: boolean };

const stateChanged = (uncommittedCount?: number): OperationError => ({
  code: "conflict",
  message: `マージ承認したときと作業場所の状態が変わっています。${
    uncommittedCount ? `作業場所に未コミットの変更が ${uncommittedCount} 件あります。` : ""
  }証跡を取り直して、もう一度マージ承認を知らせてください。`,
});

const internalError = (reason: string): OperationError => ({
  code: "internal",
  message: `マージできませんでした。${reason}`,
});

function checkReady(
  store: MergeApprovalStore,
  id: string,
  options: { checkQueueState: boolean },
): ReadyCheck {
  const conversation = store.conversation(id);
  if (!conversation)
    return {
      ok: false,
      error: { code: "not_found", message: "会話が見つかりません。" },
      writeError: false,
    };
  if (conversation.kind !== "chat")
    return {
      ok: false,
      error: { code: "conflict", message: "開発者が始めた会話だけマージできます。" },
      writeError: true,
    };
  if (conversation.ended)
    return {
      ok: false,
      error: {
        code: "conflict",
        message:
          "完了または取り下げの会話はマージできません。続きを送って応答に戻してから操作してください。",
      },
      writeError: true,
    };
  if (conversation.projectRemoved)
    return {
      ok: false,
      error: {
        code: "conflict",
        message: "プロジェクトの登録が解除されているのでマージできません。",
      },
      writeError: true,
    };
  const approval = store.approval(id);
  const queue = store.queueRow(id);
  const prMerge = store.prMergeRow(id);
  if (prMerge !== null && (prMerge.state !== "waiting_human" || store.openPullRequestCount(id) > 0))
    return {
      ok: false,
      error: { code: "conflict", message: prMergeActiveMessage },
      writeError: false,
    };
  if (options.checkQueueState) {
    if (approval?.mergingStartedAt != null)
      return {
        ok: false,
        error: { code: "conflict", message: mergeInProgressMessage },
        writeError: false,
      };
    if (queue?.queuedAt != null)
      return {
        ok: false,
        error: { code: "conflict", message: mergeQueuedMessage },
        writeError: false,
      };
  }
  if (conversation.stage !== "merge_approval" || conversation.stageManual)
    return {
      ok: false,
      error: { code: "conflict", message: "この会話はマージ承認の工程ではありません。" },
      writeError: true,
    };
  if (!approval)
    return {
      ok: false,
      error: {
        code: "conflict",
        message: "マージ承認の記録がありません。AI にマージ承認を知らせてもらってください。",
      },
      writeError: true,
    };
  if (store.countedPullRequests(id) > 0)
    return {
      ok: false,
      error: {
        code: "conflict",
        message:
          "PR がある会話ではマージできません。PR を merge するか閉じてから、もう一度押してください。",
      },
      writeError: true,
    };
  if (conversation.runState !== "idle" || conversation.backgroundAlive)
    return {
      ok: false,
      error: {
        code: "conflict",
        message:
          "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
      },
      writeError: true,
    };
  return { ok: true, conversation, approval };
}

type WorktreeCheck = { ok: true } | { ok: false; error: OperationError };

async function checkWorktree(
  store: MergeApprovalStore,
  git: MergeGit,
  conversation: MergeApprovalConversation,
  approval: MergeApprovalRow,
): Promise<WorktreeCheck> {
  if (conversation.worktreeId !== approval.worktreeId) return { ok: false, error: stateChanged() };
  const worktree = conversation.worktreeId ? store.worktree(conversation.worktreeId) : null;
  if (
    !worktree ||
    worktree.removedAt !== null ||
    worktree.projectId !== conversation.projectId ||
    worktree.branch !== approval.branch ||
    resolve(worktree.path) !== resolve(conversation.cwd)
  )
    return { ok: false, error: stateChanged() };
  const head = await git.worktreeHead(worktree.path);
  if (head.isErr()) return { ok: false, error: internalError(head.error) };
  if (head.value !== approval.commit) return { ok: false, error: stateChanged() };
  const changes = await git.uncommittedChanges(worktree.path);
  if (changes.isErr()) return { ok: false, error: internalError(changes.error) };
  if (changes.value.length > 0) return { ok: false, error: stateChanged(changes.value.length) };
  return { ok: true };
}

type MergeStepsResult =
  | { kind: "merged"; closedIssues: number[]; failedIssues: number[] }
  | { kind: "conflict" }
  | { kind: "failed"; error: OperationError };

function conflictMessage(defaultBranch: string): string {
  return `既定ブランチ ${defaultBranch} へのマージでコンフリクトしたため、マージを中止しました。既定ブランチの変更を取り込み、コンフリクトを解いてください。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直してください。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書いてください。機械的に並べただけで振る舞いやテストを変えておらず、証跡も取り直さないときは、merge_approval を auto_merge: true で知らせてください。開発者の承認を待たずに列の後ろに並べ直して、マージし直します。振る舞いやテストを変えたときや証跡を取り直したときは、auto_merge を付けずに merge_approval を知らせてください。開発者の承認を待ちます。`;
}

export function createMergeApproval(deps: MergeApprovalDependencies): MergeApproval {
  const { runtime, store, git, ghIssues } = deps;
  const projectLocks = new Map<string, Promise<void>>();
  const processing = new Map<string, Promise<void>>();
  const pendingWake = new Set<string>();
  const gateRetries = new Map<string, () => void>();
  let stopped = false;

  async function withProjectLock<T>(projectId: string, task: () => Promise<T>): Promise<T> {
    const previous = projectLocks.get(projectId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    projectLocks.set(projectId, settled);
    try {
      return await run;
    } finally {
      if (projectLocks.get(projectId) === settled) projectLocks.delete(projectId);
    }
  }

  function notifyQueued(projectId: string, changedId?: string, includeStage = false): void {
    if (changedId !== undefined) {
      const parts = includeStage ? (["stage", "merge"] as const) : (["merge"] as const);
      runtime.partsChanged(changedId, [...parts]);
    }
    for (const id of store.queuedInProject(projectId)) {
      if (id !== changedId) runtime.partsChanged(id, ["merge"]);
    }
  }

  function notifyQueueChanged(conversationId: string): void {
    const projectId = store.projectOf(conversationId);
    if (projectId === null) return;
    for (const id of store.queuedInProject(projectId)) {
      if (id !== conversationId) runtime.partsChanged(id, ["merge"]);
    }
  }

  function recordFailure(id: string, message: string): void {
    try {
      const conversation = store.conversation(id);
      const approval = store.approval(id);
      if (conversation?.stage !== "merge_approval" || !approval || approval.mergedAt !== null)
        return;
      store.failMerge({ conversationId: id, message });
      runtime.partsChanged(id, ["merge"]);
    } catch (error) {
      deps.log(id, "マージの失敗を記録できませんでした。", error);
    }
  }

  function recordQueueFailure(id: string, message: string): void {
    try {
      store.transaction(() => {
        const conversation = store.conversation(id);
        const approval = store.approval(id);
        if (
          conversation !== null &&
          !conversation.ended &&
          conversation.stage === "merge_approval" &&
          approval !== null &&
          approval.mergedAt === null
        ) {
          store.failMerge({ conversationId: id, message });
        } else {
          store.clearMergeProgress(id);
        }
        store.deleteQueue(id);
      });
    } catch (error) {
      deps.log(id, "マージの失敗を記録できませんでした。", error);
    }
    const projectId = store.projectOf(id);
    if (projectId !== null) notifyQueued(projectId, id);
    else runtime.partsChanged(id, ["merge"]);
  }

  async function enqueue(id: string): Promise<Result<MergeQueueResult, OperationError>> {
    if (deps.gate?.isActive()) return err({ code: "conflict", message: updateGateMessage });
    try {
      const ready = checkReady(store, id, { checkQueueState: true });
      if (!ready.ok) {
        if (ready.writeError) recordFailure(id, ready.error.message);
        return err(ready.error);
      }
      const worktree = await checkWorktree(store, git, ready.conversation, ready.approval);
      if (!worktree.ok) {
        recordFailure(id, worktree.error.message);
        return err(worktree.error);
      }
      const projectId = ready.conversation.projectId;
      const position = store.transaction(() => {
        const at = deps.now();
        store.enqueue({ conversationId: id, at, deletePrMerge: true });
        return store.queuedInProject(projectId).indexOf(id) + 1;
      });
      notifyQueued(projectId, id, true);
      ensureProcessing(projectId);
      return ok({ result: "queued", position });
    } catch (error) {
      const failure = internalError(
        error instanceof Error ? error.message : "操作に失敗しました。もう一度操作してください。",
      );
      recordFailure(id, failure.message);
      deps.log(id, "マージの列に並べられませんでした。", error);
      return err(failure);
    }
  }

  async function runMergeSteps(id: string): Promise<MergeStepsResult> {
    const conversation = store.conversation(id);
    const approval = store.approval(id);
    if (!conversation || !approval)
      return { kind: "failed", error: internalError("会話かマージ承認の記録がありません。") };
    const projectPath = conversation.projectPath;
    const defaultBranch = conversation.projectDefaultBranch;
    const title = conversation.title || "(題名なし)";
    const setPhase = (phase: MergePhase, issue: number | null = null) => {
      try {
        if (store.setMergePhase({ conversationId: id, phase, issue }))
          runtime.partsChanged(id, ["merge"]);
      } catch (error) {
        deps.log(id, "マージの段階を記録できませんでした。", error);
      }
    };
    let temporary: { path: string } | null = null;
    try {
      let branchWorktree = await git.findDefaultBranchWorktree(projectPath, defaultBranch);
      if (branchWorktree.isErr())
        return { kind: "failed", error: internalError(branchWorktree.error) };
      if (branchWorktree.value === null) {
        const created = await git.createTemporaryWorktree(projectPath, defaultBranch);
        if (created.isErr()) return { kind: "failed", error: internalError(created.error) };
        temporary = created.value;
        branchWorktree = ok(created.value);
      }
      const branchPath = branchWorktree.value!.path;
      let alignedCommit: string | null = null;
      let installFailed = false;
      const alignDependencies = async (from: string, to: string): Promise<Result<void, string>> => {
        if (!(await git.hasPackageJson(branchPath))) return ok(undefined);
        const changed = await git.dependencyDefinitionsChanged(branchPath, from, to);
        if (changed.isErr()) return err(changed.error);
        const modules = await git.hasNodeModules(branchPath);
        alignedCommit = to;
        if (!changed.value && modules && !installFailed) return ok(undefined);
        const installed = await git.installDependencies(branchPath);
        installFailed = installed.isErr();
        return installed;
      };
      const restoreAlignedDependencies = async (to: string): Promise<string | null> => {
        if (alignedCommit === null || alignedCommit === to) return null;
        const aligned = await alignDependencies(alignedCommit, to);
        return aligned.isErr() ? aligned.error : null;
      };
      const branchChanges = await git.uncommittedChanges(branchPath);
      if (branchChanges.isErr())
        return { kind: "failed", error: internalError(branchChanges.error) };
      if (branchChanges.value.length > 0)
        return {
          kind: "failed",
          error: {
            code: "conflict",
            message: `既定ブランチ ${defaultBranch} に未コミットの変更があるのでマージできません。片付けてから、もう一度押してください。`,
          },
        };
      const inProgress = await git.inMergeOrRebase(branchPath);
      if (inProgress.isErr()) return { kind: "failed", error: internalError(inProgress.error) };
      if (inProgress.value)
        return {
          kind: "failed",
          error: {
            code: "conflict",
            message: `既定ブランチ ${defaultBranch} が merge か rebase の途中なのでマージできません。片付けてから、もう一度押してください。`,
          },
        };

      const tip = await git.defaultBranchTip(projectPath, defaultBranch);
      if (tip.isErr()) return { kind: "failed", error: internalError(tip.error) };
      if (tip.value === null)
        return {
          kind: "failed",
          error: internalError("既定ブランチの先端を確認できませんでした。"),
        };
      const tipBefore = tip.value;
      let mergeCommit = approval.mergeCommit;
      let baseTip = tipBefore;
      if (mergeCommit) {
        if (tipBefore === mergeCommit) {
          const parent = await git.parentOf(projectPath, mergeCommit);
          if (parent.isErr()) return { kind: "failed", error: internalError(parent.error) };
          baseTip = parent.value ?? tipBefore;
        } else {
          const parent = await git.parentOf(projectPath, mergeCommit);
          if (parent.isErr()) return { kind: "failed", error: internalError(parent.error) };
          if (parent.value !== tipBefore) {
            store.clearMergeCommit(id);
            return {
              kind: "failed",
              error: internalError(
                "既定ブランチの先端がマージのコミットと合いません。状態を確認してください。",
              ),
            };
          }
          baseTip = tipBefore;
        }
      } else {
        const merged = await git.mergeTree(projectPath, tipBefore, approval.commit);
        if (merged.isErr()) return { kind: "failed", error: internalError(merged.error) };
        if (merged.value.conflict) return { kind: "conflict" };
        if (merged.value.tree === null)
          return {
            kind: "failed",
            error: internalError("マージの結果の木を確認できませんでした。"),
          };
        const log = await git.commitMessage(projectPath, tipBefore, approval.commit);
        if (log.isErr()) return { kind: "failed", error: internalError(log.error) };
        const message = log.value.trim() !== "" ? log.value : title;
        const created = await git.commitTree(projectPath, merged.value.tree, tipBefore, message);
        if (created.isErr()) return { kind: "failed", error: internalError(created.error) };
        mergeCommit = created.value;
        store.setMergeCommit(id, mergeCommit);
      }

      const branchHead = await git.worktreeHead(branchPath);
      if (branchHead.isErr()) return { kind: "failed", error: internalError(branchHead.error) };
      if (branchHead.value !== mergeCommit) {
        const ancestor = await git.isAncestor(projectPath, branchHead.value, mergeCommit);
        if (ancestor.isErr()) return { kind: "failed", error: internalError(ancestor.error) };
        if (!ancestor.value) {
          store.clearMergeCommit(id);
          return {
            kind: "failed",
            error: internalError(
              "既定ブランチの先端がマージのコミットと合いません。状態を確認してください。",
            ),
          };
        }
        const reset = await git.resetHard(branchPath, mergeCommit);
        if (reset.isErr()) {
          const rollback = await git.resetHard(branchPath, baseTip);
          store.clearMergeCommit(id);
          return {
            kind: "failed",
            error: internalError(
              rollback.isErr() ? `${reset.error} (${rollback.error})` : reset.error,
            ),
          };
        }
      }

      const failPush = async (restoreTo: string, reason: string): Promise<MergeStepsResult> => {
        const reset = await git.resetHard(branchPath, restoreTo);
        store.clearMergeCommit(id);
        if (reset.isErr())
          return { kind: "failed", error: internalError(`${reason} (${reset.error})`) };
        const restoreError = await restoreAlignedDependencies(restoreTo);
        return {
          kind: "failed",
          error: internalError(restoreError === null ? reason : `${reason} (${restoreError})`),
        };
      };

      let pushedToOrigin = false;
      const origin = await git.hasOrigin(projectPath);
      if (origin.isErr()) return await failPush(baseTip, origin.error);
      if (origin.value) {
        let currentMergeCommit = mergeCommit;
        let currentBaseTip = baseTip;
        let dependencyFrom = baseTip;
        let pushError = "";
        for (let attempt = 0; attempt < 3; attempt++) {
          setPhase("pushing");
          const aligned = await alignDependencies(dependencyFrom, currentMergeCommit);
          if (aligned.isErr())
            return await failPush(
              currentBaseTip,
              `既定ブランチ ${defaultBranch} の依存をそろえられませんでした。${aligned.error}`,
            );
          const push = await git.pushDefaultBranch(branchPath, defaultBranch, currentMergeCommit);
          if (push.isOk()) {
            pushedToOrigin = true;
            break;
          }
          pushError = push.error;
          const fetched = await git.fetchDefaultBranch(projectPath, defaultBranch);
          if (fetched.isErr())
            return await failPush(
              currentBaseTip,
              `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
            );
          const originTip = fetched.value;
          if (originTip === currentMergeCommit) {
            pushedToOrigin = true;
            break;
          }
          if (originTip === null || originTip === currentBaseTip)
            return await failPush(
              currentBaseTip,
              `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
            );
          const ancestor = await git.isAncestor(projectPath, currentBaseTip, originTip);
          if (ancestor.isErr()) return await failPush(currentBaseTip, ancestor.error);
          if (!ancestor.value) {
            const reverse = await git.isAncestor(projectPath, originTip, currentBaseTip);
            if (reverse.isErr()) return await failPush(currentBaseTip, reverse.error);
            if (!reverse.value)
              return await failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} が origin と分かれているので push できませんでした。手元で状態を確認してください。`,
              );
            return await failPush(
              currentBaseTip,
              `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
            );
          }
          if (attempt === 2)
            return await failPush(
              currentBaseTip,
              `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
            );
          const merged = await git.mergeTree(projectPath, originTip, approval.commit);
          if (merged.isErr()) return await failPush(currentBaseTip, merged.error);
          if (merged.value.conflict) {
            const reset = await git.resetHard(branchPath, originTip);
            if (reset.isErr()) return await failPush(currentBaseTip, reset.error);
            const restoreError = await restoreAlignedDependencies(originTip);
            if (restoreError !== null)
              return await failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} の依存をそろえられませんでした。${restoreError}`,
              );
            return { kind: "conflict" };
          }
          if (merged.value.tree === null)
            return await failPush(currentBaseTip, "マージの結果の木を確認できませんでした。");
          const log = await git.commitMessage(projectPath, originTip, approval.commit);
          if (log.isErr()) return await failPush(currentBaseTip, log.error);
          const message = log.value.trim() !== "" ? log.value : title;
          const created = await git.commitTree(projectPath, merged.value.tree, originTip, message);
          if (created.isErr()) return await failPush(currentBaseTip, created.error);
          const previousMergeCommit = currentMergeCommit;
          currentMergeCommit = created.value;
          const reset = await git.resetHard(branchPath, currentMergeCommit);
          if (reset.isErr()) {
            const rollback = await git.resetHard(branchPath, originTip);
            store.clearMergeCommit(id);
            const restoreError = rollback.isErr()
              ? null
              : await restoreAlignedDependencies(originTip);
            const reason = rollback.isErr() ? `${reset.error} (${rollback.error})` : reset.error;
            return {
              kind: "failed",
              error: internalError(restoreError === null ? reason : `${reason} (${restoreError})`),
            };
          }
          store.setMergeCommit(id, currentMergeCommit);
          currentBaseTip = originTip;
          dependencyFrom = previousMergeCommit;
        }
        mergeCommit = currentMergeCommit;
      }

      const at = deps.now();
      try {
        store.transaction(() => {
          const recheck = checkReady(store, id, { checkQueueState: false });
          if (!recheck.ok) throw new RecheckFailed(recheck.error);
          if (
            recheck.approval.worktreeId !== approval.worktreeId ||
            recheck.approval.branch !== approval.branch ||
            recheck.approval.commit !== approval.commit ||
            JSON.stringify(recheck.approval.issues) !== JSON.stringify(approval.issues)
          )
            throw new RecheckFailed(stateChanged());
          store.markMerged({ conversationId: id, at, mergeCommit });
          if (approval.issues.length === 0)
            store.finishMerged({ conversationId: id, failedIssues: [] });
        });
      } catch (error) {
        if (error instanceof RecheckFailed) {
          if (!pushedToOrigin) {
            const reset = await git.resetHard(branchPath, baseTip);
            const restoreError = reset.isErr() ? null : await restoreAlignedDependencies(baseTip);
            store.clearMergeCommit(id);
            if (restoreError !== null)
              return {
                kind: "failed",
                error: internalError(`${error.error.message} (${restoreError})`),
              };
          }
          return { kind: "failed", error: error.error };
        }
        throw error;
      }
      runtime.partsChanged(id, ["stage"]);
      runtime.conversationCompleted(id);
      deps.mergeCompleted?.(id);

      let closedIssues: number[] = [];
      let failedIssues: number[] = [];
      if (approval.issues.length > 0) {
        const closed = await ghIssues.close(approval.issues, projectPath, (number) => {
          setPhase("closing_issues", number);
        });
        closedIssues = closed.closed;
        failedIssues = closed.failed;
        store.transaction(() => store.finishMerged({ conversationId: id, failedIssues }));
        runtime.partsChanged(id, ["merge"]);
      } else {
        runtime.partsChanged(id, ["merge"]);
      }
      await runtime
        .notifyChildMerged({
          targetId: id,
          title,
          closedIssues,
        })
        .catch((error: unknown) => deps.log(id, "元の会話への知らせを送れませんでした。", error));
      return { kind: "merged", closedIssues, failedIssues };
    } finally {
      if (temporary) {
        const removed = await git.removeTemporaryWorktree(projectPath, temporary.path);
        if (removed.isErr())
          deps.log(id, "一時的な worktree を片付けられませんでした。", removed.error);
      }
    }
  }

  async function processOne(projectId: string): Promise<"continue" | "idle" | "waiting"> {
    const headId = store.queuedHead(projectId);
    if (headId === null) return "idle";
    const head = store.conversation(headId);
    if (!head) {
      store.deleteQueue(headId);
      return "continue";
    }
    if (head.runState === "working" || (head.runState === "idle" && head.backgroundAlive))
      return "waiting";
    const taken = store.transaction(() =>
      store.takeHead({ conversationId: headId, at: deps.now() }),
    );
    if (!taken) {
      notifyQueued(projectId, headId);
      return "continue";
    }
    notifyQueued(projectId, headId);

    const ready = checkReady(store, headId, { checkQueueState: false });
    if (!ready.ok) {
      try {
        store.transaction(() => {
          const conversation = store.conversation(headId);
          const approval = store.approval(headId);
          if (
            conversation !== null &&
            !conversation.ended &&
            conversation.stage === "merge_approval" &&
            approval !== null
          )
            store.failMerge({ conversationId: headId, message: ready.error.message });
          else store.clearMergeProgress(headId);
          store.deleteQueue(headId);
        });
      } catch (error) {
        deps.log(headId, "マージの失敗を記録できませんでした。", error);
      }
      notifyQueued(projectId, headId);
      return "continue";
    }
    const worktree = await checkWorktree(store, git, ready.conversation, ready.approval);
    if (!worktree.ok) {
      recordQueueFailure(headId, worktree.error.message);
      return "continue";
    }

    const result = await runMergeSteps(headId);
    if (result.kind === "conflict") {
      try {
        const at = deps.now();
        store.transaction(() => store.markConflict({ conversationId: headId, at }));
      } catch (error) {
        deps.log(headId, "コンフリクトを記録できませんでした。", error);
      }
      notifyQueued(projectId, headId, true);
      const sent = await runtime
        .sendApplicationMessage(headId, {
          text: conflictMessage(ready.conversation.projectDefaultBranch),
          origin: "merge_conflict",
        })
        .catch((error: unknown) => err({ code: "internal" as const, message: String(error) }));
      if (sent.isErr())
        deps.log(headId, "コンフリクトの知らせを会話に送れませんでした。", sent.error.message);
      return "continue";
    }
    if (result.kind === "failed") {
      recordQueueFailure(headId, result.error.message);
      return "continue";
    }
    notifyQueued(projectId);
    return "continue";
  }

  function scheduleGateRetry(projectId: string): void {
    if (stopped || gateRetries.has(projectId) || !deps.clock) return;
    const cancel = deps.clock.setTimeout(() => {
      gateRetries.delete(projectId);
      if (!stopped) ensureProcessing(projectId);
    }, updateGateRetryMs);
    gateRetries.set(projectId, cancel);
  }

  function ensureProcessing(projectId: string): void {
    if (stopped) return;
    if (processing.has(projectId)) {
      pendingWake.add(projectId);
      return;
    }
    if (deps.gate?.isActive()) {
      scheduleGateRetry(projectId);
      return;
    }
    const task = (async () => {
      for (;;) {
        if (deps.gate?.isActive()) {
          scheduleGateRetry(projectId);
          break;
        }
        const outcome = await withProjectLock(projectId, () => processOne(projectId));
        if (outcome !== "continue") break;
      }
    })()
      .catch((error: unknown) => deps.log("", "マージの列の処理に失敗しました。", error))
      .finally(() => {
        processing.delete(projectId);
        if (!stopped && pendingWake.delete(projectId)) ensureProcessing(projectId);
      });
    processing.set(projectId, task);
  }

  return {
    enqueue,
    recover() {
      try {
        let ids: string[] = [];
        let projects: string[] = [];
        store.transaction(() => {
          ids = store.recoverInterruptedMerges();
          store.deleteIdleQueueRows();
          projects = store.projectsWithQueuedRows();
        });
        for (const id of ids) {
          try {
            runtime.partsChanged(id, ["merge"]);
          } catch (error) {
            deps.log(id, "マージの進み具合の後始末を知らせられませんでした。", error);
          }
        }
        for (const projectId of projects) ensureProcessing(projectId);
      } catch (error) {
        deps.log("", "マージの進み具合の後始末に失敗しました。", error);
      }
    },
    wake(projectId) {
      ensureProcessing(projectId);
    },
    wakeForConversation(conversationId) {
      const projectId = store.projectOf(conversationId);
      if (projectId !== null) ensureProcessing(projectId);
    },
    notifyQueueChanged,
    busy: () => processing.size > 0 || pendingWake.size > 0 || projectLocks.size > 0,
    async idle() {
      while (processing.size > 0) await Promise.all(processing.values());
    },
    stop() {
      stopped = true;
      for (const cancel of gateRetries.values()) cancel();
      gateRetries.clear();
    },
  };
}
