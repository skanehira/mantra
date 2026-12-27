import {
  answerMessagePrefix,
  askDeveloperInput,
  askDeveloperInputErrorMessage,
  askDeveloperInputSchema,
  askDeveloperQuestions,
  type QuestionRecordQuestion,
} from "../../../../shared/recap/tool-questions";
import {
  formatAskDeveloperAnswer,
  type AskDeveloperResult,
} from "../../conversation/usecase/ask-developer";
import type { AppToolContent } from "../../conversation/domain/agent-port";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";

export type AskToolDependencies = {
  ask(conversationId: string, questions: QuestionRecordQuestion[]): Promise<AskDeveloperResult>;
};

function answerContent(
  questions: readonly { text: string }[],
  result: AskDeveloperResult,
): AppToolContent[] | undefined {
  const images = result.images;
  if (!questions.some((_, index) => (images[String(index)]?.length ?? 0) > 0)) return undefined;
  return questions.flatMap((item, index): AppToolContent[] => {
    const answer = result.answers[String(index)] ?? "(開発者は答えなかった)";
    const text =
      index === 0
        ? `${answerMessagePrefix}\nQ: ${item.text}\nA: ${answer}`
        : `\nQ: ${item.text}\nA: ${answer}`;
    return [
      { type: "text", text },
      ...(images[String(index)] ?? []).map(({ mediaType, data }): AppToolContent => ({
        type: "image",
        mediaType,
        data,
      })),
    ];
  });
}

export function registerAskTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: AskToolDependencies,
): void {
  registry.register(
    {
      name: "ask_developer",
      description:
        "開発者に判断を求める質問を 1 件ずつ渡します。選べる案があるときは options に案の名前と、選んだときに起きることを入れ、推奨の案に recommended を付けます。画面の画像や動画は、質問全体なら質問の images に、選択肢の画面ならその選択肢の images に、パスか URL を入れて渡します。画像がない質問と選択肢には images を付けません。渡した質問は、画面の質問の区画と一覧の「判断待ち」に出て、開発者に通知されます。手で済む頼みごとと知らせは渡さず、発言に書いてください。回答が届くまで待ち、回答を読んでから続きを進めてください。サブエージェントからは呼ばず、この会話で呼んでください",
      input: askDeveloperInput,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const parsed = askDeveloperInputSchema.safeParse(value);
        if (!parsed.success)
          return { text: askDeveloperInputErrorMessage(parsed.error), isError: true };
        const questions = askDeveloperQuestions(parsed.data);
        try {
          const result = await deps.ask(context.conversationId, questions);
          const content = answerContent(parsed.data.questions, result);
          return {
            text: formatAskDeveloperAnswer(parsed.data.questions, result.answers),
            isError: false,
            ...(content ? { content } : {}),
          };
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
