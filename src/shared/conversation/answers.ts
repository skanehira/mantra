import type { Answers, ConversationEvent } from "../events";

export const answersChanged = {
  code: "answers_changed",
  message: "回答が変わりました。内容を確認してからもう一度送ってください。",
} as const;

function sameImages(left: string[] | undefined, right: string[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((image, position) => image === b[position]);
}

export function sameAnswers(left: Answers, right: Answers): boolean {
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([index, answer]) => {
      const other = right[index];
      return (
        other !== undefined &&
        answer.text === other.text &&
        answer.choices.length === other.choices.length &&
        answer.choices.every((choice, position) => choice === other.choices[position]) &&
        sameImages(answer.images, other.images)
      );
    })
  );
}

export function writtenAnswerText(text: string | null | undefined): string {
  return (text ?? "").replace(/\r\n|\r|\n/g, " ").trim();
}

export function sendsOnConfirm(
  question: Extract<ConversationEvent, { type: "question" }>["payload"],
): boolean {
  return question.questions.length === 1 && !question.questions[0]!.multi_select;
}

export function formatAnswerValue(answer: Answers[string] | undefined): string {
  const choices = answer?.choices.join("、") ?? "";
  const text = answer?.text ?? "";
  if (choices && text) return `${choices}: ${text}`;
  if (choices || text) return choices || text;
  const images = answer?.images?.length ?? 0;
  return images ? `(画像 ${images} 枚)` : "(開発者は答えなかった)";
}

export function formatAnswer(
  question: Extract<ConversationEvent, { type: "question" }>["payload"],
  answers: Answers,
) {
  return question.questions.map((_, index) => formatAnswerValue(answers[String(index)]));
}

export function formatAnswerMessage(
  question: Extract<ConversationEvent, { type: "question" }>["payload"],
  answers: Answers,
): string {
  const formatted = formatAnswer(question, answers);
  const secret = new Set(question.secret);
  return question.questions
    .map(
      (item, index) =>
        `Q: ${item.question}\nA: ${secret.has(index) ? "(秘密の回答)" : formatted[index]}`,
    )
    .join("\n\n");
}

export function publicAnswers(answers: Answers, secret: number[] | undefined): Answers {
  if (!secret?.length) return answers;
  const secretKeys = new Set(secret.map(String));
  return Object.fromEntries(Object.entries(answers).filter(([index]) => !secretKeys.has(index)));
}
