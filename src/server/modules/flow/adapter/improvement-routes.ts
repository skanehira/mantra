import { Hono } from "hono";
import {
  improvementErrors,
  improvementsQuerySchema,
  rejectReasonFor,
} from "../../../../shared/api/improvements";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { RunnerLink } from "../../../runner-link";
import { createDesignGit, createGitCli } from "../../workspace/adapter/git-cli";
import { createImprovementReader } from "./improvement-read-repository";

export type ImprovementServerDependencies = {
  read: ReturnType<typeof createImprovementReader>;
  runner: () => Pick<RunnerLink, "forward">;
};

export function createImprovementDependencies(
  database: () => OpenedDatabase,
  runner: () => Pick<RunnerLink, "forward">,
): ImprovementServerDependencies {
  const git = createDesignGit(createGitCli());
  return {
    read: createImprovementReader(database, (cwd, base, head) => git.diff(cwd, base, head)),
    runner,
  };
}

export function createImprovementRoutes(deps: ImprovementServerDependencies) {
  const forward = async (path: string, body?: unknown) => deps.runner().forward("POST", path, body);
  return new Hono()
    .onError((_error, c) =>
      c.json(
        {
          error: {
            code: "internal",
            message: "改善案を読み込めませんでした。もう一度お試しください。",
          },
        },
        500,
      ),
    )
    .get("/improvements", (c) => {
      const query = improvementsQuerySchema.safeParse(c.req.query());
      if (!query.success)
        return c.json(
          { error: { code: "invalid_input", message: "改善案の状態を確認してください。" } },
          400,
        );
      return c.json({ improvements: deps.read.list(query.data.state) });
    })
    .post("/improvements/round", () => forward("/improvements/round"))
    .post("/improvements/apply", async (c) =>
      forward("/improvements/apply", await c.req.json().catch(() => null)),
    )
    .get("/improvements/:id", async (c) => {
      const detail = await deps.read.detail(c.req.param("id"));
      return detail ? c.json(detail) : c.json({ error: improvementErrors.notFound }, 404);
    })
    .post("/improvements/:id/reject", async (c) => {
      const id = c.req.param("id");
      const kind = deps.read.kind(id);
      if (kind === null) return c.json({ error: improvementErrors.notFound }, 404);
      const input = rejectReasonFor(kind, await c.req.json().catch(() => null));
      if ("error" in input)
        return c.json({ error: { code: "invalid_input", message: input.error } }, 400);
      return forward(`/improvements/${encodeURIComponent(id)}/reject`, input);
    })
    .post("/improvements/:id/:operation{apply|regenerate}", async (c) =>
      forward(
        `/improvements/${encodeURIComponent(c.req.param("id"))}/${c.req.param("operation")}`,
        await c.req.json().catch(() => null),
      ),
    );
}
