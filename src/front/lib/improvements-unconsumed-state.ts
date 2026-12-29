export type UnconsumedState =
  | { status: "unfetched"; issued: number }
  | { status: "fetched"; issued: number; count: number };

export type UnconsumedEffect = { type: "request"; request: number };

export type UnconsumedEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "leave" }
  | { type: "historyBack" }
  | { type: "response"; request: number; count: number }
  | { type: "failure" }
  | { type: "externalUpdate" }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "delete" };

export const initialUnconsumedState: UnconsumedState = { status: "unfetched", issued: 0 };

export function unconsumedTransition(
  state: UnconsumedState,
  event: UnconsumedEvent,
): { state: UnconsumedState; effects: UnconsumedEffect[] } {
  const next = state.issued + 1;
  const request: UnconsumedEffect[] = [{ type: "request", request: next }];
  switch (event.type) {
    case "open":
      return { state: { ...state, issued: next }, effects: request };
    case "reopen":
    case "historyBack":
      return { state: { status: "unfetched", issued: next }, effects: request };
    case "leave":
      return { state: { status: "unfetched", issued: next }, effects: [] };
    case "response":
      if (event.request !== state.issued) return { state, effects: [] };
      return {
        state: { status: "fetched", issued: state.issued, count: event.count },
        effects: [],
      };
    case "failure":
      return { state, effects: [] };
    case "externalUpdate":
      return { state: { ...state, issued: next }, effects: request };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}
