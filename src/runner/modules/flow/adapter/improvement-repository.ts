import { and, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { improvements, lessons, projects, settings } from "../../../../shared/db/schema";
import { flowMetricsRows } from "../../../../shared/flow-metrics";
import { improvementSettingsSchema } from "../../../../shared/settings/improvement";
import { readLessons } from "../../../../server/modules/flow/adapter/lesson-read-repository";
import { createFlowMetricsDependencies } from "../../../../server/modules/flow/adapter/flow-metrics-repository";
import type { ImprovementRepository } from "../domain/improvements";

export function createImprovementRepository(database: OpenedDatabase): ImprovementRepository {
  const { db, sqlite } = database;
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const keys = improvementSettingsSchema.shape;
  const metrics = createFlowMetricsDependencies(() => db);
  return {
    settings() {
      const harness = setting("harness_repository");
      return {
        harnessRepository: typeof harness === "string" && harness ? harness : null,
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
    get: (id) => db.select().from(improvements).where(eq(improvements.id, id)).get() ?? null,
    insert(row) {
      db.insert(improvements).values(row).run();
    },
    update(id, fields) {
      db.update(improvements).set(fields).where(eq(improvements.id, id)).run();
    },
    list: (states) =>
      db.select().from(improvements).where(inArray(improvements.state, states)).all(),
    finishApply(row, appliedAt, strength) {
      sqlite
        .transaction(() => {
          db.update(improvements)
            .set({ state: "applied", appliedAt, strength, updatedAt: appliedAt })
            .where(eq(improvements.id, row.id))
            .run();
          if (row.kind !== "revert") {
            db.update(lessons)
              .set({ appliedAt, strength: strength ?? "none", updatedAt: appliedAt })
              .where(eq(lessons.id, row.lessonId))
              .run();
            return;
          }
          const remaining = db
            .select({
              id: improvements.id,
              appliedAt: improvements.appliedAt,
              strength: improvements.strength,
            })
            .from(improvements)
            .where(
              and(
                eq(improvements.lessonId, row.lessonId),
                eq(improvements.state, "applied"),
                ne(improvements.kind, "revert"),
              ),
            )
            .orderBy(desc(improvements.appliedAt))
            .all()
            .find(
              (candidate) =>
                !db
                  .select({ id: improvements.id })
                  .from(improvements)
                  .where(
                    and(
                      eq(improvements.kind, "revert"),
                      eq(improvements.state, "applied"),
                      eq(improvements.revertsId, candidate.id),
                    ),
                  )
                  .get(),
            );
          db.update(lessons)
            .set({
              appliedAt: remaining?.appliedAt ?? null,
              strength: remaining?.strength ?? "none",
              dismissedAt: appliedAt,
              updatedAt: appliedAt,
            })
            .where(eq(lessons.id, row.lessonId))
            .run();
        })
        .immediate();
    },
    reject(row, reason, now) {
      sqlite
        .transaction(() => {
          db.update(improvements)
            .set({ state: "rejected", rejectReason: reason, updatedAt: now })
            .where(eq(improvements.id, row.id))
            .run();
          if (row.kind !== "revert")
            db.update(lessons)
              .set({ dismissedAt: now, updatedAt: now })
              .where(eq(lessons.id, row.lessonId))
              .run();
        })
        .immediate();
    },
    supersede(previous, next, note) {
      sqlite
        .transaction(() => {
          db.insert(improvements).values(next).run();
          db.update(improvements)
            .set({
              state: "superseded",
              replacedBy: next.id,
              revisionNote: note,
              updatedAt: next.createdAt,
            })
            .where(eq(improvements.id, previous.id))
            .run();
        })
        .immediate();
    },
    clearRegenerating() {
      return db
        .update(improvements)
        .set({ regeneratingSince: null })
        .where(isNotNull(improvements.regeneratingSince))
        .returning({ id: improvements.id })
        .all()
        .map((row) => row.id);
    },
    metrics({ from, to, projectId }) {
      return flowMetricsRows(metrics.read({ from, to, projectId: projectId ?? undefined }), {
        from,
        to,
        now: to,
        group: "version",
      });
    },
  };
}
