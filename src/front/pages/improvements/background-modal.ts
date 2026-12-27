export type BackgroundModalStatus = "closed" | "open" | "sending";
export type BackgroundModalState = { status: BackgroundModalStatus };

export type BackgroundModalEffect =
  | { type: "send" }
  | { type: "detach" }
  | { type: "closeModal" }
  | { type: "closeInput" }
  | { type: "reload" }
  | { type: "error"; text: string };

export type BackgroundModalEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "request" }
  | { type: "response" }
  | { type: "failure"; message: string }
  | { type: "externalUpdate"; itemGone: boolean; replying: boolean }
  | { type: "leaveScreen" }
  | { type: "historyBack" }
  | { type: "delete" }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" };

export const initialBackgroundModal: BackgroundModalState = { status: "closed" };

export function backgroundModalTransition(
  state: BackgroundModalState,
  event: BackgroundModalEvent,
): { state: BackgroundModalState; effects: BackgroundModalEffect[] } {
  const close = (
    detach: boolean,
  ): { state: BackgroundModalState; effects: BackgroundModalEffect[] } => ({
    state: initialBackgroundModal,
    effects: [{ type: "closeModal" }, ...(detach ? [{ type: "detach" as const }] : [])],
  });
  switch (event.type) {
    case "open":
      if (state.status === "closed") return { state: { status: "open" }, effects: [] };
      return { state, effects: [] };
    case "reopen":
      return { state, effects: [] };
    case "close":
      if (state.status !== "open") return { state, effects: [] };
      return close(false);
    case "request":
      if (state.status !== "open") return { state, effects: [] };
      return { state: { status: "sending" }, effects: [{ type: "send" }] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: { status: "open" },
        effects: [{ type: "closeInput" }, { type: "reload" }],
      };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: { status: "open" },
        effects: [{ type: "error", text: `送れませんでした: ${event.message}` }],
      };
    case "externalUpdate":
      if (state.status === "closed") return { state, effects: [] };
      if (event.itemGone)
        return {
          state: initialBackgroundModal,
          effects:
            state.status === "sending"
              ? [{ type: "reload" }, { type: "closeModal" }, { type: "detach" }]
              : [{ type: "reload" }, { type: "closeModal" }],
        };
      if (state.status === "sending") return { state, effects: [{ type: "reload" }] };
      return {
        state,
        effects: [{ type: "reload" }, ...(event.replying ? [{ type: "closeInput" as const }] : [])],
      };
    case "leaveScreen":
    case "historyBack":
      if (state.status === "closed") return { state, effects: [] };
      return close(state.status === "sending");
    case "delete":
      if (state.status === "closed") return { state, effects: [] };
      return close(false);
    case "time":
    case "resize":
    case "hidden":
      return { state, effects: [] };
  }
}
