export function parseRemainingCount(output: string): number {
  const value = output.trim();
  const count = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(count))
    throw new Error("git rev-list の結果を読み取れませんでした");
  return count;
}

export function limitRemainingItems<T>(items: T[], limit: number) {
  return { items: items.slice(0, limit), more: Math.max(items.length - limit, 0) };
}
