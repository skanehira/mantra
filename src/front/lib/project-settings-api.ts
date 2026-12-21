import type { ProjectWorkspaceMove } from "../../shared/api/workspaces";
import { z } from "zod";
import { skillCandidatesSchema } from "../../shared/api/skill-candidates";
import { agentModelsSchema, type Agent, type ApiProvider } from "../../shared/agent";
import {
  pathCandidatesSchema,
  projectRegistrationResponseSchema,
  projectRemovalResponseSchema,
  projectSettingsSchema,
  projectSettingsRevisionHeader,
  type ProjectPatchRequest,
} from "../../shared/api/project";

const errorMessage = z.object({ error: z.object({ message: z.string() }) });
const json = (method: "PUT" | "POST" | "PATCH", body: object): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const projectPath = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

export class ProjectSettingsRequestError extends Error {
  readonly status: number;
  readonly settingsRevision?: number;
  constructor(status: number, message: string, revision: string | null) {
    super(message);
    this.status = status;
    if (revision !== null && /^\d+$/.test(revision)) this.settingsRevision = Number(revision);
  }
}

export function createProjectSettingsApi(fetcher: typeof fetch, active = () => true) {
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    fallback: string,
    init?: RequestInit,
  ): Promise<T> {
    const response = await fetcher(path, init);
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new ProjectSettingsRequestError(
        response.status,
        errorMessage.safeParse(data).data?.error.message ?? fallback,
        response.headers.get(projectSettingsRevisionHeader),
      );
    return schema.parse(data);
  }
  return {
    active,
    get: (id: string) =>
      request(projectPath(id), projectSettingsSchema, "プロジェクトの設定を読み込めませんでした"),
    models: (agent: Agent, apiProvider?: ApiProvider) =>
      request(
        `/api/agents/${agent}/models${apiProvider === undefined ? "" : `?apiProvider=${encodeURIComponent(apiProvider)}`}`,
        agentModelsSchema,
        "モデルの一覧を読み込めませんでした",
      ),
    register: (path: string, workspaceId?: string) =>
      request(
        "/api/projects",
        projectRegistrationResponseSchema,
        "プロジェクトを登録できませんでした",
        json("POST", { path, workspaceId }),
      ),
    pathCandidates: (directory: string) =>
      request(
        `/api/path-candidates?directory=${encodeURIComponent(directory)}`,
        pathCandidatesSchema,
        "パスの候補を読み込めませんでした",
      ),
    skillCandidates: (projectId?: string) =>
      request(
        projectId === undefined
          ? "/api/skill-candidates"
          : `/api/skill-candidates?projectId=${encodeURIComponent(projectId)}`,
        skillCandidatesSchema,
        "スキルの候補を読み込めませんでした",
      ),
    update: (id: string, patch: ProjectPatchRequest | ProjectWorkspaceMove) =>
      request(
        projectPath(id),
        projectSettingsSchema,
        "プロジェクトの設定を保存できませんでした",
        json("PATCH", patch),
      ),
    remove: (id: string) =>
      request(
        projectPath(id),
        projectRemovalResponseSchema,
        "プロジェクトの登録を解除できませんでした",
        { method: "DELETE" },
      ),
  };
}

export type ProjectSettingsApi = ReturnType<typeof createProjectSettingsApi>;
