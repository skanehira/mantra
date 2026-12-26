import { posix } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { FileContentResponse } from "../files";
import { decodeFile, MAX_FILE_BYTES } from "./file-kind";
import {
  guardPath,
  locateConversationPath,
  type WorkspaceFileError,
  type WorkspaceReadFs,
} from "./path-guard";
import {
  workspaceContext,
  type WorkspaceContextDependencies,
  type WorkspaceScope,
} from "./workspace-context";

export type WorkspaceReadDependencies = WorkspaceContextDependencies & {
  fs: WorkspaceReadFs;
};

type Located = { path: string; absolutePath: string; shownPath?: string; outside?: boolean };

function shownOutside(path: string, home: string): string {
  const relative = posix.relative(home, path);
  return relative && !relative.startsWith("../") && !posix.isAbsolute(relative)
    ? `~/${relative}`
    : path;
}

async function locate(
  scope: WorkspaceScope,
  cwd: string,
  input: string,
  rejected: WorkspaceFileError,
  deps: WorkspaceReadDependencies,
): Promise<Result<Located, WorkspaceFileError>> {
  if (scope.kind !== "conversation" || !(input.startsWith("/") || input.startsWith("~/")))
    return guardPath(cwd, input, deps.fs, rejected);
  const located = await locateConversationPath(cwd, input, deps.fs);
  if (located.isErr()) return err(located.error);
  if (!located.value.inside)
    return ok({
      path: located.value.path,
      absolutePath: located.value.absolutePath,
      shownPath: shownOutside(located.value.path, deps.fs.home),
      outside: true,
    });
  const guarded = await guardPath(cwd, located.value.path, deps.fs, rejected);
  if (guarded.isErr()) return err(guarded.error);
  return ok({ ...guarded.value, shownPath: guarded.value.path, outside: false });
}

export async function readFile(
  scope: WorkspaceScope,
  path: string,
  deps: WorkspaceReadDependencies,
): Promise<Result<FileContentResponse, WorkspaceFileError>> {
  const context = await workspaceContext(scope, deps);
  if (context.isErr()) return err(context.error);
  const located = await locate(scope, context.value.cwd, path, context.value.outside, deps);
  if (located.isErr()) return err(located.error);
  const { absolutePath, ...shown } = located.value;
  const info = await deps.fs.stat(absolutePath);
  if (info.isErr()) return err(info.error);
  if (info.value.directory)
    return err({
      code: "invalid_input",
      message: shown.outside
        ? `ディレクトリは開けません: ${path}`
        : "ディレクトリは開けません。ファイルツリーで開いてください",
    });
  const base = { ...shown, size: info.value.size };
  if (base.size > MAX_FILE_BYTES) return ok({ ...base, kind: "too_large" });
  const bytes = await deps.fs.read(absolutePath);
  if (bytes.isErr()) return err(bytes.error);
  return ok({ ...base, ...decodeFile(bytes.value) });
}
