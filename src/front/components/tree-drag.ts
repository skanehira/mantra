export type DragRect = { left: number; top: number; right: number; bottom: number };
export type DragPoint = { x: number; y: number };
export type ProjectBlockGeometry = { id: string; top: number; height: number };
export type ProjectDrop =
  | { kind: "outside" }
  | { kind: "same"; gap: number }
  | { kind: "move"; gap: number; order: string[] };

function inside(rect: DragRect, point: DragPoint): boolean {
  return (
    point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
  );
}

function insertionGap(centers: readonly number[], pointer: number): number {
  let gap = 0;
  for (const center of centers) if (center <= pointer) gap++;
  return gap;
}

export function decideProjectDrop({
  order,
  dragged,
  blocks,
  list,
  pointer,
}: {
  order: readonly string[];
  dragged: string;
  blocks: readonly ProjectBlockGeometry[];
  list: DragRect;
  pointer: DragPoint;
}): ProjectDrop {
  if (!inside(list, pointer) || !order.includes(dragged)) return { kind: "outside" };
  const gap = insertionGap(
    blocks.map((block) => block.top + block.height / 2),
    pointer.y,
  );
  const from = order.indexOf(dragged);
  const without = order.filter((id) => id !== dragged);
  const target = gap > from ? gap - 1 : gap;
  const next = [...without.slice(0, target), dragged, ...without.slice(target)];
  const same = next.every((id, index) => id === order[index]);
  return same ? { kind: "same", gap } : { kind: "move", gap, order: next };
}
