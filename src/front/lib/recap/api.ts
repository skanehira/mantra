import { ConversationApiError } from "../conversation/api";
import type { ReadBody } from "./read-tracking";
export type RecapApi = {
  read(id: string, body: ReadBody, keepalive: boolean): Promise<void>;
};
export function createRecapApi(fetcher: typeof fetch): RecapApi {
  return {
    read: async (id, body, keepalive) => {
      const response = await fetcher(`/api/conversations/${encodeURIComponent(id)}/read`, {
        method: "POST",
        keepalive,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const value = (await response.json()) as { error: { code: string; message: string } };
        throw new ConversationApiError(response.status, value.error.code, value.error.message);
      }
    },
  };
}
