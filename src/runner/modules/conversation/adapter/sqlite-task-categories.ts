import type { OpenedDatabase } from "../../../../shared/db/open";
import { readTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { isTaskCategory } from "../../../../shared/stats/categories";
import type { ConversationKind } from "../domain/conversation-store";
import type { SavedCategory, TaskCategoryRepository } from "../usecase/classify-task-categories";
import type { Agent, ApiProvider } from "../../../../shared/agent";

export function createTaskCategoryRepository(
  database: () => OpenedDatabase,
): TaskCategoryRepository {
  return {
    read() {
      const { sqlite } = database();
      return sqlite.transaction(() => {
        const rows = sqlite
          .prepare(
            `SELECT id, kind, agent,api_provider AS apiProvider FROM conversations c
             WHERE EXISTS (SELECT 1 FROM timeline_entries t WHERE t.conversation_id = c.id)
             ORDER BY id`,
          )
          .all() as {
          id: string;
          kind: ConversationKind;
          agent: Agent;
          apiProvider: ApiProvider | null;
        }[];
        const plans = readTimelinePlans(
          sqlite,
          rows.map(({ id }) => id),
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
          conversations: rows.map((row) => ({ ...row, journal: plans.get(row.id) ?? [] })),
          saved,
        };
      })();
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
