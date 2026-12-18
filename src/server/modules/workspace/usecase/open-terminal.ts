import { err, type Result } from "neverthrow";
import type { OpenTerminalInput } from "../../../../shared/api/terminal";
import type {
  TerminalDependencies,
  TerminalLocation,
  TerminalError,
  SendPromptOutput,
} from "../domain/terminal-ports";

export function openTerminal(input: OpenTerminalInput, deps: TerminalDependencies) {
  return withLocation(input, deps, false, (location) => deps.sessions.open(location, input));
}

export function openPromptShell(
  input: OpenTerminalInput,
  deps: TerminalDependencies,
  send: SendPromptOutput,
) {
  return withLocation(input, deps, true, (location) =>
    deps.sessions.openPrompt(location, input, send),
  );
}

function withLocation<T>(
  input: OpenTerminalInput,
  deps: TerminalDependencies,
  prompt: boolean,
  open: (location: TerminalLocation) => Result<T, TerminalError>,
) {
  const initial = deps.location(input, prompt);
  if (initial.isErr()) return err(initial.error);
  if (initial.value.worktreeId === null) return open(initial.value);

  const access = deps.activity.acquire([initial.value.worktreeId]);
  if (access.isErr()) return err(access.error);
  try {
    const current = deps.location(input, prompt);
    if (current.isErr()) return err(current.error);
    if (
      current.value.worktreeId !== initial.value.worktreeId ||
      current.value.path !== initial.value.path
    )
      return err({
        code: "conflict" as const,
        message: "作業場所が変わりました。画面を読み直してから開いてください。",
      });
    return open(current.value);
  } finally {
    access.value.release();
  }
}
