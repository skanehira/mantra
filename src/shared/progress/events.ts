import type { ActivityEvent } from "../activity/stage";

export type ProgressEvent = ActivityEvent & { seq: number };
