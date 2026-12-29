import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { quoteReply } from "./quote-reply";

const line = (filter: (value: string) => boolean = () => true) =>
  fc
    .string({ minLength: 1, maxLength: 12 })
    .filter((value) => !value.includes("\n") && value.trim() !== "" && filter(value));
const lines = (filter?: (value: string) => boolean, minLength = 1, maxLength = 4) =>
  fc.array(line(filter), { minLength, maxLength });

test.prop([
  lines(),
  fc.option(
    lines((value) => !value.startsWith(">")),
    { nil: undefined },
  ),
])(
  "引用を入れた本文は「> 」で始まる引用の行で始まり、その直後に空行を 1 つ置く",
  (quoteLines, bodyLines) => {
    const quote = quoteLines.join("\n");
    const draft = bodyLines?.join("\n") ?? "";
    const result = quoteReply(quote, draft);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quoted = quoteLines.map((value) => `> ${value}`).join("\n");
    expect(result.text.startsWith(`${quoted}\n\n`)).toBe(true);
    expect(result.text.slice(quoted.length + 2)).toBe(bodyLines?.join("\n") ?? "");
  },
);

test.prop([lines(), lines((value) => !value.startsWith(">"))])(
  "同じ引用を 2 回入れても本文は変わらない",
  (quoteLines, bodyLines) => {
    const quote = quoteLines.join("\n");
    const first = quoteReply(quote, bodyLines.join("\n"));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(quoteReply(quote, first.text)).toEqual(first);
  },
);

test.prop([lines(), lines((value) => !value.startsWith(">")), lines(undefined, 0, 3)])(
  "書きかけの本文は新しい引用の行の後ろにそのまま残る",
  (quoteLines, bodyLines, oldQuoteLines) => {
    const quote = quoteLines.join("\n");
    const old = oldQuoteLines.map((value) => `> ${value}`);
    const draft = [...(old.length ? [...old, ""] : []), ...bodyLines].join("\n");
    const result = quoteReply(quote, draft);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(
      `${quoteLines.map((value) => `> ${value}`).join("\n")}\n\n${bodyLines.join("\n")}`,
    );
  },
);

it("引用は 20,000 文字まで入れ、20,001 文字は入れない", () => {
  expect(quoteReply("あ".repeat(20_000), "").ok).toBe(true);
  expect(quoteReply("あ".repeat(20_001), "")).toEqual({
    ok: false,
    reason: "quote_too_long",
  });
  expect(quoteReply("😀".repeat(20_000), "").ok).toBe(true);
  expect(quoteReply("😀".repeat(20_001), "")).toEqual({
    ok: false,
    reason: "quote_too_long",
  });
});

it("本文の合計が 100,000 文字を超える引用は入れない", () => {
  const quoted = "> あ\n\n";
  const exact = "い".repeat(100_000 - quoted.length);
  expect(quoteReply("あ", exact)).toEqual({ ok: true, text: `${quoted}${exact}` });
  const over = "い".repeat(100_001 - quoted.length);
  expect(quoteReply("あ", over)).toEqual({ ok: false, reason: "reply_too_long" });
});

it("空か空白だけの引用は入れない", () => {
  expect(quoteReply("", "本文")).toEqual({ ok: false, reason: "empty_quote" });
  expect(quoteReply("  \n ", "本文")).toEqual({ ok: false, reason: "empty_quote" });
});

it("書きかけが空か空白だけなら引用の行と空行だけにする", () => {
  expect(quoteReply("409 を返します。", "")).toEqual({
    ok: true,
    text: "> 409 を返します。\n\n",
  });
  expect(quoteReply("409 を返します。", "  \n ")).toEqual({
    ok: true,
    text: "> 409 を返します。\n\n",
  });
});

it("書きかけの先頭に引用の行があれば置き換える", () => {
  expect(quoteReply("409 を返します。", "> 古い引用\n\n409 に揃えて。")).toEqual({
    ok: true,
    text: "> 409 を返します。\n\n409 に揃えて。",
  });
  expect(quoteReply("409 を返します。", "> 古い引用\n409 に揃えて。")).toEqual({
    ok: true,
    text: "> 409 を返します。\n\n409 に揃えて。",
  });
  expect(quoteReply("409 を返します。", "> 古い引用")).toEqual({
    ok: true,
    text: "> 409 を返します。\n\n",
  });
});
