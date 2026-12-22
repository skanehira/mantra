import { browserPromptShell } from "../buffer/prompt-shell-client";
import { ulid } from "ulid";
import type { WorkspaceDisplay, WorkspaceStore } from "./workspaces/store";
import { BufferController } from "../buffer/controller";
import { browserClipboard } from "../buffer/clipboard";
import { isThreadRight } from "../buffer/right-window";
import { PositionStore } from "../buffer/position-store";
import { openRoute, parseRoute, screenMemoryKey, type Route } from "./routes";
import { z } from "zod";
import { rightViews } from "./right-views";
const historyState = z.object({
  workspaceId: z.string().optional(),
  revision: z.number().optional(),
  mantraDepth: z.number().int().nonnegative(),
  mantraEntry: z.string().optional(),
  splitId: z.string().optional(),
});
export function openWebLink(browser: Window, url: string) {
  browser.open(url, "_blank", "noopener,noreferrer");
}
const mainViews = new Set(["file", "grep", "files", "changes"]);
const opensMain = (route: Route) =>
  ((route.kind === "conversation" || route.kind === "project") &&
    mainViews.has(route.view ?? "")) ||
  route.kind === "stats" ||
  (route.kind === "conversation" && !route.view && !!route.query);
const sideAvailable = (route: Route, positions: PositionStore) =>
  route.kind === "conversation" &&
  !route.view &&
  !!route.id &&
  positions.sideFile(route.id) !== null;
function resolveActive(
  active: string,
  route: Route,
  controller: BufferController,
  positions: PositionStore,
): string {
  if (active === "main") return "main";
  if (active === "right") return controller.right.current ? "right" : "main";
  if (active === "tree") return controller.snapshot().treeOpen ? "tree" : "main";
  if (active === "side") return sideAvailable(route, positions) ? "side" : "main";
  return "main";
}
export function applyScreenOpen(
  controller: BufferController,
  url: string,
  preferMemory = false,
): void {
  const route = parseRoute(url);
  const destination =
    route.kind === "conversation" && route.view
      ? route.view
      : route.kind === "project" && route.view
        ? `project-${route.view}`
        : route.kind;
  const key = screenMemoryKey(url);
  const memory = controller.positions.screen(key);
  const previousActive = controller.snapshot().active;
  const opensMainView = !preferMemory && opensMain(route);
  if (memory) {
    controller.right.restore(memory.right);
    const active = opensMainView
      ? "main"
      : resolveActive(memory.active, route, controller, controller.positions);
    controller.applyScreen(url, active);
  } else {
    controller.right.navigate(destination, route.id ?? "");
    const inherited = resolveActive(previousActive, route, controller, controller.positions);
    controller.applyScreen(url, opensMainView ? "main" : inherited);
  }
  if (route.kind === "conversation" && route.id && route.thread && (!preferMemory || !memory)) {
    const current = controller.right.current;
    if (
      !(
        current &&
        isThreadRight(current) &&
        current.target === route.thread &&
        current.parent === route.id
      )
    )
      controller.openRight({ view: "thread", target: route.thread, parent: route.id });
  }
}

