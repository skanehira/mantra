import { z } from "zod";

export const worktreePreparationStates = ["preparing", "ready", "failed"] as const;
export type WorktreePreparationState = (typeof worktreePreparationStates)[number];
export const worktreePreparationPhases = ["starting", "fetching", "creating", "verifying"] as const;
export type WorktreePreparationPhase = (typeof worktreePreparationPhases)[number];

export const worktreePreparationSchema = z.object({
  state: z.enum(worktreePreparationStates),
  phase: z.enum(worktreePreparationPhases).nullable(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  error: z.string().nullable(),
  notice: z.string().nullable(),
});
export type WorktreePreparation = z.infer<typeof worktreePreparationSchema>;

export const worktreePreparationPhaseTexts: Record<WorktreePreparationPhase, string> = {
  starting: "worktree を用意しています",
  fetching: "既定ブランチを取得しています",
  creating: "チェックアウトとリポジトリのフックを実行しています",
  verifying: "作った worktree を確かめています",
};

export function worktreePreparationPhaseText(phase: WorktreePreparationPhase | null): string {
  return phase === null ? "" : worktreePreparationPhaseTexts[phase];
}

export function worktreePreparationBlockedMessage(
  state: WorktreePreparationState,
  purpose: "use" | "sendEmpty" | "complete" | "withdraw" | "remaining" | "delete" | "retry",
): string {
  if (state === "failed") {
    return purpose === "sendEmpty"
      ? "worktree を作成できませんでした。作り直してから送れます。"
      : "worktree を作成できませんでした。作り直してから使えます。";
  }
  switch (purpose) {
    case "complete":
      return "worktree を作成中です。作成が終わってから完了にしてください";
    case "withdraw":
      return "worktree を作成中です。作成が終わってから取り下げてください";
    case "remaining":
      return "worktree を作成中です。作成が終わってから完了か取り下げをしてください。";
    case "delete":
      return "worktree を作成中です。作成が終わってから削除してください。";
    case "sendEmpty":
      return "worktree を作成中です。作成が終わってから送れます。";
    case "retry":
      return "worktree を作成中です。";
    case "use":
      return "worktree を作成中です。作成が終わってから使えます。";
  }
}

export function worktreePreparationFailureText(error: string | null): string {
  return error ? `worktree を作成できませんでした: ${error}` : "worktree を作成できませんでした";
}

export function worktreePreparationCardStatus(state: WorktreePreparationState): string | null {
  if (state === "preparing") return "worktree を作成中";
  if (state === "failed") return "worktree を作成できませんでした";
  return null;
}

export function truncateCardDetail(text: string, max = 120): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

export function worktreePreparingEmptyHint(
  openKey: string | null,
  { phone = false }: { phone?: boolean } = {},
): string {
  if (phone)
    return "指示を書いて送ると、作成が終わってから AI が始めます。入力欄の左の + で、画像を添えられます。";
  return `${openKey ? `${openKey} で` : ""}指示を書いて送ると、作成が終わってから AI が始めます。`;
}

export const worktreeFetchNotice =
  "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
export const worktreeInterruptedMessage = "worktree の作成が中断されました。作り直してください";
export const worktreeProjectRemovedMessage = "プロジェクトの登録が解除されました";
