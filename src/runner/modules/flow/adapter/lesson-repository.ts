import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { monotonicFactory } from "ulid";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import {
  improvementRetryItems,
  improvementRoundEvents,
  lessonCandidates,
  lessonFailures,
  lessonScans,
  lessons,
  projects,
  settings,
  conversations,
  conversationEvents,
} from "../../../../shared/db/schema";
import {
  improvementSettingsSchema,
  improvementStateSchema,
  initialImprovementState,
} from "../../../../shared/settings/improvement";
import { selectedModelFor, resolveDefaultAgent } from "../../../../shared/agent";
import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import { redactLessonText } from "../../../../shared/api/lessons";
import { decompressEventContent } from "../../../../shared/conversation/event-storage";
import { readLessons } from "../../../../shared/lessons/lesson-read-repository";
import type { HarnessSource } from "../../../../shared/lessons/harness-source";
import { activeStates } from "../../../../shared/conversation/operation";
import { completedForLessons, type LessonRepository } from "../domain/lessons";
import { chatCompletedSql } from "../../../../shared/activity/stage-sql";

type ConversationRow = Parameters<typeof completedForLessons>[0] & {
  id: string;
  projectId: string;
  projectName: string;
  title: string | null;
  runState: typeof conversations.$inferSelect.runState;
  throughSeq: number;
};
const completedColumns = `c.closed_at AS closedAt, c.stage_changed_at AS stageChangedAt,
  ${chatCompletedSql("c")} AS ownCompleted,
  parent.kind AS parentKind, parent.closed_at AS parentClosedAt,
  parent.stage_changed_at AS parentStageChangedAt, ${chatCompletedSql("parent")} AS parentCompleted`;
const unreadSelect = `SELECT c.id, c.kind, c.title, c.run_state AS runState, ${completedColumns}, c.project_id AS projectId, p.name AS projectName,
  coalesce(s.through_seq,0) AS throughSeq
  FROM conversations c
  JOIN projects p ON p.id=c.project_id AND p.removed_at IS NULL
  LEFT JOIN conversations parent ON parent.id=c.parent_conversation_id
  LEFT JOIN lesson_scans s ON s.conversation_id=c.id
  LEFT JOIN lesson_failures f ON f.conversation_id=c.id`;
const unreadSql = `${unreadSelect}
  WHERE c.last_seq>coalesce(s.through_seq,0) AND (f.last_seq IS NULL OR c.last_seq>f.last_seq)`;
const readSql = `${unreadSelect}
  WHERE c.last_seq>coalesce(s.through_seq,0)`;

