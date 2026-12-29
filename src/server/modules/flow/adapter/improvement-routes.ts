import { Hono } from "hono";
import {
  adoptImprovementSchema,
  applyImprovementsSchema,
  failureMessageSchema,
  improvementErrors,
  improvementsQuerySchema,
  manualRoundInvalidMessage,
  manualRoundRequestSchema,
  retryRoundInvalidMessage,
  retryRoundRequestSchema,
  validatedCommentInput,
  validatedItemText,
  type ImprovementsProgress,
} from "../../../../shared/api/improvements";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { RunnerLink } from "../../../runner-link";
import { createDiffGit, createGitCli } from "../../../../shared/workspace/git-cli";
import { readImprovementProgress } from "./improvement-progress-repository";
import { readUnconsumedConversationCount } from "./improvement-unconsumed-repository";
import { createImprovementReader } from "../../../../shared/improvements/read-repository";

export type ImprovementServerDependencies = {
  read: ReturnType<typeof createImprovementReader>;
  progress: () => ImprovementsProgress;
  unconsumed: () => number;
  runner: () => Pick<RunnerLink, "forward">;
};

export function createImprovementDependencies(
  database: () => OpenedDatabase,
  runner: () => Pick<RunnerLink, "forward">,
): ImprovementServerDependencies {
  const git = createDiffGit(createGitCli());
  return {
    read: createImprovementReader(
      database,
      (cwd, base, head) => git.diff(cwd, base, head),
      (cwd, base, head, path) => git.file(cwd, base, head, path),
    ),
    progress: () => readImprovementProgress(database()),
    unconsumed: () => readUnconsumedConversationCount(database().sqlite),
    runner,
  };
}

const invalid = (message: string) => ({ error: { code: "invalid_input", message } });

export function createImprovementRoutes(deps: ImprovementServerDependencies) {
  const forward = (path: string, body?: unknown) => deps.runner().forward("POST", path, body);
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
    .get("/improvements", async (c) => {
      const query = improvementsQuerySchema.safeParse(c.req.query());
      if (!query.success) return c.json(invalid("改善案の状態を確認してください。"), 400);
      return c.json({
        improvements: await deps.read.list(query.data.state),
        lastApply: deps.read.lastApply(),
      });
    })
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
      return forward(
        "/improvements/round",
        input.data.pickLimit === undefined ? undefined : { pickLimit: input.data.pickLimit },
      );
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
      return forward("/improvements/round/retry");
    })
    .post("/improvements/apply", async (c) => {
      const input = applyImprovementsSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success)
        return c.json(invalid("反映する改善案と差分のハッシュを指定してください。"), 400);
      return forward("/improvements/apply", input.data);
    })
    .post("/improvements/apply/:runId/messages", async (c) => {
      const parsed = failureMessageSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json(invalid("メッセージを書いてください。"), 400);
      if (parsed.data.body.trim() === "")
        return c.json(invalid("メッセージを書いてください。"), 400);
      if (Array.from(parsed.data.body).length > 2000)
        return c.json(invalid("メッセージは 2,000 文字までにしてください。"), 400);
      return forward(`/improvements/apply/${encodeURIComponent(c.req.param("runId"))}/messages`, {
        body: parsed.data.body,
      });
    })
    .post("/improvements/apply/:runId/close", (c) =>
      forward(`/improvements/apply/${encodeURIComponent(c.req.param("runId"))}/close`),
    )
    .post("/improvements/:id/adopt", async (c) => {
      const input = adoptImprovementSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json(invalid("採用するかどうかを真偽で指定してください。"), 400);
      return forward(`/improvements/${encodeURIComponent(c.req.param("id"))}/adopt`, input.data);
    })
    .post("/improvements/:id/reject", async (c) => {
      const value = validatedItemText(await c.req.json().catch(() => null), "reason");
      if ("error" in value) return c.json(invalid(value.error), 400);
      return forward(`/improvements/${encodeURIComponent(c.req.param("id"))}/reject`, {
        reason: value.value,
      });
    })
    .post("/improvement-items/:id/comments", async (c) => {
      const value = validatedCommentInput(await c.req.json().catch(() => null));
      if ("error" in value) return c.json(invalid(value.error), 400);
      return forward(`/improvement-items/${encodeURIComponent(c.req.param("id"))}/comments`, {
        body: value.value.body,
        quote: value.value.quote,
      });
    })
    .get("/improvement-items/:id/file", async (c) => {
      const result = await deps.read.file(c.req.param("id"));
      if (result.kind === "not_found")
        return c.json({ error: improvementErrors.itemNotFound }, 404);
      if (result.kind === "failed")
        return c.json(
          {
            error: {
              code: "internal",
              message: "ファイル全体を読み込めませんでした",
            },
          },
          500,
        );
      return c.json(result.file);
    })
    .get("/improvements/progress", (c) => c.json(deps.progress()))
    .get("/improvements/unconsumed-conversations", (c) => c.json({ count: deps.unconsumed() }))
    .get("/improvements/:id", async (c) => {
      const detail = await deps.read.detail(c.req.param("id"));
      return detail ? c.json(detail) : c.json({ error: improvementErrors.notFound }, 404);
    });
}
