import { cliMessageSchema, cliSessionSchema } from "./conversation/cli-session";
import { monthlyWindowSchema } from "./status-line";
import { modelInfoSchema, agentSchema } from "./agent";
import { z } from "zod";
import { hunkSchema, questionsSchema } from "./events";
const textStepSchema = z.object({
  text: z.string(),
  usage: z.number().int().nonnegative().optional(),
});
const toolStepSchema = z.object({
  tool: z.string(),
  tool_use_id: z.string().optional(),
  input: z.unknown(),
  result: z.string().default(""),
  diff: z
    .object({
      path: z.string(),
      change: z.enum(["edit", "create", "update"]),
      hunks: z.array(hunkSchema),
      content: z.string().optional(),
    })
    .optional(),
  images: z.array(z.object({ media_type: z.string(), data: z.string() })).default([]),
});
const scriptUsageSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheCreation: z.number(),
  cacheRead: z.number(),
});
export const subagentEndSchema = z.object({
  tokens: z
    .object({
      agent: z.literal("codex"),
      model: z.string().nullable().optional(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      cacheCreationInputTokens: z.number(),
      cacheReadInputTokens: z.number(),
    })
    .optional(),
  status: z.enum(["completed", "failed", "stopped"]),
  summary: z.string().default(""),
  notify: z.boolean().default(true),
});
const backgroundStepSchema = z.object({
  background: z.string(),
  ambient: z.boolean().default(false),
  type: z.string().default("local_bash"),
  tool_use_id: z.string().nullable().optional(),
  description: z.string().default(""),
  output: z.string().default(""),
});
const subagentStepSchema = z.object({
  subagent: z.object({
    task: z.string(),
    description: z.string().default(""),
    prompt: z.string().nullable().default(null),
    via: z.enum(["Agent", "SendMessage"]).default("Agent"),
    background: z.boolean().default(false),
    get steps() {
      return z
        .array(z.union([textStepSchema, toolStepSchema, backgroundStepSchema, subagentStepSchema]))
        .default([]);
    },
    messages: z.array(z.string()).optional(),
    end: subagentEndSchema.optional(),
  }),
});
const stepSchema = z.union([
  textStepSchema,
  z.object({
    stream: z.object({
      prefix: z.string(),
      count: z.number().int().positive(),
      interval_ms: z.number().int().positive(),
    }),
  }),
  toolStepSchema,
  z.object({ shell: z.string(), required: z.boolean().optional() }),
  z.object({ ask: questionsSchema }),
  z.object({ permission: z.object({ tool_name: z.string(), input: z.unknown() }) }),
  z.object({ hold: z.literal(true) }),
  z.object({
    rate_limit: z.object({
      status: z.enum(["allowed", "allowed_warning", "rejected"]),
      resetsAt: z.number().nullable().optional(),
      overageStatus: z.string().nullable().optional(),
      errorCode: z.string().nullable().optional(),
      rateLimitType: z.string().nullable().optional(),
      utilization: z.number().nullable().optional(),
    }),
  }),
  z.object({
    end: z.string(),
    terminal_reason: z.string().optional(),
    usage: scriptUsageSchema.optional(),
    values: z
      .object({
        apiDurationMs: z.number(),
        contextTokens: z.number(),
        contextWindow: z.number(),
        effort: z.string().nullable(),
      })
      .optional(),
  }),
  backgroundStepSchema,
  subagentStepSchema,
]);
const usageWindowSchema = z
  .object({ percent: z.number().nullable(), resetsAt: z.number().nullable() })
  .nullable();
const sessionSchema = z.object({
  model: z.string(),
  modelDisplayName: z.string().nullable(),
  thinking: z.boolean().nullable(),
  fast: z.boolean(),
});

export const agentScriptSchema = z.object({
  models: z.array(modelInfoSchema).default([]),
  cli_sessions: z
    .array(
      cliSessionSchema.extend({
        agent: agentSchema,
        cwd: z.string(),
        messages: z.array(cliMessageSchema),
      }),
    )
    .default([]),
  session: sessionSchema.optional(),
  sessions: z
    .object({
      claude: sessionSchema.optional(),
      codex: sessionSchema.optional(),
    })
    .optional(),
  ollama_available: z.boolean().default(true),
  fireworks_available: z.boolean().default(true),
  models_failed: z.boolean().default(false),
  subagent_history: z
    .array(
      z.union([
        z.literal("fail"),
        z.array(
          z.object({
            messageId: z.string(),
            model: z.string().nullable(),
            usage: scriptUsageSchema.nullable(),
          }),
        ),
      ]),
    )
    .default([]),
  usage_windows: z
    .union([
      z.literal("fail"),
      z.object({
        available: z.boolean(),
        fiveHour: usageWindowSchema,
        sevenDay: usageWindowSchema,
        monthly: monthlyWindowSchema.nullish(),
      }),
    ])
    .optional(),
  resume_drops_turn: z.literal("refuse").optional(),
  session_resume: z.union([z.literal("fail"), z.object({ model: z.string() })]).optional(),
  rules: z.array(
    z.object({
      match: z.string(),
      agent: agentSchema.optional(),
      steps: z.array(stepSchema),
      after_background: z.array(stepSchema).optional(),
    }),
  ),
  fallback: z.array(stepSchema).optional(),
  completions: z
    .array(
      z.object({
        purpose: z.string(),
        match: z.string(),
        text: z.string(),
        usage: scriptUsageSchema.optional(),
        model: z.string().nullish(),
        finishReason: z.enum(["stop", "length"]).optional(),
        hold: z.boolean().optional(),
      }),
    )
    .default([]),
  commands: z.array(z.object({ name: z.string(), description: z.string() })).default([]),
});
export type AgentScript = z.input<typeof agentScriptSchema>;
