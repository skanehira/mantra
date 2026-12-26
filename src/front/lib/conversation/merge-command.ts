import type { BufferController } from "../../buffer/controller";
import {
  mergeInProgressMessage,
  mergeQueuedMessage,
} from "../../../shared/conversation/merge-status";

export function registerMergeCommand(deps: {
  controller: BufferController;
  splitId?: string;
  stage: () => string | null | undefined;
  merging: () => boolean;
  queued: () => boolean;
  merge: () => void | Promise<void>;
}): () => void {
  return deps.controller.commands.register(
    {
      name: "merge",
      label: "既定ブランチにマージする",
      where: "会話",
      run: async (args) => {
        if (args.length > 0) {
          deps.controller.notify("使い方: :merge", "error");
          return;
        }
        if (deps.merging()) {
          deps.controller.notify(mergeInProgressMessage, "error");
          return;
        }
        if (deps.queued()) {
          deps.controller.notify(mergeQueuedMessage, "error");
          return;
        }
        if (deps.stage() !== "merge_approval") {
          deps.controller.notify("この会話はマージ承認の工程ではありません。", "error");
          return;
        }
        await deps.merge();
      },
    },
    deps.splitId,
  );
}
