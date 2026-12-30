import type { LegacyAgent } from "../../../../shared/agent";
import {
  aggregateConversation,
  type AggregatedConversation,
  type StatsConversationInput,
} from "../../../../shared/stats/aggregate";
import type { Clock } from "../../../../shared/clock";

export type StatsFingerprint = {
  lastSeq: number;
  agent: LegacyAgent;
  timelineEntries: number;
  classifiedAt: number | null;
  usageRows: number;
  usageFinalized: number;
};
export type StatsAggregateRepository = {
  changedConversations(): { id: string; fingerprint: StatsFingerprint }[];
  readConversation(id: string): StatsConversationInput;
  saveConversation(id: string, fingerprint: StatsFingerprint, rows: AggregatedConversation): void;
  saveAggregatedAt(at: number): void;
};

export const statsAggregateIntervalMs = 12 * 60 * 60 * 1000;

export function createStatsAggregator(deps: {
  repo: StatsAggregateRepository;
  clock: Clock;
  log: (message: string, error?: unknown) => void;
}) {
  const { repo, clock, log } = deps;
  const shutdown = new AbortController();
  let running: Promise<void> | undefined;
  let cancel: (() => void) | undefined;
  let rerun = false;
  let runWaiters: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  let nextWaiters: { resolve: () => void; reject: (error: unknown) => void }[] = [];

  async function runOnce(): Promise<void> {
    const targets = repo.changedConversations();
    for (const { id, fingerprint } of targets) {
      if (shutdown.signal.aborted) break;
      try {
        const at = clock.now();
        const input = repo.readConversation(id);
        repo.saveConversation(id, fingerprint, aggregateConversation(input, at));
      } catch (error) {
        log("会話の統計を集計できませんでした。", error);
      }
    }
    repo.saveAggregatedAt(clock.now());
  }

  function startLoop(): void {
    running = (async () => {
      try {
        do {
          rerun = false;
          let failure: { error: unknown } | undefined;
          try {
            await runOnce();
          } catch (error) {
            log("統計を集計できませんでした。", error);
            failure = { error };
          }
          const done = runWaiters;
          runWaiters = nextWaiters;
          nextWaiters = [];
          if (failure && !shutdown.signal.aborted) {
            for (const waiter of [...done, ...runWaiters]) waiter.reject(failure.error);
            runWaiters = [];
            break;
          }
          for (const waiter of done) waiter.resolve();
          if (failure) break;
        } while (rerun && !shutdown.signal.aborted);
      } finally {
        for (const waiter of [...runWaiters, ...nextWaiters]) waiter.resolve();
        runWaiters = [];
        nextWaiters = [];
        running = undefined;
      }
    })();
  }

  function trigger(): void {
    if (running || shutdown.signal.aborted) return;
    startLoop();
  }

  function schedule(): void {
    cancel = clock.setTimeout(() => {
      trigger();
      schedule();
    }, statsAggregateIntervalMs);
  }

  return {
    start() {
      trigger();
      schedule();
    },
    aggregateNow(): Promise<void> {
      if (shutdown.signal.aborted) return Promise.resolve();
      return new Promise((resolve, reject) => {
        if (running) {
          nextWaiters.push({ resolve, reject });
          rerun = true;
        } else {
          runWaiters.push({ resolve, reject });
          startLoop();
        }
      });
    },
    idle: () => running ?? Promise.resolve(),
    async stop() {
      cancel?.();
      shutdown.abort();
      await running;
    },
  };
}
