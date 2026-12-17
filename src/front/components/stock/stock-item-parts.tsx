import type { StockItem } from "../../../shared/stock";
import { quoteSummary } from "../../lib/stock/quote";

export const stockItemKindLabel = (item: Pick<StockItem, "kind" | "state">) =>
  item.state === "sent" ? "送った指示" : item.kind === "question" ? "質問" : "指示";

export const stockItemMark = (item: Pick<StockItem, "kind" | "state">) =>
  item.state === "sent" ? "→" : item.kind === "question" ? "?" : "!";

export const firstLine = (value: string) => value.split(/\r?\n/, 1)[0];

export const stockItemBody = (item: Pick<StockItem, "text">) => item.text || "（本文なし）";

export const staleNotice = "箇所が古くなっています (保存した引用の文を出しています)";

export function stockItemPosition(item: Pick<StockItem, "quote" | "githubCommentUrl">): string {
  return quoteSummary(item.quote) + (item.githubCommentUrl ? "  GitHub に投稿済み" : "");
}

export function StockItemHead({ item, cursor = false }: { item: StockItem; cursor?: boolean }) {
  const question = item.kind === "question";
  const tone = question ? "var(--color-accent)" : "var(--color-ink)";
  const pill = question
    ? {
        color: "var(--color-accent)",
        background: "color-mix(in srgb, var(--color-accent) 11%, transparent)",
      }
    : {
        color: "var(--color-ink)",
        background: cursor ? "var(--color-line)" : "var(--color-raised)",
      };
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[12px] leading-[18px]">
      <span
        aria-hidden="true"
        className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded font-mono text-[11px] font-bold"
        style={pill}
      >
        {stockItemMark(item)}
      </span>
      <span className="shrink-0 text-[11px]" style={{ color: tone }}>
        {stockItemKindLabel(item)}
      </span>
      <span className="ml-auto min-w-0 truncate font-mono text-[11px] text-muted">
        {stockItemPosition(item)}
      </span>
    </div>
  );
}

export function StockItemBody({ item }: { item: StockItem }) {
  return (
    <p className="m-0 text-[13px] leading-5 font-bold text-ink [overflow-wrap:anywhere]">
      {stockItemBody(item)}
    </p>
  );
}

export function StockItemQuote({ item }: { item: StockItem }) {
  return (
    <p className="m-0 truncate border-l-2 border-line pl-2 text-[12px] leading-[18px] text-muted">
      {firstLine(item.quote.text)}
    </p>
  );
}

export function StockItemStale() {
  return <p className="m-0 text-[11px] font-bold text-wait">{staleNotice}</p>;
}

export function StockBand({ stockSize, questions }: { stockSize: number; questions: number }) {
  return (
    <div className="flex h-8 items-center justify-between gap-2">
      <span className="text-[12px] font-bold text-muted">ストック {stockSize} 件</span>
      <span className="inline-flex items-baseline gap-2.5 font-mono text-[12px] font-bold whitespace-nowrap">
        <span className="text-accent">? 質問 {questions}</span>
        <span className="text-ink">! 指示 {stockSize - questions}</span>
      </span>
    </div>
  );
}
