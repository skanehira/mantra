import type { OpenedDatabase } from "../../../../shared/db/open";
import { readTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { isTaskCategory } from "../../../../shared/stats/categories";
import type { ConversationKind } from "../../../../shared/conversation/api";
import type {
  PlannedConversation,
  SavedCategory,
  TaskCategoryRepository,
} from "../usecase/classify-task-categories";
import {
  conversationModelFor,
  effectiveApiProvider,
  resolveProjectAgent,
  selectedModelFor,
  type Agent,
  type ApiProvider,
  type DefaultAgentValues,
} from "../../../../shared/agent";
import { defaultAgentRead } from "../../../../shared/settings/default-agent";
import type Database from "better-sqlite3";

type Resolved = {
  id: string;
  kind: ConversationKind;
  agent: Agent;
  apiProvider: ApiProvider | null;
  selectedModel: string | null;
};

function resolvedConversations(sqlite: Database.Database): Resolved[] {
  const rows = sqlite
    .prepare(
      `SELECT c.id, c.kind, c.agent, c.api_provider AS apiProvider, c.model_override AS modelOverride,
              p.agent AS projectAgent, p.api_provider AS projectApiProvider, p.model AS projectModel,
              p.model_api_provider AS projectModelApiProvider
       FROM conversations c LEFT JOIN projects p ON p.id = c.project_id
       WHERE c.agent IN ('claude','codex')
       ORDER BY c.id`,
    )
    .all() as {
    id: string;
    kind: ConversationKind;
    agent: Agent;
    apiProvider: ApiProvider | null;
    modelOverride: string | null;
    projectAgent: Agent | null;
    projectApiProvider: ApiProvider | null;
    projectModel: string | null;
    projectModelApiProvider: ApiProvider | null;
  }[];
  const values = new Map(
    (
      sqlite
        .prepare(
          "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
        )
        .all() as { key: string; value: string }[]
    ).map((row) => [row.key, JSON.parse(row.value) as unknown]),
  );
  const storedAgents = (
    sqlite.prepare("SELECT agent FROM projects WHERE removed_at IS NULL").all() as {
      agent: string | null;
    }[]
  ).map((row) => row.agent as Agent | null);
  const defaults: DefaultAgentValues = defaultAgentRead(values, storedAgents);
  return rows.map((row) => {
    const project = resolveProjectAgent(
      {
        agent: row.projectAgent,
        apiProvider: row.projectApiProvider,
        model: row.projectModel,
        modelApiProvider: row.projectModelApiProvider,
      },
      defaults,
    );
    const apiProvider = effectiveApiProvider(row.agent, row.apiProvider);
    const model = conversationModelFor(
      {
        agent: row.agent,
        apiProvider,
        modelOverride: row.modelOverride,
      },
      { ...project, apiProvider: effectiveApiProvider(project.agent, project.apiProvider) },
    );
    const selectedModel = selectedModelFor(row.agent, apiProvider, model);
    return {
      id: row.id,
      kind: row.kind,
      agent: row.agent,
      apiProvider,
      selectedModel,
    };
  });
}

export function createTaskCategoryRepository(
  database: () => OpenedDatabase,
): TaskCategoryRepository {
  return {
    read() {
      const { sqlite } = database();
      return sqlite.transaction(() => {
        const resolved = resolvedConversations(sqlite);
        const plans = readTimelinePlans(
          sqlite,
          resolved.map(({ id }) => id),
        );
        const saved = new Map<string, Map<string, SavedCategory>>();
        const stored = sqlite
          .prepare(
            `SELECT conversation_id AS id, task_id AS taskId, title, category, failures
             FROM task_categories`,
          )
          .all() as {
          id: string;
          taskId: string;
          title: string;
          category: string | null;
          failures: number;
        }[];
        for (const { id, taskId, title, category, failures } of stored) {
          const tasks = saved.get(id) ?? new Map<string, SavedCategory>();
          tasks.set(taskId, {
            title,
            category: isTaskCategory(category) ? category : null,
            failures,
          });
          saved.set(id, tasks);
        }
        return {
          conversations: resolved.flatMap<PlannedConversation>((row) =>
            plans.has(row.id) ? [{ ...row, journal: plans.get(row.id) ?? [] }] : [],
          ),
          saved,
        };
      })();
    },
    valid(targets) {
      if (!targets.length) return true;
      const { sqlite } = database();
      const resolved = new Map(
        sqlite
          .transaction(() => resolvedConversations(sqlite))()
          .map((row) => [row.id, row]),
      );
      return targets.every((target) => {
        const current = resolved.get(target.conversationId);
        return (
          current !== undefined &&
          current.agent === target.agent &&
          current.apiProvider === target.apiProvider &&
          current.selectedModel === target.selectedModel
        );
      });
    },
    save(results) {
      const { sqlite } = database();
      const upsert = sqlite.prepare(
        `INSERT INTO task_categories (conversation_id, task_id, title, category, failures, classified_at)
         SELECT @conversationId, @taskId, @title, @category, @failures, @classifiedAt
         WHERE EXISTS (SELECT 1 FROM conversations WHERE id = @conversationId)
         ON CONFLICT (conversation_id, task_id) DO UPDATE SET
           title = excluded.title, category = excluded.category,
           failures = excluded.failures, classified_at = excluded.classified_at`,
      );
      sqlite.transaction(() => {
        for (const result of results)
          upsert.run({
            ...result,
            category: isTaskCategory(result.category) ? result.category : null,
          });
      })();
    },
  };
}
