import type { InboxRow } from "../../../../shared/inbox/schema";

type Section = InboxRow["section"];
export type NotificationTarget = Pick<InboxRow, "kind" | "id">;
export const closeWithdrawalKeyPrefix = "conversation-close-withdraw:";
export type NotificationWithdrawal = {
  kind: "notifications" | "conversations";
  ids: string[];
  includeDismissed?: true;
};

export function isWaiting(section: Section | undefined): boolean {
  return section === "decision" || section === "instruction";
}

export function startsNotification(
  previous: Section | undefined,
  row: Pick<InboxRow, "section" | "reason" | "kind" | "unread">,
  alreadyObserved = false,
  options: { isPrStage?: boolean; prWaitingToInstruction?: boolean } = {},
): boolean {
  if (alreadyObserved) return false;
  if (options.prWaitingToInstruction)
    return row.kind === "conversation" && row.reason !== "thread" && isWaiting(row.section);
  return (
    row.reason !== "stopped_by_user" &&
    row.reason !== "thread" &&
    (row.kind !== "conversation" || row.unread || options.isPrStage === true) &&
    isWaiting(row.section) &&
    (!isWaiting(previous) || (previous === "instruction" && row.section === "decision"))
  );
}

export type NotificationRecord = {
  id: string;
  targetKind: NotificationTarget["kind"];
  targetId: string;
  reason: InboxRow["reason"];
  title: string;
  body: string;
  createdAt: number;
  dismissedAt: number | null;
};

export type NotificationRow = {
  id: string;
  targetKind: NotificationTarget["kind"];
  targetId: string;
  reason: string;
  title: string;
  body: string;
  createdAt: number;
  conversationKind: string | null;
  parentId: string | null;
  workspaceId: string;
  workspaceName: string;
};

export type NotificationSubject =
  | { kind: "issue"; number: number; issueTitle: string; projectName: string }
  | { kind: "conversation" | "thread"; title: string | null; projectName: string };

export type AlertRecord = Omit<NotificationRecord, "reason" | "dismissedAt"> & {
  reason: "alert_error" | "alert_info";
  dismissedAt: null;
};

export interface NotificationRepository {
  transaction<T>(work: () => T): T;
  insertOnce(record: NotificationRecord, since: number | null): number | null;
  undismissed(projectId?: string): NotificationTarget[];
  markers(projectId: string): Record<string, string>;
  saveMarkers(projectId: string, markers: Record<string, string>): void;
  dismiss(target: NotificationTarget, at: number, except?: string): string[];
  dismissConversationFamily(id: string, at: number): string[];
  dismissProject(id: string, at: number): string[];
  withdrawalGroups(target: NotificationWithdrawal): ReadonlyMap<string, string[]>;
  dismissIds(ids: string[], at: number): string[];
  list(limit: number, ids?: readonly string[], workspaceId?: string): NotificationRow[];
  insertAlert(record: AlertRecord, since: number): boolean;
  subject(target: NotificationTarget): NotificationSubject | undefined;
}
