import { agentSchema, apiProviderSchema } from "../../../../shared/agent";
import { Hono, type Context } from "hono";
import { err, type Result } from "neverthrow";
import { z, type ZodError } from "zod";
import {
  projectOrderInputSchema,
  projectOrderInvalidMessage,
  projectOrderSaveFailureMessage,
  projectPatchSchema,
  projectRegistrationSchema,
  projectSettingsRevisionHeader,
} from "../../../../shared/api/project";
import type { ProjectDependencies, ProjectError } from "../domain/project-settings";
import { reorderProjects } from "../usecase/reorder-projects";
import { getProject } from "../usecase/get-project";
import { listPathCandidates } from "../usecase/list-path-candidates";
import { registerProject } from "../usecase/register-project";
import { unregisterProject } from "../usecase/unregister-project";
import {
  allWorkspacesId,
  createWorkspaceSchema,
  moveProjectSchema,
  workspaceIdSchema,
  workspaceTargetSchema,
} from "../../../../shared/api/workspaces";
import {
  containsTarget,
  createWorkspace,
  deleteWorkspace,
  workspaceProjects,
} from "../usecase/workspaces";
import { moveProject, updateProject } from "../usecase/update-project";

const status = {
  invalid_input: 400,
  not_found: 404,
  conflict: 409,
  internal: 500,
  runner_unavailable: 503,
} as const;
const fieldReasons = new Map<string, string>([
  ["workspaceId", "ワークスペースを選び直してください。"],
  ["path", "登録するパスは文字列で指定してください。"],
  ["name", "プロジェクト名は文字列で指定してください。"],
  ["agent", "エージェントは claude、codex のいずれかを指定してください。"],
  [
    "expectedAgent",
    "モデルを選んだときのエージェントは claude、codex のいずれかを指定してください。",
  ],
  ["modelApiProvider", "モデルを選んだときの接続先を確認してください。"],
  ["expectedResolvedAgent", "エージェントの実効値を確認してください。"],
  ["expectedResolvedApiProvider", "接続先の実効値を確認してください。"],
  ["apiProvider", "API プロバイダーを選び直してください。"],
  ["expectedApiProvider", "モデルを選んだときの API プロバイダーを確認してください。"],
  [
    "model",
    "モデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字か、未指定を表す null で指定してください。",
  ],
  [
    "permissionMode",
    "許可の扱いは bypassPermissions、acceptEdits、default のいずれかを指定してください。",
  ],
  ["defaultBranch", "既定ブランチは空でない文字列で指定してください。"],
]);

function invalidInput(error: ZodError): ProjectError {
  const issue = error.issues[0];
  const field = issue?.path[0];
  const reason = typeof field === "string" ? fieldReasons.get(field) : undefined;
  return {
    code: "invalid_input",
    message:
      reason ??
      (issue?.code === "unrecognized_keys"
        ? "API で指定できる項目だけを送ってください。"
        : "要求の本文は JSON オブジェクトで指定してください。"),
  };
}
const respond = <T extends object>(
  c: Context,
  result: Result<T, ProjectError>,
  success: 200 | 201 = 200,
) =>
  result.isOk()
    ? c.json(result.value, success)
    : c.json({ error: result.error }, status[result.error.code]);
export function createProjectRoutes(deps: ProjectDependencies) {
  const app = new Hono();
  app.onError((_error, c) =>
    c.json(
      {
        error: {
          code: "internal",
          message: "プロジェクトの操作に失敗しました。もう一度操作してください。",
        },
      },
      500,
    ),
  );
  app.get("/workspaces", (c) => c.json({ workspaces: deps.workspaces.list() }));
  app.post("/workspaces", async (c) => {
    const parsed = createWorkspaceSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message: "制御文字を含めず、1〜40 文字で名前を入力してください。",
          },
        },
        400,
      );
    return respond(c, createWorkspace(parsed.data.name, deps), 201);
  });
  app.get("/workspaces/:id/projects", (c) => {
    const id = workspaceIdSchema.safeParse(c.req.param("id"));
    if (!id.success)
      return c.json(
        { error: { code: "invalid_input", message: "移動元を選び直してください。" } },
        400,
      );
    return respond(c, workspaceProjects(id.data, deps));
  });
  app.delete("/workspaces/:id", async (c) => {
    const id = workspaceIdSchema.safeParse(c.req.param("id"));
    if (!id.success)
      return c.json(
        {
          error: { code: "invalid_input", message: "削除するワークスペースを選び直してください。" },
        },
        400,
      );
    const result = await deleteWorkspace(id.data, deps);
    return result.isOk()
      ? c.body(null, 204)
      : c.json({ error: result.error }, status[result.error.code]);
  });
  app.get("/workspaces/:id/contains", (c) => {
    const id = workspaceIdSchema.or(z.literal(allWorkspacesId)).safeParse(c.req.param("id"));
    const target = workspaceTargetSchema.safeParse(c.req.query());
    if (!id.success || !target.success)
      return c.json(
        {
          error: {
            code: "invalid_input",
            message: "確認するワークスペースと対象を指定してください。",
          },
        },
        400,
      );
    return respond(c, containsTarget(id.data, target.data, deps));
  });
  app.post("/projects", async (c) => {
    const parsed = projectRegistrationSchema.safeParse(await c.req.json().catch(() => undefined));
    const result = parsed.success
      ? await registerProject(parsed.data, deps)
      : err(invalidInput(parsed.error));
    return respond(c, result, result.isOk() && !result.value.restored ? 201 : 200);
  });
  app.get("/path-candidates", async (c) =>
    respond(c, await listPathCandidates(c.req.query("directory") ?? "", deps)),
  );
  app.get("/agents/:agent/models", async (c) => {
    const parsed = agentSchema.safeParse(c.req.param("agent"));
    if (!parsed.success)
      return c.json(
        { error: { code: "not_found", message: "エージェントが見つかりません。" } },
        404,
      );
    const rawProvider = c.req.query("apiProvider");
    let apiProvider: z.infer<typeof apiProviderSchema> | undefined;
    if (rawProvider !== undefined) {
      const provider = apiProviderSchema.safeParse(rawProvider);
      if (!provider.success || parsed.data !== "claude")
        return c.json(
          { error: { code: "invalid_input", message: "API プロバイダーを確認してください。" } },
          400,
        );
      apiProvider = provider.data;
    }
    return deps.models(parsed.data, apiProvider);
  });
  app.put("/projects/order", async (c) => {
    const parsed = projectOrderInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: { code: "invalid_input", message: projectOrderInvalidMessage } }, 400);
    try {
      return respond(c, await reorderProjects(parsed.data.projectIds, deps));
    } catch {
      return c.json({ error: { code: "internal", message: projectOrderSaveFailureMessage } }, 500);
    }
  });
  app.get("/projects/:id", (c) => {
    const result = getProject(c.req.param("id"), deps);
    if (result.isOk()) return respond(c, result);
    const { settingsRevision, ...error } = result.error;
    if (settingsRevision !== undefined)
      c.header(projectSettingsRevisionHeader, String(settingsRevision));
    return respond(c, err(error));
  });
  app.patch("/projects/:id", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const move = moveProjectSchema.safeParse(body);
    if (move.success) return respond(c, await moveProject(c.req.param("id"), move.data, deps));
    const parsed = projectPatchSchema.safeParse(body);
    return respond(
      c,
      parsed.success
        ? await updateProject(c.req.param("id"), parsed.data, deps)
        : err(invalidInput(parsed.error)),
    );
  });
  app.delete("/projects/:id", async (c) =>
    respond(c, await unregisterProject(c.req.param("id"), deps)),
  );
  return app;
}
