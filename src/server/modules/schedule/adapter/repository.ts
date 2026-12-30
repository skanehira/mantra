import type Database from "better-sqlite3";
import {
  resolveProjectAgent,
  type Agent,
  type ApiProvider,
  type ResolvedAgent,
} from "../../../../shared/agent";
import { defaultAgentRead } from "../../../../shared/settings/default-agent";
import {
  scheduleDeliveriesResponseSchema,
  type ScheduleProjectView,
  type ScheduleTaskView,
} from "../../../../shared/schedule/api";
import type { z } from "zod";
import {
  deliveryIntervalMs,
  sortTasksForList,
  type StoredTask,
  type TargetKind,
  type TaskStatus,
} from "../../../../shared/schedule/task";
import { publicTiming, storedTimingSchema } from "../../../../shared/schedule/timing-schema";
import { conversationEndedSql } from "../../../../shared/activity/stage-sql";

type TaskRow = {
  id: string;
  title: string;
  prompt: string;
  timing: string;
  target_kind: TargetKind;
  target_conversation_id: string | null;
  target_project_id: string | null;
  agent: Agent | null;
  api_provider: ApiProvider | null;
  model: string | null;
  status: TaskStatus;
  next_run_at: number | null;
  revision: number;
  last_delivered_at: number | null;
  last_occurrence_at: number | null;
  last_delivery_conversation_id: string | null;
  last_error: string | null;
  history_pruned: number;
  edit_conversation_id: string | null;
  created_at: number;
  updated_at: number;
};

type ConversationRow = {
  id: string;
  projectId: string;
  kind: string;
  title: string | null;
  closedAt: number | null;
  ended: boolean;
};

type ProjectRow = { id: string; name: string; removedAt: number | null };

