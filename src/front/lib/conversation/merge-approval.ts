import type { BufferController } from "../../buffer/controller";
import type { MergeStatus } from "../../../shared/conversation/merge-status";
import type { PrMergeStatus } from "../../../shared/conversation/pr-merge-status";
import type { ConversationApi } from "./types";

export function mergedMessage(
  title: string,
  defaultBranch: string,
  failedIssues: readonly number[] = [],
): string {
  const base = `${title} を ${defaultBranch} にマージしました`;
  if (!failedIssues.length) return base;
  return `${base}。${failedIssuesMessage(failedIssues)}`;
}

export function failedIssuesMessage(failedIssues: readonly number[]): string {
  return `issue ${failedIssues.map((number) => `#${number}`).join("、")} を閉じられませんでした`;
}

function mergeStateAfterFailure(state: MergeStatus | null | undefined): boolean {
  return (
    state?.state === "queued" ||
    state?.state === "merging" ||
    state?.state === "failed" ||
    state?.state === "merged"
  );
}

function prMergeStateAfterFailure(state: PrMergeStatus | null | undefined): boolean {
  return state !== null && state !== undefined;
}

export async function mergeConversation(deps: {
  api: Pick<ConversationApi, "merge">;
  id: string;
  controller: BufferController;
  refresh?: () => Promise<MergeStatus | null | undefined>;
}): Promise<void> {
  try {
    await deps.api.merge(deps.id);
    await deps.refresh?.().catch(() => undefined);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "マージできませんでした。もう一度操作してください。";
    const state = await deps.refresh?.().catch(() => undefined);
    if (mergeStateAfterFailure(state)) return;
    deps.controller.notify(message, "error");
  }
}

export async function prMergeConversation(deps: {
  api: Pick<ConversationApi, "prMerge">;
  id: string;
  controller: BufferController;
  refresh?: () => Promise<PrMergeStatus | null | undefined>;
}): Promise<void> {
  try {
    await deps.api.prMerge(deps.id);
    await deps.refresh?.().catch(() => undefined);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "PR を出してマージを始められませんでした。もう一度操作してください。";
    const state = await deps.refresh?.().catch(() => undefined);
    if (prMergeStateAfterFailure(state)) return;
    deps.controller.notify(message, "error");
  }
}
