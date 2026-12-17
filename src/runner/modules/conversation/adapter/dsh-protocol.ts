import { z } from "zod";

const choice = z.object({ value: z.string(), name: z.string() });
const group = z.object({ group: z.string(), options: z.array(choice) });
const toolCall = z.object({ toolCallId: z.string() });
const block = z.object({
  type: z.string(),
  text: z.string().optional(),
  data: z.string().optional(),
  mimeType: z.string().optional(),
});

const subagentEnded = z.object({
  status: z.enum(["completed", "failed", "stopped"]),
  summary: z.string(),
  usage: z.object({ durationMs: z.number(), toolUses: z.number() }).nullish(),
});
const acpSubagent = z.object({
  id: z.string(),
  runId: z.string(),
  parentToolUseId: z.string().optional(),
  callId: z.string().optional(),
  subagentType: z.string().optional(),
  description: z.string().optional(),
  prompt: z.string().optional(),
  started: z.object({ prompt: z.string().nullable(), prompt_truncated: z.boolean() }).optional(),
  ended: subagentEnded.optional(),
});
const withMeta = z.object({ _meta: z.object({ acpSubagent: acpSubagent.optional() }).optional() });

export const dshProtocol = {
  frame: z.object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string().optional(),
    params: z.unknown().optional(),
    result: z.unknown().optional(),
    error: z.object({ message: z.string() }).optional(),
  }),
  config: z.object({
    sessionId: z.string().optional(),
    configOptions: z.array(
      z.object({
        id: z.string(),
        currentValue: z.unknown().optional(),
        options: z.unknown().optional(),
      }),
    ),
  }),
  groups: z.array(group),
  choices: z.array(choice),
  route: z.tuple([z.string(), z.string()]),
  turn: z.object({ stopReason: z.string() }),
  permission: z.object({ sessionId: z.string(), toolCall }),
  notification: z.object({
    sessionId: z.string(),
    update: z.object({ sessionUpdate: z.string() }).passthrough(),
  }),
  text: z.object({ messageId: z.string(), content: block }),
  usage: z.object({ used: z.number(), size: z.number() }),
  call: toolCall.extend({ title: z.string(), rawInput: z.unknown().optional() }),
  justification: z.object({ justification: z.string() }),
  result: toolCall.extend({
    status: z.string(),
    content: z.array(z.object({ content: block.optional() })).nullish(),
  }),
  headless: z.object({
    type: z.string(),
    phase: z.string().optional(),
    text: z.string().optional(),
    usage: z.unknown().optional(),
  }),
  tokens: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
  subagent: withMeta,
  acpSubagent,
};

export type DshConfig = z.infer<typeof dshProtocol.config>;
export type DshSubagent = z.infer<typeof acpSubagent>;
