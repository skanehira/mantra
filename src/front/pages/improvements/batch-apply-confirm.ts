import { prunedMessage, type ImprovementCheck } from "../../lib/improvement-check";

export type BatchState =
  | { kind: "idle"; issued: number }
  | { kind: "confirming"; issued: number }
  | { kind: "sending"; issued: number; sent: string[] };

export type BatchEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "send"; items: ImprovementCheck[] }
  | { type: "close"; via: "clear" | "answer" | "blur" }
  | { type: "response"; request: number }
  | { type: "failure"; request: number; status: number; message: string; ids: string[] }
  | { type: "leave" }
  | { type: "external"; removed: string[] }
  | { type: "back" }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" };

export type BatchEffect =
  | { type: "request"; request: number; items: ImprovementCheck[] }
  | { type: "uncheck"; ids: string[] }
  | { type: "uncheckAll" }
  | { type: "reload" }
  | { type: "message"; kind: "error" | "info"; text: string }
  | { type: "focus"; target: "no" | "apply" };

export const initialBatch: BatchState = { kind: "idle", issued: 0 };

export function batchTransition(
  state: BatchState,
  event: BatchEvent,
): { state: BatchState; effects: BatchEffect[] } {
  const stay = { state, effects: [] };
  const idle = (effects: BatchEffect[] = []) => ({
    state: { kind: "idle" as const, issued: state.issued },
    effects,
  });
  const dropSent = (): BatchEffect[] =>
    state.kind === "sending" ? [{ type: "uncheck", ids: state.sent }] : [];
  const current = (request: number) => state.kind === "sending" && request === state.issued;
  switch (event.type) {
    case "open":
    case "back":
    case "leave":
      return idle(dropSent());
    case "reopen":
      return idle();
    case "send":
      if (state.kind === "idle")
        return {
          state: { kind: "confirming", issued: state.issued },
          effects: [{ type: "focus", target: "no" }],
        };
      if (state.kind === "confirming") {
        const request = state.issued + 1;
        return {
          state: { kind: "sending", issued: request, sent: event.items.map((item) => item.id) },
          effects: [{ type: "request", request, items: event.items }],
        };
      }
      return stay;
    case "close":
      if (state.kind === "idle") return idle(event.via === "clear" ? [{ type: "uncheckAll" }] : []);
      if (state.kind === "confirming")
        return idle(event.via === "blur" ? [] : [{ type: "focus", target: "apply" }]);
      return stay;
    case "response":
      if (state.kind !== "sending" || !current(event.request)) return stay;
      return idle([
        { type: "uncheckAll" },
        { type: "reload" },
        { type: "message", kind: "info", text: `${state.sent.length} 件の反映を始めました` },
      ]);
    case "failure":
      if (!current(event.request)) return stay;
      return idle([
        { type: "message", kind: "error", text: event.message },
        ...(event.status === 409
          ? [{ type: "uncheck" as const, ids: event.ids }, { type: "reload" as const }]
          : []),
      ]);
    case "external":
      if (state.kind === "sending" || event.removed.length === 0) return stay;
      return idle([
        { type: "uncheck", ids: event.removed },
        { type: "message", kind: "info", text: prunedMessage },
      ]);
    case "tick":
    case "resize":
    case "hidden":
      return stay;
  }
}
