import type { RunState } from "../../../shared/events";
import type { ClosedConversation, ClosingSummary } from "../../../shared/lifecycle";
import { createConversationRequest } from "../conversation/api";

export type ListedConversation = {
  id: string;
  title: string;
  runState: RunState;
  closedAt: number | null;
  lastActivityAt: number;
};

export type ProjectConversations = {
  conversations: (ListedConversation & { threads: ListedConversation[] })[];
};

export type SearchResult = { type: "conversation"; projectId: string } & ListedConversation &
  ({ kind: "chat" } | { kind: "thread"; parentId: string }) & { scheduleTaskCount?: number };

export type LifecycleApi = ReturnType<typeof createLifecycleApi>;

export function createLifecycleApi(fetcher: typeof fetch) {
  const request = createConversationRequest(fetcher);
  const conversation = (id: string) => "/conversations/" + encodeURIComponent(id);
  return {
    closingSummary: (id: string) => request<ClosingSummary>(conversation(id) + "/closing-summary"),
    close: (id: string, stopIfWorking: boolean) =>
      request<ClosedConversation>(conversation(id) + "/close", "POST", { stopIfWorking }),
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
