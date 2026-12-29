import { z } from "zod";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  cliSessionImports,
  conversationCreations,
  conversationMergeApprovals,
  conversationMergeQueue,
  conversationPrMerges,
  conversations,
  designCompletions,
  notifications,
  projects,
  settings,
  stockItems,
  worktreePreparations,
  worktrees,
} from "../../../../shared/db/schema";
import {
  closeWithdrawalKeyPrefix,
  releaseReservationKey,
  retiredUsageTimerKey,
} from "../../../../shared/ipc";
import type { SearchResult } from "../../../../shared/lifecycle";
import type { ConversationRecord, LifecycleRepository } from "../domain/lifecycle";

const pendingWithdrawalKey = (id: string) => closeWithdrawalKeyPrefix + id;
const withdrawalSchema = z.object({ closedAt: z.number(), notificationIds: z.array(z.string()) });
const conversationFields = {
  id: conversations.id,
  projectId: conversations.projectId,
  kind: conversations.kind,
  parentId: conversations.parentConversationId,
  title: conversations.title,
  cwd: conversations.cwd,
  runState: conversations.runState,
  lastActivityAt: conversations.lastActivityAt,
  closedAt: conversations.closedAt,
};
type NullableRecord = Omit<ConversationRecord, "title" | "lastActivityAt"> & {
  title: string | null;
  lastActivityAt: number | null;
};

function conversationRow(row: NullableRecord): ConversationRecord {
  return { ...row, title: row.title ?? "", lastActivityAt: row.lastActivityAt ?? 0 };
}

