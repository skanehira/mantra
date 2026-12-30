import { Component, StrictMode, useCallback, useSyncExternalStore, type ReactNode } from "react";
// oxlint-disable-next-line no-restricted-imports -- ネットワーク購読: タイムラインを開いているあいだ、会話の配信を購読して作業中かを保つ
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import useSWR from "swr";
import { ulid } from "ulid";
import { meResponseSchema } from "../../shared/api";
import type { WorktreeItem } from "../../shared/api/worktree";
import type { LifecycleFeed } from "../components/lifecycle/use-lifecycle";
import { reducedMotionPreference } from "../components/working-line";
import { createBuildCheck } from "../lib/build-check";
import { createConversationActions } from "../lib/conversation/actions";
import { createConversationApi, createConversationRequest } from "../lib/conversation/api";
import type { Conversation } from "../lib/conversation/types";
import type { ConversationWorkspaceChoice } from "../../shared/conversation/api";
import { ConversationCompletion } from "../lib/conversation/completion";
import { worktreePreparationBlockedMessage } from "../../shared/workspace/worktree-preparation";
import { ConversationStore } from "../lib/conversation/conversation-store";
import { createProgressApi } from "../lib/conversation/work-monitor";
import { createInboxApi, InboxStore } from "../lib/inbox-store";
import { createLifecycleApi, type SearchResult } from "../lib/lifecycle/api";
import type { RealtimeSocket } from "../lib/realtime";
import { createRealtimeRouting } from "../lib/realtime-routing";
import { createRecapApi } from "../lib/recap/api";
import { createRestoreConnection } from "../lib/restore-connection";
import { createUsageWindowsApi } from "../lib/status-line/api";
import { formatStatusLine } from "../lib/status-line/format";
import { createStatusLineSource } from "../lib/status-line/use-status-line";
import { createFilesApi } from "../lib/files/api";
import { createStockApi } from "../lib/stock/api";
import { createWorktreeApi } from "../lib/worktree-api";
import { ImageViewer, type Orientation } from "./images";
import {
  createFlash,
  FlashLine,
  TabBar,
  withNotices,
  type Flash,
  type PhoneNotices,
} from "./parts";
import {
  createHistoryNavigation,
  phoneScreen,
  type FileScope,
  type PhoneNavigation,
  type PhoneOverlay,
  type PhoneTab,
} from "./routes";
import { documentSelection } from "./stock";
import { CreateButton, StartButton, StartConversationScreen } from "./screens/CreateScreens";
import {
  ConversationScreen,
  threadTitle,
  type PhoneConversationServices,
} from "./screens/ConversationScreen";
import {
  inboxSections,
  InboxScreen,
  ProjectScreen,
  ProjectsScreen,
  SearchScreen,
} from "./screens/ListScreens";
import {
  FileScreen,
  FilesScreen,
  TimelineScreen,
  UnavailableScreen,
  type PhoneFilesApi,
} from "./screens/ReadScreens";
import { StatusRow } from "./StatusRow";
import {
  ImprovementScreen,
  ImprovementsListScreen,
  ImprovementsProgressScreen,
  ImprovementsRow,
  type PhoneImprovementServices,
} from "./screens/ImprovementScreens";
import {
  createImprovementsApi,
  createImprovementsStore,
  createUnconsumedConversationsStore,
} from "../lib/improvements-api";
import { createScheduleApi } from "../lib/schedule/api";
import { systemTimeZone } from "../../shared/schedule/occurrence";
import {
  ScheduleDetailScreen,
  ScheduleListScreen,
  ScheduleNewScreen,
  type PhoneScheduleServices,
} from "./screens/ScheduleScreens";
import { createUnsentStore } from "./unsent-store";
import { createSectionStore, type SectionStore } from "./section-store";
import { tabVisibility } from "../lib/visibility";

type Flag = {
  snapshot(this: void): boolean;
  subscribe(this: void, listener: () => void): () => void;
};
export type PhoneServices = {
  navigation: PhoneNavigation;
  inbox: InboxStore;
  sections: SectionStore;
  search: (query: string) => Promise<{ results: SearchResult[] }>;
  files: (collection: FileScope["collection"]) => PhoneFilesApi;
  worktrees: (project: string) => Promise<WorktreeItem[]>;
  watchTimeline: LifecycleFeed;
  startConversation: (
    projectId: string,
    workspace: ConversationWorkspaceChoice,
  ) => Promise<{ conversation: Conversation; notice: string | null }>;
  conversations: PhoneConversationServices;
  improvements: PhoneImprovementServices;
  schedule: PhoneScheduleServices;
  flash: Flash;
  orientation: Orientation;
  update: Flag;
  reload: () => void;
};

