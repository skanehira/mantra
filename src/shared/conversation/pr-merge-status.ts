import { z } from "zod";

export const prMergeStates = [
  "creating",
  "waiting_ci",
  "fixing",
  "merging",
  "waiting_human",
] as const;
export type PrMergeState = (typeof prMergeStates)[number];

export const prMergeWaitingKinds = [
  "creation_failed",
  "review_required",
  "changes_requested",
  "draft",
  "merge_rejected",
  "auto_fix_limit",
  "fix_no_push",
  "ai_stopped",
  "pr_closed",
] as const;
export type PrMergeWaitingKind = (typeof prMergeWaitingKinds)[number];

export const prMergeCauses = ["conflict", "checks_failed"] as const;
export type PrMergeCause = (typeof prMergeCauses)[number];

export const prMergeStatusSchema = z.strictObject({
  state: z.enum(prMergeStates),
  number: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  cause: z.enum(prMergeCauses).nullable(),
});
export type PrMergeStatus = z.infer<typeof prMergeStatusSchema>;

export const prMergeWaitingReasons: Record<PrMergeWaitingKind, string> = {
  creation_failed:
    "PR を作れませんでした。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
  review_required: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
  changes_requested:
    "PR に変更の依頼があります。変更が済んだら、もう一度 PR のマージを続けてください。",
  draft: "PR が draft です。ready にすると、自動でマージを続けます。",
  merge_rejected: "PR をマージできませんでした。",
  auto_fix_limit:
    "PR の自動修正が 3 回に達しました。会話で直してから、もう一度 PR のマージを続けてください。",
  fix_no_push:
    "PR の修正が push されませんでした。会話を確かめてから、もう一度 PR のマージを続けてください。",
  ai_stopped:
    "会話が止まったため、PR の自動マージを止めました。会話を再開してから、もう一度 PR のマージを続けてください。",
  pr_closed:
    "PR がマージされずに閉じられました。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
};

export const prMergeInterruptedReason =
  "PR のマージの途中でランナーが止まりました。もう一度 PR のマージを続けてください。";

export const prMergeActiveMessage = "PR の自動マージを進めています。終わるまで待ってください。";

export type PrMergeRow = {
  conversationId: string;
  url: string | null;
  number: number | null;
  state: PrMergeState;
  waitingKind: PrMergeWaitingKind | null;
  reason: string | null;
  autoFixes: number;
  fixHeadCommit: string | null;
  ciSince: number | null;
  createdAt: number;
};

export type PrMergePullRequest = {
  mergeable: string | null;
  checks: string | null;
};

export function prMergeStatusFromRow(
  row: PrMergeRow,
  pr: PrMergePullRequest | null,
): PrMergeStatus {
  const cause: PrMergeCause | null =
    row.state !== "fixing" || pr === null
      ? null
      : pr.mergeable === "conflicting"
        ? "conflict"
        : pr.checks === "failed"
          ? "checks_failed"
          : null;
  return {
    state: row.state,
    number: row.number,
    reason: row.state === "waiting_human" ? row.reason : null,
    cause,
  };
}

export function prMergeStateText(prMerge: PrMergeStatus): string {
  const number = prMerge.number;
  switch (prMerge.state) {
    case "creating":
      return "PR を作っています…";
    case "waiting_ci":
      return number === null ? "PR の CI を待っています" : `PR #${number} の CI を待っています`;
    case "fixing":
      if (number === null) return "PR を直しています";
      if (prMerge.cause === "conflict") return `PR #${number} のコンフリクトを解いています`;
      return `PR #${number} の CI の失敗を直しています`;
    case "merging":
      return number === null ? "PR をマージしています" : `PR #${number} をマージしています`;
    case "waiting_human":
      return prMerge.reason ?? "";
  }
}

export function prMergeSpinning(prMerge: PrMergeStatus): boolean {
  return prMerge.state === "creating" || prMerge.state === "fixing" || prMerge.state === "merging";
}
