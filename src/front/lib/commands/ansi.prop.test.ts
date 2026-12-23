import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { hasVisibleOutput, parseAnsiOutput } from "./ansi";

const visibleChar = fc.constantFrom(..."abcXYZ09.,:-_あいう漢字カナ한".split(""), "é", "👍", "😀");
const visibleText = (options: { minLength?: number; maxLength?: number } = {}) =>
  fc.string({ unit: visibleChar, ...options });
const visibleWithoutNewline = fc.string({ unit: visibleChar, minLength: 1, maxLength: 12 });

test.prop([visibleText({ maxLength: 40 })])(
  "制御列を含まない文は、改行で行に分けて末尾の改行を除いた同じ見える文字になり、色と装飾は付かない",
  (text) => {
    const lines = parseAnsiOutput(text);
    const expected = text.split("\n");
    if (text.endsWith("\n")) expected.pop();
    expect(lines.map(({ text: line }) => line)).toEqual(text === "" ? [] : expected);
    expect(lines.every(({ ansi }) => ansi.length === 0)).toBe(true);
  },
);

const control = fc.constantFrom(
  "\u001b[31m",
  "\u001b[0m",
  "\u001b[1;4m",
  "\u001b[38;5;208m",
  "\u001b[48;2;1;2;3m",
  "\u001b[2J",
  "\u001b]0;title\u0007",
  "\u001b]8;;https://example.com\u001b\\",
  "\u001bPabc\u001b\\",
  "\u001b(B",
  "\u009b",
  "\u0007",
);

test.prop([fc.array(fc.oneof(visibleWithoutNewline, control), { maxLength: 20 })])(
  "制御列を挟んでも見える文字だけが残り、色と装飾の範囲は見える文字の中に収まり、色や太字を指定すれば範囲が付く",
  (parts) => {
    const input = parts.join("");
    const lines = parseAnsiOutput(input);
    const visible = parts
      .filter((part) => !part.startsWith("\u001b") && part !== "\u0007" && part !== "\u009b")
      .join("");
    if (visible === "") {
      expect(lines).toEqual([]);
      return;
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]!.text).toBe(visible);
    expect(
      lines[0]!.ansi.every(
        ({ from, to, style }) => from >= 0 && from < to && to <= visible.length && style.length > 0,
      ),
    ).toBe(true);
  },
);

test.prop([visibleWithoutNewline, visibleWithoutNewline, fc.constantFrom(31, 32, 90, 91)])(
  "文字の前後を色の制御列で挟むと、間の文字だけに指定した色の範囲が付く",
  (before, middle, color) => {
    const lines = parseAnsiOutput(`${before}\u001b[${color}m${middle}\u001b[0m`);
    expect(lines).toEqual([
      {
        text: before + middle,
        ansi: [
          {
            from: before.length,
            to: before.length + middle.length,
            style: `color:${color === 31 ? "#a51f40" : color === 32 ? "#176b43" : color === 90 ? "#5c6474" : "#b3264a"}`,
          },
        ],
      },
    ]);
  },
);

const ascii = fc.string({
  unit: fc.constantFrom(..."abcXYZ09".split("")),
  minLength: 1,
  maxLength: 12,
});
const asciiMaybeEmpty = fc.string({
  unit: fc.constantFrom(..."abcXYZ09".split("")),
  maxLength: 12,
});

test.prop([ascii, asciiMaybeEmpty])(
  "復帰は行の先頭へ戻り、あとから来た文字で先頭から上書きし、上書きしなかった後ろの文字と装飾は残す",
  (original, overwrite) => {
    const lines = parseAnsiOutput(`\u001b[31m${original}\u001b[0m\r${overwrite}`);
    const expected = overwrite + original.slice(overwrite.length);
    expect(lines[0]!.text).toBe(expected);
    if (overwrite.length < original.length)
      expect(lines[0]!.ansi).toEqual([
        {
          from: overwrite.length,
          to: original.length,
          style: "color:#a51f40",
        },
      ]);
  },
);

test.prop([ascii])(
  "バックスペースは直前の文字の先頭へ戻り、次の文字でその文字を上書きする",
  (text) => {
    const lines = parseAnsiOutput(`${text}\u0008X`);
    expect(lines[0]!.text).toBe(text.length <= 1 ? "X" : text.slice(0, text.length - 1) + "X");
  },
);

const tabChar = fc.constantFrom(..."ab09あいう漢".split(""));
test.prop([fc.string({ unit: tabChar, maxLength: 20 })])(
  "タブは見える文字の表示幅を桁数として数え、桁が 8 の倍数になるまで空白を足す",
  (text) => {
    const lines = parseAnsiOutput(`${text}\tX`);
    const width = Array.from(text).reduce(
      (sum, char) => sum + (char.charCodeAt(0) > 0x7f ? 2 : 1),
      0,
    );
    const spaces = 8 - (width % 8);
    expect(lines[0]!.text).toBe(`${text}${" ".repeat(spaces)}X`);
  },
);

test.prop([
  fc.string({ maxLength: 20 }),
  fc.string({ maxLength: 20 }),
  fc.string({ maxLength: 20 }),
])(
  "先頭を切り捨てた出力は、最初の改行より後ろだけを解釈し、改行が無ければ空になる",
  (before, after, tail) => {
    const raw = `${before}\n${after}${tail}`;
    expect(parseAnsiOutput(raw, { truncated: true })).toEqual(parseAnsiOutput(`${after}${tail}`));
    const noNewline = `${before}${after}${tail}`.replace(/\n/g, "");
    expect(parseAnsiOutput(noNewline, { truncated: true })).toEqual([]);
  },
);

