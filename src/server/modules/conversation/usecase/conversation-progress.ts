import { err, ok, type Result } from "neverthrow";
import { lastActionInTurn } from "../../../../shared/activity/last-action";
import { decideConversationStage, resolveStage } from "../../../../shared/activity/stage";
import { normalizedRecords, taskWorkTime } from "../../../../shared/activity/work-time";
import type { ProgressResponse, Timeline } from "../../../../shared/progress/schema";
import type { BreakdownRecord } from "../../../../shared/stats/time-breakdown";
import type {
  ProgressConversation,
  ProgressDependencies,
  ProgressError,
  ProgressEvent,
  ProgressRepositoryPort,
  TaskDurationRequest,
} from "../domain/progress-port";
import {
  replayTaskSpans,
  replayTimeline,
  sumLeafTaskDurations,
} from "../../../../shared/progress/timeline-replay";
import { buildTimelineComments } from "./timeline-comments";

export async function conversationProgress(
  id: string,
  deps: ProgressDependencies,
): Promise<Result<ProgressResponse, ProgressError>> {
  const conversation = deps.repository.findConversation(id);
  if (conversation.isErr()) return err(conversation.error);
  if (conversation.value === null)
    return err({ code: "not_found", message: "会話が見つかりません。開き直してください。" });
  const events = deps.repository.conversationEvents(id);
  if (events.isErr()) return err(events.error);
  return ok(await assembleProgress(conversation.value, events.value, deps));
}

export async function assembleProgress(
  conversation: ProgressConversation,
  events: readonly ProgressEvent[],
  deps: ProgressDependencies,
): Promise<ProgressResponse> {
  const action = lastActionInTurn(events, conversation.cwd);
  const decided = decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      closedAt: conversation.closedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
  });
  const stage = resolveStage({
    conversation: {
      stage: conversation.stage,
      changedAt: conversation.stageChangedAt,
      ...(conversation.kind === "chat" ? { conversationStage: decided } : {}),
    },
  });
  const read = deps.repository.readTimelineSnapshot((reader) => reader.timeline(conversation.id));
  const timeline = read.isOk() ? replayTimeline(read.value) : null;
  if (timeline !== null) {
    attachWorkTimes(timeline, events);
    Object.assign(
      timeline,
      buildTimelineComments(
        [
          ...timeline.tasks,
          ...timeline.history.map(({ taskId, title }) => ({ id: taskId, title })),
        ],
        timeline.comments,
        events,
      ),
    );
  }
  return {
    conversationId: conversation.id,
    activity:
      conversation.runState === "working"
        ? { ...stage, lastAction: action.lastAction, lastActionAt: action.lastActionAt }
        : null,
    timeline,
    readError: read.isErr() ? read.error.message : null,
  };
}

function taskTime(
  task: Timeline["tasks"][number],
  records: readonly BreakdownRecord[],
): ReturnType<typeof taskWorkTime> | null {
  if (task.status === "pending" || task.firstInProgressAt === null) return null;
  if (task.status === "completed") {
    if (task.lastCompletedAt === null) return null;
    return taskWorkTime(records, task.firstInProgressAt, task.lastCompletedAt);
  }
  return taskWorkTime(records, task.firstInProgressAt, null);
}

function attachWorkTimes(timeline: Timeline, events: readonly ProgressEvent[]): void {
  const records = normalizedRecords(events);
  for (const task of timeline.tasks) {
    const time = taskTime(task, records);
    task.workTimeMs = time?.workTimeMs ?? null;
    task.growingSince = time?.growingSince ?? null;
  }
}

export type TreeProgress = { progress: number; task: string | null; startedAt: number | null };

export function treeProgress(
  ids: readonly string[],
  deps: ProgressDependencies,
): Map<string, TreeProgress> {
  const summaries = deps.repository.readTimelineSnapshot((reader) => reader.summaries(ids));
  const progress = new Map<string, TreeProgress>();
  if (summaries.isErr()) return progress;
  for (const [id, { completed, task, startedAt }] of summaries.value)
    progress.set(id, { progress: completed * 100, task, startedAt });
  return progress;
}

const durationCaches = new WeakMap<ProgressRepositoryPort, Map<string, number | null>>();
const durationCacheLimit = 200;

function durationKey({ conversationId, completedAt, lastSeq }: TaskDurationRequest): string {
  return `${conversationId}:${completedAt}:${lastSeq}`;
}

function durationCache(repository: ProgressRepositoryPort): Map<string, number | null> {
  let cache = durationCaches.get(repository);
  if (!cache) {
    cache = new Map();
    durationCaches.set(repository, cache);
  }
  return cache;
}

export function taskDurations(
  requests: readonly TaskDurationRequest[],
  deps: ProgressDependencies,
): Map<string, number | null> {
  if (!requests.length) return new Map();
  const cache = durationCache(deps.repository);
  const resolved = new Map<string, number | null>();
  const misses: TaskDurationRequest[] = [];
  for (const request of requests) {
    const key = durationKey(request);
    if (cache.has(key)) resolved.set(key, cache.get(key) ?? null);
    else misses.push(request);
  }
  if (misses.length) {
    const ids = [...new Set(misses.map(({ conversationId }) => conversationId))];
    const read = deps.repository.readTimelineSnapshot((reader) => ({
      plans: reader.plans(ids),
      events: reader.events(ids),
    }));
    if (read.isErr()) {
      for (const request of misses) resolved.set(durationKey(request), null);
    } else {
      for (const request of misses) {
        const journal = read.value.plans.get(request.conversationId);
        const events = read.value.events.get(request.conversationId) ?? [];
        const value =
          journal === undefined
            ? null
            : sumLeafTaskDurations(
                replayTaskSpans(journal),
                request.completedAt,
                normalizedRecords(events),
              );
        const key = durationKey(request);
        resolved.set(key, value);
        cache.set(key, value);
        while (cache.size > durationCacheLimit) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
    }
  }
  return new Map(
    requests.map((request) => [request.conversationId, resolved.get(durationKey(request)) ?? null]),
  );
}
