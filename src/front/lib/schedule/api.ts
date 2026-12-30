import { z } from "zod";
import { meResponseSchema } from "../../../shared/api";
import {
  agentModelsSchema,
  type Agent,
  type AgentModels,
  type ApiProvider,
} from "../../../shared/agent";
import {
  scheduleClearEndedResponseSchema,
  scheduleDeleteResponseSchema,
  scheduleDeliveriesResponseSchema,
  scheduleConversationTaskResponseSchema,
  scheduleDetailResponseSchema,
  scheduleEditConversationResponseSchema,
  scheduleListResponseSchema,
  scheduleProjectsResponseSchema,
  scheduleRunResponseSchema,
  scheduleTaskViewSchema,
  type ScheduleApiError as ApiErrorBody,
  type ScheduleDeliveryView,
  type ScheduleTaskView,
} from "../../../shared/schedule/api";
import { systemTimeZone } from "../../../shared/schedule/occurrence";
import type { CreateScheduleTaskBody, PatchScheduleTaskBody } from "../../../shared/schedule/api";

const problem = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z
      .object({
        reason: z.string().optional(),
        availableAt: z.number().optional(),
      })
      .optional(),
  }),
});

export class ScheduleApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorBody["details"];
  constructor(status: number, code: string, message: string, details?: ApiErrorBody["details"]) {
    super(message);
    this.name = "ScheduleApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ScheduleProject = {
  id: string;
  name: string;
  resolvedAgent?: Agent;
  resolvedApiProvider?: ApiProvider | null;
  resolvedModel?: string | null;
};
export function createScheduleApi(fetcher: typeof fetch) {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetcher(path, init);
    } catch {
      throw new ScheduleApiError(
        0,
        "network",
        "サーバーにつながりません。少し待ってからお試しください。",
      );
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = problem.safeParse(body).data?.error;
      throw new ScheduleApiError(
        response.status,
        error?.code ?? "internal",
        error?.message ?? "定期タスクを操作できませんでした。もう一度お試しください。",
        error?.details,
      );
    }
    return body;
  };
  const send = (method: string, path: string, body: unknown) =>
    request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const taskUrl = (id: string) => `/api/schedule/tasks/${encodeURIComponent(id)}`;
  return {
    list: async (): Promise<ScheduleTaskView[]> => {
      return scheduleListResponseSchema.parse(await request("/api/schedule/tasks")).tasks;
    },
    get: async (id: string): Promise<ScheduleTaskView> => {
      return scheduleDetailResponseSchema.parse(await request(taskUrl(id))).task;
    },
    deliveries: async (
      id: string,
      options: { limit?: number; before?: number } = {},
    ): Promise<{
      deliveries: ScheduleDeliveryView[];
      hasMore: boolean;
      historyPruned: boolean;
    }> => {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      if (options.before !== undefined) params.set("before", String(options.before));
      const query = params.size ? `?${params}` : "";
      return scheduleDeliveriesResponseSchema.parse(
        await request(`${taskUrl(id)}/deliveries${query}`),
      );
    },
    create: async (input: CreateScheduleTaskBody): Promise<ScheduleTaskView> => {
      return scheduleTaskViewSchema.parse(
        scheduleDetailResponseSchema.parse(await send("POST", "/api/schedule/tasks", input)).task,
      );
    },
    patch: async (id: string, input: PatchScheduleTaskBody): Promise<ScheduleTaskView> => {
      return scheduleDetailResponseSchema.parse(await send("PATCH", taskUrl(id), input)).task;
    },
    run: async (
      id: string,
      expectedRevision: number,
    ): Promise<{ conversationId: string; conversationTitle: string; deliveredAt: number }> => {
      return scheduleRunResponseSchema.parse(
        await send("POST", `${taskUrl(id)}/run`, { expected_revision: expectedRevision }),
      );
    },
    remove: async (
      id: string,
      expectedRevision: number,
    ): Promise<{ id: string; deleted: true }> => {
      return scheduleDeleteResponseSchema.parse(
        await send("DELETE", taskUrl(id), { expected_revision: expectedRevision }),
      );
    },
    clearEnded: async (): Promise<{ deleted: number }> => {
      return scheduleClearEndedResponseSchema.parse(
        await send("POST", "/api/schedule/tasks/clear-ended", {}),
      );
    },
    editConversation: async (id: string): Promise<{ conversationId: string; created: boolean }> => {
      return scheduleEditConversationResponseSchema.parse(
        await send("POST", `${taskUrl(id)}/edit-conversation`, {}),
      );
    },
    taskForConversation: async (conversationId: string): Promise<ScheduleTaskView | null> => {
      try {
        return scheduleConversationTaskResponseSchema.parse(
          await request(`/api/schedule/conversations/${encodeURIComponent(conversationId)}/task`),
        ).task;
      } catch (error) {
        if (error instanceof ScheduleApiError && error.status === 404) return null;
        throw error;
      }
    },
    timeZone: async (): Promise<string> => {
      try {
        const body = meResponseSchema.parse(await request("/api/me"));
        return body.timeZone ?? systemTimeZone();
      } catch {
        return systemTimeZone();
      }
    },
    projects: async (): Promise<ScheduleProject[]> => {
      const body = scheduleProjectsResponseSchema.parse(await request("/api/schedule/projects"));
      return body.projects.map((project) => ({
        id: project.id,
        name: project.name,
        resolvedAgent: project.resolvedAgent,
        resolvedApiProvider: project.resolvedApiProvider,
        resolvedModel: project.resolvedModel,
      }));
    },
    models: async (agent: Agent, apiProvider?: ApiProvider): Promise<AgentModels> => {
      const query =
        apiProvider === undefined ? "" : `?apiProvider=${encodeURIComponent(apiProvider)}`;
      return agentModelsSchema.parse(
        await request(`/api/agents/${encodeURIComponent(agent)}/models${query}`),
      );
    },
  };
}

export type ScheduleApi = ReturnType<typeof createScheduleApi>;
