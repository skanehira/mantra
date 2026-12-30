import { parseRoute } from "../lib/routes";

export type FileScope = { collection: "conversations" | "projects"; id: string };
export type PhoneScreen =
  | { kind: "inbox" }
  | { kind: "projects" }
  | { kind: "search"; query: string }
  | { kind: "project"; id: string }
  | {
      kind: "conversation";
      id: string;
      thread: string | null;
      tail: boolean;
      seq: number | null;
      scheduleNew: boolean;
    }
  | { kind: "files"; scope: FileScope; query: string }
  | { kind: "file"; scope: FileScope; path: string; line: number | null }
  | { kind: "improvements" }
  | { kind: "improvements-progress" }
  | { kind: "improvement"; id: string }
  | { kind: "schedule" }
  | { kind: "schedule-new" }
  | { kind: "schedule-task"; id: string; tab: "rules" | "records" }
  | { kind: "unavailable" };
export type PhoneTab = "inbox" | "projects" | "search" | "improvements" | "schedule";

export const tabUrls: Record<PhoneTab, string> = {
  inbox: "/",
  projects: "/?tab=projects",
  search: "/search",
  improvements: "/improvements",
  schedule: "/schedule",
};

function isTabScreen(url: string, tab: PhoneTab): boolean {
  const screen = phoneScreen(url);
  if (tab === "inbox") return screen.kind === "inbox";
  if (tab === "projects") return screen.kind === "projects";
  if (tab === "search") return screen.kind === "search";
  if (tab === "schedule") return screen.kind === "schedule";
  return screen.kind === "improvements" || screen.kind === "improvement";
}

export function phoneScreen(url: string): PhoneScreen {
  const route = parseRoute(url);
  const params = new URLSearchParams(route.query);
  const tail = params.get("tail") === "1";
  const seq =
    Number.isInteger(Number(params.get("seq"))) && params.has("seq")
      ? Number(params.get("seq"))
      : null;
  if (route.kind === "home")
    return route.tab === "projects" ? { kind: "projects" } : { kind: "inbox" };
  if (route.kind === "search") return { kind: "search", query: params.get("q") ?? "" };
  if (route.kind === "improvements")
    return route.view === "progress"
      ? { kind: "improvements-progress" }
      : route.id
        ? { kind: "improvement", id: route.id }
        : { kind: "improvements" };
  if (route.kind === "schedule") {
    if (route.view === "new") return { kind: "schedule-new" };
    if (route.id)
      return {
        kind: "schedule-task",
        id: route.id,
        tab: params.get("tab") === "records" ? "records" : "rules",
      };
    return { kind: "schedule" };
  }
  if (route.kind === "project" && route.id && !route.view) return { kind: "project", id: route.id };
  if (route.kind === "conversation" && route.id && !route.view)
    return {
      kind: "conversation",
      id: route.id,
      thread: route.thread ?? null,
      tail,
      seq,
      scheduleNew: params.get("schedule_new") === "1",
    };
  if ((route.kind === "project" || route.kind === "conversation") && route.id) {
    const scope: FileScope = {
      collection: route.kind === "project" ? "projects" : "conversations",
      id: route.id,
    };
    if (route.view === "files") return { kind: "files", scope, query: params.get("q") ?? "" };
    const path = params.get("path");
    if (route.view === "file" && path) {
      const line = Number(params.get("line"));
      return { kind: "file", scope, path, line: Number.isInteger(line) && line > 0 ? line : null };
    }
  }
  return { kind: "unavailable" };
}

export function parentUrl(url: string): string {
  const screen = phoneScreen(url);
  if (screen.kind === "improvement" || screen.kind === "improvements-progress")
    return "/improvements";
  if (screen.kind === "schedule-task" || screen.kind === "schedule-new") return "/schedule";
  return screen.kind === "conversation" && screen.thread
    ? `/conversations/${encodeURIComponent(screen.id)}`
    : "/";
}

