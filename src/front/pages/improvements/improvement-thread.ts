import type { ImprovementItemView, ImprovementQuote } from "../../../shared/api/improvements";
import type { LineInfo } from "../../buffer/line";
import { commentAuthor, quoteHeading, threadEmptyMessage } from "../../lib/improvement-words";

const QUOTE_SHOWN = 5;

export function quoteCardLines(input: {
  commentId: string;
  quote: ImprovementQuote;
  jump?: (quote: ImprovementQuote) => void;
}): LineInfo[] {
  const { commentId, quote, jump } = input;
  const lines: LineInfo[] = [
    {
      kind: "note",
      text: quoteHeading(quote),
      id: `quote-head:${commentId}`,
      ...(jump ? { inlineButton: { label: "元の箇所へ", run: () => jump(quote) } } : {}),
    },
  ];
  quote.lines.slice(0, QUOTE_SHOWN).forEach((text, index) => {
    lines.push({ kind: "note", text, id: `quote-body:${commentId}:${index}` });
  });
  if (quote.lines.length > QUOTE_SHOWN)
    lines.push({
      kind: "note",
      text: `…ほか ${quote.lines.length - QUOTE_SHOWN} 行`,
      id: `quote-more:${commentId}`,
    });
  return lines;
}

export function buildThreadLines(input: {
  item: ImprovementItemView;
  formatTime: (at: number) => string;
  jumpQuote?: (quote: ImprovementQuote) => void;
}): LineInfo[] {
  const { item, formatTime, jumpQuote } = input;
  const lines: LineInfo[] = [];
  for (const comment of item.comments) {
    lines.push({
      kind: "speaker",
      text: commentAuthor(comment.author),
      id: `thread:${comment.id}:speaker`,
    });
    lines.push({
      kind: "text",
      text: formatTime(comment.createdAt),
      tone: "muted",
      id: `thread:${comment.id}:time`,
    });
    if (comment.author === "ai" && comment.changedDiff)
      lines.push({
        kind: "text",
        text: "差分を変えました",
        tone: "done",
        id: `thread:${comment.id}:changed`,
      });
    if (comment.author === "developer" && comment.quote)
      lines.push(
        ...quoteCardLines({ commentId: comment.id, quote: comment.quote, jump: jumpQuote }),
      );
    comment.body.split("\n").forEach((text, index) => {
      lines.push({
        kind: "text",
        text,
        ...(comment.failed ? { tone: "wait" as const } : {}),
        id: `thread:${comment.id}:body:${index}`,
      });
    });
  }
  if (item.replying)
    lines.push({
      kind: "text",
      text: "◌ AI が返信しています…",
      tone: "doing",
      status: true,
      id: "thread:replying",
    });
  else if (item.comments.length === 0)
    lines.push({ kind: "note", text: threadEmptyMessage(), id: "thread:empty" });
  return lines;
}
