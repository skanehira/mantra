import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Answers, ConversationEvent } from "../../../../shared/events";
import { toolResultEvents } from "../domain/event-mapping";
import type { LoadedImage } from "../../../../shared/images/ports";
import {
  answerImageError,
  answerImagesByIndex,
  cancelQuestionTarget,
  orderedAnswerImages,
  recordAnswers,
} from "./answers";

type QuestionPayload = Extract<ConversationEvent, { type: "question" }>["payload"];
const question = (source?: "ask_developer", secret?: number[], count = 2): QuestionPayload => ({
  request_id: "req",
  questions: Array.from({ length: count }, (_, index) => ({
    question: `Q${index + 1}`,
    header: "",
    options: [],
    multi_select: false,
  })),
  ...(source ? { source } : {}),
  ...(secret ? { secret } : {}),
});
const image = (mediaType: string, data: string): LoadedImage => ({
  path: `images/c/${data}`,
  mediaType,
  data: Buffer.from(data),
});

describe("回答の画像の検査と並び", () => {
  it("質問の出どころが ask_developer でない回答に画像があれば invalid_input の誤りを返す", () => {
    const answers = { "0": { choices: [], text: null, images: ["img"] } };
    expect({
      native: answerImageError(question(), answers),
      nativeWithoutImages: answerImageError(question(), {
        "0": { choices: ["A"], text: "文" },
      }),
      askDeveloper: answerImageError(question("ask_developer"), answers),
    }).toEqual({
      native: { code: "invalid_input", message: "この質問には画像を添えられません" },
      nativeWithoutImages: null,
      askDeveloper: null,
    });
  });

  it("回答の記録では秘密の回答を伏せて画像を持たせず、ほかの回答の画像と空でない並びだけを残す", () => {
    const answers: Answers = {
      "0": { choices: ["A"], text: "文", images: ["img-a", "img-b"] },
      "1": { choices: [], text: "秘密", images: ["secret"] },
      "2": { choices: ["B"], text: null, images: [] },
    };
    expect(recordAnswers(answers, new Set([1]))).toEqual({
      "0": { choices: ["A"], text: "文", images: ["img-a", "img-b"] },
      "1": { choices: [], text: "(秘密の回答)" },
      "2": { choices: ["B"], text: null },
    });
  });

  it("回答の画像は質問の位置ごとに読み、秘密の回答の画像は読まず、見つからなければ誤りを返す", () => {
    const answers: Answers = {
      "0": { choices: [], text: null, images: ["a", "b"] },
      "1": { choices: [], text: "秘密", images: ["secret"] },
      "2": { choices: [], text: "文" },
    };
    const read = (id: string) =>
      id === "missing"
        ? err({
            code: "invalid_input" as const,
            message: "画像が見つかりません。貼り直してください",
          })
        : id === "secret"
          ? err({ code: "internal" as const, message: "秘密の画像を読んだ" })
          : ok(image(id === "a" ? "image/png" : "image/jpeg", id));
    const loaded = answerImagesByIndex(answers, new Set([1]), read);
    expect(loaded._unsafeUnwrap()).toEqual({
      "0": [image("image/png", "a"), image("image/jpeg", "b")],
    });
    expect(
      answerImagesByIndex(
        { "0": { choices: [], text: null, images: ["missing"] } },
        new Set(),
        read,
      )._unsafeUnwrapErr(),
    ).toEqual({ code: "invalid_input", message: "画像が見つかりません。貼り直してください" });
  });

  it("待ちが消えた質問へ送る画像は質問の順と添えた順に並べ、秘密の回答の画像は含めない", () => {
    const answers: Answers = {
      "0": { choices: [], text: null, images: ["a", "b"] },
      "1": { choices: [], text: null, images: ["c"] },
      "2": { choices: [], text: null, images: ["secret"] },
    };
    expect(orderedAnswerImages(question("ask_developer", [2], 3), answers, new Set([2]))).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("ask_developer の結果の画像は保存せず、保存できなかった件数にも数えない", async () => {
    const save = vi.fn(async () => ({ id: "saved", mediaType: "image/png" }));
    const output = {
      kind: "tool_result" as const,
      uuid: "u",
      toolUseId: "ask",
      isError: false,
      content: "開発者の回答:\nQ: Q1\nA: (画像 1 枚)",
      images: [{ mediaType: "image/png", data: Buffer.from("x") }],
      omittedImages: 1,
      diff: null,
      parentToolUseId: null,
    };
    const [event] = await toolResultEvents(output, save, { skipImages: true });
    expect({
      payload: event?.type === "tool_result" ? event.payload : null,
      save: save.mock.calls,
    }).toEqual({
      payload: {
        tool_use_id: "ask",
        is_error: false,
        content: "開発者の回答:\nQ: Q1\nA: (画像 1 枚)",
        bytes: expect.any(Number),
        truncated: false,
      },
      save: [],
    });
  });
});

describe("質問のキャンセル", () => {
  const questionEvent = (seq: number, requestId: string): ConversationEvent & { seq: number } =>
    ({
      type: "question",
      payload: {
        request_id: requestId,
        questions: [{ question: "Q", header: "", options: [], multi_select: false }],
      },
      seq,
    }) as ConversationEvent & { seq: number };
  const otherEvent = (seq: number): ConversationEvent & { seq: number } =>
    ({
      type: "assistant_text",
      payload: { text: "文", parent_tool_use_id: null },
      seq,
    }) as ConversationEvent & { seq: number };

  it("待っている質問の要求に対応する最後の question の記録を返し、見つからなければ null を返す", () => {
    const execution = (requestId: string) => ({
      question: { request: { requestId, questions: [], answerKey: "index" as const } },
    });
    const events = [
      otherEvent(1),
      questionEvent(2, "old"),
      questionEvent(3, "req"),
      otherEvent(4),
      questionEvent(5, "req"),
    ];
    expect({
      matched: cancelQuestionTarget(execution("req"), events),
      oldOnly: cancelQuestionTarget(execution("old"), events),
      missing: cancelQuestionTarget(execution("missing"), events),
      noExecution: cancelQuestionTarget(undefined, events),
      noQuestion: cancelQuestionTarget({}, events),
    }).toEqual({
      matched: { requestId: "req", questionSeq: 5 },
      oldOnly: { requestId: "old", questionSeq: 2 },
      missing: null,
      noExecution: null,
      noQuestion: null,
    });
  });
});
