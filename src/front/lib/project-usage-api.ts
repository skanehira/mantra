import { z } from "zod";
import { usageResponseSchema } from "../../shared/api/usage";

const problem = z.object({ error: z.object({ message: z.string() }) });

export function createProjectUsageApi(fetcher: typeof fetch) {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetcher(path, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new Error(
        problem.safeParse(body).data?.error.message ?? "データを読み込めませんでした。",
      );
    return body;
  };
  return {
    usage: async () => usageResponseSchema.parse(await request("/api/usage")),
  };
}
