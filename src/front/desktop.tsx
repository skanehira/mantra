import { SWRConfig } from "swr";
import {
  createWorkspaceStore,
  notificationTargetMissing,
  notificationWorkspaceDeleted,
  switcherTargetMissing,
  switcherWorkspaceDeleted,
  type WorkspaceDisplay,
  type WorkspaceStore,
} from "./lib/workspaces/store";
import { createWorkspaceApi, scopedRequest } from "./lib/workspaces/api";
import {
  ChooseWorkspace,
  registerWorkspaceControls,
  type WorkspaceInputs,
} from "./components/WorkspacePicker";
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { createBrowserController, watchWorkspaceHistory } from "./lib/browser";
import { createBuildCheck } from "./lib/build-check";
import { parseRoute } from "./lib/routes";
import { ServerConnectionGate, createServerStateLoader } from "./shell/ServerConnectionGate";
import { createNavigation } from "./shell/navigation";
import {
  attachScreenMessages,
  renderMessagesRight,
  type MessageHistory,
} from "./shell/MessagesWindow";
import { NotificationCenter, createNotificationArea } from "./shell/NotificationCenter";
import { ShellBoundary } from "./shell/ShellBoundary";
import { createRecapApi } from "./lib/recap/api";
import { createResumeApi } from "./lib/conversation/resume-api";
import { createConversationApi } from "./lib/conversation/api";
import { createLifecycleApi } from "./lib/lifecycle/api";
import { conversationUrl } from "./lib/lifecycle/rows";
import { createEndRunner } from "./lib/lifecycle/workspace";
import { createProgressApi } from "./lib/conversation/work-monitor";
import { reducedMotionPreference } from "./components/working-line";
import { createConversationWorkspace } from "./lib/conversation/workspace";
import { registerWindowCommands } from "./buffer/window-commands";
import { createStockApi } from "./lib/stock/api";
import { createFilesApi } from "./lib/files/api";
import { Realtime, type RealtimeSocket } from "./lib/realtime";
import { createProjectSettingsApi } from "./lib/project-settings-api";
import { createSettingsApi, createSettingsStore } from "./lib/settings-store";
import { loadSettingsScreen, registerSettingsCommands } from "./lib/settings-workspace";
import { createProjectUsageApi } from "./lib/project-usage-api";
import { createImprovementsApi, createImprovementsStore } from "./lib/improvements-api";
import { loadImprovementsScreen } from "./pages/improvements/improvements-page";
import { loadImprovementsProgressScreen } from "./pages/improvements/improvements-progress-page";
import { loadProjectUsageScreen, registerUsageCommand } from "./lib/project-usage-workspace";
import { createStatsScreens } from "./lib/stats-workspace";
import { createStatsApi } from "./lib/stats-api";
import { createScheduleApi } from "./lib/schedule/api";
import { createScheduleStore } from "./lib/schedule/store";
import { SchedulePage } from "./pages/schedule/schedule-page";
import {
  ScheduleDetailPage,
  ScheduleNewPage,
  scheduleNewChatId,
  scheduleNewInitialProject,
  scheduleTabFromQuery,
} from "./pages/schedule/schedule-detail-page";
import { systemTimeZone } from "../shared/schedule/occurrence";
import type { StatsPlace } from "./pages/stats/stats-page";
import { ulid } from "ulid";
import { createInboxApi, InboxStore } from "./lib/inbox-store";
import { InboxPage } from "./pages/inbox";
import { registerBoardActions } from "./components/board/Board";
import { createStatusCardLookup, registerStatusCommand } from "./lib/conversation/status-command";
import { ProjectPage, shownProject } from "./pages/project";
import { settingsPositionKey, settingsTab } from "./components/settings/SettingsForm";
import { SettingsSaves } from "./components/settings/field-saves";
import { fieldProjectId } from "./components/settings/project-setting-values";
import { settingsProject } from "./pages/settings";
import { Tree, registerInboxNavigation, registerTreeActions } from "./components/tree";
import type { ScreenLoader } from "./App";
import {
  createBrowserNotifications,
  createNotificationCenter,
  createNotificationsApi,
  type CenterItem,
} from "./lib/notifications";
import {
  createRestoreMonitor,
  createRestoreWorkspace,
  getRestoreResult,
  postRestore,
} from "./lib/settings-restore";
import { createRestoreConnection } from "./lib/restore-connection";
import { createWorktreeApi } from "./lib/worktree-api";
import { createWorktreeWorkspace, homeTerminalRecord } from "./lib/worktree-workspace";
import { createShellWorkspace } from "./lib/shell/workspace";
import { tabVisibility, watchVisibility } from "./lib/visibility";
import { createUsageWindowsApi } from "./lib/status-line/api";
import { createStatusLineSource } from "./lib/status-line/use-status-line";
import { createImeEngine } from "./ime/engine";
import { loadAnthyWasm } from "./ime/anthy-wasm";
import { allWorkspacesId } from "../shared/api/workspaces";
import { registerSwitcher } from "./components/switcher/Switcher";
import { registerProjectRemoval } from "./components/ProjectRemovalFinder";
import { createProjectRemoval } from "./lib/projects/removal";
import { createSwitcherApi } from "./lib/switcher/api";
import type { Candidate, OpenPlan } from "./lib/switcher/candidates";
import { createRecentLog, type RecentLog } from "./lib/switcher/recent";
import type { Route } from "./lib/routes";
import type { BufferController } from "./buffer/controller";

