import { basename } from "node:path";
import { desc, eq } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  improvementEvents,
  improvementRoundEvents,
  improvements,
  projects,
  settings,
} from "../../../../shared/db/schema";
import {
  type ImprovementEvent,
  type ImprovementsProgress,
  type ImprovementRoundProgress,
  type ProposalEvent,
  type RoundEvent,
  type RoundProgressStep,
  type RoundStepState,
} from "../../../../shared/api/improvements";
import {
  improvementStateSchema,
  initialImprovementState,
  type ImprovementState,
} from "../../../../shared/settings/improvement";

export const proposalEventsLimit = 200;
const roundStepOrder = ["pick", "summarize", "propose"] as const;

type RoundEventRow = typeof improvementRoundEvents.$inferSelect;
type ImprovementEventRow = typeof improvementEvents.$inferSelect;

function roundEventView(row: RoundEventRow): RoundEvent | null {
  const base = { id: row.id, at: row.at };
  switch (row.kind) {
    case "picked":
      return {
        ...base,
        kind: "picked",
        conversationId: row.refId ?? "",
        title: row.subject ? row.subject : null,
        candidates: row.count ?? 0,
      };
    case "pick_failed":
      return {
        ...base,
        kind: "pick_failed",
        conversationId: row.refId ?? "",
        title: row.subject ? row.subject : null,
        reason: row.detail ?? "",
      };
    case "summarized":
      return { ...base, kind: "summarized", candidates: row.total ?? 0, lessons: row.count ?? 0 };
    case "summarize_failed":
      return {
        ...base,
        kind: "summarize_failed",
        candidates: row.total ?? 0,
        reason: row.detail ?? "",
      };
    case "proposal_created":
      return {
        ...base,
        kind: "proposal_created",
        improvementId: row.refId ?? "",
        title: row.subject ?? "",
        lessons: row.count ?? 0,
      };
    case "proposal_attached":
      return {
        ...base,
        kind: "proposal_attached",
        improvementId: row.refId ?? "",
        title: row.subject ?? "",
        lessons: row.count ?? 0,
      };
    case "lesson_skipped":
      return {
        ...base,
        kind: "lesson_skipped",
        lessonId: row.refId ?? "",
        statement: row.subject ?? "",
        reason: row.detail ?? "",
      };
    case "proposal_failed":
      return {
        ...base,
        kind: "proposal_failed",
        lesson: row.subject ? row.subject : null,
        lessons: row.count,
        reason: row.detail ?? "",
      };
    case "criteria_changed":
      return {
        ...base,
        kind: "criteria_changed",
        improvementId: row.refId ?? "",
        title: row.subject ?? "",
      };
    case "criteria_unchanged":
      return { ...base, kind: "criteria_unchanged" };
    case "criteria_failed":
      return { ...base, kind: "criteria_failed", reason: row.detail ?? "" };
    default:
      return null;
  }
}

function readRound(
  opened: OpenedDatabase,
  state: ImprovementState,
): ImprovementRoundProgress | null {
  const { db } = opened;
  if (!state.running && !state.lastError) return null;
  if (state.lastKind === null || state.lastStartedAt === null) return null;
  const kind = state.lastKind;
  const startedAt = state.lastStartedAt;
  const rows = db
    .select()
    .from(improvementRoundEvents)
    .where(eq(improvementRoundEvents.roundStartedAt, startedAt))
    .orderBy(desc(improvementRoundEvents.at), desc(improvementRoundEvents.id))
    .all();
  const latest = (
    step: (typeof roundStepOrder)[number],
    eventKind: "step_started" | "step_finished",
  ) => rows.find((row) => row.step === step && row.kind === eventKind);
  const steps: RoundProgressStep[] = roundStepOrder.map((step) => {
    const started = latest(step, "step_started");
    const finished = latest(step, "step_finished");
    const current = state.progress?.step === step ? state.progress : null;
    const total = finished
      ? (finished.total ?? 0)
      : current
        ? current.total
        : (started?.total ?? 0);
    const done = finished ? (finished.count ?? 0) : current ? current.done : 0;
    let stepState: RoundStepState;
    if (!started) {
      const skipped =
        (kind === "urgent" && step === "pick") ||
        (kind === "retry" && (step === "pick" || step === "summarize"));
      stepState = skipped ? "skipped" : "pending";
    } else if (finished) stepState = !state.running && done < total ? "interrupted" : "done";
    else if (state.running) stepState = "doing";
    else stepState = done < total ? "interrupted" : "done";
    return { step, state: stepState, done, total };
  });
  const events = rows
    .filter((row) => row.kind !== "step_started" && row.kind !== "step_finished")
    .flatMap((row) => {
      const view = roundEventView(row);
      return view ? [view] : [];
    });
  return {
    kind,
    startedAt,
    finishedAt: state.running ? null : state.lastFinishedAt,
    running: state.running,
    error: state.lastError,
    steps,
    events,
  };
}

