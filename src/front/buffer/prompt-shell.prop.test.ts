import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { insertionError, transition, type ShellEvent, type Phase } from "./prompt-shell";
import { CommandShellOutput, ShellOutput } from "./prompt-shell-output";
import { parseAnsiOutput } from "../lib/commands/ansi";
import {
  commandShellOutputTooLong,
  commandShellUnreadable,
  maxCommandShellOutput,
} from "../../shared/api/command-shell";
const phases: Phase[] = ["draft", "starting", "terminal", "select", "review"];
const table: Record<ShellEvent, string[]> = {
  open: ["starting:connect", "-", "-", "-", "-"],
  reopen: ["-", "starting:focus", "terminal:focus", "select:focus", "review:focus"],
  cancel: ["-", "draft:return", "draft:return", "draft:return", "draft:return"],
  pick: ["-", "-", "select:freeze", "-", "-"],
  selected: ["-", "-", "-", "review:show", "-"],
  confirm: ["-", "-", "-", "-", "draft:insert"],
  navigate: ["-", "draft:discard", "draft:discard", "draft:discard", "draft:discard"],
  history: ["-", "draft:discard", "draft:discard", "draft:discard", "draft:discard"],
  input: ["-", "starting:hold", "terminal:send", "-", "-"],
  opened: ["-", "terminal:flush", "-", "-", "-"],
  output: ["-", "-", "terminal:draw", "-", "-"],
  finished: ["-", "-", "review:show", "-", "-"],
  failure: ["-", "draft:return", "draft:return", "-", "-"],
  changed: ["-", "draft:discard", "draft:discard", "draft:discard", "draft:discard"],
  unrelated: ["-", "-", "-", "-", "-"],
  elapsed: ["-", "-", "-", "-", "-"],
  resize: ["-", "starting:fit", "terminal:fit", "select:fit", "-"],
  hide: ["-", "-", "-", "-", "-"],
  removed: ["-", "draft:discard", "draft:discard", "draft:discard", "draft:discard"],
};
const events = Object.keys(table) as ShellEvent[];
type State = { phase: Phase };
function command(event: ShellEvent): fc.Command<State, State> {
  return {
    check: () => true,
    toString: () => event,
    run(model, real) {
      const pair = table[event][phases.indexOf(model.phase)];
      const [phase, effect] = pair === "-" ? [model.phase, "none"] : pair.split(":");
      const result = transition(real.phase, event);
      expect(result).toEqual({ phase, effect });
      model.phase = phase as Phase;
      real.phase = result.phase;
    },
  };
}
test.prop([fc.commands(events.map((event) => fc.constant(command(event))))])(
  "一時端末の全状態で操作と通知の列を表どおりに処理する",
  (commands) => {
    for (const phase of phases)
      for (const event of events)
        fc.modelRun(() => ({ model: { phase }, real: { phase } }), [command(event), ...commands]);
  },
);
test.prop([fc.integer({ min: 0, max: 99997 })])(
  "前置きと引用を戻した本文の UTF-16 でちょうど 10 万文字なら入り、超えると一切入らない",
  (size) => {
    const limit = { reserved: 99998 - size };
    expect(insertionError("x".repeat(size), "🐈", limit)).toBeNull();
    expect(insertionError("x".repeat(size), "🐈!", limit)).toBe(
      "本文と合わせて 10 万文字を超えます。出力を絞って実行してください",
    );
  },
);
it("ストックの上限 1 万文字はコードポイントで数える", () => {
  const max = 10000;
  const body = "あ".repeat(max - 1);
  expect(insertionError(body, "🐈", { max })).toBeNull();
  expect(insertionError(body, "🐈!", { max })).toBe(
    "本文は " + max.toLocaleString("ja-JP") + " 文字までです。出力を絞って実行してください",
  );
});
it("worktree 名は 1 行 60 文字まで", () => {
  const limit = { max: 60, singleLine: true };
  expect(insertionError("", "a".repeat(60), limit)).toBeNull();
  for (const text of ["a\nb", "a".repeat(61)])
    expect(insertionError("", text, limit)).toBe(
      "1 行 60 文字までです。出力を絞って実行してください",
    );
});
it("空白だけの出力は確認に進めない", () => {
  expect(insertionError("指示\n", " \n\t", {})).toBe("出力がありません");
});
const begin = "\x1b]133;C\x07";
const end = "\x1b]133;D;2\x1b\\";
test.prop([
  fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 4 }),
  fc
    .string({ unit: "grapheme", maxLength: 50 })
    .filter((text) =>
      Array.from(text).every(
        (point) => point >= " " && (point < "\x7f" || point >= "\xa0") && point !== "\ufffd",
      ),
    ),
])(
  "分割された最初の OSC 133 の組から制御列を除き、進捗、空白、末尾以外の改行を保つ",
  (sizes, text) => {
    const output = new ShellOutput();
    const body = "行" + text;
    let raw =
      "候補\r\n$ cmd\r\n" +
      begin +
      "10%\r100%\r\n\x1b[31m" +
      body +
      "\x1b[0m  \r\n\r\n" +
      end +
      "次" +
      begin +
      "別" +
      end;
    for (const n of sizes) {
      output.write(raw.slice(0, n));
      raw = raw.slice(n);
    }
    output.write(raw);
    expect(output.result).toEqual({ text: "100%\n" + body + "  \n", code: 2 });
  },
);
it("スクロールバックを超える行数も末尾の LF だけを除いて保持し、文字数超過は終了を待たずに止める", () => {
  const output = new ShellOutput();
  output.write(begin + "a\n".repeat(49999) + "bb\n" + end);
  expect(output.result?.text).toBe("a\n".repeat(49999) + "bb");
  const overflow = new ShellOutput();
  overflow.write(begin + "x".repeat(100001));
  expect(overflow.error).toBe("本文と合わせて 10 万文字を超えます。出力を絞って実行してください");
});
it.each(["\x1b[?1049h", "\0", "\uFFFD"])("全画面か読めない出力を拒否する %j", (data) => {
  const output = new ShellOutput();
  output.write(begin + data + end);
  expect(output.error).toBe("テキストで出力するコマンドを使ってください");
});