export function watchWorkspaceHistory(
  browser: Window,
  store: WorkspaceStore,
  waiting: () => boolean,
) {
  const open = () =>
    store.open(
      browser.location.pathname + browser.location.search,
      historyState.safeParse(browser.history.state).data ?? {},
    );
  const pop = () => {
    if (waiting()) void open();
  };
  browser.addEventListener("popstate", pop);
  return { open, stop: () => browser.removeEventListener("popstate", pop) };
}
export function createBrowserController(
  browser: Window & { WebSocket: typeof WebSocket },
  open: (route: Route) => void,
  workspace?: {
    id: string;
    reset: boolean;
    revision?: number;
    initial?: Pick<
      WorkspaceDisplay,
      "url" | "history" | "pushHistory" | "notification" | "switcher"
    >;
    navigate: WorkspaceStore["navigate"];
    rememberView?: WorkspaceStore["rememberView"];
    replaceView?: WorkspaceStore["replaceView"];
  },
): { controller: BufferController; dispose: () => void } {
  const positions = new PositionStore(
    browser.sessionStorage,
    {
      schedule: (fn, ms) => {
        const id = browser.setTimeout(fn, ms);
        return () => browser.clearTimeout(id);
      },
    },
    workspace,
  );
  let active = true;
  const initial = workspace?.initial
    ? workspace.initial.history
    : historyState.safeParse(browser.history.state).data;
  const newEntry = (url: string) => (parseRoute(url).kind === "settings" ? ulid() : undefined);
  const initialUrl = workspace?.initial?.url ?? browser.location.pathname + browser.location.search;
  const initialEntry = initial?.mantraEntry ?? newEntry(initialUrl);
  const opened = workspace?.initial;
  const overList =
    !!opened?.notification?.opened || (!!opened?.switcher?.opened && opened.url !== "/");
  let depth = initial?.mantraDepth ?? Number(overList);
  const stateFor = (entry?: string, mantraDepth = depth, splitId?: string) => ({
    mantraDepth,
    ...(workspace ? { workspaceId: workspace.id } : {}),
    ...(workspace?.revision ? { revision: workspace.revision } : {}),
    ...(entry === undefined ? {} : { mantraEntry: entry }),
    ...(splitId === undefined ? {} : { splitId }),
  });
  const writeHistory = (
    url: string | undefined,
    state: ReturnType<typeof stateFor>,
    push: boolean,
  ) => {
    if (push) browser.history.pushState(state, "", url);
    else browser.history.replaceState(state, "", url);
  };
  const controller = new BufferController({
    promptShell: browserPromptShell(browser),
    positions,
    rightViews,
    url: initialUrl,
    entry: initialEntry,
    newEntry,
    now: () => browser.performance.now(),
    openLink: (url) => openWebLink(browser, url),
    navigate(destination, entry, replace) {
      if (!active) return;
      const push = !replace;
      const preferMemory = controller.options.restoringPosition === true;
      const splitId = controller.snapshot().splitId;
      const state = stateFor(entry, depth + Number(push), splitId);
      const show = (url: string) => {
        if (!active) return;
        const permitted = destination === url;
        if (!permitted) controller.changeScreen(url);
        const history = permitted
          ? state
          : stateFor(undefined, depth, controller.snapshot().splitId);
        depth = history.mantraDepth;
        writeHistory(url, history, permitted && push);
        workspace?.rememberView?.(url, history);
        display(url, history.mantraEntry, preferMemory);
      };
      if (workspace) return workspace.navigate(destination, show, undefined, { push, state });
      show(destination);
    },
    replaceViewUrl(url, entry, splitId) {
      if (!active) return;
      const id = splitId ?? controller.snapshot().splitId;
      const history = stateFor(entry, depth, id);
      if (workspace?.replaceView?.(url, history) === false) return;
      browser.history.replaceState(history, "", url);
      if (splitId !== undefined) openRoute(url, open, entry);
    },
    back() {
      if (!active || depth === 0) return false;
      controller.beginNavigation();
      browser.history.back();
      return true;
    },
  });
  controller.options.clipboard = browserClipboard(
    browser.document,
    browser.navigator,
    browser.isSecureContext,
    controller.notify,
  );
  if (overList)
    browser.history.replaceState(stateFor(undefined, 0, controller.snapshot().splitId), "", "/");
  writeHistory(
    workspace?.initial?.url,
    stateFor(initialEntry, depth, controller.snapshot().splitId),
    overList || !!workspace?.initial?.pushHistory,
  );
  const display = (url: string, entry?: string, preferMemory = false) => {
    applyScreenOpen(controller, url, preferMemory);
    openRoute(url, open, entry);
  };
  const pop = () => {
    controller.beginNavigation();
    const state = historyState.safeParse(browser.history.state).data;
    depth = state?.mantraDepth ?? 0;
    const url = `${browser.location.pathname}${browser.location.search}`;
    const show = (next: string) => {
      if (!active) return;
      const entry = next === url ? (state?.mantraEntry ?? newEntry(next)) : undefined;
      controller.restoreHistoryUrl(next, entry, state?.splitId);
      const history = stateFor(entry, depth, controller.snapshot().splitId);
      browser.history.replaceState(history, "", next);
      workspace?.rememberView?.(next, history);
      display(next, entry, true);
      controller.finishScreenOpen();
    };
    if (workspace) void workspace.navigate(url, show, state ?? {});
    else show(url);
  };
  browser.addEventListener("pagehide", positions.flush);
  browser.addEventListener("popstate", pop);
  display(initialUrl, initialEntry, initial?.mantraDepth !== undefined);
  return {
    controller,
    dispose() {
      active = false;
      browser.removeEventListener("pagehide", positions.flush);
      browser.removeEventListener("popstate", pop);
      positions.flush();
    },
  };
}
