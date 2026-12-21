import { z } from "zod";
import {
  reportedConversationStages,
  invalidConversationStageMessage,
  type ReportedConversationStage,
} from "../../../../shared/activity/stage";
import type { StageReportResult } from "../../pull-request/usecase/watch-pull-requests";
import type { AppToolRegistry } from "../usecase/app-tool-registry";
import type { WorktreeChanges } from "./worktree-changes";

const input = { stage: z.string() };
const recorded = { text: "記録しました", isError: false };
const stageSet: ReadonlySet<string> = new Set(reportedConversationStages);
const inputArrived = {
  text: "完了を確かめているあいだに開発者から新しい入力が届いたので、完了を記録しませんでした。その入力に応えてください。",
  isError: true,
};

function uncommittedDoneMessage(paths: readonly string[]): string {
  return `作業場所に未コミットの変更が ${paths.length} 件あるので、完了を記録しませんでした (例: ${paths.slice(0, 3).join("、")})。変更をコミットして依頼どおりに反映してから、もう一度 done を知らせてください。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、会話を閉じるよう開発者に伝えてください。`;
}

export function registerStageTool(
  registry: AppToolRegistry,
  deps: {
    conversation(
      conversationId: string,
    ): { worktreeId: string | null; cwd: string; lastSeq: number } | null;
    uncommittedChanges: WorktreeChanges;
    report(
      conversationId: string,
      stage: ReportedConversationStage,
      inputAfterSeq?: number,
    ): StageReportResult;
    changed(id: string): void;
    log(conversationId: string, message: string, error: string): void;
  },
): void {
  async function acceptDone(conversationId: string) {
    const conversation = deps.conversation(conversationId);
    if (conversation?.worktreeId) {
      const paths = await deps.uncommittedChanges(conversation.cwd);
      if (paths.isErr())
        deps.log(
          conversationId,
          "未コミットの変更を数えられなかったので、検査せずに完了を記録します。",
          paths.error,
        );
      else if (paths.value.length > 0)
        return { text: uncommittedDoneMessage(paths.value), isError: true };
    }
    const result = deps.report(conversationId, "done", conversation?.lastSeq);
    if (result === "input_arrived") return inputArrived;
    if (result === "recorded") deps.changed(conversationId);
    return recorded;
  }

  registry.register(
    {
      name: "report_conversation_stage",
      description:
        "この会話の工程 (reply / design / design_review / implement / impl_review / done) を mantra に知らせます。mantra は工程で一覧のカラムを決めます。",
      input,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const parsed = z.object(input).safeParse(value);
        if (!parsed.success || !stageSet.has(parsed.data.stage))
          return { text: invalidConversationStageMessage, isError: true };
        const stage = parsed.data.stage as ReportedConversationStage;
        if (stage === "done") return acceptDone(context.conversationId);
        if (deps.report(context.conversationId, stage) === "recorded")
          deps.changed(context.conversationId);
        return recorded;
      },
    },
    ["chat"],
  );
}
