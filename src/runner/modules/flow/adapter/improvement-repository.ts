import { eq, inArray, isNotNull } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  improvements,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { improvementSettingsSchema } from "../../../../shared/settings/improvement";
import { readLessons } from "../../../../server/modules/flow/adapter/lesson-read-repository";
import type { LessonStrength } from "../../../../shared/api/lessons";
import type {
  DiffImprovementRow,
  ExclusionTarget,
  ImprovementRepository,
} from "../domain/improvements";

export function createImprovementRepository(database: OpenedDatabase): ImprovementRepository {
  const { db, sqlite } = database;
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const keys = improvementSettingsSchema.shape;
  function affect(lessonId: string, { effect, now }: ExclusionTarget) {
    const l = lessons;
    switch (effect.kind) {
      case "merge": {
        const into = db
          .select({ lessonId: improvements.lessonId })
          .from(improvements)
          .where(eq(improvements.id, effect.into))
          .get()?.lessonId;
        if (!into) throw new Error("重複の相手の改善案の教訓が見つかりません。");
        db.update(lessonCandidates)
          .set({ lessonId: into })
          .where(eq(lessonCandidates.lessonId, lessonId))
          .run();
        db.update(l).set({ mergedInto: into, updatedAt: now }).where(eq(l.id, lessonId)).run();
        return;
      }
      case "project":
        db.update(l)
          .set({
            target: "project",
            projectId: effect.projectId,
            appliedAt: null,
            strength: "none",
            updatedAt: now,
          })
          .where(eq(l.id, lessonId))
          .run();
        return;
      case "dismiss":
        db.update(l).set({ dismissedAt: now, updatedAt: now }).where(eq(l.id, lessonId)).run();
        return;
    }
  }
  function finish(row: DiffImprovementRow, strength: LessonStrength | null, appliedAt: number) {
    db.update(improvements)
      .set({ state: "applied", appliedAt, strength, updatedAt: appliedAt })
      .where(eq(improvements.id, row.id))
      .run();
    db.update(lessons)
      .set({ appliedAt, strength: strength ?? "none", updatedAt: appliedAt })
      .where(eq(lessons.id, row.lessonId))
      .run();
  }
  return {
    settings() {
      const harness = setting("harness_repository");
      return {
        harnessRepository: typeof harness === "string" && harness ? harness : null,
        personalRepository: keys.personal_repository.parse(setting("personal_repository")) || null,
        personalPaths: keys.personal_paths.parse(setting("personal_paths")),
      };
    },
    evidenceProjects(lessonId) {
      return db
        .selectDistinct({ id: projects.id, name: projects.name })
        .from(lessonCandidates)
        .innerJoin(projects, eq(projects.id, lessonCandidates.projectId))
        .where(eq(lessonCandidates.lessonId, lessonId))
        .orderBy(projects.name)
        .all();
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
      db
        .select()
        .from(improvements)
        .where(inArray(improvements.state, states))
        .orderBy(improvements.createdAt)
        .all(),
    finishApply(entries, appliedAt) {
      sqlite
        .transaction(() => {
          for (const { row, strength } of entries) finish(row, strength, appliedAt);
        })
        .immediate();
    },
    reject(row, reason, now) {
      sqlite
        .transaction(() => {
          db.update(improvements)
            .set({
              state: "rejected",
              rejectReason: reason,
              rejectedBy: "developer",
              updatedAt: now,
            })
            .where(eq(improvements.id, row.id))
            .run();
          if (row.lessonId !== null)
            db.update(lessons)
              .set({ dismissedAt: now, updatedAt: now })
              .where(eq(lessons.id, row.lessonId))
              .run();
        })
        .immediate();
    },
    exclude(row, target) {
      sqlite
        .transaction(() => {
          db.insert(improvements).values(row).run();
          affect(target.lessonId, target);
        })
        .immediate();
    },
    excludeExisting(row, fields, target) {
      return sqlite
        .transaction(() => {
          const current = db.select().from(improvements).where(eq(improvements.id, row.id)).get();
          if (
            !current ||
            !["open", "failed"].includes(current.state) ||
            current.regeneratingSince !== null
          )
            return false;
          if (target.effect.kind === "merge") {
            const other = db
              .select()
              .from(improvements)
              .where(eq(improvements.id, target.effect.into))
              .get();
            if (!other || !["open", "failed"].includes(other.state)) return false;
          }
          db.update(improvements)
            .set({
              ...fields,
              state: "rejected",
              rejectedBy: "ai",
              updatedAt: target.now,
            })
            .where(eq(improvements.id, row.id))
            .run();
          affect(target.lessonId, target);
          return true;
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
  };
}
