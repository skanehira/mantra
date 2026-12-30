import type Database from "better-sqlite3";
import { backgroundWaitSchema } from "../../../../shared/activity/background-wait";
import { and, asc, count, eq, getTableColumns, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { ok, Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  projects,
  conversations,
  conversationEvents,
  conversationMergeApprovals,
  conversationMergeQueue,
  conversationPrMerges,
  conversationPullRequests,
  conversationWork,
  questions,
  settings,
  workspaces,
  worktreePreparations,
  worktrees,
  scheduledTasks,
  scheduledTaskInvolvements,
} from "../../../../shared/db/schema";
import { mergeStatusFromRow } from "../../../../shared/conversation/merge-status";
import { conversationEndedSql } from "../../../../shared/activity/stage-sql";
import { prMergeStatusFromRow } from "../../../../shared/conversation/pr-merge-status";
import { basename } from "node:path";
import type { InboxConversation, InboxError, InboxRepositoryPort } from "../domain/ports";
import { groupBy, projectRelations } from "../domain/project-relations";
import { placementState } from "../domain/placement";
import { awaitingDecision } from "../../../../shared/conversation/sqlite-question";
import {
  boardColumnsSettingKey,
  normalizeBoardColumns,
} from "../../../../shared/settings/board-columns";
import { publicTiming, storedTimingSchema } from "../../../../shared/schedule/timing-schema";
import { frequencyLabel } from "../../../../shared/schedule/timing-format";
import type { ScheduleTaskSummary } from "../../../../shared/schedule/task";

type Sqlite = OpenedDatabase["sqlite"];
const doneWorkStatements = new WeakMap<Sqlite, Map<number, Database.Statement>>();
const doneWorkChunkSize = 500;

function readDoneWork(
  sqlite: Sqlite,
  conversationIds: readonly string[],
): Map<string, { completedAt: number; workDurationMs: number | null }> {
  const rows: { conversationId: string; completedAt: number; workDurationMs: number | null }[] = [];
  for (let offset = 0; offset < conversationIds.length; offset += doneWorkChunkSize) {
    const ids = conversationIds.slice(offset, offset + doneWorkChunkSize);
    let statements = doneWorkStatements.get(sqlite);
    if (statements === undefined) {
      statements = new Map();
      doneWorkStatements.set(sqlite, statements);
    }
    let statement = statements.get(ids.length);
    if (statement === undefined) {
      statement = sqlite.prepare(
        `SELECT conversation_id AS conversationId, completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id IN (${ids.map(() => "?").join(", ")})`,
      );
      statements.set(ids.length, statement);
    }
    rows.push(...(statement.all(...ids) as typeof rows));
  }
  return new Map(
    rows.map((row) => [
      row.conversationId,
      { completedAt: row.completedAt, workDurationMs: row.workDurationMs },
    ]),
  );
}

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
      : sql`${projectConversations} AND NOT (${conversations.kind} = 'chat' AND ${sql.raw(conversationEndedSql("conversations"))})`;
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
          ended: sql<number>`${sql.raw(conversationEndedSql("conversations"))}`,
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
    const queuePositions = new Map<string, number>();
    const projectOfConversation = new Map(
      [...conversationRows.entries()].flatMap(([projectId, rows]) =>
        rows.map((row) => [row.id, projectId] as const),
      ),
    );
    const queueRows = db
      .select({
        conversationId: conversationMergeQueue.conversationId,
        queuedAt: conversationMergeQueue.queuedAt,
        rowId: sql<number>`conversation_merge_queue.rowid`,
      })
      .from(conversationMergeQueue)
      .where(inArray(conversationMergeQueue.conversationId, conversationIds))
      .all();
    const projectQueues = groupBy(
      queueRows
        .filter((row) => row.queuedAt !== null)
        .map((row) => ({
          ...row,
          projectId: projectOfConversation.get(row.conversationId) ?? "",
        })),
      (row) => row.projectId,
    );
    for (const rows of projectQueues.values()) {
      const ordered = [...rows].sort(
        (a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || a.rowId - b.rowId,
      );
      ordered.forEach((row, index) => queuePositions.set(row.conversationId, index + 1));
    }
    const mergeRows = new Map(
      db
        .select()
        .from(conversationMergeApprovals)
        .where(inArray(conversationMergeApprovals.conversationId, conversationIds))
        .all()
        .map((row) => [
          row.conversationId,
          mergeStatusFromRow(row, queuePositions.get(row.conversationId) ?? null),
        ]),
    );
    const prMergeRows = new Map(
      db
        .select()
        .from(conversationPrMerges)
        .where(inArray(conversationPrMerges.conversationId, conversationIds))
        .all()
        .map((row) => {
          const pr = row.url
            ? (pullRequestRows.get(row.conversationId) ?? []).find((entry) => entry.url === row.url)
            : undefined;
          return [
            row.conversationId,
            prMergeStatusFromRow(
              row as never,
              pr ? { mergeable: pr.mergeable, checks: pr.checks } : null,
            ),
          ];
        }),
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
    const preparationRows = new Map(
      db
        .select({
          conversationId: worktreePreparations.conversationId,
          state: worktreePreparations.state,
          error: worktreePreparations.error,
        })
        .from(worktreePreparations)
        .where(inArray(worktreePreparations.conversationId, conversationIds))
        .all()
        .map((row) => [row.conversationId, { state: row.state, error: row.error }]),
    );
    const activeScheduleTasks = db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.status, "active"))
      .all();
    const involvementRows = db
      .select()
      .from(scheduledTaskInvolvements)
      .where(inArray(scheduledTaskInvolvements.conversationId, conversationIds))
      .all();
    const involvementsByConversation = groupBy(involvementRows, (row) => row.conversationId);
    const scheduleSummaries = (conversationId: string, ended: boolean) => {
      if (ended) return { scheduleTasks: [] as ScheduleTaskSummary[], scheduleTaskCount: 0 };
      const involved = new Set(
        (involvementsByConversation.get(conversationId) ?? []).map((row) => row.taskId),
      );
      const linked = activeScheduleTasks
        .filter(
          (task) =>
            task.targetConversationId === conversationId ||
            task.lastDeliveryConversationId === conversationId ||
            task.editConversationId === conversationId ||
            involved.has(task.id),
        )
        .map((task) => ({
          id: task.id,
          title: task.title,
          frequency: frequencyLabel(publicTiming(storedTimingSchema.parse(task.timing))),
          nextRunAt: task.nextRunAt,
        }))
        .sort(
          (a, b) =>
            (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
            a.id.localeCompare(b.id),
        );
      return { scheduleTasks: linked.slice(0, 2), scheduleTaskCount: linked.length };
    };
    const closedChatCounts = new Map(
      db
        .select({ projectId: conversations.projectId, total: count() })
        .from(conversations)
        .where(
          and(
            inArray(conversations.projectId, projectIds),
            eq(conversations.kind, "chat"),
            sql`${sql.raw(conversationEndedSql("conversations"))}`,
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
          ended: conversation.ended === 1,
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
            mergeable: pr.mergeable,
            checks: pr.checks,
            mergedAt: pr.mergedAt,
            headCommit: pr.headCommit,
            fetchError: pr.fetchError,
          })),
          workTime: workTimeRows.get(conversation.id) ?? null,
          merge: mergeRows.get(conversation.id) ?? null,
          prMerge: prMergeRows.get(conversation.id) ?? null,
          worktreePreparation: preparationRows.get(conversation.id) ?? null,
          ...scheduleSummaries(conversation.id, conversation.ended === 1),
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
    loadDoneWork(conversationIds) {
      return Result.fromThrowable(
        () => {
          if (conversationIds.length === 0) return new Map();
          const sqlite = (database() as unknown as { $client: Sqlite }).$client;
          return readDoneWork(sqlite, conversationIds);
        },
        (): InboxError => ({
          code: "internal",
          message:
            "完了のカードの作業にかかった時間を取得できませんでした。もう一度開いてください。",
        }),
      )();
    },
    loadPlacement(conversationId) {
      return Result.fromThrowable(
        () => {
          const db = database();
          const selectConversation = {
            id: conversations.id,
            projectId: conversations.projectId,
            kind: conversations.kind,
            parentConversationId: conversations.parentConversationId,
            runState: conversations.runState,
            stopReason: conversations.stopReason,
            ended: sql<number>`${sql.raw(conversationEndedSql("conversations"))}`,
            stage: conversations.stage,
            stageChangedAt: conversations.stageChangedAt,
            stageManual: conversations.stageManual,
            backgroundWait: conversations.backgroundWait,
            backgroundTasks: conversations.backgroundTasks,
          };
          const target = db
            .select(selectConversation)
            .from(conversations)
            .where(eq(conversations.id, conversationId))
            .get();
          if (!target) return null;
          const project = db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(and(eq(projects.id, target.projectId), isNull(projects.removedAt)))
            .get();
          if (!project) return null;
          const threads = db
            .select(selectConversation)
            .from(conversations)
            .where(
              and(
                eq(conversations.parentConversationId, conversationId),
                eq(conversations.kind, "thread"),
              ),
            )
            .orderBy(sql`conversations.rowid`)
            .all();
          const rows = [target, ...threads];
          const ids = rows.map((row) => row.id);
          const pullRequestRows = groupBy(
            db
              .select({
                conversationId: conversationPullRequests.conversationId,
                url: conversationPullRequests.url,
                number: conversationPullRequests.number,
                state: conversationPullRequests.state,
                isDraft: conversationPullRequests.isDraft,
                reviewDecision: conversationPullRequests.reviewDecision,
                reviewRequested: conversationPullRequests.reviewRequested,
                mergeable: conversationPullRequests.mergeable,
                checks: conversationPullRequests.checks,
                mergedAt: conversationPullRequests.mergedAt,
                headCommit: conversationPullRequests.headCommit,
                fetchError: conversationPullRequests.fetchError,
              })
              .from(conversationPullRequests)
              .where(inArray(conversationPullRequests.conversationId, ids))
              .orderBy(asc(conversationPullRequests.number), asc(conversationPullRequests.url))
              .all(),
            (pr) => pr.conversationId,
          );
          const mergeRows = new Map(
            db
              .select({
                conversationId: conversationMergeApprovals.conversationId,
                mergingStartedAt: conversationMergeApprovals.mergingStartedAt,
                mergedAt: conversationMergeApprovals.mergedAt,
                mergePhase: conversationMergeApprovals.mergePhase,
                mergeIssue: conversationMergeApprovals.mergeIssue,
                mergeError: conversationMergeApprovals.mergeError,
                mergeFailedIssues: conversationMergeApprovals.mergeFailedIssues,
              })
              .from(conversationMergeApprovals)
              .where(inArray(conversationMergeApprovals.conversationId, ids))
              .all()
              .map((row) => [row.conversationId, mergeStatusFromRow(row, null)]),
          );
          const prMergeRows = new Map(
            db
              .select({
                conversationId: conversationPrMerges.conversationId,
                url: conversationPrMerges.url,
                number: conversationPrMerges.number,
                state: conversationPrMerges.state,
                reason: conversationPrMerges.reason,
              })
              .from(conversationPrMerges)
              .where(inArray(conversationPrMerges.conversationId, ids))
              .all()
              .map((row) => {
                const pr = row.url
                  ? (pullRequestRows.get(row.conversationId) ?? []).find(
                      (entry) => entry.url === row.url,
                    )
                  : undefined;
                return [
                  row.conversationId,
                  prMergeStatusFromRow(
                    row as never,
                    pr ? { mergeable: pr.mergeable, checks: pr.checks } : null,
                  ),
                ];
              }),
          );
          const questionCounts = new Map<string, number>();
          for (const row of db
            .select({ conversationId: questions.conversationId })
            .from(questions)
            .where(and(inArray(questions.conversationId, ids), awaitingDecision()))
            .all()) {
            questionCounts.set(
              row.conversationId,
              (questionCounts.get(row.conversationId) ?? 0) + 1,
            );
          }
          const loaded: InboxConversation[] = rows.map((row) => ({
            id: row.id,
            projectId: row.projectId,
            kind: row.kind,
            parentConversationId: row.parentConversationId,
            title: null,
            cwd: "",
            runState: row.runState,
            stopReason: row.stopReason,
            resetsAt: null,
            lastSeq: 0,
            lastReadSeq: 0,
            lastActivityAt: null,
            closedAt: null,
            ended: row.ended === 1,
            stage: row.stage,
            stageChangedAt: row.stageChangedAt,
            stageManual: row.stageManual,
            backgroundWait: row.backgroundWait
              ? backgroundWaitSchema.parse(JSON.parse(row.backgroundWait))
              : null,
            backgroundTasks: row.backgroundTasks,
            pullRequests: (pullRequestRows.get(row.id) ?? []).map((pr) => ({
              url: pr.url,
              number: pr.number,
              state: pr.state,
              isDraft: pr.isDraft,
              reviewDecision: pr.reviewDecision,
              reviewRequested: pr.reviewRequested,
              mergeable: pr.mergeable,
              checks: pr.checks,
              mergedAt: pr.mergedAt,
              headCommit: pr.headCommit,
              fetchError: pr.fetchError,
            })),
            workTime: null,
            merge: mergeRows.get(row.id) ?? null,
            prMerge: prMergeRows.get(row.id) ?? null,
            events: [],
            questions: Array.from({ length: questionCounts.get(row.id) ?? 0 }, () => ""),
          }));
          const relations = projectRelations({
            id: project.id,
            name: project.name,
            closedChatCount: 0,
            conversations: loaded,
          });
          const conversation = loaded.find((entry) => entry.id === conversationId)!;
          return {
            projectId: target.projectId,
            placement: placementState(relations, conversation).placement,
          };
        },
        (): InboxError => ({
          code: "internal",
          message: "会話の一覧の行を取得できませんでした。もう一度開いてください。",
        }),
      )();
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
                sql`NOT ${sql.raw(conversationEndedSql("conversations"))}`,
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
      c AS MATERIALIZED (
        SELECT id FROM conversations
        WHERE ${conversationFilter}
          AND (
            ${conversations.kind} = 'thread'
            OR NOT (${sql.raw(conversationEndedSql("conversations"))})
            OR (
              ${conversations.stageManual} = 0
              AND (
                EXISTS (
                  SELECT 1 FROM conversation_merge_approvals approval
                  WHERE approval.conversation_id = ${conversations.id}
                    AND approval.merging_started_at IS NOT NULL
                )
                OR EXISTS (
                  SELECT 1 FROM conversation_pr_merges pr_merge
                  WHERE pr_merge.conversation_id = ${conversations.id}
                    AND pr_merge.state = 'merging'
                )
              )
            )
          )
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
