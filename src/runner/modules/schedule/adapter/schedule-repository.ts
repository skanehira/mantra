import type Database from "better-sqlite3";
import {
  resolveProjectAgent,
  type Agent,
  type ApiProvider,
  type ResolvedAgent,
} from "../../../../shared/agent";
import { defaultAgentRead } from "../../../../shared/settings/default-agent";
import type { ScheduleTaskView } from "../../../../shared/schedule/api";
import {
  deliveryIntervalMs,
  type StoredTask,
  type TargetKind,
  type TaskStatus,
} from "../../../../shared/schedule/task";
import { publicTiming, storedTimingSchema } from "../../../../shared/schedule/timing-schema";
import { conversationEndedSql } from "../../../../shared/activity/stage-sql";
import {
  defaultRetentionLimits,
  deliveriesToPrune,
  type DeliveryStamp,
  type RetentionLimits,
} from "../domain/retention";
import type { ReservationCreation } from "../../../../shared/workspace/worktree-conversation";
import type { ConversationWorktree } from "../../../../shared/workspace/worktree-conversation";
import type { ScheduleWorktreeReservation } from "../usecase/deliver-worktree";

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

type ProjectRow = {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
  removedAt: number | null;
};

type ReservationRow = {
  taskId: string;
  projectId: string;
  worktreeId: string;
  creation: string;
  notice: string | null;
  createdAt: number;
};

type WorktreeRow = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  origin: "user" | "flow";
  removedAt: number | null;
};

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

