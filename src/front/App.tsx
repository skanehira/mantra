import { useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import useSWR, { SWRConfig, useSWRConfig, type Cache } from "swr";
import {
  BufferController,
  BufferControllerContext,
  ScreenOpeningContext,
} from "./buffer/controller";
import { ItemWindow } from "./items/ItemWindow";
import { Frame } from "./buffer/Frame";
import { Layout, MainFooterContext } from "./buffer/Layout";
import type { LineInfo } from "./buffer/line";
import {
  parseRoute,
  requestsConversationTail,
  routeUrl,
  screenKey,
  screenMemoryKey,
  type Route,
} from "./lib/routes";
import type { NavigationPort, StorePort } from "./shell/navigation";
import { createNavigation } from "./shell/navigation";
import { ShellBoundary, WindowError } from "./shell/ShellBoundary";
import { Skeleton } from "./shell/loading";
import type { ServerRecovery } from "./shell/ServerConnectionGate";
import type { RightView } from "./buffer/right-window";
import { useStatusLine, type StatusLineSource } from "./lib/status-line/use-status-line";

const empty: LineInfo[] = [];
const initial: LineInfo[] = [{ kind: "note", text: "表示する項目はありません。" }];
const noScope: StorePort<string> = { snapshot: () => "", subscribe: () => () => undefined };
const online: StorePort<boolean> = { snapshot: () => true, subscribe: () => () => undefined };
const isolatedVisit = {
  provider: () => new Map(),
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
};
const missing = {
  code: "not_found",
  message: "開いた対象が見つかりません。一覧から選び直してください。",
};

export type ReadyScreen = {
  kind: "ready";
  title: string;
  content: ReactNode;
  fullWindow?: boolean;
};
type ScreenFailure = {
  kind: "error";
  error: { code: string; message: string };
  cached?: ReadyScreen;
  recovery?: StorePort<ReadyScreen | undefined>;
};
export type ScreenContent = ReadyScreen | ScreenFailure;
export type ScreenLoader = (route: Route, splitId?: string) => Promise<ScreenContent>;

const noRecovery: StorePort<undefined> = { snapshot: () => undefined, subscribe: online.subscribe };
const openingCache = { provider: () => new Map() };
const opensFile = (route: Route) =>
  route.view === "file" && (route.kind === "conversation" || route.kind === "project");
class ScreenNetworkError extends Error {
  readonly failure: ScreenFailure;
  constructor(failure: ScreenFailure) {
    super(failure.error.message);
    this.failure = failure;
  }
}

type AppProps = {
  controller?: BufferController;
  navigation?: NavigationPort;
  connection?: StorePort<boolean>;
  notifications?: ReactNode;
  serverRecovery?: ServerRecovery;
  loadScreen?: ScreenLoader;
  usageScope?: StorePort<string>;
  main?: ReactNode;
  right?: ReactNode;
  renderRight?: (view: RightView) => ReactNode;
  renderTree?: (route: Route, routes?: readonly Route[]) => ReactNode;
  statusLine?: StatusLineSource;
};

export function App({
  controller: supplied,
  navigation: suppliedNavigation,
  connection = online,
  notifications,
  loadScreen,
  usageScope = noScope,
  serverRecovery,
  main,
  right,
  renderRight,
  renderTree,
  statusLine,
}: AppProps = {}) {
  const [localNavigation] = useState(() => createNavigation({ kind: "home" }, () => undefined));
  const navigation = suppliedNavigation ?? localNavigation;
  const [local] = useState(() => new BufferController({ navigate: navigation.navigate }));
  const controller = supplied ?? local;
  const route = useSyncExternalStore(navigation.subscribe, navigation.snapshot);
  const shell = useSyncExternalStore(
    controller.subscribe,
    controller.splitShell,
    controller.splitShell,
  );
  const scope = route.kind === "usage" ? usageScope : noScope;
  const projects = useSyncExternalStore(scope.subscribe, scope.snapshot);
  const connected = useSyncExternalStore(connection.subscribe, connection.snapshot);
  const inConversation = route.kind === "conversation" && !route.view;
  const statusText = useStatusLine(statusLine, inConversation);
  const { cache: appCache } = useSWRConfig();
  const routeOfSplit = (split: { url: string; entry?: string }): Route => ({
    ...parseRoute(split.url),
    ...(split.entry === undefined ? {} : { entry: split.entry }),
  });
  const focusedRoute = (() => {
    const split = shell.splits.find((item) => item.id === shell.splitId);
    if (!split) return route;
    if (main !== undefined) return routeOfSplit(split);
    const screen = screenMemoryKey(routeUrl(route));
    const screenInAnotherSplit = shell.splits.some(
      (item) => item.id !== split.id && screenMemoryKey(item.url) === screen,
    );
    return screenInAnotherSplit ? routeOfSplit(split) : route;
  })();
  const openRoutes = shell.splits.map((split) =>
    split.id === shell.splitId ? focusedRoute : routeOfSplit(split),
  );
  const renderSplit = (splitId: string): ReactNode => {
    const active = splitId === shell.splitId;
    const split = shell.splits.find((item) => item.id === splitId);
    const splitRoute = active ? focusedRoute : split ? routeOfSplit(split) : route;
    const opening = controller.splitOpening(splitId);
    const cache = requestsConversationTail(splitRoute)
      ? openingCache
      : opensFile(splitRoute) || splitRoute.kind === "settings"
        ? isolatedVisit
        : undefined;
    const content = (
      <MainWindow
        splitId={splitId}
        active={active}
        pending={split?.pending === true}
        route={splitRoute}
        contentCache={splitRoute.kind === "settings" ? appCache : undefined}
        usageProjects={projects}
        connected={active ? connected : true}
        loadScreen={loadScreen}
        readWindows={active && inConversation ? statusLine?.readWindows : undefined}
        serverRecovery={active ? serverRecovery : undefined}
        main={active ? main : undefined}
        onHome={() => {
          void controller.navigateInSplit(splitId, "/");
          if (controller.splitUrl(splitId) === "/" && navigation.snapshot().kind !== "home")
            void navigation.navigate("/");
        }}
        onReload={navigation.reload}
      />
    );
    return (
      <ShellBoundary key={`${splitId}:${screenKey(splitRoute)}:${opening}`}>
        <ScreenOpeningContext value={opening}>
          {cache ? <SWRConfig value={cache}>{content}</SWRConfig> : content}
        </ScreenOpeningContext>
      </ShellBoundary>
    );
  };
  return (
    <div className="relative h-full">
      <Layout
        controller={controller}
        disconnected={!connected}
        statusText={statusText}
        notifications={notifications}
        renderRight={renderRight}
        renderSplit={renderSplit}
        tree={
          <ShellBoundary>
            {renderTree ? (
              renderTree(focusedRoute, openRoutes)
            ) : (
              <Frame title="mantra" side="tree">
                <ItemWindow side="tree" lines={empty} onReady={() => undefined} />
              </Frame>
            )}
          </ShellBoundary>
        }
        main={null}
        right={
          right === undefined ? undefined : (
            <Frame title="関連情報" side="right">
              <ShellBoundary>{right}</ShellBoundary>
            </Frame>
          )
        }
      />
    </div>
  );
}

function MainWindow({
  splitId,
  active,
  pending = false,
  route,
  contentCache,
  usageProjects,
  connected,
  loadScreen,
  readWindows,
  serverRecovery,
  main,
  onHome,
  onReload,
}: {
  splitId: string;
  active: boolean;
  pending?: boolean;
  route: Route;
  contentCache?: Cache;
  usageProjects: string;
  connected: boolean;
  readWindows?: () => void;
  serverRecovery?: ServerRecovery;
  loadScreen?: ScreenLoader;
  main?: ReactNode;
  onHome: () => void;
  onReload: () => void;
}) {
  const footer = useContext(MainFooterContext);
  const {
    data: loaded,
    error,
    isLoading,
    mutate,
  } = useSWR(
    loadScreen && !pending ? ["screen", splitId, screenKey(route), usageProjects] : null,
    async () => {
      readWindows?.();
      const result = await loadScreen!(route, splitId);
      if (result.kind === "error" && result.error.code === "network_error")
        throw new ScreenNetworkError(result);
      return result;
    },
    { shouldRetryOnError: false, ...(readWindows && { dedupingInterval: 0 }) },
  );
  const failed = error instanceof ScreenNetworkError ? error.failure : undefined;
  const retry = failed?.recovery ?? noRecovery;
  const recovered = useSyncExternalStore(retry.subscribe, retry.snapshot);
  const data = recovered ?? loaded ?? failed?.cached;
  const networkFailure =
    error && !recovered
      ? {
          code: "network_error",
          message:
            error instanceof ScreenNetworkError
              ? error.message
              : "取得できませんでした。再読み込みしてください。",
        }
      : undefined;
  const failure =
    networkFailure && data?.kind !== "ready"
      ? networkFailure
      : data?.kind === "error"
        ? data.error
        : !loadScreen && route.kind !== "home"
          ? missing
          : undefined;
  const recovery =
    !failure && (!connected || networkFailure !== undefined || serverRecovery !== undefined);
  const reload = () => {
    if (serverRecovery) serverRecovery.onReload();
    else if (loadScreen) void mutate().catch(() => undefined);
    else onReload();
  };
  const recoveryNode =
    active && recovery ? (
      <div className="shrink-0 border-t border-line bg-ground">
        <WindowError
          message={
            serverRecovery?.message ??
            networkFailure?.message ??
            "サーバーにつながりません。最後に取得した内容を表示しています。"
          }
          onHome={onHome}
          onReload={reload}
        />
      </div>
    ) : null;
  const portal = recoveryNode && footer ? createPortal(recoveryNode, footer) : null;
  const title = failure
    ? failure.code === "not_found"
      ? "見つかりません"
      : "表示できません"
    : data?.kind === "ready"
      ? data.title
      : "一覧";
  if (!failure && !pending && data?.kind === "ready" && data.fullWindow)
    return (
      <>
        {contentCache ? (
          <SWRConfig value={{ provider: () => contentCache }}>{data.content}</SWRConfig>
        ) : (
          data.content
        )}
        {portal}
      </>
    );
  return (
    <>
      <Frame title={title} side="main" active>
        <ShellBoundary key={screenKey(route)}>
          {failure ? (
            <WindowError
              message={serverRecovery?.message ?? failure.message}
              onHome={onHome}
              onReload={reload}
              keyboardBuffer={opensFile(route)}
            />
          ) : pending || isLoading ? (
            requestsConversationTail(route) ? (
              <BufferControllerContext.Provider value={null}>
                <Skeleton side="main" />
              </BufferControllerContext.Provider>
            ) : (
              <Skeleton side="main" />
            )
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {main ??
                (data?.kind === "ready" ? (
                  data.content
                ) : (
                  <ItemWindow side="main" lines={initial} onReady={() => undefined} />
                ))}
            </div>
          )}
        </ShellBoundary>
      </Frame>
      {portal}
    </>
  );
}