function improvementEventView(row: ImprovementEventRow): ImprovementEvent | null {
  const kind: string = row.kind;
  switch (kind) {
    case "created":
      return { kind: "created", lessons: row.count };
    case "lessons_added":
      return { kind: "lessons_added", lessons: row.count ?? 0 };
    case "adopted":
    case "item_adopted":
      return { kind: "adopted" };
    case "unadopted":
    case "item_unadopted":
      return { kind: "unadopted" };
    case "rejected":
    case "item_rejected":
      return { kind: "rejected", reason: row.detail ?? "" };
    case "apply_started":
      return { kind: "apply_started", count: row.count ?? 0 };
    case "apply_succeeded":
      return { kind: "apply_succeeded", count: row.count ?? 0 };
    case "apply_failed":
      return { kind: "apply_failed", failures: row.failures ?? [] };
    case "conflict_resolved":
      return { kind: "conflict_resolved", path: row.path ?? "" };
    case "diff_fixed":
      return { kind: "diff_fixed", path: row.path ?? "" };
    default:
      return null;
  }
}

function readProposalEvents(
  opened: OpenedDatabase,
  limit: number,
): { events: ProposalEvent[]; more: boolean } {
  const { db } = opened;
  const rows = db
    .select({
      id: improvementEvents.id,
      at: improvementEvents.at,
      kind: improvementEvents.kind,
      path: improvementEvents.path,
      detail: improvementEvents.detail,
      count: improvementEvents.count,
      failures: improvementEvents.failures,
      improvementId: improvements.id,
      title: improvements.title,
      source: improvements.source,
      target: improvements.target,
      projectId: improvements.projectId,
      repositoryPath: improvements.repositoryPath,
      state: improvements.state,
    })
    .from(improvementEvents)
    .innerJoin(improvements, eq(improvements.id, improvementEvents.improvementId))
    .orderBy(desc(improvementEvents.at), desc(improvementEvents.id))
    .limit(limit + 1)
    .all();
  const selected = rows.slice(0, limit);
  const projectNames = new Map(
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .all()
      .map((project) => [project.id, project.name]),
  );
  const personalRepository = (() => {
    const value = db
      .select()
      .from(settings)
      .where(eq(settings.key, "personal_repository"))
      .get()?.value;
    return typeof value === "string" ? value : "";
  })();
  const events = selected.flatMap((row): ProposalEvent[] => {
    const event = improvementEventView({
      id: row.id,
      improvementId: row.improvementId,
      at: row.at,
      kind: row.kind,
      path: row.path,
      detail: row.detail,
      count: row.count,
      failures: row.failures,
    });
    if (!event) return [];
    const project =
      row.projectId === null
        ? null
        : { id: row.projectId, name: projectNames.get(row.projectId) ?? "" };
    const repository =
      row.target === "project"
        ? (project?.name ?? "")
        : row.target === "personal"
          ? personalRepository
          : row.repositoryPath
            ? basename(row.repositoryPath)
            : "";
    return [
      {
        id: row.id,
        at: row.at,
        improvement: {
          id: row.improvementId,
          title: row.title,
          source: row.source,
          target: row.target,
          project,
          repository,
          state: row.state,
        },
        event,
      },
    ];
  });
  return { events, more: rows.length > limit };
}

export function readImprovementProgress(
  opened: OpenedDatabase,
  limit = proposalEventsLimit,
): ImprovementsProgress {
  const { db } = opened;
  const state =
    improvementStateSchema.safeParse(
      db.select().from(settings).where(eq(settings.key, "improvement_state")).get()?.value,
    ).data ?? initialImprovementState;
  const { events, more } = readProposalEvents(opened, limit);
  return {
    round: readRound(opened, state),
    proposalEvents: events,
    proposalEventsMore: more,
  };
}
