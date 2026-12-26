import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { ResultAsync, type Result } from "neverthrow";
import type { WorkspaceFileError, WorkspaceReadFs } from "./path-guard";

export type WorkspaceFileInfo = {
  size: number;
  directory: boolean;
  file: boolean;
  modified: number;
};
export type WorkspaceFs = Omit<WorkspaceReadFs, "stat"> & {
  stat(path: string): Promise<Result<WorkspaceFileInfo, WorkspaceFileError>>;
};

function fileError(error: unknown): WorkspaceFileError {
  if (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  )
    return { code: "not_found", message: "ファイルがありません" };
  return { code: "internal", message: "ファイルを読み取れませんでした" };
}

export function createFileSystem(home: string): WorkspaceFs {
  return {
    home,
    realpath: async (path) => ResultAsync.fromPromise(realpath(path), fileError),
    lstat: async (path) =>
      ResultAsync.fromPromise(lstat(path), fileError).map((info) => ({
        symbolicLink: info.isSymbolicLink(),
      })),
    readlink: async (path) => ResultAsync.fromPromise(readlink(path), fileError),
    stat: async (path) =>
      ResultAsync.fromPromise(stat(path), fileError).map((info) => ({
        size: info.size,
        directory: info.isDirectory(),
        file: info.isFile(),
        modified: info.mtimeMs,
      })),
    read: async (path) => ResultAsync.fromPromise(readFile(path), fileError),
  };
}
