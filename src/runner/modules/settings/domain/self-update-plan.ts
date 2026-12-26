import type { UpdateResult } from "../../../../shared/settings/update-result";

export const selfUpdateFailureWaitMs = 30 * 60_000;

export type TargetSelectionInput = {
  runningCommit: string | null;
  onDefaultBranch: boolean;
  trackedChanges: boolean;
  fetched: boolean;
  localTip: string | null;
  originTip: string | null;
  localIsAncestorOfOrigin: boolean;
  originIsAncestorOfLocal: boolean;
};

export type TargetSelection = { target: string | null; reason: string | null };

function defaultBranchTip(input: TargetSelectionInput): string | null {
  return input.fetched && input.originTip !== null ? input.originTip : input.localTip;
}

export function selectSelfUpdateTarget(input: TargetSelectionInput): TargetSelection {
  if (input.runningCommit === null)
    return {
      target: null,
      reason: "動いている版のコミットが分からないので、自動の更新をしません。",
    };
  const tip = defaultBranchTip(input);
  if (!input.onDefaultBranch) {
    return {
      target: null,
      reason:
        tip !== null && tip !== input.runningCommit
          ? "既定ブランチで動いていないので、自動の更新をしません。"
          : null,
    };
  }
  if (input.trackedChanges) {
    return {
      target: null,
      reason:
        tip !== null && tip !== input.runningCommit
          ? "追跡しているファイルに変更があるので、自動の更新をしません。"
          : null,
    };
  }
  let target: string | null;
  if (!input.fetched || input.localTip === null || input.originTip === null) {
    target = input.localTip;
  } else if (input.localTip === input.originTip) {
    target = input.localTip;
  } else if (input.localIsAncestorOfOrigin) {
    target = input.originTip;
  } else if (input.originIsAncestorOfLocal) {
    target = input.localTip;
  } else {
    return {
      target: null,
      reason:
        input.localTip !== input.runningCommit || input.originTip !== input.runningCommit
          ? "既定ブランチと origin の既定ブランチが分かれているので、自動の更新をしません。"
          : null,
    };
  }
  if (target === null) return { target: null, reason: null };
  if (target === input.runningCommit) return { target: null, reason: null };
  return { target, reason: null };
}

export type PlanInput = {
  target: string | null;
  runningCommit: string | null;
  targetDescendsFromRunning: boolean;
  targetDescendsFromHead: boolean;
  failure: UpdateResult | null;
  now: number;
};

export type SelfUpdatePlan =
  | { action: "none"; reason: string | null; clearFailure: boolean }
  | { action: "prepare"; target: string; clearFailure: boolean };

export function decideSelfUpdatePlan(input: PlanInput): SelfUpdatePlan {
  if (input.target === null || input.runningCommit === null)
    return { action: "none", reason: null, clearFailure: false };
  if (!input.targetDescendsFromRunning)
    return {
      action: "none",
      reason: "最新の既定ブランチが動いている版の子孫ではないので、自動の更新をしません。",
      clearFailure: input.failure !== null && input.failure.target !== input.target,
    };
  if (!input.targetDescendsFromHead)
    return {
      action: "none",
      reason: "最新の既定ブランチが HEAD の子孫ではないので、自動の更新をしません。",
      clearFailure: input.failure !== null && input.failure.target !== input.target,
    };
  if (input.failure !== null && input.failure.target === input.target) {
    if (input.now - input.failure.at < selfUpdateFailureWaitMs)
      return { action: "none", reason: null, clearFailure: false };
    return { action: "prepare", target: input.target, clearFailure: true };
  }
  return {
    action: "prepare",
    target: input.target,
    clearFailure: input.failure !== null && input.failure.target !== input.target,
  };
}
