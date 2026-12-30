import { Hono } from "hono";
import {
  scheduleClearEndedIpcSchema,
  scheduleCreateIpcSchema,
  scheduleDeleteIpcSchema,
  scheduleDetachIpcSchema,
  scheduleEditConversationIpcSchema,
  scheduleEditIpcSchema,
  scheduleRetryIpcSchema,
  scheduleRunIpcSchema,
} from "../../../../shared/ipc";
import type { ScheduleService } from "../usecase/schedule-service";

const invalid = (message = "入力を確認してください。") => ({
  error: { code: "invalid_input", message },
});

export function createScheduleIpcRoutes(deps: { service: ScheduleService }): Hono {
  const { service } = deps;
  const app = new Hono();
  app.post("/schedule/tasks", async (c) => {
    const parsed = scheduleCreateIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid(), 400);
    const result = await service.createTask({
      title: parsed.data.title,
      prompt: parsed.data.prompt,
      timing: parsed.data.timing,
      target: parsed.data.target,
      agent: parsed.data.agent,
      apiProvider: parsed.data.apiProvider,
      model: parsed.data.model,
      ...(parsed.data.edit_conversation_id === undefined
        ? {}
        : { editConversationId: parsed.data.edit_conversation_id }),
      ...(parsed.data.actor_conversation_id === undefined
        ? {}
        : { actorConversationId: parsed.data.actor_conversation_id }),
    });
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json({ task: service.repo.taskView(result.value) }, 201);
  });
  app.post("/schedule/tasks/clear-ended", async (c) => {
    const body = await c.req.text().catch(() => "");
    let parsedBody: unknown = undefined;
    if (body.trim()) {
      try {
        parsedBody = JSON.parse(body);
      } catch {
        return c.json(invalid(), 400);
      }
    }
    if (!scheduleClearEndedIpcSchema.safeParse(parsedBody).success) return c.json(invalid(), 400);
    const result = await service.clearEnded();
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json(result.value);
  });
  app.post("/schedule/tasks/:id/edit", async (c) => {
    const parsed = scheduleEditIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        invalid(
          parsed.error.issues.some((issue) => issue.path[0] === "target")
            ? "配達先は new_once か new のどちらかにしてください。"
            : (parsed.error.issues[0]?.message ?? "変える項目を 1 つ以上指定してください。"),
        ),
        400,
      );
    const result = await service.editTask(c.req.param("id"), {
      expectedRevision: parsed.data.expected_revision,
      title: parsed.data.title,
      prompt: parsed.data.prompt,
      timing: parsed.data.timing,
      target: parsed.data.target,
      agent: parsed.data.agent,
      apiProvider: parsed.data.apiProvider,
      model: parsed.data.model,
      active: parsed.data.active,
      ...(parsed.data.actor_conversation_id === undefined
        ? {}
        : { actorConversationId: parsed.data.actor_conversation_id }),
    });
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json({ task: service.repo.taskView(result.value) });
  });
  app.post("/schedule/tasks/:id/edit-conversation", async (c) => {
    const parsed = scheduleEditConversationIpcSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) return c.json(invalid(), 400);
    const result = await service.ensureEditConversation(c.req.param("id"));
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json(result.value);
  });
  app.post("/schedule/tasks/:id/run", async (c) => {
    const parsed = scheduleRunIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid(), 400);
    const result = await service.runNow(c.req.param("id"), {
      expectedRevision: parsed.data.expected_revision,
    });
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json(result.value);
  });
  app.post("/schedule/tasks/:id/delete", async (c) => {
    const parsed = scheduleDeleteIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid(), 400);
    const result = await service.removeTask(c.req.param("id"), {
      expectedRevision: parsed.data.expected_revision,
    });
    if (result.isErr()) return c.json(result.error.body, result.error.status as 400);
    return c.json(result.value);
  });
  app.post("/schedule/retry", async (c) => {
    const parsed = scheduleRetryIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid(), 400);
    await service.retryForConversation(parsed.data.conversation_id);
    return c.json({});
  });
  app.post("/schedule/detach", async (c) => {
    const parsed = scheduleDetachIpcSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalid(), 400);
    await service.detachConversations(parsed.data.conversation_ids);
    return c.json({});
  });
  return app;
}
