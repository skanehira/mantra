import type { ConversationStatus } from "../../../shared/activity/stage";

export const targetColumns = ["reply", "design", "implement", "pending", "done"] as const;
export type TargetColumn = (typeof targetColumns)[number];
export const statusByTarget: Record<TargetColumn, ConversationStatus> = {
  reply: "reply",
  design: "design",
  implement: "implement",
  pending: "pending",
  done: "done",
};
export type MarkableCard = { key: string; conversationId?: string; closed?: boolean };
export type BoardMarks = {
  keys: readonly string[];
  column: string | null;
  target: string | null;
};
export const noMarks: BoardMarks = { keys: [], column: null, target: null };
export const markMessages = {
  chooseTarget: "移動先のカラムを h / l で選んでから Enter を押してください",
  closed: "閉じた会話はマークできません",
  otherColumn: "別のカラムのカードはマークできません",
};

export function isTargetColumn(column: string | null): column is TargetColumn {
  return column !== null && (targetColumns as readonly string[]).includes(column);
}

export function statusForColumn(column: string | null): ConversationStatus | null {
  return isTargetColumn(column) ? statusByTarget[column] : null;
}

export function isMarkableCard(
  card: MarkableCard | undefined,
): card is MarkableCard & { conversationId: string } {
  return card !== undefined && card.conversationId !== undefined && card.closed !== true;
}

export function markCard(
  card: MarkableCard | undefined,
  marks: BoardMarks,
  column: string,
): { marks: BoardMarks; message?: string } {
  if (!card || card.conversationId === undefined) return { marks };
  if (!isMarkableCard(card)) return { marks, message: markMessages.closed };
  if (marks.keys.length === 0) return { marks: { keys: [card.key], column, target: column } };
  if (marks.column !== column) return { marks, message: markMessages.otherColumn };
  if (marks.keys.includes(card.key)) {
    const keys = marks.keys.filter((key) => key !== card.key);
    return { marks: keys.length === 0 ? noMarks : { ...marks, keys } };
  }
  return { marks: { ...marks, keys: [...marks.keys, card.key] } };
}

export function shiftTarget(
  order: readonly string[],
  marks: BoardMarks,
  direction: 1 | -1,
  count: number,
): string | null {
  const origin = marks.target ?? marks.column;
  if (marks.keys.length === 0 || origin === null) return marks.target;
  const from = order.indexOf(origin);
  if (from < 0) return marks.target;
  let reached = from;
  let left = Math.max(1, count);
  for (
    let index = from + direction;
    index >= 0 && index < order.length && left > 0;
    index += direction
  ) {
    if (isTargetColumn(order[index]!)) {
      reached = index;
      left -= 1;
    }
  }
  return reached === from ? origin : order[reached]!;
}

export function edgeTarget(order: readonly string[], last: boolean): string | null {
  const candidates = order.filter(isTargetColumn);
  return last ? (candidates.at(-1) ?? null) : (candidates[0] ?? null);
}

export function reconcileMarks(
  marks: BoardMarks,
  columns: readonly { name: string; keys: readonly string[] }[],
): BoardMarks {
  if (marks.keys.length === 0 || marks.column === null) return marks;
  const present = new Set(columns.find((column) => column.name === marks.column)?.keys ?? []);
  const keys = marks.keys.filter((key) => present.has(key));
  if (keys.length === 0) return noMarks;
  if (keys.length === marks.keys.length) return marks;
  return { ...marks, keys };
}

export function removeMarks(marks: BoardMarks, removed: ReadonlySet<string>): BoardMarks {
  if (marks.keys.length === 0) return marks;
  const keys = marks.keys.filter((key) => !removed.has(key));
  if (keys.length === 0) return noMarks;
  if (keys.length === marks.keys.length) return marks;
  return { ...marks, keys };
}

export function canMove(marks: BoardMarks): boolean {
  return (
    marks.keys.length > 0 &&
    marks.target !== null &&
    marks.column !== null &&
    marks.target !== marks.column
  );
}

export function moveStatus(marks: BoardMarks): ConversationStatus | null {
  return canMove(marks) ? statusForColumn(marks.target) : null;
}

export function moveResultMessage(result: {
  failed: boolean;
  message: string | null;
  remaining: number;
}): { message: string; kind: "error" | "info" } | null {
  const remaining =
    result.remaining > 0 ? `判断待ちのカード ${result.remaining} 件は要対応に残りました` : null;
  if (result.failed) {
    const base = result.message
      ? `移動できませんでした: ${result.message}`
      : "移動できませんでした";
    return { message: remaining ? `${base}。${remaining}` : base, kind: "error" };
  }
  return remaining ? { message: remaining, kind: "info" } : null;
}