test("制御列を除いた見える文字が空白と改行だけのときは、見える文字が無いものとして扱う", () => {
  expect(hasVisibleOutput(parseAnsiOutput(" \n\t \n"))).toBe(false);
  expect(hasVisibleOutput(parseAnsiOutput("\u001b[31m  \u001b[0m"))).toBe(false);
  expect(hasVisibleOutput(parseAnsiOutput("あ"))).toBe(true);
});

test("SGR の番号は文字色と背景色・太字・薄い文字・斜体・下線・反転と、256 色と 24 ビットの色を解釈し、それ以外は読み飛ばす", () => {
  expect(
    parseAnsiOutput(
      [
        "既定",
        "\u001b[1;31m太字",
        "\u001b[0m戻す",
        "\u001b[2m薄い",
        "\u001b[0m",
        "\u001b[4;3m斜体と下線",
        "\u001b[0m",
        "\u001b[7;44m反転",
        "\u001b[0m",
        "\u001b[38;5;196;48;5;15m256色",
        "\u001b[0m",
        "\u001b[38;2;1;2;3m24ビット",
        "\u001b[0m",
        "\u001b[4:0;1m太字",
        "\u001b[0m",
        "\u001b[30;47m基本色",
        "\u001b[0m",
      ].join(""),
    ),
  ).toEqual([
    {
      text: "既定太字戻す薄い斜体と下線反転256色24ビット太字基本色",
      ansi: [
        { from: 2, to: 4, style: "color:#b3264a;font-weight:700" },
        { from: 6, to: 8, style: "color:#5c6474" },
        { from: 8, to: 13, style: "font-style:italic;text-decoration:underline" },
        { from: 13, to: 15, style: "color:#3f4ad0;background-color:#ffffff" },
        { from: 15, to: 19, style: "color:#ff0000;background-color:#374151" },
        { from: 19, to: 24, style: "color:#010203" },
        { from: 24, to: 26, style: "font-weight:700" },
        { from: 26, to: 29, style: "color:#1a1d24;background-color:#5c6474" },
      ],
    },
  ]);
});

test("SGR の 0・22・23・24・27・39・49 は対応する色と装飾を戻す", () => {
  const line = parseAnsiOutput(
    "\u001b[1;2;3;4;7;31;42mA\u001b[22;23;24;27;39;49mB\u001b[1;31;44mC\u001b[0mD",
  )[0]!;
  expect(line).toEqual({
    text: "ABCD",
    ansi: [
      {
        from: 0,
        to: 1,
        style:
          "color:#e1e4ea;background-color:#b3264a;font-weight:700;font-style:italic;text-decoration:underline",
      },
      { from: 2, to: 3, style: "color:#b3264a;background-color:#3f4ad0;font-weight:700" },
    ],
  });
});

test("256 色の 16〜255 は立方体と灰色にし、24 ビットの色は指定した色をそのまま使う", () => {
  expect(
    parseAnsiOutput(
      "\u001b[38;5;16mA\u001b[38;5;231mB\u001b[38;5;232mC\u001b[38;5;255mD\u001b[38;5;15mE",
    )[0]!.ansi,
  ).toEqual([
    { from: 0, to: 1, style: "color:#000000" },
    { from: 1, to: 2, style: "color:#ffffff" },
    { from: 2, to: 3, style: "color:#080808" },
    { from: 3, to: 4, style: "color:#eeeeee" },
    { from: 4, to: 5, style: "color:#374151" },
  ]);
});

test("C1 の制御文字は 1 文字として読み飛ばし、後ろの文字は文字として出す", () => {
  expect(parseAnsiOutput("\u009b31m")[0]!.text).toBe("31m");
});

test("SGR 以外の制御列と C0・DEL は出さず、SGR をまたいで色と装飾を続け、改行で行に分ける", () => {
  expect(
    parseAnsiOutput(
      "\u001b[31m赤\u001b[2Jい\u001b[?25lろ\u001b]0;題\u0007\n\u001b[0m次\u0000\u007f尾\n",
    ).map(({ text }) => text),
  ).toEqual(["赤いろ", "次尾"]);
  expect(parseAnsiOutput("\u001b[31m赤\nい\u001b[0m")[0]!.ansi).toEqual([
    { from: 0, to: 1, style: "color:#a51f40" },
  ]);
});

const partialVisible = fc.string({ unit: visibleWithoutNewline, maxLength: 8 });
const partialControlValues = new Set([
  "\u001b[31m",
  "\u001b[1m",
  "\u001b[0m",
  "\u001b[38;5;208m",
  "\u001b[2J",
  "\u001b]0;title\u0007",
  "\u001b]8;;https://example.com\u001b\\",
  "\u001bPabc\u001b\\",
  "\u001b(B",
  "\u009b",
  "\u0007",
]);
const partialControl = fc.constantFrom(...partialControlValues);
const hasControlCharacters = (text: string) =>
  Array.from(text).some((char) => {
    const code = char.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
test.prop([fc.array(fc.oneof(partialVisible, partialControl), { maxLength: 16 })])(
  "途中の出力でも、そこまでに見える文字を保ち、SGR 以外の制御列を出さず、切れた制御列は出さない",
  (parts) => {
    const raw = parts.join("");
    for (let at = 0; at <= raw.length; at += 1) {
      const prefix = raw.slice(0, at);
      let expected = "";
      let consumed = 0;
      for (const part of parts) {
        if (consumed >= at) break;
        const end = Math.min(part.length, at - consumed);
        if (!partialControlValues.has(part)) expected += part.slice(0, end);
        consumed += part.length;
      }
      const lines = parseAnsiOutput(prefix);
      expect(lines.map(({ text }) => text).join("")).toBe(expected);
      expect(lines.every(({ text }) => !hasControlCharacters(text))).toBe(true);
    }
  },
);
