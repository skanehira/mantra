import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  commandShellOutputTooLong,
  commandShellUnreadable,
  maxCommandShellOutput,
} from "../../shared/api/command-shell";
import { CommandShellOutput, readOutputText, switchesAlternateScreen } from "./shell-output";

function stripSgr(text: string): string {
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0x1b && text[index + 1] === "[") {
      let end = index + 2;
      while (end < text.length) {
        const code = text.charCodeAt(end);
        if (code >= 0x40 && code <= 0x7e) break;
        end += 1;
      }
      if (text[end] === "m") {
        index = end;
        continue;
      }
    }
    result += text[index];
  }
  return result;
}

function hasControl(text: string, allow: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if ((code < 0x20 || (code >= 0x7f && code <= 0x9f)) && !allow.includes(char)) return true;
  }
  return false;
}

const visibleChar = fc.constantFrom(..."abcXYZ09.,:-_あいう漢字カナ한".split(""), "é", "👍", "😀");
const visibleText = (options: { maxLength?: number } = {}) =>
  fc.string({ unit: visibleChar, ...options });

test.prop([visibleText({ maxLength: 40 })])(
  "制御列を含まない出力はそのまま画面の文字と追記する文字になり、末尾の改行だけを除く",
  (text) => {
    const output = new CommandShellOutput();
    expect(output.write(text)).toBe(text);
    expect({ text: output.text, append: output.appendText, error: output.error }).toEqual({
      text,
      append: text.endsWith("\n") ? text.slice(0, -1) : text,
      error: undefined,
    });
  },
);

const control = fc.constantFrom(
  "\u001b[31m",
  "\u001b[0m",
  "\u001b[1;4m",
  "\u001b[38;5;208m",
  "\u001b[2J",
  "\u001b]0;title\u0007",
  "\u001b]8;;https://example.com\u001b\\",
  "\u001bPabc\u001b\\",
  "\u001b(B",
  "\u009b",
  "\u0007",
  "\u007f",
);
const noNewline = fc.string({ unit: visibleChar, maxLength: 8 });
const controlValues = new Set([
  "\u001b[31m",
  "\u001b[0m",
  "\u001b[1;4m",
  "\u001b[38;5;208m",
  "\u001b[2J",
  "\u001b]0;title\u0007",
  "\u001b]8;;https://example.com\u001b\\",
  "\u001bPabc\u001b\\",
  "\u001b(B",
  "\u009b",
  "\u0007",
  "\u007f",
]);

test.prop([
  fc.array(fc.oneof(noNewline, control), { maxLength: 20 }),
  fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 30 }),
])(
  "制御列の途中で分割して届いても見える文字を保ち、SGR 以外の制御列を出さず、追記する文字からは SGR も除く",
  (parts, sizes) => {
    const raw = parts.join("");
    const visibleParts = parts.filter((part) => !controlValues.has(part));
    const visible = visibleParts.join("");
    const expected = visible;
    const output = new CommandShellOutput();
    let rest = raw;
    for (const size of sizes) {
      output.write(rest.slice(0, size));
      rest = rest.slice(size);
    }
    output.write(rest);
    expect(output.error).toBeUndefined();
    const stripped = stripSgr(output.text);
    expect(stripped).toBe(visible);
    expect(output.appendText).toBe(expected);
    expect(hasControl(stripped, "\n\t")).toBe(false);
    expect(hasControl(output.appendText, "\n\t")).toBe(false);
  },
);

const textWithControls = fc.constantFrom(..."abXY09 .,-_\n\r\t\b".split(""), "あ", "漢", "😀");
test.prop([
  fc.string({ unit: textWithControls, maxLength: 40 }),
  fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 1, maxLength: 12 }),
])("分割して届いた出力でも見える文字と改行・復帰・タブ・バックスペースを保つ", (text, sizes) => {
  const output = new CommandShellOutput();
  let rest = text;
  for (const size of sizes) {
    output.write(rest.slice(0, size));
    rest = rest.slice(size);
  }
  output.write(rest);
  expect(output.error).toBeUndefined();
  expect(output.text).toBe(text);
});

