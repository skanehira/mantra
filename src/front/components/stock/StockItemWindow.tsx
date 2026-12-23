import { useMemo, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 対象の件が stocked でなくなったら、読み込みの後で一覧へ戻る
import { useEffect } from "react";
import type { Quote, StockItem } from "../../../shared/stock";
import type { BufferController } from "../../buffer/controller";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import { ItemWindow } from "../../items/ItemWindow";
import type { StockSession } from "../../lib/stock/session";
import {
  StockHeaderButtons,
  StockItemHead,
  firstLine,
  staleNotice,
  stockItemHeadText,
} from "./stock-item-parts";

export const stockItemView = "stock-item";

export class StockQuoteOpen {
  private listeners = new Set<() => void>();
  private state = { id: "", open: false };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = (id: string) => this.state.id === id && this.state.open;
  set(id: string, open: boolean): void {
    if (this.state.id === id && this.state.open === open) return;
    this.state = { id, open };
    this.listeners.forEach((listener) => listener());
  }
  reset(): void {
    if (this.state.id === "" && !this.state.open) return;
    this.state = { id: "", open: false };
    this.listeners.forEach((listener) => listener());
  }
}

function StockDetailQuote({
  item,
  lines,
  folded,
}: {
  item: StockItem;
  lines: readonly string[];
  folded: boolean;
}) {
  return (
    <div className="rounded-md bg-ground px-2.5 py-2">
      <div className="mb-1 text-[12px] text-muted">引用元</div>
      <p className="m-0 border-l-2 border-line pl-2 text-[13px] leading-[22px] whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
        {lines.join("\n")}
      </p>
      {folded ? (
        <p className="m-0 mt-1 text-[12px] leading-[18px] text-muted">
          … 残り {item.quote.text.split(/\r?\n/).length - 2} 行 (zo で開く)
        </p>
      ) : null}
      {item.stale ? (
        <p className="m-0 mt-1 text-[11px] font-bold text-wait">{staleNotice}</p>
      ) : null}
    </div>
  );
}

export function StockItemWindow({
  stock,
  id,
  parent,
  title,
  controller,
  jump,
  missing,
  quoteOpen,
}: {
  stock: StockSession;
  id: string;
  parent: string;
  title: string;
  controller: BufferController;
  jump(this: void, quote: Quote): Promise<void> | undefined;
  missing(this: void, id: string, parent: string): void;
  quoteOpen: StockQuoteOpen;
}) {
  const state = useSyncExternalStore(stock.subscribe, stock.snapshot, stock.snapshot);
  useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const open = useSyncExternalStore(quoteOpen.subscribe, () => quoteOpen.snapshot(id));
  const item = state.items.find((entry) => entry.id === id && entry.state === "stocked");
  const ready = state.loaded.stock && !state.errors.stock;
  useEffect(() => {
    if (ready && !item) missing(id, parent);
  }, [ready, item, id, parent, missing]);
  const lines = useMemo((): LineInfo[] => {
    if (state.errors.stock)
      return [{ kind: "note", text: firstLine(state.errors.stock), unplaceable: true }];
    if (!state.loaded.stock) return [{ kind: "skeleton", text: "読み込み中" }];
    if (!item) return [];
    const head = stockItemHeadText(item);
    const openQuote = () => jump(item.quote) ?? Promise.resolve();
    const menu: LineInfo[] = [
      ...(item.quote.kind !== "terminal"
        ? [
            {
              kind: "menu" as const,
              text: "元の箇所へ",
              cols: ["元の箇所へ", "引用した箇所へ移る"],
              group: "stock-detail",
              skip: true as const,
              open: openQuote,
            },
          ]
        : []),
      {
        kind: "menu",
        text: "編集",
        cols: ["編集", "入力欄が開く"],
        group: "stock-detail",
        skip: true,
        action: "item.edit",
      },
      {
        kind: "menu",
        text: "削除",
        cols: ["削除", "削除して u で戻せる"],
        group: "stock-detail",
        skip: true,
        action: "item.delete",
      },
    ];
    const quoteLines = item.quote.text.split(/\r?\n/);
    const folded = quoteLines.length > 2 && !open;
    const shown = folded ? quoteLines.slice(0, 2) : quoteLines;
    const quoteLine: LineInfo = {
      kind: "note",
      text: item.quote.text,
      unplaceable: true,
      node: () => <StockDetailQuote item={item} lines={shown} folded={folded} />,
      open: openQuote,
    };
    const body: LineInfo[] = item.text
      ? item.text.split(/\r?\n/).map((text) => ({
          kind: "text" as const,
          text,
          markdown: true as const,
          unplaceable: true as const,
          id: `body:${item.id}`,
          seq: 0,
        }))
      : [
          {
            kind: "note",
            text: "（本文なし）",
            unplaceable: true,
            node: () => <p className="m-0 text-[13px] leading-[22px] text-muted">（本文なし）</p>,
          },
        ];
    return [
      {
        kind: "row",
        id: item.id,
        text: head,
        node: () => <StockItemHead item={item} />,
        open: openQuote,
      },
      ...menu,
      quoteLine,
      ...body,
    ];
  }, [state.errors.stock, state.loaded.stock, item, open, jump]);
  return (
    <Frame
      title={`ストック: ${title}`}
      side="right"
      aside={<StockHeaderButtons controller={controller} />}
    >
      <ItemWindow
        side="right"
        viewName={stockItemView}
        lines={lines}
        ready={state.loaded.stock || state.errors.stock !== undefined}
        restorePosition={false}
        onReady={() => {}}
      />
    </Frame>
  );
}
