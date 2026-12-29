import type { ActivityEvent } from "../activity/stage";

export type ProgressEvent = ActivityEvent & { seq: number };
export type TaskDurationRequest = { conversationId: string; completedAt: number; lastSeq: number };
