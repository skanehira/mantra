import type { Result } from "neverthrow";
import type { ConversationStage, StagePullRequest } from "../../../../shared/activity/stage";
import type { ProgressEvent } from "../../../../shared/progress/events";
import type {
  readTimeline,
  readTimelinePlans,
  readTimelineSummaries,
} from "../../../../shared/progress/sqlite-timeline";

export type { ProgressEvent, TaskDurationRequest } from "../../../../shared/progress/events";
export type ProgressConversation = {
  id: string;
  kind: string;
  sessionId: string | null;
  cwd: string;
  runState: string;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  closedAt: number | null;
  pullRequests: StagePullRequest[];
};
export type ProgressError = { code: "not_found" | "internal"; message: string };
type TimelineReader = {
  timeline(id: string): ReturnType<typeof readTimeline>;
  summaries(ids: readonly string[]): ReturnType<typeof readTimelineSummaries>;
  plans(ids: readonly string[]): ReturnType<typeof readTimelinePlans>;
  events(ids: readonly string[]): Map<string, ProgressEvent[]>;
};
export interface ProgressRepositoryPort {
  findConversation(id: string): Result<ProgressConversation | null, ProgressError>;
  conversationEvents(id: string): Result<ProgressEvent[], ProgressError>;
  readTimelineSnapshot<T>(read: (timeline: TimelineReader) => T): Result<T, ProgressError>;
}
export type ProgressDependencies = {
  repository: ProgressRepositoryPort;
};
