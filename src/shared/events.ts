import { z } from "zod";
import { legacyAgentSchema, legacyApiProviderSchema } from "./agent";
import { timelineInputCommentSchema } from "./progress/schema";
import { answerMessagePrefix } from "./recap/tool-questions";

export const turnAgentSchema = z.object({
  agent: legacyAgentSchema,
  apiProvider: legacyApiProviderSchema.nullable().optional(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
});
export type TurnAgent = z.infer<typeof turnAgentSchema>;

export const runStateSchema = z.enum([
  "idle",
  "working",
  "waiting_answer",
  "waiting_permission",
  "stopped",
  "failed",
  "usage_limited",
]);
export type RunState = z.infer<typeof runStateSchema>;
export const stopReasonSchema = z.enum([
  "user",
  "restarted",
  "api_error",
  "error",
  "credits_required",
  "usage_limit",
]);
export type StopReason = z.infer<typeof stopReasonSchema>;
export const originSchema = z.enum([
  "developer",
  "queued",
  "interrupt",
  "stock",
  "resume",
  "flow",
  "answer_text",
  "finish_proposal",
  "question_rewrite",
  "implementation",
  "delegation",
  "merge_conflict",
  "child_merged",
  "command_stopped",
  "pr_merge",
  "schedule",
]);
export type Origin = z.infer<typeof originSchema>;
export const questionsSchema = z.array(
  z.object({
    question: z.string(),
    header: z.string(),
    options: z.array(
      z.object({
        label: z.string(),
        description: z.string(),
        recommended: z.boolean().optional(),
        images: z.array(z.string()).optional(),
      }),
    ),
    multi_select: z.boolean(),
    images: z.array(z.string()).optional(),
  }),
);
export const answersSchema = z.record(
  z.string(),
  z.object({
    choices: z.array(z.string()),
    text: z.string().nullable(),
    images: z.array(z.string().min(1)).max(20).optional(),
  }),
);
export type Answers = z.infer<typeof answersSchema>;
export const hunkSchema = z.object({
  old_start: z.number(),
  old_lines: z.number(),
  new_start: z.number(),
  new_lines: z.number(),
  lines: z.array(z.string()),
});
export const diffSchema = z.object({
  tool_use_id: z.string(),
  path: z.string(),
  change: z.enum(["edit", "create", "update"]),
  hunks: z.array(hunkSchema),
  content: z.string().optional(),
  truncated: z.boolean(),
  parent_tool_use_id: z.string().optional(),
});
export const backgroundTaskCountedValues = [
  "alive",
  "unresponsive",
  "child",
  "ambient",
  "stopped",
] as const;
export type BackgroundTaskCounted = (typeof backgroundTaskCountedValues)[number];
export const retractBeforeSchema = z.object({
  run_state: runStateSchema,
  stop_reason: stopReasonSchema.nullable(),
  resets_at: z.number().nullable(),
});
const event = <T extends string, S extends z.ZodType>(type: T, payload: S) =>
  z.object({ type: z.literal(type), payload, sdkUuid: z.string().nullable().optional() });
export const tokenUsageSchema = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_creation_input_tokens: z.number(),
  cache_read_input_tokens: z.number(),
});
export const modelTokensSchema = tokenUsageSchema.extend({ model: z.string().nullable() });
export type ModelTokens = z.infer<typeof modelTokensSchema>;

