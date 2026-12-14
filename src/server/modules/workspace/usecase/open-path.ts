import { err, ok, type Result } from "neverthrow";
import type { OpenPathResponse } from "../../../../shared/files";
import { guardPath } from "../domain/path-guard";
import type { WorkspaceDependencies, WorkspaceError } from "../domain/ports";
import { workspaceContext, type WorkspaceScope } from "./workspace-context";

export async function openPath(
  scope: WorkspaceScope,
  path: string,
  deps: WorkspaceDependencies,
): Promise<Result<OpenPathResponse, WorkspaceError>> {
  const context = await workspaceContext(scope, deps);
  if (context.isErr()) return err(context.error);
  const guarded = await guardPath(context.value.cwd, path, deps.fs, context.value.outside);
  if (guarded.isErr()) return err(guarded.error);
  const opened = await deps.systemOpen.open(guarded.value.absolutePath);
  if (opened.isErr()) return err(opened.error);
  return ok({ path: guarded.value.path });
}
