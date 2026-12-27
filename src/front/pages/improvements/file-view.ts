import { fileFailedText } from "../../lib/improvement-words";

export type FileViewStatus = "diff" | "loading" | "file" | "failed";
export type FileViewState = { status: FileViewStatus; refetch: boolean };

export type FileViewEffect =
  | { type: "fetch" }
  | { type: "discard" }
  | { type: "message"; text: string };

export type FileViewEvent =
  | { type: "open" }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "request" }
  | { type: "response" }
  | { type: "failure" }
  | { type: "externalUpdate" }
  | { type: "leaveScreen" }
  | { type: "historyBack" }
  | { type: "delete" }
  | { type: "time" }
  | { type: "resize" }
  | { type: "hidden" };

export const initialFileView: FileViewState = { status: "diff", refetch: false };

export function fileViewTransition(
  state: FileViewState,
  event: FileViewEvent,
): { state: FileViewState; effects: FileViewEffect[] } {
  const discard: FileViewEffect[] = state.status === "loading" ? [{ type: "discard" }] : [];
  switch (event.type) {
    case "open":
    case "reopen":
      return { state: initialFileView, effects: discard };
    case "close":
      if (state.status === "loading") return { state: initialFileView, effects: discard };
      if (state.status === "file") return { state: initialFileView, effects: [] };
      return { state, effects: [] };
    case "request":
      if (state.status === "diff" || state.status === "failed")
        return {
          state: { status: "loading", refetch: false },
          effects: [{ type: "fetch" }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "loading") return { state, effects: [] };
      if (state.refetch)
        return { state: { status: "loading", refetch: false }, effects: [{ type: "fetch" }] };
      return { state: { status: "file", refetch: false }, effects: [] };
    case "failure":
      if (state.status !== "loading") return { state, effects: [] };
      if (state.refetch)
        return { state: { status: "loading", refetch: false }, effects: [{ type: "fetch" }] };
      return {
        state: { status: "failed", refetch: false },
        effects: [{ type: "message", text: fileFailedText }],
      };
    case "externalUpdate":
      if (state.status === "loading")
        return { state: { status: "loading", refetch: true }, effects: [] };
      if (state.status === "file")
        return {
          state: { status: "loading", refetch: false },
          effects: [{ type: "fetch" }],
        };
      return { state, effects: [] };
    case "leaveScreen":
    case "historyBack":
      return { state: initialFileView, effects: discard };
    case "delete":
      return { state: initialFileView, effects: discard };
    case "time":
    case "resize":
    case "hidden":
      return { state, effects: [] };
  }
}
