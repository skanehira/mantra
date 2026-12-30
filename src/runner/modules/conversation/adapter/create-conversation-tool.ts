import { createConversationInputShape } from "../domain/conversation-creation";
import type { AppToolRegistry } from "../../../../shared/agent-tools";
import {
  createConversation,
  type ConversationCreationDependencies,
} from "../usecase/create-conversation";

export function registerCreateConversationTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: ConversationCreationDependencies,
): void {
  registry.register(
    {
      name: "create_conversation",
      description:
        "同じプロジェクトに新しい会話と worktree を作り、最初の指示を送って作業を始めさせます。複数の issue を会話ごとに分けて作業させるときに使ってください。主の AI が呼び、サブエージェントには委ねないでください。元の会話の履歴、計画、未送信の内容、変更は引き継ぎません。会話 ID、プロジェクト、作業ディレクトリ、起点のコミットは引数で指定しません。",
      input: createConversationInputShape,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const outcome = await createConversation(deps, context, value);
        return outcome.ok
          ? { isError: false, text: JSON.stringify(outcome.value) }
          : { isError: true, text: outcome.message };
      },
    },
    ["chat"],
  );
}
