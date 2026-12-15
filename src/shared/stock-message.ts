import type { Quote } from "./stock";

export type StockMessageItem = { quote: Quote; text: string; stale?: boolean };

function lines(start: number, end: number): string {
  return start === end ? `${start} 行目` : `${start}〜${end} 行目`;
}

function sideName(side: "old" | "new"): string {
  return side === "old" ? "変更前" : "変更後";
}

export function stockLocation(quote: Quote, stale = false): string | null {
  switch (quote.kind) {
    case "conversation":
      return null;
    case "file":
      return `${quote.path} ${lines(quote.start.line, quote.end.line)}${stale ? " (引用した時点の内容。いまのファイルとは違います)" : ""}`;
    case "design_diff":
      return `設計書の差分 ${quote.path} ${lines(quote.start.line, quote.end.line)}`;
    case "pr_diff": {
      const from = sideName(quote.start.side);
      const range =
        quote.start.side === quote.end.side
          ? `${from} ${lines(quote.start.line, quote.end.line)}`
          : `${from} ${quote.start.line} 行目〜${sideName(quote.end.side)} ${quote.end.line} 行目`;
      return `PR の差分 ${quote.path} ${range} (${quote.commit.slice(0, 7)})`;
    }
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
