export type SwitcherPhase = "closed" | "loading" | "shown" | "failed";
export type SwitcherState = { phase: SwitcherPhase; request: number | null };
export type SwitcherEvent =
  | { kind: "open"; cached: boolean }
  | { kind: "request" | "response" | "failure"; id: number }
  | {
      kind:
        | "reopen"
        | "close"
        | "navigate"
        | "history"
        | "update"
        | "time"
        | "resize"
        | "hide"
        | "delete";
    };
export type SwitcherEffect =
  | "reset"
  | "load"
  | "abort"
  | "accept"
  | "showFailure"
  | "showUpdateFailure"
  | "reveal";

export const initialSwitcher: SwitcherState = { phase: "closed", request: null };

export function stepSwitcher(
  state: SwitcherState,
  event: SwitcherEvent,
): { state: SwitcherState; effects: SwitcherEffect[] } {
  const unchanged = { state, effects: [] };
  if (state.phase === "closed") {
    if (event.kind !== "open") return unchanged;
    return {
      state: { phase: event.cached ? "shown" : "loading", request: null },
      effects: ["reset", "load"],
    };
  }
  switch (event.kind) {
    case "close":
    case "navigate":
    case "history":
      return { state: initialSwitcher, effects: ["abort"] };
    case "request":
      return {
        state: { phase: state.phase === "failed" ? "loading" : state.phase, request: event.id },
        effects: ["abort"],
      };
    case "response":
      if (state.phase === "failed" || state.request !== event.id) return unchanged;
      return { state: { phase: "shown", request: null }, effects: ["accept"] };
    case "failure":
      if (state.phase === "failed" || state.request !== event.id) return unchanged;
      return state.phase === "loading"
        ? { state: { phase: "failed", request: null }, effects: ["showFailure"] }
        : { state: { phase: "shown", request: null }, effects: ["showUpdateFailure"] };
    case "update":
      return {
        state: state.phase === "failed" ? { phase: "loading", request: null } : state,
        effects: ["load"],
      };
    case "resize":
      return { state, effects: ["reveal"] };
    default:
      return unchanged;
  }
}
