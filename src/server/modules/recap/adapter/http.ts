import { Hono, type Context } from "hono";
import type { Result } from "neverthrow";
import { saveReadSchema } from "../../../../shared/recap/api";
import type { RecapDependencies, RecapError } from "../domain/ports";
import { saveRead } from "../usecase/save-read";
const invalid: RecapError = {
  code: "invalid_input",
  message: "入力の形式が正しくありません。内容を確認してください。",
};
function response<T>(c: Context, result: Result<T, RecapError>) {
  const statuses = {
    invalid_input: 400,
    not_found: 404,
    internal: 500,
  } as const;
  return result.isErr()
    ? c.json({ error: result.error }, statuses[result.error.code])
    : c.json(result.value, 200);
}
export function createRecapRoutes(deps: RecapDependencies): Hono {
  const app = new Hono();
  app.onError((_error, c) =>
    c.json(
      {
        error: {
          code: "internal",
          message: "会話の状況を読み書きできませんでした。もう一度操作してください。",
        },
      },
      500,
    ),
  );
  app.post("/:id/read", async (c) => {
    const parsed = saveReadSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: invalid }, 400);
    const result = saveRead(c.req.param("id"), parsed.data, deps);
    return result.isErr() ? response(c, result) : c.body(null, 204);
  });
  return app;
}
