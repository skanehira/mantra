import type { StatsDays, StatsGroup, StatsResponse } from "../../../shared/api/stats";

export type StatsConditions = {
  group: StatsGroup;
  days: StatsDays;
  workspaces: readonly string[] | null;
  project: string | null;
};
export type StatsState = {
  kind: "loading" | "shown" | "empty" | "failed" | "reloading" | "aggregating";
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
  | { type: "send"; reason: "aggregate" }
  | { type: "response"; request: number; data: StatsResponse | null }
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
  | { type: "aggregate"; request: number }
  | { type: "replaceUrl"; conditions: StatsConditions };

export const defaultStatsConditions: StatsConditions = {
  group: "category",
  days: 7,
  workspaces: null,
  project: null,
};

export function initialStatsState(conditions: StatsConditions): StatsState {
  return { kind: "loading", issued: 0, conditions, data: null };
}

const waiting = (state: StatsState) => state.kind === "loading" || state.kind === "reloading";
const busy = (state: StatsState) => waiting(state) || state.kind === "aggregating";
const keepsData = (state: StatsState) =>
  state.kind === "shown" || state.kind === "reloading" || state.kind === "aggregating";

export function statsTransition(
  state: StatsState,
  event: StatsEvent,
): { state: StatsState; effects: StatsEffect[] } {
  const stay = { state, effects: [] };
  const request = state.issued + 1;
  switch (event.type) {
    case "open":
    case "back":
      return {
        state: { kind: "loading", issued: request, conditions: event.conditions, data: null },
        effects: [{ type: "request", request, conditions: event.conditions }],
      };
    case "reopen":
      if (busy(state)) return stay;
      return {
        state: {
          kind: "reloading",
          issued: request,
          conditions: state.conditions,
          data: state.kind === "shown" ? state.data : null,
        },
        effects: [{ type: "request", request, conditions: state.conditions }],
      };
    case "send": {
      if (event.reason === "aggregate")
        return {
          state: {
            kind: "aggregating",
            issued: request,
            conditions: state.conditions,
            data: keepsData(state) ? state.data : null,
          },
          effects: [{ type: "aggregate", request }],
        };
      const conditions = event.reason === "change" ? event.conditions : state.conditions;
      const effects: StatsEffect[] = [
        ...(event.reason === "change" ? [{ type: "replaceUrl" as const, conditions }] : []),
        { type: "request", request, conditions },
      ];
      return {
        state: {
          kind: state.kind === "loading" ? "loading" : "reloading",
          issued: request,
          conditions,
          data: keepsData(state) ? state.data : null,
        },
        effects,
      };
    }
    case "response": {
      if (!busy(state) || event.request !== state.issued) return stay;
      if (state.kind === "aggregating") {
        const next = state.issued + 1;
        return {
          state: {
            kind: "reloading",
            issued: next,
            conditions: state.conditions,
            data: state.data,
          },
          effects: [{ type: "request", request: next, conditions: state.conditions }],
        };
      }
      if (event.data === null) return stay;
      return {
        state: {
          ...state,
          kind: event.data.rows.length ? "shown" : "empty",
          data: event.data,
        },
        effects: [],
      };
    }
    case "failure":
      if (!busy(state) || event.request !== state.issued) return stay;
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
