import type { OpenedDatabase } from "../../../../shared/db/open";
import type { Workspace, WorkspaceProject } from "../../../../shared/api/workspaces";
import type { WorkspaceRepository } from "../domain/project-settings";
import type { TerminalSessionsPort } from "../domain/terminal-ports";

export function createWorkspaceRepository(
  database: () => OpenedDatabase,
  terminals?: () => Pick<TerminalSessionsPort, "projectId">,
): WorkspaceRepository {
  return {
    list() {
      const rows = database()
        .sqlite.prepare(`SELECT w.id,w.name,p.id AS projectId
          FROM workspaces w LEFT JOIN projects p ON p.workspace_id=w.id AND p.removed_at IS NULL
          ORDER BY w.created_at,w.id,p.rowid`)
        .all() as { id: string; name: string; projectId: string | null }[];
      const spaces = new Map<string, Workspace>();
      for (const { id, name, projectId } of rows) {
        const space = spaces.get(id) ?? { id, name, projectIds: [] };
        if (projectId !== null) space.projectIds.push(projectId);
        spaces.set(id, space);
      }
      return [...spaces.values()];
    },
    projects(id) {
      const db = database().sqlite;
      if (!db.prepare("SELECT 1 FROM workspaces WHERE id=?").get(id)) return undefined;
      const rows = db
        .prepare(
          "SELECT id, name, rowid AS rowId, COALESCE(sort_order, rowid) AS sortValue FROM projects WHERE workspace_id=? AND removed_at IS NULL ORDER BY rowid",
        )
        .all(id) as { id: string; name: string; rowId: number; sortValue: number }[];
      return rows
        .map((row, colorIndex): WorkspaceProject & { rowId: number; sortValue: number } => ({
          ...row,
          colorIndex,
        }))
        .sort((a, b) => a.sortValue - b.sortValue || a.rowId - b.rowId)
        .map(({ id: projectId, name, colorIndex }) => ({ id: projectId, name, colorIndex }));
    },
    deleteEmpty(id) {
      const db = database().sqlite;
      const updated = db
        .prepare(
          "UPDATE projects SET workspace_id=NULL,settings_revision=settings_revision+1 WHERE workspace_id=? RETURNING id",
        )
        .all(id) as { id: string }[];
      db.prepare("DELETE FROM workspaces WHERE id=?").run(id);
      return updated.map((row) => row.id);
    },
    exists(id) {
      return !!database().sqlite.prepare("SELECT 1 FROM workspaces WHERE id=?").get(id);
    },
    create(id, name, createdAt) {
      return (
        database()
          .sqlite.prepare(
            "INSERT INTO workspaces (id,name,created_at) VALUES (?,?,?) ON CONFLICT(name) DO NOTHING",
          )
          .run(id, name, createdAt).changes === 1
      );
    },
    contains(workspaceId, { kind, target }) {
      const project = kind === "terminal" ? terminals?.().projectId(target) : target;
      if (!project) return false;
      const source =
        kind === "terminal" ? "?" : "(SELECT project_id FROM conversations WHERE id=?)";
      const scope = workspaceId === null ? [] : [workspaceId];
      return !!database()
        .sqlite.prepare(
          `SELECT 1 FROM projects WHERE ${scope.length ? "workspace_id=? AND " : ""}removed_at IS NULL AND id=${source}`,
        )
        .get(...scope, project);
    },
  };
}
