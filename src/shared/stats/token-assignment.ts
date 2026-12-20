export type TokenUsage = {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
};

export const tokenTotal = (usage: TokenUsage): number =>
  usage.input + usage.output + usage.cacheCreation + usage.cacheRead;

export type TokenRecord = { at: number; tokens: number };

export type TokenTask = {
  id: string;
  startedAt: number;
  endedAt: number;
  inProgressOrder: number;
};

export function assignTokens(
  records: readonly TokenRecord[],
  tasks: readonly TokenTask[],
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const record of records) {
    let chosen: TokenTask | undefined;
    for (const task of tasks) {
      if (record.at < task.startedAt || record.at > task.endedAt) continue;
      if (
        chosen === undefined ||
        task.startedAt > chosen.startedAt ||
        (task.startedAt === chosen.startedAt && task.inProgressOrder > chosen.inProgressOrder)
      )
        chosen = task;
    }
    if (chosen === undefined) continue;
    totals.set(chosen.id, (totals.get(chosen.id) ?? 0) + record.tokens);
  }
  return totals;
}
