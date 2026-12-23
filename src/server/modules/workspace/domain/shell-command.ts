import { err, ok, type Result } from "neverthrow";
import {
  emptyShellCommandMessage,
  lineShellCommandMessage,
  longShellCommandMessage,
  maxShellCommandBytes,
} from "../../../../shared/api/command-shell";
import type { TerminalError } from "./terminal-ports";

export function parseShellCommand(input: string): Result<string, TerminalError> {
  if (input.trim() === "") return err({ code: "invalid_input", message: emptyShellCommandMessage });
  if (/[\0\n\r]/.test(input))
    return err({ code: "invalid_input", message: lineShellCommandMessage });
  if (new TextEncoder().encode(input).length > maxShellCommandBytes)
    return err({ code: "invalid_input", message: longShellCommandMessage });
  return ok(input);
}

export function shellCommandArgs(command: string): string[] {
  return ["-c", command];
}

export function shellEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        value !== undefined &&
        !key.startsWith("MANTRA_") &&
        key !== "OLLAMA_API_KEY" &&
        key !== "FIREWORKS_API_KEY",
    ),
  ) as Record<string, string>;
}
