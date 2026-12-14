import { switcherResponseSchema, type SwitcherResponse } from "../../../shared/inbox/schema";
import { createConversationRequest } from "../conversation/api";

export function createSwitcherApi(fetcher: typeof fetch) {
  const request = createConversationRequest(fetcher);
  return {
    async load(signal: AbortSignal): Promise<SwitcherResponse> {
      return switcherResponseSchema.parse(
        await request("/switcher", "GET", undefined, undefined, signal),
      );
    },
  };
}
export type SwitcherApi = ReturnType<typeof createSwitcherApi>;