export function mountDesktop(): () => void {
  const reload = () => window.location.reload();
  const host = document.getElementById("root")!;
  const root = createRoot(host);
  let active: ReturnType<typeof startDesktop> | undefined;
  let generation = 0;
  let began = false;
  const restoreConnection = createRestoreConnection({
    fetcher: window.fetch.bind(window),
    origin: window.location.origin,
    storage: window.sessionStorage,
    reload: (requestId) => {
      monitor.prepareReload(requestId);
      reload();
    },
  });
  const timer = {
    schedule: (fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    },
  };
  const timeFormat = new Intl.DateTimeFormat("ja-JP", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const formatTime = (at: number) => timeFormat.format(at);
  const locals = new Map<string, CenterItem>();
  type TabNotice = Parameters<ReturnType<typeof createNotificationCenter>["addLocal"]>[1];
  const delayed = new Map<"update" | "restore", TabNotice>();
  function notifyTab(kind: "update" | "restore", content: TabNotice) {
    if (active) active.center.addLocal(kind, content);
    else delayed.set(kind, content);
  }
  const monitor = createRestoreMonitor({
    formatTime,
    post: (id) => postRestore(restoreConnection.request, id),
    getResult: (id) => getRestoreResult(restoreConnection.request, id),
    schedule: timer.schedule,
    finish: (message, kind) =>
      notifyTab("restore", { title: "mantra", body: message, level: kind, url: null }),
    storage: window.sessionStorage,
  });
  const buildCheck = createBuildCheck({
    show: () =>
      notifyTab("update", {
        title: "mantra",
        body: "アプリが更新されました。選ぶと読み直して新しい版にします",
        level: "info",
        url: null,
      }),
  });
  const stopWatchingChunks = buildCheck.watchChunks(window);
  let workspaceId: string | undefined;
  let previousMessages: MessageHistory | undefined;
  const ending = createEndRunner();
  const settings = createSettingsStore(createSettingsApi(restoreConnection.request), (error) =>
    active?.reportSettingsError(error),
  );
  const recent = createRecentLog(window.localStorage, () => Date.now());
  const tab = {
    locals,
    timer,
    formatTime,
    monitor,
    buildCheck,
    ending,
    settings,
    recent,
  };
  const waitingFeed = new Realtime({
    connect: connectSocket,
    verifyConnection: (signal) => restoreConnection.verify(signal, buildCheck.observe),
    setTimeout: timer.schedule,
    unavailable: () => {},
    gap: () => void workspaces.receive(),
    reload: () => void workspaces.receive(),
    message: (message) => void workspaces.receive(message),
    invalidMessage: (detail, error) => console.warn(detail, error),
  });
  waitingFeed.subscribe("inbox");
  const loadServerState = createServerStateLoader(async (url) => {
    const response = await restoreConnection.readServerState(url);
    if (!restoreConnection.reloading()) await buildCheck.observe(response);
    return response;
  });
  const workspaces = createWorkspaceStore({
    api: createWorkspaceApi(
      restoreConnection.request,
      (id) => !!homeTerminalRecord(window.sessionStorage, id),
    ),
    storage: window.sessionStorage,
    suspend: () => active?.suspend(host),
    hold: () => active?.hold(),
    verified: ending.resume,
    reportMoveFailure: (message) => active?.props.controller?.notify(message, "error"),
    display(next, temporary) {
      const keepWorkspace = next ? workspaceId === next.space.id : temporary;
      if (!temporary) workspaceId = next?.space.id;
      if (active) previousMessages = active.history();
      if (!keepWorkspace) previousMessages = undefined;
      if (next && !keepWorkspace) recent.record("workspace", next.space.id);
      const inputs = next?.sameScreen ? active?.takeInputs() : undefined;
      active?.stop();
      active = undefined;
      ending.retain(keepWorkspace ? next?.space.projectIds : [], !!next?.sameScreen);
      document.title = "mantra";
      if (next) {
        waitingFeed.stop();
        active = startDesktop(
          next,
          workspaces,
          restoreConnection,
          reload,
          tab,
          previousMessages,
          inputs,
        );
        previousMessages = undefined;
        delayed.forEach((content, kind) => notifyTab(kind, content));
        delayed.clear();
      } else waitingFeed.start();
      generation++;
      if (host.style.clipPath) {
        reveal(host);
        flushSync(render);
      } else render();
    },
  });
  const history = watchWorkspaceHistory(window, workspaces, () => began && !active);
  const open = () => void history.open();
  const initialize = async () => {
    const ready = await loadServerState();
    if (!began) {
      began = true;
      open();
    }
    return ready;
  };
  function render() {
    const current = active;
    root.render(
      <StrictMode>
        <ShellBoundary onReload={reload}>
          <ServerConnectionGate load={initialize} onReload={reload}>
            {(serverRecovery) =>
              current ? (
                <SWRConfig key={generation} value={{ provider: () => new Map() }}>
                  <App {...current.props} serverRecovery={serverRecovery} />
                </SWRConfig>
              ) : began &&
                !workspaces.snapshot().selected &&
                (workspaces.snapshot().failed ||
                  workspaces.snapshot().empty ||
                  workspaces.snapshot().spaces.length > 0) ? (
                <ChooseWorkspace store={workspaces} retry={open} />
              ) : null
            }
          </ServerConnectionGate>
        </ShellBoundary>
      </StrictMode>,
    );
  }
  render();
  const dispose = () => {
    history.stop();
    stopWatchingChunks();
    monitor.stop();
    workspaces.close();
    waitingFeed.stop();
    root.unmount();
  };
  import.meta.hot?.dispose(dispose);
  return dispose;
}

function shownCandidate(route: Route): string | null {
  if (!route.id) return null;
  if (route.kind === "conversation") return `${route.kind}:${route.id}`;
  return route.kind === "project" && !route.view ? `project:${route.id}` : null;
}

export function shownCandidates(controller: BufferController) {
  return controller.splitWindows.splits().flatMap((split) => {
    const splitRoute = {
      ...parseRoute(split.url),
      ...(split.entry === undefined ? {} : { entry: split.entry }),
    };
    const key = shownCandidate(splitRoute);
    return key ? [{ key, splitId: split.id }] : [];
  });
}

function reveal(host: HTMLElement) {
  host.removeAttribute("aria-hidden");
  host.removeAttribute("inert");
  host.style.clipPath = "";
}

function connectSocket() {
  return new WebSocket(
    (window.location.protocol === "https:" ? "wss:" : "ws:") + "//" + window.location.host + "/ws",
  ) as unknown as RealtimeSocket;
}

function startDesktop(
  initial: WorkspaceDisplay,
  workspaces: WorkspaceStore,
  restoreConnection: ReturnType<typeof createRestoreConnection>,
  reload: () => void,
  {
    locals,
    timer,
    formatTime,
    monitor,
    buildCheck,
    ending,
    settings,
    recent,
  }: {
    locals: Map<string, CenterItem>;
    timer: { schedule: (fn: () => void, ms: number) => () => void };
    formatTime: (at: number) => string;
    monitor: ReturnType<typeof createRestoreMonitor>;
    buildCheck: ReturnType<typeof createBuildCheck>;
    ending: ReturnType<typeof createEndRunner>;
    settings: ReturnType<typeof createSettingsStore>;
    recent: RecentLog;
  },
  previousMessages?: MessageHistory,
  inputs?: WorkspaceInputs,
) {
  const { space, reset, url, revision } = initial;
  let running = true;
  const request = scopedRequest(restoreConnection.request, space.id);
  const navigation = createNavigation(parseRoute(url), reload, (url) => controller.navigate(url));
  const { controller, dispose } = createBrowserController(window, navigation.open, {
    id: space.id,
    reset,
    revision,
    initial,
    navigate: workspaces.navigate,
    rememberView: workspaces.rememberView,
    replaceView: workspaces.replaceView,
  });
  const {
    messages,
    history,
    stop: stopMessagesCommand,
  } = attachScreenMessages(controller, () => Date.now(), initial, previousMessages);
  if (initial.splitOpen) {
    const target = initial.splitOpen;
    queueMicrotask(() => {
      if (running) void controller.openExistingInNewSplit(target.direction, target.url);
    });
  }
  const projectIds = [...space.projectIds];
  const center = createNotificationCenter({
    scoped: true,
    workspaceId: space.id,
    workspaceOf: (projectId) => {
      const owner = workspaces.snapshot().spaces.find((s) => s.projectIds.includes(projectId));
      return owner && { id: owner.id, name: owner.name };
    },
    locals,
    api: createNotificationsApi(request),
    report: (message) => controller.notify(message, "error"),
    schedule: timer.schedule,
    now: () => Date.now(),
    id: ulid,
  });
  controller.options.notifyTab = (kind, content) => {
    const id = content.url && parseRoute(content.url).id;
    const owner = kind === "proposal" && id ? conversations.projectForConversation(id) : undefined;
    if (running) center.addLocal(kind, content, owner);
  };
  const notificationWorkspaceApi = createWorkspaceApi(request);
  const notificationArea = createNotificationArea(controller, center, {
    navigate: (url) => void navigation.navigate(url),
    reload,
    switchTo: async ({ workspaceId, url, id }, direction) => {
      if (direction) {
        const route = parseRoute(url);
        const included =
          route.kind === "conversation" && route.id
            ? await notificationWorkspaceApi
                .contains(workspaceId, "conversation", route.id)
                .catch(() => undefined)
            : true;
        if (!running) return;
        if (included === false) {
          controller.notify(notificationTargetMissing, "error");
          controller.restoreWindowFocus();
          return;
        }
        if (await workspaces.openNotificationInSplit(workspaceId, direction, url, id)) return;
      } else if (await workspaces.openNotification(workspaceId, url, id)) return;
      void center.reload();
      controller.notify(notificationWorkspaceDeleted, "error");
    },
  });
  const stopNotificationArea = notificationArea.register();
  const ime = createImeEngine({
    request,
    load: loadAnthyWasm,
    notify: (message, kind) => controller.notify(message, kind),
    schedule: timer.schedule,
  });
  controller.options.ime = ime;
  let suspended = false;
  let title = "mantra";
  const notifications = createBrowserNotifications({
    title: (value) => {
      title = value;
      if (running && !suspended) document.title = value;
    },
  });
  const reportSettingsError = (error: unknown) => {
    if (!running) return;
    controller.notify(
      error instanceof Error ? error.message : "設定を読み込めませんでした。",
      "error",
    );
  };
  controller.options.keymap = settings.keymap;
  if (settings.snapshot()) void settings.refresh().catch(reportSettingsError);
  const stopUsageCommand = registerUsageCommand(controller);
  const statsPlaceKey = "mantra.stats.place";
  const stats = createStatsScreens({
    controller,
    api: createStatsApi(request),
    place: {
      remembered: () => {
        try {
          const value: unknown = JSON.parse(window.sessionStorage.getItem(statsPlaceKey) ?? "null");
          return value && typeof value === "object" && "area" in value
            ? (value as StatsPlace)
            : null;
        } catch {
          return null;
        }
      },
      remember: (place) => window.sessionStorage.setItem(statsPlaceKey, JSON.stringify(place)),
    },
  });
  const stopStatsCommand = stats.register();
  const projectUsage = createProjectUsageApi(request);
  const inboxApi = createInboxApi(request);
  const registeredApi = createInboxApi(restoreConnection.request);
  const inbox = new InboxStore(
    inboxApi,
    {
      ...timer,
      now: () => Date.now(),
      storage: window.sessionStorage,
      visibility: tabVisibility(document),
    },
    notifications.updateTitle,
  );
  const stopInboxNavigation = registerInboxNavigation(controller, inbox);
  const restore = createRestoreWorkspace({ controller, store: settings, formatTime, monitor });
  const stopRestore = restore.start();
  const conversationApi = createConversationApi(request);
  const stockApi = createStockApi(request);
  const workspaceApi = createWorkspaceApi(request);
  let worktrees: ReturnType<typeof createWorktreeWorkspace> | undefined;
  const scheduleApi = createScheduleApi(request);
  let scheduleTimeZoneValue = systemTimeZone();
  void scheduleApi.timeZone().then((zone) => {
    scheduleTimeZoneValue = zone;
  });
  const conversations = createConversationWorkspace(
    conversationApi,
    controller,
    {
      clientId: ulid(),
      id: ulid,
      now: () => Date.now(),
      monotonicNow: () => performance.now(),
      schedule: (fn, ms) => {
        const id = window.setTimeout(fn, ms);
        return () => window.clearTimeout(id);
      },
    },
    connectSocket,
    {
      inbox,
      files: createFilesApi(request),
      projectFiles: createFilesApi(request, "projects"),
      verifyConnection: async (signal): Promise<boolean> => {
        const verify = () => restoreConnection.verify(signal, buildCheck.observe);
        const verified = await workspaces.reconnect(verify, {
          signal,
          subscribe: () => conversations.subscribeInboxDuringCheck(signal, workspaces.receive),
        });
        return verified && running && !signal.aborted;
      },
      recap: { api: createRecapApi(request), storage: window.sessionStorage },
      progress: {
        api: createProgressApi(request),
        storage: window.sessionStorage,
        motion: reducedMotionPreference(window),
      },
      stock: stockApi,
      screenProject: (route) =>
        shownProject(inbox, route) ??
        worktrees?.screenProject(route) ??
        settingsProject(inbox.projects, route),
      lifecycle: { api: createLifecycleApi(request), ending },
      resumeApi: createResumeApi(request),
      notifications: center,
      settingsChanged: settings.refreshInBackground,
      mainWidth: (splitId = controller.snapshot().splitId) => {
        const main =
          document.querySelector<HTMLElement>(`[data-split-window="${splitId}"]`) ??
          document.querySelector<HTMLElement>("[data-main-window]");
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        return main ? main.getBoundingClientRect().width / rem : 0;
      },
      terminalDestination: (id) => worktrees?.terminalDestination(id) ?? null,
      scheduleTimeZone: () => scheduleTimeZoneValue,
      schedule: { taskForConversation: (id) => scheduleApi.taskForConversation(id) },
      openConversationInSplit: async (direction, id) => {
        const included = await workspaceApi
          .contains(space.id, "conversation", id)
          .catch(() => undefined);
        if (!running) return;
        if (included === false) {
          controller.notify(switcherTargetMissing, "error");
          controller.restoreWindowFocus();
          return;
        }
        await controller.openExistingInNewSplit(direction, conversationUrl(id), { openUrl: true });
      },
    },
  );
  const rowActions = {
    withdrawConversation: conversations.withdrawConversation,
    deleteConversation: conversations.deleteConversation,
    setStatus: (id: string, status: Parameters<typeof conversationApi.setStatus>[1]) =>
      conversationApi.setStatus(id, status),
  };
  const stopBoardActions = registerBoardActions(controller, ["inbox", "project"]);
  const stopStatusCommand = registerStatusCommand({
    controller,
    setStatus: (id, status) => conversationApi.setStatus(id, status),
    lookup: createStatusCardLookup({
      url: () => controller.options.url ?? "/",
      inbox: () => inbox.inbox.snapshot().data,
      board: (id) => inbox.board(id).snapshot().data,
      projects: () => inbox.projects.snapshot().data,
    }),
  });
  const motion = reducedMotionPreference(window);
  const worktreeApi = createWorktreeApi(request);
  worktrees = createWorktreeWorkspace({
    space: { id: space.id, projectIds },
    browser: window,
    controller,
    api: worktreeApi,
    conversations: conversationApi,
    stockSession: conversations.stockSession!,
  });
  controller.options.shell = createShellWorkspace({
    browser: window,
    controller,
    fetcher: request,
    worktrees,
  });
  const stopWindowCommands = registerWindowCommands(controller, {
    conversationApi,
    currentProject: conversations.currentProject,
    locate: worktrees.locate,
    openTerminal: worktrees.openTerminal,
    terminalRecord: worktrees.terminalRecord,
    rememberTerminal: worktrees.rememberTerminal,
  });
  const treeTerminals = { open: worktrees.openFromTree, end: worktreeApi.endTerminal };
  const stopWorktrees = worktrees.start();
  const saves = inputs?.saves ?? new SettingsSaves();
  const stopSaves = controller.onLeave(saves.clear);
  const projectSettings = {
    schedule: timer.schedule,
    saves,
    workspaces,
    api: createProjectSettingsApi(request, () => running),
    projects: inbox.projects,
    registeredProjects: () => registeredApi.projects().then((data) => data.projects),
    subscribeInbox: (receive: Parameters<typeof conversations.subscribeChanges>[1]) =>
      conversations.subscribeChanges("inbox", receive),
    subscribeSettings: (receive: Parameters<typeof conversations.subscribeChanges>[1]) =>
      conversations.subscribeChanges("app", receive),
    projectForConversation: conversations.projectForConversation,
  };
  const removal = createProjectRemoval({
    controller,
    api: projectSettings.api,
    projects: inbox.projects,
    workspaces,
    reloadOnListChange: true,
  });
  const stopTreeActions = registerTreeActions(
    controller,
    inbox,
    rowActions,
    treeTerminals,
    removal,
  );
  const stopControls = registerWorkspaceControls(
    controller,
    workspaces,
    projectSettings.api,
    createWorkspaceApi(request),
    inputs,
  );
  const stopProjectRegister = controller.actions.register({
    name: "project.register",
    label: "プロジェクトを登録する",
    group: "そのほか",
    where: "どこでも",
    run: (context) => {
      if (context.view === "keymap") return;
      controller.options.workspace?.register();
    },
  });
  const stopRemovalFinder = registerProjectRemoval(controller, {
    api: createSwitcherApi(request),
    remove: (ids, context) => {
      const opening = controller.screenOpening();
      const interaction = controller.interactionRevision();
      const { promptId, splitId } = controller.snapshot();
      const isCurrent = () => {
        const state = controller.snapshot();
        return (
          controller.screenOpening() === opening &&
          state.active === context.window &&
          state.splitId === splitId &&
          state.mode === "NORMAL" &&
          state.promptId === promptId &&
          !state.prompt &&
          !state.commandFocused
        );
      };
      const isStillWaiting = () => isCurrent() && controller.interactionRevision() === interaction;
      void removal.start({ targets: ids, context, isCurrent, isStillWaiting });
    },
    subscribeUpdates: (receive) => conversations.subscribeChanges("inbox", () => receive()),
    watchResize: (receive) => {
      window.addEventListener("resize", receive);
      return () => window.removeEventListener("resize", receive);
    },
  });
  const stopSettingsCommands = registerSettingsCommands(controller, projectSettings);
  const improvementsApi = createImprovementsApi(request);
  const improvementCount = createImprovementsStore({
    api: improvementsApi,
    subscribe: conversations.subscribeChanges,
  });
  const improvementProgressPlaceKey = "mantra.improvements.progress.place";
  const improvementProgressPlace = (): string | null => {
    try {
      return window.sessionStorage.getItem(improvementProgressPlaceKey);
    } catch {
      return null;
    }
  };
  const loadScreen: ScreenLoader = async (route, splitId) => {
    if (route.kind === "improvements") {
      if (route.view === "progress")
        return loadImprovementsProgressScreen({
          controller,
          api: improvementsApi,
          subscribe: conversations.subscribeChanges,
          formatTime,
          place: {
            read: improvementProgressPlace,
            remember: (id) => window.sessionStorage.setItem(improvementProgressPlaceKey, id),
          },
        });
      return loadImprovementsScreen({
        controller,
        api: improvementsApi,
        subscribe: conversations.subscribeChanges,
        formatTime,
        id: route.id,
      });
    }
    if (route.kind === "schedule") {
      if (route.view === "new")
        return {
          kind: "ready",
          title: "定期タスク",
          fullWindow: true,
          content: (
            <ScheduleNewPage
              controller={controller}
              api={scheduleApi}
              initialProjectId={scheduleNewInitialProject(route.query)}
              chatId={scheduleNewChatId(route.query)}
              conversationServices={{
                load: (id) => conversations.loadConversation(id),
                subscribe: (session) => conversations.subscribeSession(session),
              }}
              stockSession={conversations.stockSession}
              startConversation={async (projectId) => {
                const { conversation } = await conversationApi.start(projectId, false);
                return conversation.id;
              }}
              subscribeChanges={conversations.subscribeChanges}
              scheduleTaskForConversation={(id) => scheduleApi.taskForConversation(id)}
              now={() => Date.now()}
            />
          ),
        };
      if (route.id)
        return {
          kind: "ready",
          title: "定期タスク",
          fullWindow: true,
          content: (
            <ScheduleDetailPage
              key={route.id}
              controller={controller}
              api={scheduleApi}
              taskId={route.id}
              tab={scheduleTabFromQuery(route.query)}
              subscribeChanges={conversations.subscribeChanges}
              conversation={{
                load: (id) => conversations.loadConversation(id),
                subscribe: (session) => conversations.subscribeSession(session),
              }}
              stockSession={conversations.stockSession}
              schedule={timer.schedule}
              now={() => Date.now()}
            />
          ),
        };
      const scheduleStore = createScheduleStore({
        api: scheduleApi,
        subscribeChanges: conversations.subscribeChanges,
      });
      return {
        kind: "ready",
        title: "定期タスク",
        fullWindow: true,
        content: (
          <SchedulePage
            controller={controller}
            api={scheduleApi}
            store={scheduleStore}
            schedule={timer.schedule}
            now={() => Date.now()}
          />
        ),
      };
    }
    if (route.kind === "stats") return stats.load(route.query);
    if (route.kind === "home")
      return {
        kind: "ready",
        title: "一覧",
        fullWindow: true,
        content: (
          <InboxPage
            store={inbox}
            controller={controller}
            rows={rowActions}
            motion={motion}
            schedule={timer.schedule}
            timeZone={() => scheduleTimeZoneValue}
          />
        ),
      };
    if (route.kind === "project" && route.id && !route.view) {
      return {
        kind: "ready",
        title: "プロジェクト",
        fullWindow: true,
        content: (
          <ProjectPage
            key={route.id}
            store={inbox}
            id={route.id}
            controller={controller}
            rows={rowActions}
            startConversation={conversationApi.start}
            motion={motion}
            schedule={timer.schedule}
            timeZone={() => scheduleTimeZoneValue}
          />
        ),
      };
    }
    return (
      loadSettingsScreen(route, controller, settings, formatTime, projectSettings) ??
      loadProjectUsageScreen(route, projectUsage, formatTime) ??
      worktrees.loadScreen(route) ??
      conversations.loadScreen(route, splitId)
    );
  };
  const statusLine = createStatusLineSource({
    conversation: conversations.statusLine,
    subscribeApp: (receive) => conversations.subscribeChanges("app", receive),
    fetchWindows: createUsageWindowsApi(request),
    now: () => Date.now(),
    schedule: timer.schedule,
  });
  const stopStatusLine = statusLine.start();
  const stopMembership = conversations.subscribeChanges("inbox", (message) => {
    if (message) void workspaces.receive(message);
  });
  let knownSpaces = JSON.stringify(workspaces.snapshot().spaces);
  const stopProjects = workspaces.subscribe(() => {
    const { selected, spaces } = workspaces.snapshot();
    const memberships = JSON.stringify(spaces);
    if (spaces.length && memberships !== knownSpaces) {
      knownSpaces = memberships;
      void center.reload();
    }
    if (selected?.id !== space.id || selected.projectIds.length <= projectIds.length) return;
    projectIds.splice(0, projectIds.length, ...selected.projectIds);
    void inbox.reload();
  });
  const stopConversations = conversations.start();
  async function openCandidate(plan: OpenPlan, candidate: Candidate) {
    if (plan.kind === "stay") return;
    if (plan.kind === "focus") {
      controller.focusSplit(plan.splitId);
      return;
    }
    if (plan.kind === "split") {
      const included = await workspaceApi
        .contains(space.id, "conversation", candidate.id)
        .catch(() => undefined);
      if (!running) return;
      if (included === false) {
        controller.notify(switcherTargetMissing, "error");
        controller.restoreWindowFocus();
        return;
      }
      void controller.openExistingInNewSplit(plan.direction, plan.url);
      return;
    }
    if (plan.kind === "switch-split") {
      const included = await workspaceApi
        .contains(plan.workspaceId, "conversation", candidate.id)
        .catch(() => undefined);
      if (!running) return;
      if (included === false) {
        controller.notify(switcherTargetMissing, "error");
        controller.restoreWindowFocus();
        return;
      }
      if (await workspaces.openFromSwitcherInSplit(plan.workspaceId, plan.direction, plan.url))
        return;
      controller.notify(switcherWorkspaceDeleted, "error");
      controller.restoreWindowFocus();
      return;
    }
    if (plan.kind === "select" && plan.workspaceId === allWorkspacesId) {
      void workspaces.select(allWorkspacesId);
      return;
    }
    if (plan.kind === "select" || plan.kind === "switch") {
      const url = plan.kind === "switch" ? plan.url : "/";
      if (await workspaces.openFromSwitcher(plan.workspaceId, url)) return;
      controller.notify(switcherWorkspaceDeleted, "error");
      controller.restoreWindowFocus();
      return;
    }
    const included = await (
      candidate.kind === "project"
        ? workspaceApi
            .list()
            .then((spaces) =>
              spaces.some(
                (owner) =>
                  (space.id === allWorkspacesId || owner.id === space.id) &&
                  owner.projectIds.includes(candidate.id),
              ),
            )
        : candidate.kind === "workspace"
          ? Promise.resolve(false)
          : workspaceApi.contains(space.id, candidate.kind, candidate.id)
    ).catch(() => undefined);
    if (!running) return;
    if (included === false) {
      controller.notify(switcherTargetMissing, "error");
      controller.restoreWindowFocus();
      return;
    }
    controller.update({ active: "main" });
    void navigation.navigate(plan.url);
  }
  const stopSwitcher = registerSwitcher(controller, {
    api: createSwitcherApi(request),
    recent,
    now: () => Date.now(),
    shown: () => ({
      workspaceId: space.id,
      workspaceName: space.name,
      focusedSplitId: controller.snapshot().splitId,
      current: shownCandidates(controller),
    }),
    open: (plan, candidate) => void openCandidate(plan, candidate),
    subscribeUpdates: (receive) => {
      const offInbox = conversations.subscribeChanges("inbox", () => receive());
      const offApp = conversations.subscribeChanges("app", (message) => {
        if (message?.type === "schedule_changed") receive();
      });
      return () => {
        offInbox();
        offApp();
      };
    },
    watchResize: (receive) => {
      window.addEventListener("resize", receive);
      return () => window.removeEventListener("resize", receive);
    },
    motion,
    schedule: timer.schedule,
  });
  const recordRoute = (route: Route) => {
    const key = shownCandidate(route);
    if (!key) return;
    const [kind, id] = key.split(":") as ["project" | "conversation", string];
    recent.record(kind, id);
  };
  recordRoute(navigation.snapshot());
  const stopRecording = navigation.subscribe(() => recordRoute(navigation.snapshot()));
  const pagehide = () => {
    if (!restoreConnection.reloading()) conversations.pagehide();
    ime.pagehide();
  };
  window.addEventListener("pagehide", pagehide);
  const stopVisibility = watchVisibility(document, { conversations, notifications: center });
  const stopCenter = center.start();
  if (initial.notification?.opened) void center.dismissOpened(initial.notification.id);
  else if (initial.notification) controller.notify(notificationTargetMissing, "error");
  if (initial.switcher && !initial.switcher.opened)
    controller.notify(switcherTargetMissing, "error");
  const stop = () => {
    running = false;
    stopWindowCommands();
    controller.closePrompt();
    conversations.visibility(false);
    stopMembership();
    stopProjects();
    stopSwitcher();
    stopRemovalFinder();
    stopProjectRegister();
    removal.dispose();
    stopRecording();
    stopControls();
    stopCenter();
    stopNotificationArea();
    stopMessagesCommand();
    window.removeEventListener("pagehide", pagehide);
    stopSaves();
    saves.clear();
    stopSettingsCommands();
    stopUsageCommand();
    stopStatsCommand();
    stopRestore();
    stopConversations();
    stopStatusLine();
    stopWorktrees();
    stopInboxNavigation();
    stopBoardActions();
    stopStatusCommand();
    stopTreeActions();
    inbox.dispose();
    stopVisibility();
    dispose();
  };
  const connection = {
    snapshot: () => conversations.connection.snapshot() && !restore.restarting.snapshot(),
    subscribe(callback: () => void) {
      const dispose = [
        conversations.connection.subscribe(callback),
        restore.restarting.subscribe(callback),
      ];
      return () => dispose.forEach((unregister) => unregister());
    },
  };
  const props: Parameters<typeof App>[0] = {
    controller,
    navigation,
    connection,
    loadScreen,
    usageScope: {
      subscribe: workspaces.subscribe,
      snapshot: () => JSON.stringify(workspaces.snapshot().selected?.projectIds ?? []),
    },
    statusLine,
    notifications: <NotificationCenter center={center} area={notificationArea} shown={space.id} />,
    renderTree: (route, routes) => (
      <Tree
        store={inbox}
        route={route}
        routes={routes}
        improvements={improvementCount}
        openStats={stats.open}
        terminals={treeTerminals}
        motion={motion}
        schedule={timer.schedule}
      />
    ),
    renderRight: (view) =>
      renderMessagesRight(view, messages) ?? restore.right(view) ?? conversations.renderRight(view),
  };
  let field: WorkspaceInputs["field"];
  let settingsId: string | undefined;
  let settingsProjectId: string | undefined;
  function hold() {
    ending.suspend();
    const keys = controller.holdKeys();
    const releaseSaves = saves.hold();
    return () => {
      releaseSaves();
      keys.end(running);
    };
  }
  function suspend(host: HTMLElement) {
    suspended = true;
    const current = document.activeElement;
    const focus = current instanceof HTMLElement && host.contains(current) ? current : undefined;
    const focusWindow = controller.windowOf(focus ?? null);
    const opening = controller.screenOpening();
    const origin = controller.snapshot().active;
    const originSplit = controller.snapshot().splitId;
    const url = controller.options.url ?? "/";
    const route = parseRoute(url);
    const form =
      route.kind === "settings" ? host.querySelector<HTMLElement>("[data-settings-form]") : null;
    if (route.kind === "settings") {
      settingsId = form
        ? controller.windowPosition("main")?.id
        : controller.positions.position(settingsPositionKey(url, controller.options.entry))?.id;
      settingsProjectId =
        settingsId && settingsTab(settingsId) === "project"
          ? (fieldProjectId(settingsId) ?? form?.dataset.settingsForm)
          : undefined;
    }
    const input =
      form?.querySelector<HTMLInputElement>("input[name]:focus") ??
      form?.querySelector<HTMLInputElement>("input[name]");
    if (input) {
      field = {
        name: input.name,
        text: input.value,
        start: input.selectionStart ?? input.value.length,
        end: input.selectionEnd ?? input.value.length,
        background: input !== current,
      };
    }
    host.style.clipPath = "inset(100%)";
    host.setAttribute("inert", "");
    focus?.blur();
    host.setAttribute("aria-hidden", "true");
    document.title = "mantra";
    return () => {
      if (!running) return;
      suspended = false;
      document.title = title;
      reveal(host);
      if (controller.screenOpening() === opening && document.activeElement === document.body) {
        const active = controller.snapshot();
        const sameWindow = focusWindow
          ? focusWindow.side === origin &&
            (focusWindow.splitId === null || focusWindow.splitId === originSplit)
          : active.active === origin;
        if (
          focus &&
          host.contains(focus) &&
          active.active === origin &&
          active.splitId === originSplit &&
          sameWindow
        ) {
          focus.focus();
          if (field && input && focus === input) input.setSelectionRange(field.start, field.end);
        } else controller.restoreWindowFocus();
      }
      field = undefined;
      settingsId = undefined;
      settingsProjectId = undefined;
    };
  }
  return {
    props,
    center,
    stop,
    suspend,
    hold,
    history,
    reportSettingsError,
    takeInputs: () => {
      controller.flushSettings();
      const draft = field ?? controller.resumableField();
      const owner = draft && fieldProjectId(draft.name);
      const members = workspaces.snapshot().selected?.projectIds ?? [];
      return {
        ...stopControls.take(),
        settingsId:
          !settingsProjectId || members.includes(settingsProjectId) ? settingsId : undefined,
        field: !owner || members.includes(owner) ? draft : undefined,
        saves: saves.take(members),
      };
    },
  };
}
