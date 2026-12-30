import { err, ok, type Result } from "neverthrow";
import {
  apiProviderKeyMissingMessage,
  isCloudApiProvider,
  type ResolvedAgent,
} from "../../../../shared/agent";
import type { Clock } from "../../../../shared/clock";
import type { AgentPort } from "../../../../shared/agent-port";
import type { DeliveryError } from "../../../../shared/conversation/operation";
import type { SendResult } from "../../../../shared/conversation/store";
import type { ScheduleConversationPort } from "../domain/conversation-port";
import {
  deliveryAgentProvider,
  deliveryMessage,
  newConversationAgentGroup,
  type StoredTask,
} from "../../../../shared/schedule/task";
import { formatLocalDateTime } from "../../../../shared/schedule/timing-format";
import {
  launchScheduleConversation,
  prepareScheduleWorktree,
  type ScheduleWorktreeDependencies,
  type ScheduleWorktreeRepository,
} from "./deliver-worktree";
type TargetConversation = {
  id: string;
  projectId: string;
  kind: string;
  title: string | null;
  closedAt: number | null;
  ended: boolean;
};

export type TargetProject = {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
  removedAt: number | null;
};

export type DeliveryRepository = {
  conversation: (id: string | null) => TargetConversation | undefined;
  project: (id: string | null) => TargetProject | undefined;
  projectResolved: (id: string) => ResolvedAgent | null;
  get: (id: string) => StoredTask | null;
};

export const conversationClosedReason = "配達先の会話が終了しています";
export const conversationMissingReason = "配達先の会話が見つかりません";
export const projectRemovedReason = "配達先のプロジェクトの登録が解除されています";
export const conversationThreadReason = "配達先の会話はスレッドのため配達できません";
export const conversationSendMissingReason = "会話が見つかりません。";
export const conversationChangedReason = "会話の状態が変わりました。もう一度操作してください。";

export type DeliveryTargetCheck =
  | { ok: true; kind: "conversation"; conversationId: string }
  | { ok: true; kind: "new"; projectId: string; projectPath: string }
  | { ok: false; reason: string };

export function checkDeliveryTarget(
  repo: DeliveryRepository,
  task: StoredTask,
): DeliveryTargetCheck {
  if (task.targetKind === "new_once" && task.targetConversationId !== null) {
    const conversation = repo.conversation(task.targetConversationId);
    if (!conversation) return { ok: false, reason: conversationMissingReason };
    if (conversation.ended) return { ok: false, reason: conversationClosedReason };
    if (conversation.kind !== "chat") return { ok: false, reason: conversationThreadReason };
    const project = repo.project(conversation.projectId);
    if (!project || project.removedAt !== null) return { ok: false, reason: projectRemovedReason };
    return { ok: true, kind: "conversation", conversationId: conversation.id };
  }
  const project = repo.project(task.targetProjectId);
  if (!project || project.removedAt !== null) return { ok: false, reason: projectRemovedReason };
  return { ok: true, kind: "new", projectId: project.id, projectPath: project.path };
}

export type DeliverDependencies = {
  runtime: ScheduleConversationPort;
  repo: DeliveryRepository & ScheduleWorktreeRepository;
  models: AgentPort["models"];
  clock: Clock;
  id: () => string;
  timeZone: string;
  log: (message: string, error?: unknown) => void;
  worktree: ScheduleWorktreeDependencies;
};

export type DeliverSuccess = {
  conversationId: string;
  conversationTitle: string;
  queued: boolean;
};

export type DeliverFailure = { reason: string };

type Commit = (conversationId: string, receipt: { seq?: number; queuedId?: string }) => void;

