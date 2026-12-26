import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  closedCommandShell,
  commandShellOutputTooLong,
  commandShellRemoved,
  commandShellUnreadable,
  shellCompletionWord,
  transition,
  type CommandShellEffect,
  type CommandShellEvent,
  type CommandShellPhase,
  type CommandShellState,
} from "./command-shell";
import { isShellCommandLine, shellCommandLine } from "./commands";
import { maxShellCommandBytes } from "../../shared/api/command-shell";

const phases: CommandShellPhase[] = ["closed", "starting", "running", "result", "failure"];
const events: { name: string; event: CommandShellEvent }[] = [
  { name: "open", event: { type: "open", command: "git status", read: false } },
  { name: "openRead", event: { type: "open", command: "git status", read: true } },
  { name: "reopen", event: { type: "reopen" } },
  { name: "close", event: { type: "close" } },
  { name: "navigate", event: { type: "navigate" } },
  { name: "history", event: { type: "history" } },
  { name: "request", event: { type: "request" } },
  { name: "started", event: { type: "response", kind: "started", shell: "zsh", cwd: "/tmp" } },
  { name: "output", event: { type: "response", kind: "output", data: "x" } },
  { name: "exit", event: { type: "response", kind: "exit", code: 0, signal: null } },
  { name: "exitFailure", event: { type: "response", kind: "exit", code: 2, signal: null } },
  { name: "exitSignal", event: { type: "response", kind: "exit", code: 0, signal: 2 } },
  { name: "overflow", event: { type: "response", kind: "overflow" } },
  { name: "unreadable", event: { type: "response", kind: "unreadable" } },
  { name: "failure", event: { type: "failure", reason: "失敗" } },
  { name: "changed", event: { type: "changed" } },
  { name: "elapsed", event: { type: "elapsed" } },
  { name: "resize", event: { type: "resize", cols: 100, rows: 30 } },
  { name: "hide", event: { type: "hidden", leaving: false } },
  { name: "leave", event: { type: "hidden", leaving: true } },
  { name: "removed", event: { type: "removed" } },
];

function expected(
  phase: CommandShellPhase,
  read: boolean,
  name: string,
): [CommandShellPhase, CommandShellEffect] {
  const active = phase === "starting" || phase === "running";
  switch (name) {
    case "open":
    case "openRead":
      return phase === "closed" ? ["starting", "open"] : [phase, "none"];
    case "reopen":
    case "changed":
    case "elapsed":
    case "hide":
      return [phase, "none"];
    case "close":
      return phase === "closed" ? [phase, "none"] : ["closed", active ? "abort" : "return"];
    case "navigate":
    case "history":
      return ["closed", "discard"];
    case "request":
      return phase === "starting"
        ? [phase, "hold"]
        : phase === "running"
          ? [phase, "send"]
          : [phase, "none"];
    case "started":
      return phase === "starting" ? ["running", "showTarget"] : [phase, "none"];
    case "output":
      return phase === "running" ? [phase, "append"] : [phase, "none"];
    case "exit":
      return phase === "running"
        ? read
          ? ["closed", "read"]
          : ["result", "finish"]
        : [phase, "none"];
    case "exitFailure":
    case "exitSignal":
      return phase === "running" ? ["result", "finish"] : [phase, "none"];
    case "overflow":
    case "unreadable":
      return phase === "running" ? ["failure", "fail"] : [phase, "none"];
    case "failure":
      return active ? ["failure", "fail"] : [phase, "none"];
    case "resize":
      return [phase, "resize"];
    case "leave":
      return phase === "closed" ? [phase, "none"] : ["closed", "discard"];
    case "removed":
      return active ? ["failure", "fail"] : [phase, "none"];
    default:
      throw new Error(`未知の出来事: ${name}`);
  }
}

type Model = { phase: CommandShellPhase; read: boolean };
type Real = { phase: CommandShellPhase; read: boolean; real: CommandShellState };
function command(entry: { name: string; event: CommandShellEvent }): fc.Command<Model, Real> {
  return {
    check: () => true,
    toString: () => entry.name,
    run(model, real) {
      const [phase, effect] = expected(model.phase, model.read, entry.name);
      const result = transition(real.real, entry.event);
      expect({ phase: result.state.phase, effect: result.effect }).toEqual({ phase, effect });
      model.phase = phase;
      model.read = result.state.phase === "closed" ? false : result.state.read;
      real.real = result.state;
    },
  };
}

test.prop([fc.commands(events.map((entry) => fc.constant(command(entry))))])(
  "コマンド行のシェルコマンドの全状態で出来事を表どおりに処理する",
  (commands) => {
    for (const phase of phases)
      for (const read of phase === "closed" ? [false] : [false, true])
        for (const entry of events)
          fc.modelRun(
            () => ({
              model: { phase, read },
              real: { phase, read, real: { ...closedCommandShell(), phase, read } },
            }),
            [command(entry), ...commands],
          );
  },
);

it("出力が 10 万文字を超えるとそれ以上溜めず、失敗にする", () => {
  const running: CommandShellState = { ...closedCommandShell(), phase: "running", command: "x" };
  const exact = transition(running, {
    type: "response",
    kind: "output",
    data: "a".repeat(100_000),
  });
  expect({
    phase: exact.state.phase,
    effect: exact.effect,
    length: exact.state.output.length,
  }).toEqual({
    phase: "running",
    effect: "append",
    length: 100_000,
  });
  const over = transition(exact.state, { type: "response", kind: "output", data: "a" });
  expect({
    phase: over.state.phase,
    effect: over.effect,
    error: over.state.error,
    length: over.state.output.length,
  }).toEqual({
    phase: "failure",
    effect: "fail",
    error: commandShellOutputTooLong,
    length: 100_000,
  });
});

