import { z } from "zod";
import { runStateSchema, stopReasonSchema, eventSchema } from "./events";
import { usageWindowsResponseSchema } from "./status-line";
import { notificationItemSchema } from "./inbox/notification";

export const outputDecodeSchema = z.object({
  tokens: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
  streaming: z.boolean(),
});
export type OutputDecode = z.infer<typeof outputDecodeSchema>;

export const topicSchema = z.string().regex(/^(?:inbox|app|improvements|conversation:[^:]+)$/);
export const clientMessageSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("subscribe"),
    topic: topicSchema,
    after: z.number().int().nonnegative().optional(),
    ack: z.literal(true).optional(),
  }),
  z.object({ op: z.literal("unsubscribe"), topic: topicSchema }),
  z.object({ op: z.literal("shown"), topics: z.array(topicSchema) }),
  z.object({ op: z.literal("visibility"), visible: z.boolean() }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export const conversationEventSchema = z.intersection(
  eventSchema,
  z.object({
    conversation_id: z.string(),
    seq: z.number().int().positive(),
    created_at: z.number(),
    sdk_uuid: z.string().nullable(),
  }),
);
export const serverMessageSchema = z
  .object({ topic: topicSchema, seq: z.number().int().nonnegative() })
  .and(
    z.discriminatedUnion("type", [
      z.object({
        type: z.literal("event"),
        payload: conversationEventSchema,
      }),
      z.object({ type: z.literal("delta"), payload: z.object({ text: z.string() }) }),
      z.object({
        type: z.literal("output_tokens"),
        payload: z.object({
          tokens: z.number().int().nonnegative(),
          decode: outputDecodeSchema.nullable(),
        }),
      }),
      z.object({
        type: z.literal("state"),
        payload: z.object({
          run_state: runStateSchema,
          stop_reason: stopReasonSchema.nullable(),
          resets_at: z.number().nullable(),
        }),
      }),
      z.object({
        type: z.literal("changed"),
        payload: z.object({
          parts: z
            .array(
              z.enum([
                "queue",
                "answers",
                "draft",
                "stock",
                "threads",
                "timeline",
                "background_tasks",
                "background_wait",
                "status_line",
                "title",
                "stage",
                "pull_requests",
                "merge",
                "workspace",
              ]),
            )
            .optional(),
          conversation_ids: z.array(z.string()).optional(),
          project_ids: z.array(z.string()).optional(),
          improvement_ids: z.array(z.string()).optional(),
          membership_changed: z.boolean().optional(),
        }),
      }),
      z.object({
        type: z.literal("resync"),
        payload: z.object({ last_seq: z.number().int().nonnegative() }),
      }),
      z.object({ type: z.literal("notification"), payload: notificationItemSchema }),
      z.object({
        type: z.literal("notification_dismissed"),
        payload: z.object({ ids: z.array(z.string()) }),
      }),
      z.object({ type: z.literal("subscribed"), topic: z.literal("inbox"), payload: z.object({}) }),
      z.object({ type: z.literal("ping"), payload: z.object({}) }),
      z.object({ type: z.literal("runner"), payload: z.object({ connected: z.boolean() }) }),
      z.object({ type: z.literal("settings_changed"), payload: z.record(z.string(), z.unknown()) }),
      z.object({ type: z.literal("schedule_changed"), payload: z.object({}) }),
      z.object({ type: z.literal("usage_windows"), payload: usageWindowsResponseSchema }),
    ]),
  );
export type ServerMessage = z.infer<typeof serverMessageSchema>;