test("追記する文字は SGR の色と装飾と SGR 以外の制御列を除き、バックスペースと単独の CR を反映し、タブはそのまま入れる", () => {
  expect(readOutputText("ab\bc\tz")).toBe("ac\tz");
  expect(readOutputText("10%\r100%\r\nx")).toBe("100%\nx");
  expect(readOutputText("前\r後")).toBe("後");
  expect(readOutputText("a\r\nb")).toBe("a\nb");
  expect(readOutputText("\u001b[31m赤\u001b[0m\u001b[2Jい\n\n")).toBe("赤い\n");
  expect(readOutputText("\u001b]0;題\u0007x\u001b[?25l")).toBe("x");
  expect(readOutputText("a\n")).toBe("a");
  expect(readOutputText("a\n\n")).toBe("a\n");
  expect(readOutputText("\n")).toBe("");
  expect(readOutputText("")).toBe("");
  expect(readOutputText("abc\b\n\bZ🐈\b猫")).toBe("ab\nZ猫");
});

test.prop([
  fc.array(fc.oneof(visibleText({ maxLength: 6 }), fc.constant("\n")), { maxLength: 12 }),
])("改行を含むだけの出力は改行で行を分け、末尾の LF を 1 つだけ除く", (parts) => {
  const raw = parts.join("");
  const lines = raw.split("\n");
  if (raw.endsWith("\n")) lines.pop();
  expect(readOutputText(raw)).toBe(lines.join("\n"));
});

test.prop([fc.integer({ min: 0, max: 1000 }), fc.boolean()])(
  "出力は 10 万文字まで溜め、SGR は長さに数えず、1 文字でも超えると失敗にする",
  (extra, withColor) => {
    const size = 100_000 + extra;
    const output = new CommandShellOutput();
    if (withColor) output.write("\u001b[31m");
    output.write("a".repeat(size));
    if (withColor) output.write("\u001b[0m");
    const stripped = stripSgr(output.text);
    expect(stripped.length).toBeLessThanOrEqual(100_000);
    expect(output.error).toBe(size === 100_000 ? undefined : commandShellOutputTooLong);
  },
);

test("分割して届いた出力でも 10 万文字を超えたらそれ以上溜めず、失敗の理由を残す", () => {
  const split = new CommandShellOutput();
  split.write("a".repeat(maxCommandShellOutput - 1));
  split.write("a");
  expect({ text: split.text.length, error: split.error }).toEqual({
    text: maxCommandShellOutput,
    error: undefined,
  });
  split.write("a");
  expect({ text: split.text.length, error: split.error }).toEqual({
    text: maxCommandShellOutput,
    error: commandShellOutputTooLong,
  });
});

test.each([
  ["\u001b[?47h", true],
  ["\u001b[?1047h", true],
  ["\u001b[?1049h", true],
  ["\u001b[?47;25h", true],
  ["\u001b[?25;1047h", true],
  ["\u001b[?1049:1h", true],
  ["\u001b[?25h", false],
  ["\u001b[?1049l", false],
])("代替画面への切り替え %j を %s として扱う", (data, switches) => {
  const output = new CommandShellOutput();
  for (const char of data + "text") output.write(char);
  expect(output.error).toBe(switches ? commandShellUnreadable : undefined);
});

test("代替画面へ切り替えないモード設定と色の制御列では出力を保つ", () => {
  const output = new CommandShellOutput();
  output.write("普\u001b[?25l通\u001b[?25h\u001b[31m色\u001b[0m");
  expect({ text: output.text, error: output.error }).toEqual({
    text: "普通\u001b[31m色\u001b[0m",
    error: undefined,
  });
});

test("C1 の制御文字は 1 文字として読み飛ばし、後ろの文字は文字として出す", () => {
  const output = new CommandShellOutput();
  output.write("\u009b?25;1049;1h");
  expect({ text: output.text, error: output.error }).toEqual({
    text: "?25;1049;1h",
    error: undefined,
  });
  expect(switchesAlternateScreen([47])).toBe(true);
  expect(switchesAlternateScreen([25])).toBe(false);
});

test.each(["\u001b[?1049h", "\0", "�"])("全画面か読めない出力を拒否する %j", (data) => {
  const output = new CommandShellOutput();
  for (const char of data) output.write(char);
  expect(output.error).toBe(commandShellUnreadable);
});
