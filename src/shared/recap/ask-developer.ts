import { answerMessagePrefix } from "./tool-questions";

export type AskDeveloperImage = { mediaType: string; data: Buffer };
export type AskDeveloperResult = {
  answers: Record<string, string>;
  images: Record<string, AskDeveloperImage[]>;
};

export function formatAskDeveloperAnswer(
  questions: readonly { text: string }[],
  answers: Readonly<Record<string, string>>,
): string {
  const blocks = questions.map((item, index) => answerBlock(item, answers[String(index)]));
  return `${answerMessagePrefix}\n${blocks.join("\n\n")}`;
}

export function answerBlock(question: { text: string }, answer: string | undefined): string {
  return `Q: ${question.text}\nA: ${answer ?? "(開発者は答えなかった)"}`;
}
