import type { WorkspaceProject } from "../../../shared/api/workspaces";

type Request = { destination: string; source: string; request: number };
export type MoveState =
  | { phase: "closed" }
  | ({ phase: "loading" } & Request)
  | {
      phase: "choosing";
      destination: string;
      source: string;
      projects: readonly WorkspaceProject[];
      selected: string | null;
      failed: boolean;
    };
export type MoveEvent =
  | { type: "open" | "reopen"; destination: string }
  | { type: "close" | "navigate" | "history" | "resize" | "hide" }
  | { type: "request"; source: string; request: number }
  | ({ type: "response"; projects: WorkspaceProject[] } & Request)
  | ({ type: "failure"; missing: boolean } & Request)
  | { type: "changed"; sourceChanged: boolean }
  | { type: "removed"; id: string }
  | { type: "pick"; id: string };
type Transition = { state: MoveState; effect: "none" | "load" | "verify" };

function choose(destination: string): Extract<MoveState, { phase: "choosing" }> {
  return {
    phase: "choosing",
    destination,
    source: "",
    projects: [],
    selected: null,
    failed: false,
  };
}

export function moveCandidates(state: MoveState, event: MoveEvent): Transition {
  const same: Transition = { state, effect: "none" };
  const removed: Transition = { state: { phase: "closed" }, effect: "verify" };
  switch (event.type) {
    case "open":
    case "reopen":
      return { state: choose(event.destination), effect: "none" };
    case "close":
    case "navigate":
    case "history":
      return { state: { phase: "closed" }, effect: "none" };
    case "request":
      if (state.phase === "closed") return same;
      return {
        state: {
          phase: "loading",
          destination: state.destination,
          source: event.source,
          request: event.request,
        },
        effect: "load",
      };
    case "response":
    case "failure":
      if (
        state.phase !== "loading" ||
        state.request !== event.request ||
        state.source !== event.source ||
        state.destination !== event.destination
      )
        return same;
      if (event.type === "failure")
        return event.missing
          ? removed
          : { state: { ...choose(state.destination), failed: true }, effect: "none" };
      return {
        state: { ...choose(state.destination), source: state.source, projects: event.projects },
        effect: "none",
      };
    case "changed":
      return state.phase !== "closed" && event.sourceChanged
        ? { state: choose(state.destination), effect: "none" }
        : same;
    case "removed":
      return state.phase !== "closed" &&
        (state.destination === event.id || state.source === event.id)
        ? removed
        : same;
    case "pick":
      return state.phase === "choosing" && state.projects.some((project) => project.id === event.id)
        ? { state: { ...state, selected: event.id }, effect: "none" }
        : same;
    case "resize":
    case "hide":
      return same;
  }
}