export function createLifecycleRepository(database: () => OpenedDatabase): LifecycleRepository {
  const conversation = (id: string) => {
    const row = database()
      .db.select(conversationFields)
      .from(conversations)
      .where(eq(conversations.id, id))
      .get();
    return row && conversationRow(row);
  };
  const transaction = <T>(run: () => T) => database().sqlite.transaction(run).immediate();
  return {
    conversation,
    threads(id) {
      return database()
        .db.select(conversationFields)
        .from(conversations)
        .where(and(eq(conversations.parentConversationId, id), eq(conversations.kind, "thread")))
        .orderBy(asc(conversations.id))
        .all()
        .map(conversationRow);
    },
    summary(id) {
      const current = conversation(id);
      if (!current) return;
      const { db } = database();
      const stocked = db
        .select({ kind: stockItems.kind })
        .from(stockItems)
        .where(and(eq(stockItems.conversationId, id), eq(stockItems.state, "stocked")))
        .all();
      const questions = stocked.filter(({ kind }) => kind === "question").length;
      return {
        conversation: current,
        stock: { questions, instructions: stocked.length - questions },
      };
    },
    project(id) {
      const { db } = database();
      if (
        !db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.id, id), isNull(projects.removedAt)))
          .get()
      )
        return;
      return {
        conversations: db
          .select(conversationFields)
          .from(conversations)
          .where(eq(conversations.projectId, id))
          .orderBy(asc(conversations.id))
          .all()
          .map(conversationRow),
      };
    },
    search(query, limit, workspaceId) {
      return search(database().sqlite, query, limit, workspaceId);
    },
    transaction,
    activeReservations(reservations) {
      const reservation = database().sqlite.prepare(`
        SELECT 1 FROM settings
        WHERE key=? AND json_extract(value,'$.token')=?
          AND json_extract(value,'$.expiresAt') > unixepoch('subsec') * 1000
      `);
      return reservations.every(({ id, token }) =>
        Boolean(reservation.get(releaseReservationKey(id), token)),
      );
    },
    close(id, at, conversationIds) {
      const { db } = database();
      const project = db
        .select({ projectId: conversations.projectId })
        .from(conversations)
        .where(eq(conversations.id, id))
        .get();
      const removed = db
        .delete(conversationMergeQueue)
        .where(inArray(conversationMergeQueue.conversationId, conversationIds))
        .run().changes;
      db.delete(conversationPrMerges)
        .where(inArray(conversationPrMerges.conversationId, conversationIds))
        .run();
      db.delete(worktreePreparations)
        .where(inArray(worktreePreparations.conversationId, conversationIds))
        .run();
      const queueChanged =
        removed > 0 && project
          ? db
              .select({ id: conversationMergeQueue.conversationId })
              .from(conversationMergeQueue)
              .innerJoin(conversations, eq(conversations.id, conversationMergeQueue.conversationId))
              .where(
                and(
                  eq(conversations.projectId, project.projectId),
                  isNotNull(conversationMergeQueue.queuedAt),
                ),
              )
              .orderBy(
                asc(conversationMergeQueue.queuedAt),
                asc(sql`conversation_merge_queue.rowid`),
              )
              .all()
              .map((row) => row.id)
              .filter((other) => !conversationIds.includes(other))
          : [];
      db.update(conversations).set({ closedAt: at }).where(eq(conversations.id, id)).run();
      const usageLimited = db
        .select({ id: conversations.id, seq: conversations.lastSeq })
        .from(conversations)
        .where(
          and(
            inArray(conversations.id, conversationIds),
            eq(conversations.runState, "usage_limited"),
          ),
        )
        .all();
      for (const { id, seq } of usageLimited)
        db.insert(settings)
          .values({ key: retiredUsageTimerKey(id), value: seq })
          .onConflictDoUpdate({ target: settings.key, set: { value: seq } })
          .run();
      const notificationIds = db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.targetKind, "conversation"),
            inArray(notifications.targetId, conversationIds),
            isNull(notifications.dismissedAt),
          ),
        )
        .orderBy(asc(notifications.id))
        .all()
        .map(({ id }) => id);
      const value = { closedAt: at, notificationIds };
      db.insert(settings)
        .values({ key: pendingWithdrawalKey(id), value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
      return { queueChanged };
    },
    pendingWithdrawal(id, at) {
      const row = database()
        .db.select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, pendingWithdrawalKey(id)))
        .get();
      const parsed = withdrawalSchema.safeParse(row?.value);
      if (parsed.success && parsed.data.closedAt === at) return parsed.data.notificationIds;
    },
    completeWithdrawal(id, at) {
      database()
        .sqlite.prepare("DELETE FROM settings WHERE key=? AND json_extract(value,'$.closedAt')=?")
        .run(pendingWithdrawalKey(id), at);
    },
    preparationState(id) {
      return (
        database()
          .db.select({ state: worktreePreparations.state })
          .from(worktreePreparations)
          .where(eq(worktreePreparations.conversationId, id))
          .get()?.state ?? null
      );
    },
    mergedApprovalCommits(cwd) {
      const rows = database()
        .db.select({ commit: conversationMergeApprovals.commit })
        .from(conversationMergeApprovals)
        .innerJoin(conversations, eq(conversations.id, conversationMergeApprovals.conversationId))
        .innerJoin(worktrees, eq(worktrees.id, conversations.worktreeId))
        .where(and(eq(worktrees.path, cwd), isNotNull(conversationMergeApprovals.mergedAt)))
        .all();
      return [...new Set(rows.map((row) => row.commit))];
    },
    relatedConversationIds(ids) {
      if (ids.length === 0) return [];
      const { db } = database();
      const rows = db
        .select({
          sourceId: designCompletions.sourceId,
          targetId: designCompletions.targetId,
        })
        .from(designCompletions)
        .where(
          or(inArray(designCompletions.sourceId, ids), inArray(designCompletions.targetId, ids)),
        )
        .all();
      const candidates = new Set<string>();
      for (const row of rows) {
        if (row.targetId !== null && ids.includes(row.sourceId)) candidates.add(row.targetId);
        if (row.targetId !== null && ids.includes(row.targetId)) candidates.add(row.sourceId);
      }
      const createdRows = db
        .select({
          sourceId: conversationCreations.sourceId,
          targetId: conversationCreations.targetId,
        })
        .from(conversationCreations)
        .where(inArray(conversationCreations.targetId, ids))
        .all();
      for (const row of createdRows) {
        if (row.targetId !== null && ids.includes(row.targetId)) candidates.add(row.sourceId);
      }
      for (const id of ids) candidates.delete(id);
      if (candidates.size === 0) return [];
      const existing = new Set(
        db
          .select({ id: conversations.id })
          .from(conversations)
          .where(inArray(conversations.id, [...candidates]))
          .all()
          .map((row) => row.id),
      );
      return [...candidates].filter((id) => existing.has(id)).sort();
    },
    delete(ids) {
      const { db } = database();
      db.update(stockItems)
        .set({ threadConversationId: null })
        .where(inArray(stockItems.threadConversationId, ids))
        .run();
      db.delete(notifications)
        .where(
          and(eq(notifications.targetKind, "conversation"), inArray(notifications.targetId, ids)),
        )
        .run();
      db.update(cliSessionImports)
        .set({ conversationId: null, state: "detached" })
        .where(inArray(cliSessionImports.conversationId, ids))
        .run();
      db.delete(conversations).where(inArray(conversations.id, ids)).run();
      db.delete(settings)
        .where(
          inArray(
            settings.key,
            ids.flatMap((id) => [pendingWithdrawalKey(id), retiredUsageTimerKey(id)]),
          ),
        )
        .run();
    },
  };
}

