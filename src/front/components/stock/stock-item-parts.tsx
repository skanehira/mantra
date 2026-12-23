import type { StockItem } from "../../../shared/stock";
import type { BufferController } from "../../buffer/controller";
import { resolveHints } from "../../buffer/hints";
import { excerpt } from "../../lib/stock/excerpt";
import { quoteSummary } from "../../lib/stock/quote";
import { MarkdownInline } from "../../items/MarkdownBlock";

export const stockItemKindLabel = (item: Pick<StockItem, "kind">) =>
  item.kind === "question" ? "質問" : "指示";

export const stockItemMark = (item: Pick<StockItem, "kind">) =>
  item.kind === "question" ? "?" : "!";

export const firstLine = (value: string) => value.split(/\r?\n/, 1)[0];

export const stockItemBody = (item: Pick<StockItem, "text">) => item.text || "（本文なし）";

export const stockItemExcerpt = (item: Pick<StockItem, "text">) =>
  excerpt(item.text) || "（本文なし）";

export const stockItemMore = (count: number) => `… 残り ${count} 行 (Enter で開く)`;

export const staleNotice = "箇所が古くなっています (保存した引用の文を出しています)";

export function stockItemPosition(item: Pick<StockItem, "quote">): string {
  return quoteSummary(item.quote);
}

export function stockItemHeadText(item: Pick<StockItem, "kind" | "quote" | "text">): string {
  return `${stockItemMark(item)} ${stockItemKindLabel(item)} ${stockItemPosition(item)} ${firstLine(item.quote.text)} ${stockItemBody(item)}`;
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

export function StockItemQuote({ item }: { item: StockItem }) {
  return (
    <p className="m-0 truncate border-l-2 border-line pl-2 text-[12px] leading-[18px] text-muted">
      {firstLine(item.quote.text)}
    </p>
  );
}

export function StockItemBody({ item }: { item: Pick<StockItem, "text"> }) {
  const text = excerpt(item.text);
  return (
    <p className="m-0 line-clamp-2 text-[13px] leading-5 font-medium text-ink [overflow-wrap:anywhere]">
      {text ? <MarkdownInline source={text} /> : <span className="text-muted">（本文なし）</span>}
    </p>
  );
}

export function StockItemMore({ count }: { count: number }) {
  return <p className="m-0 text-[12px] leading-[18px] text-muted">{stockItemMore(count)}</p>;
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

export function StockHeaderButtons({ controller }: { controller: BufferController }) {
  const button = (action: "view.prev" | "right.close", label: string) => {
    const hint = resolveHints([[action, label]], controller.entries(), controller.actions)[0];
    return (
      <button
        type="button"
        tabIndex={-1}
        className="grid grid-cols-[minmax(0,1fr)_auto] rounded px-1.5 py-0.5 hover:bg-raised"
        onClick={() => {
          if (controller.searchingItems("right")) controller.closeCommand();
          if (action === "view.prev") controller.previousRight();
          else controller.closeRight();
        }}
      >
        {hint ? (
          <span className="mr-1 truncate font-mono text-ink" title={hint[0]}>
            {hint[0]}
          </span>
        ) : null}
        <span className="col-start-2">{label}</span>
      </button>
    );
  };
  return (
    <span className="grid grid-flow-col auto-cols-[minmax(0,max-content)] items-center font-normal whitespace-nowrap">
      {controller.right.state().stack.length > 0 ? button("view.prev", "戻る") : null}
      {button("right.close", "閉じる")}
    </span>
  );
}
