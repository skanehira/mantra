import type { CleanupResult } from "../domain/consumed-conversations";

type Clock = {
  now(): number;
  setTimeout(task: () => void | Promise<void>, ms: number): () => void;
};

const cleanupHour = 3;
const cleanupMinute = 30;

function nextCleanupAt(now: number): number {
  const next = new Date(now);
  next.setHours(cleanupHour, cleanupMinute, 0, 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}

export function startConversationCleanup(
  run: () => CleanupResult,
  clock: Clock,
  {
    failure = () => {},
    onResult = () => {},
  }: {
    failure?: (error: unknown) => void;
    onResult?: (result: CleanupResult) => void;
  } = {},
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
          .then(() => {
            onResult(run());
          })
          .catch(failure)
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
