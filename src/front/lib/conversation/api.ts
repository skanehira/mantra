import { z } from "zod";
import { agentModelsSchema, type Agent, type ApiProvider } from "../../../shared/agent";
import { eventSchema } from "../../../shared/events";
import type { ConversationApi, Event, MessageResult } from "./types";
import {
  backgroundCommandOutputSchema,
  backgroundCommandStopSchema,
  conversationCommandsSchema,
  conversationDirectorySchema,
  conversationEventsPageSchema,
  conversationSnapshotSchema,
  conversationStatusResultSchema,
  mergeConversationResultSchema,
  prMergeConversationResultSchema,
  worktreeRetryResultSchema,
  sendMessageResponseSchema,
  deliveredMessageSequenceHeader,
  deliveredMessageRetractableHeader,
} from "../../../shared/conversation/api";
import { errorResponseSchema } from "../../../shared/api";
import { filesResponseSchema } from "../../../shared/files";
import { projectSettingsSchema } from "../../../shared/api/project";

const previewDetail = z.object({
  conversation: z.object({ cwd: z.string(), lastSeq: z.number().int().nonnegative() }),
});
const previewPage = z.object({
  events: z.array(
    eventSchema.and(z.object({ seq: z.number().int().positive(), createdAt: z.number() })),
  ),
  hasMore: z.boolean(),
});

