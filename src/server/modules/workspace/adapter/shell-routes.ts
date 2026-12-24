import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Result } from "neverthrow";
import { shellCompleteRequestSchema } from "../../../../shared/api/command-shell";
import type { TerminalError } from "../domain/terminal-ports";
import {
  listShellCommands,
  listShellDirectory,
  type ShellCandidatesDependencies,
} from "../usecase/shell-candidates";
import { completeShell } from "../usecase/shell-completion";

const status = { invalid_input: 400, not_found: 404, conflict: 409, internal: 500 } as const;

function respond<T>(c: Context, result: Result<T, TerminalError>) {
  if (result.isErr()) return c.json({ error: result.error }, status[result.error.code]);
  return c.json(result.value);
}

const entityId = z.string().min(1, "実行先の指定を読み取れませんでした。").nullable();
const targetQuerySchema = z
  .object({
    projectId: entityId,
    conversationId: entityId,
    worktreeId: entityId,
  })
  .refine(
    ({ projectId, conversationId, worktreeId }) =>
      projectId !== null || (conversationId === null && worktreeId === null),
    { message: "プロジェクトを渡さないときは、worktree と会話も渡せません" },
  );

function optionalQuery(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

export function createShellRoutes(deps: ShellCandidatesDependencies): Hono {
  const app = new Hono();
  app.get("/shell/commands", async (c) => respond(c, await listShellCommands(deps)));
  app.get("/shell/directory", async (c) => {
    const target = targetQuerySchema.safeParse({
      projectId: optionalQuery(c.req.query("projectId")),
      conversationId: optionalQuery(c.req.query("conversationId")),
      worktreeId: optionalQuery(c.req.query("worktreeId")),
    });
    if (!target.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message: target.error.issues[0]?.message ?? "実行先の指定を読み取れませんでした。",
          },
        },
        400,
      );
    return respond(
      c,
      await listShellDirectory({ target: target.data, path: c.req.query("path") ?? "" }, deps),
    );
  });
  app.post("/shell/complete", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "invalid_input", message: "補完の要求を読み取れませんでした。" } },
        400,
      );
    }
    const parsed = shellCompleteRequestSchema.safeParse(body);
    if (!parsed.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message: parsed.error.issues[0]?.message ?? "補完の要求を読み取れませんでした。",
          },
        },
        400,
      );
    const { projectId, conversationId, worktreeId, text } = parsed.data;
    return respond(
      c,
      await completeShell(
        { target: { projectId, conversationId, worktreeId }, text },
        deps,
        c.req.raw.signal,
      ),
    );
  });
  return app;
}
