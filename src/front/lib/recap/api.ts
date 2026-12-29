import { createConversationRequest } from "../conversation/api";
import type { ReadBody } from "./read-tracking";
export type RecapApi = {
  read(id: string, body: ReadBody, keepalive: boolean): Promise<void>;
};
export function createRecapApi(fetcher: typeof fetch): RecapApi {
  const request = createConversationRequest(fetcher);
  return {
    read: (id, body, keepalive) =>
      request<void>(
        `/conversations/${encodeURIComponent(id)}/read`,
        "POST",
        body,
        undefined,
        undefined,
        { keepalive },
      ),
  };
}
