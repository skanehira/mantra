import { useContext, useMemo, useSyncExternalStore } from "react";
import { firstKeys } from "../../buffer/hints";
import { BufferControllerContext } from "../../buffer/controller";
import type { StockItem } from "../../../shared/stock";
import { destinationName } from "../../../shared/agent";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { StockSession } from "../../lib/stock/session";
import { remainingLines } from "../../lib/stock/excerpt";
import { ItemWindow } from "../../items/ItemWindow";
import {
  StockBand,
  StockHeaderButtons,
  StockItemBody,
  StockItemHead,
  StockItemMore,
  StockItemQuote,
  StockItemStale,
  firstLine,
  staleNotice,
  stockItemExcerpt,
  stockItemHeadText,
  stockItemMore,
} from "./stock-item-parts";

export const stockView = "stock-list";

function stockItemLines(
  item: StockItem,
  cursor: boolean,
  openItem: (this: void, item: StockItem) => void,
): LineInfo[] {
  const open = () => openItem(item);
  const remaining = remainingLines(item.quote.text, item.text);
  const head = stockItemHeadText(item);
  return [
    {
      kind: "row",
      id: item.id,
      text: head,
      ariaLabel: head,
      node: () => <StockItemHead item={item} cursor={cursor} />,
      open,
    },
    {
      kind: "note",
      text: firstLine(item.quote.text),
      unplaceable: true,
      node: () => <StockItemQuote item={item} />,
      open,
    },
    ...(item.stale
      ? [
          {
            kind: "note" as const,
            text: staleNotice,
            unplaceable: true as const,
            node: () => <StockItemStale />,
            open,
          },
        ]
      : []),
    {
      kind: "text",
      text: stockItemExcerpt(item),
      unplaceable: true,
      node: () => <StockItemBody item={item} />,
      open,
    },
    ...(remaining > 0
      ? [
          {
            kind: "note" as const,
            text: stockItemMore(remaining),
            unplaceable: true as const,
            node: () => <StockItemMore count={remaining} />,
            open,
          },
        ]
      : []),
  ];
}

export function StockWindow({
  stock,
  title,
  openItem,
}: {
  stock: StockSession;
  title: string;
  openItem(this: void, item: StockItem): void;
}) {
  const state = useSyncExternalStore(stock.subscribe, stock.snapshot, stock.snapshot);
  const owner = useContext(BufferControllerContext)!;
  const bindings = useSyncExternalStore(owner.subscribe, owner.bindingSnapshot);
  useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const cursorId = owner.windowPosition("right")?.id;
  const rightView = owner.right.current?.view;
  const lines = useMemo(() => {
    const items = state.items.filter((item) => item.state === "stocked");
    const questions = items.filter((item) => item.kind === "question").length;
    const rows: LineInfo[] = [];
    if (items.length && !state.errors.stock && state.loaded.stock)
      rows.push({
        kind: "note",
        text: `ストック ${items.length} 件 ? 質問 ${questions} ! 指示 ${items.length - questions}`,
        unplaceable: true,
        node: () => <StockBand stockSize={items.length} questions={questions} />,
      });
    const cursorItem = items.find((item) => item.id === cursorId);
    for (const item of items) {
      rows.push(...stockItemLines(item, item === cursorItem, openItem));
      if (item === cursorItem && item.state === "stocked" && rightView === stockView)
        rows.push(
          {
            kind: "menu",
            text: "編集",
            cols: ["編集", "入力欄が開く"],
            id: item.id,
            action: "item.edit",
            group: `stock-item:${item.id}`,
            skip: true,
          },
          {
            kind: "menu",
            text: "削除",
            cols: ["削除", "削除して u で戻せる"],
            id: item.id,
            action: "item.delete",
            group: `stock-item:${item.id}`,
            skip: true,
          },
        );
    }
    if (state.errors.stock) rows.push({ kind: "note", text: firstLine(state.errors.stock) });
    else if (!state.loaded.stock) rows.push({ kind: "skeleton", text: "読み込み中" });
    else if (!items.length) {
      const question = firstKeys(bindings, "visual", "stock.question");
      const instruction = firstKeys(bindings, "visual", "stock.instruct");
      const hints = [
        question && `${question} で質問`,
        instruction && `${instruction} で指示`,
      ].filter(Boolean);
      rows.push({ kind: "note", text: "この会話のストックはありません。" });
      if (hints.length)
        rows.push({ kind: "note", text: `箇所を選び、${hints.join("、")}を書きます。` });
    }
    const destination = state.destination ?? {};
    const agent = destination.agent
      ? destinationName(destination.agent, destination.apiProvider)
      : undefined;
    if (items.length)
      rows.push(
        { kind: "section", text: `送る (送り先: ${title}${agent ? ` / ${agent}` : ""})` },
        {
          kind: "menu",
          text: `全部送る (${items.length} 件)`,
          id: "stock.send.all",
          open: () => stock.send("all", destination),
          main: true,
          group: "stock-send",
        },
        {
          kind: "menu",
          text: `質問だけ送る (${questions} 件)`,
          id: "stock.send.questions",
          open: () => stock.send("questions", destination),
          group: "stock-send",
        },
        {
          kind: "menu",
          text: `指示だけ送る (${items.length - questions} 件)`,
          id: "stock.send.instructions",
          open: () => stock.send("instructions", destination),
          group: "stock-send",
        },
      );
    return rows;
  }, [state, stock, title, openItem, bindings, cursorId, rightView]);
  return (
    <Frame
      title={`ストック: ${title}`}
      side="right"
      aside={<StockHeaderButtons controller={owner} />}
    >
      <ItemWindow
        side="right"
        viewName={stockView}
        lines={lines}
        placement={state.placement}
        ready={state.loaded.stock || state.errors.stock !== undefined}
        onReady={() => {}}
      />
    </Frame>
  );
}
