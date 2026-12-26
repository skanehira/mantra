export const RIGHT_WIDTH = { base: 23, min: 16, mainMin: 30, sideMainMin: 40 } as const;

export function shownRightWidth(
  remembered: number,
  row: number,
  tree: number,
  sideShown = false,
): number {
  const mainMin = sideShown ? RIGHT_WIDTH.sideMainMin : RIGHT_WIDTH.mainMin;
  return Math.max(RIGHT_WIDTH.min, Math.min(remembered, row - tree - mainMin));
}

export function stepRightWidth(
  remembered: number,
  direction: 1 | -1,
  row: number | null,
  tree: number,
  sideShown = false,
): number | null {
  if (row === null) return null;
  const shown = shownRightWidth(remembered, row, tree, sideShown);
  const step = (row - tree) * 0.05;
  const next = shownRightWidth(shown + direction * step, row, tree, sideShown);
  return Math.abs(next - shown) < 1e-9 ? null : next;
}
