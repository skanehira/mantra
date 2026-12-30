import { err } from "neverthrow";
import type { Agent } from "../../../../shared/agent";
import type {
  UsageWindow,
  UsageWindows,
  UsageProvider,
  MonthlyWindow,
} from "../../../../shared/status-line";
import type {
  AgentSession,
  UsageWindowAnswer,
  UsageWindowsError,
} from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import type { ConversationStore } from "../../../../shared/conversation/store";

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
  private closed = false;
  private nextQuery = new Map<UsageProvider, number>();
  constructor(deps: UsageWindowsDeps) {
    this.deps = deps;
  }
  close(): void {
    this.closed = true;
  }
  private saveMonthly(monthly: MonthlyWindow | null): void {
    const previous = this.deps.store.usageWindows("ollama-cloud")?.monthly;
    if (previous?.percent === monthly?.percent && previous?.resetsAt === monthly?.resetsAt) return;
    const next = { fiveHour: null, sevenDay: null, monthly, observedAt: this.deps.clock.now() };
    this.deps.store.saveUsageWindows(monthly ? next : null, "ollama-cloud");
    this.deps.changed(next);
  }
  private saveFireworks(fiveHour: UsageWindow | null, monthly: MonthlyWindow | null): void {
    const previous = this.deps.store.usageWindows("fireworks");
    const same = (
      a: UsageWindow | MonthlyWindow | null | undefined,
      b: UsageWindow | MonthlyWindow | null,
    ) =>
      (a?.percent ?? null) === (b?.percent ?? null) &&
      (a?.resetsAt ?? null) === (b?.resetsAt ?? null);
    if (same(previous?.fiveHour, fiveHour) && same(previous?.monthly, monthly)) return;
    const next = { fiveHour, sevenDay: null, monthly, observedAt: this.deps.clock.now() };
    this.deps.store.saveUsageWindows(
      fiveHour === null && monthly === null ? null : next,
      "fireworks",
    );
    this.deps.changed(next);
  }
  async afterTurn(
    provider: UsageProvider,
    session: Pick<AgentSession, "usageWindows">,
    warn: (message: string, error: unknown) => void,
  ): Promise<void> {
    const now = this.deps.clock.now();
    const next = this.nextQuery.get(provider);
    if (next !== undefined && now < next) return;
    this.nextQuery.set(provider, now + USAGE_QUERY_INTERVAL_MS);
    const result = await session.usageWindows().catch((error: unknown) =>
      err<never, UsageWindowsError>({
        message:
          provider === "ollama-cloud" || provider === "fireworks"
            ? "通信失敗"
            : error instanceof Error
              ? error.message
              : String(error),
      }),
    );
    if (this.closed) return;
    if (result.isErr()) {
      if (provider === "ollama-cloud" || provider === "fireworks") {
        const { retryAfterMs, clearMonthly, clearWindows, message } = result.error;
        if (retryAfterMs)
          this.nextQuery.set(
            provider,
            Math.max(now + USAGE_QUERY_INTERVAL_MS, this.deps.clock.now() + retryAfterMs),
          );
        if (provider === "ollama-cloud") {
          if (clearMonthly) this.saveMonthly(null);
          warn("Ollama Cloud の月枠を取得できませんでした。", message);
          return;
        }
        if (clearWindows) this.saveFireworks(null, null);
        warn("Fireworks の利用枠を取得できませんでした。", message);
        return;
      }
      warn("利用量を問い合わせられませんでした。", result.error.message);
      return;
    }
    if (!result.value.available) return;
    if (provider === "ollama-cloud") {
      this.saveMonthly(result.value.monthly ?? null);
      return;
    }
    if (provider === "fireworks") {
      this.saveFireworks(
        answeredWindow(result.value.fiveHour) ?? null,
        result.value.monthly ?? null,
      );
      return;
    }
    updateUsageWindows(
      this.deps,
      provider,
      {
        fiveHour: answeredWindow(result.value.fiveHour),
        sevenDay: answeredWindow(result.value.sevenDay),
      },
      result.value.observation,
    );
  }
}
