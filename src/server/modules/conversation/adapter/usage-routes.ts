import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversations,
  completionUsage,
  conversationEvents,
  issues,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { getUsage, type UsageDependencies } from "../usecase/get-usage";
import { readUsageWindows } from "./usage-windows-repository";

export function createUsageDependencies(
  database: () => OpenedDatabase,
  now = Date.now,
): UsageDependencies {
  return {
    now,
    windows: () => readUsageWindows(database().sqlite),
    read(from, until, consume, workspaceId) {
      return database().db.transaction((db) => {
        const visibleProject = and(
          isNull(projects.removedAt),
          workspaceId === undefined ? undefined : eq(projects.workspaceId, workspaceId),
        );
        const visibleConversations = sql`
          WITH RECURSIVE visible(id) AS (
            SELECT root.id FROM conversations AS root
            JOIN projects ON projects.id = root.project_id
            WHERE root.parent_conversation_id IS NULL AND ${visibleProject}
            UNION ALL
            SELECT thread.id FROM conversations AS thread
            JOIN visible ON visible.id = thread.parent_conversation_id
          )
          SELECT id FROM visible`;
        const active = db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(visibleProject)
          .all();
        const threads = db
          .select({
            id: conversations.id,
            projectId: conversations.projectId,
            agent: conversations.agent,
            issueId: conversations.issueId,
            parentConversationId: conversations.parentConversationId,
          })
          .from(conversations)
          .where(sql`${conversations.id} IN (${visibleConversations})`)
          .all();
        const items = db
          .select({
            id: issues.id,
            projectId: issues.projectId,
            title: issues.title,
            number: issues.number,
          })
          .from(issues)
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(visibleProject)
          .all();
        const reading = db
          .select({ value: settings.value })
          .from(settings)
          .where(eq(settings.key, "usage.rate_limit"))
          .get();

        const events = db
          .select({
            conversationId: conversationEvents.conversationId,
            createdAt: conversationEvents.createdAt,
            type: conversationEvents.type,
            payload: conversationEvents.payload,
            previousCost: sql<number | null>`CASE WHEN conversation_events.type='turn_end' THEN (
            SELECT json_extract(prior.payload, '$.cost_usd') FROM conversation_events AS prior
            WHERE prior.conversation_id = conversation_events.conversation_id
              AND prior.seq < conversation_events.seq AND prior.type = 'turn_end'
              AND coalesce(json_extract(prior.payload, '$.agent.agent'), conversations.agent) <> 'dsh'
              AND json_extract(prior.payload, '$.cost_usd') IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM conversation_events AS boundary
                WHERE boundary.conversation_id=prior.conversation_id AND boundary.type='agent_changed'
                  AND boundary.seq > prior.seq AND boundary.seq < conversation_events.seq
              )
            ORDER BY prior.seq DESC LIMIT 1
          ) END`,
          })
          .from(conversationEvents)
          .innerJoin(conversations, eq(conversations.id, conversationEvents.conversationId))
          .where(sql`${conversationEvents.conversationId} IN (${visibleConversations})
            AND ${conversationEvents.createdAt} BETWEEN ${from} AND ${until}
            AND (${conversationEvents.type} = 'subagent_ended' OR
              (${conversationEvents.type} = 'turn_end' AND
                coalesce(json_extract(${conversationEvents.payload}, '$.agent.agent'), ${conversations.agent}) <> 'dsh'))`)
          .orderBy(asc(conversationEvents.conversationId), asc(conversationEvents.seq))
          .all();
        const calls = db
          .select()
          .from(completionUsage)
          .where(
            and(
              sql`${completionUsage.createdAt} BETWEEN ${from} AND ${until}`,
              or(
                sql`${completionUsage.conversationId} IN (${visibleConversations})`,
                workspaceId === undefined ? isNull(completionUsage.conversationId) : undefined,
              ),
            ),
          )
          .all();
        return consume({
          projects: active,
          conversations: threads,
          issues: items,
          events,
          calls,
          rateLimit: reading?.value,
        });
      });
    },
  };
}

export function createUsageRoutes(deps: UsageDependencies) {
  return new Hono()
    .onError((_error, c) =>
      c.json(
        {
          error: {
            code: "internal",
            message: "利用量を読み込めませんでした。もう一度試してください。",
          },
        },
        500,
      ),
    )
    .get("/usage", (c) => c.json(getUsage(deps, c.req.query("workspaceId"))))
    .get("/usage/windows", (c) => c.json(deps.windows()));
}
