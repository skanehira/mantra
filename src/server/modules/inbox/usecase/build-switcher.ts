import type { InboxCard, SwitcherResponse } from "../../../../shared/inbox/schema";
import type { InboxDependencies, SwitcherSources } from "../domain/ports";
import { projectCards } from "./build-inbox";

type Counts = SwitcherResponse["projects"][number]["counts"];
const counted = ["decision", "instruction", "working"] as const;

function countSigns(cards: readonly InboxCard[]): Counts {
  return Object.fromEntries(
    counted.map((sign) => [sign, cards.filter((card) => card.sign === sign).length]),
  ) as Counts;
}

function cardFields(card: InboxCard | undefined) {
  return {
    sign: card?.sign ?? "waiting",
    unread: card?.unread ?? false,
    status: card?.status ?? "",
    lastActivityAt: card?.lastActivityAt ?? 0,
  } as const;
}

export function buildSwitcher(sources: SwitcherSources, deps: InboxDependencies): SwitcherResponse {
  const { snapshot } = sources;
  const owner = new Map(
    sources.workspaces.flatMap((space) => space.projectIds.map((id) => [id, space.id] as const)),
  );
  const boards = snapshot.projects.map((project) => {
    const cards = projectCards(project, deps, snapshot.flowPaused).map(({ card }) => card);
    const byKey = new Map(cards.map((card) => [card.key, card]));
    const conversations = project.conversations
      .filter((c) => c.kind === "chat" && c.closedAt === null)
      .map((c) => {
        const detail = sources.conversations.get(c.id);
        return {
          id: c.id,
          projectId: project.id,
          title: c.title ?? "",
          ...cardFields(byKey.get(`conversation:${c.id}`)),
          worktreeName: detail?.worktreeName ?? null,
          provider: detail?.provider ?? "claude",
        };
      });
    const issues = project.issues
      .filter((i) => i.state !== "done" && i.state !== "withdrawn")
      .map((i) => ({
        id: i.id,
        projectId: project.id,
        number: i.number,
        title: i.title,
        state: i.state,
        ...cardFields(byKey.get(`issue:${i.id}`)),
        priority: i.priority,
      }));
    return { project, counts: countSigns(cards), conversations, issues };
  });
  const countsOf = new Map(boards.map(({ project, counts }) => [project.id, counts]));
  return {
    workspaces: sources.workspaces.map((space) => ({
      ...space,
      counts: Object.fromEntries(
        counted.map((sign) => [
          sign,
          space.projectIds.reduce((sum, id) => sum + (countsOf.get(id)?.[sign] ?? 0), 0),
        ]),
      ) as Counts,
    })),
    projects: boards.map(({ project, counts, conversations, issues }) => ({
      id: project.id,
      name: project.name,
      workspaceId: owner.get(project.id) ?? "",
      flowPaused: project.flowPaused || snapshot.flowPaused,
      counts,
      conversationCount: conversations.length,
      issueCount: issues.length,
    })),
    conversations: boards.flatMap(({ conversations }) => conversations),
    issues: boards.flatMap(({ issues }) => issues),
  };
}
