export function createImprovementQueue(log: (message: string, error?: unknown) => void) {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue(job: () => Promise<void>): Promise<void> {
      const next = tail.then(job).catch((error) => {
        log("改善案の操作に失敗しました。", error);
      });
      tail = next;
      return next;
    },
    idle: () => tail,
  };
}

export type ImprovementQueue = ReturnType<typeof createImprovementQueue>;
