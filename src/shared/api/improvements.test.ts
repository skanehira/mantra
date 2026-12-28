import { expect, it } from "vite-plus/test";
import {
  applyImprovementsSchema,
  improvementQuoteSchema,
  improvementsProgressSchema,
  retryRoundRequestSchema,
  validatedCommentInput,
} from "./improvements";

it("反映の要求は、改善案と差分のハッシュの配列を受け付け、空の配列と形の違う項目を断る", () => {
  expect(
    applyImprovementsSchema.safeParse({
      improvements: [{ improvementId: "i0", diffHash: "h" }],
      retryRunId: "r",
    }).success,
  ).toBe(true);
  expect(applyImprovementsSchema.safeParse({ improvements: [] }).success).toBe(false);
  expect(
    applyImprovementsSchema.safeParse({
      improvements: [{ id: "i", diffHash: "h" }],
    }).success,
  ).toBe(false);
  expect(
    applyImprovementsSchema.safeParse({
      improvements: [{ improvementId: "i", diffHash: "" }],
    }).success,
  ).toBe(false);
});

it("やり直しの回の要求は空か {} だけを受け付け、知らない項目を断る", () => {
  expect(retryRoundRequestSchema.safeParse({}).success).toBe(true);
  expect(retryRoundRequestSchema.safeParse({ extra: true }).success).toBe(false);
  expect(retryRoundRequestSchema.safeParse([]).success).toBe(false);
});

it("進捗の応答は、回の手順と回のできごとと改善案の動きの形を受け付ける", () => {
  const progress = {
    round: {
      kind: "daily",
      startedAt: 1796950000000,
      finishedAt: null,
      running: true,
      error: null,
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 3, total: 8 },
      ],
      events: [
        {
          id: "01JF",
          kind: "proposal_created",
          at: 1796950600000,
          improvementId: "01JE",
          title: "題",
          lessons: 2,
        },
        {
          id: "01JG",
          kind: "picked",
          at: 1796950300000,
          conversationId: "c1",
          title: null,
          candidates: 2,
        },
        {
          id: "01JH",
          kind: "pick_failed",
          at: 1796950200000,
          conversationId: "c2",
          title: "予約 API の壁打ち",
          reason: "会話 1 本の抽出が 15 分以内に終わりませんでした。",
        },
      ],
    },
    proposalEvents: [
      {
        id: "01JF",
        at: 1796951000000,
        improvement: {
          id: "01JE",
          title: "題",
          source: "lessons",
          target: "harness",
          project: null,
          repository: "mantra",
          state: "open",
        },
        event: { kind: "created", lessons: 2 },
      },
      {
        id: "01JG",
        at: 1796950900000,
        improvement: {
          id: "01JE",
          title: "題",
          source: "lessons",
          target: "harness",
          project: null,
          repository: "mantra",
          state: "open",
        },
        event: { kind: "apply_failed", failures: [] },
      },
    ],
    proposalEventsMore: false,
  };
  expect(improvementsProgressSchema.safeParse(progress).success).toBe(true);
  expect(
    improvementsProgressSchema.safeParse({
      ...progress,
      round: { ...progress.round, kind: "retry" },
    }).success,
  ).toBe(true);
  expect(
    improvementsProgressSchema.safeParse({
      ...progress,
      round: { ...progress.round, steps: [{ step: "pick", state: "broken", done: 0, total: 0 }] },
    }).success,
  ).toBe(false);
});

it("コメントの引用は diff・file と background の形を受け付け、上限ちょうどは通し、1 行・1 文字超えると断る", () => {
  const diff = {
    source: "diff",
    path: "a.md",
    start: 58,
    end: 59,
    lines: ["古い", ""],
  };
  expect(improvementQuoteSchema.safeParse(diff).success).toBe(true);
  expect(
    improvementQuoteSchema.safeParse({
      source: "file",
      path: "a.md",
      start: 10,
      end: 5,
      lines: ["一行"],
    }).success,
  ).toBe(true);
  expect(
    improvementQuoteSchema.safeParse({ source: "background", lines: ["変更の背景"] }).success,
  ).toBe(true);
  const twoHundred = Array.from({ length: 200 }, () => "あ");
  expect(improvementQuoteSchema.safeParse({ ...diff, lines: twoHundred }).success).toBe(true);
  expect(improvementQuoteSchema.safeParse({ ...diff, lines: [...twoHundred, "い"] }).success).toBe(
    false,
  );
  const twentyThousand = Array.from({ length: 20000 }, () => "あ");
  expect(
    improvementQuoteSchema.safeParse({ ...diff, lines: [twentyThousand.join("")] }).success,
  ).toBe(true);
  expect(
    improvementQuoteSchema.safeParse({ ...diff, lines: [`${twentyThousand.join("")}あ`] }).success,
  ).toBe(false);
  expect(improvementQuoteSchema.safeParse({ ...diff, lines: [] }).success).toBe(false);
  expect(improvementQuoteSchema.safeParse({ ...diff, path: "" }).success).toBe(false);
  expect(improvementQuoteSchema.safeParse({ ...diff, start: 0 }).success).toBe(false);
  expect(improvementQuoteSchema.safeParse({ ...diff, end: 1.5 }).success).toBe(false);
  expect(improvementQuoteSchema.safeParse({ ...diff, source: "other" }).success).toBe(false);
  expect(
    improvementQuoteSchema.safeParse({ source: "background", path: "a.md", lines: ["a"] }).success,
  ).toBe(false);
  expect(improvementQuoteSchema.safeParse({ source: "background", lines: [1] }).success).toBe(
    false,
  );
  expect(improvementQuoteSchema.safeParse({ source: "diff", lines: ["a"] }).success).toBe(false);
});

it("コメントの入力は引用を省略でき、上限を超える引用と形の合わない引用を 400 用の文で断る", () => {
  expect(validatedCommentInput({ body: "本文" })).toEqual({
    value: { body: "本文", quote: null },
  });
  expect(validatedCommentInput({ body: "本文", quote: null })).toEqual({
    value: { body: "本文", quote: null },
  });
  const quote = { source: "background", lines: ["背景"] };
  expect(validatedCommentInput({ body: "本文", quote })).toEqual({
    value: { body: "本文", quote },
  });
  expect(
    validatedCommentInput({ body: "本文", quote: { source: "background", lines: [] } }),
  ).toEqual({ error: "引用の形を確認してください。" });
  expect(
    validatedCommentInput({
      body: "本文",
      quote: { source: "background", lines: Array.from({ length: 201 }, () => "あ") },
    }),
  ).toEqual({ error: "引用は 200 行、20,000 文字までにしてください" });
  expect(
    validatedCommentInput({
      body: "本文",
      quote: { source: "background", lines: ["あ".repeat(20001)] },
    }),
  ).toEqual({ error: "引用は 200 行、20,000 文字までにしてください" });
  expect(validatedCommentInput({ body: "" })).toEqual({ error: "コメントを書いてください。" });
  expect(validatedCommentInput({ body: "本文", extra: true })).toEqual({
    error: "コメントを書いてください。",
  });
});
