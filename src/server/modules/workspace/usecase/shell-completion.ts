import { basename } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type {
  CommandShellTarget,
  ShellComplete,
  ShellCompletionCandidate,
} from "../../../../shared/api/command-shell";
import { parseCompletionText, shellCompletionCandidates } from "../domain/shell-completion";
import type { TerminalDependencies, TerminalError } from "../domain/terminal-ports";
import { resolveTerminalLocation } from "./open-terminal";

export type ShellCompletionWorkerOutcome =
  | { status: "listed"; candidates: ShellCompletionCandidate[] }
  | { status: "gone" }
  | { status: "canceled" }
  | { status: "unavailable"; reason: "timeout" | "exited" | "startup_failed" };

export type ShellCompletionWorkerPort = {
  complete(
    input: { id: string; cwd: string; text: string },
    signal?: AbortSignal,
  ): Promise<ShellCompletionWorkerOutcome>;
};

export type ShellCompletionDependencies = {
  env: NodeJS.ProcessEnv;
  stat(path: string): Promise<"directory" | "missing" | "error">;
  location: TerminalDependencies["location"];
  completion: ShellCompletionWorkerPort;
  id: () => string;
};

export async function completeShell(
  input: { target: CommandShellTarget; text: string },
  deps: ShellCompletionDependencies,
  signal?: AbortSignal,
): Promise<Result<ShellComplete, TerminalError>> {
  const parsed = parseCompletionText(input.text);
  if (parsed.isErr()) return err(parsed.error);
  const location = resolveTerminalLocation(input.target, deps);
  if (location.isErr()) return err(location.error);
  if ((await deps.stat(location.value.path)) === "missing")
    return err({ code: "conflict", message: "実行先の場所が見つかりません" });
  const shell = deps.env.SHELL || "/bin/zsh";
  if (basename(shell) !== "zsh") return ok({ status: "unavailable", reason: "not_zsh" });
  const outcome = await deps.completion.complete(
    { id: deps.id(), cwd: location.value.path, text: parsed.value },
    signal,
  );
  if (outcome.status === "listed")
    return ok({ status: "listed", ...shellCompletionCandidates(outcome.candidates) });
  if (outcome.status === "gone")
    return err({ code: "conflict", message: "実行先の場所が見つかりません" });
  if (outcome.status === "canceled") return ok({ status: "unavailable", reason: "timeout" });
  return ok({ status: "unavailable", reason: outcome.reason });
}
