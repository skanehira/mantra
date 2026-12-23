import { z } from "zod";
import { columnNames, type ColumnName } from "../inbox/schema";

export const boardColumnsSettingKey = "board_column_order";
export const boardColumnsInvalidMessage = "カラムの並び順が正しくありません。読み直してください。";
export const boardColumnsSaveFailureMessage =
  "カラムの並び順を保存できませんでした。もう一度お試しください。";

export const defaultBoardColumns: readonly ColumnName[] = columnNames;

const isColumn = (value: unknown): value is ColumnName =>
  typeof value === "string" && (columnNames as readonly string[]).includes(value);

export function normalizeBoardColumns(value: unknown): ColumnName[] {
  const seen = new Set<ColumnName>();
  const kept: ColumnName[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (!isColumn(item) || seen.has(item)) continue;
    seen.add(item);
    kept.push(item);
  }
  for (const name of columnNames) if (!seen.has(name)) kept.push(name);
  return kept;
}

export function isBoardColumns(value: unknown): value is ColumnName[] {
  if (!Array.isArray(value) || value.length !== columnNames.length) return false;
  const seen = new Set<ColumnName>();
  for (const item of value) {
    if (!isColumn(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

export const boardColumnsInputSchema = z.strictObject({
  columns: z.custom<ColumnName[]>(isBoardColumns),
});
