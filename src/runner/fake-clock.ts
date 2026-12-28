export type FakeClock = {
  now(): number;
  setTimeout(callback: () => void | Promise<void>, ms: number): () => void;
  advance(ms: number): Promise<void>;
};

export function createFakeClock(realNow: () => number = Date.now): FakeClock {
  let offset = 0;
  let firingAt: number | null = null;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void | Promise<void> }>();
  const now = () => firingAt ?? realNow() + offset;
  return {
    now,
    setTimeout(callback, ms) {
      const id = ++next;
      timers.set(id, { at: now() + ms, callback });
      return () => {
        timers.delete(id);
      };
    },
    async advance(ms) {
      offset += ms;
      const target = realNow() + offset;
      for (;;) {
        let due: [number, { at: number; callback: () => void | Promise<void> }] | undefined;
        for (const entry of timers)
          if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        if (!due) break;
        timers.delete(due[0]);
        firingAt = due[1].at;
        try {
          await due[1].callback();
        } finally {
          firingAt = null;
        }
      }
    },
  };
}
