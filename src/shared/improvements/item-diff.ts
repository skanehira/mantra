import { createHash } from "node:crypto";
import { itemLines, type ItemDiff } from "./diff-content";

export function diffHashFromItems(items: readonly ItemDiff[]): string {
  const canonical = items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map((item) => {
      const { added, deleted } = itemLines(item);
      return { path: item.path, deleted: [...deleted].sort(), added: [...added].sort() };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function sameItemDiffs(left: readonly ItemDiff[], right: readonly ItemDiff[]): boolean {
  return diffHashFromItems(left) === diffHashFromItems(right);
}

export function changedItemPaths(
  before: readonly ItemDiff[],
  after: readonly ItemDiff[],
): string[] {
  const left = new Map(before.map((item) => [item.path, item]));
  const right = new Map(after.map((item) => [item.path, item]));
  const paths = new Set([...left.keys(), ...right.keys()]);
  return [...paths]
    .filter((path) => {
      const a = left.get(path);
      const b = right.get(path);
      if (!a || !b) return true;
      return diffHashFromItems([a]) !== diffHashFromItems([b]);
    })
    .sort();
}