export const eventSchema = z.discriminatedUnion("type", [
  event(
    "user_message",
    z.object({
      text: z.string(),
      images: z.array(z.object({ path: z.string(), media_type: z.string() })),
      origin: originSchema,
      timeline_comments: z.array(timelineInputCommentSchema).optional(),
      timeline_legacy_texts: z.array(z.string()).optional(),
      client_ids: z.array(z.string()).optional(),
      queued_ids: z.array(z.string()).optional(),
      handoff_text: z.string().optional(),
      question_ids: z.array(z.string()).optional(),
      client_receipts: z
        .array(
          z.discriminatedUnion("result", [
            z.object({
              client_id: z.string(),
              result: z.literal("queued"),
              queued_id: z.string(),
              received_at: z.number(),
            }),
            z.object({
              client_id: z.string(),
              result: z.literal("delivered"),
              received_at: z.number(),
            }),
          ]),
        )
        .optional(),
      imported: z.literal(true).optional(),
      schedule: z
        .object({
          task_id: z.string(),
          title: z.string(),
          occurrence_at: z.number(),
        })
        .optional(),
      retract: z
        .object({
          sdk_uuid: z.string(),
          resume_at: z.string().nullable(),
          turn_id: z.string().optional(),
          first: z.boolean(),
          before: retractBeforeSchema,
        })
        .optional(),
    }),
  ),
  event(
    "assistant_text",
    z.object({
      text: z.string(),
      parent_tool_use_id: z.string().nullable(),
      imported: z.literal(true).optional(),
    }),
  ),
  event(
    "tool_use",
    z.object({
      tool_use_id: z.string(),
      name: z.string(),
      input: z.unknown(),
      parent_tool_use_id: z.string().nullable(),
    }),
  ),
  event(
    "tool_result",
    z.object({
      tool_use_id: z.string(),
      is_error: z.boolean(),
      content: z.string().optional(),
      lines: z.number().int().nonnegative().optional(),
      question_answer: z.literal(true).optional(),
      truncated: z.boolean(),
      bytes: z.number(),
      images: z.array(z.object({ id: z.string(), media_type: z.string() })).optional(),
      omitted_images: z.number().int().positive().optional(),
      parent_tool_use_id: z.string().optional(),
    }),
  ),
  event("diff", diffSchema),
  event(
    "subagent_started",
    z.object({
      task_id: z.string(),
      run_id: z.string().nullable(),
      agent_tool_use_id: z.string().nullable(),
      tool_use_id: z.string().nullable(),
      background: z.boolean(),
      description: z.string(),
      subagent_type: z.string().nullable(),
      prompt: z.string().nullable(),
      prompt_truncated: z.boolean(),
    }),
  ),
  event(
    "subagent_ended",
    z.object({
      task_id: z.string(),
      run_id: z.string().nullable(),
      agent_tool_use_id: z.string().nullable(),
      status: z.enum(["completed", "failed", "stopped"]),
      summary: z.string(),
      truncated: z.boolean(),
      tokens: tokenUsageSchema
        .extend({
          agent: legacyAgentSchema,
          api_provider: legacyApiProviderSchema.nullable().optional(),
          model: z.string().nullable().optional(),
        })
        .nullish(),
      usage: z
        .object({
          total_tokens: z.number().optional(),
          tool_uses: z.number(),
          duration_ms: z.number(),
        })
        .nullable(),
    }),
  ),
  event(
    "question",
    z.object({
      request_id: z.string(),
      questions: questionsSchema,
      secret: z.array(z.number().int().nonnegative()).optional(),
      source: z.literal("ask_developer").optional(),
    }),
  ),
  event(
    "answer",
    z.object({
      request_id: z.string(),
      answers: answersSchema,
      as_message: z.boolean(),
      queued_id: z.string().optional(),
    }),
  ),
  event(
    "permission_request",
    z.object({
      request_id: z.string(),
      tool_name: z.string(),
      input: z.unknown(),
      title: z.string().optional(),
      reason: z.string().optional(),
      blocked_path: z.string().optional(),
    }),
  ),
  event(
    "permission_decision",
    z.object({
      request_id: z.string(),
      behavior: z.enum(["allow", "deny"]),
      message: z.string().optional(),
    }),
  ),
  event(
    "turn_end",
    z.object({
      subtype: z.string(),
      usage: tokenUsageSchema,
      usage_by_model: z.array(modelTokensSchema).optional(),
      duration_ms: z.number(),
      permission_denials: z.number(),
      terminal_reason: z.string().optional(),
      input_seq: z.number().int().positive().optional(),
      agent: turnAgentSchema.optional(),
    }),
  ),
  event(
    "stopped",
    z.object({
      reason: stopReasonSchema,
      detail: z.string().optional(),
      flow_trigger: z.literal("dependency_withdrawn").optional(),
      resets_at: z.number().optional(),
      previous_run_state: runStateSchema.optional(),
      background_tasks: z.number().int().positive().optional(),
      tasks_stopped: z.literal(true).optional(),
      question_cancelled: z.literal(true).optional(),
    }),
  ),
  event(
    "agent_changed",
    z.object({
      from: legacyAgentSchema,
      to: legacyAgentSchema,
      to_api_provider: legacyApiProviderSchema.nullable().optional(),
      to_model_override: z.string().nullable().optional(),
    }),
  ),
  event(
    "api_provider_changed",
    z.object({
      from: legacyApiProviderSchema,
      to: legacyApiProviderSchema,
      from_model_override: z.string().nullable().optional(),
      to_model_override: z.string().nullable().optional(),
    }),
  ),
  event("model_changed", z.object({ from: z.string().nullable(), to: z.string().nullable() })),
  event("session_restarted", z.object({ from_cwd: z.string(), to_cwd: z.string() })),
  event("resumed", z.object({ by: z.enum(["developer", "usage_limit", "flow"]) })),
  event("retracted", z.object({ seq: z.number().int().positive(), client_id: z.string() })),
  event("auto_closed", z.object({ issues: z.array(z.number().int().positive()) })),
  event(
    "background_tasks",
    z.object({
      tasks: z.array(
        z.object({
          task_id: z.string(),
          task_type: z.string(),
          subagent_type: z.string().nullable(),
          parent_task_id: z.string().nullable(),
          description: z.string(),
          counted: z.enum(backgroundTaskCountedValues),
          started_at: z.number().nullable(),
          last_activity_at: z.number().nullable(),
          tool_use_id: z.string().nullable().optional(),
        }),
      ),
    }),
  ),
  event(
    "background_command_ended",
    z.object({
      task_id: z.string(),
      status: z.enum(["completed", "failed", "stopped"]),
    }),
  ),
]);
export type ConversationEvent = z.infer<typeof eventSchema>;
export const assistantResponseEventTypes: readonly ConversationEvent["type"][] = [
  "assistant_text",
  "tool_use",
  "question",
  "permission_request",
];
export function startsAssistantResponse(type: ConversationEvent["type"]): boolean {
  return assistantResponseEventTypes.includes(type);
}
export function changesAgentSettings(type: ConversationEvent["type"]): boolean {
  return type === "agent_changed" || type === "api_provider_changed" || type === "model_changed";
}
export function endsPartialReply(event: ConversationEvent): boolean {
  return (
    event.type === "turn_end" ||
    changesAgentSettings(event.type) ||
    event.type === "session_restarted" ||
    event.type === "retracted" ||
    (event.type === "assistant_text" && event.payload.parent_tool_use_id === null)
  );
}
export type StoredEvent = ConversationEvent & {
  conversationId: string;
  seq: number;
  createdAt: number;
};

export function toolResultLines(content: string): string[] {
  return content.replaceAll("\r\n", "\n").split("\n");
}

export function toolResultLineCount(content: string): number {
  return toolResultLines(content).filter((line) => line.trim() !== "").length;
}

export function publicToolResultPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const { content, ...rest } = payload;
  const lines =
    typeof content === "string"
      ? toolResultLineCount(content)
      : typeof rest.lines === "number"
        ? rest.lines
        : 0;
  const questionAnswer =
    typeof content === "string" && content.startsWith(answerMessagePrefix) ? true : undefined;
  return { ...rest, lines, ...(questionAnswer ? { question_answer: true } : {}) };
}

export function publicEvent<T extends ConversationEvent>(event: T): T {
  if (event.type !== "tool_result") return event;
  return { ...event, payload: publicToolResultPayload(event.payload) } as T;
}
