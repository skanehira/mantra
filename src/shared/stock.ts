import { z } from "zod";
import { runStateSchema } from "./events";
import { agentRevisionSchema } from "./agent";

export const unresolvedStockSendMessage =
  "ストックの送信結果を確かめられませんでした。一覧を読み直してください。";
export const expiredStockSendMessage =
  "ストックの送信結果の保存期限が切れました。一覧を読み直してください。";

export const stockSendSchema = z.strictObject({
  kinds: z.enum(["all", "questions", "instructions"]),
  stockIds: z.array(z.string().min(1)).optional(),
  clientRequestId: z.string().min(1).max(128).optional(),
  expectedAgentRevision: agentRevisionSchema.optional(),
});
export type StockSendInput = z.infer<typeof stockSendSchema>;
export const stockImageIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const stockImagesSchema = z.array(stockImageIdSchema).max(20);
export type StockImages = z.infer<typeof stockImagesSchema>;
export const missingStockImageMessage = (kind: "question" | "instruction") =>
  `画像が見つからないため、${kind === "question" ? "質問" : "指示"}を送れませんでした。画像を添付し直して、もう一度送ってください`;
export const stockSendResponseSchema = z.strictObject({
  instructions: z.strictObject({
    count: z.number().int().nonnegative(),
    delivery: z.enum(["delivered", "queued"]).nullable(),
  }),
  questions: z.array(
    z.discriminatedUnion("ok", [
      z.strictObject({ stockId: z.string(), ok: z.literal(true), threadId: z.string() }),
      z.strictObject({
        stockId: z.string(),
        ok: z.literal(false),
        error: z.strictObject({
          code: z.enum(["no_session", "fork_failed", "missing_image"]),
          message: z.string(),
        }),
      }),
    ]),
  ),
  failedInstructions: z
    .array(
      z.strictObject({
        stockId: z.string(),
        error: z.strictObject({
          code: z.literal("missing_image"),
          message: z.string(),
        }),
      }),
    )
    .optional(),
});
export type StockSendResponse = z.infer<typeof stockSendResponseSchema>;

const textWithin = (min: number, max: number) =>
  z.string().refine((text) => {
    const length = Array.from(text).length;
    return length >= min && length <= max;
  });
export const stockTextSchema = textWithin(0, 10_000);
export const requiredStockTextSchema = stockTextSchema.refine((text) => text.length > 0, {
  message: "本文は 1 文字以上にしてください",
});
const mode = z.enum(["char", "line", "block"]);
const base = { mode, text: textWithin(0, 20_000) };
const position = { line: z.number().int().positive(), col: z.number().int().nonnegative() };
const filePosition = z.strictObject(position);
const conversationPosition = z.strictObject({
  ...position,
  line: z.number().int().nonnegative(),
  seq: z.number().int().positive(),
});
const designPosition = filePosition.extend({
  row: z.strictObject({ side: z.enum(["old", "new"]), line: position.line }).optional(),
});
export type DesignQuotePosition = z.infer<typeof designPosition>;
const diffPosition = z.strictObject({ ...position, side: z.enum(["old", "new"]) });
export const quoteSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("conversation"),
    start: conversationPosition,
    end: conversationPosition,
  }),
  z.strictObject({
    ...base,
    kind: z.literal("file"),
    path: z.string(),
    start: filePosition,
    end: filePosition,
  }),
  z.strictObject({
    ...base,
    kind: z.literal("design_diff"),
    path: z.string(),
    start: designPosition,
    end: designPosition,
  }),
  z.strictObject({
    ...base,
    kind: z.literal("pr_diff"),
    path: z.string(),
    commit: z.string().regex(/^[a-fA-F0-9]{40}$/),
    start: diffPosition,
    end: diffPosition,
  }),
  z.strictObject({ ...base, kind: z.literal("terminal") }),
]);
export type Quote = z.infer<typeof quoteSchema>;
export const stockStateSchema = z.enum(["stocked", "sent", "cancelled"]);
export type StockState = z.infer<typeof stockStateSchema>;
export const addStockSchema = z
  .strictObject({
    kind: z.enum(["question", "instruction"]),
    text: stockTextSchema,
    quote: quoteSchema,
    images: stockImagesSchema.default([]),
  })
  .refine((input) => input.text.length > 0 || input.images.length > 0);
export type AddStockInput = z.input<typeof addStockSchema>;
export type AddStockParams = z.output<typeof addStockSchema>;
export const patchStockSchema = z.union([
  z
    .strictObject({ text: stockTextSchema, images: stockImagesSchema.optional() })
    .refine(
      (input) => input.text.length > 0 || (input.images !== undefined && input.images.length > 0),
    ),
  z.strictObject({ state: z.literal("stocked") }),
]);
export const threadProposalSequenceHeader = "X-Sukuna-Proposal-Seq";
export const finishThreadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("close") }),
  z.strictObject({ action: z.literal("propose") }),
  z.strictObject({
    action: z.literal("stock"),
    text: requiredStockTextSchema.refine((text) => text.trim().length > 0),
  }),
]);
export type FinishThreadInput = z.infer<typeof finishThreadSchema>;
export const stockThreadSchema = z.strictObject({
  id: z.string(),
  title: z.string().nullable(),
  runState: runStateSchema,
  closed: z.boolean(),
});
export const stockItemSchema = z.strictObject({
  id: z.string(),
  conversationId: z.string(),
  kind: z.enum(["question", "instruction"]),
  text: z.string(),
  images: stockImagesSchema,
  quote: quoteSchema,
  state: stockStateSchema,
  stale: z.boolean(),
  sentAt: z.number().int().nullable(),
  sentSeq: z.number().int().nullable(),
  thread: stockThreadSchema.nullable(),
  githubCommentUrl: z.string().nullable(),
});
export type StockItem = z.infer<typeof stockItemSchema>;
export const stockResponseSchema = z.strictObject({ items: z.array(stockItemSchema) });
export const stockItemResponseSchema = z.strictObject({ item: stockItemSchema });
export const threadSchema = z.strictObject({
  id: z.string(),
  title: z.string().nullable(),
  stockId: z.string(),
  quote: quoteSchema,
  runState: runStateSchema,
  closedAt: z.number().int().nullable(),
  lastActivityAt: z.number().int().nullable(),
  latestAnswer: z.string().nullable(),
  unread: z.boolean(),
});
export type Thread = z.infer<typeof threadSchema>;
export const threadsResponseSchema = z.strictObject({ threads: z.array(threadSchema) });
export const finishThreadResponseSchema = z.strictObject({
  thread: z.strictObject({ id: z.string(), closedAt: z.number().int() }),
});

export const finishThreadWithStockResponseSchema = finishThreadResponseSchema.extend({
  item: stockItemSchema,
});
