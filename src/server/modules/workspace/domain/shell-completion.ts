import { err, ok, type Result } from "neverthrow";
import {
  emptyShellCompletionMessage,
  lineShellCompletionMessage,
  longShellCompletionMessage,
  maxShellCompletionBytes,
  type ShellCompletionCandidate,
} from "../../../../shared/api/command-shell";
import { shellCandidateLimit } from "./shell-candidates";
import type { TerminalError } from "./terminal-ports";

export function parseCompletionText(input: string): Result<string, TerminalError> {
  if (input.trim() === "")
    return err({ code: "invalid_input", message: emptyShellCompletionMessage });
  if (/[\0\n\r]/.test(input))
    return err({ code: "invalid_input", message: lineShellCompletionMessage });
  if (new TextEncoder().encode(input).length > maxShellCompletionBytes)
    return err({ code: "invalid_input", message: longShellCompletionMessage });
  return ok(input);
}

export function shellCompletionCandidates(raw: readonly ShellCompletionCandidate[]): {
  candidates: ShellCompletionCandidate[];
  truncated: boolean;
} {
  const seen = new Set<string>();
  const unique: ShellCompletionCandidate[] = [];
  for (const item of raw) {
    const text = item.text.replace(/[ \t]+$/u, "");
    if (text === "") continue;
    const normalized = item.directory && !text.endsWith("/") ? `${text}/` : text;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push({ text: normalized, directory: item.directory });
  }
  return {
    candidates: unique.slice(0, shellCandidateLimit),
    truncated: unique.length > shellCandidateLimit,
  };
}
