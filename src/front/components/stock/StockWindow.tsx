import { useContext, useMemo, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: ストック一覧のキーを登録し閉じると解除する
import { useEffect } from "react";
import type { PublishResponse } from "../../../shared/api/pr";
import { firstKeys } from "../../buffer/hints";
import { BufferControllerContext, type BufferController } from "../../buffer/controller";
import type { StockItem } from "../../../shared/stock";
import { destinationName } from "../../../shared/agent";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { StockSession } from "../../lib/stock/session";
import { ItemWindow } from "../../items/ItemWindow";
import {
  StockBand,
  StockItemBody,
  StockItemHead,
  StockItemQuote,
  StockItemStale,
  firstLine,
  staleNotice,
  stockItemBody,
  stockItemKindLabel,
  stockItemMark,
  stockItemPosition,
} from "./stock-item-parts";

export const stockView = "stock-list";
export type PublishStock = (ids: string[]) => Promise<PublishResponse | undefined>;

function stockItemLines(
  item: StockItem,
  cursor: boolean,
  jump: (this: void, item: StockItem) => void | Promise<void>,
): LineInfo[] {
  const open = () => jump(item);
  return [
    {
      kind: "row",
      id: item.id,
      text: `${stockItemMark(item)} ${stockItemKindLabel(item)} ${stockItemPosition(item)} ${stockItemBody(item)} ${firstLine(item.quote.text)}`,
      node: () => <StockItemHead item={item} cursor={cursor} />,
      open,
    },
    {
      kind: "text",
      text: stockItemBody(item),
      unplaceable: true,
      node: () => <StockItemBody item={item} />,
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
  ];
}

export function StockWindow({
  stock,
  title,
  jump,
  publication,
  showSentInstructions = false,
}: {
  stock: StockSession;
  title: string;
  jump(this: void, item: StockItem): void | Promise<void>;
  publication?: { controller: BufferController; publish: PublishStock };
  showSentInstructions?: boolean;
}) {
  const state = useSyncExternalStore(stock.subscribe, stock.snapshot, stock.snapshot);
  const owner = useContext(BufferControllerContext)!;
  const bindings = useSyncExternalStore(owner.subscribe, owner.bindingSnapshot);
  useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const cursorId = owner.windowPosition("right")?.id;
  const rightView = owner.right.current?.view;
  const controller = publication?.controller;
  const publish = publication?.publish;
  useEffect(() => {
    if (!controller || !publish) return;
    let dismiss: (() => void) | undefined;
    let pending = false;
    const unregister = controller.actions.register({
      name: "stock.publish",
      label: "PR のレビューコメントを GitHub に投稿する",
      group: "質問と指示",
      where: "ストックの一覧",
      views: [stockView],
      range: true,
      run(context) {
        if (pending || controller.right.current?.target !== stock.id) return;
        const rows = controller.windowLines(context.window);
        const selected = context.selection?.ranges.map(({ line }) => rows[line]) ??
          context.selectedLines ?? [rows[context.line]];
        const ids = new Set(
          selected.flatMap((line) => (line?.kind === "row" && line.id ? [line.id] : [])),
        );
        const instructions = stock
          .snapshot()
          .items.filter((item) => ids.has(item.id) && item.kind === "instruction");
        if (!instructions.length) return controller.notify("投稿する指示を選んでください", "error");
        if (ids.size > 50) return controller.notify("一度に投稿できるのは 50 件までです", "error");
        const opening = controller.screenOpening();
        const right = controller.right.openingRevision();
        dismiss = controller.confirm(
          `選んだ指示 ${instructions.length} 件を、PR のレビューコメントとして GitHub に投稿しますか?`,
          context,
          async () => {
            if (
              opening !== controller.screenOpening() ||
              right !== controller.right.openingRevision()
            )
              return;
            pending = true;
            try {
              const result = await publish([...ids]);
              if (!result) return;
              await stock.load("stock");
              if (result.skipped.length && opening === controller.screenOpening())
                controller.notify(`${result.skipped.length} 件を飛ばしました`);
            } finally {
              pending = false;
            }
          },
        );
      },
    });
    return () => {
      dismiss?.();
      unregister();
    };
  }, [controller, publish, stock]);
  const lines = useMemo(() => {
    const items = state.items.filter((item) => item.state === "stocked");
    const questions = items.filter((item) => item.kind === "question").length;
    const visible = showSentInstructions
      ? state.items.filter(
          (item) =>
            item.state === "stocked" || (item.kind === "instruction" && item.state === "sent"),
        )
      : items;
    const rows: LineInfo[] = [];
    if (items.length && !state.errors.stock && state.loaded.stock)
      rows.push({
        kind: "note",
        text: `ストック ${items.length} 件 ? 質問 ${questions} ! 指示 ${items.length - questions}`,
        unplaceable: true,
        node: () => <StockBand stockSize={items.length} questions={questions} />,
      });
    const cursorItem = visible.find((item) => item.id === cursorId);
    for (const item of visible) {
      rows.push(...stockItemLines(item, item === cursorItem, jump));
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
    else if (!visible.length) {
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
  }, [state, stock, title, jump, showSentInstructions, bindings, cursorId, rightView]);
  return (
    <Frame title={`ストック: ${title}`} side="right">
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
