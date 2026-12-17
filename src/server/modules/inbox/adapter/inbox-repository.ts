import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { ok } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  projects,
  conversations,
  conversationEvents,
  conversationPullRequests,
  conversationStageEvents,
  questions,
  issues,
  issueEvents,
  issueDependencies,
  settings,
  workspaces,
  worktrees,
} from "../../../../shared/db/schema";
import { basename } from "node:path";
import type { InboxRepositoryPort } from "../domain/ports";
import { groupBy } from "../domain/project-relations";
import { awaitingDecision } from "../../../../shared/conversation/sqlite-question";

export function createInboxRepository(database: () => OpenedDatabase["db"]): InboxRepositoryPort {
  function loadSnapshot(
    db: InboxQueries,
    projectId?: string,
    includeClosedStandaloneChats = true,
    workspaceId?: string,
  ) {
    const projectRows = db
      .select()
      .from(projects)
      .where(
        and(
          isNull(projects.removedAt),
          workspaceId === undefined ? undefined : eq(projects.workspaceId, workspaceId),
          projectId === undefined ? undefined : eq(projects.id, projectId),
        ),
      )
      .orderBy(sql`projects.rowid`)
      .all();
    const projectIds = projectRows.map((project) => project.id);
    const projectConversations = inArray(conversations.projectId, projectIds);
    const conversationFilter = includeClosedStandaloneChats
      ? projectConversations
      : sql`${projectConversations} AND ${or(
          ne(conversations.kind, "chat"),
          isNull(conversations.closedAt),
          isNotNull(conversations.issueId),
        )}`;
    const conversationIds = db
      .select({ id: conversations.id })
      .from(conversations)
      .where(conversationFilter);
    const issueIds = db
      .select({ id: issues.id })
      .from(issues)
      .where(inArray(issues.projectId, projectIds));

    const events = groupBy(
      conversationEventsForInbox(db, projectIds, conversationFilter),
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
    const issueEventRows = groupBy(
      db
        .select()
        .from(issueEvents)
        .where(inArray(issueEvents.issueId, issueIds))
        .orderBy(asc(issueEvents.seq))
        .all(),
      (event) => event.issueId,
    );
    const conversationRows = groupBy(
      db
        .select({
          id: conversations.id,
          projectId: conversations.projectId,
          kind: conversations.kind,
          issueId: conversations.issueId,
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
          backgroundWait: conversations.backgroundWait,
          backgroundTasks: conversations.backgroundTasks,
        })
        .from(conversations)
        .where(conversationFilter)
        .orderBy(sql`conversations.rowid`)
        .all(),
      (conversation) => conversation.projectId,
    );
    const issueRows = groupBy(
      db
        .select({
          id: issues.id,
          projectId: issues.projectId,
          number: issues.number,
          title: issues.title,
          state: issues.state,
          stopReason: issues.stopReason,
          parentId: issues.parentId,
          priority: issues.priority,
          createdAt: issues.createdAt,
          closedAt: issues.closedAt,
        })
        .from(issues)
        .where(inArray(issues.projectId, projectIds))
        .orderBy(sql`issues.rowid`)
        .all(),
      (issue) => issue.projectId,
    );
    const dependencies = groupBy(
      db
        .select({
          projectId: issues.projectId,
          issueId: issueDependencies.issueId,
          dependsOnId: issueDependencies.dependsOnId,
        })
        .from(issueDependencies)
        .innerJoin(issues, eq(issues.id, issueDependencies.issueId))
        .where(inArray(issues.projectId, projectIds))
        .all(),
      (dependency) => dependency.projectId,
    );
    const worktreeRows = groupBy(
      db.select().from(worktrees).where(inArray(worktrees.projectId, projectIds)).all(),
      (worktree) => worktree.projectId,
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
    const stageEventRows = groupBy(
      db
        .select()
        .from(conversationStageEvents)
        .where(inArray(conversationStageEvents.conversationId, conversationIds))
        .orderBy(asc(conversationStageEvents.seq))
        .all(),
      (event) => event.conversationId,
    );

    return ok({
      flowPaused:
        db.select().from(settings).where(eq(settings.key, "flow_paused")).get()?.value === true,
      projects: projectRows.map((project) => ({
        ...project,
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
          stageEvents: (stageEventRows.get(conversation.id) ?? []).map((event) => ({
            stage: event.stage,
            at: event.at,
          })),
          events: events.get(conversation.id) ?? [],
          questions: (openQuestions.get(conversation.id) ?? []).map((q) => q.text),
        })),
        issues: (issueRows.get(project.id) ?? []).map((issue) => ({
          ...issue,
          events: issueEventRows.get(issue.id) ?? [],
        })),
        dependencies: (dependencies.get(project.id) ?? []).map(({ issueId, dependsOnId }) => ({
          issueId,
          dependsOnId,
        })),
        worktrees: worktreeRows.get(project.id) ?? [],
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
            .orderBy(sql`projects.rowid`)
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

function conversationEventsForInbox(
  db: InboxQueries,
  projectIds: string[],
  conversationFilter: SQL,
) {
  const picked = sql`
    WITH RECURSIVE
      c AS (SELECT id FROM conversations WHERE ${conversationFilter}),
      stage AS (
        SELECT conversations.id FROM conversations
        JOIN issues ON issues.id = conversations.issue_id
        WHERE ${inArray(conversations.projectId, projectIds)}
          AND conversations.kind IN ('triage', 'design', 'impl')
          AND issues.state IN ('triage', 'design', 'implementing')
      ),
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
        AND e.type NOT IN ('subagent_started', 'subagent_ended')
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
    UNION
    SELECT rowid FROM conversation_events
    WHERE type IN ('user_message', 'turn_end', 'background_tasks')
      AND conversation_id IN (SELECT id FROM stage)
    UNION
    SELECT (
      SELECT e.rowid FROM conversation_events e
      WHERE e.conversation_id = t.conversation_id AND e.seq > t.seq
        AND e.type NOT IN ('subagent_started', 'subagent_ended', 'background_tasks')
        AND NOT (
          e.type IN ('assistant_text', 'tool_use', 'tool_result', 'diff')
          AND e.payload ->> 'parent_tool_use_id' IS NOT NULL
        )
      ORDER BY e.seq LIMIT 1
    )
    FROM conversation_events t
    WHERE t.type = 'turn_end' AND t.conversation_id IN (SELECT id FROM stage)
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
