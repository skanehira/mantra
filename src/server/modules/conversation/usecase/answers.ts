import { err, ok } from "neverthrow";
import { answersChanged, sameAnswers } from "../../../../shared/conversation/answers";
import type { PendingAnswers, SendConversationAnswers } from "../../../../shared/conversation/api";
import type { Answers } from "../../../../shared/events";
import type { ConversationDependencies, ConversationError } from "../domain/ports";
import { missingConversation } from "../domain/ports";
import { isEndedStage } from "../../../../shared/activity/stage";
const conflict: ConversationError = {
  code: "conflict",
  message: "回答する質問が変わりました。読み直してください。",
};
const imageNotAllowed: ConversationError = {
  code: "invalid_input",
  message: "この質問には画像を添えられません",
};
const hasImages = (answers: Answers) =>
  Object.values(answers).some((answer) => (answer.images?.length ?? 0) > 0);
const answered = (answer: Answers[string] | undefined) =>
  (answer?.choices.length ?? 0) > 0 ||
  (answer?.text ?? "") !== "" ||
  (answer?.images?.length ?? 0) > 0;
export function saveAnswers(id: string, pending: PendingAnswers, deps: ConversationDependencies) {
  if (!deps.repository.conversation(id)) return err(missingConversation);
  const result = deps.repository.transaction(() => {
    const question = deps.repository.unansweredQuestion(id);
    if (!question || question.seq !== pending.questionSeq) return err(conflict);
    if (question.payload.source !== "ask_developer" && hasImages(pending.answers))
      return err(imageNotAllowed);
    if (
      Object.keys(pending.answers).some(
        (key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= question.payload.questions.length,
      )
    )
      return err<never, ConversationError>({
        code: "invalid_input",
        message: "入力を確認してください。",
      });
    deps.repository.saveAnswers(id, pending, deps.now(), question.payload.secret);
    return ok({ pendingAnswers: pending });
  });
  if (result.isOk()) deps.changed(id, ["answers"]);
  return result;
}
export async function sendAnswers(
  id: string,
  { questionSeq, confirmUnanswered, confirmedAnswers }: SendConversationAnswers,
  deps: ConversationDependencies,
) {
  const pending = deps.repository.pendingAnswers(id);
  const question = deps.repository.unansweredQuestion(id);
  if (
    !pending ||
    !question ||
    question.seq !== pending.questionSeq ||
    (questionSeq === undefined
      ? deps.repository.hasQuestionBefore(id, question.seq)
      : questionSeq !== question.seq)
  )
    return err(conflict);
  if (
    question.payload.source !== "ask_developer" &&
    (hasImages(pending.answers) || (confirmedAnswers !== undefined && hasImages(confirmedAnswers)))
  )
    return err(imageNotAllowed);
  if (
    confirmUnanswered &&
    (questionSeq === undefined ||
      !confirmedAnswers ||
      !sameAnswers(pending.answers, confirmedAnswers))
  )
    return err(answersChanged);
  if (!Object.values(pending.answers).some(answered)) return err(conflict);
  if (
    !confirmUnanswered &&
    question.payload.questions.some((_, index) => !answered(pending.answers[String(index)]))
  )
    return err<never, ConversationError>({
      code: "unanswered_questions",
      message: "答えていない質問があります。確認してから送ってください。",
    });
  const conversation = deps.repository.conversation(id);
  const targetId = conversation?.kind === "thread" ? conversation.parentConversationId : id;
  const retryTarget =
    targetId && isEndedStage(deps.repository.currentStage(targetId)) ? targetId : null;
  const path = `/conversations/${encodeURIComponent(id)}/answers`;
  const input = {
    request_id: question.payload.request_id,
    question_seq: question.seq,
    ...(question.payload.secret?.length ? { draft_revision: pending.revision } : {}),
    answers: pending.answers,
  };
  const result = confirmUnanswered
    ? await deps.runner.call("POST", `${path}/checked`, input, {
        missingRouteMessage: "ランナーを更新してから、回答を見直してもう一度送ってください。",
      })
    : await deps.runner.call("POST", path, input);
  if (result.isErr()) return err(result.error);
  if (result.value.status >= 400) return ok(result.value);
  deps.repository.discardSecretAnswers(id, question.seq);
  const body = result.value.body as { result: string };
  if (retryTarget) deps.scheduleRetry?.(retryTarget);
  return ok({ status: 202, body: { result: body.result } });
}
