import { formatAnswer, formatAnswerMessage } from "../../../../shared/conversation/answers";
import { err, ok, type Result } from "neverthrow";
import type { ConversationRuntime } from "./runtime";
import {
  type DeliveryError,
  type InputAcceptance,
} from "../../../../shared/conversation/operation";
import {
  answersChanged,
  publicAnswers,
  sameAnswers,
} from "../../../../shared/conversation/answers";
import type { Answers, ConversationEvent, RunState } from "../../../../shared/events";
import type { ImageReadError, LoadedImage } from "../../../../shared/images/ports";
import { callerInputAcceptance } from "./runtime";
import {
  conflict,
  InputRefused,
  type OperationError,
} from "../../../../shared/conversation/operation";
import { sendUnlocked } from "./send";
import type { AskDeveloperImage } from "../../../../shared/recap/ask-developer";
type AnswerOutcome = { result: "answered" | "delivered" | "queued"; seq?: number };
type AnswerError = DeliveryError | typeof answersChanged;
const savedAnswersConflict = { code: "conflict", message: answersChanged.message } as const;
const imageNotAllowed = {
  code: "invalid_input",
  message: "この質問には画像を添えられません",
} as const;
const noQuestionToCancel = {
  code: "conflict",
  message: "キャンセルする質問がありません",
} as const;
type QuestionPayload = Extract<ConversationEvent, { type: "question" }>["payload"];
type QuestionWithSeq = Extract<ConversationEvent, { type: "question" }> & { seq: number };
export function cancelQuestionTarget(
  execution: { question?: { request: { requestId: string } } } | undefined,
  events: readonly (ConversationEvent & { seq: number })[],
): { requestId: string; questionSeq: number } | null {
  const requestId = execution?.question?.request.requestId;
  if (!requestId) return null;
  const event = events.findLast(
    (candidate): candidate is QuestionWithSeq =>
      candidate.type === "question" && candidate.payload.request_id === requestId,
  );
  return event ? { requestId, questionSeq: event.seq } : null;
}
const hasImages = (answers: Answers) =>
  Object.values(answers).some((answer) => (answer.images?.length ?? 0) > 0);
