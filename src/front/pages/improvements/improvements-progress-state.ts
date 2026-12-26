import type { ImprovementsProgress } from "../../../shared/api/improvements";

export type ProgressState = {
  kind: "loading" | "shown" | "failed" | "reloading";
  issued: number;
  data: ImprovementsProgress | null;
  reloadQueued: boolean;
};

export type ProgressEffect = { type: "request"; request: number };

export type ProgressEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "leave" }
  | { type: "historyBack" }
  | { type: "send" }
  | { type: "response"; request: number; data: ImprovementsProgress }
  | { type: "failure"; request: number }
  | { type: "externalUpdate" }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "deleted" };

export const initialProgressState: ProgressState = {
  kind: "loading",
  issued: 0,
  data: null,
  reloadQueued: false,
};

export function progressTransition(
  state: ProgressState,
  event: ProgressEvent,
): { state: ProgressState; effects: ProgressEffect[] } {
  const stay = { state, effects: [] };
  const waiting = state.kind === "loading" || state.kind === "reloading";
  const next = state.issued + 1;
  const request: ProgressEffect[] = [{ type: "request", request: next }];
  const reloadingFrom = (): ProgressState => ({
    kind: "reloading",
    issued: next,
    data: state.kind === "shown" ? state.data : null,
    reloadQueued: false,
  });
  switch (event.type) {
    case "open":
    case "historyBack":
      return {
        state: { kind: "loading", issued: next, data: null, reloadQueued: false },
        effects: request,
      };
    case "reopen":
      if (state.kind === "shown" || state.kind === "failed")
        return { state: reloadingFrom(), effects: request };
      return stay;
    case "close":
      return stay;
    case "leave":
      return { state: { ...state, issued: next, reloadQueued: false }, effects: [] };
    case "send":
      if (state.kind === "shown" || state.kind === "failed")
        return { state: reloadingFrom(), effects: request };
      return { state: { ...state, issued: next }, effects: request };
    case "response":
      if (!waiting || event.request !== state.issued) return stay;
      if (state.reloadQueued) {
        const followUp = state.issued + 1;
        return {
          state: { kind: "reloading", issued: followUp, data: event.data, reloadQueued: false },
          effects: [{ type: "request", request: followUp }],
        };
      }
      return {
        state: { kind: "shown", issued: state.issued, data: event.data, reloadQueued: false },
        effects: [],
      };
    case "failure":
      if (!waiting || event.request !== state.issued) return stay;
      return {
        state: { kind: "failed", issued: state.issued, data: null, reloadQueued: false },
        effects: [],
      };
    case "externalUpdate":
      if (state.kind === "shown" || state.kind === "failed")
        return { state: reloadingFrom(), effects: request };
      return { state: { ...state, reloadQueued: true }, effects: [] };
    case "time":
    case "resize":
    case "hidden":
    case "deleted":
      return stay;
  }
}
