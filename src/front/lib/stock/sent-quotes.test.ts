import { describe, expect, it } from "vite-plus/test";
import type { Quote } from "../../../shared/stock";
import type { Event } from "../conversation/types";
import {
  conversationQuoteHeading,
  sentQuoteRanges,
  shownQuoteLines,
  type SentQuoteItem,
} from "./sent-quotes";

const conversationQuote = (text: string, seq = 3): Quote => ({
  kind: "conversation",
  mode: "line",
  text,
  start: { seq, line: 0, col: 0 },
  end: { seq, line: 0, col: text.length },
});
const fileQuote = (text: string): Quote => ({
  kind: "file",
  mode: "line",
  text,
  path: "src/order/confirm.ts",
  start: { line: 5, col: 0 },
  end: { line: 6, col: 1 },
});
const item = (id: string, quote: Quote): SentQuoteItem => ({ id, quote, stale: false });

describe("sentQuoteRanges", () => {
  it("古い引用の注記が付いた位置の行も見出しにする", () => {
    const body = [
      "src/order/confirm.ts 5〜6 行目 (引用した時点の内容。いまのファイルとは違います)",
      "> a",
      "> b",
    ];
    const quoted = item("01", fileQuote("a\nb"));

    expect(sentQuoteRanges(body, [quoted])).toEqual([
      { item: quoted, head: 0, first: 1, count: 2 },
    ]);
  });

  it("位置の行が直前に無いファイルの引用は、見出しの行を足す範囲として返す", () => {
    const body = ["前置き", "> a", "> b"];
    const quoted = item("01", fileQuote("a\nb"));

    expect(sentQuoteRanges(body, [quoted])).toEqual([
      { item: quoted, head: null, first: 1, count: 2 },
    ]);
  });

  it("届いた並びが id の順と違っても、どの件も本文の先頭から探して見つける", () => {
    const body = ["> 後の件", "", "直して", "", "> 先の件", "", "これも"];
    const first = item("01", conversationQuote("先の件"));
    const second = item("02", conversationQuote("後の件"));

    expect(sentQuoteRanges(body, [first, second])).toEqual([
      { item: second, head: null, first: 0, count: 1 },
      { item: first, head: null, first: 4, count: 1 },
    ]);
  });

  it("同じ引用の文が 2 回出る発言では、id の順に前から当てる", () => {
    const body = ["> a", "", "1 つ目", "", "> a", "", "2 つ目"];
    const later = item("02", conversationQuote("a"));
    const earlier = item("01", conversationQuote("a"));

    expect(sentQuoteRanges(body, [later, earlier])).toEqual([
      { item: earlier, head: null, first: 0, count: 1 },
      { item: later, head: null, first: 4, count: 1 },
    ]);
  });

  it("本文に見つからない件は範囲に含めない", () => {
    expect(
      sentQuoteRanges(["> 別の文", "", "直して"], [item("01", conversationQuote("a"))]),
    ).toEqual([]);
  });
});

describe("conversationQuoteHeading", () => {
  const event = (type: Event["type"], payload: unknown = {}) =>
    ({ seq: 3, type, payload, createdAt: 0 }) as unknown as Event;

  it.each([
    ["AI の発言", "AI の発言から", event("assistant_text")],
    ["AI の質問", "AI の発言から", event("question")],
    [
      "AI がツールで聞いた質問",
      "AI の発言から",
      event("tool_use", {
        name: "mcp__mantra__ask_developer",
        input: { questions: [{ text: "どちらにしますか" }] },
        parent_tool_use_id: null,
      }),
    ],
    ["開発者の発言", "あなたの発言から", event("user_message")],
    ["送った回答", "あなたの発言から", event("answer")],
    ["ツールの実行", "ツールの結果から", event("tool_use")],
    ["ツールの結果", "ツールの結果から", event("tool_result")],
    ["ファイルの編集の差分", "差分から", event("diff")],
    ["見つからない記録", "会話から", undefined],
  ])("引用の元が%sなら、見出しは「%s」", (_, heading, record) => {
    expect(conversationQuoteHeading(record)).toBe(heading);
  });
});

describe("shownQuoteLines", () => {
  it.each([
    [1, 1],
    [2, 2],
    [3, 2],
  ])("%i 行の引用は %i 行を出す", (count, shown) => {
    expect(shownQuoteLines(count)).toBe(shown);
  });
});
