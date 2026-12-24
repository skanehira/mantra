import type { Dirent } from "node:fs";
import { readdir, stat as statFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import { ulid } from "ulid";
import type { ShellCommands } from "../../../../shared/api/command-shell";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { isExecutableFile, shellCommandNames } from "../domain/shell-candidates";
import type { TerminalError } from "../domain/terminal-ports";
import type { ShellCandidatesDependencies } from "../usecase/shell-candidates";
import type { ShellCompletionWorkerPort } from "../usecase/shell-completion";
import {
  nodeDirectories,
  nodeWait,
  readDirectoryItems,
  withinReadLimit,
  type DirectoryReader,
  type ReadWait,
} from "./directory-reader";
import { createShellCompletionWorker } from "./shell-completion-worker";
import { createTerminalLocation } from "./terminal-location";

export type ShellCandidateReader = {
  readdir(path: string): Promise<Dirent[]>;
  stat(path: string): Promise<{ isFile(): boolean; mode: number }>;
};

const defaultReader: ShellCandidateReader = {
  readdir: (path) => readdir(path, { withFileTypes: true }),
  stat: statFile,
};

export async function readPathCommands(
  pathValue: string | undefined,
  reader: ShellCandidateReader = defaultReader,
): Promise<Result<ShellCommands, TerminalError>> {
  try {
    const directories = (pathValue ?? "").split(":").filter(Boolean);
    const names: string[] = [];
    for (const directory of directories) {
      let entries: Dirent[];
      try {
        entries = await reader.readdir(directory);
      } catch {
        continue;
      }
      const found = await Promise.all(
        entries.map(async (entry) => {
          try {
            const info = await reader.stat(join(directory, entry.name));
            return isExecutableFile(info) ? entry.name : undefined;
          } catch {
            return undefined;
          }
        }),
      );
      for (const name of found) if (name !== undefined) names.push(name);
    }
    return ok(shellCommandNames(names));
  } catch {
    return err({ code: "internal", message: "コマンドの一覧を読み取れませんでした。" });
  }
}

export function createShellCandidatesDependencies(
  database: () => OpenedDatabase,
  options: {
    env?: NodeJS.ProcessEnv;
    home?: string;
    reader?: ShellCandidateReader;
    wait?: ReadWait;
    directories?: DirectoryReader;
    completion?: ShellCompletionWorkerPort;
    id?: () => string;
  } = {},
): ShellCandidatesDependencies {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const reader = options.reader ?? defaultReader;
  const directories = options.directories ?? nodeDirectories;
  const wait = options.wait ?? nodeWait;
  return {
    home,
    env,
    completion: options.completion ?? createShellCompletionWorker({ env, home }),
    id: options.id ?? ulid,
    commands: () => readPathCommands(env.PATH, reader),
    directories: {
      read: (path) => readDirectoryItems(directories, path),
      withinLimit: (work, timedOut) => withinReadLimit(wait, work, timedOut),
    },
    stat: async (path) => {
      try {
        const info = await statFile(path);
        return info.isDirectory() ? "directory" : "missing";
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "error";
      }
    },
    location: createTerminalLocation(() => database().db, home),
  };
}
