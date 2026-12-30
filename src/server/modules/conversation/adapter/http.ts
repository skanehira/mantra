import {
  cliSessionDetailParamsSchema,
  cliSessionListQuerySchema,
  cliSessionParamsSchema,
  openCliSessionSchema,
} from "../../../../shared/conversation/cli-session";
import { waitTaskViews } from "../../../../shared/activity/background-wait";
import { Hono } from "hono";
import type { Result } from "neverthrow";
import { z } from "zod";
import {
  editableConversationContentSchema,
  eventPageSchema,
  permissionDecisionSchema,
  saveConversationAnswersSchema,
  saveConversationDraftSchema,
  sendConversationAnswersSchema,
  startPublicConversationSchema,
  switchConversationAgentSchema,
  changeConversationTitleSchema,
  setConversationStatusSchema,
} from "../../../../shared/conversation/api";
import { invalidConversationStatusMessage } from "../../../../shared/activity/stage";
import { setStatus } from "../usecase/set-status";
import { completeConversation } from "../usecase/complete";
import type { LifecycleDependencies } from "../domain/lifecycle";
import { validateTitle } from "../../../../shared/conversation/title";
import {
  emptyDraft,
  missingConversation,
  type ConversationDependencies,
  type ConversationWorktrees,
} from "../domain/ports";
import { createMessageHandler, createRetractHandler } from "./message-routes";
import { createMergeHandler, createPrMergeHandler } from "./merge-routes";
import { startConversation } from "../usecase/start-conversation";
import { prepareMessageAcceptance } from "../usecase/send-message";
import { saveDraft } from "../usecase/save-draft";
import { saveAnswers, sendAnswers } from "../usecase/answers";
import { validTimelineAnchors } from "../../../../shared/progress/draft";
import { editQueue, cancelQueue } from "../usecase/edit-queue";
import { uploadImage } from "../usecase/upload-image";
import { readImage } from "../usecase/read-image";
import { publicEvent } from "../../../../shared/events";
import { resumeConversation } from "../usecase/resume";
import { agentChangeReplySchema } from "../../../../shared/ipc";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";
import type { Context } from "hono";
const invalid = { code: "invalid_input", message: "入力を確認してください。" };
const updateAgentRunner = "ランナーを更新してから、エージェントを切り替えてください。";
const rejectedAgentRequest = z.object({
  error: z.object({ code: z.literal(invalid.code), message: z.literal(invalid.message) }),
});
function respond(
  c: Context,
  result: Result<unknown, { code: string; message: string }>,
  status = 200,
): Response {
  if (result.isErr())
    return c.json(
      { error: result.error },
      result.error.code === "not_found"
        ? 404
        : result.error.code === "invalid_input"
          ? 400
          : result.error.code === "runner_unavailable"
            ? 503
            : result.error.code === "internal" || result.error.code === "worktree_failed"
              ? 500
              : 409,
    );
  if (status === 204) return c.body(null, 204);
  return Response.json(result.value, { status });
}
function wire(
  c: Context,
  result: Result<{ status: number; body: unknown }, { code: string; message: string }>,
): Response {
  return result.isErr()
    ? respond(c, result)
    : Response.json(result.value.body, { status: result.value.status });
}
export function createConversationRoutes(
  deps: ConversationDependencies,
  worktrees?: ConversationWorktrees,
  lifecycle?: LifecycleDependencies,
) {
  const app = new Hono();
  app.onError((_error, c) =>
    c.json(
      {
        error: {
          code: "internal",
          message: "会話の操作に失敗しました。もう一度操作してください。",
        },
      },
      500,
    ),
  );
  const body = async <S extends z.ZodType>(c: Context, schema: S) =>
    schema.safeParse(await c.req.json().catch(() => undefined));
  const cliPath = "/projects/:id/cli-sessions/:source";
  app.use("/projects/:id/cli-sessions/*", async (c, next) => {
    if (!deps.repository.project(c.req.param("id")!))
      return c.json(
        { error: { code: "not_found", message: "プロジェクトが見つかりません。" } },
        404,
      );
    await next();
  });
  const cliForward = async (c: Context, method: string, path: string, input?: unknown) =>
    wire(
      c,
      await deps.runner.call(method, path, input, {
        missingRouteMessage: "ランナーを更新してから、CLI の会話を探してください。",
        timeoutMs: 75_000,
      }),
    );
  const sameCliPath = ({ id, source }: { id: string; source: string }) =>
    `/projects/${encodeURIComponent(id)}/cli-sessions/${source}`;
  app.get(cliPath, async (c) => {
    const params = cliSessionParamsSchema.safeParse(c.req.param());
    const query = cliSessionListQuerySchema.safeParse(c.req.query());
    if (!params.success || !query.success) return c.json({ error: invalid }, 400);
    const cursor = query.data.cursor;
    return cliForward(
      c,
      "GET",
      sameCliPath(params.data) + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""),
    );
  });
  app.get(cliPath + "/:sessionId", async (c) => {
    const params = cliSessionDetailParamsSchema.safeParse(c.req.param());
    return params.success
      ? cliForward(
          c,
          "GET",
          `${sameCliPath(params.data)}/${encodeURIComponent(params.data.sessionId)}`,
        )
      : c.json({ error: invalid }, 400);
  });
  app.post(cliPath + "/:sessionId/open", async (c) => {
    const params = cliSessionDetailParamsSchema.safeParse(c.req.param());
    const input = await body(c, openCliSessionSchema);
    return params.success && input.success
      ? cliForward(
          c,
          "POST",
          `${sameCliPath(params.data)}/${encodeURIComponent(params.data.sessionId)}/open`,
          input.data,
        )
      : c.json({ error: invalid }, 400);
  });
  app.post("/conversations", async (c) => {
    const input = await body(c, startPublicConversationSchema);
    return input.success
      ? wire(c, await startConversation(input.data, deps, worktrees))
      : c.json({ error: invalid }, 400);
  });
  app.use("/conversations/:id/*", async (c, next) => {
    if (!deps.repository.conversation(c.req.param("id")!))
      return c.json({ error: missingConversation }, 404);
    await next();
  });
  const preparationConflict = (c: Context, purpose: "use" | "sendEmpty") => {
    const preparation = deps.repository.worktreePreparation(c.req.param("id")!);
    if (!preparation || preparation.state === "ready") return null;
    return c.json(
      {
        error: {
          code: "conflict",
          message: worktreePreparationBlockedMessage(preparation.state, purpose),
        },
      },
      409,
    );
  };
  app.post("/conversations/:id/worktree/retry", async (c) => {
    if (!worktrees)
      return c.json(
        { error: { code: "internal", message: "worktree を作成する仕組みがありません。" } },
        500,
      );
    return respond(c, await worktrees.retry(c.req.param("id")), 202);
  });
  app.put("/conversations/:id/agent", async (c) => {
    const input = await body(c, switchConversationAgentSchema);
    if (!input.success) return c.json({ error: invalid }, 400);
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(c.req.param("id"))}/agent`,
      {
        agent: input.data.agent,
        api_provider: input.data.apiProvider,
        model_override: input.data.modelOverride,
        expected_revision: input.data.expectedRevision,
      },
      { missingRouteMessage: updateAgentRunner },
    );
    if (
      result.isOk() &&
      result.value.status === 400 &&
      rejectedAgentRequest.safeParse(result.value.body).success
    )
      return c.json({ error: { code: "runner_unavailable", message: updateAgentRunner } }, 503);
    if (result.isErr() || result.value.status !== 200) return wire(c, result);
    const reply = agentChangeReplySchema.safeParse(result.value.body);
    if (!reply.success)
      return c.json(
        { error: { code: "internal", message: "エージェントの変更結果を確認できませんでした。" } },
        500,
      );
    deps.repository.discardSecretAnswersBefore(c.req.param("id"), reply.data.agent_revision);
    return c.json({
      agent: reply.data.agent,
      apiProvider: reply.data.api_provider,
      modelOverride: reply.data.model_override,
      agentRevision: reply.data.agent_revision,
    });
  });
  app.put("/conversations/:id/title", async (c) => {
    const input = await body(c, changeConversationTitleSchema);
    if (!input.success) return c.json({ error: invalid }, 400);
    const checked = validateTitle(input.data.title);
    if (!checked.ok)
      return c.json({ error: { code: "invalid_input", message: checked.message } }, 400);
    return wire(
      c,
      await deps.runner.call(
        "POST",
        `/conversations/${encodeURIComponent(c.req.param("id"))}/title`,
        { title: checked.title },
        { missingRouteMessage: "ランナーを更新してから、題名を変えてください。" },
      ),
    );
  });
  app.post("/conversations/:id/merge", createMergeHandler(deps));
  app.post("/conversations/:id/pr-merge", createPrMergeHandler(deps));
  app.put("/conversations/:id/status", async (c) => {
    const input = await body(c, setConversationStatusSchema);
    if (!input.success)
      return c.json(
        { error: { code: "invalid_input", message: invalidConversationStatusMessage } },
        400,
      );
    if (input.data.status === "done") {
      if (deps.repository.conversationStageState(c.req.param("id"))?.kind === "thread")
        return c.json(
          {
            error: {
              code: "invalid_input",
              message: "スレッドのステータスは変えられません",
            },
          },
          400,
        );
      if (!lifecycle)
        return c.json(
          {
            error: {
              code: "runner_unavailable",
              message:
                "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
            },
          },
          503,
        );
      const id = c.req.param("id");
      const completed = await completeConversation(id, true, lifecycle);
      if (completed.isErr()) return respond(c, completed);
      if (completed.value.worktree) lifecycle.logWorktreeKept(id, completed.value.worktree);
      return Response.json({ status: "done", worktree: completed.value.worktree });
    }
    return respond(c, setStatus(c.req.param("id"), input.data.status, deps));
  });
  app.get("/conversations/:id", (c) =>
    deps.repository.readSnapshot(() => {
      const id = c.req.param("id");
      const conversation = deps.repository.conversation(id);
      if (!conversation) return c.json({ error: missingConversation }, 404);
      const request =
        conversation.runState === "waiting_permission"
          ? deps.repository.latestPermissionRequest(id)
          : undefined;
      const input = request?.payload.input as Record<string, unknown> | undefined;
      const wait = deps.repository.backgroundWait(id);
      const pending = deps.repository.pendingAnswers(id);
      return c.json({
        conversation,
        currentStage: deps.repository.currentStage(id),
        merge: deps.repository.mergeStatus(id),
        prMerge: deps.repository.prMergeStatus(id),
        relatedConversations: deps.repository.relatedConversations(id),
        ...(conversation.agentSwitchBlocked === null
          ? {
              agentSwitchPreview: deps.repository.agentSwitchPreview(id, conversation.lastSeq),
            }
          : {}),
        draft: emptyDraft(deps.repository.draft(id)),
        queue: deps.repository.queue(id),
        pendingAnswers: pending
          ? { questionSeq: pending.questionSeq, answers: pending.answers }
          : null,
        pendingPermission: request
          ? {
              requestId: request.payload.request_id,
              seq: request.seq,
              toolName: request.payload.tool_name,
              summary:
                request.payload.title ??
                (typeof input?.command === "string"
                  ? input.command
                  : typeof input?.file_path === "string"
                    ? input.file_path
                    : ""),
            }
          : null,
        backgroundWait: wait ? { tasks: waitTaskViews(wait) } : null,
        statusLine: deps.repository.statusLine(id),
        worktreePreparation: deps.repository.worktreePreparation(id),
        scheduleTasks: deps.repository.scheduleTasks(id),
      });
    }),
  );
  app.get("/conversations/:id/commands", async (c) => {
    const conflict = preparationConflict(c, "use");
    if (conflict) return conflict;
    return wire(
      c,
      await deps.runner.call(
        "GET",
        `/conversations/${encodeURIComponent(c.req.param("id"))}/commands`,
      ),
    );
  });
  app.get("/conversations/:id/events", (c) => {
    const parsed = eventPageSchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: invalid }, 400);
    const id = c.req.param("id");
    const { after, before, limit } = parsed.data;
    const events = deps.repository.events(
      id,
      before === undefined ? { after: after ?? 0, limit: limit + 1 } : { before, limit: limit + 1 },
    );
    const page = before === undefined ? events.slice(0, limit) : events.slice(-limit);
    return c.json({
      events: page.map(publicEvent).map(({ seq, type, payload, createdAt }) => ({
        seq,
        type,
        payload,
        createdAt,
      })),
      lastSeq: deps.repository.conversation(id)!.lastSeq,
      hasMore: events.length > limit,
    });
  });
  app.get("/conversations/:id/events/:seq/content", (c) => {
    const seq = Number(c.req.param("seq"));
    if (!Number.isSafeInteger(seq) || seq <= 0) return c.json({ error: invalid }, 400);
    const content = deps.repository.toolResultContent(c.req.param("id"), seq);
    if (content === null)
      return c.json({ error: { code: "not_found", message: "結果が見つかりません。" } }, 404);
    return c.json({ content });
  });
  app.post(
    "/conversations/:id/messages",
    createMessageHandler({
      receiptMetadata: true,
      now: () => deps.now(),
      runner: deps.runner,
      repository: {
        messageRetractable: (...args) => deps.repository.messageRetractable(...args),
        legacyMessageSeq: (...args) => deps.repository.legacyMessageSeq(...args),
        queueItem: (id, itemId) =>
          deps.repository.queue(id).find((item) => item.id === itemId) ?? null,
      },
      prepareAcceptance: (id, input) => prepareMessageAcceptance(id, input, deps),
    }),
  );
  app.post("/conversations/:id/messages/:clientMessageId/retract", createRetractHandler(deps));
  app.put("/conversations/:id/draft", async (c) => {
    const input = await body(c, saveConversationDraftSchema);
    return input.success
      ? respond(c, saveDraft(c.req.param("id"), input.data, deps))
      : c.json({ error: invalid }, 400);
  });
  app.patch("/conversations/:id/queue/:itemId", async (c) => {
    const input = await body(c, editableConversationContentSchema.refine(validTimelineAnchors));
    return input.success
      ? respond(c, editQueue(c.req.param("id"), c.req.param("itemId"), input.data, deps))
      : c.json({ error: invalid }, 400);
  });
  app.delete("/conversations/:id/queue/:itemId", (c) =>
    respond(c, cancelQueue(c.req.param("id"), c.req.param("itemId"), deps), 204),
  );
  app.put("/conversations/:id/answers", async (c) => {
    const input = await body(c, saveConversationAnswersSchema);
    return input.success
      ? respond(c, saveAnswers(c.req.param("id"), input.data, deps))
      : c.json({ error: invalid }, 400);
  });
  app.post("/conversations/:id/answers/send", async (c) => {
    const input = await body(c, sendConversationAnswersSchema);
    return input.success
      ? wire(c, await sendAnswers(c.req.param("id"), input.data, deps))
      : c.json({ error: invalid }, 400);
  });
  app.post("/conversations/:id/questions/cancel", async (c) => {
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(c.req.param("id"))}/questions/cancel`,
    );
    if (result.isErr() || result.value.status >= 400) return wire(c, result);
    return c.json({ runState: "stopped" }, 202);
  });
  app.post("/conversations/:id/background-tasks/:taskId/stop", async (c) => {
    const id = c.req.param("id");
    const taskId = c.req.param("taskId");
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(id)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
      undefined,
      { missingRouteMessage: "ランナーを更新してから、コマンドを止めてください。" },
    );
    return result.isErr() || result.value.status >= 400
      ? wire(c, result)
      : Response.json(result.value.body, { status: 202 });
  });
  app.get("/conversations/:id/background-tasks/:taskId/output", async (c) => {
    const id = c.req.param("id");
    const taskId = c.req.param("taskId");
    return wire(
      c,
      await deps.runner.call(
        "GET",
        `/conversations/${encodeURIComponent(id)}/background-tasks/${encodeURIComponent(taskId)}/output`,
        undefined,
        { missingRouteMessage: "ランナーを更新してから、コマンドの出力を読んでください。" },
      ),
    );
  });
  app.post("/conversations/:id/stop", async (c) => {
    const conflict = preparationConflict(c, "use");
    if (conflict) return conflict;
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(c.req.param("id"))}/stop`,
    );
    if (result.isOk() && result.value.status === 409)
      return c.json({ error: { code: "conflict", message: "止める AI がありません" } }, 409);
    return result.isErr() || result.value.status >= 400
      ? wire(c, result)
      : c.json({ runState: "stopped" }, 202);
  });
  app.post("/conversations/:id/resume", async (c) => {
    const conflict = preparationConflict(c, "use");
    if (conflict) return conflict;
    return wire(c, await resumeConversation(c.req.param("id"), deps));
  });
  app.post("/conversations/:id/permissions/:requestId", async (c) => {
    const input = await body(c, permissionDecisionSchema);
    if (!input.success) return c.json({ error: invalid }, 400);
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(c.req.param("id"))}/permissions/${encodeURIComponent(c.req.param("requestId"))}`,
      { behavior: input.data.decision },
    );
    return result.isErr() || result.value.status >= 400
      ? wire(c, result)
      : c.json({ runState: "working" }, 202);
  });
  app.post("/conversations/:id/images", async (c) =>
    respond(
      c,
      await uploadImage(
        c.req.param("id"),
        c.req.header("content-type") ?? "",
        new Uint8Array(await c.req.arrayBuffer()),
        deps,
      ),
      201,
    ),
  );
  app.get("/conversations/:id/images/:imageId", (c) => {
    const image = readImage(c.req.param("id"), c.req.param("imageId"), deps);
    return image.isErr()
      ? respond(c, image)
      : new Response(image.value.data, {
          headers: {
            "content-type": image.value.mediaType,
            "cache-control": "private, max-age=31536000, immutable",
          },
        });
  });
  return app;
}
