import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { ok } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  projects,
  conversations,
  conversationEvents,
  conversationMergeApprovals,
  conversationPullRequests,
  conversationWork,
  questions,
  settings,
  workspaces,
  worktrees,
} from "../../../../shared/db/schema";
import { mergeStatusFromRow } from "../../../../shared/conversation/merge-status";
import { basename } from "node:path";
import type { InboxRepositoryPort } from "../domain/ports";
import { groupBy } from "../domain/project-relations";
import { awaitingDecision } from "../../../../shared/conversation/sqlite-question";
import {
  boardColumnsSettingKey,
  normalizeBoardColumns,
} from "../../../../shared/settings/board-columns";

export function createInboxRepository(database: () => OpenedDatabase["db"]): InboxRepositoryPort {
  function loadSnapshot(
    db: InboxQueries,
    projectId?: string,
    includeClosedStandaloneChats = true,
    workspaceId?: string,
  ) {
    const projectRows = db
      .select({
        ...getTableColumns(projects),
        rowId: sql<number>`projects.rowid`,
        sortValue: sql<number>`coalesce(projects.sort_order, projects.rowid)`,
      })
      .from(projects)
      .where(
        and(
          isNull(projects.removedAt),
          workspaceId === undefined ? undefined : eq(projects.workspaceId, workspaceId),
          projectId === undefined ? undefined : eq(projects.id, projectId),
        ),
      )
      .orderBy(sql`coalesce(projects.sort_order, projects.rowid)`, sql`projects.rowid`)
      .all();
    const colorIndex = new Map(
      [...projectRows]
        .sort((a, b) => a.rowId - b.rowId)
        .map((project, index) => [project.id, index]),
    );
    const columnOrder = normalizeBoardColumns(
      db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, boardColumnsSettingKey))
        .get()?.value,
    );
    const projectIds = projectRows.map((project) => project.id);
    const projectConversations = inArray(conversations.projectId, projectIds);
    const conversationFilter = includeClosedStandaloneChats
      ? projectConversations
      : sql`${projectConversations} AND ${or(
          ne(conversations.kind, "chat"),
          isNull(conversations.closedAt),
        )}`;
    const conversationIds = db
      .select({ id: conversations.id })
      .from(conversations)
      .where(conversationFilter);

    const events = groupBy(
      conversationEventsForInbox(db, conversationFilter),
      (event) => event.conversationId,
    );
    const openQuestions = groupBy(
      db
        .select()
        .from(questions)
        .where(and(inArray(questions.conversationId, conversationIds), awaitingDecision()))
        .orderBy(asc(questions.seq), asc(questions.id))
        .all(),
      (question) => question.conversationId,
    );
    const conversationRows = groupBy(
      db
        .select({
          id: conversations.id,
          projectId: conversations.projectId,
          kind: conversations.kind,
          parentConversationId: conversations.parentConversationId,
          title: conversations.title,
          cwd: conversations.cwd,
          runState: conversations.runState,
          stopReason: conversations.stopReason,
          resetsAt: conversations.resetsAt,
          lastSeq: conversations.lastSeq,
          lastReadSeq: conversations.lastReadSeq,
          lastActivityAt: conversations.lastActivityAt,
          closedAt: conversations.closedAt,
          stage: conversations.stage,
          stageChangedAt: conversations.stageChangedAt,
          stageManual: conversations.stageManual,
          backgroundWait: conversations.backgroundWait,
          backgroundTasks: conversations.backgroundTasks,
        })
        .from(conversations)
        .where(conversationFilter)
        .orderBy(sql`conversations.rowid`)
        .all(),
      (conversation) => conversation.projectId,
    );
    const pullRequestRows = groupBy(
      db
        .select()
        .from(conversationPullRequests)
        .where(inArray(conversationPullRequests.conversationId, conversationIds))
        .orderBy(asc(conversationPullRequests.number), asc(conversationPullRequests.url))
        .all(),
      (pr) => pr.conversationId,
    );
    const mergeRows = new Map(
      db
        .select()
        .from(conversationMergeApprovals)
        .where(inArray(conversationMergeApprovals.conversationId, conversationIds))
        .all()
        .map((row) => [row.conversationId, mergeStatusFromRow(row)]),
    );
    const workTimeRows = new Map(
      db
        .select()
        .from(conversationWork)
        .where(inArray(conversationWork.conversationId, conversationIds))
        .all()
        .map((row) => [
          row.conversationId,
          { workTimeMs: row.workTimeMs, growingSince: row.growingSince },
        ]),
    );
    const closedChatCounts = new Map(
      db
        .select({ projectId: conversations.projectId, total: count() })
        .from(conversations)
        .where(
          and(
            inArray(conversations.projectId, projectIds),
            eq(conversations.kind, "chat"),
            isNotNull(conversations.closedAt),
          ),
        )
        .groupBy(conversations.projectId)
        .all()
        .map(({ projectId, total }) => [projectId, total]),
    );

    return ok({
      columnOrder,
      projects: projectRows.map((project) => ({
        id: project.id,
        name: project.name,
        closedChatCount: closedChatCounts.get(project.id) ?? 0,
        colorIndex: colorIndex.get(project.id) ?? 0,
        conversations: (conversationRows.get(project.id) ?? []).map((conversation) => ({
          ...conversation,
          backgroundWait: conversation.backgroundWait
            ? backgroundWaitSchema.parse(JSON.parse(conversation.backgroundWait))
            : null,
          pullRequests: (pullRequestRows.get(conversation.id) ?? []).map((pr) => ({
            url: pr.url,
            number: pr.number,
            state: pr.state,
            isDraft: pr.isDraft,
            reviewDecision: pr.reviewDecision,
            reviewRequested: pr.reviewRequested,
            checks: pr.checks,
            mergedAt: pr.mergedAt,
            headCommit: pr.headCommit,
            fetchError: pr.fetchError,
          })),
          workTime: workTimeRows.get(conversation.id) ?? null,
          merge: mergeRows.get(conversation.id) ?? null,
          events: events.get(conversation.id) ?? [],
          questions: (openQuestions.get(conversation.id) ?? []).map((q) => q.text),
        })),
      })),
    });
  }
  return {
    load(projectId, { workspaceId, includeClosedStandaloneChats = true } = {}) {
      const db = database();
      return includeClosedStandaloneChats
        ? loadSnapshot(db, projectId, true, workspaceId)
        : db.transaction((tx) => loadSnapshot(tx, projectId, false, workspaceId));
    },
    loadSwitcher() {
      return database().transaction((tx) =>
        loadSnapshot(tx, undefined, false).map((snapshot) => {
          const members = tx
            .select({ id: projects.id, workspaceId: projects.workspaceId })
            .from(projects)
            .where(isNull(projects.removedAt))
            .orderBy(sql`coalesce(projects.sort_order, projects.rowid)`, sql`projects.rowid`)
            .all();
          const spaces = tx
            .select({ id: workspaces.id, name: workspaces.name })
            .from(workspaces)
            .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
            .all()
            .map((space) => ({
              ...space,
              projectIds: members
                .filter((project) => project.workspaceId === space.id)
                .map(({ id }) => id),
            }));
          const details = tx
            .select({
              id: conversations.id,
              agent: conversations.agent,
              path: worktrees.path,
            })
            .from(conversations)
            .leftJoin(worktrees, eq(worktrees.id, conversations.worktreeId))
            .where(
              and(
                inArray(
                  conversations.projectId,
                  snapshot.projects.map(({ id }) => id),
                ),
                eq(conversations.kind, "chat"),
                isNull(conversations.closedAt),
              ),
            )
            .all();
          return {
            snapshot,
            workspaces: spaces,
            conversations: new Map(
              details.map(({ id, agent, path }) => [
                id,
                { agent, worktreeName: path === null ? null : basename(path) },
              ]),
            ),
          };
        }),
      );
    },
  };
}

