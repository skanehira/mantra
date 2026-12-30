import type { QuestionRequest } from "../../../../shared/agent-port";
import type { ConversationRuntime, Execution } from "./runtime";
import type { AskDeveloperResult } from "../../../../shared/recap/ask-developer";

export const waitingQuestionMessage =
  "回答を待っている質問があります。答えてから渡し直してください";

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