export function answerImageError(
  question: QuestionPayload,
  answers: Answers,
): OperationError | null {
  return question.source !== "ask_developer" && hasImages(answers) ? imageNotAllowed : null;
}
export function recordAnswers(answers: Answers, secret: ReadonlySet<number>): Answers {
  return Object.fromEntries(
    Object.entries(answers).map(([index, answer]) => [
      index,
      secret.has(Number(index))
        ? { choices: [], text: "(秘密の回答)" }
        : {
            choices: answer.choices,
            text: answer.text,
            ...(answer.images?.length ? { images: answer.images } : {}),
          },
    ]),
  );
}
export function answerImagesByIndex(
  answers: Answers,
  secret: ReadonlySet<number>,
  read: (imageId: string) => Result<LoadedImage, ImageReadError>,
): Result<Record<string, LoadedImage[]>, ImageReadError> {
  const imagesByIndex: Record<string, LoadedImage[]> = {};
  for (const [index, answer] of Object.entries(answers)) {
    if (secret.has(Number(index)) || !answer.images?.length) continue;
    const loaded: LoadedImage[] = [];
    for (const imageId of answer.images) {
      const image = read(imageId);
      if (image.isErr()) return err(image.error);
      loaded.push(image.value);
    }
    imagesByIndex[index] = loaded;
  }
  return ok(imagesByIndex);
}
export function orderedAnswerImages(
  question: QuestionPayload,
  answers: Answers,
  secret: ReadonlySet<number>,
): string[] {
  return question.questions.flatMap((_, index) => {
    if (secret.has(index)) return [];
    return answers[String(index)]?.images ?? [];
  });
}
export async function answer(
  this: ConversationRuntime,
  id: string,
  requestId: string,
  answers: Answers,
  callerCancelled?: () => boolean,
  questionSeq?: number,
  draftRevision?: number,
): Promise<Result<AnswerOutcome, AnswerError>> {
  const submitAnswer = async (): Promise<Result<AnswerOutcome, DeliveryError>> => {
    const question = this.store
      .events(id)
      .find(
        (e) =>
          e.type === "question" &&
          e.payload.request_id === requestId &&
          (questionSeq === undefined || e.seq === questionSeq),
      );
    if (question?.type !== "question" || question.seq <= this.store.agentRevision(id))
      return err(conflict());
    const imageError = answerImageError(question.payload, answers);
    if (imageError) return err(imageError);
    const secret = new Set(question.payload.secret ?? []);
    const forRecord = recordAnswers(answers, secret);
    const caller = callerInputAcceptance(callerCancelled);
    const check = () => {
      const cancelled = caller?.check?.();
      if (cancelled) return cancelled;
      if (!this.store.isUnanswered(id, question.seq)) return conflict();
      if (questionSeq !== undefined) {
        const pending = this.store.pendingAnswers(id, questionSeq);
        if (
          !pending ||
          (secret.size > 0 && pending.revision !== draftRevision) ||
          !sameAnswers(pending.answers, publicAnswers(answers, question.payload.secret))
        )
          return savedAnswersConflict;
      }
      return null;
    };
    const refused = check();
    if (refused) return err(refused);
    const loaded = answerImagesByIndex(answers, secret, (imageId) =>
      this.options.images.read(id, imageId),
    );
    if (loaded.isErr()) return err(loaded.error);
    const imagesByIndex = loaded.value;
    const formatted = formatAnswer(question.payload, answers);
    const execution = this.executions.get(id);
    const waiting =
      execution?.question?.request.requestId === requestId ? execution.question : undefined;
    const acceptance: InputAcceptance = {
      ...caller,
      check,
      events: [
        {
          type: "answer" as const,
          payload: { request_id: requestId, answers: forRecord, as_message: !waiting },
        },
      ],
      before: () => this.store.finishAnswers(id, question.seq),
    };
    if (waiting) {
      if (this.closing) return err(conflict());
      const [record] = this.record(
        id,
        acceptance.events,
        () => {
          const refused = check();
          if (refused) throw new InputRefused(refused);
          acceptance.before?.();
        },
        undefined,
        () => {
          const cancelled = caller?.checkBeforeCommit?.();
          if (cancelled) throw new InputRefused(cancelled);
        },
      );
      delete execution?.question;
      const images = Object.fromEntries(
        waiting.request.questions.flatMap((item, index) => {
          const loaded = imagesByIndex[String(index)] ?? [];
          if (!loaded.length) return [];
          const key = waiting.request.answerKey === "index" ? String(index) : item.question;
          return [
            [key, loaded.map(({ mediaType, data }): AskDeveloperImage => ({ mediaType, data }))],
          ];
        }),
      );
      waiting.resolve(
        Object.fromEntries(
          waiting.request.questions.map((question, index) => [
            waiting.request.answerKey === "index" ? String(index) : question.question,
            formatted[index],
          ]),
        ),
        images,
      );
      return ok({ result: "answered", seq: record?.seq });
    }
    const orderedImages = orderedAnswerImages(question.payload, answers, secret);
    const sent = await sendUnlocked.call(
      this,
      id,
      {
        text: formatAnswerMessage(question.payload, answers),
        images: orderedImages,
        origin: "answer_text",
        deliveryContext: { answerDerived: true },
      },
      acceptance,
    );
    if (sent.isErr()) return err(sent.error);
    return ok({
      result: sent.value.result,
      ...(sent.value.result === "delivered" ? { seq: sent.value.seq } : {}),
    });
  };
  const result = await this.serial(id, submitAnswer, callerCancelled);
  return result.mapErr((error) => (error === savedAnswersConflict ? answersChanged : error));
}

export async function cancelQuestion(
  this: ConversationRuntime,
  id: string,
  callerCancelled?: () => boolean,
): Promise<Result<{ runState: RunState }, OperationError>> {
  return this.serial(
    id,
    async () => {
      const execution = this.executions.get(id);
      const target = cancelQuestionTarget(execution, this.store.events(id));
      if (!execution || !target) return err(noQuestionToCancel);
      this.record(id, [], () => {
        this.store.finishAnswers(id, target.questionSeq);
      });
      this.partsChanged(id, ["answers"]);
      await this.interrupt(id, "question_cancel");
      return ok({ runState: this.store.get(id)?.runState ?? "stopped" });
    },
    callerCancelled,
    { allowedDuringUpdate: true },
  );
}
