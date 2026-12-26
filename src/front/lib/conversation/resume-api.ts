import { z } from "zod";
import {
  cliSessionHistorySchema,
  cliSessionListSchema,
  openedCliSessionSchema,
  type CliMessage,
  type OpenCliSession,
} from "../../../shared/conversation/cli-session";
import type { FixedAgent } from "../../../shared/agent";
import { createLifecycleApi } from "../lifecycle/api";
import { createWorktreeApi } from "../worktree-api";
import { createConversationApi, createConversationRequest } from "./api";
import type { ConversationHistory, Event } from "./types";

export type ResumePreview = ConversationHistory;
const projectList = z.object({ projects: z.array(z.object({ id: z.string(), name: z.string() })) });

const conversations = (id: string) => `/conversations/${encodeURIComponent(id)}`;
const sessions = (projectId: string, source: FixedAgent) =>
  `/projects/${encodeURIComponent(projectId)}/cli-sessions/${source}`;
const history = (projectId: string, source: FixedAgent, id: string) =>
  `${sessions(projectId, source)}/${encodeURIComponent(id)}`;

function cliEvents(messages: CliMessage[]): Event[] {
  return messages.map(({ role, text }, index) => ({
    seq: index + 1,
    createdAt: 0,
    ...(role === "user"
      ? { type: "user_message", payload: { text, origin: "developer", images: [] } }
      : { type: "assistant_text", payload: { text, parent_tool_use_id: null } }),
  }));
}

export function createResumeApi(fetcher: typeof fetch) {
  const request = createConversationRequest(fetcher);
  const conversationApi = createConversationApi(fetcher);
  const read = <T>(path: string, schema: z.ZodType<T>, signal: AbortSignal) =>
    request(
      path,
      "GET",
      undefined,
      async (response) => schema.parse(await response.json()),
      signal,
    );
  return {
    projects: async (signal: AbortSignal) =>
      (await read("/projects", projectList, signal)).projects,
    listMantra: createLifecycleApi(fetcher).projectConversations,
    listCli: (project: string, agent: FixedAgent, cursor: string | null, signal: AbortSignal) =>
      read(
        sessions(project, agent) + (cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`),
        cliSessionListSchema,
        signal,
      ),
    workspaces: createWorktreeApi(fetcher).list,
    previewMantra: (id: string, signal: AbortSignal): Promise<ResumePreview> =>
      conversationApi.preview(id, signal),
    async previewCli(
      project: string,
      agent: FixedAgent,
      id: string,
      signal: AbortSignal,
    ): Promise<ResumePreview> {
      const { messages } = await read(history(project, agent, id), cliSessionHistorySchema, signal);
      return { cwd: "", events: cliEvents(messages) };
    },
    toolResultContent: (id: string, seq: number, signal?: AbortSignal) =>
      request<{ content: string }>(
        `${conversations(id)}/events/${seq}/content`,
        "GET",
        undefined,
        undefined,
        signal,
      ),
    openCli: (project: string, agent: FixedAgent, id: string, input: OpenCliSession) =>
      request(history(project, agent, id) + "/open", "POST", input, async (response) =>
        openedCliSessionSchema.parse(await response.json()),
      ),
  };
}
export type ResumeApi = ReturnType<typeof createResumeApi>;
