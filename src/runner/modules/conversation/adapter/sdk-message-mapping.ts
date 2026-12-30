import { z } from "zod";
import { isCloudApiProvider, type ApiProvider } from "../../../../shared/agent";
import type { AgentOutput, DiffOutput, TokenUsage } from "../../../../shared/agent-port";

export type TurnUsageTracker = {
  cloud: boolean;
  reply?: MainReply;
  messages: Map<string, { model: string | null; usage: TokenUsage | null; fromDelta?: boolean }>;
};
export function createTurnUsageTracker(provider?: ApiProvider | null): TurnUsageTracker {
  return {
    cloud: isCloudApiProvider(provider),
    messages: new Map(),
  };
}
const emptyTokens = (): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
});
const addTokens = (target: TokenUsage, source: TokenUsage) => {
  target.inputTokens += source.inputTokens;
  target.outputTokens += source.outputTokens;
  target.cacheCreationInputTokens += source.cacheCreationInputTokens;
  target.cacheReadInputTokens += source.cacheReadInputTokens;
};
const sameTokens = (a: TokenUsage, b: TokenUsage) =>
  a.inputTokens === b.inputTokens &&
  a.outputTokens === b.outputTokens &&
  a.cacheCreationInputTokens === b.cacheCreationInputTokens &&
  a.cacheReadInputTokens === b.cacheReadInputTokens;
function summarizeTurn(
  tracker: TurnUsageTracker,
  total: TokenUsage,
): { model: string | null; usageByModel: (TokenUsage & { model: string | null })[] | undefined } {
  const entries = [...tracker.messages.values()].filter(
    (entry): entry is { model: string | null; usage: TokenUsage } => entry.usage !== null,
  );
  if (entries.length === 0) return { model: null, usageByModel: undefined };
  const sum = emptyTokens();
  for (const entry of entries) addTokens(sum, entry.usage);
  if (!sameTokens(sum, total)) return { model: null, usageByModel: undefined };
  const models = new Set(entries.map((entry) => entry.model));
  const model = models.size === 1 ? [...models][0]! : null;
  const grouped = new Map<string | null, TokenUsage>();
  for (const entry of entries) {
    const bucket = grouped.get(entry.model) ?? emptyTokens();
    addTokens(bucket, entry.usage);
    grouped.set(entry.model, bucket);
  }
  return {
    model,
    usageByModel: [...grouped].map(([entryModel, usage]) => ({ model: entryModel, ...usage })),
  };
}

const blockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
  content: z.unknown().optional(),
});
const resultBlockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  source: z
    .looseObject({
      type: z.string(),
      media_type: z.string().optional(),
      data: z.string().optional(),
    })
    .optional(),
});
const imageMediaTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
function resultContent(
  content: unknown,
): Pick<Extract<AgentOutput, { kind: "tool_result" }>, "content" | "images" | "omittedImages"> {
  if (typeof content === "string") return { content, images: [], omittedImages: 0 };
  const blocks = z.array(resultBlockSchema).safeParse(content);
  if (!blocks.success || !blocks.data.some((block) => block.type === "image"))
    return { content: JSON.stringify(content ?? ""), images: [], omittedImages: 0 };
  const images: { mediaType: string; data: Buffer }[] = [];
  let omittedImages = 0;
  for (const { type, source } of blocks.data) {
    if (type !== "image") continue;
    if (
      source?.type === "base64" &&
      source.data !== undefined &&
      imageMediaTypes.includes(source.media_type ?? "")
    )
      images.push({ mediaType: source.media_type!, data: Buffer.from(source.data, "base64") });
    else omittedImages++;
  }
  return {
    content: blocks.data
      .flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
      .join("\n"),
    images,
    omittedImages,
  };
}
const patchSchema = z.object({
  oldStart: z.number(),
  oldLines: z.number(),
  newStart: z.number(),
  newLines: z.number(),
  lines: z.array(z.string()),
});
const diffResultSchema = z
  .looseObject({
    type: z.enum(["edit", "create", "update"]).optional(),
    filePath: z.string().optional(),
    file_path: z.string().optional(),
    content: z.string().optional(),
    structuredPatch: z.array(patchSchema).optional(),
  })
  .refine((result) => Boolean(result.filePath || result.file_path));
