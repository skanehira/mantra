import { expect, it } from "vite-plus/test";
import {
  applyImprovementsSchema,
  improvementsProgressSchema,
  retryRoundRequestSchema,
} from "./improvements";

it("反映の要求は、変更の単位と改善案の commit の配列を受け付け、空の配列と形の違う項目を断る", () => {
  expect(
    applyImprovementsSchema.safeParse({
      items: [{ itemId: "i0", headCommit: "c" }],
      retryRunId: "r",
    }).success,
  ).toBe(true);
  expect(applyImprovementsSchema.safeParse({ items: [] }).success).toBe(false);
  expect(applyImprovementsSchema.safeParse({ items: [{ id: "i", headCommit: "c" }] }).success).toBe(
    false,
  );
  expect(
    applyImprovementsSchema.safeParse({ items: [{ itemId: "i", headCommit: "" }] }).success,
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
