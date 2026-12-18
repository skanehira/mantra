import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversations,
  completionUsage,
  conversationEvents,
  projects,
  settings,
  subagentUsage,
} from "../../../../shared/db/schema";
import type { ModelTokens } from "../../../../shared/events";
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
            title: conversations.title,
            parentConversationId: conversations.parentConversationId,
          })
          .from(conversations)
          .where(sql`${conversations.id} IN (${visibleConversations})`)
          .all();
        const reading = db
          .select({ value: settings.value })
          .from(settings)
          .where(eq(settings.key, "usage.rate_limit"))
          .get();

        const events = db
          .select({
            conversationId: conversationEvents.conversationId,
            seq: conversationEvents.seq,
            createdAt: conversationEvents.createdAt,
            type: conversationEvents.type,
            payload: conversationEvents.payload,
          })
          .from(conversationEvents)
          .innerJoin(conversations, eq(conversations.id, conversationEvents.conversationId))
          .where(sql`${conversationEvents.conversationId} IN (${visibleConversations})
            AND ${conversationEvents.createdAt} BETWEEN ${from} AND ${until}
            AND ${conversationEvents.type} IN ('turn_end', 'subagent_ended')`)
          .orderBy(asc(conversationEvents.conversationId), asc(conversationEvents.seq))
          .all();
        const subagentRows = db
          .select({
            conversationId: subagentUsage.conversationId,
            startSeq: subagentUsage.startSeq,
            endSeq: subagentUsage.endSeq,
            apiProvider: subagentUsage.apiProvider,
            usageByModel: subagentUsage.usageByModel,
            endedAt: conversationEvents.createdAt,
          })
          .from(subagentUsage)
          .innerJoin(
            conversationEvents,
            and(
              eq(conversationEvents.conversationId, subagentUsage.conversationId),
              eq(conversationEvents.seq, subagentUsage.endSeq),
            ),
          )
          .where(sql`${subagentUsage.conversationId} IN (${visibleConversations})
            AND ${conversationEvents.createdAt} BETWEEN ${from} AND ${until}`)
          .all()
          .map((row) => ({
            ...row,
            usageByModel: row.usageByModel as ModelTokens[] | null,
          }));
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
          events,
          subagentUsage: subagentRows,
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
