import { and, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversations,
  improvements,
  issues,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { flowMetricsRows } from "../../../../shared/flow-metrics";
import { improvementSettingsSchema } from "../../../../shared/settings/improvement";
import {
  readLessons,
  sukunaProjectOf,
} from "../../../../server/modules/flow/adapter/lesson-read-repository";
import { createFlowMetricsDependencies } from "../../../../server/modules/flow/adapter/flow-metrics-repository";
import type { ExclusionTarget, ImprovementRepository } from "../domain/improvements";
import type { ImprovementTarget } from "../../../../shared/api/improvements";

export function createImprovementRepository(database: OpenedDatabase): ImprovementRepository {
  const { db, sqlite } = database;
  const setting = (key: string) =>
    db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  const keys = improvementSettingsSchema.shape;
  const metrics = createFlowMetricsDependencies(() => db);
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
      case "sukuna":
        db.update(l)
          .set({
            target: effect.kind,
            projectId: effect.kind === "project" ? effect.projectId : null,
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
  const issueOpen = (issueId: string | null) => {
    if (issueId === null) return false;
    const issue = db
      .select({ state: issues.state, removedAt: projects.removedAt })
      .from(issues)
      .innerJoin(projects, eq(projects.id, issues.projectId))
      .where(eq(issues.id, issueId))
      .get();
    return !!issue && issue.removedAt === null && !["done", "withdrawn"].includes(issue.state);
  };
  return {
    settings() {
      const harness = setting("harness_repository");
      return {
        harnessRepository: typeof harness === "string" && harness ? harness : null,
        personalRepository: keys.personal_repository.parse(setting("personal_repository")) || null,
        personalPaths: keys.personal_paths.parse(setting("personal_paths")),
        sukunaProject: sukunaProjectOf(database),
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
    conversationKinds(ids) {
      if (!ids.length) return new Map();
      return new Map(
        db
          .select({ id: conversations.id, kind: conversations.kind })
          .from(conversations)
          .where(inArray(conversations.id, [...ids]))
          .all()
          .map((row) => [row.id, row.kind]),
      );
    },
    lessonIssue(lessonId) {
      return (
        db
          .select({ number: issues.number })
          .from(improvements)
          .innerJoin(issues, eq(issues.id, improvements.issueId))
          .where(eq(improvements.lessonId, lessonId))
          .orderBy(desc(improvements.appliedAt))
          .get()?.number ?? null
      );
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
    criteriaRows() {
      return db
        .select({ row: improvements, state: issues.state, closedAt: issues.closedAt })
        .from(improvements)
        .leftJoin(issues, eq(issues.id, improvements.issueId))
        .all()
        .map(({ row, state, closedAt }) => ({
          ...row,
          issue: row.issueId === null ? null : { state: state ?? "withdrawn", closedAt },
        }));
    },
    finishApply(row, appliedAt, strength) {
      sqlite
        .transaction(() => {
          db.update(improvements)
            .set({ state: "applied", appliedAt, strength, updatedAt: appliedAt })
            .where(eq(improvements.id, row.id))
            .run();
          const lesson = db
            .select({ target: lessons.target })
            .from(lessons)
            .where(eq(lessons.id, row.lessonId))
            .get();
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
                eq(improvements.target, (lesson?.target ?? row.target) as ImprovementTarget),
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
            .set({
              state: "rejected",
              rejectReason: reason,
              rejectedBy: "developer",
              updatedAt: now,
            })
            .where(eq(improvements.id, row.id))
            .run();
          if (row.kind !== "revert" && row.kind !== "criteria" && row.lessonId !== null)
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
            const alive =
              !!other &&
              (["open", "failed"].includes(other.state) ||
                (other.target === "sukuna" &&
                  other.state === "applied" &&
                  issueOpen(other.issueId)));
            if (!alive) return false;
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
    saveCriteria(row, records) {
      sqlite
        .transaction(() => {
          db.insert(improvements).values(row).run();
          if (records.length)
            db.update(improvements)
              .set({ criteriaId: row.id })
              .where(inArray(improvements.id, [...records]))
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
          if (previous.kind === "criteria")
            db.update(improvements)
              .set({ criteriaId: next.id })
              .where(eq(improvements.criteriaId, previous.id))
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
