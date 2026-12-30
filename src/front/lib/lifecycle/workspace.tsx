import type {
  BufferController,
  FeatureModal,
  HeldKey,
  KeyHold,
  ReturnPoint,
} from "../../buffer/controller";
import type { RightView } from "../../buffer/right-window";
import { createEndConfirmModal } from "../../components/lifecycle/EndConfirmModal";
import { ThreadPreview, threadView } from "../../components/lifecycle/ThreadPreview";
import type { LifecycleFeed } from "../../components/lifecycle/use-lifecycle";
import { ConversationApiError } from "../conversation/api";
import type { Conversation, ConversationApi } from "../conversation/types";
import { parseRoute } from "../routes";
import type { LifecycleApi } from "./api";
import {
  checkingMessage,
  completeMessage,
  endFailureMessage,
  executingMessage,
  hasRemaining,
  initialEndFlow,
  stepEndFlow,
  withdrawMessage,
  type EndFlowEffect,
  type EndFlowEvent,
  type EndFlowState,
  type EndOperation,
} from "./end-flow";
import { endingMessage } from "./ending-worktree";

export type LifecycleOptions = {
  api: LifecycleApi;
  ending?: ReturnType<typeof createEndRunner>;
};

type EndRequest = {
  id: string;
  title: string;
  projectId: string;
  operation: EndOperation;
  openList: boolean;
  back: ReturnPoint;
};

function failureOf(error: unknown): { status: number | null; message: string } {
  if (error instanceof ConversationApiError)
    return { status: error.status, message: error.message };
  return {
    status: null,
    message: error instanceof Error ? error.message : "会話を終了できませんでした",
  };
}

type EndScreen = {
  api: Pick<LifecycleApi, "remaining" | "complete" | "withdraw">;
  controller: BufferController;
  reloadListings?: () => Promise<void>;
};

type BoardPlace = { side: string; group: string; index: number; groups: string[] };

function boardPlace(controller: BufferController, back: ReturnPoint): BoardPlace | undefined {
  if (!back.position || !back.line?.group) return undefined;
  const lines = controller.windowLines(back.side);
  const group = back.line.group;
  const found = back.position.id ? lines.findIndex((entry) => entry.id === back.position?.id) : -1;
  const at = found >= 0 ? found : back.position.line;
  if (lines[at]?.group !== group) return undefined;
  const index = lines.slice(0, at).filter((entry) => entry.group === group).length;
  const groups = [
    ...new Set(
      lines
        .map((entry) => entry.group)
        .filter((value): value is string => value !== undefined && value !== null),
    ),
  ];
  return { side: back.side, group, index, groups };
}

function restoreBoardCursor(controller: BufferController, place: BoardPlace) {
  const lines = controller.windowLines(place.side);
  const position = place.groups.indexOf(place.group);
  const ordered = [
    place.group,
    ...place.groups.slice(0, position).reverse(),
    ...place.groups.slice(position + 1),
  ];
  for (const group of ordered) {
    const indexes = lines.flatMap((entry, index) => (entry.group === group ? [index] : []));
    if (indexes.length === 0) continue;
    controller.place(place.side, indexes[Math.min(place.index, indexes.length - 1)]!, 0);
    return;
  }
}

