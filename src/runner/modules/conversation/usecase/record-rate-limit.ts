import type { UsageWindowsAnswer } from "../../../../shared/agent-port";
import type { Agent } from "../../../../shared/agent";
import type { ConversationStore } from "../../../../shared/conversation/store";
import type { RateLimit } from "../../../../shared/conversation/stop-reason";
import { answeredWindow, updateUsageWindows, type UsageWindowsDeps } from "./usage-windows";
export function recordRateLimit(store: ConversationStore, rate: RateLimit, now: number): void {
  store.saveRateLimit({
    status: rate.status,
    resetsAt: rate.resetsAt === null ? null : rate.resetsAt * 1000,
    overageStatus: rate.overageStatus,
    observedAt: now,
  });
}
const windowKeys = { five_hour: "fiveHour", seven_day: "sevenDay" } as const;
export function recordRateLimitWindow(
  deps: UsageWindowsDeps,
  agent: Agent,
  rate: { rateLimitType: string | null; utilization: number | null; resetsAt: number | null },
): void {
  const key =
    rate.rateLimitType === "five_hour" || rate.rateLimitType === "seven_day"
      ? windowKeys[rate.rateLimitType]
      : null;
  if (key === null || rate.utilization === null) return;
  updateUsageWindows(deps, agent, {
    [key]: {
      percent: rate.utilization * 100,
      resetsAt:
        rate.resetsAt === null
          ? (deps.store.usageWindows(agent)?.[key]?.resetsAt ?? null)
          : rate.resetsAt * 1000,
    },
  });
}

export function recordUsageWindowsEvent(
  deps: UsageWindowsDeps,
  agent: Agent,
  windows: Omit<UsageWindowsAnswer, "available">,
): void {
  updateUsageWindows(
    deps,
    agent,
    {
      fiveHour: answeredWindow(windows.fiveHour),
      sevenDay: answeredWindow(windows.sevenDay),
    },
    windows.observation,
  );
}