export class ConversationApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export function createConversationRequest(fetcher: typeof fetch) {
  return async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    read?: (response: Response) => T | Promise<T>,
    signal?: AbortSignal,
    options?: { keepalive?: boolean },
  ): Promise<T> {
    const response = await fetcher(`/api${path}`, {
      method,
      ...(signal && { signal }),
      ...(options?.keepalive === undefined ? {} : { keepalive: options.keepalive }),
      ...(body === undefined
        ? {}
        : body instanceof File
          ? { headers: { "Content-Type": body.type }, body }
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const parsed = errorResponseSchema.safeParse(await response.json().catch(() => undefined));
      const error = parsed.success
        ? parsed.data.error
        : {
            code: response.status === 404 ? "not_found" : "network_error",
            message:
              response.status === 404
                ? "開いた対象が見つかりません。一覧から選び直してください。"
                : "取得できませんでした。再読み込みしてください。",
          };
      throw new ConversationApiError(response.status, error.code, error.message, error.details);
    }
    if (read) return read(response);
    return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
  };
}

export function createConversationApi(fetcher: typeof fetch): ConversationApi {
  const request = createConversationRequest(fetcher);
  const path = (id: string) => `/conversations/${encodeURIComponent(id)}`;
  return {
    get: (id) =>
      request(path(id), "GET", undefined, async (response) =>
        conversationSnapshotSchema.parse(await response.json()),
      ),
    events: (id, range) => {
      const query = "before" in range ? `before=${range.before}` : `after=${range.after}`;
      return request(`${path(id)}/events?${query}&limit=2000`, "GET", undefined, async (response) =>
        conversationEventsPageSchema.parse(await response.json()),
      );
    },
    preview: async (id, signal) => {
      const url = path(id);
      const { conversation } = await request<{ conversation: { cwd: string; lastSeq: number } }>(
        url,
        "GET",
        undefined,
        async (response) => previewDetail.parse(await response.json()),
        signal,
      );
      const events: Event[] = [];
      let after = 0;
      while (after < conversation.lastSeq) {
        signal?.throwIfAborted();
        const page = await request<{
          events: Event[];
          hasMore: boolean;
        }>(
          `${url}/events?after=${after}&limit=2000`,
          "GET",
          undefined,
          async (response) => previewPage.parse(await response.json()),
          signal,
        );
        signal?.throwIfAborted();
        events.push(...page.events.filter(({ seq }) => seq <= conversation.lastSeq));
        const next = page.events.at(-1)?.seq;
        if (!page.hasMore || !next || next <= after) break;
        after = next;
      }
      return { id, cwd: conversation.cwd, events };
    },
    toolResultContent: (id, seq, signal) =>
      request(`${path(id)}/events/${seq}/content`, "GET", undefined, undefined, signal),
    projects: async () =>
      (await request<{ projects: Awaited<ReturnType<ConversationApi["projects"]>> }>("/projects"))
        .projects,
    start: (projectId, worktree) =>
      request("/conversations", "POST", {
        projectId,
        workspace: { kind: worktree ? "new_worktree" : "project" },
      }),
    models: async (agent: Agent, apiProvider?: ApiProvider) =>
      agentModelsSchema.parse(
        await request(
          `/agents/${encodeURIComponent(agent)}/models${apiProvider === undefined ? "" : `?apiProvider=${encodeURIComponent(apiProvider)}`}`,
        ),
      ),
    projectSettings: async (projectId: string) =>
      projectSettingsSchema.parse(await request(`/projects/${encodeURIComponent(projectId)}`)),
    switchAgent: (id, agent, expectedRevision, apiProvider, modelOverride) =>
      request(`${path(id)}/agent`, "PUT", { agent, expectedRevision, apiProvider, modelOverride }),
    renameTitle: (id, title) => request(`${path(id)}/title`, "PUT", { title }),
    setStatus: async (id, status) =>
      conversationStatusResultSchema.parse(
        await request<unknown>(`${path(id)}/status`, "PUT", { status }),
      ),
    merge: async (id) =>
      mergeConversationResultSchema.parse(await request<unknown>(`${path(id)}/merge`, "POST")),
    prMerge: async (id) =>
      prMergeConversationResultSchema.parse(await request<unknown>(`${path(id)}/pr-merge`, "POST")),
    retryWorktree: async (id) =>
      worktreeRetryResultSchema.parse(
        await request<unknown>(`${path(id)}/worktree/retry`, "POST", {}),
      ),
    send: (id, body) =>
      request(`${path(id)}/messages`, "POST", body, async (response) => {
        const result: MessageResult = sendMessageResponseSchema.parse(await response.json());
        if (result.result !== "delivered") return result;
        const seq = Number(response.headers.get(deliveredMessageSequenceHeader));
        const retractable = response.headers.get(deliveredMessageRetractableHeader);
        const date = Date.parse(response.headers.get("Date") ?? "");
        return {
          ...result,
          ...(Number.isSafeInteger(seq) && seq > 0 ? { deliveredSeq: seq } : {}),
          ...(retractable === null ? {} : { retractable: retractable === "true" }),
          ...(Number.isFinite(date) ? { responseDate: date } : {}),
        };
      }),
    retract: (id, clientMessageId, seq) =>
      request(
        `${path(id)}/messages/${encodeURIComponent(clientMessageId)}/retract${seq === undefined ? "" : `?seq=${seq}`}`,
        "POST",
      ),
    saveDraft: (id, body) => request(`${path(id)}/draft`, "PUT", body),
    saveAnswers: (id, questionSeq, answers) =>
      request(`${path(id)}/answers`, "PUT", { questionSeq, answers }),
    sendAnswers: (id, body) => request(`${path(id)}/answers/send`, "POST", body),
    cancelQuestion: (id) => request(`${path(id)}/questions/cancel`, "POST"),
    permission: (id, requestId, decision) =>
      request(`${path(id)}/permissions/${encodeURIComponent(requestId)}`, "POST", { decision }),
    stop: (id) => request(`${path(id)}/stop`, "POST"),
    stopBackgroundTask: async (id, taskId) =>
      backgroundCommandStopSchema.parse(
        await request<unknown>(
          `${path(id)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
          "POST",
        ),
      ),
    backgroundTaskOutput: async (id, taskId) =>
      backgroundCommandOutputSchema.parse(
        await request<unknown>(`${path(id)}/background-tasks/${encodeURIComponent(taskId)}/output`),
      ),
    resume: (id) => request(`${path(id)}/resume`, "POST"),
    editQueue: (id, item, body) =>
      request(`${path(id)}/queue/${encodeURIComponent(item)}`, "PATCH", body),
    deleteQueue: (id, item) => request(`${path(id)}/queue/${encodeURIComponent(item)}`, "DELETE"),
    sendStock: (id, input) => request(`${path(id)}/stock/send`, "POST", input),
    upload: (id, file) => request(`${path(id)}/images`, "POST", file),
    commands: async (id) =>
      conversationCommandsSchema.parse(await request<unknown>(`${path(id)}/commands`)),
    files: async (id) => {
      const { files, truncated } = filesResponseSchema.parse(
        await request<unknown>(`${path(id)}/files`),
      );
      return { files, truncated };
    },
    directory: async (id, directory) =>
      conversationDirectorySchema.parse(
        await request<unknown>(`${path(id)}/directory?path=${encodeURIComponent(directory)}`),
      ),
  };
}