type SqlSearchRow = {
  id: string;
  projectId: string;
  title: string;
  lastActivityAt: number;
  type: "conversation";
  kind: "chat" | "thread";
  parentId: string | null;
  runState: ConversationRecord["runState"];
  closedAt: number | null;
  scheduleTaskCount: number;
};

function search(
  sqlite: OpenedDatabase["sqlite"],
  query: string,
  limit: number,
  workspaceId?: string,
): SearchResult[] {
  const words = query.trim().split(/\s+/);
  const patterns = words.map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
  const term = `(
    c.title LIKE ? ESCAPE char(92)
    OR EXISTS (
      SELECT 1 FROM conversation_events e
      WHERE e.conversation_id=c.id
        AND e.type IN ('user_message','assistant_text','question','answer')
        AND (
          (e.type='user_message'
            AND COALESCE(json_extract(e.payload,'$.origin'),'') NOT IN ('answer_text','resume','flow','finish_proposal','question_rewrite')
            AND json_extract(e.payload,'$.text') LIKE ? ESCAPE char(92))
          OR (e.type='assistant_text'
            AND json_extract(e.payload,'$.parent_tool_use_id') IS NULL
            AND json_extract(e.payload,'$.text') LIKE ? ESCAPE char(92))
          OR (e.type='question' AND EXISTS (
            SELECT 1 FROM json_each(json_extract(e.payload,'$.questions')) q
            WHERE json_extract(q.value,'$.question') LIKE ? ESCAPE char(92)
              OR EXISTS (
                SELECT 1 FROM json_each(json_extract(q.value,'$.options')) o
                WHERE json_extract(o.value,'$.label') LIKE ? ESCAPE char(92)
              )
          ))
          OR (e.type='answer' AND EXISTS (
            SELECT 1 FROM json_each(json_extract(e.payload,'$.answers')) a
            WHERE json_extract(a.value,'$.text') LIKE ? ESCAPE char(92)
              OR EXISTS (
                SELECT 1 FROM json_each(json_extract(a.value,'$.choices')) ch
                WHERE ch.value LIKE ? ESCAPE char(92)
              )
          ))
        )
        AND NOT EXISTS (
          SELECT 1 FROM conversation_events r
          WHERE r.conversation_id=c.id AND r.type='retracted'
            AND json_extract(r.payload,'$.seq')=e.seq
        )
    )
  )`;
  const conversationTerms = words.map(() => term);
  const values = words.flatMap((_, index) => Array<string>(7).fill(patterns[index]!));
  const rows = sqlite
    .prepare(`
    SELECT 'conversation' AS type, c.id AS id, c.project_id AS projectId, COALESCE(c.title,'') AS title,
      COALESCE(c.last_activity_at,0) AS lastActivityAt, c.kind, c.parent_conversation_id AS parentId,
      c.run_state AS runState, c.closed_at AS closedAt,
      CASE WHEN c.closed_at IS NOT NULL OR c.kind <> 'chat' THEN 0 ELSE (
        SELECT COUNT(*) FROM scheduled_tasks t
        WHERE t.status = 'active' AND (
          t.target_conversation_id = c.id
          OR t.last_delivery_conversation_id = c.id
          OR EXISTS (
            SELECT 1 FROM scheduled_task_involvements i
            WHERE i.task_id = t.id AND i.conversation_id = c.id
          )
        )
      ) END AS scheduleTaskCount
    FROM conversations c INNER JOIN projects p ON p.id=c.project_id AND p.removed_at IS NULL
    WHERE (? IS NULL OR p.workspace_id=?) AND (c.kind='chat' OR (c.kind='thread' AND EXISTS (
      SELECT 1 FROM conversations parent
      WHERE parent.id=c.parent_conversation_id AND parent.project_id=c.project_id
    ))) AND ${conversationTerms.join(" AND ")}
    ORDER BY lastActivityAt DESC, id DESC
    LIMIT ?
  `)
    .all(workspaceId ?? null, workspaceId ?? null, ...values, limit) as SqlSearchRow[];
  return rows.map((row) => {
    const conversation = {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      lastActivityAt: row.lastActivityAt,
      type: "conversation" as const,
      closedAt: row.closedAt,
      runState: row.runState,
      scheduleTaskCount: row.scheduleTaskCount,
    };
    return row.kind === "thread" && row.parentId !== null
      ? { ...conversation, kind: "thread", parentId: row.parentId }
      : { ...conversation, kind: "chat" };
  });
}
