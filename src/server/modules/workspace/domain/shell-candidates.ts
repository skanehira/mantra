import { resolve } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { ShellCommands } from "../../../../shared/api/command-shell";
import { orderDirectoryEntries } from "./directory-entries";
import type { DirectoryItem } from "./ports";
import type { TerminalError } from "./terminal-ports";

export const shellCandidateLimit = 5000;

const pathFormError: TerminalError = {
  code: "invalid_input",
  message: "パスは / で終わる形で指定してください。",
};
const pathLineError: TerminalError = {
  code: "invalid_input",
  message: "パスに改行と NUL は書けません。",
};

export function parseShellDirectoryPath(path: string): Result<string, TerminalError> {
  if (path === "") return ok(path);
  if (/[\0\n\r]/.test(path)) return err(pathLineError);
  if (!path.endsWith("/")) return err(pathFormError);
  return ok(path);
}

export function resolveShellDirectory(path: string, places: { home: string; cwd: string }): string {
  if (path === "") return places.cwd;
  if (path.startsWith("/")) return resolve(path);
  if (path.startsWith("~/")) return resolve(places.home, path.slice(2));
  return resolve(places.cwd, path);
}

export function isExecutableFile(file: { isFile(): boolean; mode: number }): boolean {
  return file.isFile() && (file.mode & 0o111) !== 0;
}

const byName = (a: string, b: string) => {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

export function shellCommandNames(names: readonly string[]): ShellCommands {
  const unique = [...new Set(names)].toSorted(byName);
  return {
    names: unique.slice(0, shellCandidateLimit),
    truncated: unique.length > shellCandidateLimit,
  };
}

export function shellDirectoryCandidates(entries: readonly DirectoryItem[]): {
  entries: DirectoryItem[];
  truncated: boolean;
} {
  return orderDirectoryEntries(entries);
}