const initPluginsSchema = z.looseObject({
  plugins: z
    .array(z.looseObject({ name: z.string(), path: z.string(), version: z.string().optional() }))
    .catch([]),
  plugin_errors: z
    .array(z.looseObject({ message: z.string(), path: z.string().optional() }))
    .catch([]),
});
export const sdkResultDetails = z.object({
  is_error: z.boolean().optional().catch(undefined),
  errors: z.array(z.string()).optional().catch(undefined),
  result: z.string().optional().catch(undefined),
  api_error_status: z.number().nullish().catch(undefined),
});
const assistantUsageSchema = z.looseObject({
  input_tokens: z.number().nullable().optional(),
  output_tokens: z.number().nullable().optional(),
  cache_creation_input_tokens: z.number().nullable().optional(),
  cache_read_input_tokens: z.number().nullable().optional(),
});
const contextToken = z.number().optional().catch(undefined);
const contextUsageSchema = z
  .object({
    input_tokens: contextToken,
    cache_creation_input_tokens: contextToken,
    cache_read_input_tokens: contextToken,
  })
  .optional()
  .catch(undefined);
const streamUsage = assistantUsageSchema
  .extend({ input_tokens: z.number().nullish().catch(undefined) })
  .optional()
  .catch(undefined);
function tokenUsage(usage?: z.infer<typeof assistantUsageSchema>): TokenUsage {
  return {
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    cacheCreationInputTokens: usage?.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage?.cache_read_input_tokens ?? 0,
  };
}

const frameSchema = z.object({
  type: z.string(),
  parent_tool_use_id: z.string().nullish(),
});
const identifier = z
  .string()
  .refine((id) => id.trim().length > 0)
  .optional()
  .catch(undefined);
