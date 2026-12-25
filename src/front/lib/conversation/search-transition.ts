export type SearchSlot = "search" | "preview";
export type SearchState = {
  open: boolean;
  query: string;
  requests: Partial<Record<SearchSlot, number>>;
};
export const initialSearch: SearchState = { open: false, query: "", requests: {} };
export type SearchEvent =
  | { kind: "open"; query: string }
  | { kind: "reopen" }
  | { kind: "close" }
  | { kind: "navigate" }
  | { kind: "history" }
  | { kind: "request"; slot: SearchSlot; id: number; query?: string }
  | { kind: "response"; slot: SearchSlot; id: number }
  | { kind: "failure"; slot: SearchSlot; id: number }
  | { kind: "update" }
  | { kind: "time" }
  | { kind: "resize" }
  | { kind: "hide" }
  | { kind: "delete" };
export type SearchEffect =
  | "focus"
  | "startSearch"
  | "restore"
  | "abort"
  | "loading"
  | "accept"
  | "showFailure"
  | "discard";

export const isSearchRequest = (state: SearchState, slot: SearchSlot, id: number) =>
  state.open && state.requests[slot] === id;

export function stepSearch(
  state: SearchState,
  event: SearchEvent,
): { state: SearchState; effects: SearchEffect[] } {
  const clear = (slot: SearchSlot): SearchState => {
    const requests = { ...state.requests };
    delete requests[slot];
    return { ...state, requests };
  };
  switch (event.kind) {
    case "open":
      if (state.open) return { state, effects: [] };
      return {
        state: { open: true, query: event.query, requests: {} },
        effects: event.query.trim() ? ["focus", "startSearch"] : ["focus"],
      };
    case "reopen":
      return { state, effects: [] };
    case "close":
      if (!state.open) return { state, effects: [] };
      return { state: { open: false, query: "", requests: {} }, effects: ["abort", "restore"] };
    case "navigate":
    case "history":
      if (!state.open) return { state, effects: [] };
      return { state: { open: false, query: "", requests: {} }, effects: ["abort"] };
    case "request":
      if (!state.open) return { state, effects: [] };
      return {
        state: {
          ...state,
          ...(event.slot === "search" && event.query !== undefined ? { query: event.query } : {}),
          requests:
            event.slot === "search"
              ? { search: event.id }
              : { ...state.requests, [event.slot]: event.id },
        },
        effects: ["loading"],
      };
    case "response":
    case "failure": {
      if (!state.open || state.requests[event.slot] !== event.id)
        return { state, effects: ["discard"] };
      return {
        state: clear(event.slot),
        effects: [event.kind === "response" ? "accept" : "showFailure"],
      };
    }
    case "update":
    case "time":
    case "resize":
    case "hide":
    case "delete":
      return { state, effects: [] };
  }
}