export type PhoneOverlay =
  | { kind: "start"; project: string | null }
  | { kind: "timeline"; target: { kind: "conversation"; id: string } };

export type PhoneSheet =
  | "threads"
  | "more"
  | "conversation-settings"
  | "stock"
  | "status"
  | "close"
  | "add"
  | "skills"
  | "create"
  | "feedback"
  | "prompt"
  | "search-preview"
  | "schedule";

export type ViewerImage = { url: string; alt: string; description?: string };
export type ViewerKind = "diagram";
export type ViewerOpening = { images: readonly ViewerImage[]; index: number; kind?: ViewerKind };

export type PhoneNavigation = {
  current(this: void): string;
  overlay(this: void): PhoneOverlay | null;
  sheet(this: void): PhoneSheet | null;
  viewer(this: void): ViewerOpening | null;
  subscribe(this: void, listener: () => void): () => void;
  open(this: void, url: string, sheet?: PhoneSheet): void;
  openOverlay(this: void, overlay: PhoneOverlay): void;
  openSheet(this: void, sheet: PhoneSheet): void;
  closeSheet(this: void): void;
  openViewer(this: void, images: readonly ViewerImage[], index: number, kind?: ViewerKind): void;
  closeViewer(this: void): void;
  replace(this: void, url: string, options?: { focusInput: boolean }): void;
  replaceClosingSheet(this: void, url: string): void;
  takeInputFocus(this: void): boolean;
  back(this: void): void;
  home(this: void): void;
  returnToTab(this: void, tab: PhoneTab): void;
};

type HistoryWindow = Pick<
  Window,
  "location" | "history" | "addEventListener" | "removeEventListener"
>;

type Entry = {
  phoneDepth?: unknown;
  overlay?: PhoneOverlay;
  sheet?: PhoneSheet;
  sheetScope?: number;
  viewer?: number;
  load?: string;
  stacked?: boolean;
};

