import type { Quote } from "./stock";

export type StockMessageItem = { quote: Quote; text: string; stale?: boolean };

function lines(start: number, end: number): string {
  return start === end ? `${start} 行目` : `${start}〜${end} 行目`;
}

export function stockLocation(quote: Quote, stale = false): string | null {
  switch (quote.kind) {
    case "conversation":
      return null;
    case "file":
      return `${quote.path} ${lines(quote.start.line, quote.end.line)}${stale ? " (引用した時点の内容。いまのファイルとは違います)" : ""}`;
    case "terminal":
      return "ターミナルの出力から";
  }
}

export function formatStockItem({ quote, text, stale = false }: StockMessageItem): string {
  const citation = quote.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const head = stockLocation(quote, stale);
  return `${head === null ? "" : `${head}\n`}${citation}\n\n${text}`;
}

export function formatStockInstructions(items: readonly StockMessageItem[]): string {
  return items.map(formatStockItem).join("\n\n");
}
