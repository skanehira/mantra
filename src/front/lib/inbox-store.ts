import { z } from "zod";
import { errorResponseSchema } from "../../shared/api";
import {
  projectOrderResponseSchema,
  projectOrderSaveFailureMessage,
} from "../../shared/api/project";
import {
  inboxResponseSchema,
  projectsResponseSchema,
  type ColumnName,
  type InboxResponse,
  type ProjectsResponse,
} from "../../shared/inbox/schema";
import {
  boardColumnsInputSchema,
  boardColumnsSaveFailureMessage,
} from "../../shared/settings/board-columns";
import type { ServerMessage } from "../../shared/ws";

export type BoardQuery = { project?: string; closed: boolean };
export type InboxApi = {
  inbox: (query: BoardQuery) => Promise<InboxResponse>;
  projects: () => Promise<ProjectsResponse>;
  saveBoardColumns: (columns: ColumnName[]) => Promise<{ columns: ColumnName[] }>;
  saveProjectOrder: (projectIds: string[]) => Promise<{ projectIds: string[] }>;
};
type Failure = { code: string; message: string };
type QueuedRefresh = { after: Promise<void>; promise: Promise<void> };
export class InboxApiError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function createInboxApi(
  fetcher: typeof fetch,
  deadline = () => AbortSignal.timeout(10_000),
): InboxApi {
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    init?: { method: "GET" | "PUT"; body?: unknown },
  ): Promise<T> {
    const signal = deadline();
    try {
      const response = await fetcher(path, {
        method: init?.method ?? "GET",
        cache: "no-store",
        signal,
        ...(init?.body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(init.body),
            }),
      });
      if (!response.ok) {
        const failure = errorResponseSchema.safeParse(await response.json().catch(() => null));
        throw new InboxApiError(
          failure.success ? failure.data.error.code : "network_error",
          failure.success
            ? failure.data.error.message
            : "一覧を取得できませんでした。再読み込みしてください。",
          response.status,
        );
      }
      return schema.parse(await response.json());
    } catch (error) {
      if (signal.aborted) throw new InboxApiError("timeout", "一覧の取得がタイムアウトしました。");
      throw error;
    }
  }
  return {
    inbox: ({ project, closed }) => {
      const query = new URLSearchParams({
        ...(project === undefined ? {} : { project }),
        ...(closed ? { closed: "all" } : {}),
      }).toString();
      return request(`/api/inbox${query ? `?${query}` : ""}`, inboxResponseSchema);
    },
    projects: () => request("/api/projects", projectsResponseSchema),
    saveBoardColumns: (columns) =>
      request("/api/settings/board-columns", boardColumnsInputSchema, {
        method: "PUT",
        body: { columns },
      }),
    saveProjectOrder: (projectIds) =>
      request("/api/projects/order", projectOrderResponseSchema, {
        method: "PUT",
        body: { projectIds },
      }),
  };
}
export type TabVisibility = {
  visible(): boolean;
  subscribe(listener: (visible: boolean) => void): () => void;
};
export type InboxEnvironment = {
  now(): number;
  schedule(callback: () => void, ms: number): () => void;
  storage: Pick<Storage, "getItem" | "setItem">;
  visibility?: TabVisibility;
};
const pollInterval = 5000;
export type ListingSnapshot<T> = {
  data: T | null;
  error: Failure | null;
  loading: boolean;
  now: number;
};
export class ListingResource<T> {
  private state: ListingSnapshot<T>;
  private listeners = new Set<() => void>();
  private pending: Promise<void> | null = null;
  private queuedRefresh: QueuedRefresh | null = null;
  private changed = false;
  private changedWaiting: Promise<void> | null = null;
  private cancelChange?: () => void;
  private lastStartedAt = -Infinity;
  private cancelClock?: () => void;
  private cancelPoll?: () => void;
  private polledRead = false;
  private stopVisibility?: () => void;
  private fetchData: () => Promise<T>;
  private env: InboxEnvironment;
  private onData?: (data: T) => void;
  private retryOnError: boolean;
  private liveElapsed?: (data: T | null) => boolean;
  private retries = 0;
  private disposed = false;
  constructor(
    fetchData: () => Promise<T>,
    env: InboxEnvironment,
    {
      onData,
      retryOnError = onData !== undefined,
      liveElapsed,
    }: {
      onData?: (data: T) => void;
      retryOnError?: boolean;
      liveElapsed?: (data: T | null) => boolean;
    } = {},
  ) {
    this.fetchData = fetchData;
    this.env = env;
    this.onData = onData;
    this.retryOnError = retryOnError;
    this.liveElapsed = liveElapsed;
    this.state = { data: null, error: null, loading: true, now: env.now() };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    const first = this.listeners.size === 0;
    this.listeners.add(listener);
    if (first) {
      this.stopVisibility = this.env.visibility?.subscribe((visible) => {
        if (visible) void this.refresh();
        else this.stopPolling();
      });
      void this.refresh();
      this.tick();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.cancelClock?.();
        this.stopVisibility?.();
        this.stopVisibility = undefined;
        this.stopPolling();
      }
      if (!this.active()) {
        this.cancelChange?.();
        this.cancelChange = undefined;
        this.changed = false;
      }
    };
  };
  active() {
    return !this.disposed && (this.listeners.size > 0 || this.onData !== undefined);
  }
  private publish(patch: Partial<ListingSnapshot<T>>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private tick() {
    this.cancelClock?.();
    const delay = this.liveElapsed?.(this.state.data) ? 1000 : 30000;
    this.cancelClock = this.env.schedule(() => {
      this.publish({ now: this.env.now() });
      if (this.listeners.size > 0) this.tick();
    }, delay);
  }
  private stopPolling() {
    this.cancelPoll?.();
    this.cancelPoll = undefined;
  }
  private schedulePoll() {
    this.stopPolling();
    if (this.listeners.size === 0 || this.env.visibility?.visible() !== true) return;
    this.cancelPoll = this.env.schedule(() => {
      this.cancelPoll = undefined;
      const waiting = this.pending;
      if (waiting === null) void this.request(true);
      else
        void waiting.then(() => {
          if (this.pending === null && this.cancelPoll === undefined) this.schedulePoll();
        });
    }, pollInterval);
  }
  invalidate() {
    if (!this.active()) return;
    this.retries = 2;
    this.changed = true;
    this.scheduleChange(1000);
  }
  private scheduleChange(delay: number) {
    if (!this.changed || this.cancelChange || this.changedWaiting) return;
    this.cancelChange = this.env.schedule(
      () => {
        this.cancelChange = undefined;
        if (!this.changed || !this.active()) return;
        if (this.pending) {
          const waiting = this.pending;
          this.changedWaiting = waiting;
          void waiting.then(() => {
            if (this.changedWaiting === waiting) this.changedWaiting = null;
            this.scheduleChange(0);
          });
        } else if (this.env.now() < this.lastStartedAt + 1000) {
          this.scheduleChange(this.lastStartedAt + 1000 - this.env.now());
        } else void this.request();
      },
      Math.max(delay, this.lastStartedAt + 1000 - this.env.now()),
    );
  }
  refresh(): Promise<void> {
    if (!this.active()) return Promise.resolve();
    this.retries = 2;
    if (!this.pending) return this.request();
    if (this.queuedRefresh?.after === this.pending) return this.queuedRefresh.promise;
    const queued: QueuedRefresh = {
      after: this.pending,
      promise: this.pending
        .then(async () => {
          if (this.active()) await this.request();
        })
        .finally(() => {
          if (this.queuedRefresh === queued) this.queuedRefresh = null;
        }),
    };
    this.queuedRefresh = queued;
    return queued.promise;
  }
  load = (): Promise<void> => this.queuedRefresh?.promise ?? this.request();
  readByPoll = () => this.polledRead;
  private request(polled = false): Promise<void> {
    if (this.pending) return this.pending;
    this.polledRead = polled;
    this.lastStartedAt = this.env.now();
    this.schedulePoll();
    this.changed = false;
    this.cancelChange?.();
    this.cancelChange = undefined;
    this.publish({ loading: this.state.data === null });
    this.pending = this.fetchData()
      .then(
        (data) => {
          if (this.disposed) return;
          this.publish({ data, error: null, loading: false, now: this.env.now() });
          if (this.listeners.size > 0 && this.liveElapsed?.(data)) this.tick();
          this.onData?.(data);
        },
        (error: unknown) => {
          if (this.disposed) return;
          this.publish({
            error: {
              code: error instanceof InboxApiError ? error.code : "network_error",
              message:
                error instanceof Error
                  ? error.message
                  : "一覧を取得できませんでした。再読み込みしてください。",
            },
            loading: false,
          });
          if (
            this.retryOnError &&
            !this.changed &&
            this.queuedRefresh?.after !== this.pending &&
            this.retries > 0 &&
            (error instanceof TypeError ||
              (error instanceof InboxApiError &&
                (error.code === "timeout" || (error.status ?? 0) >= 500)))
          ) {
            this.retries--;
            this.changed = true;
            this.scheduleChange(0);
          }
        },
      )
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
  dispose() {
    this.disposed = true;
    this.cancelClock?.();
    this.stopVisibility?.();
    this.stopPolling();
    this.cancelChange?.();
    this.changed = false;
    this.listeners.clear();
  }
}

const HOME = "home";

function hasMergingCard(data: InboxResponse | null): boolean {
  return (
    data?.columns.some((column) => column.cards.some((card) => card.merge?.state === "merging")) ??
    false
  );
}
export class InboxStore {
  readonly inbox: ListingResource<InboxResponse>;
  readonly projects: ListingResource<ProjectsResponse>;
  private boards = new Map<string, ListingResource<InboxResponse>>();
  private expanded = new Map<string, boolean>();
  private api: InboxApi;
  private env: InboxEnvironment;
  private runner = true;
  private runnerListeners = new Set<() => void>();
  constructor(
    api: InboxApi,
    env: InboxEnvironment,
    onProjectsData?: (data: ProjectsResponse) => void,
  ) {
    this.api = api;
    this.env = env;
    this.inbox = new ListingResource(() => api.inbox({ closed: this.isExpanded(HOME) }), env, {
      retryOnError: onProjectsData !== undefined,
      liveElapsed: (data) => hasMergingCard(data),
    });
    this.projects = new ListingResource(api.projects, env, { onData: onProjectsData });
  }
  board(id: string) {
    let resource = this.boards.get(id);
    if (!resource) {
      resource = new ListingResource(
        () => this.api.inbox({ project: id, closed: this.isExpanded(id) }),
        this.env,
        { liveElapsed: (data) => hasMergingCard(data) },
      );
      this.boards.set(id, resource);
    }
    return resource;
  }
  private storageKey(id: string) {
    return `mantra:board:${id}:expanded`;
  }
  private isExpanded(id: string): boolean {
    let value = this.expanded.get(id);
    if (value === undefined) {
      try {
        value = this.env.storage.getItem(this.storageKey(id)) === "true";
      } catch {
        value = false;
      }
      this.expanded.set(id, value);
    }
    return value;
  }
  async expandClosed(id?: string) {
    const key = id ?? HOME;
    this.expanded.set(key, true);
    try {
      this.env.storage.setItem(this.storageKey(key), "true");
    } catch {}
    await (id === undefined ? this.inbox : this.board(id)).refresh();
  }
  receive = (message: ServerMessage) => {
    if (message.topic === "app" && message.type === "runner") {
      if (this.runner !== message.payload.connected) {
        this.runner = message.payload.connected;
        this.runnerListeners.forEach((listener) => listener());
      }
      return;
    }
    if (message.topic === "app" && message.type === "schedule_changed") {
      this.inbox.invalidate();
      this.projects.invalidate();
      for (const resource of this.boards.values()) resource.invalidate();
      void this.reload();
      return;
    }
    if (message.topic !== "inbox" || message.type !== "changed") return;
    this.inbox.invalidate();
    this.projects.invalidate();
    for (const id of message.payload.project_ids ?? []) this.boards.get(id)?.invalidate();
  };
  runnerConnected = () => this.runner;
  subscribeRunner = (listener: () => void) => {
    this.runnerListeners.add(listener);
    return () => {
      this.runnerListeners.delete(listener);
    };
  };
  reload = async () => {
    await Promise.all(
      [this.inbox, this.projects, ...this.boards.values()]
        .filter((resource) => resource.active())
        .map((resource) => resource.refresh()),
    );
  };
  private async saveOrder<T>(call: () => Promise<T>, fallback: string): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw new Error(
        error instanceof InboxApiError && error.status !== undefined ? error.message : fallback,
      );
    }
  }
  async saveBoardColumns(columns: ColumnName[]) {
    await this.saveOrder(() => this.api.saveBoardColumns(columns), boardColumnsSaveFailureMessage);
    await this.reload();
  }
  async saveProjectOrder(projectIds: string[]) {
    await this.saveOrder(
      () => this.api.saveProjectOrder(projectIds),
      projectOrderSaveFailureMessage,
    );
    await this.reload();
  }
  dispose() {
    for (const resource of [this.inbox, this.projects, ...this.boards.values()]) resource.dispose();
    this.runnerListeners.clear();
  }
}
