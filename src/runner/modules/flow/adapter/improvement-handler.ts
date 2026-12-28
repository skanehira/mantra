import { Hono, type Context } from "hono";
import type { Result } from "neverthrow";
import {
  adoptImprovementSchema,
  applyImprovementsSchema,
  failureMessageSchema,
  improvementErrors,
  manualRoundInvalidMessage,
  manualRoundRequestSchema,
  retryRoundInvalidMessage,
  retryRoundRequestSchema,
  validatedCommentInput,
  validatedItemText,
} from "../../../../shared/api/improvements";
import type { ImprovementOperationError } from "../usecase/improvement-items";
import type { createImprovementApply } from "../usecase/apply-improvement";
import type { createImprovementComments } from "../usecase/improvement-comments";
import type { createImprovementFailureChat } from "../usecase/improvement-failure-chat";
import type { createImprovementItems } from "../usecase/improvement-items";

const invalid = (message: string) => ({ error: { code: "invalid_input", message } });
type OperationError =
  | ImprovementOperationError
  | { code: "not_found" | "conflict"; message: string };
const reply = <T>(result: Result<T, OperationError>, success: 200 | 202) =>
  result.isOk()
    ? Response.json(result.value, { status: success })
    : Response.json(
        { error: result.error },
        { status: result.error.code === "not_found" ? 404 : 409 },
      );

export function createImprovementHandler(deps: {
  operations: Pick<ReturnType<typeof createImprovementApply>, "apply" | "closeRun">;
  items: Pick<ReturnType<typeof createImprovementItems>, "adopt" | "reject">;
  comments: Pick<ReturnType<typeof createImprovementComments>, "submit">;
  failureChat: Pick<ReturnType<typeof createImprovementFailureChat>, "submit">;
  enabled: () => boolean;
  manual: (pickLimit?: number) => boolean;
  retry: () => "started" | "running" | "empty";
  updateGateConflict?: () => { code: string; message: string } | null;
  enterPendingWork?: () => () => void;
}) {
  const gated = (c: Context) => {
    const conflict = deps.updateGateConflict?.() ?? null;
    return conflict ? c.json({ error: conflict }, 409) : null;
  };
  const withWork = async <T>(run: () => T): Promise<T> => {
    const leave = deps.enterPendingWork?.() ?? (() => {});
    try {
      return run();
    } finally {
      leave();
    }
  };
  return new Hono()
    .post("/improvements/round", async (c) => {
      const text = await c.req.text();
      let body: unknown = {};
      if (text.trim()) {
        try {
          body = JSON.parse(text);
        } catch {
          return c.json(invalid(manualRoundInvalidMessage), 400);
        }
      }
      const input = manualRoundRequestSchema.safeParse(body);
      if (!input.success) return c.json(invalid(manualRoundInvalidMessage), 400);
      const refused = gated(c);
      if (refused) return refused;
      return withWork(() => {
        if (!deps.enabled() && input.data.pickLimit === undefined)
          return c.json({ error: improvementErrors.disabled }, 409);
        if (!deps.manual(input.data.pickLimit))
          return c.json({ error: improvementErrors.roundRunning }, 409);
        return c.json({}, 202);
      });
    })
    .post("/improvements/round/retry", async (c) => {
      const text = await c.req.text();
      let body: unknown = {};
      if (text.trim()) {
        try {
          body = JSON.parse(text);
        } catch {
          return c.json(invalid(retryRoundInvalidMessage), 400);
        }
      }
      if (!retryRoundRequestSchema.safeParse(body).success)
        return c.json(invalid(retryRoundInvalidMessage), 400);
      const refused = gated(c);
      if (refused) return refused;
      return withWork(() => {
        const outcome = deps.retry();
        if (outcome === "started") return c.json({}, 202);
        return c.json(
          {
            error:
              outcome === "empty" ? improvementErrors.retryNothing : improvementErrors.roundRunning,
          },
          409,
        );
      });
    })
    .post("/improvements/apply", async (c) => {
      const input = applyImprovementsSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success)
        return c.json(invalid("反映する改善案と差分のハッシュを指定してください。"), 400);
      const refused = gated(c);
      if (refused) return refused;
      return withWork(async () => reply(await deps.operations.apply(input.data), 202));
    })
    .post("/improvements/apply/:runId/messages", async (c) => {
      const parsed = failureMessageSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success || parsed.data.body.trim() === "")
        return c.json(invalid("メッセージを書いてください。"), 400);
      if (Array.from(parsed.data.body).length > 2000)
        return c.json(invalid("メッセージは 2,000 文字までにしてください。"), 400);
      const refused = gated(c);
      if (refused) return refused;
      return withWork(() =>
        reply(deps.failureChat.submit(c.req.param("runId"), parsed.data.body), 202),
      );
    })
    .post("/improvements/apply/:runId/close", (c) =>
      withWork(() => reply(deps.operations.closeRun(c.req.param("runId")), 200)),
    )
    .post("/improvements/:id/adopt", async (c) => {
      const input = adoptImprovementSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json(invalid("採用するかどうかを真偽で指定してください。"), 400);
      return withWork(() => reply(deps.items.adopt(c.req.param("id"), input.data.adopted), 200));
    })
    .post("/improvements/:id/reject", async (c) => {
      const value = validatedItemText(await c.req.json().catch(() => null), "reason");
      if ("error" in value) return c.json(invalid(value.error), 400);
      return withWork(async () =>
        reply(await deps.items.reject(c.req.param("id"), value.value), 200),
      );
    })
    .post("/improvement-items/:id/comments", async (c) => {
      const value = validatedCommentInput(await c.req.json().catch(() => null));
      if ("error" in value) return c.json(invalid(value.error), 400);
      const refused = gated(c);
      if (refused) return refused;
      return withWork(() =>
        reply(deps.comments.submit(c.req.param("id"), value.value.body, value.value.quote), 202),
      );
    });
}
