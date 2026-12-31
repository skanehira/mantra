import type { SaveReadInput } from "../../../shared/recap/api";
import { createConversationRequest } from "../conversation/api";
export type RecapApi = {
  read(id: string, body: SaveReadInput, keepalive: boolean): Promise<void>;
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
