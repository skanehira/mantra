import { Hono } from "hono";
import { statsQuerySchema } from "../../../../shared/api/stats";
import { aggregateStatsNow, getStats, type StatsDependencies } from "../usecase/get-stats";

const invalidMessage =
  "統計の条件を読めません。まとめる単位・期間 (1・7・30・90 日) を選び直してください。";
const workspacesMessage = "ワークスペースは 1〜100 個を選んでください。";

export function createStatsRoutes(deps: StatsDependencies) {
  return new Hono()
    .onError((_error, c) =>
      c.json(
        {
          error: {
            code: "internal",
            message: "統計を読み込めませんでした。もう一度試してください。",
          },
        },
        500,
      ),
    )
    .get("/stats", (c) => {
      const parsed = statsQuerySchema.safeParse(c.req.query());
      if (!parsed.success) {
        const workspaces = parsed.error.issues.some((issue) => issue.path[0] === "workspaces");
        return c.json(
          {
            error: {
              code: "invalid_input",
              message: workspaces ? workspacesMessage : invalidMessage,
            },
          },
          400,
        );
      }
      const result = getStats(deps, parsed.data);
      return result.isErr() ? c.json({ error: result.error }, 404) : c.json(result.value);
    })
    .post("/stats/aggregate", async (c) => {
      const result = await aggregateStatsNow(deps);
      return result.isErr()
        ? c.json({ error: result.error }, result.error.code === "runner_unavailable" ? 503 : 500)
        : c.json({});
    });
}
