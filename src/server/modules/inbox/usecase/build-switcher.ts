import type { InboxCard, SwitcherResponse } from "../../../../shared/inbox/schema";
import type { InboxDependencies, SwitcherSources } from "../domain/ports";
import {
  projectCards,
  treeConversationSign,
  treeConversations,
  type PlacedCard,
} from "./build-inbox";

type Counts = SwitcherResponse["projects"][number]["counts"];
const counted = ["decision", "instruction", "working"] as const;

function countSigns(cards: readonly InboxCard[]): Counts {
  return Object.fromEntries(
    counted.map((sign) => [sign, cards.filter((card) => card.sign === sign).length]),
  ) as Counts;
}

function cardFields(placed: PlacedCard | undefined) {
  return {
    sign: placed ? treeConversationSign(placed.column, placed.card.sign) : "waiting",
    unread: placed?.card.unread ?? false,
    status: placed?.card.status ?? "",
    lastActivityAt: placed?.card.lastActivityAt ?? 0,
  } as const;
}

export function buildSwitcher(sources: SwitcherSources, deps: InboxDependencies): SwitcherResponse {
  const { snapshot } = sources;
  const owner = new Map(
    sources.workspaces.flatMap((space) => space.projectIds.map((id) => [id, space.id] as const)),
  );
  const boards = snapshot.projects.map((project) => {
    const placed = projectCards(project, deps);
    const cards = placed.map(({ card }) => card);
    const byKey = new Map(placed.map((entry) => [entry.card.key, entry]));
    const conversations = treeConversations(project, placed).map((c) => {
      const detail = sources.conversations.get(c.id);
      return {
        id: c.id,
        projectId: project.id,
        title: c.title ?? "",
        ...cardFields(byKey.get(`conversation:${c.id}`)),
        worktreeName: detail?.worktreeName ?? null,
        agent: detail?.agent ?? "claude",
        scheduleTaskCount: c.closedAt !== null ? 0 : (c.scheduleTaskCount ?? 0),
      };
    });
    return { project, counts: countSigns(cards), conversations };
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
    projects: boards.map(({ project, counts, conversations }) => ({
      id: project.id,
      name: project.name,
      workspaceId: owner.get(project.id) ?? "",
      colorIndex: project.colorIndex ?? 0,
      counts,
      conversationCount: conversations.length,
    })),
    conversations: boards.flatMap(({ conversations }) => conversations),
  };
}