it.each(["\x1b[?47;25h", "\x1b[?25;1047h", "\x9b?25;1049;1h"])(
  "複数のモードを同時に指定したときも代替画面への切り替えを拒否する %j",
  (data) => {
    const output = new ShellOutput();
    for (const char of begin + data + "text" + end) output.write(char);
    expect(output.error).toBe("テキストで出力するコマンドを使ってください");
  },
);
test.prop([fc.constantFrom("\x1b[", "\x9b"), fc.constantFrom(47, 1047, 1049), fc.nat(255)])(
  "代替画面の主番号に副パラメータが付いていても、その画面の出力を拒否する",
  (csi, mode, sub) => {
    const output = new ShellOutput();
    for (const char of begin + csi + "?25;" + mode + ":" + sub + "htext" + end) output.write(char);
    expect(output.error).toBe("テキストで出力するコマンドを使ってください");
  },
);
it("モード番号の桁の間にベルが入っても代替画面の出力を拒否する", () => {
  const output = new ShellOutput();
  output.write(begin + "\x1b[?10\x07");
  output.write("49htext" + end);
  expect(output.error).toBe("テキストで出力するコマンドを使ってください");
});
it("副パラメータだけが代替画面の番号のときや、モード解除と色指定では本文を保つ", () => {
  const output = new ShellOutput();
  output.write(begin + "\x9b?25:47h普\x1b[?1047:1;25l通\x1b[38:5:1049m色" + end);
  expect(output.result).toEqual({ text: "普通色", code: 2 });
});
it.each([
  ["\x9b?1049:1$h", "text"],
  ["\x9b?1049;\x1b[?25h", "text"],
  ["\x9b?1049\x18h", "htext"],
  ["\x9b?" + "25;".repeat(32) + "1049h", "text"],
])("端末がモード設定として受け付けない制御列 %j では通常画面の出力が残る", (data, text) => {
  const output = new ShellOutput();
  output.write(begin + data + "text" + end);
  expect(output.result).toEqual({ text, code: 2 });
});
it("第32パラメータまでの主番号は先頭のゼロの数に関係なく判定する", () => {
  const output = new ShellOutput();
  output.write(begin + "\x9b?" + "25;".repeat(31) + "0".repeat(90) + "47htext" + end);
  expect(output.error).toBe("テキストで出力するコマンドを使ってください");
});
it("C1 の区切り、色、制御文字が分割されても最初の実行結果だけを取り出す", () => {
  const output = new ShellOutput();
  for (const char of "\x9d133;C\x9c\x9b32m色\x9b0m\x84\x90中身\x9c\r\n\x1b]133;D;3\x9c" +
    begin +
    "次" +
    end)
    output.write(char);
  expect(output.result).toEqual({ text: "色", code: 3 });
});
it("バックスペースは各行の末尾を 1 文字ずつ消し、フレームをまたぐ絵文字を残さない", () => {
  const output = new ShellOutput();
  output.write(begin + "abc\b\n\bZ\ud83d");
  output.write("\udc08\b猫" + end);
  expect(output.result).toEqual({ text: "ab\nZ猫", code: 2 });
});

