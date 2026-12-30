import type { SavedSubagentMessage } from "../../../../shared/agent-port";
import type { ModelTokens } from "../../../../shared/events";

const empty = () => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
});

export function subagentTokensFromHistory(
  messages: readonly SavedSubagentMessage[],
  messageIds: readonly string[],
): ModelTokens[] | null {
  if (messageIds.length === 0) return null;
  const wanted = new Set(messageIds);
  const byId = new Map<string, SavedSubagentMessage>();
  for (const message of messages)
    if (wanted.has(message.messageId)) byId.set(message.messageId, message);
  if (wanted.size !== byId.size) return null;
  const grouped = new Map<string | null, ReturnType<typeof empty>>();
  for (const message of byId.values()) {
    if (!message.usage) return null;
    const bucket = grouped.get(message.model) ?? empty();
    bucket.input_tokens += message.usage.inputTokens;
    bucket.output_tokens += message.usage.outputTokens;
    bucket.cache_creation_input_tokens += message.usage.cacheCreationInputTokens;
    bucket.cache_read_input_tokens += message.usage.cacheReadInputTokens;
    grouped.set(message.model, bucket);
  }
  return [...grouped].map(([model, tokens]) => ({ model, ...tokens }));
}
