import { and, eq, inArray, isNull } from "drizzle-orm";
import { monotonicFactory } from "ulid";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  improvementApplyRuns,
  improvementComments,
  improvementEvents,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvements,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { improvementSettingsSchema } from "../../../../shared/settings/improvement";
import type { LessonStrength } from "../../../../shared/api/lessons";
import { readLessons } from "../../../../shared/lessons/lesson-read-repository";
import type { ImprovementJudgment } from "../../../../shared/api/improvements";
import type {
  ImprovementApplyRunRow,
  ImprovementCommentRow,
  ImprovementEventWrite,
  ImprovementFailureMessageRow,
  ImprovementItemRow,
  ImprovementRepository,
  ImprovementRow,
  ImprovementWithLessons,
  LessonEffect,
} from "../domain/improvements";

export function createImprovementRepository(database: OpenedDatabase): ImprovementRepository {
  const { db, sqlite } = database;
  const eventId = monotonicFactory();
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const keys = improvementSettingsSchema.shape;
  const asImprovement = (row: typeof improvements.$inferSelect): ImprovementRow => ({
    ...row,
    judgments: row.judgments ?? null,
  });
  const asItem = (row: typeof improvementItems.$inferSelect): ImprovementItemRow => row;
  const asComment = (row: typeof improvementComments.$inferSelect): ImprovementCommentRow => row;
  const asRun = (row: typeof improvementApplyRuns.$inferSelect): ImprovementApplyRunRow => ({
    ...row,
  });
  const asFailure = (
    row: typeof improvementFailureMessages.$inferSelect,
  ): ImprovementFailureMessageRow => row;

  return {
    settings() {
      return {
        personalRepository: keys.personal_repository.parse(setting("personal_repository")) || null,
        personalPaths: keys.personal_paths.parse(setting("personal_paths")),
      };
    },
    project(id) {
      return (
        db
          .select({
            name: projects.name,
            path: projects.path,
            defaultBranch: projects.defaultBranch,
            removedAt: projects.removedAt,
          })
          .from(projects)
          .where(eq(projects.id, id))
          .get() ?? null
      );
    },
    lesson: (id) => readLessons(database).find((lesson) => lesson.id === id) ?? null,
    lessons: () => readLessons(database),
    evidenceProjects(lessonId) {
      return db
        .selectDistinct({ id: projects.id, name: projects.name })
        .from(lessonCandidates)
        .innerJoin(projects, eq(projects.id, lessonCandidates.projectId))
        .where(eq(lessonCandidates.lessonId, lessonId))
        .orderBy(projects.name)
        .all();
    },
    evidenceProjectNames(lessonId) {
      return db
        .select({ name: projects.name })
        .from(lessonCandidates)
        .leftJoin(projects, eq(projects.id, lessonCandidates.projectId))
        .where(eq(lessonCandidates.lessonId, lessonId))
        .orderBy(lessonCandidates.occurredAt, lessonCandidates.id)
        .all()
        .map((row) => row.name ?? null);
    },
    existing() {
      const rows = db
        .select()
        .from(improvements)
        .where(inArray(improvements.state, ["open", "adopted", "applying"]))
        .orderBy(improvements.createdAt)
        .all();
      const allItems = db.select().from(improvementItems).all();
      const allLinks = db
        .select({
          improvementId: improvementLessons.improvementId,
          id: lessons.id,
          statement: lessons.statement,
        })
        .from(improvementLessons)
        .innerJoin(lessons, eq(lessons.id, improvementLessons.lessonId))
        .all();
      return rows.map((row): ImprovementWithLessons => ({
        ...asImprovement(row),
        lessons: allLinks
          .filter((link) => link.improvementId === row.id)
          .map(({ id, statement }) => ({ id, statement })),
        files: allItems.filter((item) => item.improvementId === row.id).map((item) => item.path),
        attachable:
          row.state === "open" &&
          !allItems.some((item) => item.improvementId === row.id && item.replyingSince !== null),
      }));
    },
    get: (id) => {
      const row = db.select().from(improvements).where(eq(improvements.id, id)).get();
      return row ? asImprovement(row) : null;
    },
    insert(row) {
      db.insert(improvements).values(row).run();
    },
    update(id, fields) {
      db.update(improvements).set(fields).where(eq(improvements.id, id)).run();
    },
    list: (states) =>
      db
        .select()
        .from(improvements)
        .where(inArray(improvements.state, states))
        .all()
        .map(asImprovement),
    addLessons(improvementId, lessonIds) {
      for (const lessonId of new Set(lessonIds))
        db.insert(improvementLessons)
          .values({ improvementId, lessonId })
          .onConflictDoNothing()
          .run();
    },
    lessonIds: (improvementId) =>
      db
        .select({ lessonId: improvementLessons.lessonId })
        .from(improvementLessons)
        .where(eq(improvementLessons.improvementId, improvementId))
        .all()
        .map((row) => row.lessonId),
    items: (improvementId) =>
      db
        .select()
        .from(improvementItems)
        .where(eq(improvementItems.improvementId, improvementId))
        .orderBy(improvementItems.path)
        .all()
        .map(asItem),
    allItems: () =>
      db.select().from(improvementItems).orderBy(improvementItems.path).all().map(asItem),
    getItem: (id) => {
      const row = db.select().from(improvementItems).where(eq(improvementItems.id, id)).get();
      return row ? asItem(row) : null;
    },
    insertItems(rows) {
      for (const row of rows) db.insert(improvementItems).values(row).run();
    },
    updateItem(id, fields) {
      db.update(improvementItems).set(fields).where(eq(improvementItems.id, id)).run();
    },
    deleteItem(id) {
      db.delete(improvementItems).where(eq(improvementItems.id, id)).run();
    },
    syncItems(improvementId, items, now, id) {
      const existing = db
        .select()
        .from(improvementItems)
        .where(eq(improvementItems.improvementId, improvementId))
        .all();
      const byPath = new Map(existing.map((item) => [item.path, item]));
      const wanted = new Set(items.map((item) => item.path));
      for (const item of existing)
        if (!wanted.has(item.path))
          db.delete(improvementItems).where(eq(improvementItems.id, item.id)).run();
      for (const item of items) {
        const current = byPath.get(item.path);
        if (current) {
          db.update(improvementItems)
            .set({ before: item.before, after: item.after, updatedAt: now })
            .where(eq(improvementItems.id, current.id))
            .run();
        } else {
          db.insert(improvementItems)
            .values({
              id: id(),
              improvementId,
              path: item.path,
              before: item.before,
              after: item.after,
              replyingSince: null,
              conflictResolved: false,
              error: null,
              session: null,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      }
    },
    comments: (itemId) =>
      db
        .select()
        .from(improvementComments)
        .where(eq(improvementComments.itemId, itemId))
        .orderBy(improvementComments.createdAt, improvementComments.id)
        .all()
        .map(asComment),
    allComments: () =>
      db
        .select()
        .from(improvementComments)
        .orderBy(improvementComments.createdAt, improvementComments.id)
        .all()
        .map(asComment),
    addComment(row) {
      db.insert(improvementComments).values(row).run();
    },
    applyingRuns() {
      return db
        .select()
        .from(improvementApplyRuns)
        .where(eq(improvementApplyRuns.state, "applying"))
        .all()
        .map(asRun);
    },
    allRuns() {
      return db.select().from(improvementApplyRuns).all().map(asRun);
    },
    latestRun() {
      const row = db
        .select()
        .from(improvementApplyRuns)
        .orderBy(improvementApplyRuns.createdAt, improvementApplyRuns.id)
        .all()
        .at(-1);
      return row ? asRun(row) : null;
    },
    getRun: (id) => {
      const row = db
        .select()
        .from(improvementApplyRuns)
        .where(eq(improvementApplyRuns.id, id))
        .get();
      return row ? asRun(row) : null;
    },
    insertRun(row) {
      db.insert(improvementApplyRuns).values(row).run();
    },
    updateRun(id, fields) {
      db.update(improvementApplyRuns).set(fields).where(eq(improvementApplyRuns.id, id)).run();
    },
    closeRun(id, at) {
      return (
        db
          .update(improvementApplyRuns)
          .set({ closedAt: at })
          .where(and(eq(improvementApplyRuns.id, id), isNull(improvementApplyRuns.closedAt)))
          .run().changes > 0
      );
    },
    newRejections(since) {
      const rows = db
        .select({
          improvementId: improvements.id,
          title: improvements.title,
          reason: improvements.rejectReason,
          rejectedAt: improvements.updatedAt,
        })
        .from(improvements)
        .where(eq(improvements.state, "rejected"))
        .all()
        .filter(
          (row) =>
            row.reason !== null &&
            row.reason.trim() !== "" &&
            (since === null || row.rejectedAt > since),
        )
        .sort((a, b) => b.rejectedAt - a.rejectedAt)
        .slice(0, 100);
      const seen = new Set<string>();
      const result: ImprovementJudgment[] = [];
      for (const row of rows) {
        const key = `${row.improvementId}\0${row.reason}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          improvementId: row.improvementId,
          title: row.title,
          reason: row.reason!,
          rejectedAt: row.rejectedAt,
        });
      }
      return result;
    },
    failureMessages: (threadId) =>
      db
        .select()
        .from(improvementFailureMessages)
        .where(eq(improvementFailureMessages.threadId, threadId))
        .orderBy(improvementFailureMessages.createdAt, improvementFailureMessages.id)
        .all()
        .map(asFailure),
    addFailureMessage(row) {
      db.insert(improvementFailureMessages).values(row).run();
    },
    addEvent(event: ImprovementEventWrite) {
      db.insert(improvementEvents)
        .values({
          id: eventId(),
          improvementId: event.improvementId,
          at: event.at,
          kind: event.kind,
          path: event.path ?? null,
          detail: event.detail ?? null,
          count: event.count ?? null,
          failures: event.failures ?? null,
        })
        .run();
    },
    transaction(action) {
      return sqlite.transaction(action).immediate();
    },
    excludeLesson(lessonId, effect: LessonEffect, now) {
      switch (effect.kind) {
        case "merge":
          db.update(lessonCandidates)
            .set({ lessonId: effect.into })
            .where(eq(lessonCandidates.lessonId, lessonId))
            .run();
          db.update(lessons)
            .set({ mergedInto: effect.into, updatedAt: now })
            .where(eq(lessons.id, lessonId))
            .run();
          return;
        case "project":
          db.update(lessons)
            .set({
              target: "project",
              projectId: effect.projectId,
              appliedAt: null,
              strength: "none",
              updatedAt: now,
            })
            .where(eq(lessons.id, lessonId))
            .run();
          return;
        case "dismiss":
          db.update(lessons)
            .set({ dismissedAt: now, updatedAt: now })
            .where(eq(lessons.id, lessonId))
            .run();
          return;
      }
    },
    dismissLessons(lessonIds, now) {
      if (lessonIds.length === 0) return;
      for (const lessonId of lessonIds)
        db.update(lessons)
          .set({ dismissedAt: now, updatedAt: now })
          .where(eq(lessons.id, lessonId))
          .run();
    },
    applyLessons(lessonIds, strength: LessonStrength, now) {
      for (const lessonId of lessonIds)
        db.update(lessons)
          .set({ appliedAt: now, strength, updatedAt: now })
          .where(eq(lessons.id, lessonId))
          .run();
    },
  };
}
