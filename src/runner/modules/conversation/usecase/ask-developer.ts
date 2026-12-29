import type { QuestionRequest } from "../domain/agent-port";
import { answerMessagePrefix } from "../../../../shared/recap/tool-questions";
import type { ConversationRuntime, Execution } from "./runtime";

export const waitingQuestionMessage =
  "回答を待っている質問があります。答えてから渡し直してください";

export type AskDeveloperImage = { mediaType: string; data: Buffer };
export type AskDeveloperResult = {
  answers: Record<string, string>;
  images: Record<string, AskDeveloperImage[]>;
};

export function question(
  this: ConversationRuntime,
  id: string,
  execution: Execution | undefined,
  request: QuestionRequest,
): Promise<Record<string, string>> {
  return askQuestion.call(this, id, execution, request).then((result) => result.answers);
}

export function askQuestion(
  this: ConversationRuntime,
  id: string,
  execution: Execution | undefined,
  request: QuestionRequest,
): Promise<AskDeveloperResult> {
  return this.decideRequest(
    id,
    execution,
    request.fromSubagent === true,
    (accepted) => {
      const revision = this.store.agentRevision(id);
      const requestId = revision > 0 ? `${revision}:${request.requestId}` : request.requestId;
      this.recordAssistantOutput(id, accepted, [
        {
          type: "question",
          payload: {
            request_id: requestId,
            questions: request.questions,
            ...(request.secret ? { secret: request.secret } : {}),
            ...(request.source ? { source: request.source } : {}),
          },
        },
      ]);
      return new Promise<AskDeveloperResult>((resolve, reject) => {
        accepted.question = {
          request: { ...request, requestId },
          resolve: (answers, images) => resolve({ answers, images: images ?? {} }),
          reject,
        };
      });
    },
    () => Promise.reject(new Error("この番は終了しました。")),
  );
}

export function askDeveloper(
  this: ConversationRuntime,
  id: string,
  questions: QuestionRequest["questions"],
): Promise<AskDeveloperResult> {
  const execution = this.executions.get(id);
  if (execution?.question || execution?.asking)
    return Promise.reject(new Error(waitingQuestionMessage));
  if (execution) execution.asking = true;
  return askQuestion
    .call(this, id, execution, {
      requestId: this.options.uuid(),
      questions,
      answerKey: "index",
      source: "ask_developer",
    })
    .finally(() => {
      if (execution) delete execution.asking;
    });
}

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
