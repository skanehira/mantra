import type { IssueView } from "../../shared/issue/schema";
import { parseRoute } from "../lib/routes";
import { assignedIssueConversation } from "../pages/issue/issue-head-lines";

export type FileScope = { collection: "conversations" | "projects"; id: string };
export type PhoneScreen =
  | { kind: "inbox" }
  | { kind: "projects" }
  | { kind: "search"; query: string }
  | { kind: "project"; id: string }
  | { kind: "conversation"; id: string; thread: string | null; tail: boolean; seq: number | null }
  | { kind: "issue"; id: string; tail: boolean; seq: number | null }
  | { kind: "issue-new"; project: string }
  | { kind: "files"; scope: FileScope; query: string }
  | { kind: "file"; scope: FileScope; path: string; line: number | null }
  | { kind: "improvements" }
  | { kind: "improvement"; id: string }
  | { kind: "unavailable" };
export type IssuePage = "state" | "design" | "diff" | "conversation" | "edit" | "unavailable";
export type IssueScreen = "design" | "diff" | "stopped" | "new" | "conversation" | "summary";
export type PhoneTab = "inbox" | "projects" | "search";

export const tabUrls: Record<PhoneTab, string> = {
  inbox: "/",
  projects: "/?tab=projects",
  search: "/search",
};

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
    return route.id ? { kind: "improvement", id: route.id } : { kind: "improvements" };
  if (route.kind === "project" && route.id && !route.view) return { kind: "project", id: route.id };
  if (route.kind === "conversation" && route.id && !route.view)
    return {
      kind: "conversation",
      id: route.id,
      thread: route.thread ?? null,
      tail,
      seq,
    };
  if (route.kind === "issue" && route.id) return { kind: "issue", id: route.id, tail, seq };
  if (route.kind === "project" && route.id && route.view === "issue-new")
    return { kind: "issue-new", project: route.id };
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

const issuePages = new Set<IssuePage>(["design", "diff", "conversation", "edit"]);

export function issuePage(url: string): IssuePage {
  const { view } = parseRoute(url);
  if (view === undefined) return "state";
  return issuePages.has(view as IssuePage) ? (view as IssuePage) : "unavailable";
}

const stoppedReasons = new Set(["usage_limit", "failed", "ci_failed", "dependency_withdrawn"]);

export function issueScreen(issue: IssueView): IssueScreen {
  if (issue.state === "design_review") return "design";
  if (issue.state === "draft") return "new";
  if (issue.state === "stopped" && issue.stopReason === "merge_confirm") return "diff";
  if (issue.state === "stopped" && stoppedReasons.has(issue.stopReason ?? "")) return "stopped";
  return assignedIssueConversation(issue) ? "conversation" : "summary";
}

export function parentUrl(url: string): string {
  const screen = phoneScreen(url);
  if (screen.kind === "improvement") return "/improvements";
  return screen.kind === "conversation" && screen.thread
    ? `/conversations/${encodeURIComponent(screen.id)}`
    : "/";
}

export type PhoneOverlay =
  | { kind: "start"; project: string | null }
  | { kind: "issue-new" }
  | { kind: "timeline"; target: { kind: "conversation" | "issue"; id: string } };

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
  | "prompt";

export type ViewerImage = { url: string; alt: string };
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
  issueSheets(this: void, initial?: "threads"): PhoneNavigation;
  openSheet(this: void, sheet: PhoneSheet): void;
  closeSheet(this: void): void;
  openViewer(this: void, images: readonly ViewerImage[], index: number, kind?: ViewerKind): void;
  closeViewer(this: void): void;
  replace(this: void, url: string, options?: { focusInput: boolean }): void;
  takeInputFocus(this: void): boolean;
  back(this: void): void;
  home(this: void): void;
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
  let arrived: (() => void) | null = null;
  let focusInput = false;
  let promptOpen = false;
  let viewing: { token: number; opening: ViewerOpening } | null = null;
  let tokens = 0;
  const popped = () => {
    focusInput = false;
    promptOpen = false;
    if (viewing && state().viewer !== viewing.token) viewing = null;
    const then = arrived;
    arrived = null;
    then?.();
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
  const goBack = (count: number, then: (() => void) | null) => {
    arrived = then;
    if (count === 1 && !then) browser.history.back();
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
      promptOpen = sheet === "prompt";
      push(sheet ? { sheet, load } : {}, url);
    },
    openOverlay: (overlay) => push({ overlay, load, stacked: true }, current()),
    openSheet,
    issueSheets: (initial) => {
      let scope: number | undefined;
      return {
        ...navigation,
        sheet: () => {
          const entry = state();
          if (!entry.stacked && entry.sheet === initial) return liveSheet();
          return scope !== undefined && entry.sheetScope === scope ? liveSheet() : null;
        },
        openSheet: (sheet) => {
          scope ??= ++tokens;
          openSheet(sheet, scope);
        },
      };
    },
    closeSheet: () => {
      if (!liveSheet()) return;
      promptOpen = false;
      if (state().stacked) goBack(1, null);
      else replace(current());
    },
    viewer: () => (viewerOpen() ? viewing!.opening : null),
    openViewer: (images, index, kind) => {
      tokens += 1;
      viewing = { token: tokens, opening: kind ? { images, index, kind } : { images, index } };
      push({ viewer: tokens, load, stacked: true }, current());
    },
    closeViewer: () => {
      if (!viewerOpen()) return;
      viewing = null;
      goBack(1, null);
      notify();
    },
    replace,
    takeInputFocus: () => {
      const taken = focusInput;
      focusInput = false;
      return taken;
    },
    back: () => {
      const skip = covering() ? 1 : 0;
      if (depth() > skip) goBack(1 + skip, null);
      else if (skip) goBack(1, () => replace(parentUrl(current())));
      else replace(parentUrl(current()));
    },
    home: () => {
      if (depth() === 0) replace("/");
      else
        goBack(depth(), () => {
          if (current() !== "/") replace("/");
        });
    },
  };
  return navigation;
}
