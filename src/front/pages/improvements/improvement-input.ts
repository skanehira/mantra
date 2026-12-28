export type InputKind = "reject" | "comment";

export type InputState =
  | { status: "closed" }
  | { status: "rejecting"; targetId: string; error: string | null }
  | { status: "commenting"; targetId: string; error: string | null }
  | { status: "sending"; kind: InputKind; targetId: string; error: string | null };

export type InputEffect =
  | { type: "focusInput" }
  | { type: "clear" }
  | { type: "send"; kind: InputKind; targetId: string }
  | { type: "detach" }
  | { type: "reload" }
  | { type: "rejected"; targetId: string }
  | { type: "commented"; targetId: string }
  | { type: "message"; text: string };

export type InputEvent =
  | { type: "open"; kind: InputKind; targetId: string }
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

export const initialInput: InputState = { status: "closed" };

export function inputTarget(state: InputState): { kind: InputKind; targetId: string } | null {
  if (state.status === "closed") return null;
  if (state.status === "sending") return { kind: state.kind, targetId: state.targetId };
  return {
    kind: state.status === "rejecting" ? "reject" : "comment",
    targetId: state.targetId,
  };
}

export function inputTransition(
  state: InputState,
  event: InputEvent,
): { state: InputState; effects: InputEffect[] } {
  switch (event.type) {
    case "open": {
      if (state.status === "sending") return { state, effects: [] };
      if (state.status !== "closed") {
        const current = inputTarget(state)!;
        if (current.kind === event.kind && current.targetId === event.targetId)
          return { state, effects: [] };
        const next: InputState =
          event.kind === "reject"
            ? { status: "rejecting", targetId: event.targetId, error: null }
            : { status: "commenting", targetId: event.targetId, error: null };
        return { state: next, effects: [{ type: "clear" }, { type: "focusInput" }] };
      }
      const next: InputState =
        event.kind === "reject"
          ? { status: "rejecting", targetId: event.targetId, error: null }
          : { status: "commenting", targetId: event.targetId, error: null };
      return { state: next, effects: [{ type: "focusInput" }] };
    }
    case "reopen":
      if (state.status === "closed") return { state, effects: [] };
      return {
        state: initialInput,
        effects: state.status === "sending" ? [{ type: "detach" }] : [{ type: "clear" }],
      };
    case "close":
      if (state.status === "closed" || state.status === "sending") return { state, effects: [] };
      return { state: initialInput, effects: [{ type: "clear" }] };
    case "request":
      if (state.status === "rejecting")
        return {
          state: {
            status: "sending",
            kind: "reject",
            targetId: state.targetId,
            error: null,
          },
          effects: [{ type: "send", kind: "reject", targetId: state.targetId }],
        };
      if (state.status === "commenting")
        return {
          state: {
            status: "sending",
            kind: "comment",
            targetId: state.targetId,
            error: null,
          },
          effects: [{ type: "send", kind: "comment", targetId: state.targetId }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: initialInput,
        effects: [
          { type: "clear" },
          state.kind === "reject"
            ? { type: "rejected", targetId: state.targetId }
            : { type: "commented", targetId: state.targetId },
        ],
      };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state:
          state.kind === "reject"
            ? {
                status: "rejecting",
                targetId: state.targetId,
                error: `送れませんでした: ${event.message}`,
              }
            : {
                status: "commenting",
                targetId: state.targetId,
                error: `送れませんでした: ${event.message}`,
              },
        effects: [],
      };
    case "leaveScreen":
    case "historyBack":
      if (state.status === "closed") return { state, effects: [] };
      return {
        state: initialInput,
        effects: state.status === "sending" ? [{ type: "detach" }] : [{ type: "clear" }],
      };
    case "externalUpdate":
      if (state.status === "closed" || state.status === "sending")
        return { state, effects: [{ type: "reload" }] };
      if (!event.operable || event.replying) {
        const text = event.replying ? "AI が返信しています" : "ほかの端末で操作されました";
        return {
          state: initialInput,
          effects: [{ type: "reload" }, { type: "message", text }, { type: "clear" }],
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
