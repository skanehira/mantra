import { compareUrgentCards } from "../../../../shared/inbox/order";
import type { ProjectsResponse } from "../../../../shared/inbox/schema";
import type { InboxDependencies, InboxSnapshot } from "../domain/ports";
import {
  projectCards,
  treeConversationSign,
  treeConversations,
  type PlacedCard,
} from "./build-inbox";

const counted = ["decision", "instruction", "working"] as const;

export function buildTree(snapshot: InboxSnapshot, deps: InboxDependencies): ProjectsResponse {
  const boards = snapshot.projects.map((project) => ({
    project,
    cards: projectCards(project, deps),
  }));
  const signOf = (cards: ReadonlyMap<string, PlacedCard>, key: string) => {
    const entry = cards.get(key);
    return {
      sign: entry ? treeConversationSign(entry.column, entry.card.sign) : ("waiting" as const),
      unread: entry?.card.unread ?? false,
    };
  };
  const terminals = deps.terminals?.() ?? [];
  return {
    urgent: boards
      .flatMap(({ cards }) => cards.filter(({ column }) => column === "urgent"))
      .map(({ card }) => card)
      .sort(compareUrgentCards)
      .map((card) => ({
        key: card.key,
        id: card.id,
        project: card.project,
        title: card.title,
        lastActivityAt: card.lastActivityAt,
        sign: card.sign,
        unread: card.unread,
        scheduleTasks: card.closedAt !== null ? [] : (card.scheduleTasks ?? []),
        scheduleTaskCount: card.closedAt !== null ? 0 : (card.scheduleTaskCount ?? 0),
      })),
    projects: boards.map(({ project: p, cards }) => {
      const cardsByKey = new Map(cards.map((entry) => [entry.card.key, entry]));
      return {
        id: p.id,
        name: p.name,
        colorIndex: p.colorIndex ?? 0,
        counts: Object.fromEntries(
          counted.map((sign) => [sign, cards.filter(({ card }) => card.sign === sign).length]),
        ) as Record<(typeof counted)[number], number>,
        conversationTotal:
          cards.filter(
            ({ card, column }) => column === "done" || card.section !== null || column === "merge",
          ).length + p.closedChatCount,
        conversations: treeConversations(p, cards)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map((c) => ({
            id: c.id,
            title: c.title ?? "",
            ...signOf(cardsByKey, `conversation:${c.id}`),
            scheduleTasks: c.closedAt !== null ? [] : (c.scheduleTasks ?? []),
            scheduleTaskCount: c.closedAt !== null ? 0 : (c.scheduleTaskCount ?? 0),
          })),
        terminals: terminals
          .filter((terminal) => terminal.projectId === p.id)
          .map(({ id, worktreeId, name }) => ({ id, worktreeId, name })),
      };
    }),
    homeTerminals: terminals
      .filter((terminal) => terminal.projectId === null)
      .map(({ id, name }) => ({ id, name })),
  };
}
