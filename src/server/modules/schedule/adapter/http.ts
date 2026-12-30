import { Hono } from "hono";
import type { RunnerLink } from "../../../runner-link";
import {
  clearEndedScheduleTasksBodySchema,
  createScheduleTaskBodySchema,
  deleteScheduleTaskBodySchema,
  patchScheduleTaskBodySchema,
  runScheduleTaskBodySchema,
  scheduleDeliveriesQuerySchema,
  scheduleEditConversationBodySchema,
} from "../../../../shared/schedule/api";
import type { ScheduleReadRepository } from "./repository";

export type ScheduleServerDependencies = {
  repository: ScheduleReadRepository;
  runner: () => Pick<RunnerLink, "forward">;
};

const invalid = (message: string) => ({ error: { code: "invalid_input", message } });

export function createScheduleRoutes(deps: ScheduleServerDependencies) {
  const forward = (method: string, path: string, body?: unknown) =>
    deps.runner().forward(method, path, body);
  const app = new Hono();
  app.onError((_error, c) =>
    c.json(
      {
        error: {
          code: "internal",
          message: "定期タスクの操作に失敗しました。もう一度お試しください。",
        },
      },
      500,
    ),
  );
  app.get("/schedule/projects", (c) => c.json({ projects: deps.repository.listProjects() }));
  app.get("/schedule/tasks", (c) => c.json({ tasks: deps.repository.listTasks() }));
  app.get("/schedule/tasks/:id", (c) => {
    const task = deps.repository.getTask(c.req.param("id"));
    if (!task)
      return c.json({ error: { code: "not_found", message: "定期タスクが見つかりません。" } }, 404);
    return c.json({ task });
  });
  app.get("/schedule/tasks/:id/deliveries", (c) => {
    const query = scheduleDeliveriesQuerySchema.safeParse(c.req.query());
    if (!query.success)
      return c.json(invalid("limit は 1〜100、before は正の整数で指定してください。"), 400);
    const result = deps.repository.listDeliveries(c.req.param("id"), query.data);
    if (!result)
      return c.json({ error: { code: "not_found", message: "定期タスクが見つかりません。" } }, 404);
    return c.json(result);
  });
  app.get("/schedule/conversations/:conversationId/task", (c) => {
    const task = deps.repository.getTaskByEditConversation(c.req.param("conversationId"));
    if (!task)
      return c.json({ error: { code: "not_found", message: "定期タスクが見つかりません。" } }, 404);
    return c.json({ task });
  });
  app.post("/schedule/tasks", async (c) => {
    const parsed = createScheduleTaskBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(invalid("題名・指示・実行時刻・配達先を正しい形で指定してください。"), 400);
    return forward("POST", "/schedule/tasks", parsed.data);
  });
  app.post("/schedule/tasks/clear-ended", async (c) => {
    const text = await c.req.text().catch(() => "");
    let body: unknown = undefined;
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        return c.json(invalid("入力を確認してください。"), 400);
      }
    }
    if (!clearEndedScheduleTasksBodySchema.safeParse(body).success)
      return c.json(invalid("入力を確認してください。"), 400);
    return forward("POST", "/schedule/tasks/clear-ended");
  });
  app.patch("/schedule/tasks/:id", async (c) => {
    const parsed = patchScheduleTaskBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        invalid(
          parsed.error.issues.some((issue) => issue.path[0] === "target")
            ? "配達先は new_once か new のどちらかにしてください。"
            : (parsed.error.issues[0]?.message ?? "変える項目を 1 つ以上指定してください。"),
        ),
        400,
      );
    return forward(
      "POST",
      `/schedule/tasks/${encodeURIComponent(c.req.param("id"))}/edit`,
      parsed.data,
    );
  });
  app.post("/schedule/tasks/:id/edit-conversation", async (c) => {
    const parsed = scheduleEditConversationBodySchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) return c.json(invalid("入力を確認してください。"), 400);
    return forward(
      "POST",
      `/schedule/tasks/${encodeURIComponent(c.req.param("id"))}/edit-conversation`,
      {},
    );
  });
  app.post("/schedule/tasks/:id/run", async (c) => {
    const parsed = runScheduleTaskBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid("expected_revision を指定してください。"), 400);
    return forward(
      "POST",
      `/schedule/tasks/${encodeURIComponent(c.req.param("id"))}/run`,
      parsed.data,
    );
  });
  app.delete("/schedule/tasks/:id", async (c) => {
    const parsed = deleteScheduleTaskBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid("expected_revision を指定してください。"), 400);
    return forward(
      "POST",
      `/schedule/tasks/${encodeURIComponent(c.req.param("id"))}/delete`,
      parsed.data,
    );
  });
  return app;
}
