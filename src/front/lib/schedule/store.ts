import type { ServerMessage } from "../../../shared/ws";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import { systemTimeZone } from "../../../shared/schedule/occurrence";
import type { ScheduleApi } from "./api";

export type ScheduleListState = {
  tasks: ScheduleTaskView[] | null;
  loading: boolean;
  error: string | null;
  timeZone: string;
};

export type ScheduleStore = {
  snapshot: () => ScheduleListState;
  subscribe: (listener: () => void) => () => void;
  load: () => Promise<void>;
  setTasks: (tasks: ScheduleTaskView[]) => void;
};

export function createScheduleStore(options: {
  api: ScheduleApi;
  subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
}): ScheduleStore {
  let state: ScheduleListState = {
    tasks: null,
    loading: true,
    error: null,
    timeZone: systemTimeZone(),
  };
  let loaded = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const update = (patch: Partial<ScheduleListState>) => {
    state = { ...state, ...patch };
    emit();
  };
  const load = async (): Promise<void> => {
    const current = ++generation;
    update({ loading: true, error: null });
    try {
      const [tasks, timeZone] = await Promise.all([
        options.api.list(),
        loaded ? Promise.resolve(state.timeZone) : options.api.timeZone(),
      ]);
      if (current !== generation) return;
      loaded = true;
      update({ tasks, timeZone, loading: false, error: null });
    } catch (error) {
      if (current !== generation) return;
      update({
        loading: false,
        error: error instanceof Error ? error.message : "定期タスクを読み込めませんでした。",
      });
    }
  };
  let stop: (() => void) | undefined;
  const start = () => {
    if (stop) return;
    const off = options.subscribeChanges?.("app", (message) => {
      if (!message || message.type === "schedule_changed") void load();
    });
    stop = () => {
      off?.();
      stop = undefined;
    };
    void load();
  };
  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop?.();
      };
    },
    load,
    setTasks(tasks) {
      update({ tasks, loading: false, error: null });
    },
  };
}
