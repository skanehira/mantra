import { queuedStockIds } from "../../../shared/conversation/api";
import { conversationActionHelp, conversationCommands } from "./keymap";
import type { ReactNode } from "react";
import type { ReadyScreen, ScreenLoader } from "../../App";
import type { ServerMessage } from "../../../shared/ws";
import {
  isThreadRight,
  isTimelineView,
  projectFileTreeView,
  rightGuide,
  type RightView,
} from "../../buffer/right-window";
import type { LifecycleFeed } from "../../components/lifecycle/use-lifecycle";
import { createLifecycleWorkspace, type LifecycleOptions } from "../lifecycle/workspace";
import { ItemWindow } from "../../items/ItemWindow";
import type { BufferController } from "../../buffer/controller";
import type { SplitDirection } from "../../buffer/window-layout";
import { registerConversationStart } from "../../components/conversation/ConversationStart";
import { registerConversationResume } from "../../components/conversation/ConversationResume";
import { registerConversationSearch } from "../../components/conversation/ConversationSearch";
import type { ResumeApi } from "./resume-api";
import type { StartProject } from "./start-modal";
import { ConversationPage } from "../../pages/conversation/ConversationPage";
import { RecapSession } from "../recap/session";
import { ShownRead } from "../recap/shown-read";
import type { RecapApi } from "../recap/api";
import type { TabStorage } from "../recap/read-tracking";
import type { FilesApi } from "../files/api";
import { createFileRealtime } from "../files/realtime";
import { createFilesWorkspace, filesRouteViews } from "../files/workspace";
import type { RealtimeSocket } from "../realtime";
import { createRealtimeRouting } from "../realtime-routing";
import { ConversationScheduleClock } from "../../components/conversation/ScheduleClock";
import { parseRoute, requestsConversationTail, screenKey, type Route } from "../routes";
import { Frame } from "../../buffer/Frame";
import { ConversationApiError } from "./api";
import { ConversationSession, type ConversationEnvironment } from "./session";
import { ConversationCompletion } from "./completion";
import { worktreePreparationBlockedMessage } from "../../../shared/workspace/worktree-preparation";
import type { ConversationApi, Conversation, Snapshot } from "./types";
import type { StockApi } from "../stock/api";
import { conversationSource } from "../stock/quote";
import { createStockWorkspace } from "../stock/workspace";
import type { InboxStore } from "../inbox-store";
import { MonitorPane, WaitingActivity, WorkMonitor, type WorkMonitorOptions } from "./work-monitor";
import { timelineActions } from "../work-actions";
import { createSubagentWorkspace } from "../subagent/workspace";
import { createCommandWorkspace } from "../commands/workspace";

