import { err, ok, type Result } from "neverthrow";
import { lastActionInTurn } from "../../../../shared/activity/last-action";
import { decideConversationStage, resolveStage } from "../../../../shared/activity/stage";
import type { ProgressResponse } from "../../../../shared/progress/schema";
import type {
  ProgressConversation,
  ProgressDependencies,
  ProgressError,
  ProgressEvent,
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
  const { turnStartedAt, ...action } = lastActionInTurn(events, conversation.cwd);
  const decided = decideConversationStage({
    conversation: {
      kind: conversation.kind,
      stage: conversation.stage,
      stageChangedAt: conversation.stageChangedAt,
      closedAt: conversation.closedAt,
      stageManual: conversation.stageManual,
    },
    pullRequests: conversation.pullRequests,
    stageEvents: conversation.stageEvents,
  });
  const stage = resolveStage({
    turnStartedAt,
    conversation: {
      stage: conversation.stage,
      changedAt: conversation.stageChangedAt,
      ...(conversation.kind === "chat" ? { conversationStage: decided } : {}),
    },
  });
  const read = deps.repository.readTimelineSnapshot((reader) => reader.timeline(conversation.id));
  const timeline = read.isOk() ? replayTimeline(read.value) : null;
  if (timeline !== null) {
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
    activity: conversation.runState === "working" ? { ...stage, ...action } : null,
    timeline,
    readError: read.isErr() ? read.error.message : null,
  };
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

export function taskDurations(
  requests: readonly TaskDurationRequest[],
  deps: ProgressDependencies,
): Map<string, number | null> {
  if (!requests.length) return new Map();
  const plans = deps.repository.readTimelineSnapshot((reader) =>
    reader.plans(requests.map(({ conversationId }) => conversationId)),
  );
  if (plans.isErr()) return new Map(requests.map(({ conversationId }) => [conversationId, null]));
  return new Map(
    requests.map(({ conversationId, completedAt }) => {
      const journal = plans.value.get(conversationId);
      return [
        conversationId,
        journal === undefined ? null : sumLeafTaskDurations(replayTaskSpans(journal), completedAt),
      ];
    }),
  );
}
