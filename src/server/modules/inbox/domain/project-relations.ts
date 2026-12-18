import type { InboxProject } from "./ports";

export function groupBy<T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (id === null) continue;
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

export function projectRelations(project: InboxProject) {
  return {
    project,
    threadsByParent: groupBy(project.conversations, (conversation) =>
      conversation.kind === "thread" ? conversation.parentConversationId : null,
    ),
  };
}

export type ProjectRelations = ReturnType<typeof projectRelations>;
