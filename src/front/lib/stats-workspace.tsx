import type { ReadyScreen } from "../App";
import type { BufferController } from "../buffer/controller";
import {
  StatsPage,
  statsTitle,
  statsUrl,
  type StatsPlace,
  type StatsStore,
} from "../pages/stats/stats-page";
import {
  initialStatsState,
  statsTransition,
  type StatsConditions,
  type StatsEvent,
} from "../pages/stats/stats-state";
import { statsConditions } from "./routes";
import type { StatsApi } from "./stats-api";

type Place = { remembered: () => StatsPlace | null; remember: (place: StatsPlace) => void };

export function createStatsStore(deps: {
  api: Pick<StatsApi, "stats" | "aggregate">;
  conditions: StatsConditions;
  replaceUrl: (url: string) => void;
  left?: () => void;
  entered?: () => void;
}): StatsStore {
  let state = initialStatsState(deps.conditions);
  let left = false;
  const listeners = new Set<() => void>();
  const store: StatsStore = {
    left: () => left,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => state,
    dispatch(event: StatsEvent) {
      const next = statsTransition(state, event);
      state = next.state;
      if (event.type === "leave") {
        left = true;
        deps.left?.();
      }
      if (event.type === "back") {
        left = false;
        deps.entered?.();
      }
      for (const listener of listeners) listener();
      for (const effect of next.effects) {
        if (effect.type === "replaceUrl") deps.replaceUrl(statsUrl(effect.conditions));
        else if (effect.type === "aggregate")
          deps.api.aggregate().then(
            () => store.dispatch({ type: "response", request: effect.request, data: null }),
            () => store.dispatch({ type: "failure", request: effect.request }),
          );
        else
          deps.api.stats(effect.conditions).then(
            (data) => store.dispatch({ type: "response", request: effect.request, data }),
            () => store.dispatch({ type: "failure", request: effect.request }),
          );
      }
    },
  };
  return store;
}

export function createStatsScreens({
  controller,
  api,
  place,
}: {
  controller: BufferController;
  api: StatsApi;
  place: Place;
}) {
  let shown: StatsStore | null = null;
  const open = () => {
    if (shown) shown.dispatch({ type: "reopen" });
    else void controller.navigate("/stats");
  };
  return {
    open,
    register: () => controller.commands.register({ name: "stats", label: statsTitle, run: open }),
    async load(query: string | undefined): Promise<ReadyScreen> {
      const store = createStatsStore({
        api,
        conditions: statsConditions(query),
        replaceUrl: (url) => controller.replaceViewUrl(url),
        left: () => {
          if (shown === store) shown = null;
        },
        entered: () => {
          shown = store;
        },
      });
      shown = store;
      store.dispatch({ type: "open", conditions: store.snapshot().conditions });
      const workspaces = await api.workspaces().catch(() => []);
      return {
        kind: "ready",
        title: statsTitle,
        fullWindow: true,
        content: (
          <StatsPage controller={controller} store={store} workspaces={workspaces} place={place} />
        ),
      };
    },
  };
}
