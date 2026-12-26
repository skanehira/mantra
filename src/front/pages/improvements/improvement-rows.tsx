import { Fragment, type ReactNode } from "react";
import { adoptLabel, commentAuthor } from "../../lib/improvement-words";
import type { ImprovementCard } from "./improvement-buffer";
import { Spinner } from "./improvement-panels";

export type Highlight = (text: string) => ReactNode;

const buttonClass =
  "inline-flex min-h-[30px] items-center justify-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1 text-[13px] font-medium hover:border-accent hover:bg-ground disabled:opacity-40";

function inlineMarkdown(text: string, highlight: Highlight): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`"))
      return (
        <code key={index} className="rounded bg-raised px-1 font-mono text-[12px]">
          {highlight(part.slice(1, -1))}
        </code>
      );
    if (part.startsWith("**") && part.endsWith("**"))
      return <strong key={index}>{highlight(part.slice(2, -2))}</strong>;
    return <Fragment key={index}>{highlight(part)}</Fragment>;
  });
}

function MarkdownText({ text, highlight }: { text: string; highlight: Highlight }) {
  return (
    <div className="whitespace-pre-wrap text-[13px] leading-6">
      {inlineMarkdown(text, highlight)}
    </div>
  );
}

function stateBadgeClass(tone: ImprovementCard["state"]["tone"], adopted: boolean) {
  const border = adopted ? "border-done" : "border-line";
  switch (tone) {
    case "done":
      return `${border} text-done`;
    case "doing-strong":
      return `${border} font-bold text-doing`;
    case "doing":
      return `${border} text-doing`;
    case "wait-strong":
      return `${border} font-bold text-wait`;
    default:
      return `${border} text-muted`;
  }
}

export function ImprovementSection({
  card,
  open,
  selectedStop,
  active,
  replyOpen,
  rejectOpen,
  rejectText,
  highlight,
  formatTime,
  onSelect,
  onToggleThread,
  onExpand,
  onAdopt,
  onReject,
  onReply,
  onSubmitReject,
  onCancelReject,
}: {
  card: ImprovementCard;
  open: boolean;
  selectedStop: number | null;
  active: boolean;
  replyOpen: boolean;
  rejectOpen: boolean;
  rejectText: string;
  highlight: Highlight;
  formatTime: (at: number) => string;
  onSelect: (stopIndex: number) => void;
  onToggleThread: (itemId: string) => void;
  onExpand: (itemId: string) => void;
  onAdopt: () => void;
  onReject: () => void;
  onReply: () => void;
  onSubmitReject: () => void;
  onCancelReject: () => void;
}) {
  const here = (stop: number | null) =>
    stop !== null && selectedStop === stop && active
      ? "outline outline-2 outline-accent -outline-offset-2"
      : "";
  const current = (stop: number | null) =>
    stop !== null && selectedStop === stop ? "true" : undefined;
  const { improvement, item } = card;
  const location =
    improvement.source === "criteria"
      ? card.target.note
      : improvement.branch
        ? `${card.target.note} の ${improvement.branch} ブランチ`
        : card.target.note;
  const cautions = item.cautions.filter(([label]) => !item.why.includes(label));
  const threadStop = card.stopIndex.thread;
  return (
    <section data-improvement-item={item.id}>
      <div
        data-diff-stop={card.stopIndex.item}
        aria-current={current(card.stopIndex.item)}
        onClick={() => onSelect(card.stopIndex.item)}
        className={`rounded-t-lg border border-line bg-raised px-4 py-3 ${here(card.stopIndex.item)}`}
      >
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
          <h3 className="text-[15px] leading-6 font-bold">{highlight(improvement.title)}</h3>
          <span
            className={`ml-auto shrink-0 rounded border px-2 py-0.5 text-[12px] ${stateBadgeClass(card.state.tone, card.adopted)}`}
          >
            {highlight(card.state.text)}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
          <span>{highlight(card.target.full)}</span>
          <span>{highlight(location)}</span>
          <span className="font-mono">{highlight(item.path)}</span>
          <span>{highlight(card.fileChange)}</span>
          {item.loosensVerification ? (
            <span className="rounded border border-wait px-1.5 leading-5 font-bold text-wait">
              検証を緩める変更を含む
            </span>
          ) : null}
          {item.replying ? <span className="text-doing">AI が返信しています</span> : null}
        </div>
      </div>
      <div className="overflow-hidden border border-t-0 border-line bg-surface">
        <div data-diff-scroll={item.id} className="overflow-x-auto font-mono text-[12px] leading-6">
          <div className="w-max min-w-full">
            {card.binary && card.stopIndex.binary !== null ? (
              <div
                data-diff-stop={card.stopIndex.binary}
                aria-current={current(card.stopIndex.binary)}
                onClick={() => onSelect(card.stopIndex.binary!)}
                className={`flex px-3 py-1.5 font-sans text-[13px] text-muted ${here(card.stopIndex.binary)}`}
              >
                バイナリのため差分を出しません
              </div>
            ) : (
              card.rows.map((row) => (
                <div
                  key={row.id}
                  data-diff-row=""
                  data-diff-stop={row.stopIndex}
                  aria-current={current(row.stopIndex)}
                  onClick={() => onSelect(row.stopIndex)}
                  className={`flex ${
                    row.kind === "add" ? "bg-add" : row.kind === "del" ? "bg-del" : ""
                  } ${here(row.stopIndex)}`}
                >
                  <span className="w-[3rem] shrink-0 pr-2 text-right text-muted select-none">
                    {row.lineNo ?? ""}
                  </span>
                  <span className="pr-3 whitespace-pre">{highlight(row.display)}</span>
                </div>
              ))
            )}
            {card.stopIndex.more !== null ? (
              <button
                type="button"
                data-diff-stop={card.stopIndex.more}
                aria-current={current(card.stopIndex.more)}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(card.stopIndex.more!);
                  onExpand(item.id);
                }}
                className={`w-full text-left px-3 py-1 font-sans text-accent hover:bg-raised ${here(card.stopIndex.more)}`}
              >
                残り {card.hiddenCount} 行を開く (Enter)
              </button>
            ) : null}
          </div>
        </div>
        <div
          data-diff-stop={threadStop}
          aria-current={current(threadStop)}
          onClick={() => onSelect(threadStop)}
          className={`border-t border-line p-3 ${here(threadStop)}`}
        >
          <div
            className={`overflow-hidden rounded-lg border bg-surface ${card.adopted ? "border-done" : "border-line"}`}
          >
            <button
              type="button"
              data-thread-toggle=""
              aria-expanded={open}
              onClick={(event) => {
                event.stopPropagation();
                onSelect(threadStop);
                onToggleThread(item.id);
              }}
              className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-raised"
            >
              <span className="text-[12px] text-accent">{open ? "▾" : "▸"}</span>
              <span className="text-[12px] font-bold text-accent">{card.range || "この範囲"}</span>
              <span className="text-[13px] font-bold">
                変更背景
                {item.comments.length > 0 ? `・コメント ${item.comments.length} 件` : ""}
              </span>
              <span className="text-[12px] text-muted">{open ? "Enter 閉じる" : "Enter 開く"}</span>
              {card.adopted ? (
                <span className="ml-auto rounded border border-done px-1.5 text-[12px] leading-5 font-bold text-done">
                  採用済み
                </span>
              ) : null}
            </button>
            {open ? (
              <div className="border-t border-line">
                <div className="border-b border-line p-3">
                  <MarkdownText text={item.why} highlight={highlight} />
                  {cautions.length > 0 ? (
                    <div className="mt-1 text-[12px] text-wait">
                      {cautions.map(([label]) => label).join(" / ")}
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-col gap-2 p-3">
                  {item.comments.length === 0 ? (
                    <p className="text-[13px] text-muted">
                      まだコメントはありません。この行範囲について質問や直したい点を書くと、AI
                      が返信します
                    </p>
                  ) : (
                    item.comments.map((comment) => (
                      <div
                        key={comment.id}
                        data-comment=""
                        role="group"
                        aria-label={`${commentAuthor(comment.author)} ${formatTime(comment.createdAt)}`}
                        className={`rounded-md border border-line p-3 ${
                          comment.author === "developer" ? "bg-raised" : "bg-surface"
                        }`}
                      >
                        <p className="flex flex-wrap items-center gap-x-2 text-[12px]">
                          <span
                            className={`font-bold ${
                              comment.author === "developer" ? "text-accent" : "text-ink"
                            }`}
                          >
                            {commentAuthor(comment.author)}
                          </span>
                          <span className="text-muted">{formatTime(comment.createdAt)}</span>
                          {comment.changedDiff ? (
                            <span className="rounded border border-accent px-1.5 leading-5 text-accent">
                              差分を変えました
                            </span>
                          ) : null}
                        </p>
                        <p
                          className={`mt-1 text-[14px] leading-6 whitespace-pre-wrap ${
                            comment.failed ? "text-wait" : ""
                          }`}
                        >
                          {inlineMarkdown(comment.body, highlight)}
                        </p>
                      </div>
                    ))
                  )}
                  {item.replying ? (
                    <p
                      role="status"
                      className="inline-flex items-center gap-2 text-[13px] text-doing"
                    >
                      <Spinner />
                      AI が返信しています…
                    </p>
                  ) : null}
                  {rejectOpen ? (
                    <div
                      data-reject-panel=""
                      className="rounded-md border border-wait bg-surface p-3"
                    >
                      <p className="text-[13px] font-bold text-wait">この変更を却下する</p>
                      <p className="text-[12px] text-muted">
                        書いた理由は改善案に残り、改善案を作る基準を見直すのに使います
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={rejectText.trim() === ""}
                          className={buttonClass}
                          onClick={onSubmitReject}
                        >
                          却下する
                        </button>
                        <button type="button" className={buttonClass} onClick={onCancelReject}>
                          やめる
                        </button>
                        {rejectText.trim() === "" ? (
                          <span className="text-[12px] text-muted">理由を書くと却下できます</span>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {replyOpen ? (
                    <p className="text-[12px] text-muted">
                      下の入力欄に書きます。Normal の Enter で送る、Esc で入力を閉じる
                    </p>
                  ) : null}
                  {card.operable && !rejectOpen ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-diff-stop={card.stopIndex.adopt ?? undefined}
                        aria-current={current(card.stopIndex.adopt)}
                        className={`${buttonClass} ${card.adopted ? "border-done text-done" : ""} ${here(card.stopIndex.adopt)}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (card.stopIndex.adopt !== null) onSelect(card.stopIndex.adopt);
                          onAdopt();
                        }}
                      >
                        {adoptLabel(item)}
                      </button>
                      <button
                        type="button"
                        data-diff-stop={card.stopIndex.reject ?? undefined}
                        aria-current={current(card.stopIndex.reject)}
                        className={`${buttonClass} ${here(card.stopIndex.reject)}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (card.stopIndex.reject !== null) onSelect(card.stopIndex.reject);
                          onReject();
                        }}
                      >
                        却下する
                      </button>
                      {replyOpen ? null : (
                        <button
                          type="button"
                          data-diff-stop={card.stopIndex.reply ?? undefined}
                          aria-current={current(card.stopIndex.reply)}
                          className={`${buttonClass} ${here(card.stopIndex.reply)}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (card.stopIndex.reply !== null) onSelect(card.stopIndex.reply);
                            onReply();
                          }}
                        >
                          返信する
                        </button>
                      )}
                      <span className="text-[12px] text-muted">a 採用　x 却下　i 返信</span>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
