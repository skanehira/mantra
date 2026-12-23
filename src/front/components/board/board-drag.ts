export type DragRect = { left: number; top: number; right: number; bottom: number };
export type DragPoint = { x: number; y: number };
export type ColumnGeometry = {
  name: string;
  left: number;
  width: number;
  top: number;
  height: number;
};
export type ColumnDrop =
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

export function decideColumnDrop({
  order,
  dragged,
  columns,
  board,
  pointer,
}: {
  order: readonly string[];
  dragged: string;
  columns: readonly ColumnGeometry[];
  board: DragRect;
  pointer: DragPoint;
}): ColumnDrop {
  if (!inside(board, pointer) || !order.includes(dragged)) return { kind: "outside" };
  const gap = insertionGap(
    columns.map((column) => column.left + column.width / 2),
    pointer.x,
  );
  const from = order.indexOf(dragged);
  const without = order.filter((name) => name !== dragged);
  const target = gap > from ? gap - 1 : gap;
  const next = [...without.slice(0, target), dragged, ...without.slice(target)];
  const same = next.every((name, index) => name === order[index]);
  return same ? { kind: "same", gap } : { kind: "move", gap, order: next };
}
