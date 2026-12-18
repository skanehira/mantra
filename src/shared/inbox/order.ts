export type OrderedRow = { id: string };
export function compareInboxRows(a: OrderedRow, b: OrderedRow): number {
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
export function compareUrgentCards(
  a: OrderedRow & { section: string | null },
  b: OrderedRow & { section: string | null },
): number {
  return (
    Number(a.section === "instruction") - Number(b.section === "instruction") ||
    compareInboxRows(a, b)
  );
}
const completedAt = (card: {
  closedAt: number | null;
  designCompletedAt?: number | null;
  mergedAt?: number | null;
}) => card.closedAt ?? card.designCompletedAt ?? card.mergedAt ?? 0;
export function compareClosedCards(
  a: {
    id: string;
    closedAt: number | null;
    designCompletedAt?: number | null;
    mergedAt?: number | null;
  },
  b: {
    id: string;
    closedAt: number | null;
    designCompletedAt?: number | null;
    mergedAt?: number | null;
  },
): number {
  return completedAt(b) - completedAt(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
