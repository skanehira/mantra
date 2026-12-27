import { z } from "zod";
import type { ServerMessage } from "../../../shared/ws";
import {
  allWorkspacesId,
  allWorkspacesName,
  type Workspace,
  type WorkspaceTarget,
} from "../../../shared/api/workspaces";
import { ConversationApiError } from "../conversation/api";
import { moveCandidates, type MoveState, type MoveEvent } from "./move-candidates";
import type { WorkspaceActions } from "./api";
import type { SplitDirection } from "../../buffer/window-layout";
import { parseRoute } from "../routes";
import { transition, type TabState, type TabEvent } from "./transition";

type WorkspaceApi = {
  list(): Promise<Workspace[]>;
  create(name: string): Promise<Workspace>;
  contains(id: string, kind: WorkspaceTarget["kind"], target: string): Promise<boolean>;
  homeTerminal(id: string, workspaceId: string): Promise<boolean>;
};
export type WorkspaceDisplay = {
  space: Workspace;
  url: string;
  reset: boolean;
  revision?: number;
  history?: HistoryEntry;
  note?: { projectId: string; text: string };
  sameScreen?: boolean;
  pushHistory?: boolean;
  notification?: { id: string; opened: boolean };
  switcher?: { opened: boolean };
  splitOpen?: { direction: SplitDirection; url: string };
};
export const notificationWorkspaceDeleted =
  "通知のワークスペースは削除されています。通知の一覧から開き直してください。";
export const notificationTargetMissing =
  "通知の対象をこのワークスペースで開けませんでした。別のワークスペースに移ったか、消えています。";
export const switcherWorkspaceDeleted =
  "選んだワークスペースは削除されています。切り替えの窓から選び直してください。";
export const switcherTargetMissing =
  "選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。";
type InboxCheck = { signal: AbortSignal; subscribe: () => Promise<boolean> };
type SavedProject = { project: string; note?: string; stay?: true };
type SavedView = "project" | "settings";
type Destination = {
  id: string | null;
  url: string;
  reset: boolean;
  history?: HistoryEntry;
  deleted?: boolean;
  saved?: SavedProject & { workspaceId: string; view: SavedView };
  navigation?: { push: boolean; state: HistoryEntry };
  notification?: string;
  switcher?: true;
  splitOpen?: { direction: SplitDirection; url: string };
};
type Snapshot = {
  spaces: Workspace[];
  selected: Workspace | null;
  failed: boolean;
  deleted?: boolean;
  notice?: string;
  empty?: boolean;
};
export type HistoryEntry = {
  workspaceId?: string;
  revision?: number;
  mantraDepth?: number;
  mantraEntry?: string;
};
const selectionKey = "mantra:workspace";
const choicesShownKey = "mantra:workspace:choices-shown";
const membershipSchema = z.object({
  projectIds: z.array(z.string()),
  revision: z.number().int().nonnegative(),
});
async function allowed(api: WorkspaceApi, space: Workspace, url: string, history?: HistoryEntry) {
  if (history?.workspaceId && history.workspaceId !== space.id) return false;
  const { kind, id, query, thread } = parseRoute(url);
  if (kind === "settings") {
    const project = new URLSearchParams(query).get("project");
    return project === null || space.projectIds.includes(project);
  }
  if (kind === "project") return id !== undefined && space.projectIds.includes(id);
  if (id && (kind === "conversation" || kind === "terminal")) {
    if (!(await api.contains(space.id, kind, id)))
      return kind === "terminal" && api.homeTerminal(id, space.id);
    if (thread) return api.contains(space.id, "conversation", thread);
  }
  return true;
}

function withAll(spaces: Workspace[]): Workspace[] {
  const all = {
    id: allWorkspacesId,
    name: allWorkspacesName,
    projectIds: spaces.flatMap((space) => space.projectIds),
  };
  return [all, ...spaces];
}

function sameMembers(left: Workspace, right: Workspace | undefined): right is Workspace {
  return (
    !!right &&
    left.id === right.id &&
    left.projectIds.length === right.projectIds.length &&
    left.projectIds.every((id, index) => id === right.projectIds[index])
  );
}

