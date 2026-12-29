export type BreakdownRecord = {
  seq: number;
  type: string;
  at: number;
  toolUseId: string | null;
  parentToolUseId: string | null;
  name: string | null;
  requestId: string | null;
  agentToolUseId: string | null;
  backgroundAlive: boolean | null;
};
export const partKeys = ["think", "tool", "agent", "background"] as const;
export type PartKey = (typeof partKeys)[number];
export type Parts = Record<PartKey, number>;
export type WorkParts = Pick<Parts, "think" | "tool">;

export const questionTool = "AskUserQuestion";
export const emptyParts = (): Parts => ({
  think: 0,
  tool: 0,
  agent: 0,
  background: 0,
});

export function subagentIds(records: readonly BreakdownRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (record.type !== "subagent_started") continue;
    if (record.agentToolUseId !== null) ids.add(record.agentToolUseId);
    if (record.toolUseId !== null) ids.add(record.toolUseId);
  }
  return ids;
}

function integrate<K extends string>(
  records: readonly BreakdownRecord[],
  start: number,
  end: number,
  parts: Record<K, number>,
  machine: { part(): K | null; apply(record: BreakdownRecord): void },
): Record<K, number> {
  let cursor = start;
  let previous = -Infinity;
  for (const record of records) {
    const normalized = Math.max(record.at, previous);
    previous = normalized;
    const at = Math.min(normalized, end);
    if (at > cursor) {
      const part = machine.part();
      if (part !== null) parts[part] += at - cursor;
      cursor = at;
    }
    machine.apply(record);
  }
  if (end > cursor) {
    const part = machine.part();
    if (part !== null) parts[part] += end - cursor;
  }
  return parts;
}

export type BreakdownMachine = {
  part(): PartKey | null;
  apply(record: BreakdownRecord): void;
};

export function createBreakdownMachine(agents: Iterable<string> = []): BreakdownMachine {
  const agentIds = new Set(agents);
  let stopped = false;
  let inTurn = false;
  let background = false;
  const waits = new Set<string>();
  const calls = new Map<string, "developer" | "agent" | "tool">();
  const endTurn = () => {
    inTurn = false;
    calls.clear();
  };
  return {
    part() {
      if (stopped) return null;
      if (waits.size) return null;
      if (!inTurn) return background ? "background" : null;
      const open = new Set(calls.values());
      if (open.has("developer")) return null;
      if (open.has("agent")) return "agent";
      return open.has("tool") ? "tool" : "think";
    },
    apply(record) {
      if (record.parentToolUseId !== null) return;
      switch (record.type) {
        case "subagent_started":
          if (record.agentToolUseId !== null) agentIds.add(record.agentToolUseId);
          if (record.toolUseId !== null) agentIds.add(record.toolUseId);
          return;
        case "user_message":
          stopped = false;
          inTurn = true;
          return;
        case "assistant_text":
        case "tool_use":
          if (!inTurn) {
            stopped = false;
            inTurn = true;
          }
          if (record.type === "tool_use" && record.toolUseId !== null)
            calls.set(
              record.toolUseId,
              record.name === questionTool
                ? "developer"
                : agentIds.has(record.toolUseId)
                  ? "agent"
                  : "tool",
            );
          return;
        case "tool_result":
          if (record.toolUseId !== null) calls.delete(record.toolUseId);
          return;
        case "turn_end":
          endTurn();
          return;
        case "stopped":
          endTurn();
          waits.clear();
          stopped = true;
          return;
        case "resumed":
          stopped = false;
          return;
        case "permission_request":
        case "question":
          if (record.requestId !== null) waits.add(`${record.type}:${record.requestId}`);
          return;
        case "permission_decision":
          if (record.requestId !== null) waits.delete(`permission_request:${record.requestId}`);
          return;
        case "answer":
          if (record.requestId !== null) waits.delete(`question:${record.requestId}`);
          return;
        case "background_tasks":
          background = record.backgroundAlive === true;
          return;
      }
    },
  };
}

export function taskBreakdown(
  records: readonly BreakdownRecord[],
  start: number,
  end: number,
): Parts {
  const own = records.filter((record) => record.parentToolUseId === null);
  return integrate(own, start, end, emptyParts(), createBreakdownMachine(subagentIds(records)));
}

export function subagentBreakdown(
  records: readonly BreakdownRecord[],
  start: number,
  end: number,
): WorkParts {
  const calls = new Set<string>();
  return integrate(
    records,
    start,
    end,
    { think: 0, tool: 0 },
    {
      part: () => (calls.size ? "tool" : "think"),
      apply(record) {
        if (record.toolUseId === null) return;
        if (record.type === "tool_use") calls.add(record.toolUseId);
        if (record.type === "tool_result") calls.delete(record.toolUseId);
      },
    },
  );
}
