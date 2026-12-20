export function completion(text: string, inputTokens = 0, outputTokens = 0) {
  return {
    text,
    model: null,
    finishReason: "stop" as const,
    costUsd: null,
    usage: { inputTokens, outputTokens, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
  };
}
