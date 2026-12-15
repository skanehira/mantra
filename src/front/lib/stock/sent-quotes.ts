import { toolQuestionTexts } from "../../../shared/recap/tool-questions";
import type { Quote, StockItem } from "../../../shared/stock";
import { stockLocation } from "../../../shared/stock-message";
import type { Event } from "../conversation/types";

export type SentQuoteItem = Pick<StockItem, "id" | "quote" | "stale">;
export type SentQuoteRange = {
  item: SentQuoteItem;
  head: number | null;
  first: number;
  count: number;
};

const quotedLines = (item: SentQuoteItem) => item.quote.text.split("\n").map((line) => `> ${line}`);

function locationHead(body: readonly string[], item: SentQuoteItem, first: number): number | null {
  const location = stockLocation(item.quote);
  const before = body[first - 1];
  return location !== null && before !== undefined && before.startsWith(location)
    ? first - 1
    : null;
}

export function sentQuoteRanges(
  body: readonly string[],
  items: readonly SentQuoteItem[],
): SentQuoteRange[] {
  const taken = Array.from({ length: body.length }, () => false);
  const order = items
    .map((item) => ({ item, lines: quotedLines(item) }))
    .sort((a, b) => b.lines.length - a.lines.length || a.item.id.localeCompare(b.item.id));
  const ranges: SentQuoteRange[] = [];
  for (const { item, lines } of order) {
    const first = body.findIndex((_, start) =>
      lines.every((line, offset) => body[start + offset] === line && !taken[start + offset]),
    );
    if (first < 0) continue;
    for (let index = first; index < first + lines.length; index++) taken[index] = true;
    ranges.push({ item, head: locationHead(body, item, first), first, count: lines.length });
  }
  return ranges.sort((a, b) => a.first - b.first);
}

const FOLD_ABOVE = 12;
const FOLDED_SHOWN = 8;

export function shownQuoteLines(count: number): number {
  return count > FOLD_ABOVE ? FOLDED_SHOWN : count;
}

export function conversationQuoteHeading(record: Event | undefined): string {
  switch (record?.type) {
    case "assistant_text":
    case "question":
      return "AI の発言から";
    case "user_message":
    case "answer":
      return "あなたの発言から";
    case "tool_use":
      return toolQuestionTexts(record.payload) ? "AI の発言から" : "ツールの結果から";
    case "tool_result":
      return "ツールの結果から";
    case "diff":
      return "差分から";
    default:
      return "会話から";
  }
}

export function sentQuoteHeading(quote: Quote, events: readonly Event[]): string {
  if (quote.kind !== "conversation") return stockLocation(quote) ?? "";
  const { seq } = quote.start;
  return conversationQuoteHeading(events.find((event) => event.seq === seq));
}
