import { prunedMessage, type ImprovementCheck } from "../../lib/improvement-check";

export type CheckModeState =
  | { kind: "normal"; issued: number }
  | { kind: "checking"; issued: number }
  | { kind: "sending"; issued: number; sent: number };

export type CheckModeEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "send"; items: ImprovementCheck[] }
  | { type: "close" }
  | { type: "response"; request: number }
  | { type: "failure"; request: number; status: number; message: string; ids: string[] }
  | { type: "leave" }
  | { type: "external"; removed: string[] }
  | { type: "back" }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" };

export type CheckModeEffect =
  | { type: "request"; request: number; items: ImprovementCheck[] }
  | { type: "uncheck"; ids: string[] }
  | { type: "uncheckAll" }
  | { type: "reload" }
  | { type: "message"; text: string };

export const initialCheckMode: CheckModeState = { kind: "normal", issued: 0 };

export function checkModeTransition(
  state: CheckModeState,
  event: CheckModeEvent,
): { state: CheckModeState; effects: CheckModeEffect[] } {
  const stay = { state, effects: [] };
  const normal = (effects: CheckModeEffect[] = [{ type: "uncheckAll" }]) => ({
    state: { kind: "normal" as const, issued: state.issued },
    effects,
  });
  const checking = (effects: CheckModeEffect[]) => ({
    state: { kind: "checking" as const, issued: state.issued },
    effects,
  });
  const current = (request: number) => state.kind === "sending" && request === state.issued;
  switch (event.type) {
    case "open":
      return state.kind === "normal" ? checking([]) : stay;
    case "reopen":
    case "back":
      return normal();
    case "leave":
      return state.kind === "normal" ? stay : normal();
    case "send": {
      if (state.kind !== "checking") return stay;
      const request = state.issued + 1;
      return {
        state: { kind: "sending", issued: request, sent: event.items.length },
        effects: [{ type: "request", request, items: event.items }],
      };
    }
    case "close":
      return state.kind === "checking" ? normal() : stay;
    case "response":
      if (state.kind !== "sending" || !current(event.request)) return stay;
      return normal([
        { type: "uncheckAll" },
        { type: "reload" },
        { type: "message", text: `${state.sent} 件の反映を始めました` },
      ]);
    case "failure":
      if (!current(event.request)) return stay;
      return checking([
        { type: "message", text: `反映できませんでした: ${event.message}` },
        ...(event.status === 409
          ? [{ type: "uncheck" as const, ids: event.ids }, { type: "reload" as const }]
          : []),
      ]);
    case "external":
      if (state.kind !== "checking" || event.removed.length === 0) return stay;
      return checking([
        { type: "uncheck", ids: event.removed },
        { type: "message", text: prunedMessage },
      ]);
    case "tick":
    case "resize":
    case "hidden":
      return stay;
  }
}
