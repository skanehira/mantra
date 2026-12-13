import { useState } from "react";
import useSWR, { type Cache, unstable_serialize, useSWRConfig } from "swr";
import { ConversationApiError } from "../../lib/conversation/api";
import { IssueApiError } from "../../pages/issue/issue-api";
import { notFoundMessage } from "../parts";

const activeRequests = new WeakMap<Cache, Map<string, symbol>>();

function beginRequest(cache: Cache, key: string[]) {
  const requests = activeRequests.get(cache) ?? new Map<string, symbol>();
  activeRequests.set(cache, requests);
  const id = unstable_serialize(key);
  const token = Symbol();
  requests.set(id, token);
  const isCurrent = () => requests.get(id) === token;
  return {
    isCurrent,
    finish() {
      if (isCurrent()) requests.delete(id);
    },
  };
}

export function useScreenData<T>(
  key: string[],
  load: () => Promise<T>,
  review?: { assigned: string | undefined; owner: (value: T) => string | null },
) {
  const assigned = review?.assigned;
  const { cache } = useSWRConfig();
  const { data, error, mutate } = useSWR(
    review ? [...key, assigned ?? ""] : key,
    async (requestKey) => {
      const request = beginRequest(cache, requestKey);
      try {
        return { value: await load(), assigned };
      } catch (error) {
        if (error instanceof ConversationApiError || error instanceof IssueApiError) {
          if (error.code === "not_found") return { failure: notFoundMessage, assigned };
          if (
            key[0] === "phone-file" &&
            (error.code === "conflict" || error.code === "invalid_input")
          )
            return {
              failure: error.message,
              invalidPath: error.code === "invalid_input",
              assigned,
            };
        }
        if (!request.isCurrent()) return undefined;
        throw error;
      } finally {
        request.finish();
      }
    },
    { keepPreviousData: !!review },
  );
  const sameTarget =
    !review ||
    data?.assigned === assigned ||
    (data?.value && review.owner(data.value) === assigned);
  const [failedDetail, setFailedDetail] = useState<typeof data>();
  const stale = !!error || (sameTarget && data?.assigned !== assigned && failedDetail === data);
  const failed = review && sameTarget && stale ? data : undefined;
  if (failed !== failedDetail) setFailedDetail(failed);
  return {
    stale,
    data: sameTarget ? data?.value : undefined,
    failure: sameTarget ? data?.failure : undefined,
    invalidPath: data?.invalidPath,
    error,
    mutate,
  };
}
