import {
  emptyConversationStatusLine,
  type ConversationStatusLine,
} from "../../../../shared/status-line";
import type { AgentOutput } from "../../../../shared/agent-port";
import type { ConversationStore } from "../../../../shared/conversation/store";

export type StatusLineDeps = {
  store: Pick<ConversationStore, "statusLine" | "saveStatusLine">;
  changed(id: string): void;
};
type Init = Pick<
  Extract<AgentOutput, { kind: "init" }>,
  "model" | "modelDisplayName" | "thinking" | "fast"
>;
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

type Measurement = Pick<ConversationStatusLine, "contextPercent" | "contextModel">;
const noMeasurement = { contextPercent: null, contextModel: null };

function previousMeasurement(previous: Measurement, model: string | null | undefined): Measurement {
  return model && model === previous.contextModel
    ? { contextPercent: previous.contextPercent, contextModel: model }
    : noMeasurement;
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
      ...(previous.model === init.modelDisplayName
        ? previousMeasurement(previous, init.model)
        : noMeasurement),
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
function turnMeasurement(
  { end, context, initialModel, cloud }: TurnStatus,
  previous: Measurement,
): Measurement {
  if (end.localOnly) return previousMeasurement(previous, initialModel);
  const model = context?.model ?? end.model;
  if (!model) return noMeasurement;
  const limit = contextWindow(end.contextWindows, model);
  if (context?.tokens == null || limit === undefined) {
    if (cloud || (initialModel !== undefined && model !== initialModel)) return noMeasurement;
    return previousMeasurement(previous, model);
  }
  const percent = contextPercent(context.tokens, limit);
  return percent === null ? noMeasurement : { contextPercent: percent, contextModel: model };
}

export function recordTurnStatusLine(deps: StatusLineDeps, id: string, turn: TurnStatus): void {
  update(
    deps,
    id,
    (previous) => ({
      apiDurationMs: turn.end.apiDurationMs,
      ...turnMeasurement(turn, previous),
      fast: turn.end.fast,
      ...(turn.effort === undefined ? {} : { effort: turn.effort }),
    }),
    false,
  );
}
