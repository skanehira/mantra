import {
  compareClosedCards,
  compareInboxRows,
  compareUrgentCards,
} from "../../../../shared/inbox/order";
import { normalizeBoardColumns } from "../../../../shared/settings/board-columns";
import type {
  CardSign,
  ColumnName,
  InboxCard,
  InboxResponse,
  TreeConversationSign,
} from "../../../../shared/inbox/schema";
import type {
  InboxConversation,
  InboxDependencies,
  InboxProject,
  InboxSnapshot,
} from "../domain/ports";
import { conversationCreatedAt } from "../domain/conversation";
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

function listedConversations(
  project: InboxProject,
  cards: readonly PlacedCard[],
  include: (entry: PlacedCard) => boolean,
): InboxConversation[] {
  const listed = new Set(cards.filter(include).map(({ conversationId }) => conversationId));
  return project.conversations.filter(
    (c) => c.kind === "chat" && c.closedAt === null && listed.has(c.id),
  );
}

export function treeConversationSign(column: ColumnName, sign: CardSign): TreeConversationSign {
  return column === "merge" && sign === "waiting" ? "merge_approval" : sign;
}

export function treeConversations(
  project: InboxProject,
  cards: readonly PlacedCard[],
): InboxConversation[] {
  return listedConversations(
    project,
    cards,
    ({ card, column }) =>
      card.section !== null || treeConversationSign(column, card.sign) === "merge_approval",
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
  const finished = placed.filter(
    (entry): entry is typeof entry & { conversationId: string } =>
      entry.column === "done" && entry.card.sign === "done" && entry.conversationId !== null,
  );
  const completionTime = (card: InboxCard): number | null =>
    card.closedAt ?? card.designCompletedAt ?? card.doneAt;
  const requests = finished.flatMap(({ card, conversationId }) => {
    const completedAt = completionTime(card);
    return completedAt === null ? [] : [{ conversationId, completedAt }];
  });
  const durations = deps.taskDurations?.(requests);
  for (const { card, conversationId } of finished) {
    const completedAt = completionTime(card);
    if (completedAt === null) continue;
    const fromTasks = durations?.get(conversationId) ?? null;
    if (fromTasks !== null) {
      card.workDurationMs = fromTasks;
      continue;
    }
    const createdAt = conversationCreatedAt(conversationId);
    card.workDurationMs = createdAt === null ? null : Math.max(0, completedAt - createdAt);
  }
  return {
    columns: normalizeBoardColumns(snapshot.columnOrder).map((name) => {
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
