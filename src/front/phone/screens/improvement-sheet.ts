export type SheetKind = "reject" | "comment";

export type SheetState =
  | { status: "closed" }
  | { status: "rejecting"; error: string | null }
  | { status: "commenting"; error: string | null }
  | { status: "sending"; returnTo: SheetKind; error: string | null };

export type SheetEffect =
  | { type: "focusInput" }
  | { type: "send"; kind: SheetKind }
  | { type: "detach" }
  | { type: "reload" }
  | { type: "navigateList"; message: string }
  | { type: "showComment" }
  | { type: "message"; text: string };

export type SheetEvent =
  | { type: "open"; kind: SheetKind }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "request" }
  | { type: "response" }
  | { type: "failure"; message: string }
  | { type: "leaveScreen" }
  | { type: "historyBack" }
  | { type: "externalUpdate"; operable: boolean; replying: boolean }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "delete" };

export const initialSheet: SheetState = { status: "closed" };

export function sheetTransition(
  state: SheetState,
  event: SheetEvent,
): { state: SheetState; effects: SheetEffect[] } {
  switch (event.type) {
    case "open":
      if (state.status !== "closed") return { state, effects: [] };
      return event.kind === "reject"
        ? { state: { status: "rejecting", error: null }, effects: [{ type: "focusInput" }] }
        : { state: { status: "commenting", error: null }, effects: [{ type: "focusInput" }] };
    case "reopen":
      return {
        state: initialSheet,
        effects: state.status === "sending" ? [{ type: "detach" }] : [],
      };
    case "close":
      if (state.status === "sending" || state.status === "closed") return { state, effects: [] };
      return { state: initialSheet, effects: [] };
    case "request":
      if (state.status === "rejecting")
        return {
          state: { status: "sending", returnTo: "reject", error: null },
          effects: [{ type: "send", kind: "reject" }],
        };
      if (state.status === "commenting")
        return {
          state: { status: "sending", returnTo: "comment", error: null },
          effects: [{ type: "send", kind: "comment" }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return state.returnTo === "reject"
        ? {
            state: initialSheet,
            effects: [{ type: "navigateList", message: "却下しました" }],
          }
        : { state: initialSheet, effects: [{ type: "showComment" }] };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: {
          status: state.returnTo === "reject" ? "rejecting" : "commenting",
          error: `送れませんでした: ${event.message}`,
        },
        effects: [],
      };
    case "leaveScreen":
    case "historyBack":
      return {
        state: initialSheet,
        effects: state.status === "sending" ? [{ type: "detach" }] : [],
      };
    case "externalUpdate":
      if (state.status === "closed") return { state, effects: [{ type: "reload" }] };
      if (state.status === "sending") return { state, effects: [{ type: "reload" }] };
      if (!event.operable || event.replying) {
        const text = event.replying ? "AI が返信しています" : "ほかの端末で操作されました";
        return {
          state: initialSheet,
          effects: [{ type: "reload" }, { type: "message", text }],
        };
      }
      return { state, effects: [{ type: "reload" }] };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}
