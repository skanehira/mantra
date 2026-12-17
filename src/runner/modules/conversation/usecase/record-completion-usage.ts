import type { AgentPort, CompleteParams, Completion, TokenUsage } from "../domain/agent-port";

export type CompletionUsage = TokenUsage &
  Pick<CompleteParams, "agent" | "purpose"> &
  Pick<Completion, "model" | "costUsd"> & {
    id: string;
    conversationId: string | null;
    createdAt: number;
  };

type Dependencies = {
  id: () => string;
  now: () => number;
  save: (row: CompletionUsage, cutoff: number) => void;
  failed: (error: unknown) => void;
};

const retentionMs = 30 * 24 * 60 * 60 * 1000;

export function recordCompletionUsage(
  port: Pick<AgentPort, "complete">,
  deps: Dependencies,
): AgentPort["complete"] {
  return (params) => {
    const completion = port.complete(params);
    void completion.then(
      (result) => {
        if (result.isErr() || params.signal?.aborted) return;
        const { model, usage, costUsd } = result.value;
        try {
          const createdAt = deps.now();
          deps.save(
            {
              id: deps.id(),
              agent: params.agent,
              purpose: params.purpose,
              conversationId: params.conversationId ?? null,
              model,
              ...usage,
              costUsd,
              createdAt,
            },
            createdAt - retentionMs,
          );
        } catch (error) {
          deps.failed(error);
        }
      },
      () => {},
    );
    return completion;
  };
}

export function recordingAgent(port: AgentPort, deps: Dependencies): AgentPort {
  return {
    supportsTimelineReminders: (agent) => port.supportsTimelineReminders?.(agent) ?? false,
    open: (params) => port.open(params),
    commands: (params) => port.commands(params),
    models: (agent) => port.models(agent),
    fork: (id, opts) => port.fork(id, opts),
    complete: recordCompletionUsage(port, deps),
  };
}
