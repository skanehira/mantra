import { err, ok, type Result } from "neverthrow";
import type { ListedThread, ProjectConversations } from "../../../../shared/lifecycle";
import {
  resolvedConversationStage,
  type ConversationRecord,
  type LifecycleError,
  type LifecycleRepository,
} from "../domain/lifecycle";

export function listConversations(
  id: string,
  repository: LifecycleRepository,
): Result<ProjectConversations, LifecycleError> {
  const data = repository.project(id);
  if (!data)
    return err({
      code: "not_found",
      message: "プロジェクトが見つかりません。読み直してください。",
    });
  const rows = new Map(data.conversations.map((row) => [row.id, row]));
  const threads = new Map<string, ListedThread[]>();
  for (const thread of data.conversations) {
    if (thread.kind !== "thread" || thread.parentId === null) continue;
    const parent = rows.get(thread.parentId);
    if (parent) addThread(threads, parent.id, thread);
  }
  return ok({
    conversations: data.conversations
      .filter((row) => row.kind === "chat")
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.id.localeCompare(a.id))
      .map((row) => ({
        id: row.id,
        title: row.title,
        runState: row.runState,
        stage: resolvedConversationStage(row),
        lastActivityAt: row.lastActivityAt,
        threads: threads.get(row.id) ?? [],
      })),
  });
}

function addThread(groups: Map<string, ListedThread[]>, id: string, thread: ConversationRecord) {
  const listed: ListedThread = {
    id: thread.id,
    title: thread.title,
    runState: thread.runState,
    closedAt: thread.closedAt,
    lastActivityAt: thread.lastActivityAt,
  };
  const group = groups.get(id);
  if (group) group.push(listed);
  else groups.set(id, [listed]);
}
