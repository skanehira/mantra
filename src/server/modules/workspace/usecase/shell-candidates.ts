import { err, ok, type Result } from "neverthrow";
import type {
  CommandShellTarget,
  ShellCommands,
  ShellDirectory,
} from "../../../../shared/api/command-shell";
import type { DirectoryPort } from "../domain/ports";
import {
  parseShellDirectoryPath,
  resolveShellDirectory,
  shellDirectoryCandidates,
} from "../domain/shell-candidates";
import type { TerminalDependencies, TerminalError } from "../domain/terminal-ports";
import { resolveTerminalLocation } from "./open-terminal";
import type { ShellCompletionDependencies } from "./shell-completion";

export type ShellCandidatesDependencies = ShellCompletionDependencies & {
  home: string;
  commands(): Promise<Result<ShellCommands, TerminalError>>;
  directories: Pick<DirectoryPort, "read" | "withinLimit">;
  stat(path: string): Promise<"directory" | "missing" | "error">;
  location: TerminalDependencies["location"];
};

export async function listShellCommands(
  deps: Pick<ShellCandidatesDependencies, "commands">,
): Promise<Result<ShellCommands, TerminalError>> {
  return deps.commands();
}

export async function listShellDirectory(
  input: { target: CommandShellTarget; path: string },
  deps: ShellCandidatesDependencies,
): Promise<Result<ShellDirectory, TerminalError>> {
  const parsed = parseShellDirectoryPath(input.path);
  if (parsed.isErr()) return err(parsed.error);
  const location = resolveTerminalLocation(input.target, deps);
  if (location.isErr()) return err(location.error);
  if ((await deps.stat(location.value.path)) === "missing")
    return err({ code: "conflict", message: "実行先の場所が見つかりません" });
  const target = resolveShellDirectory(parsed.value, {
    home: deps.home,
    cwd: location.value.path,
  });
  return ok(
    await deps.directories.withinLimit(
      async (): Promise<ShellDirectory> => {
        const listing = await deps.directories.read(target);
        if (listing.kind !== "listed")
          return { entries: [], truncated: false, status: listing.kind };
        return { ...shellDirectoryCandidates(listing.entries), status: "listed" };
      },
      { entries: [], truncated: false, status: "unreadable" },
    ),
  );
}
