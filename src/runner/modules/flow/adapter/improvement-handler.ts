import { Hono } from "hono";
import type { Result } from "neverthrow";
import {
  applyImprovementSchema,
  improvementErrors,
  regenerateImprovementSchema,
  rejectReasonFor,
  type ImprovementKind,
} from "../../../../shared/api/improvements";
import { runnerApplyImprovementsInput } from "../../../../shared/ipc";
import type {
  ImprovementOperationError,
  createImprovementOperations,
} from "../usecase/apply-improvement";

const invalid = (message: string) => ({ error: { code: "invalid_input", message } });
const status = (error: ImprovementOperationError) => (error.code === "not_found" ? 404 : 409);

export function createImprovementHandler(deps: {
  operations: Pick<
    ReturnType<typeof createImprovementOperations>,
    "apply" | "applyMany" | "reject" | "regenerate"
  >;
  kindOf: (id: string) => ImprovementKind | null;
  enabled: () => boolean;
  manual: () => boolean;
}) {
  const reply = <T>(result: Result<T, ImprovementOperationError>, success: 200 | 202) =>
    result.isOk()
      ? Response.json(result.value ?? {}, { status: success })
      : Response.json({ error: result.error }, { status: status(result.error) });
  return new Hono()
    .post("/round", (c) => {
      if (!deps.enabled()) return c.json({ error: improvementErrors.disabled }, 409);
      if (!deps.manual()) return c.json({ error: improvementErrors.roundRunning }, 409);
      return c.json({}, 202);
    })
    .post("/apply", async (c) => {
      const input = runnerApplyImprovementsInput.safeParse(await c.req.json().catch(() => null));
      if (!input.success)
        return c.json(
          invalid(
            "反映する改善案を 1〜100 件、同じ改善案を重ねずに、コミットを添えて指定してください。",
          ),
          400,
        );
      return reply(deps.operations.applyMany(input.data.items), 202);
    })
    .post("/:id/apply", async (c) => {
      if (deps.kindOf(c.req.param("id")) === null)
        return c.json({ error: improvementErrors.notFound }, 404);
      const input = applyImprovementSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success)
        return c.json(invalid("表示した改善案のコミットを指定してください。"), 400);
      return reply(deps.operations.apply(c.req.param("id"), input.data.headCommit), 202);
    })
    .post("/:id/reject", async (c) => {
      const kind = deps.kindOf(c.req.param("id"));
      if (kind === null) return c.json({ error: improvementErrors.notFound }, 404);
      const input = rejectReasonFor(kind, await c.req.json().catch(() => null));
      if ("error" in input) return c.json(invalid(input.error), 400);
      return reply(deps.operations.reject(c.req.param("id"), input.reason), 200);
    })
    .post("/:id/regenerate", async (c) => {
      const id = c.req.param("id");
      if (deps.kindOf(id) === null) return c.json({ error: improvementErrors.notFound }, 404);
      const input = regenerateImprovementSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json(invalid("直す点を 1〜2,000 文字で書いてください。"), 400);
      return reply(deps.operations.regenerate(id, input.data.note), 202);
    });
}