const unavailable = "サーバーの状態を確認できませんでした。再読み込みしてください。";

class PhoneBoundary extends Component<
  { children: ReactNode; onReload: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <p className="text-[15px]">画面を表示できませんでした。再読み込みしてください。</p>
        <button
          type="button"
          className="h-11 rounded border border-line bg-surface px-4 text-accent"
          onClick={this.props.onReload}
        >
          再読み込み
        </button>
      </div>
    );
  }
}

function AppStatusRow({ services }: { services: PhoneConversationServices }) {
  const connected = useSyncExternalStore(
    services.connection.subscribe,
    services.connection.snapshot,
  );
  const { usage, now } = useSyncExternalStore(
    services.windows.subscribe,
    services.windows.snapshot,
  );
  return (
    <StatusRow
      connected={connected}
      text={formatStatusLine({ conversation: null, ...usage, now })}
    />
  );
}

function TabScreen({
  tab,
  services,
  children,
}: {
  tab: PhoneTab;
  services: PhoneServices;
  children: ReactNode;
}) {
  const inbox = useSyncExternalStore(services.inbox.inbox.subscribe, services.inbox.inbox.snapshot);
  return (
    <>
      {children}
      <AppStatusRow services={services.conversations} />
      <TabBar
        current={tab}
        navigation={services.navigation}
        urgent={inboxSections(inbox.data).urgent.length}
      />
    </>
  );
}

function ConversationTimeline({ id, services }: { id: string; services: PhoneServices }) {
  const { conversations } = services;
  const store = conversations.store(id);
  useEffect(() => conversations.show(store), [conversations, store]);
  const working = useSyncExternalStore(
    store.subscribe,
    () => store.snapshot().data?.conversation.runState === "working",
  );
  const runnerConnected = useSyncExternalStore(
    store.subscribeWorking,
    () => store.workingSnapshot().runnerConnected,
  );
  const events = useCallback(() => store.events, [store]);
  return (
    <TimelineScreen
      target={{ kind: "conversation", id }}
      progress={conversations.progress}
      subscribe={services.watchTimeline}
      clock={conversations.env}
      working={working}
      runnerConnected={runnerConnected}
      events={events}
      navigation={services.navigation}
    />
  );
}

