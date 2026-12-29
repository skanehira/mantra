import type {
  EndedConversation,
  ListedConversation,
  ListedThread,
  ProjectConversations,
  RemainingSummary,
  SearchResult,
} from "../../../shared/lifecycle";
import { createConversationRequest } from "../conversation/api";

export type {
  EndedConversation,
  ListedConversation,
  ListedThread,
  ProjectConversations,
  RemainingSummary,
  SearchResult,
};

export type LifecycleApi = ReturnType<typeof createLifecycleApi>;

export function createLifecycleApi(fetcher: typeof fetch) {
  const request = createConversationRequest(fetcher);
  const conversation = (id: string) => "/conversations/" + encodeURIComponent(id);
  return {
    remaining: (id: string) => request<RemainingSummary>(conversation(id) + "/remaining"),
    complete: (id: string, stopIfWorking: boolean) =>
      request<EndedConversation>(conversation(id) + "/complete", "POST", { stopIfWorking }),
    withdraw: (id: string, stopIfWorking: boolean) =>
      request<EndedConversation>(conversation(id) + "/withdraw", "POST", { stopIfWorking }),
    remove: (id: string) => request<{ deleted: string[] }>(conversation(id), "DELETE"),
    projectConversations: (id: string, signal?: AbortSignal) =>
      request<ProjectConversations>(
        "/projects/" + encodeURIComponent(id) + "/conversations",
        "GET",
        undefined,
        undefined,
        signal,
      ),
    search: (query: string, signal?: AbortSignal) =>
      request<{ results: SearchResult[]; truncated: boolean }>(
        "/search?" + new URLSearchParams({ q: query }),
        "GET",
        undefined,
        undefined,
        signal,
      ),
  };
}