function toTask(row: TaskRow): StoredTask {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    timing: storedTimingSchema.parse(JSON.parse(row.timing)),
    targetKind: row.target_kind,
    targetConversationId: row.target_conversation_id,
    targetProjectId: row.target_project_id,
    agent: row.agent,
    apiProvider: row.api_provider,
    model: row.model,
    status: row.status,
    nextRunAt: row.next_run_at,
    revision: row.revision,
    lastDeliveredAt: row.last_delivered_at,
    lastOccurrenceAt: row.last_occurrence_at,
    lastDeliveryConversationId: row.last_delivery_conversation_id,
    lastError: row.last_error,
    historyPruned: row.history_pruned === 1,
    editConversationId: row.edit_conversation_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createScheduleReadRepository(sqlite: Database.Database) {
  const conversationRow = (id: string | null): ConversationRow | undefined => {
    if (id === null) return undefined;
    const row = sqlite
      .prepare(
        `SELECT id, project_id AS projectId, kind, title, closed_at AS closedAt, ${conversationEndedSql("conversations")} AS ended FROM conversations WHERE id = ?`,
      )
      .get(id) as (Omit<ConversationRow, "ended"> & { ended: number }) | undefined;
    return row ? { ...row, ended: row.ended === 1 } : undefined;
  };
  const projectRow = (id: string | null): ProjectRow | undefined => {
    if (id === null) return undefined;
    return sqlite
      .prepare("SELECT id, name, removed_at AS removedAt FROM projects WHERE id = ?")
      .get(id) as ProjectRow | undefined;
  };
  const taskView = (task: StoredTask): ScheduleTaskView => {
    const targetConversation = conversationRow(task.targetConversationId);
    const targetProjectId = task.targetProjectId ?? targetConversation?.projectId ?? null;
    const targetProject = projectRow(targetProjectId);
    const lastConversation = conversationRow(task.lastDeliveryConversationId);
    const lastProject = lastConversation ? projectRow(lastConversation.projectId) : undefined;
    const hasTargetConversation = task.targetConversationId !== null;
    return {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      timing: publicTiming(task.timing),
      target: {
        kind: task.targetKind,
        conversationId: task.targetConversationId,
        projectId: targetProjectId,
        projectName: targetProject?.name ?? "",
        conversationTitle: hasTargetConversation ? (targetConversation?.title ?? null) : null,
        conversationExists: Boolean(targetConversation),
        conversationEnded: targetConversation?.ended ?? false,
        projectRemoved: !targetProject || targetProject.removedAt !== null,
      },
      agent: task.agent,
      apiProvider: task.apiProvider,
      model: task.model,
      status: task.status,
      revision: task.revision,
      nextRunAt: task.status === "active" ? task.nextRunAt : null,
      lastDeliveredAt: task.lastDeliveredAt,
      lastError: task.lastError,
      historyPruned: task.historyPruned,
      editConversationId:
        task.editConversationId !== null && conversationRow(task.editConversationId) !== undefined
          ? task.editConversationId
          : null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      lastDelivery:
        task.lastDeliveredAt !== null &&
        task.lastOccurrenceAt !== null &&
        task.lastDeliveryConversationId !== null
          ? {
              occurrenceAt: task.lastOccurrenceAt,
              deliveredAt: task.lastDeliveredAt,
              conversationId: task.lastDeliveryConversationId,
              conversationTitle: lastConversation?.title ?? null,
              conversationAvailable: Boolean(
                lastConversation && lastProject && lastProject.removedAt === null,
              ),
            }
          : null,
      runNowAvailableAt:
        task.lastDeliveredAt === null ? null : task.lastDeliveredAt + deliveryIntervalMs,
    };
  };
  const allTasks = (): StoredTask[] =>
    (sqlite.prepare("SELECT * FROM scheduled_tasks").all() as TaskRow[]).map(toTask);
  const getStored = (id: string): StoredTask | null => {
    const row = sqlite.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").get(id) as
      | TaskRow
      | undefined;
    return row ? toTask(row) : null;
  };
  const getStoredByEditConversation = (conversationId: string): StoredTask | null => {
    const row = sqlite
      .prepare(
        "SELECT * FROM scheduled_tasks WHERE edit_conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .get(conversationId) as TaskRow | undefined;
    return row ? toTask(row) : null;
  };
  const projectResolved = (id: string): ResolvedAgent | null => {
    const row = sqlite
      .prepare(
        "SELECT agent, api_provider AS apiProvider, model, model_api_provider AS modelApiProvider FROM projects WHERE id = ? AND removed_at IS NULL",
      )
      .get(id) as
      | {
          agent: Agent | null;
          apiProvider: ApiProvider | null;
          model: string | null;
          modelApiProvider: ApiProvider | null;
        }
      | undefined;
    if (!row) return null;
    const values = new Map(
      (
        sqlite
          .prepare(
            "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
          )
          .all() as { key: string; value: string }[]
      ).map((entry) => [entry.key, JSON.parse(entry.value) as unknown]),
    );
    const storedAgents = (
      sqlite.prepare("SELECT agent FROM projects WHERE removed_at IS NULL").all() as {
        agent: Agent | null;
      }[]
    ).map((entry) => entry.agent);
    return resolveProjectAgent(row, defaultAgentRead(values, storedAgents));
  };
  const listProjects = (): ScheduleProjectView[] => {
    const rows = sqlite
      .prepare(
        "SELECT id, name FROM projects WHERE removed_at IS NULL ORDER BY COALESCE(sort_order, rowid), rowid",
      )
      .all() as { id: string; name: string }[];
    return rows.map(({ id, name }) => {
      const resolved = projectResolved(id);
      return {
        id,
        name,
        resolvedAgent: resolved?.agent ?? "claude",
        resolvedApiProvider: resolved?.apiProvider ?? null,
        resolvedModel: resolved?.model ?? null,
      };
    });
  };
  return {
    listProjects,
    listTasks: (): ScheduleTaskView[] => sortTasksForList(allTasks()).map(taskView),
    getTask: (id: string): ScheduleTaskView | null => {
      const task = getStored(id);
      return task ? taskView(task) : null;
    },
    getTaskByEditConversation: (conversationId: string): ScheduleTaskView | null => {
      const task = getStoredByEditConversation(conversationId);
      return task ? taskView(task) : null;
    },
    listDeliveries: (
      id: string,
      options: { limit: number; before?: number },
    ): z.infer<typeof scheduleDeliveriesResponseSchema> | null => {
      const task = getStored(id);
      if (!task) return null;
      const rows = sqlite
        .prepare(
          `SELECT seq, occurrence_at AS occurrenceAt, delivered_at AS deliveredAt,
                  conversation_id AS conversationId, prompt
           FROM scheduled_task_deliveries
           WHERE task_id = ? AND (? IS NULL OR seq < ?)
           ORDER BY seq DESC LIMIT ?`,
        )
        .all(id, options.before ?? null, options.before ?? null, options.limit + 1) as {
        seq: number;
        occurrenceAt: number;
        deliveredAt: number;
        conversationId: string;
        prompt: string;
      }[];
      const hasMore = rows.length > options.limit;
      const deliveries = rows.slice(0, options.limit).map((row) => {
        const conversation = conversationRow(row.conversationId);
        const project = conversation ? projectRow(conversation.projectId) : undefined;
        return {
          ...row,
          conversationTitle: conversation?.title ?? null,
          conversationAvailable: Boolean(conversation && project && project.removedAt === null),
        };
      });
      return { deliveries, hasMore, historyPruned: task.historyPruned };
    },
  };
}

export type ScheduleReadRepository = ReturnType<typeof createScheduleReadRepository>;
