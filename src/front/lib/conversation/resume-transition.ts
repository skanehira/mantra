export type ResumeSlot = "projects" | "mantra" | "claude" | "codex" | "preview" | "workspaces";
export type ResumeStage = "projects" | "conversations";
export type ResumeState = {
  mode: "closed" | ResumeStage;
  previous: ResumeStage | null;
  requests: Partial<Record<ResumeSlot, number>>;
};
export type ResumeEvent =
  | { kind: "open" | "chooseProject"; project: boolean }
  | { kind: "request" | "response" | "failure"; slot: ResumeSlot; id: number }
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
type Effect =
  | "listProjects"
  | "listConversations"
  | "abort"
  | "restore"
  | "restoreState"
  | "loading"
  | "accept"
  | "showFailure";

export const initialResume: ResumeState = { mode: "closed", previous: null, requests: {} };
export const isResumeRequest = (state: ResumeState, slot: ResumeSlot, id: number) =>
  state.mode !== "closed" && state.requests[slot] === id;

export function stepResume(
  state: ResumeState,
  event: ResumeEvent,
): { state: ResumeState; effects: Effect[] } {
  switch (event.kind) {
    case "open": {
      if (state.mode !== "closed") break;
      if (state.previous !== null)
        return {
          state: { mode: state.previous, previous: null, requests: {} },
          effects: ["restoreState"],
        };
      return {
        state: {
          mode: event.project ? "conversations" : "projects",
          previous: null,
          requests: {},
        },
        effects: [event.project ? "listConversations" : "listProjects"],
      };
    }
    case "chooseProject": {
      if (state.mode === "closed") break;
      return {
        state: {
          mode: event.project ? "conversations" : "projects",
          previous: null,
          requests: {},
        },
        effects: ["abort", event.project ? "listConversations" : "listProjects"],
      };
    }
    case "close":
      if (state.mode !== "closed")
        return {
          state: { mode: "closed", previous: state.mode, requests: {} },
          effects: ["abort", "restore"],
        };
      break;
    case "navigate":
    case "history":
      if (state.mode !== "closed")
        return {
          state: { mode: "closed", previous: state.mode, requests: {} },
          effects: ["abort"],
        };
      break;
    case "request":
      if (state.mode !== "closed")
        return {
          state: { ...state, requests: { ...state.requests, [event.slot]: event.id } },
          effects: ["loading"],
        };
      break;
    case "response":
    case "failure": {
      if (!isResumeRequest(state, event.slot, event.id)) break;
      const requests = { ...state.requests };
      delete requests[event.slot];
      return {
        state: { ...state, requests },
        effects: [event.kind === "response" ? "accept" : "showFailure"],
      };
    }
  }
  return { state, effects: [] };
}
