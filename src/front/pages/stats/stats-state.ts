import type { StatsDays, StatsGroup, StatsKind, StatsResponse } from "../../../shared/api/stats";

export type StatsConditions = {
  group: StatsGroup;
  days: StatsDays;
  workspaces: readonly string[] | null;
  project: string | null;
  kind: StatsKind | null;
};
export type StatsState = {
  kind: "loading" | "shown" | "empty" | "failed" | "reloading";
  issued: number;
  conditions: StatsConditions;
  data: StatsResponse | null;
};
export type StatsEvent =
  | { type: "open"; conditions: StatsConditions }
  | { type: "back"; conditions: StatsConditions }
  | { type: "reopen" }
  | { type: "send"; reason: "change"; conditions: StatsConditions }
  | { type: "send"; reason: "reload" }
  | { type: "response"; request: number; data: StatsResponse }
  | { type: "failure"; request: number }
  | { type: "leave" }
  | { type: "close" }
  | { type: "external" }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "deleted" };
export type StatsEffect =
  | { type: "request"; request: number; conditions: StatsConditions }
  | { type: "replaceUrl"; conditions: StatsConditions };

export const defaultStatsConditions: StatsConditions = {
  group: "category",
  days: 7,
  workspaces: null,
  project: null,
  kind: null,
};

export function initialStatsState(conditions: StatsConditions): StatsState {
  return { kind: "loading", issued: 0, conditions, data: null };
}

const waiting = (state: StatsState) => state.kind === "loading" || state.kind === "reloading";

export function statsTransition(
  state: StatsState,
  event: StatsEvent,
): { state: StatsState; effects: StatsEffect[] } {
  const stay = { state, effects: [] };
  const send = (conditions: StatsConditions, before: StatsEffect[] = []) => {
    const request = state.issued + 1;
    return {
      state: {
        kind: waiting(state) ? state.kind : ("reloading" as const),
        issued: request,
        conditions,
        data: state.kind === "failed" || state.kind === "empty" ? null : state.data,
      },
      effects: [...before, { type: "request" as const, request, conditions }],
    };
  };
  switch (event.type) {
    case "open":
    case "back": {
      const request = state.issued + 1;
      return {
        state: { kind: "loading", issued: request, conditions: event.conditions, data: null },
        effects: [{ type: "request", request, conditions: event.conditions }],
      };
    }
    case "reopen":
      return waiting(state) ? stay : send(state.conditions);
    case "send":
      return event.reason === "reload"
        ? send(state.conditions)
        : send(event.conditions, [{ type: "replaceUrl", conditions: event.conditions }]);
    case "response":
      if (!waiting(state) || event.request !== state.issued) return stay;
      return {
        state: {
          ...state,
          kind: event.data.rows.length ? "shown" : "empty",
          data: event.data,
        },
        effects: [],
      };
    case "failure":
      if (!waiting(state) || event.request !== state.issued) return stay;
      return { state: { ...state, kind: "failed", data: null }, effects: [] };
    case "leave":
      return { state: { ...state, issued: state.issued + 1 }, effects: [] };
    case "close":
    case "external":
    case "tick":
    case "resize":
    case "hidden":
    case "deleted":
      return stay;
  }
}
