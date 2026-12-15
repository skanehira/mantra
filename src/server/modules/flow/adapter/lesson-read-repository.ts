import { and, eq, isNotNull, sql } from "drizzle-orm";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import {
  improvements,
  issues,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { lessonStatus, lessonTimes, type LessonProposal } from "../../../../shared/lessons/status";
import { turnAgentSchema } from "../../../../shared/events";
import { lessonHarnessSchema, type Lesson, type LessonQuery } from "../../../../shared/api/lessons";

export function sukunaProjectOf(database: Pick<OpenedDatabase, "db">) {
  const { db } = database;
  const id = db.select().from(settings).where(eq(settings.key, "sukuna_project")).get()?.value;
  if (typeof id !== "string") return null;
  return (
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.id, id), sql`${projects.removedAt} IS NULL`))
      .get() ?? null
  );
}

export function readLessons(database: OpenedDatabase, filter: LessonQuery = {}) {
  const { db, sqlite } = database;
  return withReadSnapshot(sqlite, () => {
    const where = and(
      filter.project === undefined ? undefined : eq(lessons.projectId, filter.project),
      filter.target === undefined ? undefined : eq(lessons.target, filter.target),
    );
    const rows = db
      .select({
        lesson: lessons,
        project: { id: projects.id, name: projects.name, removedAt: projects.removedAt },
      })
      .from(lessons)
      .leftJoin(projects, eq(projects.id, lessons.projectId))
      .where(where)
      .all();
    const evidence = new Map<
      string,
      (Lesson["evidence"][number] & { conversationStartedAt: number })[]
    >();
    const c = lessonCandidates;
    const records = db
      .select({
        lessonId: c.lessonId,
        id: c.id,
        conversationId: c.conversationId,
        conversationTitle: sql<string | null>`NULLIF(${c.conversationTitle}, '')`,
        seqFrom: c.seqFrom,
        seqTo: c.seqTo,
        occurredAt: c.occurredAt,
        flagged: c.flagged,
        note: c.note,
        agent: c.agent,
        harness: c.harness,
        conversationStartedAt: c.conversationStartedAt,
      })
      .from(c)
      .innerJoin(lessons, eq(lessons.id, c.lessonId))
      .where(and(isNotNull(c.lessonId), where))
      .orderBy(c.lessonId, c.occurredAt, c.id)
      .all();
    for (const { lessonId, ...record } of records) {
      const items = evidence.get(lessonId!) ?? [];
      items.push({
        ...record,
        agent: turnAgentSchema.nullable().parse(record.agent),
        harness: lessonHarnessSchema.nullable().parse(record.harness),
      });
      evidence.set(lessonId!, items);
    }
    const proposals = new Map<string, LessonProposal[]>();
    for (const row of db
      .select({
        lessonId: improvements.lessonId,
        state: improvements.state,
        appliedAt: improvements.appliedAt,
        issueState: issues.state,
        issueClosedAt: issues.closedAt,
        issueRemoved: projects.removedAt,
        issueId: improvements.issueId,
      })
      .from(improvements)
      .leftJoin(issues, eq(issues.id, improvements.issueId))
      .leftJoin(projects, eq(projects.id, issues.projectId))
      .all()) {
      if (row.lessonId === null) continue;
      const items = proposals.get(row.lessonId) ?? [];
      items.push({
        state: row.state,
        appliedAt: row.appliedAt,
        issue:
          row.issueId === null
            ? null
            : {
                state: row.issueState ?? "withdrawn",
                closedAt: row.issueClosedAt,
                removed: row.issueState === null || row.issueRemoved !== null,
              },
      });
      proposals.set(row.lessonId, items);
    }
    const sukuna = sukunaProjectOf(database);
    return rows
      .flatMap(({ lesson, project }) => {
        const {
          projectId: _id,
          createdAt: _created,
          updatedAt: _updated,
          mergedInto: _merged,
          ...fields
        } = lesson;
        const items = evidence.get(lesson.id) ?? [];
        const made = proposals.get(lesson.id) ?? [];
        const status = lessonStatus(lesson, items, made);
        if (filter.status && !filter.status.includes(status)) return [];
        return [
          {
            ...fields,
            ...lessonTimes(lesson, made),
            project: project ? { id: project.id, name: project.name } : null,
            removed: lesson.target === "sukuna" ? sukuna === null : project?.removedAt != null,
            status,
            evidence: items.map(({ conversationStartedAt: _started, ...ev }) => ev),
          },
        ];
      })
      .sort((a, b) => (b.evidence.at(-1)?.occurredAt ?? 0) - (a.evidence.at(-1)?.occurredAt ?? 0));
  });
}

export function createLessonReader(database: () => OpenedDatabase) {
  return (query: LessonQuery): Lesson[] | null => {
    const opened = database();
    if (
      query.project !== undefined &&
      !opened.db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, query.project))
        .get()
    )
      return null;
    return readLessons(opened, query).map(({ removed: _removed, ...lesson }) => lesson);
  };
}
