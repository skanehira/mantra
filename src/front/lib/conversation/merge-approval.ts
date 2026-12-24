import type { BufferController } from "../../buffer/controller";
import type { MergeStatus } from "../../../shared/conversation/merge-status";
import type { ConversationApi } from "./types";
import { createMergeConfirmModal } from "../../components/conversation/MergeConfirmModal";

export function mergeConfirmMessage(title: string, defaultBranch: string): string {
  return `「${title}」を ${defaultBranch} にマージしますか?`;
}

export function mergedMessage(
  title: string,
  defaultBranch: string,
  failedIssues: readonly number[] = [],
): string {
  const base = `${title} を ${defaultBranch} にマージしました`;
  if (!failedIssues.length) return base;
  return `${base}。issue ${failedIssues.map((number) => `#${number}`).join("、")} を閉じられませんでした`;
}

export function openMergeConfirm(deps: {
  controller: BufferController;
  title: string;
  defaultBranch: string;
  confirm: () => void;
}): boolean {
  const modal = createMergeConfirmModal({
    text: mergeConfirmMessage(deps.title, deps.defaultBranch),
    confirm: () => {
      deps.controller.closeModal(modal, true);
      deps.confirm();
    },
    cancel: () => deps.controller.closeModal(modal, true),
  });
  return deps.controller.openModal(modal);
}

export async function mergeConversation(deps: {
  api: Pick<ConversationApi, "merge">;
  id: string;
  title: string;
  defaultBranch: string;
  controller: BufferController;
  refresh?: () => Promise<MergeStatus | null | undefined>;
}): Promise<void> {
  let result;
  try {
    result = await deps.api.merge(deps.id);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "マージできませんでした。もう一度操作してください。";
    const state = await deps.refresh?.().catch(() => undefined);
    if (state?.state === "merging") return;
    if (state?.state === "failed") return;
    deps.controller.notify(message, "error");
    return;
  }
  try {
    if (result.result === "merged")
      deps.controller.notify(mergedMessage(deps.title, deps.defaultBranch, result.failedIssues));
    else deps.controller.notify(result.message, "error");
  } finally {
    await deps.refresh?.().catch(() => undefined);
  }
}
