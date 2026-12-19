import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { decodeSourceTokens, lineOfOffset, lineStartsOf, mapTextTokens } from "./markdown-document";

const text = fc
  .array(fc.constantFrom("a", "b", " ", "\n", "日", "本"), { maxLength: 40 })
  .map((parts) => parts.join(""));

test.prop([text])("文字の並びを解釈した結果は、原文を隙間なく順番に覆う範囲を持つ", (raw) => {
  const tokens = decodeSourceTokens(raw);
  expect(tokens.map((token) => token.text).join("")).toBe(raw);
  expect(tokens.every((token) => token.text.length > 0 && token.end > token.start)).toBe(true);
  let cursor = 0;
  for (const token of tokens) {
    expect(token.start).toBe(cursor);
    cursor = token.end;
  }
  expect(cursor).toBe(raw.length);
});

test.prop([text])("原文と同じ文字列を対応付けると、文字ごとに 1 対 1 の範囲を返す", (value) => {
  const tokens = mapTextTokens(value, 0, value.length, value);
  expect(tokens).toHaveLength(value.length);
  for (const [index, token] of tokens.entries()) {
    expect([token.text, token.start, token.end]).toEqual([value[index], index, index + 1]);
  }
});

const source = fc
  .array(fc.constantFrom("前", "後", "行", "\n", " ", "a", "b", "&amp;", "\\*", "**"), {
    maxLength: 30,
  })
  .map((parts) => parts.join(""));

test.prop([source])("行の開始位置から行番号を求めると、各行の先頭でその行の番号になる", (raw) => {
  const starts = lineStartsOf(raw);
  expect(starts[0]).toBe(0);
  for (let index = 0; index < starts.length; index++) {
    expect(lineOfOffset(starts, starts[index])).toBe(index);
    if (index + 1 < starts.length) expect(lineOfOffset(starts, starts[index + 1] - 1)).toBe(index);
  }
  expect(lineOfOffset(starts, raw.length)).toBe(starts.length - 1);
});
