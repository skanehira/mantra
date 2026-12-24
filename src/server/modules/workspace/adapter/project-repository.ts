import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { resolveProjectAgent } from "../../../../shared/agent";
import { projects, settings } from "../../../../shared/db/schema";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { projectStopTargets } from "../../../../shared/project/stop-targets";
import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import type { ProjectRepository } from "../domain/project-settings";

export function storedProjectAgents(database: () => OpenedDatabase) {
  return database()
    .db.select({ agent: projects.agent })
    .from(projects)
    .where(isNull(projects.removedAt))
    .all()
    .map((row) => row.agent);
}

export function storedDefaultAgent(database: () => OpenedDatabase) {
  const rows = database()
    .db.select()
    .from(settings)
    .where(inArray(settings.key, Object.values(defaultAgentKeys)))
    .all();
  return defaultAgentRead(
    new Map(rows.map((row) => [row.key, row.value])),
    storedProjectAgents(database),
  );
}

export function createProjectRepository(database: () => OpenedDatabase): ProjectRepository {
  const defaultAgent = () => storedDefaultAgent(database);
  return {
    defaultAgent,
    find: (id) => database().db.select().from(projects).where(eq(projects.id, id)).get(),
    findPath: (path) => database().db.select().from(projects).where(eq(projects.path, path)).get(),
    nameTaken: (name, exceptId) =>
      database()
        .db.select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.name, name),
            isNull(projects.removedAt),
            exceptId === undefined ? undefined : ne(projects.id, exceptId),
          ),
        )
        .get() !== undefined,
    create: (project) => {
      database().db.insert(projects).values(project).run();
    },
    update: (id, patch) =>
      database()
        .db.update(projects)
        .set({ ...patch, settingsRevision: sql`${projects.settingsRevision} + 1` })
        .where(eq(projects.id, id))
        .returning()
        .get(),
    orderRows: () =>
      (
        database()
          .sqlite.prepare(
            "SELECT id, removed_at IS NOT NULL AS removed, rowid AS rowId, sort_order AS sortOrder FROM projects ORDER BY COALESCE(sort_order, rowid), rowid",
          )
          .all() as {
          id: string;
          removed: number;
          rowId: number;
          sortOrder: number | null;
        }[]
      ).map((row) => ({ ...row, removed: row.removed !== 0 })),
    nextSortOrder: () =>
      (
        database()
          .sqlite.prepare(
            "SELECT COALESCE(MAX(COALESCE(sort_order, rowid)), 0) + 1 AS next FROM projects",
          )
          .get() as { next: number }
      ).next,
    saveSortOrders: (entries) => {
      const statement = database().sqlite.prepare(
        "UPDATE projects SET sort_order = ? WHERE id = ?",
      );
      for (const { id, sortOrder } of entries) statement.run(sortOrder, id);
    },
    settings({
      removedAt: _removedAt,
      workspaceId: _workspaceId,
      sortOrder: _sortOrder,
      ...project
    }) {
      const { sqlite } = database();
      const { agent, apiProvider, model, modelApiProvider, ...rest } = project;
      const resolved = resolveProjectAgent(
        { agent, apiProvider, model, modelApiProvider },
        defaultAgent(),
      );
      return {
        ...rest,
        agent,
        apiProvider,
        model,
        modelApiProvider,
        resolvedAgent: resolved.agent,
        resolvedApiProvider: resolved.apiProvider,
        resolvedModel: resolved.model,
        stopTargetCount: projectStopTargets(sqlite, project.id).length,
      };
    },
  };
}