function Screen({
  url,
  overlay,
  services,
  notices,
}: {
  notices: PhoneNotices;
  url: string;
  overlay: PhoneOverlay | null;
  services: PhoneServices;
}) {
  const { navigation, inbox } = services;
  if (overlay?.kind === "start")
    return <StartConversationScreen project={overlay.project} services={services} />;
  if (overlay?.kind === "timeline")
    return <ConversationTimeline id={overlay.target.id} services={services} />;
  const screen = phoneScreen(url);
  switch (screen.kind) {
    case "inbox":
      return (
        <TabScreen tab="inbox" services={services}>
          <InboxScreen
            progress={services.conversations.progress}
            inbox={inbox}
            navigation={navigation}
            actions={<CreateButton navigation={navigation} />}
            header={<ImprovementsRow store={services.improvements.count} navigation={navigation} />}
            sectionStore={services.sections}
            expandClosed={() => inbox.expandClosed()}
            motion={services.conversations.motion}
            schedule={(callback, ms) => services.conversations.env.schedule(callback, ms)}
          />
        </TabScreen>
      );
    case "projects":
      return (
        <TabScreen tab="projects" services={services}>
          <ProjectsScreen
            inbox={inbox}
            navigation={navigation}
            actions={<CreateButton navigation={navigation} />}
          />
        </TabScreen>
      );
    case "search":
      return (
        <TabScreen tab="search" services={services}>
          <SearchScreen
            query={screen.query}
            search={services.search}
            preview={services.conversations.api.preview}
            inbox={inbox}
            navigation={navigation}
            now={() => services.conversations.env.now()}
          />
        </TabScreen>
      );
    case "project":
      return (
        <>
          <ProjectScreen
            progress={services.conversations.progress}
            inbox={inbox}
            id={screen.id}
            navigation={navigation}
            actions={<StartButton navigation={navigation} project={screen.id} />}
            sectionStore={services.sections}
            expandClosed={() => inbox.expandClosed(screen.id)}
            motion={services.conversations.motion}
            schedule={(callback, ms) => services.conversations.env.schedule(callback, ms)}
          />
          <AppStatusRow services={services.conversations} />
        </>
      );
    case "conversation":
      return (
        <ConversationScreen
          notices={notices}
          id={screen.thread ?? screen.id}
          tail={screen.tail}
          focusSeq={screen.seq}
          scheduleNew={screen.scheduleNew}
          services={services.conversations}
          navigation={navigation}
          {...(screen.thread ? { title: threadTitle, parent: screen.id } : {})}
        />
      );
    case "files":
      return (
        <FilesScreen
          scope={screen.scope}
          query={screen.query}
          files={services.files(screen.scope.collection)}
          navigation={navigation}
        />
      );
    case "file":
      return (
        <FileScreen
          scope={screen.scope}
          path={screen.path}
          line={screen.line}
          files={services.files(screen.scope.collection)}
          services={services.conversations}
          notify={services.flash.show}
          navigation={navigation}
        />
      );
    case "improvements":
      return (
        <TabScreen tab="improvements" services={services}>
          <ImprovementsListScreen services={services.improvements} navigation={navigation} />
        </TabScreen>
      );
    case "improvements-progress":
      return (
        <ImprovementsProgressScreen services={services.improvements} navigation={navigation} />
      );
    case "improvement":
      return (
        <TabScreen tab="improvements" services={services}>
          <ImprovementScreen
            id={screen.id}
            services={services.improvements}
            navigation={navigation}
          />
        </TabScreen>
      );
    case "schedule":
      return (
        <TabScreen tab="schedule" services={services}>
          <ScheduleListScreen services={services.schedule} navigation={navigation} />
        </TabScreen>
      );
    case "schedule-new":
      return <ScheduleNewScreen services={services.schedule} navigation={navigation} />;
    case "schedule-task":
      return (
        <ScheduleDetailScreen
          id={screen.id}
          tab={screen.tab}
          services={services.schedule}
          navigation={navigation}
        />
      );
    case "unavailable":
      return <UnavailableScreen navigation={navigation} />;
  }
}

function ViewerLayer({
  navigation,
  orientation,
}: {
  navigation: PhoneNavigation;
  orientation: Orientation;
}) {
  const opening = useSyncExternalStore(navigation.subscribe, navigation.viewer);
  return opening ? (
    <ImageViewer opening={opening} orientation={orientation} onClose={navigation.closeViewer} />
  ) : null;
}

function screenKey(url: string, overlay: PhoneOverlay | null): string {
  if (overlay) return `overlay:${overlay.kind}`;
  const screen = phoneScreen(url);
  if (screen.kind === "search") return screen.kind;
  if (screen.kind === "files") return `files:${screen.scope.collection}:${screen.scope.id}`;
  return url;
}

function fitPhoneToViewport(element: HTMLDivElement | null) {
  const viewport = element?.ownerDocument.defaultView?.visualViewport;
  if (!element || !viewport) return;
  const fit = () => {
    const { height, offsetTop, scale } = viewport;
    const zoomed = scale > 1;
    element.style.setProperty("--phone-height", `${zoomed ? height * scale : height}px`);
    element.style.setProperty("--phone-top", `${zoomed ? 0 : offsetTop}px`);
  };
  fit();
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  return () => {
    viewport.removeEventListener("resize", fit);
    viewport.removeEventListener("scroll", fit);
  };
}

export function PhoneApp({ services }: { services: PhoneServices }) {
  const url = useSyncExternalStore(services.navigation.subscribe, services.navigation.current);
  const overlay = useSyncExternalStore(services.navigation.subscribe, services.navigation.overlay);
  const updated = useSyncExternalStore(services.update.subscribe, services.update.snapshot);
  const banner = updated ? (
    <div
      role="alert"
      className="phone-update flex shrink-0 items-center gap-2 bg-ink px-4 text-[13px] text-surface"
    >
      <span className="flex-1 py-2">新しい版があります。再読み込みしてください</span>
      <button type="button" className="h-11 font-bold text-sel" onClick={services.reload}>
        再読み込み
      </button>
    </div>
  ) : null;
  const notices = { banner, flash: <FlashLine flash={services.flash} /> };
  const screen = (
    <Screen
      notices={notices}
      key={screenKey(url, overlay)}
      url={url}
      overlay={overlay}
      services={services}
    />
  );
  const { kind } = phoneScreen(url);
  return (
    <div
      ref={fitPhoneToViewport}
      className="phone-viewport relative top-[var(--phone-top,0px)] flex h-[var(--phone-height,100%)] flex-col bg-ground text-ink"
    >
      {!overlay && kind === "conversation" ? screen : withNotices(notices, screen)}
      <ViewerLayer navigation={services.navigation} orientation={services.orientation} />
    </div>
  );
}

