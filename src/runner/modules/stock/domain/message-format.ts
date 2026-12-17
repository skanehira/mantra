import { formatStockItem, type StockMessageItem } from "../../../../shared/stock-message";

export {
  formatStockInstructions,
  formatStockItem,
  type StockMessageItem,
} from "../../../../shared/stock-message";

const activeNotice =
  "(元の会話の AI は、このスレッドを始めた時点で作業を続けています。記録で中断と出ているツールの呼び出しは、元の会話で動いています。やり直さないでください。ファイルは元の会話と共有しています。)";

export function formatThreadQuestion(
  item: StockMessageItem & { images?: readonly string[] },
  parentActive: boolean,
): string {
  const body =
    item.text.length > 0 || !item.images?.length
      ? `次の箇所について質問です。\n\n${formatStockItem(item)}`
      : `次の箇所について、画像について質問です。\n\n${formatStockItem(item)}`;
  return parentActive ? `${activeNotice}\n\n${body}` : body;
}
