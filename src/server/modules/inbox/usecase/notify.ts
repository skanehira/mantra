import type { InboxRow } from "../../../../shared/inbox/schema";
import type { InboxDependencies, InboxProject } from "../domain/ports";
import { projectRelations } from "../domain/project-relations";
import {
  mergeApprovalBasis,
  mergeApprovalMarkerKey,
  notificationBasis,
} from "../domain/notification-basis";
import {
  isWaiting,
  mergeApprovalNotificationBody,
  startsMergeApprovalNotification,
  startsNotification,
  type NotificationRecord,
  type NotificationRepository,
  type NotificationRow,
  type NotificationSubject,
  type NotificationTarget,
  type NotificationWithdrawal,
} from "../domain/notification";
import type { NotificationPush, ShowNotification } from "../domain/push-port";
import {
  notificationKind,
  notificationLevel,
  type NotificationItem,
} from "../../../../shared/inbox/notification";
import { refreshRow } from "./refresh-row";
import { decideConversationStage } from "../../../../shared/activity/stage";

type Section = InboxRow["section"];

export function createNotifications(deps: {
  inbox: InboxDependencies;
  repository: NotificationRepository;
  shown(): ReadonlySet<string>;
  publish(item: NotificationItem, push?: ShowNotification): void;
  dismissed(ids: string[]): void;
  notificationPush?: NotificationPush;
  now(): number;
  id(): string;
}) {
  const placements = new Map<string, Map<string, Section>>();
  const lastReasons = new Map<string, Map<string, InboxRow["reason"]>>();

  function* rows(project: InboxProject) {
    const relations = projectRelations(project);
    const conversations = new Map(project.conversations.map((c) => [c.id, c]));
    for (const conversation of project.conversations) {
      const row = refreshRow(relations, conversation, deps.inbox);
      const thread = conversation.kind === "thread";
      const parentId = thread ? conversation.parentConversationId : null;
      if (thread && (parentId === null || conversations.get(parentId)?.closedAt !== null)) continue;
      const stage = decideConversationStage({
        conversation: {
          kind: conversation.kind,
          stage: conversation.stage,
          stageChangedAt: conversation.stageChangedAt,
          closedAt: conversation.closedAt,
          stageManual: conversation.stageManual,
        },
        pullRequests: conversation.pullRequests,
      }).stage;
      yield {
        row,
        conversation,
        thread,
        parentId,
        stage,
        isPrStage: stage === "pr" || stage === "merged",
      };
    }
  }

  function keepsNotification(
    targetKey: string,
    mergeKey: string,
    current: "waiting" | "merge_approval",
    saved: Record<string, string>,
    undismissedTargets: ReadonlySet<string>,
  ): boolean {
    if (!undismissedTargets.has(targetKey)) return true;
    if (saved[targetKey] !== undefined) return current === "waiting";
    if (saved[mergeKey] !== undefined) return current === "merge_approval";
    return current === "waiting";
  }

  function refresh(projectId?: string): void {
    const snapshot = deps.inbox.repository.load(projectId);
    if (snapshot.isErr()) return;
    const { projects } = snapshot.value;
    const seen = deps.shown();
    const now = deps.now();
    const candidates: {
      record: NotificationRecord;
      since: number | null;
      tag: string;
      url: string;
    }[] = [];
    const updated = new Map<string, Map<string, Section>>();
    const updatedReasons = new Map<string, Map<string, InboxRow["reason"]>>();
    const waiting = new Set<string>();
    const markers = new Map<string, Record<string, string>>();
    const undismissed = deps.repository.undismissed(projectId);
    const undismissedTargets = new Set(undismissed.map(({ id }) => "conversation:" + id));

    for (const project of projects) {
      const previous = placements.get(project.id);
      const previousReasons = lastReasons.get(project.id);
      const saved = deps.repository.markers(project.id);
      const next = new Map<string, Section>();
      const nextReasons = new Map<string, InboxRow["reason"]>();
      const nextMarkers: Record<string, string> = {};
      updated.set(project.id, next);
      updatedReasons.set(project.id, nextReasons);
      for (const { row, conversation, thread, parentId, isPrStage, stage } of rows(project)) {
        if (row !== null) {
          nextReasons.set(row.key, row.reason);
          if (isWaiting(row.section)) {
            const basis = notificationBasis(row, conversation);
            next.set(row.key, row.section);
            const viewed =
              seen.has(row.key) || (parentId !== null && seen.has("conversation:" + parentId));
            if (basis) nextMarkers[row.key] = basis.marker;

            const last = previous?.get(row.key);
            const lastMarker = saved[row.key];
            if (
              basis &&
              startsNotification(last, row, last === undefined && lastMarker === basis.marker, {
                isPrStage,
                prWaitingToInstruction: previousReasons?.get(row.key) === "pr_waiting",
              })
            ) {
              const subject = conversation.title || "(題名なし)";
              const title = (thread ? "スレッド: " : "") + subject + " (" + project.name + ")";
              const encoded = encodeURIComponent(row.id);
              const url =
                parentId === null
                  ? "/conversations/" + encoded
                  : "/conversations/" + encodeURIComponent(parentId) + "?thread=" + encoded;
              candidates.push({
                record: {
                  id: deps.id(),
                  targetKind: "conversation",
                  targetId: row.id,
                  reason: row.reason,
                  title,
                  body: row.notice,
                  createdAt: now,
                  dismissedAt: viewed ? now : null,
                },
                since: last === undefined && lastMarker === undefined ? basis.at : null,
                tag: row.key,
                url,
              });
            }
            if (
              !viewed &&
              keepsNotification(
                row.key,
                mergeApprovalMarkerKey(conversation.id),
                "waiting",
                saved,
                undismissedTargets,
              )
            )
              waiting.add(row.key);
          }
        }
        if (thread) continue;
        const targetKey = "conversation:" + conversation.id;
        const mergeBasis = mergeApprovalBasis(conversation);
        const savedMergeMarker = saved[mergeBasis.key];
        const markerUnchanged =
          savedMergeMarker !== undefined && savedMergeMarker === mergeBasis.marker;
        if (stage === "merge_approval" && markerUnchanged)
          nextMarkers[mergeBasis.key] = savedMergeMarker;
        if (
          !startsMergeApprovalNotification({
            closed: conversation.closedAt !== null,
            stageManual: conversation.stageManual,
            stage,
            hasMerge: conversation.merge != null,
            hasPrMerge: conversation.prMerge != null,
            hasSection: row !== null,
            stoppedByUser:
              conversation.runState === "stopped" && conversation.stopReason === "user",
          })
        )
          continue;
        const viewed = seen.has(targetKey);
        if (!markerUnchanged) {
          nextMarkers[mergeBasis.key] = mergeBasis.marker;
          candidates.push({
            record: {
              id: deps.id(),
              targetKind: "conversation",
              targetId: conversation.id,
              reason: "merge_approval",
              title: (conversation.title || "(題名なし)") + " (" + project.name + ")",
              body: mergeApprovalNotificationBody,
              createdAt: now,
              dismissedAt: viewed ? now : null,
            },
            since: null,
            tag: targetKey,
            url: "/conversations/" + encodeURIComponent(conversation.id),
          });
        }
        if (
          !viewed &&
          keepsNotification(targetKey, mergeBasis.key, "merge_approval", saved, undismissedTargets)
        )
          waiting.add(targetKey);
      }
      if (
        Object.keys(saved).length !== Object.keys(nextMarkers).length ||
        Object.entries(nextMarkers).some(([key, value]) => saved[key] !== value)
      )
        markers.set(project.id, nextMarkers);
    }
    const dismissals = undismissed.filter(({ id }) => !waiting.has("conversation:" + id));

    const notices: ShowNotification[] = [];
    const dismissed: string[] = [];
    if (dismissals.length || candidates.length || markers.size)
      deps.repository.transaction(() => {
        for (const target of dismissals) dismissed.push(...deps.repository.dismiss(target, now));
        for (const { record, since, tag, url } of candidates) {
          const sequence = deps.repository.insertOnce(record, since);
          if (sequence === null) continue;
          dismissed.push(
            ...deps.repository.dismiss(
              { kind: record.targetKind, id: record.targetId },
              now,
              record.id,
            ),
          );
          if (record.dismissedAt === null)
            notices.push({
              type: "show",
              id: record.id,
              tag,
              sequence,
              title: record.title,
              body: record.body,
              url,
            });
        }
        for (const [id, entries] of markers) deps.repository.saveMarkers(id, entries);
      });

    if (projectId === undefined) placements.clear();
    else placements.delete(projectId);
    updated.forEach((value, id) => placements.set(id, value));
    if (projectId === undefined) lastReasons.clear();
    else lastReasons.delete(projectId);
    updatedReasons.forEach((value, id) => lastReasons.set(id, value));
    announceDismissed(dismissed);
    for (const push of notices) {
      const [row] = deps.repository.list(1, [push.id]);
      if (row) deps.publish(toItem(row), push);
    }
  }

  function announceDismissed(ids: string[]): string[] {
    if (ids.length > 0) deps.dismissed(ids);
    return ids;
  }

  function recordAlert(alert: {
    level: "info" | "error";
    message: string;
    conversation_id?: string;
  }): void {
    if (!alert.conversation_id) return;
    const target: NotificationTarget = { kind: "conversation", id: alert.conversation_id };
    const subject = deps.repository.subject(target);
    if (!subject) return;
    const now = deps.now();
    const record = {
      id: deps.id(),
      targetKind: target.kind,
      targetId: target.id,
      reason: alert.level === "error" ? ("alert_error" as const) : ("alert_info" as const),
      title: alertTitle(subject),
      body: truncate(alert.message),
      createdAt: now,
      dismissedAt: null,
    };
    if (!deps.repository.insertAlert(record, now - ALERT_REPEAT_MS)) return;
    const [row] = deps.repository.list(1, [record.id]);
    if (row) deps.publish(toItem(row));
  }

  const dismissConversationFamily = (id: string, at: number) =>
    announceDismissed(deps.repository.dismissConversationFamily(id, at));
  return {
    refresh,
    recordAlert,
    list: (limit: number, workspaceId?: string) =>
      deps.repository.list(limit, undefined, workspaceId).map(toItem),
    dismiss: (ids: string[]) => announceDismissed(deps.repository.dismissIds(ids, deps.now())),
    async withdraw(target: NotificationWithdrawal) {
      for (const [targetId, ids] of deps.repository.withdrawalGroups(target)) {
        await deps.notificationPush?.({ type: "dismiss", tag: "conversation:" + targetId, ids });
        announceDismissed(deps.repository.dismissIds(ids, deps.now()));
      }
    },
    async dismissDeleted(groups: { conversation_id: string; ids: string[] }[]) {
      const all: string[] = [];
      for (const group of groups) {
        if (group.ids.length === 0) continue;
        await deps.notificationPush?.({
          type: "dismiss",
          tag: "conversation:" + group.conversation_id,
          ids: group.ids,
        });
        all.push(...group.ids);
      }
      announceDismissed(all);
    },
    restoreProject(id: string) {
      const snapshot = deps.inbox.repository.load(id);
      if (snapshot.isErr() || !snapshot.value.projects[0])
        throw new Error("再登録したプロジェクトの通知状態を取得できませんでした。");
      const markers: Record<string, string> = {};
      for (const { row, conversation, thread, stage } of rows(snapshot.value.projects[0])) {
        if (row !== null && isWaiting(row.section)) {
          const basis = notificationBasis(row, conversation);
          if (basis) markers[row.key] = basis.marker;
        }
        if (!thread && stage === "merge_approval") {
          const basis = mergeApprovalBasis(conversation);
          markers[basis.key] = basis.marker;
        }
      }
      deps.repository.saveMarkers(id, markers);
    },
    seen() {
      const topics = deps.shown();
      if (topics.size === 0) return;
      const at = deps.now();
      deps.repository.transaction(() => {
        for (const topic of topics) {
          if (topic.startsWith("conversation:"))
            dismissConversationFamily(topic.slice("conversation:".length), at);
        }
      });
    },
    dismissProject: (id: string, at: number) =>
      announceDismissed(deps.repository.dismissProject(id, at)),
    dismissConversationFamily,
  };
}

const ALERT_REPEAT_MS = 10_000;
const ALERT_BODY_CHARS = 120;

function truncate(text: string): string {
  const chars = Array.from(text);
  return chars.length > ALERT_BODY_CHARS ? `${chars.slice(0, ALERT_BODY_CHARS).join("")}…` : text;
}

function alertTitle(subject: NotificationSubject): string {
  const title = `${subject.title || "(題名なし)"} (${subject.projectName})`;
  return subject.kind === "thread" ? "スレッド: " + title : title;
}

function urlOf(row: Pick<NotificationRow, "targetId" | "conversationKind" | "parentId">) {
  const id = encodeURIComponent(row.targetId);
  if (row.conversationKind === "thread" && row.parentId !== null)
    return "/conversations/" + encodeURIComponent(row.parentId) + "?thread=" + id;
  return "/conversations/" + id;
}

function toItem(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    kind: notificationKind(row.reason),
    level: notificationLevel(row.reason),
    title: row.title,
    body: row.body,
    url: urlOf(row),
    created_at: new Date(row.createdAt).toISOString(),
    workspace: { id: row.workspaceId, name: row.workspaceName },
  };
}
