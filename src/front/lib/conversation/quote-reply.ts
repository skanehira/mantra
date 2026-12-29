export const MAX_QUOTE_CHARACTERS = 20_000;
export const MAX_REPLY_CHARACTERS = 100_000;

export const QUOTE_TOO_LONG_MESSAGE = "選んだ範囲が長すぎます。20,000 文字以内で選んでください";
export const REPLY_TOO_LONG_MESSAGE =
  "引用を入れると本文が 100,000 文字を超えます。書きかけを短くしてから引用してください";
export const NO_QUOTE_MESSAGE = "この行には引用を付けられません";

export type QuoteReplyFailure = "empty_quote" | "quote_too_long" | "reply_too_long";
export type QuoteReplyResult =
  | { ok: true; text: string }
  | { ok: false; reason: QuoteReplyFailure };

export function stripLeadingQuote(draft: string): string {
  const lines = draft.split("\n");
  let index = 0;
  while (index < lines.length && lines[index].startsWith(">")) index++;
  if (index > 0 && lines[index] === "") index++;
  return lines.slice(index).join("\n");
}

export function quoteReply(quote: string, draft: string): QuoteReplyResult {
  if (quote.trim() === "") return { ok: false, reason: "empty_quote" };
  if (Array.from(quote).length > MAX_QUOTE_CHARACTERS)
    return { ok: false, reason: "quote_too_long" };
  const quoted = quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const body = stripLeadingQuote(draft);
  const text = body.trim() === "" ? `${quoted}\n\n` : `${quoted}\n\n${body}`;
  if (Array.from(text).length > MAX_REPLY_CHARACTERS)
    return { ok: false, reason: "reply_too_long" };
  return { ok: true, text };
}
