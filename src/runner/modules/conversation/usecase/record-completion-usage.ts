import type {
  AgentPort,
  CompleteParams,
  Completion,
  TokenUsage,
} from "../../../../shared/agent-port";

export type CompletionUsage = TokenUsage &
  Pick<CompleteParams, "agent" | "apiProvider" | "purpose"> &
  Pick<Completion, "model"> & {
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
        const { model, usage } = result.value;
        try {
          const createdAt = deps.now();
          deps.save(
            {
              id: deps.id(),
              agent: params.agent,
              apiProvider: params.apiProvider,
              purpose: params.purpose,
              conversationId: params.conversationId ?? null,
              model,
              ...usage,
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

export type SessionCompletionUsage = Pick<
  CompletionUsage,
  "agent" | "apiProvider" | "purpose" | "model" | "createdAt"
> & { usage: TokenUsage };

export function recordSessionCompletionUsage(
  deps: Dependencies,
  entry: SessionCompletionUsage,
): void {
  try {
    const { usage, ...fields } = entry;
    deps.save(
      {
        id: deps.id(),
        ...fields,
        conversationId: null,
        ...usage,
      },
      entry.createdAt - retentionMs,
    );
  } catch (error) {
    deps.failed(error);
  }
}

export function recordingAgent(port: AgentPort, deps: Dependencies): AgentPort {
  const wrapped: AgentPort = {
    supportsTimelineReminders: (agent) => port.supportsTimelineReminders?.(agent) ?? false,
    open: (params) => port.open(params),
    commands: (params) => port.commands(params),
    models: (agent, apiProvider) => port.models(agent, apiProvider),
    fork: (id, opts) => port.fork(id, opts),
    complete: recordCompletionUsage(port, deps),
  };
  if (port.subagentHistory) wrapped.subagentHistory = port.subagentHistory;
  return wrapped;
}