export function createLessonRepository(
  database: OpenedDatabase,
  id: () => string,
  harness: HarnessSource,
  turnRunning: (id: string) => boolean,
): LessonRepository {
  const { db, sqlite } = database;
  const eventId = monotonicFactory();
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const c = lessonCandidates;
  const pending = and(isNull(c.lessonId), isNull(c.discardReason));
  const threads = (parent: string) =>
    db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.parentConversationId, parent), eq(conversations.kind, "thread")))
      .all()
      .map((row) => row.id);
  const keys = improvementSettingsSchema.shape;
  return {
    enabled: () => keys.improvement_enabled.parse(setting("improvement_enabled")),
    agentSettings() {
      const values = new Map(
        db
          .select()
          .from(settings)
          .where(inArray(settings.key, Object.values(defaultAgentKeys)))
          .all()
          .map(({ key, value }) => [key, value]),
      );
      const storedAgents = db
        .select({ agent: projects.agent })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((project) => project.agent);
      const defaults = defaultAgentRead(values, storedAgents);
      const resolved = resolveDefaultAgent(defaults);
      return {
        agent: resolved.agent,
        apiProvider: resolved.apiProvider,
        selectedModel: selectedModelFor(resolved.agent, resolved.apiProvider, resolved.model),
      };
    },
    state: () =>
      improvementStateSchema.safeParse(setting("improvement_state")).data ??
      initialImprovementState,
    writeState(value, round) {
      const write = () => {
        db.insert(settings)
          .values({ key: "improvement_state", value })
          .onConflictDoUpdate({ target: settings.key, set: { value } })
          .run();
        if (!round) return;
        if (round.clear) db.delete(improvementRoundEvents).run();
        for (const event of round.events)
          db.insert(improvementRoundEvents)
            .values({
              id: eventId(),
              roundStartedAt: event.roundStartedAt,
              at: event.at,
              step: event.step,
              kind: event.kind,
              refId: event.refId ?? null,
              subject: event.subject ?? null,
              detail: event.detail ?? null,
              count: event.count ?? null,
              total: event.total ?? null,
            })
            .run();
        if (round.retryItems) {
          db.delete(improvementRetryItems).run();
          for (const item of round.retryItems)
            db.insert(improvementRetryItems).values({ kind: item.kind, refId: item.refId }).run();
        }
      };
      if (round) sqlite.transaction(write).immediate();
      else write();
    },
    conversationIds: (parent) => [parent, ...threads(parent)],
    queueableOnClose(id) {
      const row = sqlite
        .prepare<[string], { lastSeq: number; failedSeq: number | null }>(
          `SELECT c.last_seq AS lastSeq, f.last_seq AS failedSeq
           FROM conversations c LEFT JOIN lesson_failures f ON f.conversation_id=c.id
           WHERE c.id=?`,
        )
        .get(id);
      return !!row && (row.failedSeq === null || row.lastSeq > row.failedSeq);
    },
    unread() {
      return sqlite
        .prepare<[], ConversationRow>(unreadSql)
        .all()
        .flatMap((row) => {
          const at = completedForLessons(row);
          return at === null ? [] : [{ id: row.id, at }];
        })
        .sort((a, b) => a.at - b.at)
        .map((row) => row.id);
    },
    retryWaiting() {
      const rows = sqlite
        .prepare<[], ConversationRow & { lastFailedAt: number }>(
          `SELECT c.id, c.kind, c.title, c.run_state AS runState, ${completedColumns}, c.project_id AS projectId, p.name AS projectName,
             coalesce(s.through_seq,0) AS throughSeq,
             f.last_failed_at AS lastFailedAt
           FROM conversations c
           JOIN lesson_failures f ON f.conversation_id=c.id
           JOIN projects p ON p.id=c.project_id AND p.removed_at IS NULL
           LEFT JOIN conversations parent ON parent.id=c.parent_conversation_id
           LEFT JOIN lesson_scans s ON s.conversation_id=c.id
           WHERE f.gave_up_at IS NULL AND c.last_seq<=f.last_seq`,
        )
        .all()
        .filter((row) => completedForLessons(row) !== null)
        .sort((a, b) => a.lastFailedAt - b.lastFailedAt || a.id.localeCompare(b.id));
      return rows.map((row) => row.id);
    },
    read(id) {
      return withReadSnapshot(sqlite, () => {
        const row = sqlite.prepare<[string], ConversationRow>(readSql + " AND c.id=?").get(id);
        if (!row || completedForLessons(row) === null) return null;
        if (activeStates.includes(row.runState) || turnRunning(id)) return "active" as const;
        const e = conversationEvents;
        const retained = and(
          eq(e.conversationId, id),
          sql`(${e.type}<>'user_message' OR ${e.seq} NOT IN (
          SELECT json_extract(r.payload, '$.seq') FROM conversation_events r
          WHERE r.conversation_id=${id} AND r.type='retracted'
        ))`,
        );
        const first = db
          .select({ at: e.createdAt })
          .from(e)
          .where(retained)
          .orderBy(e.seq)
          .limit(1)
          .get();
        if (!first) return null;
        const events = db
          .select({
            type: e.type,
            seq: e.seq,
            createdAt: e.createdAt,
            payload:
              sql`CASE WHEN ${e.type} IN ('user_message','assistant_text','question','answer','stopped','turn_end','subagent_started','subagent_ended','tool_use','tool_result') THEN ${e.payload} ELSE 'null' END`.mapWith(
                e.payload,
              ),
            contentZ: e.contentZ,
          })
          .from(e)
          .where(and(retained, sql`${e.seq} > ${row.throughSeq}`))
          .orderBy(e.seq)
          .all();
        if (!events.length) return null;
        const { kind, projectName, projectId } = row;
        return {
          id,
          projectId,
          title: row.title ? redactLessonText(row.title) : null,
          context: { kind, projectName },
          conversationStartedAt: first.at,
          events: events.map(({ contentZ, ...event }) =>
            event.type === "tool_result" &&
            contentZ &&
            contentZ.length > 0 &&
            (event.payload as { is_error?: unknown } | null)?.is_error === true
              ? {
                  ...event,
                  payload: {
                    ...(event.payload as Record<string, unknown>),
                    content: decompressEventContent(contentZ),
                  },
                }
              : event,
          ),
        };
      });
    },
    index() {
      return harness.readTableOfContents();
    },
    transaction(action) {
      return sqlite.transaction(action).immediate();
    },
    save(scan, items, now) {
      const conversationId = scan.id;
      const row = db
        .select({ title: conversations.title })
        .from(conversations)
        .innerJoin(projects, eq(conversations.projectId, projects.id))
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(projects.id, scan.projectId),
            isNull(projects.removedAt),
          ),
        )
        .get();
      if (!row) return false;
      const conversationTitle = row.title ? redactLessonText(row.title) : null;
      for (const item of items)
        db.insert(c)
          .values({
            ...item,
            id: id(),
            conversationId,
            projectId: scan.projectId,
            conversationStartedAt: scan.conversationStartedAt,
            conversationTitle,
            createdAt: now,
          })
          .run();
      const progress = { throughSeq: scan.events.at(-1)!.seq, scannedAt: now };
      db.insert(lessonScans)
        .values({ conversationId, ...progress })
        .onConflictDoUpdate({ target: lessonScans.conversationId, set: progress })
        .run();
      db.delete(lessonFailures).where(eq(lessonFailures.conversationId, conversationId)).run();
      return true;
    },
    recordFailure(scan, failure, now) {
      const conversationId = scan.id;
      const existing = db
        .select()
        .from(lessonFailures)
        .where(eq(lessonFailures.conversationId, conversationId))
        .get();
      const failures = (existing?.failures ?? 0) + 1;
      const gaveUpAt =
        existing?.gaveUpAt ??
        (failures >= 3 || failure.lastKind === "request_rejected" ? now : null);
      const values = {
        conversationId,
        failures,
        gaveUpAt,
        ...failure,
        lastFailedAt: now,
      };
      db.insert(lessonFailures)
        .values(values)
        .onConflictDoUpdate({ target: lessonFailures.conversationId, set: values })
        .run();
    },
    pending() {
      return db
        .select({
          id: c.id,
          conversationId: c.conversationId,
          projectId: c.projectId,
          projectName: projects.name,
          kind: c.kind,
          statement: c.statement,
          appliesWhen: c.appliesWhen,
          ruleStatus: c.ruleStatus,
          direction: c.direction,
          firstFailedStage: c.firstFailedStage,
          target: c.target,
          seqFrom: c.seqFrom,
          seqTo: c.seqTo,
          flagged: c.flagged,
          urgency: c.urgency,
          note: c.note,
          createdAt: c.createdAt,
        })
        .from(c)
        .innerJoin(projects, eq(c.projectId, projects.id))
        .where(pending)
        .orderBy(c.createdAt, sql`${c}.rowid`)
        .all();
    },
    hasHigh: () =>
      !!db
        .select({ id: c.id })
        .from(c)
        .where(and(pending, eq(c.urgency, "high")))
        .limit(1)
        .get(),
    lessons: () => readLessons(database),
    lessonUpdatedAt: () =>
      new Map(
        db
          .select({ id: lessons.id, updatedAt: lessons.updatedAt })
          .from(lessons)
          .all()
          .map((row) => [row.id, row.updatedAt]),
      ),
    retryItems: () =>
      db
        .select({ kind: improvementRetryItems.kind, refId: improvementRetryItems.refId })
        .from(improvementRetryItems)
        .all(),
    activeProjectIds: () =>
      new Set(
        db
          .select({ id: projects.id })
          .from(projects)
          .where(isNull(projects.removedAt))
          .all()
          .map((row) => row.id),
      ),
    personalConfigured: () => keys.personal_repository.parse(setting("personal_repository")) !== "",
    harnessAvailable: () => harness.hasSkills(),
    roundPickLimit: () => setting("improvement_round_pick_limit") === true,
    setRoundPickLimit(value) {
      if (value)
        db.insert(settings)
          .values({ key: "improvement_round_pick_limit", value: true })
          .onConflictDoUpdate({ target: settings.key, set: { value: true } })
          .run();
      else db.delete(settings).where(eq(settings.key, "improvement_round_pick_limit")).run();
    },
    apply(group, actions, now) {
      const touched = new Set<string>();
      const attach = (candidate: string, lessonId: string) => {
        touched.add(lessonId);
        db.update(c).set({ lessonId }).where(eq(c.id, candidate)).run();
        db.update(lessons).set({ updatedAt: now }).where(eq(lessons.id, lessonId)).run();
      };
      for (const action of actions) {
        switch (action.op) {
          case "create": {
            const { op: _op, candidates, ...fields } = action;
            const lessonId = id();
            const projectId =
              fields.target === "project"
                ? group.find((item) => item.id === candidates[0])!.projectId
                : null;
            db.insert(lessons)
              .values({ ...fields, id: lessonId, projectId, createdAt: now, updatedAt: now })
              .run();
            for (const candidate of candidates) attach(candidate, lessonId);
            break;
          }
          case "attach":
            attach(action.candidate, action.lesson);
            break;
          case "revise":
            db.update(lessons)
              .set({ statement: action.statement, appliesWhen: action.appliesWhen, updatedAt: now })
              .where(eq(lessons.id, action.lesson))
              .run();
            break;
          case "discard":
            db.update(c)
              .set({ discardReason: action.reason })
              .where(eq(c.id, action.candidate))
              .run();
            break;
        }
      }
      return [...touched];
    },
  };
}
