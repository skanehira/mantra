export function createImprovementSerializer() {
  const tails = new Map<string, Promise<unknown>>();
  function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    tails.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }
  async function runMany<T>(keys: readonly string[], task: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)].sort();
    const previous = unique.map((key) => tails.get(key) ?? Promise.resolve());
    let release: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const key of unique) tails.set(key, done);
    await Promise.all(previous.map((pending) => pending.catch(() => undefined)));
    try {
      return await task();
    } finally {
      release();
      for (const key of unique) if (tails.get(key) === done) tails.delete(key);
    }
  }
  return { run, runMany };
}

export type ImprovementSerializer = ReturnType<typeof createImprovementSerializer>;
