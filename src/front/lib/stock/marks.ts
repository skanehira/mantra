import type { Quote, StockItem } from "../../../shared/stock";
import type { QuoteSource } from "./quote";

type StockSymbol = "!" | "?" | "»" | "✓" | "→";
export type StockMark = { symbol: "›" } | { symbol: StockSymbol; item: StockItem };
const order = ["›", "!", "?", "»", "✓", "→"];

export function strongestSymbol(symbols: readonly (string | undefined)[]): string | undefined {
  const shown = symbols.filter((symbol) => symbol !== undefined);
  return shown.sort((left, right) => order.indexOf(left) - order.indexOf(right))[0];
}

const compare = (left: { seq: number; line: number }, right: { seq: number; line: number }) =>
  left.seq - right.seq || left.line - right.line;

function markFor(item: StockItem): StockMark | undefined {
  if (item.state === "cancelled" || (item.quote.kind === "file" && item.stale)) return;
  if (item.state === "stocked") return { symbol: item.kind === "instruction" ? "!" : "?", item };
  if (item.kind === "instruction") return { symbol: "→", item };
  if (item.thread) return { symbol: item.thread.closed ? "✓" : "»", item };
}

function markedPositions(source: QuoteSource, quote: Quote, firstOnly: boolean): number[] {
  if (source.kind === "conversation" && quote.kind === "conversation") {
    const inBody = (position: { seq: number; line: number }) => {
      const launch = source.launchSeq?.(position.seq) ?? null;
      return launch === null ? position : { seq: launch, line: 0 };
    };
    const [start, end] = [inBody(quote.start), inBody(quote.end)].sort(compare);
    return source.positions.flatMap((position, index) => {
      if (!position) return [];
      const from = compare(position, start);
      return (firstOnly ? from === 0 : from >= 0 && compare(position, end) <= 0) ? [index] : [];
    });
  }

  if (source.kind === "file" && quote.kind === "file" && source.path === quote.path)
    return source.positions.flatMap((position, index) => {
      if (!position) return [];
      const line = position.line;
      return (
        firstOnly ? line === quote.start.line : line >= quote.start.line && line <= quote.end.line
      )
        ? [index]
        : [];
    });

  return [];
}

export function stockMarks(
  source: QuoteSource,
  items: readonly StockItem[],
  draft?: Quote,
): ReadonlyMap<number, StockMark> {
  const marks = new Map<number, StockMark>();
  if (draft)
    for (const position of markedPositions(source, draft, false))
      marks.set(position, { symbol: "›" });

  const candidates = items.flatMap((item) => {
    const mark = markFor(item);
    return mark ? [{ item, mark }] : [];
  });
  candidates.sort(
    (left, right) =>
      order.indexOf(left.mark.symbol) - order.indexOf(right.mark.symbol) ||
      left.item.id.localeCompare(right.item.id),
  );
  for (const { item, mark } of candidates) {
    const firstOnly = mark.symbol !== "!" && mark.symbol !== "?";
    for (const position of markedPositions(source, item.quote, firstOnly))
      if (!marks.has(position)) marks.set(position, mark);
  }
  return marks;
}
