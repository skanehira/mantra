import type { Clock } from "../../../../shared/clock";

function nextCleanupAt(at: number): number {
  const next = new Date(at);
  next.setHours(3, 30, 0, 0);
  if (next.getTime() <= at) next.setDate(next.getDate() + 1);
  return next.getTime();
}

export function startCleanupSchedule(
  cleanup: () => void | Promise<void>,
  clock: Clock,
  { failure = () => {} }: { failure?: (error: unknown) => void } = {},
) {
  let cancel = () => {};
  let stopped = false;
  let pending: Promise<void> = Promise.resolve();
  const schedule = () => {
    if (stopped) return;
    const now = clock.now();
    const next = nextCleanupAt(now);
    cancel = clock.setTimeout(
      () => {
        pending = Promise.resolve()
          .then(cleanup)
          .catch((error: unknown) => failure(error))
          .finally(schedule);
        return pending;
      },
      Math.max(0, next - now),
    );
  };
  schedule();
  return {
    async stop() {
      stopped = true;
      cancel();
      await pending;
    },
  };
}
