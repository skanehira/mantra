export type FakeClock = {
  now(): number;
  setTimeout(callback: () => void | Promise<void>, ms: number): () => void;
  advance(ms: number): Promise<void>;
};

export function createFakeClock(start = Date.now()): FakeClock {
  let time = start;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void | Promise<void> }>();
  return {
    now: () => time,
    setTimeout(callback, ms) {
      const id = ++next;
      timers.set(id, { at: time + ms, callback });
      return () => {
        timers.delete(id);
      };
    },
    async advance(ms: number) {
      const target = time + ms;
      for (;;) {
        let due: [number, { at: number; callback: () => void | Promise<void> }] | undefined;
        for (const entry of timers)
          if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        if (!due) break;
        timers.delete(due[0]);
        time = Math.max(time, due[1].at);
        await due[1].callback();
      }
      time = target;
    },
  };
}