export function createScheduleRepository(
  sqlite: Database.Database,
  retention: RetentionLimits = defaultRetentionLimits,
) {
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
      .prepare(
        "SELECT id, name, path, default_branch AS defaultBranch, removed_at AS removedAt FROM projects WHERE id = ?",
      )
      .get(id) as ProjectRow | undefined;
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
  const get = (id: string): StoredTask | null => {
    const row = sqlite.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").get(id) as
      | TaskRow
      | undefined;
    return row ? toTask(row) : null;
  };
  const list = (): StoredTask[] =>
    (sqlite.prepare("SELECT * FROM scheduled_tasks").all() as TaskRow[]).map(toTask);

  const insert = (task: StoredTask): void => {
    sqlite
      .prepare(
        `INSERT INTO scheduled_tasks
          (id, title, prompt, timing, target_kind, target_conversation_id, target_project_id, agent, api_provider, model, status, next_run_at, revision, last_delivered_at, last_occurrence_at, last_delivery_conversation_id, last_error, history_pruned, edit_conversation_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.id,
        task.title,
        task.prompt,
        JSON.stringify(task.timing),
        task.targetKind,
        task.targetConversationId,
        task.targetProjectId,
        task.agent,
        task.apiProvider,
        task.model,
        task.status,
        task.nextRunAt,
        task.revision,
        task.lastDeliveredAt,
        task.lastOccurrenceAt,
        task.lastDeliveryConversationId,
        task.lastError,
        task.historyPruned ? 1 : 0,
        task.editConversationId,
        task.createdAt,
        task.updatedAt,
      );
  };

  const update = (task: StoredTask): void => {
    sqlite
      .prepare(
        `UPDATE scheduled_tasks SET
          title = ?, prompt = ?, timing = ?, target_kind = ?, target_conversation_id = ?,
          target_project_id = ?, agent = ?, api_provider = ?, model = ?, status = ?,
          next_run_at = ?, revision = ?,
          last_delivered_at = ?, last_occurrence_at = ?, last_delivery_conversation_id = ?,
          last_error = ?, history_pruned = ?, edit_conversation_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        task.title,
        task.prompt,
        JSON.stringify(task.timing),
        task.targetKind,
        task.targetConversationId,
        task.targetProjectId,
        task.agent,
        task.apiProvider,
        task.model,
        task.status,
        task.nextRunAt,
        task.revision,
        task.lastDeliveredAt,
        task.lastOccurrenceAt,
        task.lastDeliveryConversationId,
        task.lastError,
        task.historyPruned ? 1 : 0,
        task.editConversationId,
        task.updatedAt,
        task.id,
      );
  };

  const remove = (id: string): boolean =>
    sqlite.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id).changes > 0;

  const clearEnded = (): number =>
    sqlite.prepare("DELETE FROM scheduled_tasks WHERE status = 'ended'").run().changes;

  const addInvolvement = (taskId: string, conversationId: string): void => {
    sqlite
      .prepare(
        "INSERT OR IGNORE INTO scheduled_task_involvements (task_id, conversation_id) VALUES (?, ?)",
      )
      .run(taskId, conversationId);
  };

  const addDelivery = (input: {
    taskId: string;
    occurrenceAt: number;
    deliveredAt: number;
    conversationId: string;
    prompt: string;
  }): number => {
    const result = sqlite
      .prepare(
        "INSERT INTO scheduled_task_deliveries (task_id, occurrence_at, delivered_at, conversation_id, prompt) VALUES (?, ?, ?, ?, ?)",
      )
      .run(input.taskId, input.occurrenceAt, input.deliveredAt, input.conversationId, input.prompt);
    return Number(result.lastInsertRowid);
  };

  const pruneDeliveries = (taskId: string, now: number): boolean => {
    const rows = sqlite
      .prepare(
        "SELECT seq, delivered_at AS deliveredAt FROM scheduled_task_deliveries WHERE task_id = ?",
      )
      .all(taskId) as DeliveryStamp[];
    const seqs = deliveriesToPrune(rows, now, retention);
    if (seqs.length === 0) return false;
    const placeholders = seqs.map(() => "?").join(", ");
    sqlite
      .prepare(
        `DELETE FROM scheduled_task_deliveries WHERE task_id = ? AND seq IN (${placeholders})`,
      )
      .run(taskId, ...seqs);
    return true;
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

  const reservation = (taskId: string): ScheduleWorktreeReservation | null => {
    const row = sqlite
      .prepare(
        `SELECT task_id AS taskId, project_id AS projectId, worktree_id AS worktreeId,
                creation, notice, created_at AS createdAt
         FROM scheduled_task_worktree_reservations WHERE task_id = ?`,
      )
      .get(taskId) as ReservationRow | undefined;
    if (!row) return null;
    return { ...row, creation: JSON.parse(row.creation) as ReservationCreation };
  };

  const reserveWorktree = (input: {
    taskId: string;
    projectId: string;
    path: string;
    branch: string;
    worktreeId: string;
    creation: ReservationCreation;
    notice: string | null;
    createdAt: number;
  }): boolean =>
    sqlite
      .transaction(() => {
        if (
          sqlite
            .prepare("SELECT 1 FROM scheduled_task_worktree_reservations WHERE task_id = ?")
            .get(input.taskId)
        )
          return false;
        if (
          sqlite
            .prepare(
              "SELECT 1 FROM worktrees WHERE project_id = ? AND path = ? AND removed_at IS NULL",
            )
            .get(input.projectId, input.path)
        )
          return false;
        sqlite
          .prepare(
            `INSERT INTO worktrees (id, project_id, path, branch, branch_created, origin, keep_after_conversation)
             VALUES (?, ?, ?, ?, 1, 'user', 0)`,
          )
          .run(input.worktreeId, input.projectId, input.path, input.branch);
        sqlite
          .prepare(
            `INSERT INTO scheduled_task_worktree_reservations
               (task_id, project_id, worktree_id, creation, notice, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.taskId,
            input.projectId,
            input.worktreeId,
            JSON.stringify(input.creation),
            input.notice,
            input.createdAt,
          );
        return true;
      })
      .immediate();

  const updateReservationCreation = (taskId: string, creation: ReservationCreation): void => {
    sqlite
      .prepare("UPDATE scheduled_task_worktree_reservations SET creation = ? WHERE task_id = ?")
      .run(JSON.stringify(creation), taskId);
  };

  const abandonReservation = (taskId: string, worktreeId: string | null, when: number): void => {
    sqlite
      .transaction(() => {
        sqlite
          .prepare("DELETE FROM scheduled_task_worktree_reservations WHERE task_id = ?")
          .run(taskId);
        if (worktreeId)
          sqlite
            .prepare("UPDATE worktrees SET removed_at = ? WHERE id = ? AND removed_at IS NULL")
            .run(when, worktreeId);
      })
      .immediate();
  };

  const deleteReservation = (taskId: string): void => {
    sqlite
      .prepare("DELETE FROM scheduled_task_worktree_reservations WHERE task_id = ?")
      .run(taskId);
  };

  const worktrees = (projectId: string): ConversationWorktree[] =>
    sqlite
      .prepare(
        `SELECT id, project_id AS projectId, path, branch, origin, removed_at AS removedAt
         FROM worktrees WHERE project_id = ? ORDER BY rowid`,
      )
      .all(projectId) as WorktreeRow[];

  const worktree = (id: string): ConversationWorktree | null => {
    const row = sqlite
      .prepare(
        `SELECT id, project_id AS projectId, path, branch, origin, removed_at AS removedAt
         FROM worktrees WHERE id = ?`,
      )
      .get(id) as WorktreeRow | undefined;
    return row ?? null;
  };

  const insertWorktreePreparation = (input: {
    conversationId: string;
    worktreeId: string;
    startedAt: number;
    finishedAt: number;
    notice: string;
  }): void => {
    sqlite
      .prepare(
        `INSERT INTO worktree_preparations
           (conversation_id, worktree_id, state, phase, started_at, finished_at, error, notice)
         VALUES (?, ?, 'ready', NULL, ?, ?, NULL, ?)`,
      )
      .run(input.conversationId, input.worktreeId, input.startedAt, input.finishedAt, input.notice);
  };

  return {
    get,
    list,
    insert,
    update,
    remove,
    clearEnded,
    addInvolvement,
    addDelivery,
    pruneDeliveries,
    taskView,
    dueTasks: (now: number): StoredTask[] =>
      (
        sqlite
          .prepare(
            "SELECT * FROM scheduled_tasks WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC",
          )
          .all(now) as TaskRow[]
      ).map(toTask),
    timerCandidate: (): number | null => {
      const row = sqlite
        .prepare(
          "SELECT MIN(next_run_at) AS next FROM scheduled_tasks WHERE status = 'active' AND last_error IS NULL AND next_run_at IS NOT NULL",
        )
        .get() as { next: number | null };
      return row.next;
    },
    retryTargets: (conversationId: string): StoredTask[] =>
      (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE status = 'active' AND last_error IS NOT NULL
               AND target_kind = 'new_once' AND target_conversation_id = ?
             ORDER BY next_run_at ASC, id ASC`,
          )
          .all(conversationId) as TaskRow[]
      ).map(toTask),
    tasksTargetingConversations: (conversationIds: string[]): StoredTask[] => {
      if (conversationIds.length === 0) return [];
      const placeholders = conversationIds.map(() => "?").join(", ");
      return (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE target_kind = 'new_once' AND target_conversation_id IN (${placeholders})
             ORDER BY next_run_at ASC, id ASC`,
          )
          .all(...conversationIds) as TaskRow[]
      ).map(toTask);
    },
    tasksEditingConversations: (conversationIds: string[]): StoredTask[] => {
      if (conversationIds.length === 0) return [];
      const placeholders = conversationIds.map(() => "?").join(", ");
      return (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE edit_conversation_id IN (${placeholders})
             ORDER BY created_at ASC, id ASC`,
          )
          .all(...conversationIds) as TaskRow[]
      ).map(toTask);
    },
    tasksWithMissingEditConversation: (): StoredTask[] =>
      (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE edit_conversation_id IS NOT NULL
               AND NOT EXISTS (
                 SELECT 1 FROM conversations WHERE conversations.id = scheduled_tasks.edit_conversation_id
               )
             ORDER BY created_at ASC, id ASC`,
          )
          .all() as TaskRow[]
      ).map(toTask),
    editTasksForConversation: (conversationId: string): StoredTask[] =>
      (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE edit_conversation_id = ?
             ORDER BY created_at ASC, id ASC`,
          )
          .all(conversationId) as TaskRow[]
      ).map(toTask),
    tasksWithMissingTargetConversation: (): StoredTask[] =>
      (
        sqlite
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE target_kind = 'new_once' AND target_conversation_id IS NOT NULL
               AND NOT EXISTS (
                 SELECT 1 FROM conversations WHERE conversations.id = scheduled_tasks.target_conversation_id
               )
             ORDER BY next_run_at ASC, id ASC`,
          )
          .all() as TaskRow[]
      ).map(toTask),
    conversation: conversationRow,
    project: projectRow,
    projectResolved,
    reservation,
    reserveWorktree,
    updateReservationCreation,
    abandonReservation,
    deleteReservation,
    worktrees,
    worktree,
    insertWorktreePreparation,
    transaction<T>(operation: () => T): T {
      return sqlite.transaction(operation)();
    },
  };
}
