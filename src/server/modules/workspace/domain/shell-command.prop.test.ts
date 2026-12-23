import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  emptyShellCommandMessage,
  lineShellCommandMessage,
  longShellCommandMessage,
  maxShellCommandBytes,
} from "../../../../shared/api/command-shell";
import { parseShellCommand, shellCommandArgs, shellEnvironment } from "./shell-command";

const text = fc.string({ maxLength: 60 });

test.prop([text])(
  "コマンドは前後の空白を除いて空でなく NUL と改行を含まず 64 KiB 以下なら、1 文字も変えずに受け取る",
  (command) => {
    const valid =
      command.trim() !== "" &&
      !/[\0\n\r]/.test(command) &&
      new TextEncoder().encode(command).length <= maxShellCommandBytes;
    const result = parseShellCommand(command);
    if (valid) {
      expect(result.isOk()).toBe(true);
      expect(result._unsafeUnwrap()).toBe(command);
    } else {
      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        const message =
          command.trim() === ""
            ? emptyShellCommandMessage
            : /[\0\n\r]/.test(command)
              ? lineShellCommandMessage
              : longShellCommandMessage;
        expect(result.error).toEqual({ code: "invalid_input", message });
      }
    }
  },
);

test("コマンドの長さは UTF-8 のバイト数で 64 KiB まで通し、1 バイト超えると断る", () => {
  expect(parseShellCommand("a".repeat(maxShellCommandBytes)).isOk()).toBe(true);
  expect(parseShellCommand("a".repeat(maxShellCommandBytes + 1)).isErr()).toBe(true);
  const multibyte = "あ".repeat(Math.floor(maxShellCommandBytes / 3));
  expect(new TextEncoder().encode(multibyte).length).toBeLessThan(maxShellCommandBytes);
  expect(parseShellCommand(multibyte).isOk()).toBe(true);
  expect(
    parseShellCommand(
      multibyte + "a".repeat(maxShellCommandBytes - new TextEncoder().encode(multibyte).length + 1),
    ).isErr(),
  ).toBe(true);
});

test.prop([
  fc.string({ maxLength: 40 }).filter((value) => value.trim() !== "" && !/[\0\n\r]/.test(value)),
])("シェルに渡す引数は、コマンドを 1 文字も変えず -c の 1 引数として渡す", (command) => {
  const args = shellCommandArgs(command);
  expect(args).toEqual(["-c", command]);
  expect(args[1]).toBe(command);
});

const envKey = fc.constantFrom(
  "HOME",
  "PATH",
  "SHELL",
  "MANTRA_AGENT",
  "MANTRA_RUNNER_SOCKET",
  "OLLAMA_API_KEY",
  "FIREWORKS_API_KEY",
  "TERM",
);
test.prop([fc.array(fc.tuple(envKey, fc.string({ maxLength: 20 })), { maxLength: 12 })])(
  "環境変数から MANTRA_ で始まるものと API の鍵だけを除き、ほかの値をそのまま渡す",
  (pairs) => {
    const env = Object.fromEntries(pairs);
    const filtered = shellEnvironment(env);
    const expected = Object.fromEntries(
      pairs.filter(
        ([key]) =>
          !key.startsWith("MANTRA_") && key !== "OLLAMA_API_KEY" && key !== "FIREWORKS_API_KEY",
      ),
    );
    expect(filtered).toEqual(expected);
  },
);
