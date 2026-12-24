import { err, ok, type Result } from "neverthrow";

export type ProjectOrderError = "invalid_input";

export function applyProjectOrder(
  current: readonly string[],
  requested: readonly string[],
): Result<string[], ProjectOrderError> {
  const registered = new Set(current);
  const picked = new Set<string>();
  for (const id of requested) {
    if (!registered.has(id) || picked.has(id)) return err("invalid_input");
    picked.add(id);
  }
  if (requested.length === 0) return ok([...current]);
  if (requested.length === current.length) return ok([...requested]);
  const result = [...current];
  const positions = current.flatMap((id, index) => (picked.has(id) ? [index] : []));
  positions.forEach((position, index) => {
    result[position] = requested[index]!;
  });
  return ok(result);
}

export function applyProjectRowOrder<T extends { id: string; removed: boolean }>(
  rows: readonly T[],
  order: readonly string[],
): T[] {
  const registered = new Map(rows.filter((row) => !row.removed).map((row) => [row.id, row]));
  let next = 0;
  return rows.map((row) => (row.removed ? row : registered.get(order[next++]!)!));
}
