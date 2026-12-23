import { allWorkspacesId, allWorkspacesName } from "../../../shared/api/workspaces";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import type { SplitDirection } from "../../buffer/window-layout";
import { matchedPositions, searchResumeCandidates } from "../conversation/resume-search";
import type { RecentEntry } from "./recent";

type Response = SwitcherResponse;
type Counts = Response["workspaces"][number]["counts"];
type Owned = {
  projectId: string;
  projectName: string;
  projectIndex: number;
  workspaceName: string;
};
type Base = { key: string; id: string; title: string; workspaceId: string };
export type WorkspaceCandidate = Base & {
  kind: "workspace";
  counts: Counts;
  projectNames: string[];
};
export type ProjectCandidate = Base & {
  kind: "project";
  projectIndex: number;
  workspaceName: string;
} & Pick<Response["projects"][number], "counts" | "conversationCount">;
export type ConversationCandidate = Base &
  Owned & { kind: "conversation" } & Omit<
    Response["conversations"][number],
    "id" | "projectId" | "title"
  >;
export type Candidate = WorkspaceCandidate | ProjectCandidate | ConversationCandidate;
export type CandidateKind = Candidate["kind"];
export const kindFilters = ["all", "workspace", "project", "conversation"] as const;
export type KindFilter = (typeof kindFilters)[number];

export function buildCandidates(response: Response): Candidate[] {
  const spaces = new Map(response.workspaces.map((space) => [space.id, space]));
  const projects = new Map(
    response.projects.map((project, index) => [project.id, { project, index }]),
  );
  const sum = (key: keyof Counts) =>
    response.workspaces.reduce((total, space) => total + space.counts[key], 0);
  const owned = (projectId: string): Owned & { workspaceId: string } => {
    const entry = projects.get(projectId);
    const workspaceId = entry?.project.workspaceId ?? "";
    return {
      projectId,
      projectName: entry?.project.name ?? "",
      projectIndex: entry?.index ?? 0,
      workspaceId,
      workspaceName: spaces.get(workspaceId)?.name ?? "",
    };
  };
  return [
    ...response.workspaces.map((space): WorkspaceCandidate => ({
      key: `workspace:${space.id}`,
      kind: "workspace",
      id: space.id,
      title: space.name,
      workspaceId: space.id,
      counts: space.counts,
      projectNames: space.projectIds.flatMap((id) => projects.get(id)?.project.name ?? []),
    })),
    {
      key: `workspace:${allWorkspacesId}`,
      kind: "workspace",
      id: allWorkspacesId,
      title: allWorkspacesName,
      workspaceId: allWorkspacesId,
      counts: {
        decision: sum("decision"),
        instruction: sum("instruction"),
        working: sum("working"),
      },
      projectNames: response.projects.map(({ name }) => name),
    },
    ...response.projects.map(({ id, name, workspaceId, ...rest }, index): ProjectCandidate => ({
      key: `project:${id}`,
      kind: "project",
      id,
      title: name,
      workspaceId,
      workspaceName: spaces.get(workspaceId)?.name ?? "",
      projectIndex: index,
      ...rest,
    })),
    ...response.conversations.map(({ id, projectId, title, ...rest }): ConversationCandidate => ({
      key: `conversation:${id}`,
      kind: "conversation",
      id,
      title: title || "(題名なし)",
      ...owned(projectId),
      ...rest,
    })),
  ];
}

const rank = (candidate: Candidate) =>
  candidate.kind === "conversation"
    ? 0
    : candidate.kind === "project"
      ? 1
      : candidate.id === allWorkspacesId
        ? 3
        : 2;