export function createEndRunner() {
  let screen: EndScreen | undefined;
  let suspended = false;
  const waiting: (() => void)[] = [];
  const sent = new Set<EndRequest>();
  function deliver(action: () => void) {
    if (suspended || !screen) waiting.push(action);
    else action();
  }
  function flush() {
    if (!suspended && screen) waiting.splice(0).forEach(deliver);
  }
  function resume() {
    suspended = false;
    flush();
  }
  let state: EndFlowState<EndRequest> = initialEndFlow;
  let hold: KeyHold | null = null;
  let heldKeys: HeldKey[] | undefined;
  let modal: FeatureModal | null = null;
  const pending = (request: number) =>
    (state.kind === "checking" || state.kind === "executing") && state.request === request;
  const dispatch = (event: EndFlowEvent<EndRequest>) => {
    const owner =
      event.type === "failed" && state.kind !== "idle" ? state.target.projectId : undefined;
    const step = stepEndFlow(state, event);
    state = step.state;
    step.effects.forEach((effect) => perform(effect, owner));
  };
  const clearMessage = () => {
    const shown = screen?.controller.snapshot().notice?.message;
    if (shown === checkingMessage || shown === completeMessage || shown === withdrawMessage)
      screen?.controller.update({ notice: null });
  };
  const check = async (id: string, request: number) => {
    if (!screen) return;
    try {
      const summary = await screen.api.remaining(id);
      const checked = () => {
        if (!pending(request) || !screen) return;
        if (!hasRemaining(summary) && hold?.waiting()) {
          waiting.push(checked);
          return;
        }
        const { confirmation, modal: shown, imageModal } = screen.controller.snapshot();
        dispatch({
          type: "checked",
          summary,
          modalAvailable: !confirmation && !shown && !imageModal,
        });
      };
      deliver(checked);
    } catch (error) {
      deliver(() => {
        if (pending(request)) dispatch({ type: "failed", ...failureOf(error) });
      });
    }
  };
  function report(target: EndRequest, message: string, level: "info" | "error" = "info") {
    if (sent.delete(target))
      screen?.controller.notify(message, level, { projectId: target.projectId });
  }
  const notifyEnded = (target: EndRequest, worktree: Parameters<typeof endingMessage>[2]) => {
    if (!screen) return;
    report(target, endingMessage(target.operation, target.title, worktree));
  };
  const end = async (target: EndRequest, stopIfWorking: boolean, request: number) => {
    if (!screen) return;
    sent.add(target);
    try {
      const { worktree } =
        target.operation === "complete"
          ? await screen.api.complete(target.id, stopIfWorking)
          : await screen.api.withdraw(target.id, stopIfWorking);
      deliver(() => {
        if (pending(request)) dispatch({ type: "finished", worktree });
        else notifyEnded(target, worktree);
      });
    } catch (error) {
      const { status, message } = failureOf(error);
      deliver(() => {
        if (pending(request)) {
          sent.delete(target);
          dispatch({ type: "failed", status, message });
        } else report(target, endFailureMessage(status, message), "error");
      });
    }
  };
  const finish = async (target: EndRequest, worktree: Parameters<typeof endingMessage>[2]) => {
    if (!screen) return;
    const { controller, reloadListings } = screen;
    const route = parseRoute(controller.options.url ?? "/");
    if (
      target.openList ||
      (target.operation === "withdraw" && route.kind === "conversation" && route.id === target.id)
    )
      await controller.navigate("/");
    else {
      const place = boardPlace(controller, target.back);
      await reloadListings?.();
      if (place) restoreBoardCursor(controller, place);
    }
    deliver(() => notifyEnded(target, worktree));
  };
  function perform(effect: EndFlowEffect<EndRequest>, projectId?: string) {
    switch (effect.kind) {
      case "check":
        void check(effect.id, effect.request);
        return;
      case "end":
        if (state.kind === "executing")
          void end(state.target, effect.stopIfWorking, effect.request);
        return;
      case "holdKeys":
        hold = screen!.controller.holdKeys(
          () => dispatch({ type: "cancel" }),
          heldKeys && state.kind === "checking"
            ? { keys: heldKeys, point: state.target.back, ready: flush }
            : undefined,
        );
        heldKeys = undefined;
        return;
      case "releaseKeys":
        heldKeys = undefined;
        hold?.end(effect.deliver);
        hold = null;
        return;
      case "openModal":
        modal = createEndConfirmModal({
          operation: effect.target.operation,
          title: effect.target.title,
          summary: effect.summary,
          confirm: () =>
            deliver(() => {
              if (state.kind === "confirming" && state.target === effect.target)
                dispatch({ type: "confirm" });
            }),
          cancel: () => dispatch({ type: "cancel" }),
        });
        screen!.controller.openModal(modal, effect.target.back);
        return;
      case "closeModal":
        if (modal) screen?.controller.closeModal(modal, effect.restore);
        modal = null;
        return;
      case "notify":
        screen?.controller.notify(
          effect.message,
          effect.level,
          projectId ? { projectId } : undefined,
        );
        return;
      case "clearMessage":
        clearMessage();
        return;
      case "finish":
        void finish(effect.target, effect.worktree);
        return;
    }
  }
  const open = (
    id: string,
    title: string,
    projectId: string,
    operation: EndOperation,
    openList: boolean,
  ) => {
    if (!screen || suspended) return;
    if ([...sent].some((target) => target.id === id)) {
      screen.controller.notify(executingMessage(operation));
      return;
    }
    dispatch({
      type: "open",
      target: {
        id,
        title: title || "(題名なし)",
        projectId,
        operation,
        openList,
        back: screen.controller.returnPoint(),
      },
    });
  };
  return {
    open,
    suspend() {
      suspended = true;
    },
    resume,
    retain(projectIds: readonly string[] | undefined, sameScreen: boolean) {
      for (const target of sent)
        if (projectIds && !projectIds.includes(target.projectId)) sent.delete(target);
      if (
        state.kind !== "idle" &&
        (!sameScreen || state.kind === "executing" || !projectIds?.includes(state.target.projectId))
      )
        dispatch({ type: "navigate" });
    },
    start(next: EndScreen) {
      screen = next;
      const { controller } = next;
      const unsubscribe = controller.onLeave(() => dispatch({ type: "navigate" }));
      if (state.kind === "checking") {
        perform({ kind: "holdKeys" });
        controller.update({ notice: { message: checkingMessage, kind: "info" } });
      } else if (state.kind === "confirming") {
        perform({ kind: "openModal", target: state.target, summary: state.summary });
      }
      resume();
      return () => {
        unsubscribe();
        heldKeys = hold?.take();
        hold = null;
        modal = null;
        clearMessage();
        screen = undefined;
      };
    },
  };
}

