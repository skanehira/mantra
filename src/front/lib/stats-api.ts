import { z } from "zod";
import {
  statsAggregateResponseSchema,
  statsResponseSchema,
  type StatsResponse,
} from "../../shared/api/stats";
import { workspaceProjectsSchema, workspacesSchema } from "../../shared/api/workspaces";
import type { StatsConditions } from "../pages/stats/stats-state";
import { statsQuery } from "./routes";

const problem = z.object({ error: z.object({ message: z.string() }) });

export type StatsWorkspace = { id: string; name: string; projects: { id: string; name: string }[] };
export type StatsApi = {
  stats(conditions: StatsConditions): Promise<StatsResponse>;
  aggregate(): Promise<void>;
  workspaces(): Promise<StatsWorkspace[]>;
};

export function createStatsApi(fetcher: typeof fetch): StatsApi {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetcher(path, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new Error(
        problem.safeParse(body).data?.error.message ?? "統計を読み込めませんでした。",
      );
    return body;
  };
  return {
    stats: async (conditions) =>
      statsResponseSchema.parse(await request(`/api/stats?${statsQuery(conditions)}`)),
    async aggregate() {
      statsAggregateResponseSchema.parse(await request("/api/stats/aggregate", { method: "POST" }));
    },
    async workspaces() {
      const { workspaces } = workspacesSchema.parse(await request("/api/workspaces"));
      return Promise.all(
        workspaces.map(async ({ id, name }) => ({
          id,
          name,
          projects: workspaceProjectsSchema.parse(
            await request(`/api/workspaces/${encodeURIComponent(id)}/projects`),
          ).projects,
        })),
      );
    },
  };
}