it.each([
  [
    "出力があふれる",
    { type: "response", kind: "overflow" } as CommandShellEvent,
    commandShellOutputTooLong,
  ],
  [
    "テキストとして読めない",
    { type: "response", kind: "unreadable" } as CommandShellEvent,
    commandShellUnreadable,
  ],
  ["削除される", { type: "removed" } as CommandShellEvent, commandShellRemoved],
])("%sと失敗の理由を残す", (_case, event, error) => {
  const running: CommandShellState = { ...closedCommandShell(), phase: "running", command: "x" };
  const result = transition(running, event);
  expect({ phase: result.state.phase, effect: result.effect, error: result.state.error }).toEqual({
    phase: "failure",
    effect: "fail",
    error,
  });
});

it("起動中に押した割り込みは保留し、大きさの変更も started まで保留する", () => {
  const opened = transition(closedCommandShell(), {
    type: "open",
    command: "vp test",
    read: false,
  });
  const held = transition(opened.state, { type: "request" });
  const resized = transition(held.state, { type: "resize", cols: 100, rows: 30 });
  expect({
    request: held.effect,
    resize: resized.effect,
    pendingInterrupt: resized.state.pendingInterrupt,
    pendingResize: resized.state.pendingResize,
  }).toEqual({
    request: "hold",
    resize: "resize",
    pendingInterrupt: true,
    pendingResize: true,
  });
  const started = transition(resized.state, {
    type: "response",
    kind: "started",
    shell: "zsh",
    cwd: "/tmp",
  });
  expect({
    phase: started.state.phase,
    shell: started.state.shell,
    cwd: started.state.cwd,
  }).toEqual({
    phase: "running",
    shell: "zsh",
    cwd: "/tmp",
  });
});

const wordChar = fc.constantFrom("a", "b", "/", ".", "-", "=", "漢", " ", "\t");
test.prop([
  fc.string({ unit: wordChar, maxLength: 12 }),
  fc.nat(20),
  fc.constantFrom(":", "/", "?", undefined),
])(
  "補完の対象の語は ! の直後の空白を除いた文字列からカーソルまでの最後の語で、前置きが : のときだけ切り出す",
  (body, raw, prefix) => {
    const input = `!${body}`;
    const cursor = Math.min(raw, input.length);
    const word = shellCompletionWord(input, cursor, prefix);
    if (prefix !== undefined && prefix !== ":") {
      expect(word).toBeNull();
      return;
    }
    let first = 1;
    while (first < input.length && (input[first] === " " || input[first] === "\t")) first += 1;
    if (cursor <= first) {
      expect(word).toBeNull();
      return;
    }
    expect(word).not.toBeNull();
    expect(word!.word).toBe(input.slice(word!.start, cursor));
    expect(word!.cursor).toBe(cursor);
    if (word!.index === 0) expect(word!.start).toBe(first);
    else expect([" ", "\t"]).toContain(input[word!.start - 1]);
  },
);

test.prop([
  fc
    .string({ unit: wordChar, maxLength: 12 })
    .filter((value) => value !== "" && !/[ \t]/.test(value)),
])("先頭の語は ! の直後から、2 つ目の語は空白の直後から切り出す", (word) => {
  expect(shellCompletionWord(`!${word}`, word.length + 1, ":")).toEqual({
    word,
    start: 1,
    cursor: word.length + 1,
    index: 0,
    text: word,
  });
  expect(shellCompletionWord(`!cmd ${word}`, word.length + 5, ":")).toEqual({
    word,
    start: 5,
    cursor: word.length + 5,
    index: 1,
    text: `cmd ${word}`,
  });
});

test.prop([fc.string({ maxLength: 30 })])(
  "前置きが : で入力の先頭が ! か r! のときだけシェルコマンドとして読み、後ろの文字をそのまま渡す",
  (input) => {
    const body = input.startsWith(":") ? input.slice(1) : input;
    const line = shellCommandLine(input);
    if (!body.startsWith("!") && !body.startsWith("r!")) {
      expect(line).toBeNull();
      return;
    }
    const read = body.startsWith("r!");
    const command = body.slice(read ? 2 : 1);
    if (command.trim() === "")
      expect(line).toEqual({ kind: "error", message: "実行するコマンドを入れてください" });
    else if (new TextEncoder().encode(command).length > maxShellCommandBytes)
      expect(line).toEqual({ kind: "error", message: "コマンドが長すぎます。64 KiB までです" });
    else expect(line).toEqual({ kind: "command", command, read });
  },
);

test.prop([fc.string({ maxLength: 20 }).filter((value) => value.trim() !== "")])(
  "シェルコマンドは ! の後ろの文字を 1 文字も変えずに渡す",
  (command) => {
    expect(shellCommandLine(`!${command}`)).toEqual({ kind: "command", command, read: false });
    expect(shellCommandLine(`r!${command}`)).toEqual({ kind: "command", command, read: true });
  },
);

test.prop([fc.string({ maxLength: 20 }), fc.constantFrom(":", "/", "?", undefined)])(
  "前置きが : で入力の先頭が ! のときだけシェルコマンドの補完と実行の対象にする",
  (input, prefix) => {
    expect(isShellCommandLine(input, prefix)).toBe(
      (prefix === undefined || prefix === ":") && (input.startsWith("!") || input.startsWith("r!")),
    );
  },
);

test.prop([
  fc.string({ maxLength: 20 }).filter((value) => !value.startsWith("!") && !value.startsWith("r!")),
])("入力の先頭が ! か r! でないときは補完の対象の語を切り出さない", (input) => {
  expect(shellCompletionWord(input, input.length, ":")).toBeNull();
});
