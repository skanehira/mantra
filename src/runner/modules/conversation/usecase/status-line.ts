import {
  emptyConversationStatusLine,
  type ConversationStatusLine,
} from "../../../../shared/status-line";
import type { AgentOutput } from "../domain/agent-port";
import type { ConversationStore } from "../domain/conversation-store";

export type StatusLineDeps = {
  store: Pick<ConversationStore, "statusLine" | "saveStatusLine">;
  changed(id: string): void;
};
type Init = Pick<Extract<AgentOutput, { kind: "init" }>, "modelDisplayName" | "thinking" | "fast">;
type TurnEnd = Extract<AgentOutput, { kind: "turn_end" }>;
export type ContextUsage = Pick<
  Extract<AgentOutput, { kind: "context_usage" }>,
  "model" | "tokens"
>;

function update(
  deps: StatusLineDeps,
  id: string,
  patch: (current: ConversationStatusLine) => Partial<ConversationStatusLine>,
  announce: boolean,
): void {
  const current = deps.store.statusLine(id);
  const previous = current ?? emptyConversationStatusLine;
  const next = { ...previous, ...patch(previous) };
  const changed = current === null || JSON.stringify(current) !== JSON.stringify(next);
  if (changed) deps.store.saveStatusLine(id, next);
  if (changed || announce) deps.changed(id);
}

export function recordInitStatusLine(
  deps: StatusLineDeps,
  id: string,
  init: Init,
  sessionSaved: boolean,
): void {
  update(
    deps,
    id,
    (previous) => ({
      model: init.modelDisplayName,
      thinking: init.thinking,
      fast: init.fast,
      contextPercent:
        init.modelDisplayName && previous.model === init.modelDisplayName
          ? previous.contextPercent
          : null,
    }),
    sessionSaved,
  );
}

const baseModel = (model: string) => model.replace(/\[\d+[km]\]$/i, "");
export function contextWindow(
  windows: TurnEnd["contextWindows"],
  model: string,
): number | undefined {
  if (Object.hasOwn(windows, model)) return windows[model];
  const candidates = Object.entries(windows).filter(
    ([name]) => baseModel(name) === baseModel(model),
  );
  return candidates.length === 1 ? candidates[0]![1] : undefined;
}

export function contextPercent(tokens: number, limit: number): number | null {
  return Number.isInteger(tokens) &&
    tokens >= 0 &&
    Number.isInteger(limit) &&
    limit > 0 &&
    tokens <= limit
    ? (tokens * 100) / limit
    : null;
}

type TurnStatus = {
  end: TurnEnd;
  context: ContextUsage | null;
  effort: string | null | undefined;
  initialModel?: string;
  cloud?: boolean;
};
function turnPercent(
  { end, context, initialModel, cloud }: TurnStatus,
  previous: number | null,
): number | null {
  if (end.localOnly) return previous;
  const model = context?.model ?? end.model;
  const changed = initialModel !== undefined && model !== null && model !== initialModel;
  const missing = cloud || changed ? null : previous;
  if (context && !context.model) return null;
  if (!context || context.tokens === null) return missing;
  const limit = contextWindow(end.contextWindows, context.model);
  if (limit === undefined) return missing;
  return contextPercent(context.tokens, limit);
}

export function recordTurnStatusLine(deps: StatusLineDeps, id: string, turn: TurnStatus): void {
  update(
    deps,
    id,
    (previous) => ({
      apiDurationMs: turn.end.apiDurationMs,
      contextPercent: turnPercent(turn, previous.contextPercent),
      fast: turn.end.fast,
      ...(turn.effort === undefined ? {} : { effort: turn.effort }),
    }),
    false,
  );
}
