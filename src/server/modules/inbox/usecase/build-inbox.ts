import {
  compareClosedCards,
  compareInboxRows,
  compareUrgentCards,
} from "../../../../shared/inbox/order";
import {
  columnNames,
  type ColumnName,
  type InboxCard,
  type InboxResponse,
} from "../../../../shared/inbox/schema";
import type {
  InboxConversation,
  InboxDependencies,
  InboxProject,
  InboxSnapshot,
} from "../domain/ports";
import { projectRelations } from "../domain/project-relations";
import { evaluateConversation } from "./refresh-row";

export type PlacedCard = { column: ColumnName; card: InboxCard; conversationId: string | null };

const CLOSED_SHOWN = 10;

export function projectCards(project: InboxProject, deps: InboxDependencies): PlacedCard[] {
  const relations = projectRelations(project);
  return project.conversations
    .filter((c) => c.kind === "chat")
    .flatMap((conversation) => {
      const evaluated = evaluateConversation(relations, conversation, deps);
      if (evaluated.card === null || evaluated.cardPlacement === null) return [];
      return [
        {
          column: evaluated.cardPlacement.column,
          card: evaluated.card,
          conversationId: conversation.id,
        },
      ];
    });
}

export function sectionedConversations(
  project: InboxProject,
  cards: readonly PlacedCard[],
): InboxConversation[] {
  const sectioned = new Set(
    cards.filter(({ card }) => card.section !== null).map(({ conversationId }) => conversationId),
  );
  return project.conversations.filter(
    (c) => c.kind === "chat" && c.closedAt === null && sectioned.has(c.id),
  );
}

export async function buildInbox(
  snapshot: InboxSnapshot,
  deps: InboxDependencies,
  options: { projectId?: string; allClosed: boolean },
): Promise<InboxResponse> {
  const placed = snapshot.projects
    .filter((p) => options.projectId === undefined || p.id === options.projectId)
    .flatMap((p) => projectCards(p, deps));
  const implementing = placed.filter(
    (entry): entry is typeof entry & { conversationId: string } =>
      entry.column === "implement" && entry.conversationId !== null,
  );
  const progress = deps.progress?.(implementing.map(({ conversationId }) => conversationId));
  for (const { card, conversationId } of implementing) {
    const read = progress?.get(conversationId);
    if (!read) continue;
    card.progress = read.progress;
    card.tree = { task: read.task, startedAt: read.startedAt };
  }
  return {
    columns: columnNames.map((name) => {
      const cards = placed
        .filter(({ column }) => column === name)
        .map(({ card }) => card)
        .sort(
          name === "urgent"
            ? compareUrgentCards
            : name === "done"
              ? compareClosedCards
              : compareInboxRows,
        );
      return {
        name,
        total: cards.length,
        cards:
          name === "done" && !options.allClosed
            ? cards.slice(0, deps.closedShown ?? CLOSED_SHOWN)
            : cards,
      };
    }),
  };
}
