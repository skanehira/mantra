import { err, ok, type Result } from "neverthrow";
import type { WorkspaceFileError, WorkspaceReadFs } from "./path-guard";
import {
  worktreePreparationBlockedMessage,
  type WorktreePreparationState,
} from "./worktree-preparation";

export type WorkspaceScope = { kind: "conversation" | "project"; id: string };
export type WorkspaceRoot = { cwd: string; outside: WorkspaceFileError };
export type WorkspaceContextDependencies = {
  fs: Pick<WorkspaceReadFs, "stat">;
  repository: {
    conversation(
      id: string,
    ): Result<
      { cwd: string; preparation?: WorktreePreparationState | null } | undefined,
      WorkspaceFileError
    >;
    project(id: string): Result<{ path: string } | undefined, WorkspaceFileError>;
  };
};

const texts = {
  conversation: {
    missing: "会話がありません",
    directory: (cwd: string) => `この会話の作業ディレクトリがありません (${cwd})`,
    outside: "会話のディレクトリの外のファイルは開けません",
  },
  project: {
    missing: "プロジェクトが見つかりません。",
    directory: (cwd: string) => `このプロジェクトのディレクトリがありません (${cwd})`,
    outside: "プロジェクトのディレクトリの外のファイルは開けません",
  },
};

export async function workspaceContext(
  scope: WorkspaceScope,
  deps: WorkspaceContextDependencies,
): Promise<Result<WorkspaceRoot, WorkspaceFileError>> {
  const text = texts[scope.kind];
  const found =
    scope.kind === "project"
      ? deps.repository
          .project(scope.id)
          .map((project) => project && { cwd: project.path, preparation: null })
      : deps.repository.conversation(scope.id);
  if (found.isErr()) return err(found.error);
  if (!found.value) return err({ code: "not_found", message: text.missing });
  if (
    scope.kind === "conversation" &&
    found.value.preparation &&
    found.value.preparation !== "ready"
  )
    return err({
      code: "conflict",
      message: worktreePreparationBlockedMessage(found.value.preparation, "use"),
    });
  const { cwd } = found.value;
  const info = await deps.fs.stat(cwd);
  if ((info.isErr() && info.error.code === "not_found") || (info.isOk() && !info.value.directory))
    return err({ code: "conflict", message: text.directory(cwd) });
  if (info.isErr()) return err(info.error);
  return ok({ cwd, outside: { code: "invalid_input", message: text.outside } });
}
