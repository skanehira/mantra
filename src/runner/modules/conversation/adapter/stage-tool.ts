import { z } from "zod";
import {
  reportedConversationStages,
  invalidConversationStageMessage,
  type ReportedConversationStage,
} from "../../../../shared/activity/stage";
import type { AppToolRegistry } from "../usecase/app-tool-registry";

const input = { stage: z.string() };
const recorded = { text: "記録しました", isError: false };
const stageSet: ReadonlySet<string> = new Set(reportedConversationStages);

export function registerStageTool(
  registry: AppToolRegistry,
  deps: {
    report(conversationId: string, stage: ReportedConversationStage): boolean;
    changed(id: string): void;
  },
): void {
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
        if (deps.report(context.conversationId, parsed.data.stage as ReportedConversationStage))
          deps.changed(context.conversationId);
        return recorded;
      },
    },
    ["chat"],
  );
}
