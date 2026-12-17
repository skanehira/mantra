import { asc, desc, eq } from "drizzle-orm";
import { Result } from "neverthrow";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import {
  conversations,
  conversationEvents,
  conversationPullRequests,
  conversationStageEvents,
  issues,
  issueEvents,
} from "../../../../shared/db/schema";
import { readTimeline, readTimelineSummaries } from "../../../../shared/progress/sqlite-timeline";
import type { ProgressError, ProgressRepositoryPort } from "../domain/progress-port";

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
        const stageEvents = db
          .select()
          .from(conversationStageEvents)
          .where(eq(conversationStageEvents.conversationId, id))
          .orderBy(asc(conversationStageEvents.seq))
          .all()
          .map((event) => ({ stage: event.stage, at: event.at }));
        return { ...row, pullRequests, stageEvents };
      }, failure)(),
    findIssue: (id) =>
      Result.fromThrowable(
        () => db.select().from(issues).where(eq(issues.id, id)).get() ?? null,
        failure,
      )(),
    listIssueConversations: (issueId) =>
      Result.fromThrowable(
        () =>
          db
            .select()
            .from(conversations)
            .where(eq(conversations.issueId, issueId))
            .orderBy(desc(conversations.id))
            .all()
            .map((row) => ({
              id: row.id,
              kind: row.kind,
              sessionId: row.sessionId,
              cwd: row.cwd,
              runState: row.runState,
              stage: row.stage,
              stageChangedAt: row.stageChangedAt,
              closedAt: row.closedAt,
              pullRequests: [],
              stageEvents: [],
            })),
        failure,
      )(),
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
            }),
          ),
        failure,
      )(),
    issueEvents: (id) =>
      Result.fromThrowable(
        () =>
          db
            .select()
            .from(issueEvents)
            .where(eq(issueEvents.issueId, id))
            .orderBy(asc(issueEvents.seq))
            .all(),
        failure,
      )(),
  };
}
