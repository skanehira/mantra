export type OrderedRow = { id: string };
export function compareInboxRows(a: OrderedRow, b: OrderedRow): number {
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
export function compareUrgentCards(
  a: OrderedRow & { lastActivityAt: number },
  b: OrderedRow & { lastActivityAt: number },
): number {
  return b.lastActivityAt - a.lastActivityAt || compareInboxRows(a, b);
}
export function compareClosedCards(
  a: { id: string; stageChangedAt?: number | null },
  b: { id: string; stageChangedAt?: number | null },
): number {
  return (
    (b.stageChangedAt ?? 0) - (a.stageChangedAt ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}
