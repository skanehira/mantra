import { maxApplyItems, type ImprovementItem } from "../../shared/api/improvements";

export type ImprovementCheck = { id: string; headCommit: string };
export const checkLimitMessage = `一度に反映できるのは ${maxApplyItems} 件までです`;
export const prunedMessage = "ほかの端末で操作された改善案のチェックを外しました";

export function canCheck(item: Pick<ImprovementItem, "state" | "headCommit">, operated: boolean) {
  return (
    (item.state === "open" || item.state === "failed") && item.headCommit !== null && !operated
  );
}

export function toggleCheck(
  checks: readonly ImprovementCheck[],
  item: Pick<ImprovementItem, "id" | "headCommit">,
): { checks: ImprovementCheck[]; error?: string } {
  if (checks.some((entry) => entry.id === item.id))
    return { checks: checks.filter((entry) => entry.id !== item.id) };
  if (item.headCommit === null) return { checks: [...checks] };
  if (checks.length >= maxApplyItems) return { checks: [...checks], error: checkLimitMessage };
  return { checks: [...checks, { id: item.id, headCommit: item.headCommit }] };
}

export function pruneChecks(
  checks: readonly ImprovementCheck[],
  items: readonly Pick<ImprovementItem, "id" | "state" | "headCommit">[],
  operated: (id: string) => boolean,
): { checks: ImprovementCheck[]; removed: string[] } {
  const listed = new Map(items.map((item) => [item.id, item]));
  const kept: ImprovementCheck[] = [];
  const removed: string[] = [];
  for (const entry of checks) {
    const item = listed.get(entry.id);
    if (item && canCheck(item, operated(entry.id)) && item.headCommit === entry.headCommit)
      kept.push(entry);
    else removed.push(entry.id);
  }
  return { checks: kept, removed };
}