export async function deliverTaskInstruction(
  deps: DeliverDependencies,
  input: {
    task: StoredTask;
    occurrenceAt: number;
    deliveredAt: number;
    commit: Commit;
  },
): Promise<Result<DeliverSuccess, DeliverFailure>> {
  const { task } = input;
  const target = checkDeliveryTarget(deps.repo, task);
  if (!target.ok) return err({ reason: target.reason });
  const text = deliveryMessage(task.title, task.id, task.prompt);
  const schedule = {
    task_id: task.id,
    title: task.title,
    occurrence_at: input.occurrenceAt,
  };
  if (target.kind === "conversation") {
    const conversation = deps.repo.conversation(target.conversationId);
    let sent: Result<SendResult, DeliveryError>;
    try {
      sent = await deps.runtime.send(target.conversationId, {
        text,
        images: [],
        origin: "schedule",
        deliveryContext: { schedule },
        acceptedHook: (receipt) => input.commit(target.conversationId, receipt),
      });
    } catch (error) {
      return err({
        reason: error instanceof Error && error.message ? error.message : "配達できませんでした",
      });
    }
    if (sent.isErr()) return err({ reason: sent.error.message || "配達できませんでした" });
    return ok({
      conversationId: target.conversationId,
      conversationTitle: conversation?.title ?? "",
      queued: sent.value.result === "queued",
    });
  }
  const project = deps.repo.projectResolved(target.projectId);
  if (!project) return err({ reason: projectRemovedReason });
  const effective = deliveryAgentProvider(task, project);
  if (effective.agent === "claude" && isCloudApiProvider(effective.apiProvider)) {
    const provider = effective.apiProvider;
    const availability = await deps.models("claude");
    const available =
      availability.isOk() &&
      availability.value.apiProviders.find((entry) => entry.id === provider)?.available === true;
    if (!available) return err({ reason: apiProviderKeyMissingMessage[provider] });
  }
  const targetProject = deps.repo.project(target.projectId);
  if (!targetProject || targetProject.removedAt !== null)
    return err({ reason: projectRemovedReason });
  const group = newConversationAgentGroup(task, project);
  const title =
    task.targetKind === "new_once"
      ? task.title
      : `${task.title} · ${formatLocalDateTime(input.deliveredAt, deps.timeZone)}`;
  const prepared = await prepareScheduleWorktree(deps.worktree, deps.repo, task.id, targetProject);
  if (!prepared.ok) return err({ reason: prepared.reason });
  const launched = await launchScheduleConversation(deps.worktree, {
    runtime: deps.runtime,
    repo: deps.repo,
    taskId: task.id,
    project: targetProject,
    prepared: prepared.prepared,
    notice: prepared.notice,
    title,
    message: {
      text,
      images: [],
      origin: "schedule",
      deliveryContext: { schedule },
    },
    agent: group.agent,
    apiProvider: group.apiProvider,
    modelOverride: group.modelOverride,
    deliveredAt: input.deliveredAt,
    verify: () => {
      const current = deps.repo.get(task.id);
      if (
        !current ||
        current.revision !== task.revision ||
        current.status !== task.status ||
        current.nextRunAt !== task.nextRunAt ||
        current.targetProjectId !== task.targetProjectId ||
        current.targetKind !== task.targetKind ||
        current.targetConversationId !== task.targetConversationId
      )
        return "タスクの状態が変わりました。もう一度お試しください。";
      const currentProject = deps.repo.project(targetProject.id);
      if (
        !currentProject ||
        currentProject.removedAt !== null ||
        currentProject.path !== targetProject.path
      )
        return projectRemovedReason;
      const reservation = deps.repo.reservation(task.id);
      const wt = deps.repo.worktree(prepared.prepared.worktreeId);
      if (
        !reservation ||
        reservation.worktreeId !== prepared.prepared.worktreeId ||
        reservation.projectId !== targetProject.id ||
        reservation.creation.directory !== prepared.prepared.creation.directory ||
        reservation.creation.startCommit !== prepared.prepared.creation.startCommit ||
        reservation.creation.lockReason !== prepared.prepared.creation.lockReason ||
        !wt ||
        wt.removedAt !== null ||
        wt.projectId !== targetProject.id ||
        wt.path !== prepared.prepared.path ||
        wt.branch !== prepared.prepared.branch
      )
        return "予約した worktree がありません。作業場所を確認してください。";
      return null;
    },
    commit: (conversationId) => input.commit(conversationId, {}),
  });
  if (launched.isErr()) return err({ reason: launched.error.reason });
  return ok({
    conversationId: launched.value.conversationId,
    conversationTitle: launched.value.conversationTitle,
    queued: false,
  });
}
