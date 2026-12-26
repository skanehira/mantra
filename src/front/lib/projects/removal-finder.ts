import type { SwitcherResponse } from "../../../shared/inbox/schema";
import { matchedPositions, searchResumeCandidates } from "../conversation/resume-search";

export type RemovalFinderPhase = "closed" | "loading" | "shown" | "failed";
export type RemovalFinderState = { phase: RemovalFinderPhase; request: number | null };
export type RemovalFinderEvent =
  | { kind: "open" }
  | { kind: "request" | "response" | "failure"; id: number }
  | {
      kind:
        | "reopen"
        | "close"
        | "navigate"
        | "history"
        | "update"
        | "time"
        | "resize"
        | "hide"
        | "delete";
    };
export type RemovalFinderEffect =
  | "reset"
  | "load"
  | "abort"
  | "accept"
  | "showFailure"
  | "showUpdateFailure"
  | "reveal";

export const initialRemovalFinder: RemovalFinderState = { phase: "closed", request: null };

export function stepRemovalFinder(
  state: RemovalFinderState,
  event: RemovalFinderEvent,
): { state: RemovalFinderState; effects: RemovalFinderEffect[] } {
  const unchanged = { state, effects: [] };
  if (state.phase === "closed") {
    if (event.kind !== "open") return unchanged;
    return {
      state: { phase: "loading", request: null },
      effects: ["reset", "load"],
    };
  }
  switch (event.kind) {
    case "close":
    case "navigate":
    case "history":
      return { state: initialRemovalFinder, effects: ["abort"] };
    case "request":
      return {
        state: { phase: state.phase === "failed" ? "loading" : state.phase, request: event.id },
        effects: ["abort"],
      };
    case "response":
      if (state.phase === "failed" || state.request !== event.id) return unchanged;
      return { state: { phase: "shown", request: null }, effects: ["accept"] };
    case "failure":
      if (state.phase === "failed" || state.request !== event.id) return unchanged;
      return state.phase === "loading"
        ? { state: { phase: "failed", request: null }, effects: ["showFailure"] }
        : { state: { phase: "shown", request: null }, effects: ["showUpdateFailure"] };
    case "update":
      return {
        state: state.phase === "failed" ? { phase: "loading", request: null } : state,
        effects: ["load"],
      };
    case "resize":
      return { state, effects: ["reveal"] };
    default:
      return unchanged;
  }
}

export type RemovalCandidate = {
  key: string;
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  colorIndex: number;
  conversationCount: number;
};

export function buildRemovalCandidates(response: SwitcherResponse): RemovalCandidate[] {
  const names = new Map(response.workspaces.map((space) => [space.id, space.name]));
  return response.projects.map((project) => ({
    key: `project:${project.id}`,
    id: project.id,
    title: project.name,
    workspaceId: project.workspaceId,
    workspaceName: names.get(project.workspaceId) ?? "",
    colorIndex: project.colorIndex,
    conversationCount: project.conversationCount,
  }));
}

export function visibleRemovalCandidates(
  candidates: readonly RemovalCandidate[],
  query: string,
): { candidate: RemovalCandidate; marks: number[] }[] {
  return searchResumeCandidates([...candidates], query).map((candidate) => ({
    candidate,
    marks: matchedPositions(candidate.title, query) ?? [],
  }));
}

export type RemovalSelection = {
  query: string;
  marks: readonly string[];
  cursor: string | null;
  context: string | null;
};

export function initialRemovalSelection(context: string | null): RemovalSelection {
  return { query: "", marks: context ? [context] : [], cursor: null, context };
}

export function filterRemovalSelection(
  selection: RemovalSelection,
  query: string,
  visibleIds: readonly string[],
): RemovalSelection {
  return { ...selection, query, cursor: visibleIds[0] ?? null };
}

export function moveRemovalSelection(
  selection: RemovalSelection,
  visibleIds: readonly string[],
  step: 1 | -1,
): RemovalSelection {
  if (!visibleIds.length) return { ...selection, cursor: null };
  const at = selection.cursor === null ? -1 : visibleIds.indexOf(selection.cursor);
  const next =
    at < 0
      ? step > 0
        ? 0
        : visibleIds.length - 1
      : (at + step + visibleIds.length) % visibleIds.length;
  return { ...selection, cursor: visibleIds[next]! };
}

function toggled(marks: readonly string[], id: string): string[] {
  return marks.includes(id) ? marks.filter((mark) => mark !== id) : [...marks, id];
}

export function toggleRemovalSelection(
  selection: RemovalSelection,
  visibleIds: readonly string[],
): RemovalSelection {
  if (selection.cursor === null || !visibleIds.includes(selection.cursor)) return selection;
  return { ...selection, marks: toggled(selection.marks, selection.cursor) };
}

export function pickRemovalSelection(selection: RemovalSelection, id: string): RemovalSelection {
  return { ...selection, cursor: id, marks: toggled(selection.marks, id) };
}

export function acceptRemovalCandidates(
  selection: RemovalSelection,
  candidates: readonly RemovalCandidate[],
  visibleIds: readonly string[],
  first: boolean,
): RemovalSelection {
  const present = new Set(candidates.map((candidate) => candidate.id));
  const marks = selection.marks.filter((id) => present.has(id));
  let cursor = selection.cursor;
  if (cursor === null || !visibleIds.includes(cursor)) {
    cursor =
      first && selection.context !== null && visibleIds.includes(selection.context)
        ? selection.context
        : (visibleIds[0] ?? null);
  }
  return { ...selection, marks, cursor };
}

export function selectedRemovalIds(
  selection: RemovalSelection,
  candidates: readonly RemovalCandidate[],
): string[] {
  const marked = new Set(selection.marks);
  return candidates
    .filter((candidate) => marked.has(candidate.id))
    .map((candidate) => candidate.id);
}