export function createLifecycleWorkspace({
  api,
  ending = createEndRunner(),
  controller,
  conversations,
  subscribe,
  showConversation,
  lookup,
  reloadListings,
}: LifecycleOptions & {
  controller: BufferController;
  conversations: ConversationApi;
  subscribe: LifecycleFeed;
  showConversation: (id: string) => () => void;
  lookup: (id: string) => Conversation | undefined;
  reloadListings?: () => Promise<void>;
}) {
  const openEnd = (operation: EndOperation) => {
    const route = parseRoute(controller.options.url ?? "/");
    const conversation = route.id ? lookup(route.id) : undefined;
    if (route.kind === "conversation" && !route.view && conversation?.kind === "chat") {
      ending.open(
        conversation.id,
        conversation.title,
        conversation.projectId,
        operation,
        operation === "withdraw",
      );
      return;
    }
    controller.notify("完了・取り下げの操作は会話の表示で使えます", "error");
  };
  return {
    withdrawFromRow(id: string, title: string, projectId: string) {
      ending.open(id, title, projectId, "withdraw", false);
    },
    deleteConversation(id: string) {
      return api.remove(id);
    },
    start() {
      const unregister = [
        ending.start({ api, controller, reloadListings }),
        controller.actions.register({
          name: "conversation.withdraw",
          label: "会話を取り下げる",
          group: "開く・戻る",
          where: "会話",
          views: ["conversation"],
          run: () => openEnd("withdraw"),
        }),
        controller.actions.register({
          name: "conversation.done",
          label: "会話を完了にする",
          group: "開く・戻る",
          where: "会話",
          views: ["conversation"],
          run: () => openEnd("complete"),
        }),
        controller.commands.register({
          name: "withdraw",
          label: "会話を取り下げる",
          where: "会話",
          run: () => openEnd("withdraw"),
        }),
        controller.commands.register({
          name: "done",
          label: "会話を完了にする",
          where: "会話",
          run: () => openEnd("complete"),
        }),
      ];
      return () => unregister.forEach((remove) => remove());
    },
    right(view: RightView, options?: { waitForStock?: boolean }) {
      if (view.view === threadView) {
        if (!view.parent) return null;
        return (
          <ThreadPreview
            key={view.target}
            id={view.target}
            parentId={view.parent}
            api={conversations}
            subscribe={subscribe}
            showConversation={showConversation}
            waitForStock={options?.waitForStock === true}
          />
        );
      }
      return null;
    },
  };
}