export function createHistoryNavigation(browser: HistoryWindow, load = ""): PhoneNavigation {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  type Pending = { replaceUrl?: string; after?: () => void };
  let pending: Pending | null = null;
  const queued: (() => void)[] = [];
  let focusInput = false;
  let promptOpen = false;
  let viewing: { token: number; opening: ViewerOpening } | null = null;
  let tokens = 0;
  const defer = (operation: () => void): boolean => {
    if (pending === null) return false;
    queued.push(operation);
    return true;
  };
  const flushQueued = () => {
    while (queued.length > 0 && pending === null) {
      const operation = queued.shift();
      operation?.();
    }
  };
  const popped = () => {
    focusInput = false;
    promptOpen = false;
    if (viewing && state().viewer !== viewing.token) viewing = null;
    const currentPending = pending;
    pending = null;
    if (currentPending?.replaceUrl !== undefined) replace(currentPending.replaceUrl);
    currentPending?.after?.();
    flushQueued();
    notify();
  };
  const state = (): Entry => (browser.history.state as Entry | null) ?? {};
  const depth = (): number => {
    const value = state().phoneDepth;
    return typeof value === "number" ? value : 0;
  };
  const current = () => `${browser.location.pathname}${browser.location.search}`;
  const live = () => state().load === load;
  const liveSheet = () => {
    const sheet = live() ? state().sheet : null;
    return sheet === "prompt" && !promptOpen ? null : (sheet ?? null);
  };
  const viewerOpen = () => viewing !== null && live() && state().viewer === viewing.token;
  const covering = () =>
    state().stacked === true &&
    (!live() || state().sheet !== undefined || (state().viewer !== undefined && !viewerOpen()));
  const replace = (url: string, options?: { focusInput: boolean }) => {
    browser.history.replaceState({ phoneDepth: depth() }, "", url);
    focusInput = options?.focusInput === true;
    notify();
  };
  const push = (next: Omit<Entry, "phoneDepth">, url: string) => {
    if (covering()) browser.history.replaceState({ ...next, phoneDepth: depth() }, "", url);
    else {
      if (liveSheet()) browser.history.replaceState({ phoneDepth: depth() }, "", current());
      browser.history.pushState({ ...next, phoneDepth: depth() + 1 }, "", url);
    }
    notify();
  };
  const goBack = (count: number, next: Pending, forceGo = false) => {
    pending = next;
    if (!forceGo && count === 1 && !next.after) browser.history.back();
    else browser.history.go(-count);
  };
  const openSheet = (sheet: PhoneSheet, sheetScope?: number) => {
    const replacing = liveSheet() !== null;
    promptOpen = sheet === "prompt";
    if (!replacing) push({ sheet, sheetScope, load, stacked: true }, current());
    else {
      browser.history.replaceState({ ...state(), sheet, sheetScope }, "", current());
      notify();
    }
  };
  const navigation: PhoneNavigation = {
    current,
    overlay: () => (live() ? (state().overlay ?? null) : null),
    sheet: liveSheet,
    subscribe: (listener) => {
      if (listeners.size === 0) browser.addEventListener("popstate", popped);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) browser.removeEventListener("popstate", popped);
      };
    },
    open: (url, sheet) => {
      if (defer(() => navigation.open(url, sheet))) return;
      promptOpen = sheet === "prompt";
      push(sheet ? { sheet, load } : {}, url);
    },
    openOverlay: (overlay) => {
      if (defer(() => navigation.openOverlay(overlay))) return;
      push({ overlay, load, stacked: true }, current());
    },
    openSheet: (sheet: PhoneSheet) => {
      if (defer(() => navigation.openSheet(sheet))) return;
      openSheet(sheet);
    },
    closeSheet: () => {
      if (defer(() => navigation.closeSheet())) return;
      if (!liveSheet()) return;
      promptOpen = false;
      if (state().stacked) goBack(1, {});
      else replace(current());
    },
    viewer: () => (viewerOpen() ? viewing!.opening : null),
    openViewer: (images, index, kind) => {
      if (defer(() => navigation.openViewer(images, index, kind))) return;
      tokens += 1;
      viewing = { token: tokens, opening: kind ? { images, index, kind } : { images, index } };
      push({ viewer: tokens, load, stacked: true }, current());
    },
    closeViewer: () => {
      if (defer(() => navigation.closeViewer())) return;
      if (!viewerOpen()) return;
      viewing = null;
      goBack(1, {});
      notify();
    },
    replace: (url, options) => {
      if (defer(() => navigation.replace(url, options))) return;
      replace(url, options);
    },
    replaceClosingSheet: (url) => {
      promptOpen = false;
      if (pending) {
        if (pending.replaceUrl !== undefined) {
          pending.replaceUrl = url;
          return;
        }
        if (defer(() => navigation.replaceClosingSheet(url))) return;
      }
      if (!liveSheet()) {
        replace(url);
        return;
      }
      if (state().stacked) goBack(1, { replaceUrl: url }, true);
      else replace(url);
    },
    takeInputFocus: () => {
      const taken = focusInput;
      focusInput = false;
      return taken;
    },
    back: () => {
      if (defer(() => navigation.back())) return;
      const skip = covering() ? 1 : 0;
      if (depth() > skip) goBack(1 + skip, {});
      else if (skip) goBack(1, { after: () => replace(parentUrl(current())) });
      else replace(parentUrl(current()));
    },
    home: () => {
      if (defer(() => navigation.home())) return;
      if (depth() === 0) replace("/");
      else
        goBack(depth(), {
          after: () => {
            if (current() !== "/") replace("/");
          },
        });
    },
    returnToTab: (tab) => {
      if (defer(() => navigation.returnToTab(tab))) return;
      const settle = () => {
        if (!isTabScreen(current(), tab)) replace(tabUrls[tab]);
      };
      if (depth() === 0) settle();
      else goBack(depth(), { after: settle });
    },
  };
  return navigation;
}
