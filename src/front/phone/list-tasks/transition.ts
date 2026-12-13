import type { ProgressResponse } from "../../../shared/progress/schema";
import type { ProgressTarget } from "../../lib/conversation/work-monitor";

type TaskData = Pick<ProgressResponse, "conversationId" | "timeline">;
type ReadResult = "shown" | "failed";
type OpenRow = { target: ProgressTarget; data: TaskData | null };
export type TaskState = { request: number } & (
  | { kind: "closed" }
  | (OpenRow & { kind: "loading"; previous: ReadResult | null; sent: boolean; queued: boolean })
  | (OpenRow & { kind: ReadResult })
);

export type TaskEvent =
  | { type: "open"; target: ProgressTarget }
  | {
      type:
        | "retry"
        | "close"
        | "navigate"
        | "back"
        | "send"
        | "tick"
        | "resize"
        | "hidden"
        | "deleted";
    }
  | { type: "success"; request: number; data: TaskData }
  | { type: "failure"; request: number; conversationId: string | null }
  | { type: "update"; available: boolean };

export type TaskTransition = {
  state: TaskState;
  read: { target: ProgressTarget; request: number } | null;
};

export function transitionTasks(state: TaskState, event: TaskEvent): TaskTransition {
  const { request } = state;
  const keep = { state, read: null };
  const closed: TaskTransition = { state: { kind: "closed", request }, read: null };
  const load = (
    target: ProgressTarget,
    data: TaskData | null,
    previous: ReadResult | null,
  ): TaskTransition => ({
    state: {
      kind: "loading",
      target,
      data,
      previous,
      request: request + 1,
      sent: false,
      queued: false,
    },
    read: null,
  });

  switch (event.type) {
    case "open":
      return load(event.target, null, null);
    case "retry":
      return state.kind === "failed" ? load(state.target, state.data, state.kind) : keep;
    case "close":
    case "navigate":
    case "back":
    case "deleted":
      return closed;
    case "update":
      if (state.kind === "closed") return keep;
      if (!event.available) return closed;
      return state.kind === "loading"
        ? { state: { ...state, queued: true }, read: null }
        : load(state.target, state.data, state.kind);
    case "send":
      return state.kind === "loading" && !state.sent
        ? { state: { ...state, sent: true }, read: { target: state.target, request } }
        : keep;
    case "success":
    case "failure": {
      if (state.kind !== "loading" || !state.sent || event.request !== request) return keep;
      const data =
        event.type === "success"
          ? event.data
          : event.conversationId !== null && event.conversationId === state.data?.conversationId
            ? state.data
            : null;
      const kind = event.type === "success" ? "shown" : "failed";
      if (state.queued) return load(state.target, data, kind);
      return {
        state: {
          kind,
          target: state.target,
          request,
          data,
        },
        read: null,
      };
    }
    case "tick":
    case "resize":
    case "hidden":
      return keep;
  }
}
