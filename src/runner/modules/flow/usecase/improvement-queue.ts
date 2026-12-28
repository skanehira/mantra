import type { Clock } from "../../conversation/domain/clock";
import { updateGateRetryMs, type UpdateGate } from "../../../../shared/settings/update-gate";

export function createImprovementQueue(
  log: (message: string, error?: unknown) => void,
  options: { gate?: UpdateGate; clock?: Clock } = {},
) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  const waitForGate = async () => {
    while (options.gate?.isActive() && options.clock) {
      await new Promise<void>((resolve) => {
        options.clock!.setTimeout(() => resolve(), updateGateRetryMs);
      });
    }
  };
  return {
    enqueue(job: () => Promise<void>): Promise<void> {
      pending += 1;
      const next = tail
        .then(async () => {
          await waitForGate();
          await job();
        })
        .catch((error) => {
          log("改善案の操作に失敗しました。", error);
        })
        .finally(() => {
          pending -= 1;
        });
      tail = next;
      return next;
    },
    busy: () => pending > 0,
    async idle() {
      let current: Promise<void>;
      do {
        current = tail;
        await current;
      } while (current !== tail);
    },
  };
}

export type ImprovementQueue = ReturnType<typeof createImprovementQueue>;
