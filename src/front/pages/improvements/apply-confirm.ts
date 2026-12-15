import type { ImprovementState } from "../../../shared/api/improvements";

export type ConfirmState =
  | { kind: "idle"; issued: number }
  | { kind: "confirming"; issued: number }
  | { kind: "sending"; issued: number };

export type ConfirmEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "send"; headCommit: string | null }
  | { type: "close"; focusLeft: boolean }
  | { type: "response"; request: number }
  | { type: "failure"; request: number; status: number; message: string }
  | { type: "leave" }
  | {
      type: "external";
      state: ImprovementState;
      headCommit: string | null;
      shownHead: string | null;
      rejectedBy: "developer" | "ai" | null;
    }
  | { type: "back" }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" };

export type ConfirmEffect =
  | { type: "request"; request: number; headCommit: string | null }
  | { type: "reload" }
  | { type: "message"; text: string }
  | { type: "focus"; target: "no" | "apply" };

export const staleMessage = "改善案が変わったので、読み直しました。もう一度確かめてください";
export const elsewhereMessage = "ほかの端末で操作されました";
export const regeneratedMessage = "改善案が作り直されました";
export const excludedMessage = "AI が除外しました";

export const initialConfirm: ConfirmState = { kind: "idle", issued: 0 };

export function confirmTransition(
  state: ConfirmState,
  event: ConfirmEvent,
): { state: ConfirmState; effects: ConfirmEffect[] } {
  const stay = { state, effects: [] };
  const idle = (effects: ConfirmEffect[] = []) => ({
    state: { kind: "idle" as const, issued: state.issued },
    effects,
  });
  switch (event.type) {
    case "open":
    case "reopen":
    case "back":
      return idle();
    case "leave":
      return state.kind === "idle" ? stay : idle();
    case "send":
      if (state.kind === "idle")
        return {
          state: { kind: "confirming", issued: state.issued },
          effects: [{ type: "focus", target: "no" }],
        };
      if (state.kind === "confirming") {
        const request = state.issued + 1;
        return {
          state: { kind: "sending", issued: request },
          effects: [{ type: "request", request, headCommit: event.headCommit }],
        };
      }
      return stay;
    case "close":
      if (state.kind !== "confirming") return stay;
      return idle(event.focusLeft ? [] : [{ type: "focus", target: "apply" }]);
    case "response":
      if (state.kind !== "sending" || event.request !== state.issued) return stay;
      return idle([{ type: "reload" }]);
    case "failure":
      if (state.kind !== "sending" || event.request !== state.issued) return stay;
      return idle(
        event.status === 409
          ? [{ type: "message", text: staleMessage }, { type: "reload" }]
          : [{ type: "message", text: event.message }],
      );
    case "external":
      if (state.kind !== "confirming") return stay;
      if (event.state !== "open" && event.state !== "failed")
        return idle([
          {
            type: "message",
            text:
              event.state === "rejected" && event.rejectedBy === "ai"
                ? excludedMessage
                : elsewhereMessage,
          },
        ]);
      if (event.headCommit !== event.shownHead)
        return idle([{ type: "message", text: regeneratedMessage }]);
      return stay;
    case "tick":
    case "resize":
    case "hidden":
      return stay;
  }
}
