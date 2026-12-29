import { z } from "zod";
import {
  closeApplyResponseSchema,
  improvementFileSchema,
  improvementQuoteSchema,
  improvementSchema,
  improvementsProgressSchema,
  improvementsResponseSchema,
  unconsumedConversationsSchema,
  type ImprovementComment,
  type Improvement,
  type ImprovementFile,
  type ImprovementsProgress,
  type ImprovementsResponse,
} from "../../shared/api/improvements";
import {
  initialUnconsumedState,
  unconsumedTransition,
  type UnconsumedEvent,
  type UnconsumedState,
} from "./improvements-unconsumed-state";
import type { ImprovementView } from "../../shared/settings/improvement";
import { settingsSchema } from "../../shared/settings/settings-schema";
import type { ServerMessage } from "../../shared/ws";

const problem = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.object({ ids: z.array(z.string()) }).optional(),
  }),
});

export class ImprovementApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const commentSchema = z.object({
  comment: z.object({
    id: z.string(),
    author: z.enum(["developer", "ai"]),
    body: z.string(),
    quote: improvementQuoteSchema.nullable(),
    changedDiff: z.boolean(),
    failed: z.boolean(),
    createdAt: z.number(),
  }),
});

const messageSchema = z.object({
  message: z.object({
    id: z.string(),
    author: z.enum(["developer", "ai"]),
    body: z.string(),
    changedDiff: z.boolean(),
    failed: z.boolean(),
    createdAt: z.number(),
  }),
});

export function createImprovementsApi(fetcher: typeof fetch) {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetcher(path, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = problem.safeParse(body).data?.error;
      throw new ImprovementApiError(
        response.status,
        error?.code ?? "internal",
        error?.message ?? "改善案を読み込めませんでした。",
      );
    }
    return body;
  };
  const post = (path: string, body?: unknown) =>
    request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  const itemUrl = (id: string) => `/api/improvement-items/${encodeURIComponent(id)}`;
  const improvementUrl = (id: string) => `/api/improvements/${encodeURIComponent(id)}`;
  return {
    list: async (): Promise<ImprovementsResponse> =>
      improvementsResponseSchema.parse(await request("/api/improvements")),
    detail: async (id: string): Promise<Improvement> =>
      improvementSchema.parse(await request(`/api/improvements/${encodeURIComponent(id)}`)),
    progress: async (): Promise<ImprovementsProgress> =>
      improvementsProgressSchema.parse(await request("/api/improvements/progress")),
    unconsumedConversations: async () =>
      unconsumedConversationsSchema.parse(
        await request("/api/improvements/unconsumed-conversations"),
      ),
    adopt: async (improvementId: string, adopted: boolean) =>
      (await post(`${improvementUrl(improvementId)}/adopt`, { adopted })) as {
        state: "adopted" | "open";
      },
    reject: async (improvementId: string, reason: string) =>
      (await post(`${improvementUrl(improvementId)}/reject`, { reason })) as { state: "rejected" },
    comment: async (itemId: string, body: string): Promise<{ comment: ImprovementComment }> =>
      commentSchema.parse(await post(`${itemUrl(itemId)}/comments`, { body })),
    file: async (itemId: string): Promise<ImprovementFile> =>
      improvementFileSchema.parse(await request(`${itemUrl(itemId)}/file`)),
    apply: async (
      improvements: readonly { improvementId: string; diffHash: string }[],
      retryRunId?: string,
    ) =>
      (await post("/api/improvements/apply", {
        improvements,
        ...(retryRunId ? { retryRunId } : {}),
      })) as { runId: string; state: "applying" },
    failureMessage: async (
      runId: string,
      body: string,
    ): Promise<{ message: z.infer<typeof messageSchema>["message"] }> =>
      messageSchema.parse(
        await post(`/api/improvements/apply/${encodeURIComponent(runId)}/messages`, { body }),
      ),
    closeApply: async (runId: string) =>
      closeApplyResponseSchema.parse(
        await request(`/api/improvements/apply/${encodeURIComponent(runId)}/close`, {
          method: "POST",
        }),
      ),
    round: async (pickLimit?: number) =>
      (await post(
        "/api/improvements/round",
        pickLimit === undefined ? undefined : { pickLimit },
      )) as unknown,
    retry: async () => (await post("/api/improvements/round/retry")) as unknown,
    settings: async () => settingsSchema.parse(await request("/api/settings")).improvement,
  };
}
export type ImprovementsApi = ReturnType<typeof createImprovementsApi>;

export function reviewCount(improvements: readonly Pick<Improvement, "state">[]) {
  return improvements.filter((item) => item.state === "open").length;
}

type Subscribe = (topic: string, receive: (message?: ServerMessage) => void) => () => void;

export type ImprovementsSnapshot = {
  data: ImprovementsResponse | null;
  error: string | null;
  round: ImprovementView | null;
};

export function createImprovementsStore(deps: {
  api: Pick<ImprovementsApi, "list" | "settings">;
  subscribe: Subscribe;
}) {
  let state: ImprovementsSnapshot = { data: null, error: null, round: null };
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  let listRequest = 0;
  let roundRequest = 0;
  const set = (next: Partial<ImprovementsSnapshot>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  const message = (error: unknown) =>
    error instanceof Error ? error.message : "改善案を読み込めませんでした。";
  async function loadList() {
    const id = ++listRequest;
    try {
      const data = await deps.api.list();
      if (id !== listRequest) return;
      set({ data, error: null });
    } catch (error) {
      if (id === listRequest) set({ error: message(error) });
    }
  }
  async function loadRound() {
    const id = ++roundRequest;
    const before = state.round?.state.running;
    try {
      const round = await deps.api.settings();
      if (id !== roundRequest) return;
      set({ round });
      if (before && !round.state.running) void loadList();
    } catch {
      return;
    }
  }
  async function reload() {
    await Promise.all([loadList(), loadRound()]);
  }
  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (stops.length === 0) {
        stops = [
          deps.subscribe("improvements", () => void loadList()),
          deps.subscribe("app", (received) => {
            if (!received || received.type === "settings_changed") void loadRound();
          }),
        ];
        void reload();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stops.forEach((stop) => stop());
          stops = [];
        }
      };
    },
    reload,
    reloadList: loadList,
    reloadRound: loadRound,
  };
}
export type ImprovementsStore = ReturnType<typeof createImprovementsStore>;

export function createUnconsumedConversationsStore(deps: {
  api: Pick<ImprovementsApi, "unconsumedConversations">;
  subscribe: Subscribe;
}) {
  let state: UnconsumedState = initialUnconsumedState;
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  const dispatch = (event: UnconsumedEvent) => {
    const result = unconsumedTransition(state, event);
    state = result.state;
    listeners.forEach((listener) => listener());
    for (const effect of result.effects) {
      if (effect.type !== "request") continue;
      const request = effect.request;
      deps.api.unconsumedConversations().then(
        (response) => dispatch({ type: "response", request, count: response.count }),
        () => dispatch({ type: "failure" }),
      );
    }
  };
  return {
    snapshot: () => state,
    dispatch,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (stops.length === 0) {
        stops = [
          deps.subscribe("improvements", () => dispatch({ type: "externalUpdate" })),
          deps.subscribe("app", (message) => {
            if (!message || message.type === "settings_changed")
              dispatch({ type: "externalUpdate" });
          }),
          deps.subscribe("inbox", () => dispatch({ type: "externalUpdate" })),
        ];
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stops.forEach((stop) => stop());
          stops = [];
        }
      };
    },
  };
}
export type UnconsumedConversationsStore = ReturnType<typeof createUnconsumedConversationsStore>;