const commandVisible = fc.constantFrom(..."abXY09 .,-_\n\r\t\b".split(""), "あ", "漢", "😀");
const commandText = fc.string({ unit: commandVisible, maxLength: 40 });
test.prop([commandText, fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 1, maxLength: 12 })])(
  "コマンドの出力は見える文字と改行・復帰・タブ・バックスペースを保ち、制御列だけを除く",
  (text, sizes) => {
    const output = new CommandShellOutput();
    let rest = text;
    for (const size of sizes) {
      output.write(rest.slice(0, size));
      rest = rest.slice(size);
    }
    output.write(rest);
    expect(output.error).toBeUndefined();
    expect(output.text).toBe(text);
  },
);

const commandControl = fc.constantFrom(
  "\u001b[31m",
  "\u001b[0m",
  "\u001b[1;4m",
  "\u001b[38;5;208m",
  "\u001b[48;2;1;2;3m",
  "\u001b[2J",
  "\u001b]0;title\u0007",
  "\u001bPabc\u001b\\",
  "\u001b(B",
  "\u0007",
  "\u009b",
  "\u007f",
);
const commandPlain = fc.constantFrom(..."abXY09 .,-_".split(""), "あ", "漢", "😀");
const commandPart = fc.oneof(fc.string({ unit: commandPlain, maxLength: 12 }), commandControl);
const hasControlCharacters = (text: string) =>
  Array.from(text).some((char) => {
    const code = char.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
const sgrPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;:]*m`, "g");
test.prop([fc.array(commandPart, { maxLength: 20 }), fc.array(fc.integer({ min: 1, max: 5 }))])(
  "コマンドの出力は SGR の色と装飾を残し、SGR 以外の制御列を除いて見える文字の順を保つ",
  (parts, sizes) => {
    const raw = parts.join("");
    const output = new CommandShellOutput();
    let rest = raw;
    for (const size of sizes) {
      output.write(rest.slice(0, size));
      rest = rest.slice(size);
    }
    output.write(rest);
    const visible = parts
      .filter(
        (part) =>
          !part.startsWith("\u001b") && part !== "\u0007" && part !== "\u009b" && part !== "\u007f",
      )
      .join("");
    const lines = parseAnsiOutput(output.text);
    expect(lines.map(({ text }) => text).join("")).toBe(visible);
    expect(hasControlCharacters(output.text.replace(sgrPattern, ""))).toBe(false);
  },
);

test("コマンドの出力は SGR の色と装飾を残して描ける", () => {
  const output = new CommandShellOutput();
  output.write("前\u001b[31m赤\u001b[0m後");
  expect(parseAnsiOutput(output.text)).toEqual([
    {
      text: "前赤後",
      ansi: [{ from: 1, to: 2, style: "color:#a51f40" }],
    },
  ]);
});

test("コマンドの出力は 10 万文字を超えるとそれ以上溜めず、失敗の理由を残す", () => {
  const exact = new CommandShellOutput();
  exact.write("a".repeat(maxCommandShellOutput));
  expect({ text: exact.text.length, error: exact.error }).toEqual({
    text: maxCommandShellOutput,
    error: undefined,
  });
  exact.write("a");
  expect({ text: exact.text.length, error: exact.error }).toEqual({
    text: maxCommandShellOutput,
    error: commandShellOutputTooLong,
  });
  const split = new CommandShellOutput();
  split.write("a".repeat(maxCommandShellOutput - 1));
  split.write("a");
  split.write("a");
  expect({ text: split.text.length, error: split.error }).toEqual({
    text: maxCommandShellOutput,
    error: commandShellOutputTooLong,
  });
});

it.each(["\x1b[?1049h", "\x1b[?47;25h", "\x1b[?25;1047h", "\x1b[?1049:1h"])(
  "代替画面へ切り替える出力を拒否する %j",
  (data) => {
    const output = new CommandShellOutput();
    for (const char of data + "text") output.write(char);
    expect(output.error).toBe(commandShellUnreadable);
  },
);

it.each(["\0", "�"])("テキストとして読めない出力 %j を拒否する", (data) => {
  const output = new CommandShellOutput();
  output.write(`前${data}後`);
  expect(output.error).toBe(commandShellUnreadable);
});

test("代替画面へ切り替えないモード設定と色の制御列では出力を保つ", () => {
  const output = new CommandShellOutput();
  output.write("普\u001b[?25l通\u001b[?25h\u001b[31m色\u001b[0m");
  expect({ text: output.text, error: output.error }).toEqual({
    text: "普通\u001b[31m色\u001b[0m",
    error: undefined,
  });
});
