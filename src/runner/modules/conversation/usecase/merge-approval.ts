import { err, ok, type Result } from "neverthrow";
import { resolve } from "node:path";
import {
  mergeInProgressMessage,
  type MergePhase,
} from "../../../../shared/conversation/merge-status";
import type { OperationError } from "./runtime";
import type { ConversationRuntime } from "./runtime";
import type {
  GhIssues,
  MergeApprovalConversation,
  MergeApprovalRow,
  MergeApprovalStore,
  MergeGit,
} from "../domain/merge-approval";

export type MergeApprovalResult =
  | { result: "merged"; closedIssues: number[]; failedIssues: number[] }
  | { result: "conflict"; message: string };

export type MergeApprovalDependencies = {
  runtime: ConversationRuntime;
  store: MergeApprovalStore;
  git: MergeGit;
  ghIssues: GhIssues;
  now(): number;
  log(conversationId: string, message: string, error?: unknown): void;
};

export type MergeApproval = {
  merge(id: string): Promise<Result<MergeApprovalResult, OperationError>>;
  recover(): void;
};

class RecheckFailed extends Error {
  readonly error: OperationError;
  constructor(error: OperationError) {
    super(error.message);
    this.error = error;
  }
}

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

const mergingConflict: OperationError = { code: "conflict", message: mergeInProgressMessage };

function checkReady(
  store: MergeApprovalStore,
  id: string,
  options: { recheck?: boolean } = {},
): { conversation: MergeApprovalConversation; approval: MergeApprovalRow } | OperationError {
  const conversation = store.conversation(id);
  if (!conversation) return { code: "not_found", message: "会話が見つかりません。" };
  if (conversation.kind !== "chat")
    return { code: "conflict", message: "開発者が始めた会話だけマージできます。" };
  if (conversation.closedAt !== null)
    return {
      code: "conflict",
      message: "閉じた会話はマージできません。開き直してから操作してください。",
    };
  if (conversation.projectRemoved)
    return {
      code: "conflict",
      message: "プロジェクトの登録が解除されているのでマージできません。",
    };
  const approval = store.approval(id);
  if (!options.recheck && approval?.mergingStartedAt != null) return mergingConflict;
  if (conversation.stage !== "merge_approval" || conversation.stageManual)
    return { code: "conflict", message: "この会話はマージ承認の工程ではありません。" };
  if (!approval)
    return {
      code: "conflict",
      message: "マージ承認の記録がありません。AI にマージ承認を知らせてもらってください。",
    };
  if (store.countedPullRequests(id) > 0)
    return {
      code: "conflict",
      message:
        "PR がある会話ではマージできません。PR を merge するか閉じてから、もう一度押してください。",
    };
  if (conversation.runState !== "idle")
    return {
      code: "conflict",
      message:
        "会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。",
    };
  return { conversation, approval };
}

function isError(
  value: { conversation: MergeApprovalConversation; approval: MergeApprovalRow } | OperationError,
): value is OperationError {
  return "code" in value;
}

