import { flushSync } from "react-dom";
import { SIDE_FILE, type BufferController } from "../../buffer/controller";
import type { TimerPort } from "../../buffer/position-store";
import type { FileContentResponse } from "../../../shared/files";
import { ConversationApiError } from "../conversation/api";
import type { FilesApi } from "./api";
import { openTarget } from "./open-target";
import {
  closedSideFile,
  transitionSideFile,
  type SideFileEffect,
  type SideFileEvent,
  type SideFileState,
  type SideTarget,
} from "./side-file";

export const SIDE_RELOAD_WAIT_MS = 500;

export type SideFileSnapshot = {
  conversation: string | null;
  scope: string | null;
  state: SideFileState;
  data?: FileContentResponse;
  message?: string;
  revision: number;
};

export function sidePositionKey(conversation: string, path: string): string {
  return `/conversations/${conversation}:side:${path}`;
}

export function createSideFileStore({
  api,
  controller,
  schedule,
  mainWidth,
  openScreen,
  reloadStock,
  reloadTree,
  watchFile,
}: {
  api: FilesApi;
  controller: BufferController;
  schedule: TimerPort["schedule"];
  mainWidth: () => number;
  openScreen: (scope: string, path: string, line: number, column: number) => Promise<void>;
  reloadStock?: (scope: string) => void;
  reloadTree?: (scope: string) => void;
  watchFile: (conversation: string, changed: (path: string) => void) => () => void;
}) {
  let snapshot: SideFileSnapshot = {
    conversation: null,
    scope: null,
    state: closedSideFile,
    revision: 0,
  };
  const listeners = new Set<() => void>();
  let request: AbortController | undefined;
  let fetched: FileContentResponse | undefined;
  let cancelWait: (() => void) | undefined;
  let unregisterSide: (() => void) | undefined;
  let stopWatch: (() => void) | undefined;
  const changedWhileWaiting = new Set<string>();
  const set = (patch: Partial<SideFileSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };
  const visual = () =>
    controller.snapshot().active === SIDE_FILE && controller.snapshot().mode.startsWith("VISUAL");
  const shownPath = () => snapshot.data?.shownPath ?? snapshot.data?.path ?? "";
  const operated = (fallback: "main" | "side"): "main" | "side" => {
    const active = controller.snapshot().active;
    return active === SIDE_FILE ? "side" : active === "main" ? "main" : fallback;
  };
  const remember = (path: string, active: "main" | "side") => {
    if (snapshot.conversation)
      controller.positions.setSideFile(snapshot.conversation, { path, active });
  };

  function fetch(path: string, purpose: "open" | "edit" | "auto") {
    if (purpose === "open") changedWhileWaiting.clear();
    request?.abort();
    const current = new AbortController();
    request = current;
    const scope = snapshot.scope;
    if (!scope) return;
    api.content(scope, path, current.signal).then(
      (data) => {
        if (current.signal.aborted) return;
        fetched = data;
        const waiting = snapshot.state;
        if (
          (waiting.kind === "loading" || waiting.kind === "replacing") &&
          changedWhileWaiting.has(data.path)
        )
          dispatch({ type: "changed", path: waiting.target.path });
        dispatch({ type: "response", path: data.path });
      },
      (error: unknown) => {
        if (current.signal.aborted) return;
        dispatch({
          type: "failure",
          status: error instanceof ConversationApiError ? error.status : 0,
          message:
            error instanceof Error
              ? error.message
              : purpose === "open"
                ? "ファイルを開けませんでした"
                : "ファイルを読み直せませんでした",
        });
      },
    );
  }

  function fullScreen(path: string) {
    const conversation = snapshot.conversation;
    const scope = snapshot.scope;
    if (!conversation || !scope) return;
    const position = controller.windowPosition(SIDE_FILE);
    const main = controller.windowPosition("main");
    const last = controller.positions.jumps().at(-1);
    if (
      main &&
      !(
        last?.url === (controller.options.url ?? "/") &&
        last.window === "main" &&
        last.line === main.line
      )
    )
      controller.pushJump("main", main.line);
    void openScreen(scope, path, (position?.line ?? 0) + 1, position?.column ?? 0);
  }

  function run(effect: SideFileEffect) {
    const conversation = snapshot.conversation;
    switch (effect.type) {
      case "fetch":
        fetch(effect.path, effect.purpose);
        return;
      case "abort":
        request?.abort();
        request = undefined;
        return;
      case "wait":
        cancelWait?.();
        cancelWait = schedule(() => {
          cancelWait = undefined;
          dispatch({ type: "tick", visual: visual() });
        }, SIDE_RELOAD_WAIT_MS);
        return;
      case "stopWait":
        cancelWait?.();
        cancelWait = undefined;
        return;
      case "show": {
        const data = fetched;
        if (!conversation || !data) return;
        const remembered = controller.positions.sideFile(conversation);
        flushSync(() => set({ data, message: undefined, revision: snapshot.revision + 1 }));
        if (!effect.restore)
          controller.place(SIDE_FILE, effect.target.line - 1, effect.target.column ?? 0);
        if (
          !effect.restore ||
          (remembered?.active === "side" && controller.snapshot().active === "main")
        )
          controller.activate(SIDE_FILE);
        return;
      }
      case "refresh": {
        const data = fetched;
        if (!conversation || !data) return;
        const position = controller.windowPosition(SIDE_FILE);
        if (position)
          controller.positions.setPosition(sidePositionKey(conversation, data.path), position);
        set({ data, message: undefined, revision: snapshot.revision + 1 });
        if (snapshot.scope) reloadStock?.(snapshot.scope);
        if (effect.auto)
          controller.notify(`AI が変えた中身を読み直しました: ${shownPath()}`, "info");
        return;
      }
      case "place":
        controller.place(SIDE_FILE, effect.target.line - 1, effect.target.column ?? 0);
        controller.activate(SIDE_FILE);
        return;
      case "replaceWithMessage":
        set({ message: effect.message, revision: snapshot.revision + 1 });
        return;
      case "error":
        controller.notify(effect.message, "error");
        return;
      case "reloadTree":
        if (snapshot.scope) reloadTree?.(snapshot.scope);
        return;
      case "remember":
        remember(
          effect.path,
          operated((conversation && controller.positions.sideFile(conversation)?.active) || "side"),
        );
        return;
      case "forget":
        if (conversation) controller.positions.setSideFile(conversation, null);
        return;
      case "full":
        fullScreen(effect.path);
        return;
      case "focusConversation":
        controller.focus("main");
        return;
    }
  }

  function syncWindow() {
    const open = snapshot.state.kind === "shown" || snapshot.state.kind === "replacing";
    if (open && !unregisterSide)
      unregisterSide = controller.registerSideWindow({
        close: () => dispatch({ type: "close", how: "close" }),
        only: (fromSide) => dispatch({ type: "close", how: fromSide ? "full" : "close" }),
      });
    if (!open && unregisterSide) {
      const unregister = unregisterSide;
      unregisterSide = undefined;
      unregister();
    }
  }

  function receiveChange(path: string) {
    const { state } = snapshot;
    if (state.kind === "loading" || state.kind === "replacing") changedWhileWaiting.add(path);
    dispatch({ type: "changed", path });
  }

  function syncWatch() {
    const open = snapshot.state.kind !== "closed";
    if (open && !stopWatch && snapshot.conversation)
      stopWatch = watchFile(snapshot.conversation, receiveChange);
    if (!open && stopWatch) {
      const stop = stopWatch;
      stopWatch = undefined;
      stop();
    }
  }

  function dispatch(event: SideFileEvent) {
    const { state, effects } = transitionSideFile(snapshot.state, event);
    const closed = state.kind === "closed" && snapshot.state.kind !== "closed";
    set({
      state,
      ...(closed ? { data: undefined, message: undefined } : {}),
    });
    syncWindow();
    syncWatch();
    effects.forEach(run);
  }

  const isOpen = () => snapshot.state.kind !== "closed";
  const stopWatchingController = controller.subscribe(() => {
    const { state, conversation } = snapshot;
    if (state.kind !== "shown") return;
    const remembered = conversation && controller.positions.sideFile(conversation);
    if (remembered && remembered.path === state.path) {
      const active = operated(remembered.active);
      if (active !== remembered.active) remember(state.path, active);
    }
    if (state.wait === "visual" && !visual()) dispatch({ type: "request", source: "visualEnd" });
  });

  return {
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: (): SideFileSnapshot => snapshot,
    isOpen,
    path: () => (snapshot.state.kind === "closed" ? undefined : snapshot.data?.path),
    enter(conversation: string, scope: string) {
      if (snapshot.conversation === conversation && isOpen()) return;
      set({ conversation, scope });
      const remembered = controller.positions.sideFile(conversation);
      if (!remembered) return;
      const wide =
        openTarget({ from: "restore", sideOpen: false, mainWidth: mainWidth() }) === "side";
      dispatch({ type: "back", remembered: { path: remembered.path, line: 1 }, wide });
    },
    leave(conversation: string) {
      if (snapshot.conversation !== conversation) return;
      dispatch({ type: "leave" });
      set({ conversation: null, scope: null });
    },
    open(target: SideTarget) {
      dispatch(isOpen() ? { type: "reopen", target } : { type: "open", target });
    },
    reload() {
      dispatch({ type: "request", source: "edit" });
    },
    close(this: void) {
      dispatch({ type: "close", how: "close" });
    },
    dispose() {
      stopWatchingController();
      request?.abort();
      cancelWait?.();
      unregisterSide?.();
      stopWatch?.();
    },
  };
}

export type SideFileStore = ReturnType<typeof createSideFileStore>;
