import { z } from "zod";
import type { CreatedConversationStatus } from "../../../../shared/conversation/store";
import type { AppToolRegistry } from "../../../../shared/agent-tools";

const input = {};

export function registerListCreatedConversationsTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: { list(sourceId: string): CreatedConversationStatus[] },
): void {
  registry.register(
    {
      name: "list_created_conversations",
      description:
        "この会話が作った残っている会話の id・題名・工程・実行の状態・終了しているかを、作った順に返します。作った会話の進み具合を確かめるときに使ってください。主の AI が呼び、サブエージェントには委ねないでください。",
      input,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const parsed = z.strictObject(input).safeParse(value ?? {});
        if (!parsed.success) return { text: "このツールには入力がありません。", isError: true };
        const conversations = deps
          .list(context.conversationId)
          .map(({ id, title, stage, runState, ended }) => ({
            id,
            title,
            stage,
            run_state: runState,
            ended,
          }));
        return { text: JSON.stringify({ conversations }), isError: false };
      },
    },
    ["chat"],
  );
}
