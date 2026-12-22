import { err, ok, type Result } from "neverthrow";
import {
  decideConversationStage,
  nextStageEvent,
  type ConversationStageEventStage,
  type ConversationStatus,
} from "../../../../shared/activity/stage";
import type { ConversationDependencies, ConversationError } from "../domain/ports";

export function setStatus(
  id: string,
  status: ConversationStatus,
  deps: Pick<ConversationDependencies, "repository" | "now" | "changed">,
): Result<{ status: ConversationStatus }, ConversationError> {
  const result = deps.repository.transaction(
    (): Result<{ status: ConversationStatus }, ConversationError> => {
      const state = deps.repository.conversationStageState(id);
      if (!state) return err({ code: "not_found", message: "会話が見つかりません。" });
      if (state.kind === "thread")
        return err({ code: "invalid_input", message: "スレッドのステータスは変えられません" });
      if (state.closedAt !== null)
        return err({
          code: "conflict",
          message: "閉じた会話のステータスは変えられません。開き直してから変更してください",
        });
      if (state.stageManual && state.stage === status) return ok({ status });
      const at = deps.now();
      const leftMergeApproval = state.stage === "merge_approval";
      deps.repository.saveConversationStatus(id, status, at);
      if (leftMergeApproval) deps.repository.deleteUnmergedMergeApproval(id);
      const pullRequests = deps.repository.pullRequestState(id).map((pr) => ({
        number: 0,
        state: pr.state,
        isDraft: false,
        reviewDecision: "",
        reviewRequested: false,
        checks: null,
        mergedAt: pr.mergedAt,
        fetchError: "",
      }));
      const stageEvents = deps.repository.stageEvents(id);
      const decided = decideConversationStage({
        conversation: {
          kind: state.kind,
          stage: status,
          stageChangedAt: at,
          closedAt: state.closedAt,
          stageManual: true,
        },
        pullRequests,
        stageEvents,
      });
      const event = nextStageEvent(
        (stageEvents.at(-1)?.stage ?? null) as ConversationStageEventStage | null,
        decided.stage,
      );
      if (event !== null) deps.repository.appendStageEvent(id, event, "manual", at);
      return ok({ status });
    },
  );
  if (result.isOk()) deps.changed(id, ["stage"]);
  return result;
}
