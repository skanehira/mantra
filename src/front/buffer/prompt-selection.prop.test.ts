import { Text } from "@codemirror/state";
import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { editRows, pasteRows, pasteTarget, repeatInsert, repeatRow } from "./prompt-selection";

const character = fc.constantFrom("a", "あ", "𠮷", "😀");
const line = fc.array(character, { maxLength: 12 });

test.prop([
  fc.array(line, { minLength: 1, maxLength: 10 }),
  fc.nat(8),
  fc.integer({ min: 1, max: 6 }),
  fc.integer({ min: 1, max: 12 }),
])(
  "選択する桁にかかる文字は短い行でも全体を含め、残りの行だけを順番に返す",
  (lines, ch, width, height) => {
    const doc = Text.of(["先頭", ...lines.map((chars) => chars.join(""))]);
    const rows = editRows(doc, { line: 1, ch }, { width, height });
    expect(rows).toEqual(
      lines.slice(0, height).map((chars, i) => {
        let from = 0;
        let to = 0;
        let offset = 0;
        for (const char of chars) {
          if (offset + char.length <= ch) from += char.length;
          if (offset < ch + width) to += char.length;
          offset += char.length;
        }
        return { line: i + 1, from, to };
      }),
    );
  },
);

test.prop([
  fc.array(fc.record({ indent: fc.nat(6), text: fc.stringMatching(/^[a-z]{1,6}$/) }), {
    minLength: 1,
    maxLength: 6,
  }),
  fc.integer({ min: 1, max: 5 }),
  fc.option(fc.nat(6), { nil: undefined }),
])(
  "各行の字下げをそろえてから指定回数だけ横に繰り返し、末尾の空行も 1 行に保つ",
  (rows, count, target) => {
    const input = rows.map(({ indent, text }) => " ".repeat(indent) + text).join("\n") + "\n";
    const offset = target === undefined ? 0 : target - rows[0].indent;
    const expected = rows.map(({ indent, text }) => {
      const part = text.padStart(text.length + Math.max(0, indent + offset));
      return Array.from({ length: count }, () => part).join("");
    });
    expect(
      pasteRows(input, count, target === undefined ? undefined : " ".repeat(target) + "文", 4),
    ).toEqual([...expected, ""]);
  },
);

test.prop([
  line,
  fc.array(line, { minLength: 1, maxLength: 6 }),
  fc.array(line, { maxLength: 5 }),
  fc.integer({ min: 1, max: 10 }),
])(
  "矩形は選択範囲内の改行を貼る行数まで残し、範囲より高ければ元の桁で続けて末尾に足りない行だけを作る",
  (prefix, selected, rest, height) => {
    const ch = prefix.join("").length;
    const rows = [...selected, ...rest].map((chars) => chars.join(""));
    rows[0] = prefix.join("") + rows[0];
    const doc = Text.of(["先頭", ...rows]);
    const target = pasteTarget(doc, { line: 1, ch }, { width: 0, height }, false, selected.length);
    const positions = selected.slice(0, height).map((_, i) => ({ line: i + 1, ch: i ? 0 : ch }));
    const keptBreaks = positions.length - 1;
    for (const chars of rest) {
      if (positions.length === height) break;
      let column = 0;
      for (const char of chars) {
        if (column + char.length > ch) break;
        column += char.length;
      }
      positions.push({ line: positions.length + 1, ch: column });
    }
    const missing = height - positions.length;
    while (positions.length < height) positions.push({ line: positions.length + 1, ch: 0 });
    expect(target).toEqual({ positions, keptBreaks, missing });
  },
);

const space = fc.constantFrom(" ", "\t", "　");

test.prop([
  fc.array(fc.record({ name: line, gap: fc.option(space) }), { minLength: 2, maxLength: 6 }),
  fc.array(space, { maxLength: 7 }),
  line,
])(
  "複数の補完を繰り返すと、各語の後ろの空白を順に再利用し、消した空白と残した空白を区別する",
  (words, blanks, tail) => {
    let text = "";
    const spaces = words.map(({ name, gap }) => {
      text += "@" + name.join("");
      if (gap === null) return null;
      text += gap;
      return text.length - 1;
    });
    const after = blanks.join("") + "😀" + tail.join("");
    const result = repeatInsert({ text, spaces }, after);
    const expected = words.map(
      ({ name, gap }, i) => "@" + name.join("") + (gap === null ? "" : (blanks[i] ?? " ")),
    );
    expect(result.text + after.slice(result.consumed)).toBe(
      expected.join("") + blanks.slice(words.length).join("") + "😀" + tail.join(""),
    );
  },
);

test.prop([line, line, fc.array(character, { minLength: 1, maxLength: 8 }), line])(
  "補完の反復は直前の語が丸ごと一致するときだけ左に広げ、前後の文と a に続く @ は保つ",
  (prefix, shared, replaced, tail) => {
    const kept = "@" + shared.join("");
    const word = kept + replaced.join("");
    const path = "src/file.ts";
    const insert = {
      text: path + " ",
      spaces: [path.length],
      replacement: { word, removed: replaced.join("").length },
    };
    const before = prefix.join("");
    const after = "　" + tail.join("");
    const text = before + word + "X" + after;
    const start = before.length + word.length;
    const row = repeatRow(insert, text, start, start + 1, [{ char: "@", anywhere: true }]);
    expect(text.slice(0, row.from) + row.text + text.slice(row.to)).toBe(
      before.endsWith("a") ? text : before + kept + "src/file.ts" + after,
    );
  },
);
