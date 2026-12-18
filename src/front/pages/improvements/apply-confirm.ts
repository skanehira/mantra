export type ConfirmStatus = "idle" | "confirming" | "sending";
export type ConfirmState = { status: ConfirmStatus };

export type ConfirmEffect =
  | { type: "reload" }
  | { type: "focus"; target: "apply" | "no" }
  | { type: "send" }
  | { type: "detach" }
  | { type: "disableOperations" }
  | { type: "message"; text: string }
  | { type: "error"; text: string };

export type ConfirmEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "close"; focusOutside?: boolean }
  | { type: "request"; adoptedCount: number }
  | { type: "response"; status: number }
  | { type: "failure"; status: number; message: string }
  | { type: "leaveScreen" }
  | { type: "historyBack" }
  | {
      type: "externalUpdate";
      adoptedChanged: boolean;
      headCommitChanged: boolean;
      replyingOrApplyingAdded: boolean;
    }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "delete" };

export const initialConfirm: ConfirmState = { status: "idle" };

export function confirmMessage(count: number) {
  return `採用した ${count} 件の変更をまとめて反映しますか? 取り消せません。`;
}

export function confirmTransition(
  state: ConfirmState,
  event: ConfirmEvent,
): { state: ConfirmState; effects: ConfirmEffect[] } {
  switch (event.type) {
    case "open":
      if (state.status === "idle") return { state, effects: [{ type: "reload" }] };
      if (state.status === "confirming")
        return { state: initialConfirm, effects: [{ type: "reload" }] };
      return {
        state: initialConfirm,
        effects: [{ type: "detach" }, { type: "reload" }],
      };
    case "reopen":
      return {
        state: initialConfirm,
        effects: [
          ...(state.status === "sending" ? [{ type: "detach" as const }] : []),
          { type: "reload" as const },
        ],
      };
    case "close":
      if (state.status !== "confirming") return { state, effects: [] };
      return {
        state: initialConfirm,
        effects: event.focusOutside ? [] : [{ type: "focus", target: "apply" }],
      };
    case "request":
      if (state.status === "idle") {
        if (event.adoptedCount < 1) return { state, effects: [] };
        return { state: { status: "confirming" }, effects: [{ type: "focus", target: "no" }] };
      }
      if (state.status === "confirming")
        return { state: { status: "sending" }, effects: [{ type: "send" }] };
      return { state, effects: [] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: initialConfirm,
        effects:
          event.status === 202
            ? [{ type: "reload" }, { type: "message", text: "反映しています" }]
            : [],
      };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: initialConfirm,
        effects: [
          { type: "error", text: event.message },
          ...(event.status === 409 ? [{ type: "reload" as const }] : []),
        ],
      };
    case "leaveScreen":
    case "historyBack":
      return {
        state: initialConfirm,
        effects: state.status === "sending" ? [{ type: "detach" }] : [],
      };
    case "externalUpdate":
      if (state.status === "idle") return { state, effects: [{ type: "reload" }] };
      if (state.status === "confirming") {
        const effects: ConfirmEffect[] = [{ type: "reload" }];
        if (event.replyingOrApplyingAdded) effects.push({ type: "disableOperations" });
        if (event.adoptedChanged || event.headCommitChanged) {
          effects.push({ type: "message", text: "採用した変更が変わりました" });
          return { state: initialConfirm, effects };
        }
        return { state, effects };
      }
      return { state, effects: [{ type: "reload" }] };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}
