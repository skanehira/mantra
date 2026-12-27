import { statsDays, statsGroups } from "../../shared/api/stats";
import type { StatsConditions } from "../pages/stats/stats-state";

export type Route = {
  kind: string;
  id?: string;
  view?: string;
  thread?: string;
  query?: string;
  entry?: string;
  tab?: string;
};
export function requestsConversationTail(route: Route): boolean {
  return (
    route.kind === "conversation" &&
    !route.view &&
    new URLSearchParams(route.query).get("tail") === "1"
  );
}

export const mainViews = new Set(["file", "grep", "files", "changes"]);
export function opensMainView(route: Route): boolean {
  return (
    ((route.kind === "conversation" || route.kind === "project") &&
      mainViews.has(route.view ?? "")) ||
    route.kind === "stats" ||
    (route.kind === "improvements" && route.view === "progress") ||
    route.kind === "schedule" ||
    (route.kind === "conversation" && !route.view && !!route.query)
  );
}
export function parseRoute(url: string): Route {
  const [path, query] = url.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(query);
  const kinds: Record<string, string> = {
    projects: "project",
    conversations: "conversation",
    terminals: "terminal",
  };
  if (parts.length === 0)
    return params.has("tab") ? { kind: "home", tab: params.get("tab")! } : { kind: "home" };
  if (kinds[parts[0]] && parts[1]) {
    return {
      kind: kinds[parts[0]],
      id: parts[1],
      ...(parts[2] ? { view: parts[2] } : {}),
      ...(params.get("thread") ? { thread: params.get("thread")! } : {}),
      ...(params.size > (params.has("thread") ? 1 : 0)
        ? {
            query: [...params]
              .filter(([key]) => key !== "thread")
              .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
              .join("&"),
          }
        : {}),
    };
  }
  if (parts[0] === "improvements" && parts.length <= 2) {
    if (parts[1] === "progress") return { kind: "improvements", view: "progress" };
    return parts[1] ? { kind: "improvements", id: parts[1] } : { kind: "improvements" };
  }
  if (parts.length === 1 && parts[0] === "search")
    return { kind: "search", query: params.toString() };
  if (parts[0] === "schedule" && parts.length <= 2) {
    if (parts[1] === "new")
      return {
        kind: "schedule",
        view: "new",
        ...(params.size ? { query: params.toString() } : {}),
      };
    return {
      kind: "schedule",
      ...(parts[1] ? { id: parts[1] } : {}),
      ...(params.size ? { query: params.toString() } : {}),
    };
  }
  if (parts[0] === "settings")
    return params.has("project") || params.get("section") === "keymap"
      ? { kind: "settings", query: params.toString() }
      : { kind: "settings" };
  if (parts.length === 1 && parts[0] === "stats")
    return params.size ? { kind: "stats", query: params.toString() } : { kind: "stats" };
  if (["help", "usage"].includes(parts[0])) return { kind: parts[0] };
  return { kind: "not-found" };
}
export function routeUrl(route: Route): string {
  if (route.kind === "home") return "/";
  const kinds: Record<string, string> = {
    project: "projects",
    conversation: "conversations",
    terminal: "terminals",
  };
  if (route.kind === "improvements") {
    if (route.view === "progress") return "/improvements/progress";
    return route.id ? `/improvements/${encodeURIComponent(route.id)}` : "/improvements";
  }
  if (route.kind === "schedule") {
    const base =
      route.view === "new"
        ? "/schedule/new"
        : route.id
          ? `/schedule/${encodeURIComponent(route.id)}`
          : "/schedule";
    return `${base}${route.query ? `?${route.query}` : ""}`;
  }
  const path = kinds[route.kind]
    ? `/${kinds[route.kind]}/${encodeURIComponent(route.id ?? "")}${route.view ? `/${route.view}` : ""}`
    : `/${route.kind}`;
  const params = new URLSearchParams(route.query);
  if (route.thread) params.set("thread", route.thread);
  return `${path}${params.size ? `?${params}` : ""}`;
}
export function screenKey(route: Route): string {
  return route.entry === undefined ? routeUrl(route) : `${routeUrl(route)}:${route.entry}`;
}
export function screenMemoryKey(url: string): string {
  const path = url.split("?")[0];
  return path === "" ? "/" : path;
}
export function openRoute(url: string, open: (route: Route) => void, entry?: string): void {
  open({ ...parseRoute(url), ...(entry !== undefined ? { entry } : {}) });
}

export function statsConditions(query: string | undefined): StatsConditions {
  const params = new URLSearchParams(query);
  const pick = <T extends string | number>(
    values: readonly T[],
    value: string | null,
    fallback: T,
  ) => values.find((candidate) => String(candidate) === value) ?? fallback;
  const workspaces = params.get("workspaces")?.split(",").filter(Boolean) ?? [];
  return {
    group: pick(statsGroups, params.get("group"), "category"),
    days: pick(statsDays, params.get("days"), 7),
    workspaces: workspaces.length ? workspaces : null,
    project: params.get("project") || null,
  };
}
export function statsQuery(conditions: StatsConditions): string {
  const params = new URLSearchParams({ group: conditions.group, days: String(conditions.days) });
  if (conditions.workspaces) params.set("workspaces", conditions.workspaces.join(","));
  if (conditions.project) params.set("project", conditions.project);
  return params.toString();
}
