import { validateTitle } from "../../../shared/conversation/title";

export type TitleFieldState =
  | { kind: "closed" }
  | { kind: "shown"; saved: string; text: string }
  | { kind: "editing"; saved: string; text: string }
  | { kind: "saving"; saved: string; text: string }
  | { kind: "failed"; saved: string; text: string; error: string };
export type TitleFieldEvent =
  | { type: "open"; saved: string }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "navigate" }
  | { type: "back" }
  | { type: "submit" }
  | { type: "response"; saved: string }
  | { type: "failure"; message: string | null }
  | { type: "update"; saved: string }
  | { type: "input"; text: string }
  | { type: "tick" }
  | { type: "resize" }
  | { type: "hidden" }
  | { type: "deleted" };
export type TitleFieldEffect = { type: "save"; title: string };
export type TitleFieldTransition = { state: TitleFieldState; effects: TitleFieldEffect[] };

export const closedTitleField: TitleFieldState = { kind: "closed" };
const unreachedMessage = "題名を変えられませんでした。";

const stay = (state: TitleFieldState): TitleFieldTransition => ({ state, effects: [] });
const settle = (saved: string, text: string): TitleFieldState =>
  text === saved ? { kind: "shown", saved, text } : { kind: "editing", saved, text };

export function transitionTitleField(
  state: TitleFieldState,
  event: TitleFieldEvent,
): TitleFieldTransition {
  if (state.kind === "closed")
    return stay(event.type === "open" ? settle(event.saved, event.saved) : state);
  switch (event.type) {
    case "close":
    case "navigate":
    case "back":
    case "deleted":
      return stay(closedTitleField);
    case "input":
      return stay(state.kind === "saving" ? state : settle(state.saved, event.text));
    case "submit": {
      if (state.kind !== "editing" && state.kind !== "failed") return stay(state);
      const checked = validateTitle(state.text);
      if (!checked.ok || checked.title === state.saved) return stay(state);
      return {
        state: { kind: "saving", saved: state.saved, text: state.text },
        effects: [{ type: "save", title: checked.title }],
      };
    }
    case "response":
      return stay(state.kind === "saving" ? settle(event.saved, event.saved) : state);
    case "failure":
      return stay(
        state.kind === "saving"
          ? { ...state, kind: "failed", error: event.message ?? unreachedMessage }
          : state,
      );
    case "update":
      if (state.kind === "saving") return stay({ ...state, saved: event.saved });
      if (state.kind === "failed" && state.text !== event.saved)
        return stay({ ...state, saved: event.saved });
      return stay(settle(event.saved, state.kind === "shown" ? event.saved : state.text));
    default:
      return stay(state);
  }
}

export function titleFieldNotice(state: TitleFieldState): string | null {
  if (state.kind === "failed") return state.error;
  if (state.kind !== "editing" || state.text.trim() === "") return null;
  const checked = validateTitle(state.text);
  return checked.ok ? null : checked.message;
}
