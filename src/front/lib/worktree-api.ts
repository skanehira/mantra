import { worktreeListSchema } from "../../shared/api/worktree";
import { terminalOpenedSchema, type OpenTerminalInput } from "../../shared/api/terminal";
import { createConversationRequest, ConversationApiError } from "./conversation/api";

const trees = (project: string) => `/projects/${encodeURIComponent(project)}/worktrees`;
export function createWorktreeApi(fetcher: typeof fetch) {
  const request = createConversationRequest(fetcher);
  return {
    list: async (project: string, signal?: AbortSignal) =>
      worktreeListSchema.parse(await request(trees(project), "GET", undefined, undefined, signal))
        .worktrees,
    openTerminal: async (input: OpenTerminalInput) =>
      terminalOpenedSchema.parse(await request("/terminals", "POST", input)),
    endTerminal: (id: string) =>
      request<undefined>(`/terminals/${encodeURIComponent(id)}`, "DELETE"),
    terminalExists: async (id: string, signal: AbortSignal) => {
      const response = await fetcher(`/api/terminals/${encodeURIComponent(id)}`, {
        method: "HEAD",
        cache: "no-store",
        signal,
      });
      if (response.status === 404) return false;
      if (response.status === 204) return true;
      throw new ConversationApiError(
        response.status,
        "network_error",
        "ターミナルにつながりません",
      );
    },
  };
}

export type WorktreeApi = ReturnType<typeof createWorktreeApi>;