type InboxQueries = Pick<OpenedDatabase["db"], "select">;

function conversationEventsForInbox(db: InboxQueries, conversationFilter: SQL) {
  const picked = sql`
    WITH RECURSIVE
      c AS (SELECT id FROM conversations WHERE ${conversationFilter}),
      stored_types(conversation_id, type) AS (
        SELECT c.id, (SELECT min(e.type) FROM conversation_events e WHERE e.conversation_id = c.id)
        FROM c
        UNION ALL
        SELECT t.conversation_id, (
          SELECT min(e.type) FROM conversation_events e
          WHERE e.conversation_id = t.conversation_id AND e.type > t.type
        )
        FROM stored_types t WHERE t.type IS NOT NULL
      )
    SELECT (
      SELECT e.rowid FROM conversation_events e
      WHERE e.conversation_id = t.conversation_id AND e.type = t.type
        AND e.type NOT IN ('subagent_started', 'subagent_ended', 'background_command_ended')
        AND NOT (
          e.type IN ('assistant_text', 'tool_use', 'tool_result', 'diff')
          AND e.payload ->> 'parent_tool_use_id' IS NOT NULL
        )
      ORDER BY e.seq DESC LIMIT 1
    )
    FROM stored_types t WHERE t.type IS NOT NULL
    UNION
    SELECT (
      SELECT e.rowid FROM conversation_events e
      WHERE e.conversation_id = c.id AND e.type = 'assistant_text'
        AND e.payload ->> 'parent_tool_use_id' IS NULL
      ORDER BY e.seq DESC LIMIT 1
    )
    FROM c
    UNION
    SELECT rowid FROM conversation_events
    WHERE type = 'stopped' AND conversation_id IN (SELECT id FROM c)
  `;
  return db
    .select()
    .from(conversationEvents)
    .where(sql`conversation_events.rowid IN (${picked})`)
    .orderBy(asc(conversationEvents.seq))
    .all();
}

export function formatResetTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
