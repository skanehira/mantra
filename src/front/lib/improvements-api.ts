import { z } from "zod";
import {
  improvementDetailSchema,
  improvementsResponseSchema,
  type ImprovementDetail,
  type ImprovementItem,
} from "../../shared/api/improvements";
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
  readonly ids: string[];
  constructor(status: number, code: string, message: string, ids: string[] = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.ids = ids;
  }
}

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
        error?.details?.ids,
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
  const url = (id: string) => `/api/improvements/${encodeURIComponent(id)}`;
  return {
    list: async () =>
      improvementsResponseSchema.parse(await request("/api/improvements")).improvements,
    detail: async (id: string) => improvementDetailSchema.parse(await request(url(id))),
    apply: (id: string, headCommit: string | null) => post(`${url(id)}/apply`, { headCommit }),
    applyMany: (items: readonly { id: string; headCommit: string }[]) =>
      post("/api/improvements/apply", { items }),
    reject: (id: string, reason: string | null) => post(`${url(id)}/reject`, { reason }),
    regenerate: (id: string, note: string) => post(`${url(id)}/regenerate`, { note }),
    round: () => post("/api/improvements/round"),
    settings: async () => settingsSchema.parse(await request("/api/settings")).improvement,
  };
}
export type ImprovementsApi = ReturnType<typeof createImprovementsApi>;

export function reviewCount(items: readonly ImprovementItem[]) {
  return items.filter((item) => item.state === "open" || item.state === "failed").length;
}

type Subscribe = (topic: string, receive: (message?: ServerMessage) => void) => () => void;
export type DetailEntry =
  | { kind: "loading" }
  | { kind: "ready"; detail: ImprovementDetail }
  | { kind: "missing" }
  | { kind: "error"; message: string };
export type ImprovementsSnapshot = {
  items: ImprovementItem[] | null;
  listError: string | null;
  round: ImprovementView | null;
  selected: string | null;
  detail: DetailEntry | null;
};

export function createImprovementsStore(deps: {
  api: Pick<ImprovementsApi, "list" | "detail">;
  subscribe: Subscribe;
  settings?: () => Promise<ImprovementView>;
  selected?: string | null;
  autoSelect?: boolean;
  listedOnly?: boolean;
  missing?: () => void | Promise<void>;
}) {
  let state: ImprovementsSnapshot = {
    items: null,
    listError: null,
    round: null,
    selected: deps.selected ?? null,
    detail: deps.selected ? { kind: "loading" } : null,
  };
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  let listRequest = 0;
  let detailRequest = 0;
  let roundRequest = 0;
  let kept = new Set<string>();
  let keeping = new Set<string>();
  let opened = false;
  const watchers = new Set<(previous: ImprovementDetail, next: ImprovementDetail) => void>();
  const listWatchers = new Set<(items: ImprovementItem[]) => void>();
  const set = (next: Partial<ImprovementsSnapshot>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  const message = (error: unknown) =>
    error instanceof Error ? error.message : "改善案を読み込めませんでした。";
  async function loadList() {
    const id = ++listRequest;
    try {
      const loaded = await deps.api.list();
      if (id !== listRequest) return;
      const previous = state.items ?? [];
      const loadedIds = new Set(loaded.map((item) => item.id));
      const items = [...loaded];
      kept = new Set();
      previous.forEach((entry, index) => {
        const batch = keeping.has(entry.id);
        if (loadedIds.has(entry.id) || (!batch && entry.id !== state.selected)) return;
        kept.add(entry.id);
        items.splice(
          Math.min(index, items.length),
          0,
          batch ? { ...entry, state: "applied", error: null } : entry,
        );
      });
      set({ items, listError: null });
      listWatchers.forEach((watch) => watch(items));
      if (
        deps.listedOnly &&
        state.selected !== null &&
        !items.some((entry) => entry.id === state.selected)
      )
        await select(items[0]?.id ?? null);
      else if (deps.autoSelect && state.selected === null && items[0]) await select(items[0].id);
    } catch (error) {
      if (id === listRequest) set({ listError: message(error) });
    }
  }
  async function loadDetail(reveal = false) {
    const selected = state.selected;
    const id = ++detailRequest;
    if (!selected) return;
    try {
      const detail = await deps.api.detail(selected);
      if (id !== detailRequest || state.selected !== selected) return;
      const previous = state.detail?.kind === "ready" ? state.detail.detail : null;
      if (reveal && state.items && !state.items.some((item) => item.id === detail.id)) {
        kept.add(detail.id);
        set({ items: [...state.items, detail] });
      }
      set({ detail: { kind: "ready", detail } });
      if (previous?.id === detail.id) watchers.forEach((watch) => watch(previous, detail));
    } catch (error) {
      if (id !== detailRequest || state.selected !== selected) return;
      if (error instanceof ImprovementApiError && error.status === 404) {
        set({ detail: { kind: "missing" } });
        await deps.missing?.();
      } else set({ detail: { kind: "error", message: message(error) } });
    }
  }
  async function loadRound() {
    if (!deps.settings) return;
    const id = ++roundRequest;
    const before = state.round?.state.running;
    try {
      const round = await deps.settings();
      if (id !== roundRequest) return;
      set({ round });
      if (before && !round.state.running) void reload();
    } catch {
      return;
    }
  }
  function select(id: string | null, reveal = false) {
    if (state.selected === id) return Promise.resolve();
    const items = state.items?.filter((item) => !kept.has(item.id)) ?? null;
    kept = new Set();
    keeping = new Set();
    set({ selected: id, detail: id ? { kind: "loading" } : null, items });
    return loadDetail(reveal);
  }
  async function reload() {
    await Promise.all([loadList(), loadDetail()]);
  }
  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (stops.length === 0) {
        stops = [deps.subscribe("improvements", () => void reload())];
        const loaded = opened;
        opened = false;
        if (deps.settings)
          stops.push(
            deps.subscribe("app", (received) => {
              if (!received || received.type === "settings_changed") void loadRound();
            }),
          );
        if (!loaded) void reload();
        void loadRound();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stops.forEach((stop) => stop());
          stops = [];
        }
      };
    },
    select,
    open: () => {
      opened = true;
      return reload();
    },
    watch: (watcher: (previous: ImprovementDetail, next: ImprovementDetail) => void) => {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    watchList: (watcher: (items: ImprovementItem[]) => void) => {
      listWatchers.add(watcher);
      return () => {
        listWatchers.delete(watcher);
      };
    },
    keep: (ids: readonly string[]) => {
      keeping = new Set([...keeping, ...ids]);
    },
    reload,
    reloadRound: loadRound,
  };
}
export type ImprovementsStore = ReturnType<typeof createImprovementsStore>;
