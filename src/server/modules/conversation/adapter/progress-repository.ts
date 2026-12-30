import { asc, eq } from "drizzle-orm";
import { Result } from "neverthrow";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import {
  conversations,
  conversationEvents,
  conversationPullRequests,
} from "../../../../shared/db/schema";
import {
  readTimeline,
  readTimelinePlans,
  readTimelineSummaries,
} from "../../../../shared/progress/sqlite-timeline";
import type { ProgressError, ProgressEvent, ProgressRepositoryPort } from "../domain/progress-port";

export function createProgressRepository(
  db: OpenedDatabase["db"],
  sqlite: OpenedDatabase["sqlite"],
): ProgressRepositoryPort {
  const failure = (): ProgressError => ({
    code: "internal",
    message: "作業の状況を取得できませんでした。もう一度開いてください。",
  });
  return {
    findConversation: (id) =>
      Result.fromThrowable(() => {
        const row = db.select().from(conversations).where(eq(conversations.id, id)).get();
        if (row === undefined) return null;
        const pullRequests = db
          .select()
          .from(conversationPullRequests)
          .where(eq(conversationPullRequests.conversationId, id))
          .all()
          .map((pr) => ({
            number: pr.number,
            state: pr.state,
            isDraft: pr.isDraft,
            reviewDecision: pr.reviewDecision,
            reviewRequested: pr.reviewRequested,
            checks: pr.checks,
            mergedAt: pr.mergedAt,
            fetchError: pr.fetchError,
          }));
        return { ...row, pullRequests };
      }, failure)(),
    conversationEvents: (id) =>
      Result.fromThrowable(
        () =>
          db
            .select()
            .from(conversationEvents)
            .where(eq(conversationEvents.conversationId, id))
            .orderBy(asc(conversationEvents.seq))
            .all(),
        failure,
      )(),
    readTimelineSnapshot: (read) =>
      Result.fromThrowable(
        () =>
          withReadSnapshot(sqlite, (connection) =>
            read({
              timeline: (id) => readTimeline(connection, id),
              summaries: (ids) => readTimelineSummaries(connection, ids),
              plans: (ids) => readTimelinePlans(connection, ids),
              events: (ids) => {
                const events = new Map<string, ProgressEvent[]>();
                if (!ids.length) return events;
                const rows = connection
                  .prepare(
                    `SELECT conversation_id AS conversationId, seq, type, payload, created_at AS createdAt
                     FROM conversation_events
                     WHERE conversation_id IN (${ids.map(() => "?").join(", ")})
                     ORDER BY conversation_id, seq`,
                  )
                  .all(...ids) as {
                  conversationId: string;
                  seq: number;
                  type: string;
                  payload: string;
                  createdAt: number;
                }[];
                for (const { conversationId, ...event } of rows) {
                  const list = events.get(conversationId) ?? [];
                  list.push({ ...event, payload: JSON.parse(event.payload) });
                  events.set(conversationId, list);
                }
                return events;
              },
            }),
          ),
        failure,
      )(),
  };
}
