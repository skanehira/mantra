import { columnWidth, type ColumnDef } from "../buffer/line";

const COLUMN_GAP_WIDTH = "0.56em";

export function shownColumnWidth(def: ColumnDef | undefined, index: number): string | null {
  const widths = def?.widths ?? [];
  if (!def?.wrap?.[index] || index !== widths.length - 1) return columnWidth(widths, index);
  const label = columnWidth(widths, 0);
  return `calc(100% + ${widths[0]}rem + 8px - ${label} - ${COLUMN_GAP_WIDTH} - 1px)`;
}