export function createWorkspaceStore({
  api,
  storage,
  display,
  suspend,
  hold,
  verified,
  reportMoveFailure,
}: {
  api: WorkspaceApi;
  storage: Pick<Storage, "getItem" | "setItem">;
  display: (value: WorkspaceDisplay | null, temporary?: boolean) => void;
  suspend?: () => (() => void) | undefined;
  hold?: () => (() => void) | undefined;
  verified?: () => void;
  reportMoveFailure?: (message: string) => void;
}) {
  let state: TabState = { phase: "unselected", request: 0, failed: false };
  let snapshot: Snapshot = { spaces: [], selected: null, failed: false };
  let operation = 0;
  let destination: Destination = { id: null, url: "/", reset: false };
  let confirmed: Destination | undefined;
  let resumeHide: (() => void) | undefined;
  let resumeHold: (() => void) | undefined;
  function beginHold() {
    resumeHold ??= hold?.();
  }
  function beginHide() {
    resumeHide ??= suspend?.();
  }
  function releaseChecks() {
    const releaseHold = resumeHold;
    resumeHold = undefined;
    const releaseHide = resumeHide;
    resumeHide = undefined;
    releaseHold?.();
    releaseHide?.();
  }
  let connecting: (InboxCheck & { pending?: Promise<boolean>; subscribed?: boolean }) | undefined;
  let candidates = 0;
  let receivedChoices: Set<string> | undefined;
  let moveState: MoveState = { phase: "closed" };
  let moveRequest = 0;
  const memberships = new Map<string, { projectIds: string[]; revision: number }>();
  function rememberMembers(spaces: Workspace[]) {
    for (const space of spaces) {
      const key = "mantra:members:" + space.id;
      let previous = memberships.get(space.id);
      if (!previous) {
        const raw = storage.getItem(key);
        if (raw) {
          try {
            previous = membershipSchema.safeParse(JSON.parse(raw)).data;
          } catch {
            previous = undefined;
          }
        }
      }
      const lost = previous?.projectIds.some((id) => !space.projectIds.includes(id)) ?? false;
      const revision = (previous?.revision ?? 0) + Number(lost);
      if (previous && sameMembers(space, { ...space, projectIds: previous.projectIds })) {
        memberships.set(space.id, previous);
        continue;
      }
      const next = { projectIds: space.projectIds, revision };
      memberships.set(space.id, next);
      storage.setItem(key, JSON.stringify(next));
    }
  }
  const reconnects = new Set<() => void>();
  function finishChecks() {
    releaseChecks();
    if (state.phase === "checking") return;
    reconnects.forEach((done) => done());
    reconnects.clear();
  }
  const creating = new Set<string>();
  function acceptChoices(spaces: Workspace[]) {
    receivedChoices = new Set(spaces.map(({ id }) => id));
  }
  let saving: "project" | "delete" | undefined;
  let deleting: number | undefined;
  const listeners = new Set<() => void>();
  function send(event: TabEvent) {
    const result = transition(state, event);
    state = result.state;
    return result.effect;
  }
  function updateMove(event: MoveEvent) {
    const result = moveCandidates(moveState, event);
    if (result.state !== moveState) {
      moveState = result.state;
      listeners.forEach((notify) => notify());
    }
    return result.effect;
  }
  async function chooseSource(source: string, load: WorkspaceActions["projects"]) {
    if (moveState.phase === "closed") return;
    const { destination } = moveState;
    if (!source) {
      updateMove({ type: "reopen", destination });
      return;
    }
    const ticket = { destination, source, request: ++moveRequest };
    if (updateMove({ type: "request", source, request: ticket.request }) !== "load") return;
    let response: MoveEvent;
    try {
      response = { type: "response", ...ticket, projects: await load(source) };
    } catch (error) {
      response = {
        type: "failure",
        ...ticket,
        missing: error instanceof ConversationApiError && error.status === 404,
      };
    }
    if (updateMove(response) === "verify") await refresh();
  }
  function publish(spaces: Workspace[], selected: Workspace | null, notice?: string) {
    if (moveState.phase !== "closed") {
      const { destination, source } = moveState;
      const before = snapshot.spaces.find((space) => space.id === source);
      const after = spaces.find((space) => space.id === source);
      const missing =
        selected?.id !== destination ? destination : source && !after ? source : undefined;
      const event: MoveEvent = missing
        ? { type: "removed", id: missing }
        : { type: "changed", sourceChanged: !!before && !sameMembers(before, after) };
      moveState = moveCandidates(moveState, event).state;
    }
    snapshot = {
      spaces,
      selected,
      failed: state.failed,
      ...(!selected && !state.failed && destination.id !== null && spaces.length
        ? { deleted: true }
        : {}),
      ...(notice ? { notice } : {}),
      ...(!selected && !state.failed && state.phase === "unselected" && receivedChoices?.size === 0
        ? { empty: true }
        : {}),
    };
    listeners.forEach((listener) => listener());
  }
  function fail(request: number) {
    if (send({ type: "failure", request }) !== "retry") return;
    confirmed = undefined;
    publish(snapshot.spaces, null);
    display(null);
  }
  async function verify(event: TabEvent, target: Destination, show?: (url: string) => void) {
    if (send(event) !== "verify") return;
    destination = target;
    const request = state.request;
    candidates++;
    const resuming = target === confirmed;
    if (resuming) {
      beginHold();
      beginHide();
      listeners.forEach((notify) => notify());
    } else if (show) {
      beginHold();
      listeners.forEach((notify) => notify());
    } else if (snapshot.selected || confirmed) {
      connecting = undefined;
      publish([], null);
      if (event.type === "changed" || event.type === "request") display(null, true);
      else display(null);
    }
    try {
      const spaces = await api.list();
      if (request !== state.request || state.phase !== "checking") return;
      const choices = withAll(spaces);
      rememberMembers(choices);
      const saved = target.saved;
      const moved =
        saved &&
        choices.find((s) => s.id === saved.workspaceId && s.projectIds.includes(saved.project));
      const firstVisit =
        !receivedChoices && target.id === null && storage.getItem(choicesShownKey) !== "1";
      const space =
        moved ??
        choices.find((s) => s.id === target.id) ??
        (firstVisit && spaces.length === 1 ? spaces[0] : undefined);
      const revision = space ? memberships.get(space.id)!.revision : 0;
      const next =
        moved && saved
          ? (saved.view === "project" ? "/projects/" : "/settings?project=") +
            encodeURIComponent(saved.project)
          : target.url;
      const requestedHistory = target.history ?? target.navigation?.state;
      const permitted = !!space && (await allowed(api, space, next, requestedHistory));
      if (request !== state.request || state.phase !== "checking") return;
      const changed =
        !!confirmed && (confirmed.id !== space?.id || confirmed.history?.revision !== revision);
      if (permitted && !changed && connecting && !connecting.subscribed) {
        const connection = connecting;
        const accepted = await (connection.pending ??= connection.subscribe());
        if (request !== state.request || state.phase !== "checking") return;
        if (!accepted) {
          fail(request);
          return;
        }
        connection.subscribed = true;
        await verify(event, target, show);
        return;
      }
      const all = space?.id === allWorkspacesId;
      const effect = send({ type: "response", request, selected: !!space && !all, all });
      if (effect === "none") return;
      acceptChoices(spaces);
      if (!space) {
        if (target.id === null && spaces.length > 1) storage.setItem(choicesShownKey, "1");
        confirmed = undefined;
        publish(
          deleting === operation ? [] : spaces,
          null,
          target.notification
            ? notificationWorkspaceDeleted
            : target.switcher
              ? switcherWorkspaceDeleted
              : undefined,
        );
        display(null);
        return;
      }
      const route = parseRoute(next);
      const missing =
        event.type === "open" &&
        spaces.length === 1 &&
        !target.history?.workspaceId &&
        !route.thread &&
        route.kind === "conversation";
      const url = permitted ? next : missing ? "/not-found" : "/";
      if (!permitted && moveState.phase !== "closed") updateMove({ type: "navigate" });
      const reset = target.reset || !permitted || changed;
      const history = {
        ...(permitted && !target.reset ? requestedHistory : {}),
        workspaceId: space.id,
        revision,
      };
      destination = confirmed = { id: space.id, url, reset: false, history };
      storage.setItem(selectionKey, space.id);
      publish(spaces, space);
      if (resuming && !reset) return;
      if (show && !changed) show(url);
      else
        display({
          space,
          url,
          reset,
          ...(revision ? { revision } : {}),
          ...(history.mantraDepth !== undefined ? { history } : {}),
          ...(permitted && target.navigation?.push ? { pushHistory: true } : {}),
          ...(moved && saved?.note ? { note: { projectId: saved.project, text: saved.note } } : {}),
          ...(resuming && permitted && target.id === space.id ? { sameScreen: true } : {}),
          ...(target.notification
            ? { notification: { id: target.notification, opened: permitted } }
            : {}),
          ...(target.switcher ? { switcher: { opened: permitted } } : {}),
          ...(permitted && target.splitOpen ? { splitOpen: target.splitOpen } : {}),
        });
    } catch {
      fail(request);
    } finally {
      if (request === state.request) {
        connecting = undefined;
        finishChecks();
      }
      if (request === state.request && state.phase === "visible") verified?.();
    }
  }
  function refresh() {
    return verify({ type: "changed", membership: true }, destination);
  }
  async function refreshCandidates() {
    if (state.phase === "checking") return refresh();
    const id = ++candidates;
    try {
      const spaces = await api.list();
      if (id !== candidates) return;
      const current = withAll(spaces).find((s) => s.id === snapshot.selected?.id);
      if (snapshot.selected && !sameMembers(snapshot.selected, current)) return refresh();
      acceptChoices(spaces);
      publish(spaces, current ?? null);
    } catch {
      if (id === candidates && !snapshot.selected && !state.failed) await refresh();
    }
  }
  type Change =
    | { deleted: true }
    | { saved: SavedProject & { workspaceId: string; view: SavedView } }
    | "stay";
  async function save<T>(
    kind: "project" | "delete",
    token: number,
    write: () => Promise<T>,
    after: (result: T) => Change,
    active = () => true,
  ) {
    if (saving) return false;
    saving = kind;
    try {
      const result = await write();
      if (token !== operation || !active()) {
        if (state.phase !== "unselected") await refresh();
        return true;
      }
      const change = after(result);
      if (change === "stay") return true;
      await verify({ type: "request" }, { id: destination.id, url: "/", reset: true, ...change });
      return true;
    } catch (error) {
      if (state.phase !== "unselected" || token === operation) await refresh();
      throw error;
    } finally {
      saving = undefined;
    }
  }
  function saveProject(
    id: string,
    write: () => Promise<string | SavedProject>,
    view: SavedView,
    token = operation,
    active = () => true,
  ) {
    return save(
      "project",
      token,
      write,
      (result) => {
        const saved = typeof result === "string" ? { project: result } : result;
        return saved.stay ? "stay" : { saved: { ...saved, workspaceId: id, view } };
      },
      active,
    );
  }
  async function saveMembership(token: number, origin: string, pending: Promise<boolean>) {
    try {
      return await pending;
    } catch (error) {
      if (state.phase === "checking") await new Promise<void>((done) => reconnects.add(done));
      if (operation !== token || snapshot.selected?.id !== origin) return true;
      if (!reportMoveFailure) throw error;
      reportMoveFailure(
        error instanceof Error
          ? error.message
          : "所属を変更できませんでした。もう一度お試しください。",
      );
      return true;
    }
  }
  async function switchAndOpen(
    id: string,
    url: string,
    origin: Pick<Destination, "notification" | "switcher" | "splitOpen">,
  ) {
    if (!snapshot.spaces.some((space) => space.id === id)) return false;
    if (moveState.phase !== "closed") updateMove({ type: "navigate" });
    operation++;
    storage.setItem(selectionKey, id);
    await verify({ type: "switch" }, { id, url, reset: true, ...origin });
    return true;
  }
  return {
    snapshot: () => snapshot,
    visible: () => state.phase === "visible",
    moveSnapshot: () => moveState,
    beginMove() {
      if (snapshot.selected && !saving)
        updateMove({ type: "open", destination: snapshot.selected.id });
    },
    cancelMove: () => updateMove({ type: "close" }),
    chooseSource,
    pickProject: (id: string) => updateMove({ type: "pick", id }),
    operation: () => operation,
    saving: () => saving !== undefined,
    savingNotice: () =>
      saving === "delete"
        ? "ワークスペースを削除中です。削除後にもう一度お試しください。"
        : "登録か移動の保存中です。保存後にもう一度お試しください。",
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(next: string, history: HistoryEntry = {}) {
      if (moveState.phase !== "closed") updateMove({ type: "history" });
      operation++;
      return verify(
        { type: "open" },
        { id: storage.getItem(selectionKey), url: next, reset: false, history },
      );
    },
    select(id: string) {
      if (snapshot.selected?.id === id && state.phase === "visible") return;
      operation++;
      storage.setItem(selectionKey, id);
      return verify({ type: "switch" }, { id, url: "/", reset: true });
    },
    openNotification: (id: string, url: string, notification: string) =>
      switchAndOpen(id, url, { notification }),
    openNotificationInSplit: (
      id: string,
      direction: SplitDirection,
      url: string,
      notification: string,
    ) => switchAndOpen(id, "/", { notification, splitOpen: { direction, url } }),
    openFromSwitcher: (id: string, url: string) => switchAndOpen(id, url, { switcher: true }),
    openFromSwitcherInSplit: (id: string, direction: SplitDirection, url: string) =>
      switchAndOpen(id, "/", { switcher: true, splitOpen: { direction, url } }),
    navigate(
      this: void,
      next: string,
      show: (url: string) => void,
      history?: HistoryEntry,
      navigation?: Destination["navigation"],
    ) {
      operation++;
      if (moveState.phase !== "closed") updateMove({ type: history ? "history" : "navigate" });
      return verify(
        { type: history ? "history" : "navigate" },
        { id: destination.id, url: next, reset: false, history, navigation },
        show,
      );
    },
    rememberView(this: void, url: string, history: HistoryEntry) {
      if (state.phase !== "visible" || history.workspaceId !== destination.id) return false;
      if (url !== destination.url) return false;
      destination = confirmed = {
        ...destination,
        url,
        history: { ...history, revision: history.revision ?? 0 },
      };
      return true;
    },
    replaceView(this: void, url: string, history: HistoryEntry) {
      if (state.phase !== "visible" || history.workspaceId !== destination.id) return false;
      destination = confirmed = {
        ...destination,
        url,
        history: { ...history, revision: history.revision ?? 0 },
      };
      return true;
    },
    refresh,
    async reconnect(verifyServer?: () => Promise<boolean>, inbox?: InboxCheck) {
      const request = state.request;
      if (verifyServer) {
        beginHold();
        beginHide();
        let ready = false;
        try {
          ready = await verifyServer();
        } finally {
          if (!ready && request === state.request && state.phase !== "checking") finishChecks();
        }
        if (!ready) return false;
      }
      if (inbox?.signal.aborted) return false;
      const connection = inbox && { ...inbox };
      connecting = connection;
      const disconnected = () => {
        if (connecting !== connection || state.phase !== "checking") return;
        connecting = undefined;
        fail(state.request);
        finishChecks();
      };
      connection?.signal.addEventListener("abort", disconnected);
      try {
        if (request === state.request || (inbox && state.phase === "visible")) void refresh();
        if (state.phase === "checking") await new Promise<void>((done) => reconnects.add(done));
        return state.phase === "visible" && !inbox?.signal.aborted;
      } finally {
        connection?.signal.removeEventListener("abort", disconnected);
      }
    },
    receive(this: void, message?: ServerMessage) {
      if (!message) return state.failed ? refreshCandidates() : refresh();
      if (message.topic !== "inbox" || message.type !== "changed") return;
      const { project_ids, conversation_ids } = message.payload;
      if (!project_ids || conversation_ids?.length || message.payload.membership_changed === false)
        return;
      return state.failed ? refreshCandidates() : refresh();
    },
    create(name: string) {
      const key = name.trim();
      if (creating.has(key)) throw new Error("同じ名前で作成中です。完了をお待ちください。");
      const started = candidates;
      creating.add(key);
      return api
        .create(key)
        .then(async (space) => {
          const overlapping = started !== candidates;
          const previous = receivedChoices;
          await refreshCandidates();
          if ((overlapping || receivedChoices !== previous) && !receivedChoices?.has(space.id))
            return;
          return space;
        })
        .finally(() => creating.delete(key));
    },
    remove(target: Workspace, write: () => Promise<void>) {
      const token = operation;
      const pending = save(
        "delete",
        token,
        async () => {
          deleting = token;
          try {
            await write();
          } finally {
            deleting = undefined;
          }
        },
        () => ({ deleted: true }),
      );
      return saveMembership(token, target.id, pending);
    },
    move(id: string, write: () => Promise<string>, token: number, origin: string) {
      return saveMembership(token, origin, saveProject(id, write, "settings", token));
    },
    save: (
      id: string,
      write: () => Promise<string | SavedProject>,
      token?: number,
      active?: () => boolean,
    ) => saveProject(id, write, "project", token, active),
    close() {
      operation++;
      candidates++;
      confirmed = undefined;
      send({ type: "close" });
      if (moveState.phase !== "closed") updateMove({ type: "close" });
      display(null);
      finishChecks();
    },
  };
}
export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;
