import {
  askDeveloperInput,
  askDeveloperInputErrorMessage,
  askDeveloperInputSchema,
  askDeveloperQuestions,
  type QuestionRecordQuestion,
} from "../../../../shared/recap/tool-questions";
import { formatAskDeveloperAnswer } from "../../conversation/usecase/ask-developer";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";

export type AskToolDependencies = {
  ask(conversationId: string, questions: QuestionRecordQuestion[]): Promise<Record<string, string>>;
};

export function registerAskTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: AskToolDependencies,
): void {
  registry.register(
    {
      name: "ask_developer",
      description:
        "開発者に判断を求める質問を 1 件ずつ渡します。選べる案があるときは options に案の名前と、選んだときに起きることを入れ、推奨の案に recommended を付けます。渡した質問は、画面の質問の区画と一覧の「判断待ち」に出て、開発者に通知されます。手で済む頼みごとと知らせは渡さず、発言に書いてください。回答が届くまで待ち、回答を読んでから続きを進めてください。サブエージェントからは呼ばず、この会話で呼んでください",
      input: askDeveloperInput,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const parsed = askDeveloperInputSchema.safeParse(value);
        if (!parsed.success)
          return { text: askDeveloperInputErrorMessage(parsed.error), isError: true };
        const questions = askDeveloperQuestions(parsed.data);
        try {
          const answers = await deps.ask(context.conversationId, questions);
          return { text: formatAskDeveloperAnswer(parsed.data.questions, answers), isError: false };
        } catch (error) {
          return {
            text: error instanceof Error ? error.message : "質問を渡せませんでした。",
            isError: true,
          };
        }
      },
    },
    ["chat", "thread"],
  );
}
