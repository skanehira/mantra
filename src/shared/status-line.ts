import { z } from "zod";
import { fixedAgentSchema, type Agent, type ApiProvider } from "./agent";

export const usageProviderSchema = z.enum(["claude", "codex", "ollama-cloud", "fireworks"]);
export type UsageProvider = z.infer<typeof usageProviderSchema>;
export function usageProvider(
  agent: Agent,
  apiProvider: ApiProvider | null | undefined,
): UsageProvider {
  if (agent === "claude" && apiProvider === "ollama-cloud") return "ollama-cloud";
  if (agent === "claude" && apiProvider === "fireworks") return "fireworks";
  return agent;
}
export function validPercent(percent: number | null): percent is number {
  return percent !== null && percent >= 0 && percent <= 100;
}

const statusLineFields = z.object({
  model: z.string().nullable(),
  effort: z.string().nullable(),
  thinking: z.boolean().nullable(),
  fast: z.boolean().nullable(),
  apiDurationMs: z.number().nullable(),
  contextPercent: z.number().min(0).max(100).nullable().catch(null),
});
export const conversationStatusLineSchema = statusLineFields
  .extend({ contextModel: z.string().min(1).nullable().catch(null) })
  .transform((line) =>
    line.contextModel !== null && line.contextPercent !== null
      ? line
      : { ...line, contextPercent: null, contextModel: null },
  );
export type ConversationStatusLine = z.infer<typeof conversationStatusLineSchema>;
export const emptyConversationStatusLine: ConversationStatusLine = {
  model: null,
  effort: null,
  thinking: null,
  fast: null,
  apiDurationMs: null,
  contextPercent: null,
  contextModel: null,
};
export const publicStatusLineSchema = statusLineFields.extend({
  sessionId: z.string().nullable(),
});
export type PublicStatusLine = z.infer<typeof publicStatusLineSchema>;

const usageWindowSchema = z.object({ percent: z.number(), resetsAt: z.number().nullable() });
export type UsageWindow = z.infer<typeof usageWindowSchema>;
export const monthlyWindowSchema = z.object({
  percent: z.number(),
  resetsAt: z.number(),
});
export type MonthlyWindow = z.infer<typeof monthlyWindowSchema>;
export const usageWindowsSchema = z.object({
  fiveHour: usageWindowSchema.nullable(),
  sevenDay: usageWindowSchema.nullable(),
  monthly: monthlyWindowSchema.nullish(),
  observedAt: z.number(),
});
export type UsageWindows = z.infer<typeof usageWindowsSchema>;
export const usageWindowsResponseSchema = z.object({
  windows: z.object({
    claude: usageWindowsSchema.nullable(),
    codex: usageWindowsSchema.nullable(),
    "ollama-cloud": usageWindowsSchema.nullish(),
    fireworks: usageWindowsSchema.nullish(),
  }),
  agents: z.array(fixedAgentSchema),
  providers: z.array(usageProviderSchema).optional(),
});
export type UsageWindowsResponse = z.infer<typeof usageWindowsResponseSchema>;
export const emptyUsageWindowsResponse: UsageWindowsResponse = {
  windows: { claude: null, codex: null },
  agents: [],
};
export const usageWindowsKeys: Record<UsageProvider, string> = {
  claude: "usage.windows",
  codex: "usage.windows.codex",
  "ollama-cloud": "usage.windows.ollama-cloud",
  fireworks: "usage.windows.fireworks",
};