const replySchema = z.object({
  id: identifier,
  model: identifier,
  usage: z.unknown().optional(),
  stop_reason: identifier,
});
const assistantSchema = z.object({
  uuid: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  is_api_error_message: z.boolean().optional().catch(undefined),
  message: replySchema
    .extend({
      content: z.array(blockSchema.optional().catch(undefined)).catch([]),
    })
    .optional()
    .catch(undefined),
});
const streamSchema = z.object({
  event: z
    .looseObject({
      type: z.string(),
      delta: z
        .looseObject({
          type: z.string().optional(),
          text: z.string().optional(),
          thinking: z.string().optional(),
          partial_json: z.string().optional(),
        })
        .optional()
        .catch(undefined),
      usage: z.unknown().optional(),
      message: replySchema.optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});
const messageSchema = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  uuid: z.string().optional(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  fast_mode_state: z.string().optional(),
  command_uuid: z.string().optional(),
  local_command: identifier,
  state: z.string().optional(),
  message: z.object({ content: z.array(blockSchema) }).optional(),
  tool_use_result: z.unknown().optional(),
  usage: z
    .union([
      z.object({
        input_tokens: z.number(),
        output_tokens: z.number(),
        cache_creation_input_tokens: z.number().optional(),
        cache_read_input_tokens: z.number().optional(),
      }),
      z.object({ total_tokens: z.number(), tool_uses: z.number(), duration_ms: z.number() }),
    ])
    .optional(),
  total_cost_usd: z.number().optional(),
  duration_ms: z.number().optional(),
  duration_api_ms: z.number().optional(),
  modelUsage: z
    .record(z.string(), z.object({ contextWindow: z.number().optional() }).catch({}))
    .optional(),
  permission_denials: z.array(z.unknown()).optional(),
  terminal_reason: z.string().nullable().optional(),
  rate_limit_info: z
    .looseObject({
      status: z.enum(["allowed", "allowed_warning", "rejected"]),
      resetsAt: z.number().nullable().optional(),
      overageStatus: z.string().nullable().optional(),
      errorCode: z.string().nullable().optional(),
      rateLimitType: z.string().nullable().optional(),
      utilization: z.number().nullable().optional(),
    })
    .optional(),
  task_id: z.string().optional(),
  run_id: z.string().optional(),
  tool_use_id: z.string().optional(),
  task_type: z.string().optional(),
  is_backgrounded: z.boolean().optional(),
  description: z.string().optional(),
  subagent_type: z.string().optional(),
  prompt: z.string().optional(),
  status: z.enum(["completed", "failed", "stopped"]).optional(),
  summary: z.string().optional(),
  parent_task_id: z.string().optional(),
  tasks: z
    .array(
      z.object({
        task_id: z.string(),
        task_type: z.string().optional(),
        subagent_type: z.string().optional(),
        parent_task_id: z.string().optional(),
        description: z.string().optional(),
        ambient: z.boolean().optional(),
      }),
    )
    .optional(),
});

type ReplyMessage = z.infer<typeof replySchema>;
type SdkUsage = z.infer<typeof contextUsageSchema>;
type MainReply = {
  streaming: boolean;
  id?: string;
  model?: string;
  defaultTokens?: number;
  cache?: SdkUsage;
  finalInput?: number;
  delta?: SdkUsage;
};

function cacheCounts(primary: SdkUsage, fallback: SdkUsage) {
  return {
    cache_creation_input_tokens:
      primary?.cache_creation_input_tokens ?? fallback?.cache_creation_input_tokens,
    cache_read_input_tokens: primary?.cache_read_input_tokens ?? fallback?.cache_read_input_tokens,
  };
}

function trackReply(
  tracker: TurnUsageTracker,
  msg: ReplyMessage | undefined,
  source: "message_start" | "assistant",
) {
  const id = msg?.id;
  const model = msg?.model;
  const streaming = source === "message_start";
  const reply: MainReply =
    !streaming && id && tracker.reply?.id === id ? tracker.reply : { streaming, id, model };
  tracker.reply = reply;
  if (id && msg) {
    const entry = tracker.messages.get(id) ?? { model: null, usage: null };
    entry.model ??= model ?? null;
    if (!streaming && !entry.fromDelta) {
      const usage = assistantUsageSchema.safeParse(msg.usage).data;
      if (usage) entry.usage = tokenUsage(usage);
    }
    tracker.messages.set(id, entry);
  }
  if (reply.model && model && reply.model !== model) {
    tracker.reply = { streaming: false };
    return tracker.reply;
  }
  reply.model ??= model;
  const usage = contextUsageSchema.parse(msg?.usage);
  if (!usage) return reply;
  if (!tracker.cloud) {
    if (!streaming && usage.input_tokens !== undefined)
      reply.defaultTokens =
        usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
    return reply;
  }
  const keepCache = reply.finalInput !== undefined || (reply.delta && !msg?.stop_reason);
  reply.cache = keepCache ? cacheCounts(reply.cache, usage) : cacheCounts(usage, reply.cache);
  if (!streaming && msg?.stop_reason) reply.finalInput ??= usage.input_tokens;
  return reply;
}

function cloudContextOutput(reply?: MainReply): AgentOutput[] {
  if (!reply?.id || !reply.model) return [];
  const input = reply.delta?.input_tokens ?? reply.finalInput;
  if (input === undefined) return [];
  const cache = cacheCounts(reply.delta, reply.cache);
  const created = cache.cache_creation_input_tokens ?? 0;
  const read = cache.cache_read_input_tokens ?? 0;
  if (![input, created, read].every((n) => Number.isInteger(n) && n >= 0)) return [];
  return [{ kind: "context_usage", model: reply.model, tokens: input + created + read }];
}

function streamOutputs(
  event: z.infer<typeof streamSchema>["event"],
  parentToolUseId: string | null,
  tracker?: TurnUsageTracker,
): AgentOutput[] {
  if (event?.type === "message_start") {
    const messageId = event.message?.id ?? null;
    const model = event.message?.model ?? null;
    if (tracker) trackReply(tracker, event.message, "message_start");
    return [
      {
        kind: "message_start",
        parentToolUseId,
        ...(messageId === null ? {} : { messageId }),
        ...(model === null && !tracker ? {} : { model }),
      },
    ];
  }
  if (event?.type === "message_delta") {
    const reply = tracker?.reply;
    if (tracker?.cloud && reply?.streaming) {
      const usage = contextUsageSchema.parse(event.usage);
      reply.delta = { input_tokens: usage?.input_tokens, ...cacheCounts(usage, reply.delta) };
    }
    const rawUsage = streamUsage.parse(event.usage);
    if (!rawUsage) return [];
    const usage = tokenUsage(rawUsage);
    const entry = reply?.streaming && reply.id ? tracker?.messages.get(reply.id) : undefined;
    if (entry) {
      entry.usage = usage;
      entry.fromDelta = true;
    }
    return [
      {
        kind: "message_usage",
        outputTokens: usage.outputTokens,
        parentToolUseId,
        usage,
      },
    ];
  }
  if (event?.type !== "content_block_delta") return [];
  const { delta } = event;
  if (delta?.type === "text_delta")
    return [{ kind: "text_delta", text: delta.text ?? "", parentToolUseId }];
  const written =
    delta?.type === "thinking_delta"
      ? delta.thinking
      : delta?.type === "input_json_delta"
        ? delta.partial_json
        : undefined;
  return written === undefined
    ? []
    : [{ kind: "output_chars", characters: Array.from(written).length, parentToolUseId }];
}

function taskEdge(
  taskId: string,
  running: boolean,
): Extract<AgentOutput, { kind: "background_task" }> {
  return { kind: "background_task", taskId, running, toolUseId: null, parentTaskId: null };
}

export function mapSdkMessage(
  raw: unknown,
  previousTasks: ReadonlySet<string> = new Set(),
  tracker?: TurnUsageTracker,
): AgentOutput[] {
  const frame = frameSchema.safeParse(raw).data;
  if (!frame) return [];
  const parentToolUseId = frame.parent_tool_use_id ?? null;
  const main = parentToolUseId === null ? tracker : undefined;
  if (frame.type === "stream_event")
    return streamOutputs(streamSchema.parse(raw).event, parentToolUseId, main);
  if (frame.type === "assistant") {
    const m = assistantSchema.parse(raw);
    const outputs: AgentOutput[] = m.error ? [{ kind: "assistant_error", error: m.error }] : [];
    for (const [index, block] of (m.message?.content ?? []).entries()) {
      if (!block) continue;
      if (block.type === "text") {
        outputs.push({
          kind: "assistant_text",
          uuid: `${m.uuid}:text:${index}`,
          text: block.text ?? "",
          parentToolUseId,
          ...(m.is_api_error_message === true ? { apiError: true as const } : {}),
        });
      }
      if (block.type === "tool_use")
        outputs.push({
          kind: "tool_use",
          uuid: `${m.uuid}:tool:${index}`,
          toolUseId: block.id ?? "",
          name: block.name ?? "",
          input: block.input,
          parentToolUseId,
        });
    }
    if (parentToolUseId !== null && m.message?.id)
      outputs.push({
        kind: "subagent_message",
        parentToolUseId,
        messageId: m.message.id,
      });
    if (parentToolUseId === null) {
      const reply = trackReply(main ?? createTurnUsageTracker(), m.message, "assistant");
      if (!main?.cloud && (main || reply.defaultTokens !== undefined))
        outputs.push({
          kind: "context_usage",
          model: reply.model ?? "",
          tokens: reply.defaultTokens ?? null,
        });
    }
    return outputs;
  }
  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) return [];
  const m = parsed.data;
  if (m.type === "system" && m.subtype === "init") {
    if (main) main.reply = undefined;
    const loaded = initPluginsSchema.parse(raw);
    return [
      {
        kind: "init",
        sessionId: m.session_id ?? "",
        model: m.model ?? "",
        modelDisplayName: null,
        thinking: null,
        fast: m.fast_mode_state === "on",
        plugins: loaded.plugins.map(({ name, path, version }) => ({
          name,
          path,
          version: version ?? null,
        })),
        pluginErrors: loaded.plugin_errors.map(({ path, message }) => ({
          path: path ?? null,
          message,
        })),
      },
    ];
  }
  if (m.type === "command_lifecycle" && m.state === "started" && m.command_uuid)
    return [{ kind: "prompt_started", uuid: m.command_uuid }];
  if (m.type === "user")
    return (m.message?.content ?? []).flatMap((block, index): AgentOutput[] => {
      if (block.type !== "tool_result") return [];
      let diff: DiffOutput | null = null;
      const parsedResult = diffResultSchema.safeParse(m.tool_use_result);
      const result = parsedResult.success ? parsedResult.data : null;
      if (result && (result.structuredPatch || result.type === "create")) {
        diff = {
          path: result.filePath ?? result.file_path ?? "",
          change:
            result.type === "create" ? "create" : result.type === "update" ? "update" : "edit",
          hunks:
            result.type === "create"
              ? []
              : (result.structuredPatch ?? []).map((p) => ({
                  old_start: p.oldStart,
                  old_lines: p.oldLines,
                  new_start: p.newStart,
                  new_lines: p.newLines,
                  lines: p.lines,
                })),
          ...(result.type === "create" ? { content: result.content ?? "" } : {}),
        };
      }
      return [
        {
          kind: "tool_result",
          uuid: `${m.uuid}:result:${index}`,
          toolUseId: block.tool_use_id ?? "",
          isError: block.is_error ?? false,
          ...resultContent(block.content),
          diff,
          parentToolUseId,
        },
      ];
    });
  if (m.type === "result") {
    const details = sdkResultDetails.parse(raw);
    const apiErrorStatus = details.api_error_status ?? undefined;
    const terminalReason = m.terminal_reason ?? (apiErrorStatus === undefined ? null : "api_error");
    const errorDetail =
      details.errors?.filter(Boolean).join("\n") ||
      (terminalReason === "api_error" ? details.result : undefined);
    const turnUsage = m.usage && "input_tokens" in m.usage ? m.usage : undefined;
    const localOnly =
      !tracker?.reply &&
      m.subtype === "success" &&
      !details.is_error &&
      apiErrorStatus === undefined &&
      (terminalReason === null || terminalReason === "completed") &&
      (m.local_command !== undefined ||
        (m.duration_api_ms === 0 &&
          m.modelUsage !== undefined &&
          Object.keys(m.modelUsage).length === 0)) &&
      turnUsage?.input_tokens === 0 &&
      turnUsage.output_tokens === 0 &&
      !turnUsage.cache_creation_input_tokens &&
      !turnUsage.cache_read_input_tokens;
    const usage = tokenUsage(turnUsage);
    const summary = tracker
      ? summarizeTurn(tracker, usage)
      : { model: null, usageByModel: undefined };
    const context = tracker?.cloud ? cloudContextOutput(tracker.reply) : [];
    if (tracker) {
      tracker.reply = undefined;
      tracker.messages.clear();
    }
    return [
      ...context,
      {
        kind: "turn_end",
        subtype: m.subtype ?? "error_during_execution",
        ...(localOnly && { localOnly: true }),
        usage,
        model: summary.model,
        ...(summary.usageByModel ? { usageByModel: summary.usageByModel } : {}),
        durationMs: m.duration_ms ?? 0,
        apiDurationMs: m.duration_api_ms ?? 0,
        contextWindows: Object.fromEntries(
          Object.entries(m.modelUsage ?? {}).map(([model, value]) => [model, value.contextWindow]),
        ),
        fast: m.fast_mode_state === "on",
        permissionDenials: m.permission_denials?.length ?? 0,
        terminalReason,
        ...(errorDetail ? { errorDetail } : {}),
        ...(apiErrorStatus === undefined ? {} : { apiErrorStatus }),
      },
    ];
  }
  if (m.type === "rate_limit_event" && m.rate_limit_info)
    return [
      {
        kind: "rate_limit",
        status: m.rate_limit_info.status,
        resetsAt: m.rate_limit_info.resetsAt ?? null,
        overageStatus: m.rate_limit_info.overageStatus ?? null,
        errorCode: m.rate_limit_info.errorCode ?? null,
        rateLimitType: m.rate_limit_info.rateLimitType ?? null,
        utilization: m.rate_limit_info.utilization ?? null,
        raw,
      },
    ];
  if (m.type === "system" && m.subtype === "background_tasks_changed") {
    const tasks = m.tasks ?? [];
    const ids = new Set(tasks.map((t) => t.task_id));
    return [
      ...[...previousTasks].filter((id) => !ids.has(id)).map((taskId) => taskEdge(taskId, false)),
      ...[...ids].map((taskId) => taskEdge(taskId, true)),
      {
        kind: "background_tasks",
        tasks: tasks.map((t) => ({
          taskId: t.task_id,
          taskType: t.task_type ?? "",
          subagentType: t.subagent_type ?? null,
          parentTaskId: t.parent_task_id ?? null,
          description: t.description ?? "",
          ambient: t.ambient ?? false,
        })),
      },
    ];
  }
  if (
    m.type === "system" &&
    m.task_id &&
    (m.subtype === "task_progress" || m.subtype === "task_updated")
  )
    return [{ kind: "task_activity", taskId: m.task_id, parentToolUseId: null }];
  if (m.type === "tool_progress")
    return m.task_id || parentToolUseId
      ? [{ kind: "task_activity", taskId: m.task_id ?? null, parentToolUseId }]
      : [];
  if (m.type === "system" && m.task_id && m.subtype === "task_started")
    return [
      {
        ...taskEdge(m.task_id, true),
        toolUseId: m.tool_use_id ?? null,
        parentTaskId: m.parent_task_id ?? null,
      },
      ...(m.task_type === "local_agent"
        ? [
            {
              kind: "subagent_started" as const,
              uuid: m.uuid ?? "",
              taskId: m.task_id,
              runId: m.run_id ?? null,
              toolUseId: m.tool_use_id ?? null,
              background: m.is_backgrounded ?? false,
              description: m.description ?? "",
              subagentType: m.subagent_type ?? null,
              prompt: m.prompt ?? null,
            },
          ]
        : []),
    ];
  if (m.type === "system" && m.task_id && m.subtype === "task_notification") {
    const taskUsage = m.usage && "total_tokens" in m.usage ? m.usage : undefined;
    return [
      taskEdge(m.task_id, false),
      {
        kind: "subagent_ended",
        uuid: m.uuid ?? "",
        taskId: m.task_id,
        runId: m.run_id ?? null,
        status: m.status ?? "completed",
        summary: m.summary ?? "",
        usage: taskUsage
          ? {
              toolUses: taskUsage.tool_uses,
              durationMs: taskUsage.duration_ms,
            }
          : null,
      },
    ];
  }
  return [];
}
