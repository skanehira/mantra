import type { AgentOutput, SubagentTokens, TokenUsage } from "./agent-port";

type Report = Omit<Extract<AgentOutput, { kind: "subagent_usage" }>, "kind">;
export type SubagentUsage = readonly Report[];

export function rememberUsage(pending: SubagentUsage, report: Report): SubagentUsage {
  return [
    ...pending.filter(
      (r) => r.parentToolUseId !== report.parentToolUseId || r.messageId !== report.messageId,
    ),
    report,
  ];
}

export function takeTokens(
  pending: SubagentUsage,
  start: { toolUseId: string | null; agentToolUseId: string | null },
) {
  const messages = new Map<string, TokenUsage>();
  const remaining = pending.filter((r) => {
    if (r.parentToolUseId !== start.toolUseId && r.parentToolUseId !== start.agentToolUseId)
      return true;
    messages.set(r.messageId, r.tokens);
    return false;
  });
  if (messages.size === 0) return { remaining, tokens: undefined };
  const tokens: SubagentTokens = {
    agent: "claude",
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
  };
  for (const usage of messages.values()) {
    tokens.inputTokens += usage.inputTokens;
    tokens.outputTokens += usage.outputTokens;
    tokens.cacheCreationInputTokens += usage.cacheCreationInputTokens;
    tokens.cacheReadInputTokens += usage.cacheReadInputTokens;
  }
  return { remaining, tokens };
}