function ServerGate({
  load,
  onReload,
  children,
}: {
  load: () => Promise<true>;
  onReload: () => void;
  children: ReactNode;
}) {
  const { data, error } = useSWR("/api/me", load, { shouldRetryOnError: false });
  if (error && !data)
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <p className="text-[15px]">{unavailable}</p>
        <button
          type="button"
          className="h-11 rounded border border-line bg-surface px-4 text-accent"
          onClick={onReload}
        >
          再読み込み
        </button>
      </div>
    );
  if (!data)
    return (
      <p role="status" className="p-6 text-muted">
        サーバーにつないでいます
      </p>
    );
  return children;
}

function createFlag() {
  let value = false;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    raise: () => {
      value = true;
      listeners.forEach((listener) => listener());
    },
  };
}

export function mountPhone(): void {
  const reload = () => window.location.reload();
  const schedule = (callback: () => void, ms: number) => {
    const id = window.setTimeout(callback, ms);
    return () => window.clearTimeout(id);
  };
  const now = () => Date.now();
  const restore = createRestoreConnection({
    fetcher: window.fetch.bind(window),
    origin: window.location.origin,
    storage: window.sessionStorage,
    reload,
  });
  const request = restore.request;
  const update = createFlag();
  const buildCheck = createBuildCheck({ show: update.raise });
  buildCheck.watchChunks(window);
  const inbox = new InboxStore(createInboxApi(request), {
    now,
    schedule,
    storage: window.sessionStorage,
    visibility: tabVisibility(document),
  });
  const api = createConversationApi(request);
  const env = { clientId: ulid(), id: ulid, now, monotonicNow: () => performance.now(), schedule };
  const stores = new Map<string, ConversationStore>();
  const shown = new Set<ConversationStore>();
  const routing = createRealtimeRouting({
    connect: () =>
      new WebSocket(
        `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`,
      ) as unknown as RealtimeSocket,
    verifyConnection: (signal) => restore.verify(signal, buildCheck.observe),
    schedule,
    invalidMessage: (detail, error) => console.warn(detail, error),
    message: (message) => {
      inbox.receive(message);
      if (message.topic === "app" && message.type === "runner")
        for (const store of shown) store.runnerConnection(message.payload.connected);
      if (message.topic === "app" && message.type === "schedule_changed")
        for (const store of shown) void store.refresh().catch(() => undefined);
    },
    reload: (topic) => {
      if (topic === "inbox") void inbox.reload();
    },
    unavailable: (value) => {
      for (const store of shown) {
        store.connection(!value);
        if (!value) store.breakReply();
      }
    },
    receivedThrough: (topic) => stores.get(topic.slice("conversation:".length))?.receivedThrough(),
  });
  const statusLine = createStatusLineSource({
    conversation: { subscribe: () => () => {}, snapshot: () => null },
    subscribeApp: (receive) => routing.subscribe("app", receive),
    fetchWindows: createUsageWindowsApi(request),
    now,
    schedule,
  });
  const visibilityListeners = new Set<(visible: boolean) => void>();
  const reportVisibility = () => {
    const visible = document.visibilityState === "visible";
    routing.visibility(visible);
    visibilityListeners.forEach((listener) => listener(visible));
  };
  document.addEventListener("visibilitychange", reportVisibility);
  const pagehideListeners = new Set<() => void>();
  window.addEventListener("pagehide", () => {
    if (!restore.reloading()) pagehideListeners.forEach((listener) => listener());
  });
  const unsent = createUnsentStore(window.localStorage, { now });
  unsent.prune();
  const flash = createFlash(schedule);
  const lifecycle = createLifecycleApi(request);
  const scheduleApi = createScheduleApi(request);
  let scheduleTimeZoneValue = systemTimeZone();
  void scheduleApi.timeZone().then((zone) => {
    scheduleTimeZoneValue = zone;
  });
  const scheduleServices: PhoneScheduleServices = {
    api: scheduleApi,
    subscribe: routing.subscribe,
    timeZone: () => scheduleTimeZoneValue,
    now,
    schedule,
    notify: flash.show,
    startConversation: async (projectId) => {
      const started = await createConversationRequest(request)<{
        conversation: Conversation;
        notice: string | null;
      }>("/conversations", "POST", { projectId, workspace: { kind: "project" } });
      return started.conversation.id;
    },
  };
  const conversations: PhoneConversationServices = {
    store: (id) => {
      const existing = stores.get(id);
      if (existing) return existing;
      const created = new ConversationStore(id, api, env);
      stores.set(id, created);
      return created;
    },
    show: (store) => {
      shown.add(store);
      store.connection(routing.connected());
      store.breakReply();
      const topic = `conversation:${store.id}`;
      const unsubscribe = routing.subscribe(topic, (message) => store.receive(message));
      const unshow = routing.show(topic);
      return () => {
        shown.delete(store);
        unsubscribe();
        unshow();
      };
    },
    actions: createConversationActions(api),
    api,
    recap: createRecapApi(request),
    progress: createProgressApi(request),
    watchTimeline: routing.subscribe,
    unsent,
    env,
    storage: window.sessionStorage,
    visibility: {
      subscribe: (listener) => {
        visibilityListeners.add(listener);
        return () => {
          visibilityListeners.delete(listener);
        };
      },
    },
    pagehide: {
      subscribe: (listener) => {
        pagehideListeners.add(listener);
        return () => {
          pagehideListeners.delete(listener);
        };
      },
    },
    connection: routing.connection,
    windows: statusLine,
    motion: reducedMotionPreference(window),
    flash: flash.show,
    stock: {
      completion: new ConversationCompletion(api, env, (id) => {
        const preparation = stores.get(id)?.state.data?.worktreePreparation;
        return preparation && preparation.state !== "ready"
          ? worktreePreparationBlockedMessage(preparation.state, "use")
          : null;
      }),
      api: createStockApi(request),
      upload: (id, file) => api.upload(id, file),
      id: env.id,
      watch: (id, receive) => routing.subscribe(`conversation:${id}`, receive),
    },
    selection: documentSelection(document),
    lifecycle,
    schedule: scheduleServices,
  };
  const files = {
    conversations: createFilesApi(request, "conversations"),
    projects: createFilesApi(request, "projects"),
  };
  const worktrees = createWorktreeApi(request);
  const improvementsApi = createImprovementsApi(request);

  const timeFormat = new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const services: PhoneServices = {
    schedule: scheduleServices,
    improvements: {
      api: improvementsApi,
      subscribe: routing.subscribe,
      count: createImprovementsStore({ api: improvementsApi, subscribe: routing.subscribe }),
      unconsumed: createUnconsumedConversationsStore({
        api: improvementsApi,
        subscribe: routing.subscribe,
      }),
      formatTime: (at) => timeFormat.format(at),
      flash: flash.show,
    },
    navigation: createHistoryNavigation(window, ulid()),
    inbox,
    sections: createSectionStore(window.sessionStorage),
    search: lifecycle.search,
    files: (collection) => files[collection],
    worktrees: worktrees.list,
    watchTimeline: routing.subscribe,
    startConversation: (projectId, workspace) =>
      createConversationRequest(request)<{ conversation: Conversation; notice: string | null }>(
        "/conversations",
        "POST",
        { projectId, workspace },
      ),
    conversations,
    flash,
    orientation: {
      snapshot: () => (window.innerWidth > window.innerHeight ? "landscape" : "portrait"),
      subscribe: (listener) => {
        window.addEventListener("resize", listener);
        return () => window.removeEventListener("resize", listener);
      },
    },
    update,
    reload,
  };
  routing.subscribe("inbox", () => {});
  statusLine.start();
  routing.start();
  const loadServerState = async (): Promise<true> => {
    const response = await restore.readServerState("/api/me");
    if (!response.ok) throw new Error(unavailable);
    if (!restore.reloading()) await buildCheck.observe(response);
    meResponseSchema.parse(await response.json());
    return true;
  };
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <PhoneBoundary onReload={reload}>
        <ServerGate load={loadServerState} onReload={reload}>
          <PhoneApp services={services} />
        </ServerGate>
      </PhoneBoundary>
    </StrictMode>,
  );
}
