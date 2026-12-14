import { and, eq, isNotNull, sql } from "drizzle-orm";
import { withReadSnapshot, type OpenedDatabase } from "../../../../shared/db/open";
import { lessonCandidates, lessons, projects } from "../../../../shared/db/schema";
import { lessonStatus } from "../../../../shared/lessons/status";
import { turnAgentSchema } from "../../../../shared/events";
import {
  lessonHarnessSchema,
  type Lesson,
  type LessonFields,
  type LessonQuery,
} from "../../../../shared/api/lessons";

export function readLessons(
  database: OpenedDatabase,
  filter: LessonQuery & { kind?: LessonFields["kind"] } = {},
) {
  const { db, sqlite } = database;
  return withReadSnapshot(sqlite, () => {
    const where = and(
      filter.kind === undefined ? undefined : eq(lessons.kind, filter.kind),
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
    const proposals = new Map<string, string[]>();
    if (
      sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='improvements'").get()
    ) {
      for (const row of sqlite
        .prepare<[], { lesson_id: string; state: string }>(
          "SELECT lesson_id,state FROM improvements",
        )
        .all()) {
        const states = proposals.get(row.lesson_id) ?? [];
        states.push(row.state);
        proposals.set(row.lesson_id, states);
      }
    }
    return rows
      .flatMap(({ lesson, project }) => {
        const { projectId: _id, createdAt: _created, updatedAt: _updated, ...fields } = lesson;
        const items = evidence.get(lesson.id) ?? [];
        const status = lessonStatus(lesson, items, proposals.get(lesson.id) ?? []);
        if (filter.status && !filter.status.includes(status)) return [];
        return [
          {
            ...fields,
            project: project ? { id: project.id, name: project.name } : null,
            removed: project?.removedAt != null,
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