export function createConversationWorkspace(
  api: ConversationApi,
  controller: BufferController,
  env: ConversationEnvironment,
  socket: () => RealtimeSocket,
  {
    recap,
    files: filesApi,
    projectFiles,
    lifecycle: lifecycleOptions,
    settingsChanged,
    inbox,
    notifications,
    verifyConnection,
    progress,
    stock: stockApi,
    screenProject,
    resumeApi,
    mainWidth,
    terminalDestination,
    scheduleTimeZone,
    schedule,
    openConversationInSplit,
  }: {
    progress?: Pick<WorkMonitorOptions, "api" | "storage" | "motion">;
    recap?: { api: RecapApi; storage: TabStorage };
    lifecycle?: LifecycleOptions;
    settingsChanged?: () => void;
    inbox?: Pick<InboxStore, "reload" | "receive">;
    notifications?: { receive(message: ServerMessage): void; reload(): Promise<void> };
    files?: FilesApi;
    projectFiles?: FilesApi;
    verifyConnection?: (signal: AbortSignal) => Promise<boolean>;
    stock?: StockApi;
    screenProject?: (route: Route) => StartProject | null;
    resumeApi?: ResumeApi;
    mainWidth?: (splitId?: string) => number;
    terminalDestination?: (terminalId: string) => string | null;
    scheduleTimeZone?: () => string;
    schedule?: { taskForConversation(id: string): Promise<{ id: string } | null> };
    openConversationInSplit?: (direction: SplitDirection, id: string) => void | Promise<void>;
  } = {},
) {
  if (terminalDestination) controller.options.terminalDestination = terminalDestination;
  const sessions = new Map<string, ConversationSession>();
  const completion = new ConversationCompletion(api, env, (id) => {
    const preparation = sessions.get(id)?.snapshot().data?.worktreePreparation;
    return preparation && preparation.state !== "ready"
      ? worktreePreparationBlockedMessage(preparation.state, "use")
      : null;
  });
  const loadedSessions = new WeakSet<ConversationSession>();
  const active = new Map<ConversationSession, () => void>();
  const rightTimelines = new Set<ConversationSession>();
  let visible = true;
  const threadReads = new Set<ShownRead>();
  const routeSession = (route: Route) =>
    route.kind === "conversation" && !route.view && route.id ? sessions.get(route.id) : undefined;
  const mainSession = () => {
    const session = routeSession(parseRoute(controller.options.url ?? "/"));
    return session && loadedSessions.has(session) ? session : undefined;
  };
  const statusListeners = new Set<() => void>();
  const resolvedFiles = new Map<string, { opening: number; id: string; available: boolean }>();
  const releaseUnavailableFileFocus = () => {
    const splitId = controller.snapshot().splitId;
    const resolved = resolvedFiles.get(splitId);
    if (!resolved || resolved.opening !== controller.splitOpening(splitId)) return;
    const right = controller.right.current;
    if (
      right &&
      isTimelineView(right.view) &&
      (!resolved.available || right.target !== resolved.id)
    )
      controller.focusMainFromRight();
  };
  const reload = (topic: string) => {
    if (topic === "app") {
      settingsChanged?.();
      void notifications?.reload();
    }
    if (topic === "inbox") void inbox?.reload();
    fileRealtime?.reload(topic);
    for (const [session, refresh] of active) if (topic === `conversation:${session.id}`) refresh();
  };
  let socketOpened = false;
  let runnerOffline = false;
  const routing = createRealtimeRouting({
    connect: socket,
    verifyConnection,
    schedule: (callback, ms) => env.schedule(callback, ms),
    unavailable: (value) => {
      if (!value) fileRealtime?.connected();
      for (const session of new Set([...active.keys(), ...rightTimelines]))
        session.connection(!value);
      if (!value) {
        for (const session of active.keys()) session.breakReply(socketOpened);
        socketOpened = true;
      }
    },
    reload,
    invalidMessage: (detail, error) => console.warn(detail, error),
    message: (message) => {
      if (message.topic === "app" && message.type === "runner")
        runnerOffline = !message.payload.connected;
      inbox?.receive(message);
      notifications?.receive(message);
      if (message.topic === "app" && message.type === "settings_changed") settingsChanged?.();
      if (message.topic === "app" && message.type === "schedule_changed") {
        for (const session of active.keys()) void session.refresh().catch(() => undefined);
      }
      for (const session of active.keys()) session.receive(message);
      fileRealtime?.receive(message);
    },
    receivedThrough: (topic) =>
      sessions.get(topic.slice("conversation:".length))?.receivedThrough(),
  });
  const realtime = routing.realtime;
  const connected = () => routing.connected();
  const projectForConversation = (id: string) => storedConversation(id)?.projectId;
  const subscribeChanges: LifecycleFeed = routing.subscribe;
  const showConversation = (id: string) => routing.show(`conversation:${id}`);
  type OpenFile = (
    id: string,
    path: string,
    line: number,
    col: number,
    entry?: string,
    end?: number,
  ) => void | Promise<void>;
  let openStockFile: OpenFile | undefined;
  let sideFilePath: (() => string | undefined) | undefined;
  const stock =
    stockApi &&
    createStockWorkspace({
      api: stockApi,
      controller,
      conversations: api,
      env,
      completion,
      subscribe: subscribeChanges,
      subscribeThread: subscribe,
      lookup: (id) => storedConversation(id),
      syncAgent: async (id, error) => {
        const session = sessions.get(id);
        if (session) await session.store.syncAgentOnConflict(error);
        else if (error instanceof ConversationApiError && error.status === 409)
          await getConversation(id).catch(() => {});
      },
      refreshAgent: async (id, revision) => {
        const session = sessions.get(id);
        if (session && active.has(session)) return;
        if (revision === undefined || (storedConversation(id)?.agentRevision ?? 0) < revision)
          await getSnapshot(id);
      },
      removeConversation: lifecycleOptions ? (id) => lifecycleOptions.api.remove(id) : undefined,
      openFile: (id, path, line, col, end) => openStockFile?.(id, path, line, col, undefined, end),
      queuedId: (id, item) =>
        sessions
          .get(id)
          ?.snapshot()
          .data?.queue.find((queued) => queuedStockIds(queued).includes(item))?.id,
      ensureLoaded: async (id) => {
        await sessions.get(id)?.ensureAllLoaded();
      },
      prepareThread: (thread, parent) => {
        subagents.attach(thread, parent);
        if (!recap) return;
        thread.shownRead = new ShownRead(
          (body, keepalive) => recap.api.read(thread.id, body, keepalive),
          (fn, ms) => env.schedule(fn, ms),
          () => visible,
        );
        threadReads.add(thread.shownRead);
      },
      launchSeq: (id, seq) => sessions.get(id)?.launchSeqInBody(seq) ?? null,
      sidePath: () => sideFilePath?.(),
      terminalDestination,
      ...(progress?.motion === undefined ? {} : { motion: progress.motion }),
    });
  const mainConversationSession = () => {
    const route = parseRoute(controller.options.url ?? "/");
    if (route.kind === "conversation" && !route.view && route.id) {
      const session = mainSession();
      return session && active.has(session) ? { session, parent: route.id } : undefined;
    }
    const id = controller.activeConversation();
    if (!id) return undefined;
    const session = sessions.get(id);
    return session && active.has(session) ? { session, parent: id } : undefined;
  };
  const subagents = createSubagentWorkspace({
    controller,
    now: () => env.now(),
    schedule: (fn, ms) => env.schedule(fn, ms),
    session: (id) => sessions.get(id) ?? stock?.threadSession(id),
    mainSession: mainConversationSession,
    follow: (session) => (active.has(session) ? () => {} : subscribe(session)),
  });
  const commands = createCommandWorkspace({
    controller,
    now: () => env.now(),
    schedule: (fn, ms) => env.schedule(fn, ms),
    session: (id) => sessions.get(id) ?? stock?.threadSession(id),
    mainSession: mainConversationSession,
    follow: (session) => (active.has(session) ? () => {} : subscribe(session)),
    api: {
      stopBackgroundTask: (id, taskId) => api.stopBackgroundTask(id, taskId),
      backgroundTaskOutput: (id, taskId) => api.backgroundTaskOutput(id, taskId),
    },
  });
  const lifecycle =
    lifecycleOptions &&
    createLifecycleWorkspace({
      ...lifecycleOptions,
      controller,
      conversations: api,
      showConversation,
      subscribe: subscribeChanges,
      lookup: (id) => sessions.get(id)?.snapshot().data?.conversation,
      reloadListings: inbox?.reload,
    });
  const fileScopes = new Map<string, Conversation>();
  const storedConversation = (id: string) => {
    const session = sessions.get(id)?.snapshot().data?.conversation;
    const file = fileScopes.get(id);
    if ((file?.agentRevision ?? 0) > (session?.agentRevision ?? 0)) return file;
    return session ?? file;
  };
  const rootIdOf = (id: string) => {
    const conversation = storedConversation(id);
    if (!conversation) return id;
    if (!conversation.parentConversationId) return conversation.id;
    return (
      storedConversation(conversation.parentConversationId)?.id ?? conversation.parentConversationId
    );
  };
  controller.options.conversationRoot = rootIdOf;
  controller.syncRight();
  const getSnapshot = async (id: string) => {
    const snapshot = await api.get(id);
    if ((snapshot.conversation.agentRevision ?? 0) >= (fileScopes.get(id)?.agentRevision ?? 0))
      fileScopes.set(id, snapshot.conversation);
    const stored = storedConversation(id);
    if (stored) stock?.updateDestination(id, stored);
    return snapshot;
  };
  const getConversation = async (id: string) => (await getSnapshot(id)).conversation;
  const fileRealtime =
    filesApi &&
    createFileRealtime(
      realtime,
      filesApi,
      getConversation,
      (id, after) => api.events(id, { after }),
      (message) => controller.notify(message, "error"),
      (id) => [...active.keys()].find((session) => session.id === id)?.receivedThrough(),
    );
  const files =
    filesApi &&
    fileRealtime &&
    createFilesWorkspace({
      api: filesApi,
      projectApi: projectFiles,
      controller,
      scope: (id) => {
        const conversation = storedConversation(id);
        const root = conversation?.parentConversationId
          ? storedConversation(conversation.parentConversationId)
          : conversation;
        if (!root) return undefined;
        return {
          id: root.id,
          cwd: root.cwd,
          lastSeq: Math.max(root.lastSeq, sessions.get(root.id)?.receivedThrough() ?? 0),
        };
      },
      schedule: (callback, ms) => env.schedule(callback, ms),
      watch: (scope, listener, replaySignal) =>
        fileRealtime.subscribe(scope, listener, replaySignal),
      prepare: (scope, signal) => fileRealtime.prepare(scope, signal),
      readStart: fileRealtime.readStart,
      refreshScope: getConversation,
      entryId: () => env.id(),
      stock: stock?.session,
      mainWidth,
    });
  openStockFile = files?.openFile;
  sideFilePath = files?.sidePath;
  const connection = routing.connection;
  const reloadConversation = (session: ConversationSession) => {
    void session
      .load()
      .catch((error: unknown) =>
        controller.notify(
          error instanceof Error ? error.message : "会話を取得できませんでした",
          "error",
        ),
      );
  };
  function subscribe(session: ConversationSession, refresh = () => reloadConversation(session)) {
    active.set(session, refresh);
    session.connection(connected());
    session.breakReply(runnerOffline);
    const unsubscribe = realtime.subscribe(`conversation:${session.id}`, session.receivedThrough());
    const unshow = showConversation(session.id);
    return () => {
      active.delete(session);
      unsubscribe();
      unshow();
    };
  }
  const subscribeConversation = (
    session: ConversationSession,
    _monitor?: WorkMonitor,
    splitId?: string,
  ) => {
    const stop = subscribe(session);
    files?.enterConversation(session.id, splitId);
    return () => {
      files?.leaveConversation(session.id);
      stop();
      const next = parseRoute(controller.options.url ?? "/");
      if (next.kind !== "conversation" || next.id !== session.id || next.view) {
        session.recap?.leave();
        queueMicrotask(() => session.collapseResults());
      }
    };
  };
  const loadConversation = async (
    id: string,
    current?: () => boolean,
    throughSeq?: number,
  ): Promise<ConversationSession> => {
    const session = sessionFor(id);
    session.recap?.visibility(visible);
    await session.load(current, throughSeq);
    return session;
  };
  const subscribeTimeline = (monitor: WorkMonitor, splitId?: string) => {
    const id = monitor.conversationId;
    const session = sessions.get(id);
    const disconnect = monitor.connect(splitId);
    if (session) {
      rightTimelines.add(session);
      if (!active.has(session)) session.connection(connected());
    }
    const unsubscribe = subscribeChanges(`conversation:${id}`, (message) => {
      if (session && active.has(session)) return;
      if (message) monitor.receive(message);
      else monitor.loaded();
      if (session && (!message || message.type === "state")) void session.refresh().catch(() => {});
    });
    const unshow = showConversation(id);
    return () => {
      if (session) rightTimelines.delete(session);
      unshow();
      unsubscribe();
      disconnect();
    };
  };
  const sessionFor = (id: string, initial?: Snapshot) => {
    const existing = sessions.get(id);
    if (existing) return existing;
    const session = new ConversationSession(id, api, controller, env, { initial, completion });
    if (recap)
      session.recap = new RecapSession(session, recap.api, recap.storage, (fn, ms) =>
        env.schedule(fn, ms),
      );
    if (progress)
      session.monitor = new WorkMonitor(session, {
        ...progress,
        now: () => env.now(),
        schedule: (fn, ms) => env.schedule(fn, ms),
      });
    subagents.attach(session, id);
    if (stock) {
      const sent = stock.session(id);
      const showSent = () => session.showSentQuotes(sent.snapshot().items);
      sent.subscribe(showSent);
      showSent();
      session.openQuote = (quote) => void stock.jumpQuote(id, quote);
    }
    session.subscribe(() => {
      const stored = storedConversation(id);
      if (stored) stock?.updateDestination(id, stored);
    });
    sessions.set(id, session);
    return session;
  };
  const hasSavedTimeline = (id: string) => {
    const state = controller.right.state();
    return [state.current, ...state.stack].some(
      (view) => view?.target === id && isTimelineView(view.view),
    );
  };
  const recordEnd = (seq: number | undefined, line: number | undefined) =>
    seq !== undefined && seq > 0 && line !== undefined ? { seq, line } : undefined;
  const wrapConversation = (id: string, page: ReactNode) => (files ? files.split(id, page) : page);
  const conversationScreen = (
    session: ConversationSession,
    route: Route,
    openAtTail = requestsConversationTail(route),
  ): ReadyScreen => {
    const params = new URLSearchParams(route.query);
    const seq = Number(params.get("seq"));
    const nonnegative = (name: string) => {
      const value = params.get(name);
      const n = Number(value);
      return value !== null && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    };
    const scheduleNew =
      new URLSearchParams(route.query).get("schedule_new") === "1" && schedule !== undefined
        ? {
            subscribe: subscribeChanges,
            loadTask: () => schedule.taskForConversation(session.id),
            openTask: (taskId: string) =>
              void controller.replace(`/schedule/${encodeURIComponent(taskId)}`),
          }
        : undefined;
    return {
      kind: "ready",
      title: session.snapshot().data!.conversation.title || "(題名なし)",
      fullWindow: true,
      content: wrapConversation(
        session.id,
        <ConversationPage
          key={session.id}
          session={session}
          subscribe={subscribeConversation}
          openAtTail={openAtTail}
          scheduleNew={scheduleNew}
          recordSeq={Number.isSafeInteger(seq) && seq > 0 ? seq : undefined}
          recordLine={nonnegative("quoteLine")}
          recordColumn={nonnegative("quoteColumn")}
          recordEnd={recordEnd(nonnegative("quoteEndSeq"), nonnegative("quoteEndLine"))}
          queuedStockId={params.get("stock") || undefined}
          marks={stock
            ?.session(session.id)
            .bufferMarks((lines) =>
              conversationSource(lines, (seq) => session.launchSeqInBody(seq)),
            )}
          positionKey={`${screenKey(route)}:main`}
          aside={
            <ConversationScheduleClock
              session={session}
              timeZone={scheduleTimeZone}
              now={() => env.now()}
              openUrl={(url) => void controller.navigate(url)}
            />
          }
          activity={
            session.monitor ? (
              <WaitingActivity monitor={session.monitor} session={session} />
            ) : undefined
          }
        />,
      ),
    };
  };
  const loadScreen: ScreenLoader = async (route, splitId = controller.snapshot().splitId) => {
    const openingId = controller.splitOpening(splitId);
    const focusedSplit = () => controller.splitWindows.focused === splitId;
    const onScreen = () => controller.splitOpening(splitId) === openingId && focusedSplit();
    const previous = focusedSplit() ? mainSession() : undefined;
    if (
      focusedSplit() &&
      previous &&
      (route.kind !== "conversation" || route.id !== previous.id || route.view)
    ) {
      previous.recap?.leave();
    }
    const openAtTail = requestsConversationTail(route);
    if (route.kind === "home")
      return {
        kind: "ready",
        title: "一覧",
        content: (
          <ItemWindow
            side="main"
            lines={[{ kind: "note", text: "表示する項目はありません。" }]}
            onReady={() => {}}
          />
        ),
      };
    const projectFiles = files?.renderProject(route);
    if (projectFiles) return projectFiles;
    if (
      route.kind !== "conversation" ||
      !route.id ||
      (route.view && (!files || !filesRouteViews.has(route.view)))
    )
      return {
        kind: "error",
        error: {
          code: "not_found",
          message: "開いた対象が見つかりません。一覧から選び直してください。",
        },
      };
    const openingRevision = controller.splitOpening(splitId);
    const hasTimelineFile = progress !== undefined && route.view === "file";
    const id = route.id;
    const resolveFile = (available: boolean, initial?: Snapshot) => {
      if (!hasTimelineFile) return;
      const current = parseRoute(controller.splitUrl(splitId));
      const resolved = resolvedFiles.get(splitId);
      if (
        openingRevision !== controller.splitOpening(splitId) ||
        screenKey(route) !== screenKey({ ...current, entry: controller.splitEntry(splitId) }) ||
        (openingRevision === resolved?.opening && available === resolved.available)
      )
        return;
      resolvedFiles.set(splitId, { opening: openingRevision, id, available });
      if (available && initial && hasSavedTimeline(id)) sessionFor(id, initial);
      releaseUnavailableFileFocus();
      controller.update({});
    };
    try {
      if (route.view && files) {
        const opening = files.takePrepared(route);
        const restoreTimeline = hasTimelineFile && hasSavedTimeline(id);
        const fileResolved = (initial?: Snapshot) =>
          hasTimelineFile ? (available: boolean) => resolveFile(available, initial) : undefined;
        if (opening && (!restoreTimeline || sessions.has(id))) {
          const root = storedConversation(opening.scope.id);
          if (root) {
            if (onScreen()) stock?.enter(root);
            else stock?.remember(root);
          }
          return files.render(route, opening.scope, opening, fileResolved());
        }
        const initial = await getSnapshot(id);
        const conversation = initial.conversation;
        const root = conversation.parentConversationId
          ? await getConversation(conversation.parentConversationId)
          : conversation;
        if (onScreen()) stock?.enter(root);
        else stock?.remember(root);
        controller.syncRight();
        controller.update({});
        return files.render(route, root, opening, fileResolved(initial));
      }
      const routeSeq = Number(new URLSearchParams(route.query).get("seq"));
      const throughSeq = Number.isSafeInteger(routeSeq) && routeSeq > 0 ? routeSeq : undefined;
      const session = await loadConversation(route.id, undefined, throughSeq);
      const parent = session.snapshot().data?.conversation.parentConversationId;
      if (files && parent && !storedConversation(parent)) await getConversation(parent);
      controller.update({});
      if (onScreen()) {
        const conversation = session.snapshot().data!.conversation;
        if (conversation.kind !== "thread") stock?.enter(conversation);
        else stock?.leave();
      } else {
        const conversation = session.snapshot().data!.conversation;
        if (conversation.kind !== "thread") stock?.remember(conversation);
      }
      loadedSessions.add(session);
      controller.syncRight();
      return conversationScreen(session, route);
    } catch (error) {
      resolveFile(false);
      const code = error instanceof ConversationApiError ? error.code : "network_error";
      if (code === "not_found") stock?.forget(route.id);
      const cachedSession = sessions.get(route.id);
      return {
        kind: "error",
        error: {
          code,
          message: error instanceof Error ? error.message : "会話を取得できませんでした",
        },
        ...(code === "network_error" &&
        openAtTail &&
        cachedSession &&
        loadedSessions.has(cachedSession)
          ? { cached: conversationScreen(cachedSession, route, false) }
          : {}),
      };
    }
  };
  const shownSession = (route: Route) => {
    const session = routeSession(route);
    return session && loadedSessions.has(session) ? session : null;
  };
  const statusLine = {
    subscribe(this: void, listener: () => void) {
      statusListeners.add(listener);
      const stop = controller.subscribe(listener);
      return () => {
        statusListeners.delete(listener);
        stop();
      };
    },
    snapshot(this: void): Snapshot | null {
      return shownSession(parseRoute(controller.options.url ?? "/"))?.snapshot().data ?? null;
    },
  };
  const renderRightView = (view: RightView) => {
    const stockPanel = stock?.right(view);
    if (stockPanel) return stockPanel;
    const subagentPanel = subagents.right(view);
    if (subagentPanel) return subagentPanel;
    const commandPanel = commands.right(view);
    if (commandPanel) return commandPanel;
    if (view.view === "file-tree" || view.view === projectFileTreeView)
      return files?.tree(view) ?? null;
    if (isTimelineView(view.view)) {
      if (!view.target) return null;
      const splitId = controller.snapshot().splitId;
      const route = parseRoute(controller.splitUrl(splitId));
      if (route.kind === "conversation" && route.view === "file" && route.id === view.target) {
        const resolved = resolvedFiles.get(splitId);
        if (
          !resolved ||
          resolved.opening !== controller.splitOpening(splitId) ||
          !resolved.available
        )
          return null;
      }
      const monitor = sessions.get(view.target)?.monitor;
      return monitor ? (
        <MonitorPane
          key={view.target}
          monitor={monitor}
          view={view.view}
          splitId={splitId}
          subscribe={subscribeTimeline}
        />
      ) : null;
    }
    return (
      lifecycle?.right(view, {
        waitForStock: stock !== undefined && isThreadRight(view),
      }) ?? null
    );
  };
  const currentProject = () => {
    const route = parseRoute(controller.options.url ?? "/");
    if (route.kind !== "conversation") return screenProject?.(route) ?? null;
    const conversation = storedConversation(route.id ?? "");
    return conversation ? { id: conversation.projectId, name: conversation.projectName } : null;
  };
  return {
    completion,
    currentProject,
    statusLine,
    loadScreen,
    loadConversation,
    subscribeSession: (session: ConversationSession) => subscribe(session),
    stockSession: stock?.session,
    stopConversation: api.stop,
    connection,
    renderRight: (view: RightView) => {
      const guide = rightGuide(view, {
        conversation: controller.activeConversation(),
        fileRange: controller.activeFileRange(),
      });
      if (guide)
        return (
          <Frame title={guide.title} side="right">
            <p className="px-4 py-2 text-[13px] text-muted">{guide.message}</p>
          </Frame>
        );
      return renderRightView(view);
    },
    projectForConversation,
    subscribeChanges,
    subscribeInboxDuringCheck: realtime.subscribeInboxDuringCheck.bind(realtime),
    withdrawConversation: (id: string, title: string, projectId: string) =>
      lifecycle?.withdrawFromRow(id, title, projectId),
    deleteConversation: async (id: string) => {
      await lifecycle?.deleteConversation(id);
    },
    start() {
      const unregister = registerConversationStart(controller, api, currentProject);
      const unregisterResume =
        resumeApi &&
        registerConversationResume(controller, resumeApi, () => env.now(), currentProject);
      const unregisterSearch =
        lifecycleOptions &&
        registerConversationSearch(
          controller,
          lifecycleOptions.api,
          api,
          env,
          openConversationInSplit,
        );
      const unregisterLifecycle = lifecycle?.start();
      const unsubscribeFileFocus = progress && controller.subscribe(releaseUnavailableFileFocus);
      const unregisterTimeline = progress
        ? controller.actions.register({
            ...timelineActions.open,
            group: "そのほか",
            run: () => {
              const target = controller.activeConversation();
              if (target) {
                const monitor = sessions.get(target)?.monitor ?? sessionFor(target).monitor;
                if (monitor) {
                  monitor.open();
                  return;
                }
              }
              controller.openRight({ view: "timeline", target: target ?? "" });
            },
          })
        : undefined;
      const removeActionHelp = controller.actions.declareHelp([
        ...conversationActionHelp(progress !== undefined, !!stock),
        ...(progress ? Object.values(timelineActions) : []),
      ]);
      const removeCommandHelp = controller.commands.declareHelp(
        Object.values(conversationCommands),
      );
      const unsubscribeApp = realtime.subscribe("app");
      const unsubscribeInbox = inbox ? realtime.subscribe("inbox") : undefined;
      const terminalLoads = new Map<string, "pending" | "done" | "failed">();
      const terminalRetry = new Map<string, string>();
      let terminalFocus = "";
      let terminalConnection = 0;
      const ensureTerminalSession = () => {
        const route = parseRoute(controller.options.url ?? "/");
        if (route.kind !== "terminal" || !route.id) {
          terminalFocus = "";
          return;
        }
        const destination = terminalDestination?.(route.id);
        if (!destination) {
          terminalFocus = "";
          return;
        }
        const existing = sessions.get(destination);
        if (existing && loadedSessions.has(existing)) {
          terminalLoads.set(destination, "done");
          return;
        }
        const splitId = controller.snapshot().splitId;
        const focus = `${splitId}:${route.id}:${controller.splitOpening(splitId)}:${destination}`;
        if (focus !== terminalFocus) {
          terminalFocus = focus;
          terminalRetry.delete(destination);
        }
        const trigger = `${focus}:${terminalConnection}`;
        const status = terminalLoads.get(destination);
        if (status === "pending" || status === "done") return;
        if (status === "failed" && terminalRetry.get(destination) === trigger) return;
        terminalRetry.set(destination, trigger);
        terminalLoads.set(destination, "pending");
        void loadConversation(destination)
          .then((loaded) => {
            loadedSessions.add(loaded);
            terminalLoads.set(destination, "done");
            terminalRetry.delete(destination);
            const current = parseRoute(controller.options.url ?? "/");
            if (
              current.kind === "terminal" &&
              current.id &&
              terminalDestination?.(current.id) === destination
            )
              controller.update({});
          })
          .catch(() => {
            terminalLoads.set(destination, "failed");
          });
      };
      const unsubscribeTerminalSession = controller.subscribe(ensureTerminalSession);
      const unsubscribeTerminalConnection = routing.connection.subscribe(() => {
        if (!routing.connection.snapshot()) return;
        terminalConnection++;
        ensureTerminalSession();
      });
      ensureTerminalSession();
      const stopFiles = files?.start();
      const stopStock = stock?.start();
      const stopSubagents = subagents.start();
      const stopCommands = commands.start();
      routing.start();
      return () => {
        unregister();
        unregisterResume?.();
        unregisterSearch?.();
        unregisterTimeline?.();
        unregisterLifecycle?.();
        unsubscribeFileFocus?.();
        removeActionHelp();
        removeCommandHelp();
        unsubscribeApp();
        unsubscribeInbox?.();
        unsubscribeTerminalSession();
        unsubscribeTerminalConnection();
        stopFiles?.();
        stopStock?.();
        stopSubagents();
        stopCommands();
        routing.stop();
      };
    },
    pagehide: () => {
      sessions.forEach((session) => session.recap?.pagehide());
      threadReads.forEach((read) => read.pagehide());
    },
    visibility: (value: boolean) => {
      visible = value;
      sessions.forEach((session) => session.recap?.visibility(value));
      threadReads.forEach((read) => read.visibility(value));
      routing.visibility(value);
    },
  };
}
