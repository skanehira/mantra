import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  deleteCharAt,
  deleteCharBefore,
  deleteToStart,
  deleteWordBefore,
  insertAt,
  registerValue,
  wordStartBefore,
} from "./command-line-edit";

const sample = fc.constantFrom("a", "b", "_", "1", " ", "漢", "字", ".", "-", "😀", "🐈");
const text = fc.string({ unit: sample, maxLength: 20 });
const boundaries = (value: string) => {
  const points = [0];
  for (let at = 0; at < value.length;) {
    at += value.codePointAt(at)! > 0xffff ? 2 : 1;
    points.push(at);
  }
  return points;
};
const textWithCursor = text.chain((value) =>
  fc.tuple(fc.constant(value), fc.constantFrom(...boundaries(value))),
);

test.prop([textWithCursor])(
  "直前の文字を消すと 1 文字 (サロゲートペアは 2 単位) だけが消え、入れると元に戻る",
  ([value, cursor]) => {
    const result = deleteCharBefore(value, cursor);
    if (cursor === 0) {
      expect(result).toEqual({ value, cursor: 0, deleted: "" });
      return;
    }
    expect(result.deleted).not.toBe("");
    expect(result.value.length).toBeLessThan(value.length);
    expect(insertAt(result.value, result.cursor, result.deleted).value).toBe(value);
    expect(result.value).toBe(value.slice(0, result.cursor) + value.slice(cursor));
  },
);

test.prop([textWithCursor])(
  "カーソルの文字を消すと 1 文字だけが消え、カーソルの位置は変わらず入れると元に戻る",
  ([value, cursor]) => {
    const result = deleteCharAt(value, cursor);
    if (cursor >= value.length) {
      expect(result).toEqual({ value, cursor, deleted: "" });
      return;
    }
    expect(result.deleted).not.toBe("");
    expect(result.cursor).toBe(cursor);
    expect(insertAt(result.value, result.cursor, result.deleted).value).toBe(value);
  },
);

test.prop([textWithCursor])(
  "カーソルから行頭まで消すと後ろの文字だけが残り、カーソルは先頭へ移り、入れると元に戻る",
  ([value, cursor]) => {
    const result = deleteToStart(value, cursor);
    expect(result.cursor).toBe(0);
    expect(result.value).toBe(value.slice(cursor));
    expect(insertAt(result.value, 0, result.deleted).value).toBe(value);
  },
);

test.prop([textWithCursor])(
  "前の語を消すとカーソルより前の語だけが消え、カーソルは消した先頭へ移り、入れると元に戻る",
  ([value, cursor]) => {
    const result = deleteWordBefore(value, cursor);
    const start = wordStartBefore(value, cursor);
    expect(result).toEqual({
      value: value.slice(0, start) + value.slice(cursor),
      cursor: start,
      deleted: value.slice(start, cursor),
    });
    expect(insertAt(result.value, result.cursor, result.deleted).value).toBe(value);
  },
);

test.prop([textWithCursor, fc.string({ unit: sample, maxLength: 5 })])(
  "文字を入れるとカーソルは入れた文字の後ろへ移り、前後の文字は変わらない",
  ([value, cursor], insert) => {
    const result = insertAt(value, cursor, insert);
    expect(result.value).toBe(value.slice(0, cursor) + insert + value.slice(cursor));
    expect(result.cursor).toBe(cursor + insert.length);
  },
);

it.each([
  ["前の語を消す", "foo bar", 7, "foo ", "bar"],
  ["空白を挟んで前の語を消す", "foo bar ", 8, "foo ", "bar "],
  ["記号の並びを 1 つの語とする", "abc-def", 7, "abc-", "def"],
  ["全角の文字の並びを 1 つの語とする", "漢字テスト", 5, "", "漢字テスト"],
  ["全角と英数字を別の語とする", "漢字 abc", 6, "漢字 ", "abc"],
  ["空白だけなら空白を消す", "   ", 3, "", "   "],
] as const)("Ctrl+w は%s", (_case, value, cursor, expected, deleted) => {
  expect(deleteWordBefore(value, cursor)).toEqual({
    value: expected,
    cursor: expected.length,
    deleted,
  });
});

it.each([
  ['"', "消した文字"],
  [":", "直前のコマンド"],
  ["+", "クリップボード"],
  ["*", "クリップボード"],
  ["a", ""],
] as const)("レジスター %s は決まった文字を返す", (name, expected) => {
  expect(
    registerValue(name, {
      deleted: "消した文字",
      lastCommand: "直前のコマンド",
      clipboard: "クリップボード",
    }),
  ).toBe(expected);
});

it("直前のコマンドやクリップボードが無いときは何も入れない", () => {
  expect(registerValue(":", { deleted: "", lastCommand: undefined, clipboard: null })).toBe("");
  expect(registerValue("+", { deleted: "", lastCommand: "x", clipboard: null })).toBe("");
  expect(registerValue("*", { deleted: "", lastCommand: "x", clipboard: null })).toBe("");
});
