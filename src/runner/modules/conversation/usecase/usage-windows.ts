import { err } from "neverthrow";
import type { Agent } from "../../../../shared/agent";
import type { UsageWindow, UsageWindows } from "../../../../shared/status-line";
import type { AgentSession, UsageWindowAnswer } from "../domain/agent-port";
import type { Clock } from "../domain/clock";
import type { ConversationStore } from "../domain/conversation-store";

export const USAGE_QUERY_INTERVAL_MS = 60_000;
export type UsageWindowsDeps = {
  store: Pick<ConversationStore, "usageWindows" | "saveUsageWindows">;
  clock: Pick<Clock, "now">;
  changed(windows: UsageWindows): void;
  lastObservations?: Map<Agent, number>;
};
export type UsageWindowsChange = { fiveHour?: UsageWindow | null; sevenDay?: UsageWindow | null };

export function updateUsageWindows(
  deps: UsageWindowsDeps,
  agent: Agent,
  change: UsageWindowsChange,
  observation?: number,
): void {
  if (observation !== undefined && deps.lastObservations) {
    const previous = deps.lastObservations.get(agent);
    if (previous !== undefined && observation <= previous) return;
    deps.lastObservations.set(agent, observation);
  }
  const current = deps.store.usageWindows(agent);
  const fiveHour = change.fiveHour === undefined ? (current?.fiveHour ?? null) : change.fiveHour;
  const sevenDay = change.sevenDay === undefined ? (current?.sevenDay ?? null) : change.sevenDay;
  if (
    current &&
    JSON.stringify([current.fiveHour, current.sevenDay]) === JSON.stringify([fiveHour, sevenDay])
  )
    return;
  const next = { fiveHour, sevenDay, observedAt: deps.clock.now() };
  deps.store.saveUsageWindows(next, agent);
  deps.changed(next);
}

export const answeredWindow = (window: UsageWindowAnswer): UsageWindow | null | undefined => {
  if (window === null) return null;
  if (window.percent === null) return undefined;
  return { percent: window.percent, resetsAt: window.resetsAt };
};

export class UsageWindowsQuery {
  private deps: UsageWindowsDeps;
  private lastQueriedAt = new Map<Agent, number>();
  constructor(deps: UsageWindowsDeps) {
    this.deps = deps;
  }
  async afterTurn(
    agent: Agent,
    session: Pick<AgentSession, "usageWindows">,
    warn: (message: string, error: unknown) => void,
  ): Promise<void> {
    if (agent === "dsh") return;
    const now = this.deps.clock.now();
    const last = this.lastQueriedAt.get(agent);
    if (last !== undefined && now - last < USAGE_QUERY_INTERVAL_MS) return;
    this.lastQueriedAt.set(agent, now);
    const result = await session
      .usageWindows()
      .catch((error: unknown) =>
        err({ message: error instanceof Error ? error.message : String(error) }),
      );
    if (result.isErr()) {
      warn("利用量を問い合わせられませんでした。", result.error.message);
      return;
    }
    if (!result.value.available) return;
    updateUsageWindows(
      this.deps,
      agent,
      {
        fiveHour: answeredWindow(result.value.fiveHour),
        sevenDay: answeredWindow(result.value.sevenDay),
      },
      result.value.observation,
    );
  }
}
