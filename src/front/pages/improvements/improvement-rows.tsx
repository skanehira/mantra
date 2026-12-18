import type { ImprovementItemView } from "../../../shared/api/improvements";
import { adoptLabel, canOperateItem, rangeText } from "../../lib/improvement-words";

export function ItemActionBar({
  item,
  onAdopt,
  onReject,
  onReply,
  replyingPrompt,
}: {
  item: ImprovementItemView | null;
  onAdopt: () => void;
  onReject: () => void;
  onReply: () => void;
  replyingPrompt: boolean;
}) {
  if (!item) return null;
  const operable = canOperateItem(item);
  return (
    <div className="relative z-10 flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-2 text-[12px]">
      <span className="font-mono text-muted">{item.path}</span>
      <span className="text-muted">{rangeText(item.range)}</span>
      {item.replying ? <span className="text-doing">AI が返信しています</span> : null}
      {operable ? (
        <>
          <button
            type="button"
            className={`rounded border border-line px-2 py-1 ${item.state === "adopted" ? "border-done text-done" : ""}`}
            onClick={onAdopt}
          >
            {adoptLabel(item)}
          </button>
          <button type="button" className="rounded border border-line px-2 py-1" onClick={onReject}>
            却下する
          </button>
          <button type="button" className="rounded border border-line px-2 py-1" onClick={onReply}>
            返信する
          </button>
          {replyingPrompt ? (
            <span className="text-muted">下の入力欄にコメントを書いてください</span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
