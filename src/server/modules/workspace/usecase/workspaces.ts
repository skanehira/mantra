import { err, ok, type Result } from "neverthrow";
import {
  allWorkspacesId,
  allWorkspacesName,
  defaultWorkspaceId,
  type Workspace,
  type WorkspaceProject,
  type WorkspaceTarget,
} from "../../../../shared/api/workspaces";
import type {
  ProjectDependencies,
  ProjectError,
  WorkspaceChange,
} from "../domain/project-settings";

export const workspaceNotFound: ProjectError = {
  code: "not_found",
  message: "ワークスペースが見つかりません。選び直してください。",
};
export function createWorkspace(
  name: string,
  deps: ProjectDependencies,
): Result<Workspace, ProjectError> {
  const id = deps.id();
  if (name === allWorkspacesName || !deps.workspaces.create(id, name, deps.now()))
    return err({ code: "conflict", message: "この名前は使用中です。" });
  void deps.workspacesChanged({ registeredIds: [], updatedIds: [] });
  return ok({ id, name, projectIds: [] });
}
export function containsTarget(
  id: string,
  target: WorkspaceTarget,
  deps: ProjectDependencies,
): Result<{ included: boolean }, ProjectError> {
  if (id === allWorkspacesId) return ok({ included: deps.workspaces.contains(null, target) });
  if (!deps.workspaces.exists(id)) return err(workspaceNotFound);
  return ok({ included: deps.workspaces.contains(id, target) });
}

export function workspaceProjects(
  id: string,
  deps: ProjectDependencies,
): Result<{ projects: WorkspaceProject[] }, ProjectError> {
  const projects = deps.workspaces.projects(id);
  return projects ? ok({ projects }) : err(workspaceNotFound);
}

export async function deleteWorkspace(
  id: string,
  expectedProjectIds: string[],
  deps: ProjectDependencies,
): Promise<Result<void, ProjectError>> {
  if (id === defaultWorkspaceId)
    return err({ code: "conflict", message: "デフォルトは削除できません。" });
  const expected = new Set(expectedProjectIds);
  const result = deps.transaction((): Result<WorkspaceChange, ProjectError> => {
    const projects = deps.workspaces.projects(id);
    if (!projects) return err(workspaceNotFound);
    if (!deps.workspaces.exists(defaultWorkspaceId))
      return err({
        code: "internal",
        message: "デフォルトが見つからないため削除できません。データを確認してください。",
      });
    if (projects.length !== expected.size || projects.some((project) => !expected.has(project.id)))
      return err({ code: "conflict", message: "所属が変わりました。もう一度確認してください。" });
    const updatedIds = deps.workspaces.moveAllAndDelete(id);
    return ok({ registeredIds: projects.map((project) => project.id), updatedIds });
  });
  if (result.isErr()) return err(result.error);
  await deps.workspacesChanged(result.value);
  return ok(undefined);
}
