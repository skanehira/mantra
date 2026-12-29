import { err, ok, type Result } from "neverthrow";
import {
  apiProviderKeyMissingMessage,
  isCloudApiProvider,
  type ResolvedAgent,
} from "../../../../shared/agent";
import type { Clock } from "../../conversation/domain/clock";
import type { AgentPort } from "../../conversation/domain/agent-port";
import type { ConversationRuntime } from "../../conversation/usecase/runtime";
import {
  deliveryAgentProvider,
  deliveryMessage,
  newConversationAgentGroup,
  type StoredTask,
} from "../../../../shared/schedule/task";
import { formatLocalDateTime } from "../../../../shared/schedule/timing";
type TargetConversation = {
  id: string;
  projectId: string;
  kind: string;
  title: string | null;
  closedAt: number | null;
};

type TargetProject = {
  id: string;
  name: string;
  path: string;
  removedAt: number | null;
};

export type DeliveryRepository = {
  conversation: (id: string | null) => TargetConversation | undefined;
  project: (id: string | null) => TargetProject | undefined;
  projectResolved: (id: string) => ResolvedAgent | null;
};

export const conversationClosedReason = "配達先の会話が閉じています";
export const conversationMissingReason = "配達先の会話が見つかりません";
export const projectRemovedReason = "配達先のプロジェクトの登録が解除されています";
export const conversationThreadReason = "配達先の会話はスレッドのため配達できません";

export type DeliveryTargetCheck =
  | { ok: true; kind: "conversation"; conversationId: string }
  | { ok: true; kind: "new"; projectId: string; projectPath: string }
  | { ok: false; reason: string };

export function checkDeliveryTarget(
  repo: DeliveryRepository,
  task: StoredTask,
): DeliveryTargetCheck {
  if (task.targetKind === "conversation") {
    const conversation = repo.conversation(task.targetConversationId);
    if (!conversation) return { ok: false, reason: conversationMissingReason };
    if (conversation.closedAt !== null) return { ok: false, reason: conversationClosedReason };
    if (conversation.kind !== "chat") return { ok: false, reason: conversationThreadReason };
    const project = repo.project(conversation.projectId);
    if (!project || project.removedAt !== null) return { ok: false, reason: projectRemovedReason };
    return { ok: true, kind: "conversation", conversationId: conversation.id };
  }
  if (task.targetKind === "new_once" && task.targetConversationId !== null) {
    const conversation = repo.conversation(task.targetConversationId);
    if (!conversation) return { ok: false, reason: conversationMissingReason };
    if (conversation.closedAt !== null) return { ok: false, reason: conversationClosedReason };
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
  runtime: ConversationRuntime;
  repo: DeliveryRepository;
  models: AgentPort["models"];
  clock: Clock;
  id: () => string;
  timeZone: string;
  log: (message: string, error?: unknown) => void;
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
    let sent: Awaited<ReturnType<ConversationRuntime["send"]>>;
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
  const group = newConversationAgentGroup(task, project);
  const title =
    task.targetKind === "new_once"
      ? task.title
      : `${task.title} · ${formatLocalDateTime(input.deliveredAt, deps.timeZone)}`;
  let started: Awaited<ReturnType<ConversationRuntime["start"]>>;
  try {
    started = await deps.runtime.start(
      {
        projectId: target.projectId,
        kind: "chat",
        cwd: target.projectPath,
        title,
        worktreeId: null,
        agent: group.agent,
        apiProvider: group.apiProvider,
        modelOverride: group.modelOverride,
      },
      {
        message: {
          text,
          images: [],
          origin: "schedule",
          deliveryContext: { schedule },
        },
        acceptance: (targetId) => ({
          events: [],
          before: () => input.commit(targetId, {}),
        }),
      },
    );
  } catch (error) {
    return err({
      reason:
        error instanceof Error && error.message ? error.message : "新しい会話を作れませんでした",
    });
  }
  if (started.isErr())
    return err({ reason: started.error.message || "新しい会話を作れませんでした" });
  return ok({
    conversationId: started.value.conversationId,
    conversationTitle: title,
    queued: false,
  });
}