export function orderCandidates(
  candidates: readonly Candidate[],
  recent: readonly RecentEntry[],
  current: ReadonlySet<string>,
): Candidate[] {
  const opened = new Map(recent.map(({ kind, id, at }) => [`${kind}:${id}`, at]));
  const ordered = candidates
    .map((candidate, index) => ({ candidate, index, at: opened.get(candidate.key) }))
    .sort((a, b) => {
      if (a.at !== undefined || b.at !== undefined)
        return a.at === undefined ? 1 : b.at === undefined ? -1 : b.at - a.at;
      const byKind = rank(a.candidate) - rank(b.candidate);
      if (byKind || rank(a.candidate) !== 0) return byKind || a.index - b.index;
      const left = a.candidate as ConversationCandidate;
      const right = b.candidate as ConversationCandidate;
      return (
        right.lastActivityAt - left.lastActivityAt ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
      );
    })
    .map(({ candidate }) => candidate);
  return [
    ...ordered.filter(({ key }) => !current.has(key)),
    ...ordered.filter(({ key }) => current.has(key)),
  ];
}

export function mergeOrder(
  previous: readonly string[],
  candidates: readonly Candidate[],
  recent: readonly RecentEntry[],
  current: ReadonlySet<string>,
): Candidate[] {
  const byKey = new Map(candidates.map((candidate) => [candidate.key, candidate]));
  const kept = previous.flatMap((key) => byKey.get(key) ?? []);
  const known = new Set(previous);
  const added = orderCandidates(candidates, recent, current).filter(({ key }) => !known.has(key));
  return [
    ...kept.filter(({ key }) => !current.has(key)),
    ...added,
    ...kept.filter(({ key }) => current.has(key)),
  ];
}

export function visibleCandidates(
  ordered: readonly Candidate[],
  query: string,
  kind: KindFilter,
): { candidate: Candidate; marks: number[] }[] {
  const shown = ordered.filter((candidate) => kind === "all" || candidate.kind === kind);
  return searchResumeCandidates(shown, query).map((candidate) => ({
    candidate,
    marks: matchedPositions(candidate.title, query) ?? [],
  }));
}

export type OpenPlan =
  | { kind: "stay" }
  | { kind: "select"; workspaceId: string }
  | { kind: "navigate"; url: string }
  | { kind: "switch"; workspaceId: string; url: string }
  | { kind: "focus"; splitId: string }
  | { kind: "split"; direction: SplitDirection; url: string }
  | { kind: "switch-split"; direction: SplitDirection; workspaceId: string; url: string };

export function candidateUrl(candidate: Exclude<Candidate, WorkspaceCandidate>): string {
  const base = { project: "/projects/", conversation: "/conversations/" };
  return base[candidate.kind] + encodeURIComponent(candidate.id);
}

export function planOpen(
  candidate: Candidate,
  shown: string,
  current: boolean,
  ownerSplitId?: string,
  focusedSplitId?: string,
): OpenPlan {
  if (candidate.kind === "workspace")
    return candidate.id === shown
      ? { kind: "stay" }
      : { kind: "select", workspaceId: candidate.id };
  if (current)
    return ownerSplitId !== undefined &&
      focusedSplitId !== undefined &&
      ownerSplitId !== focusedSplitId
      ? { kind: "focus", splitId: ownerSplitId }
      : { kind: "stay" };
  const url = candidateUrl(candidate);
  return shown === allWorkspacesId || candidate.workspaceId === shown
    ? { kind: "navigate", url }
    : { kind: "switch", workspaceId: candidate.workspaceId, url };
}

export function planSplitOpen(
  candidate: Candidate,
  direction: SplitDirection,
  shown: string,
  current: boolean,
  ownerSplitId?: string,
  focusedSplitId?: string,
): OpenPlan | null {
  if (candidate.kind !== "conversation") return null;
  if (current)
    return ownerSplitId !== undefined &&
      focusedSplitId !== undefined &&
      ownerSplitId !== focusedSplitId
      ? { kind: "focus", splitId: ownerSplitId }
      : { kind: "stay" };
  const url = candidateUrl(candidate);
  return shown === allWorkspacesId || candidate.workspaceId === shown
    ? { kind: "split", direction, url }
    : { kind: "switch-split", direction, workspaceId: candidate.workspaceId, url };
}
