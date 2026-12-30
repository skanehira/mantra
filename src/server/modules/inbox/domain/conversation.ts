import { isSubagentRecord } from "../../../../shared/activity/turn-origin";
import { decodeTime, type ULID } from "ulid";
import type { InboxConversation } from "./ports";
import type { ProjectRelations } from "./project-relations";
import type { ConversationFacts } from "./section";
export function closedConversation(
  conversation: Pick<InboxConversation, "ended" | "stageManual" | "merge" | "prMerge">,
): boolean {
  const merging =
    conversation.merge?.state === "merging" || conversation.prMerge?.state === "merging";
  return conversation.ended === true && !(merging && !conversation.stageManual);
}
export function conversationCreatedAt(id: string): number | null {
  try {
    return decodeTime(id as ULID);
  } catch {
    return null;
  }
}
export function conversationFacts(c: InboxConversation): ConversationFacts {
  const alive = c.backgroundWait?.tasks.some((task) => task.alive) ?? false;
  return {
    runState: c.runState,
    stopReason: c.stopReason,
    ended: c.ended === true,
    unansweredQuestions: c.questions.length,
    backgroundAlive: alive,
    backgroundTasks: c.backgroundTasks,
  };
}
function isSubagentEvent(e: InboxConversation["events"][number]): boolean {
  return (
    e.type === "background_tasks" || e.type === "background_command_ended" || isSubagentRecord(e)
  );
}
export function unreadConversation(c: InboxConversation): boolean {
  return c.events.some(
    (e) =>
      e.seq > c.lastReadSeq &&
      e.type !== "user_message" &&
      e.type !== "retracted" &&
      !isSubagentEvent(e),
  );
}
export function childThreads(
  c: InboxConversation | null,
  relations: ProjectRelations,
): InboxConversation[] {
  return c === null ? [] : (relations.threadsByParent.get(c.id) ?? []);
}
export function threadAnswerCount(
  c: InboxConversation | null,
  relations: ProjectRelations,
): number {
  return childThreads(c, relations).filter((t) => t.runState === "idle" && unreadConversation(t))
    .length;
}
export function lastActivity(c: InboxConversation, relations: ProjectRelations): number {
  return Math.max(
    c.lastActivityAt ?? 0,
    ...childThreads(c, relations).map((t) => t.lastActivityAt ?? 0),
  );
}