export function createMergeApproval(deps: MergeApprovalDependencies): MergeApproval {
  const { runtime, store, git, ghIssues } = deps;
  const projectLocks = new Map<string, Promise<void>>();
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

  async function merge(id: string): Promise<Result<MergeApprovalResult, OperationError>> {
    try {
      const result = await runMerge(id);
      if (
        result.isErr() &&
        !(result.error.code === "conflict" && result.error.message === mergeInProgressMessage)
      )
        recordFailure(id, result.error.message);
      return result;
    } catch (error) {
      const failure = internalError(
        error instanceof Error ? error.message : "操作に失敗しました。もう一度操作してください。",
      );
      recordFailure(id, failure.message);
      deps.log(id, "マージに失敗しました。", error);
      return err(failure);
    }
  }

  async function runMerge(id: string): Promise<Result<MergeApprovalResult, OperationError>> {
    const initial = checkReady(store, id);
    if (isError(initial)) return err(initial);
    const { conversation, approval } = initial;

    try {
      store.startMerging({ conversationId: id, at: deps.now() });
      runtime.partsChanged(id, ["merge"]);
    } catch (error) {
      deps.log(id, "マージの進み具合を記録できませんでした。", error);
    }
    const setPhase = (phase: MergePhase, issue: number | null = null) => {
      try {
        if (store.setMergePhase({ conversationId: id, phase, issue }))
          runtime.partsChanged(id, ["merge"]);
      } catch (error) {
        deps.log(id, "マージの段階を記録できませんでした。", error);
      }
    };
    const clearProgress = () => {
      try {
        store.clearMergeProgress(id);
        runtime.partsChanged(id, ["merge"]);
      } catch (error) {
        deps.log(id, "マージの進み具合を片付けられませんでした。", error);
      }
    };

    if (conversation.worktreeId !== approval.worktreeId) return err(stateChanged());
    const worktree = conversation.worktreeId ? store.worktree(conversation.worktreeId) : null;
    if (
      !worktree ||
      worktree.removedAt !== null ||
      worktree.projectId !== conversation.projectId ||
      worktree.branch !== approval.branch ||
      resolve(worktree.path) !== resolve(conversation.cwd)
    )
      return err(stateChanged());
    const head = await git.worktreeHead(worktree.path);
    if (head.isErr()) return err(internalError(head.error));
    if (head.value !== approval.commit) return err(stateChanged());
    const changes = await git.uncommittedChanges(worktree.path);
    if (changes.isErr()) return err(internalError(changes.error));
    if (changes.value.length > 0) return err(stateChanged(changes.value.length));

    const projectPath = conversation.projectPath;
    const defaultBranch = conversation.projectDefaultBranch;
    return withProjectLock(conversation.projectId, async () => {
      let temporary: { path: string } | null = null;
      try {
        let branchWorktree = await git.findDefaultBranchWorktree(projectPath, defaultBranch);
        if (branchWorktree.isErr()) return err(internalError(branchWorktree.error));
        if (branchWorktree.value === null) {
          const created = await git.createTemporaryWorktree(projectPath, defaultBranch);
          if (created.isErr()) return err(internalError(created.error));
          temporary = created.value;
          branchWorktree = ok(created.value);
        }
        const branchPath = branchWorktree.value!.path;
        const recordConflict = async (
          resetTo: string | null,
        ): Promise<Result<MergeApprovalResult, OperationError>> => {
          if (resetTo !== null) {
            const reset = await git.resetHard(branchPath, resetTo);
            if (reset.isErr()) return err(internalError(reset.error));
          }
          const at = deps.now();
          store.transaction(() => store.markConflict({ conversationId: id, at }));
          runtime.partsChanged(id, ["stage", "merge"]);
          const message = `既定ブランチ ${defaultBranch} へのマージでコンフリクトしたため、マージを中止しました。既定ブランチの変更を取り込み、コンフリクトを解いてください。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直してください。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書いてください。画面や応答が変わるなら証跡も取り直してから、もう一度マージ承認を知らせてください。`;
          const sent = await runtime.sendApplicationMessage(id, {
            text: message,
            origin: "merge_conflict",
          });
          if (sent.isErr())
            deps.log(id, "コンフリクトの知らせを会話に送れませんでした。", sent.error.message);
          return ok({
            result: "conflict",
            message: `既定ブランチ ${defaultBranch} とコンフリクトしたので、マージを中止しました。会話で解いてから、もう一度マージ承認を求めます。`,
          });
        };
        const failPush = async (
          restoreTo: string,
          reason: string,
        ): Promise<Result<MergeApprovalResult, OperationError>> => {
          const reset = await git.resetHard(branchPath, restoreTo);
          store.clearMergeCommit(id);
          return err(internalError(reset.isErr() ? `${reason} (${reset.error})` : reason));
        };
        const branchChanges = await git.uncommittedChanges(branchPath);
        if (branchChanges.isErr()) return err(internalError(branchChanges.error));
        if (branchChanges.value.length > 0)
          return err({
            code: "conflict",
            message: `既定ブランチ ${defaultBranch} に未コミットの変更があるのでマージできません。片付けてから、もう一度押してください。`,
          });
        const inProgress = await git.inMergeOrRebase(branchPath);
        if (inProgress.isErr()) return err(internalError(inProgress.error));
        if (inProgress.value)
          return err({
            code: "conflict",
            message: `既定ブランチ ${defaultBranch} が merge か rebase の途中なのでマージできません。片付けてから、もう一度押してください。`,
          });

        const tip = await git.defaultBranchTip(projectPath, defaultBranch);
        if (tip.isErr()) return err(internalError(tip.error));
        if (tip.value === null)
          return err(internalError("既定ブランチの先端を確認できませんでした。"));
        const tipBefore = tip.value;
        let mergeCommit = approval.mergeCommit;
        let baseTip = tipBefore;
        if (mergeCommit) {
          if (tipBefore === mergeCommit) {
            const parent = await git.parentOf(projectPath, mergeCommit);
            if (parent.isErr()) return err(internalError(parent.error));
            baseTip = parent.value ?? tipBefore;
          } else {
            const parent = await git.parentOf(projectPath, mergeCommit);
            if (parent.isErr()) return err(internalError(parent.error));
            if (parent.value !== tipBefore) {
              store.clearMergeCommit(id);
              return err(
                internalError(
                  "既定ブランチの先端がマージのコミットと合いません。状態を確認してください。",
                ),
              );
            }
            baseTip = tipBefore;
          }
        } else {
          const merged = await git.mergeTree(projectPath, tipBefore, approval.commit);
          if (merged.isErr()) return err(internalError(merged.error));
          if (merged.value.conflict) return recordConflict(null);
          if (merged.value.tree === null)
            return err(internalError("マージの結果の木を確認できませんでした。"));
          const log = await git.commitMessage(projectPath, tipBefore, approval.commit);
          if (log.isErr()) return err(internalError(log.error));
          const message = log.value.trim() !== "" ? log.value : conversation.title || "(題名なし)";
          const created = await git.commitTree(projectPath, merged.value.tree, tipBefore, message);
          if (created.isErr()) return err(internalError(created.error));
          mergeCommit = created.value;
          store.setMergeCommit(id, mergeCommit);
        }

        const branchHead = await git.worktreeHead(branchPath);
        if (branchHead.isErr()) return err(internalError(branchHead.error));
        if (branchHead.value !== mergeCommit) {
          if (branchHead.value === tipBefore) {
            const reset = await git.resetHard(branchPath, mergeCommit);
            if (reset.isErr()) {
              const rollback = await git.resetHard(branchPath, baseTip);
              store.clearMergeCommit(id);
              return err(
                internalError(
                  rollback.isErr() ? `${reset.error} (${rollback.error})` : reset.error,
                ),
              );
            }
          } else {
            const parent = await git.parentOf(projectPath, mergeCommit);
            if (parent.isErr()) return err(internalError(parent.error));
            if (parent.value !== branchHead.value) {
              store.clearMergeCommit(id);
              return err(
                internalError(
                  "既定ブランチの先端がマージのコミットと合いません。状態を確認してください。",
                ),
              );
            }
            const reset = await git.resetHard(branchPath, mergeCommit);
            if (reset.isErr()) {
              const rollback = await git.resetHard(branchPath, baseTip);
              store.clearMergeCommit(id);
              return err(
                internalError(
                  rollback.isErr() ? `${reset.error} (${rollback.error})` : reset.error,
                ),
              );
            }
          }
        }

        let pushedToOrigin = false;
        const origin = await git.hasOrigin(projectPath);
        if (origin.isErr()) return failPush(baseTip, origin.error);
        if (origin.value) {
          let currentMergeCommit = mergeCommit;
          let currentBaseTip = baseTip;
          let pushError = "";
          for (let attempt = 0; attempt < 3; attempt++) {
            setPhase("pushing");
            const push = await git.pushDefaultBranch(
              projectPath,
              defaultBranch,
              currentMergeCommit,
            );
            if (push.isOk()) break;
            pushError = push.error;
            const fetched = await git.fetchDefaultBranch(projectPath, defaultBranch);
            if (fetched.isErr())
              return failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
              );
            const originTip = fetched.value;
            if (originTip === currentMergeCommit) break;
            if (originTip === null || originTip === currentBaseTip)
              return failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
              );
            const ancestor = await git.isAncestor(projectPath, currentBaseTip, originTip);
            if (ancestor.isErr()) return failPush(currentBaseTip, ancestor.error);
            if (!ancestor.value) {
              const reverse = await git.isAncestor(projectPath, originTip, currentBaseTip);
              if (reverse.isErr()) return failPush(currentBaseTip, reverse.error);
              if (!reverse.value)
                return failPush(
                  currentBaseTip,
                  `既定ブランチ ${defaultBranch} が origin と分かれているので push できませんでした。手元で状態を確認してください。`,
                );
              return failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
              );
            }
            if (attempt === 2)
              return failPush(
                currentBaseTip,
                `既定ブランチ ${defaultBranch} を origin へ push できませんでした。${pushError}`,
              );
            const merged = await git.mergeTree(projectPath, originTip, approval.commit);
            if (merged.isErr()) return failPush(currentBaseTip, merged.error);
            if (merged.value.conflict) return recordConflict(originTip);
            if (merged.value.tree === null)
              return failPush(currentBaseTip, "マージの結果の木を確認できませんでした。");
            const log = await git.commitMessage(projectPath, originTip, approval.commit);
            if (log.isErr()) return failPush(currentBaseTip, log.error);
            const message =
              log.value.trim() !== "" ? log.value : conversation.title || "(題名なし)";
            const created = await git.commitTree(
              projectPath,
              merged.value.tree,
              originTip,
              message,
            );
            if (created.isErr()) return failPush(currentBaseTip, created.error);
            currentMergeCommit = created.value;
            const reset = await git.resetHard(branchPath, currentMergeCommit);
            if (reset.isErr()) {
              const rollback = await git.resetHard(branchPath, originTip);
              store.clearMergeCommit(id);
              return err(
                internalError(
                  rollback.isErr() ? `${reset.error} (${rollback.error})` : reset.error,
                ),
              );
            }
            store.setMergeCommit(id, currentMergeCommit);
            currentBaseTip = originTip;
          }
          mergeCommit = currentMergeCommit;
          pushedToOrigin = true;
        }

        const at = deps.now();
        try {
          store.transaction(() => {
            const recheck = checkReady(store, id, { recheck: true });
            if (isError(recheck)) throw new RecheckFailed(recheck);
            if (
              recheck.approval.worktreeId !== approval.worktreeId ||
              recheck.approval.branch !== approval.branch ||
              recheck.approval.commit !== approval.commit ||
              JSON.stringify(recheck.approval.issues) !== JSON.stringify(approval.issues)
            )
              throw new RecheckFailed(stateChanged());
            store.markMerged({ conversationId: id, at, mergeCommit });
          });
        } catch (error) {
          if (error instanceof RecheckFailed) {
            if (!pushedToOrigin) {
              await git.resetHard(branchPath, baseTip);
              store.clearMergeCommit(id);
            }
            return err(error.error);
          }
          throw error;
        }
        runtime.partsChanged(id, ["stage"]);

        let closedIssues: number[] = [];
        let failedIssues: number[] = [];
        if (approval.issues.length > 0) {
          const closed = await ghIssues.close(approval.issues, projectPath, (number) => {
            setPhase("closing_issues", number);
          });
          closedIssues = closed.closed;
          failedIssues = closed.failed;
          clearProgress();
        } else {
          clearProgress();
        }
        await runtime
          .notifyChildMerged({
            targetId: id,
            title: conversation.title || "(題名なし)",
            closedIssues,
          })
          .catch((error: unknown) => deps.log(id, "元の会話への知らせを送れませんでした。", error));
        return ok({ result: "merged", closedIssues, failedIssues });
      } finally {
        if (temporary) {
          const removed = await git.removeTemporaryWorktree(projectPath, temporary.path);
          if (removed.isErr())
            deps.log(id, "一時的な worktree を片付けられませんでした。", removed.error);
        }
      }
    });
  }
  return {
    merge,
    recover() {
      let ids: string[];
      try {
        ids = store.recoverInterruptedMerges();
      } catch (error) {
        deps.log("", "マージの進み具合の後始末に失敗しました。", error);
        return;
      }
      for (const id of ids) {
        try {
          runtime.partsChanged(id, ["merge"]);
        } catch (error) {
          deps.log(id, "マージの進み具合の後始末を知らせられませんでした。", error);
        }
      }
    },
  };
}
