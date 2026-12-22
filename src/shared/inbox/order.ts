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
const completedAt = (card: {
  closedAt: number | null;
  designCompletedAt?: number | null;
  doneAt?: number | null;
}) => card.closedAt ?? card.designCompletedAt ?? card.doneAt ?? 0;
export function compareClosedCards(
  a: {
    id: string;
    closedAt: number | null;
    designCompletedAt?: number | null;
    doneAt?: number | null;
  },
  b: {
    id: string;
    closedAt: number | null;
    designCompletedAt?: number | null;
    doneAt?: number | null;
  },
): number {
  return completedAt(b) - completedAt(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
