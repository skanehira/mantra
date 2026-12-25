import { z } from "zod";
import type { ScreenContent } from "../App";
import type { BufferController } from "../buffer/controller";
import type { Conversation, ConversationApi } from "./conversation/types";
import { ConversationApiError } from "./conversation/api";
import type { Route } from "./routes";
import type { CommandShellTarget } from "../../shared/api/command-shell";
import type { StockSession } from "./stock/session";
import type { StartProject } from "./conversation/start-modal";
import {
  openTerminalSchema,
  terminalOpenedSchema,
  type OpenTerminalInput,
} from "../../shared/api/terminal";
import type { WorktreeApi } from "./worktree-api";
import { createWorktreeLocation } from "./worktree-location";
import {
  createTerminalComposer,
  registerTerminalOpen,
  TerminalPage,
  type TerminalMode,
  type TerminalRecord,
} from "../pages/terminal/terminal-page";
import { connectBrowserTerminal } from "../pages/terminal/terminal-client";

const recordSchema = z.object({
  opened: terminalOpenedSchema,
  input: openTerminalSchema,
  projectName: z.string().nullable(),
});
const missing = "ターミナルを開いたタブから操作してください。";

const homeKey = (id: string) => "mantra:terminal:home:" + id;
export function homeTerminalRecord(storage: Pick<Storage, "getItem">, id: string) {
  const text = storage.getItem(homeKey(id));
  if (!text) return;
  try {
    const record = recordSchema.safeParse(JSON.parse(text)).data;
    if (
      record?.opened.id === id &&
      record.input.projectId === null &&
      record.projectName === null &&
      record.opened.conversationId === null
    )
      return record;
  } catch {
    return;
  }
}

export function createWorktreeWorkspace({
  browser,
  space,
  controller,
  api,
  conversations,
  stockSession,
}: {
  browser: Window;
  space?: { id: string; projectIds: string[] };
  controller: BufferController;
  api: WorktreeApi;
  conversations: Pick<ConversationApi, "get" | "projects">;
  stockSession(this: void, conversationId: string): StockSession;
}) {
  const storage = browser.sessionStorage;
  const locate = createWorktreeLocation({
    conversation: conversations.get,
    projects: conversations.projects,
  });
  const key = (id: string, home: boolean) =>
    space && home ? homeKey(id) : "mantra:terminal:" + (space ? space.id + ":" : "") + id;
  function readStored(id: string) {
    const text = storage.getItem(key(id, false));
    if (!text) return;
    try {
      const record = recordSchema.safeParse(JSON.parse(text)).data;
      if (!record || record.opened.id !== id) return;
      if (!space) return record;
      if (record.input.projectId && space.projectIds.includes(record.input.projectId))
        return record;
    } catch {
      return;
    }
  }
  const read = (id: string) => readStored(id) ?? homeTerminalRecord(storage, id);
  function remember(record: TerminalRecord) {
    const { id } = record.opened;
    const home = record.input.projectId === null;
    if (space && home) storage.removeItem(key(id, false));
    storage.setItem(key(id, home), JSON.stringify(record));
  }

  const findDestination = (id: string) =>
    conversations.get(id).then(
      ({ conversation }) => conversation,
      (error: unknown) => {
        if (error instanceof ConversationApiError && error.status === 404) return null;
        throw error;
      },
    );

  const terminal = {
    connect: connectBrowserTerminal(browser),
    exists: api.terminalExists,
    restart: createTerminalRestart(api, findDestination),
  };

  const compose = createTerminalComposer(controller, findDestination, stockSession);
  const openTerminal = async (input: OpenTerminalInput) => {
    const opened = await api.openTerminal(input);
    let result = opened;
    if (!input.conversationId && opened.conversationId) {
      const destination = await findDestination(opened.conversationId).catch(() => undefined);
      if (destination === null) result = { ...opened, conversationId: null };
    }
    const previous = read(result.id);
    if (previous && previous.opened.conversationId !== result.conversationId)
      controller.retargetRight(
        `/terminals/${encodeURIComponent(result.id)}`,
        "conversation",
        result.conversationId ?? "",
      );
    return result;
  };
  const showTerminal = (record: TerminalRecord) => {
    remember(record);
    return controller.navigate(`/terminals/${encodeURIComponent(record.opened.id)}`);
  };

  return {
    locate,
    async shellTarget(route: Route): Promise<CommandShellTarget | null> {
      if (route.kind === "terminal" && route.id) {
        const record = read(route.id);
        return record
          ? {
              projectId: record.input.projectId,
              conversationId: record.input.conversationId,
              worktreeId: record.input.worktreeId,
            }
          : null;
      }
      if (route.kind === "conversation" || route.kind === "project") {
        try {
          const location = await locate(route);
          if (!location) return null;
          return route.kind === "conversation"
            ? {
                projectId: location.projectId,
                conversationId: location.conversationId,
                worktreeId: null,
              }
            : {
                projectId: location.projectId,
                conversationId: null,
                worktreeId: null,
              };
        } catch {
          return null;
        }
      }
      return { projectId: null, conversationId: null, worktreeId: null };
    },
    openTerminal,
    rememberTerminal: remember,
    terminalRecord: read,
    terminalDestination: (id: string) => read(id)?.opened.conversationId ?? null,
    openFromTree: async (
      target: {
        projectId: string | null;
        projectName: string | null;
        worktreeId: string | null;
      },
      beforeShow: () => void,
    ) => {
      const opening = controller.screenOpening();
      const input = {
        projectId: target.projectId,
        worktreeId: target.worktreeId,
        conversationId: null,
        cols: 120,
        rows: 40,
      };
      const opened = await openTerminal(input);
      if (controller.screenOpening() !== opening) return;
      beforeShow();
      await showTerminal({ opened, input, projectName: target.projectName });
    },
    start() {
      return registerTerminalOpen(controller, locate, openTerminal, showTerminal, read);
    },
    loadScreen(route: Route): Promise<ScreenContent> | undefined {
      if (route.kind !== "terminal" || !route.id) return;
      const id = route.id;
      const record = read(id);
      if (!record)
        return Promise.resolve({ kind: "error", error: { code: "not_found", message: missing } });
      const modeKey = key(id, record.input.projectId === null) + ":mode";
      const initialMode: TerminalMode = storage.getItem(modeKey) === "normal" ? "normal" : "input";
      return import("../pages/terminal/terminal-surface").then(
        ({ createTerminalSurface }): ScreenContent => ({
          kind: "ready",
          title: "ターミナル",
          fullWindow: true,
          content: (
            <TerminalPage
              key={id}
              initial={record}
              initialMode={initialMode}
              terminal={{ ...terminal, createSurface: createTerminalSurface }}
              controller={controller}
              remember={remember}
              rememberMode={(mode) => storage.setItem(modeKey, mode)}
              compose={compose}
            />
          ),
        }),
      );
    },
    screenProject(route: Route): StartProject | null {
      const record = route.kind === "terminal" && route.id ? read(route.id) : undefined;
      if (!record || record.input.projectId === null || record.projectName === null) return null;
      return { id: record.input.projectId, name: record.projectName };
    },
  };
}

export function createTerminalRestart(
  api: Pick<WorktreeApi, "list" | "openTerminal">,
  findDestination: (id: string) => Promise<Pick<Conversation, "id"> | null>,
) {
  return async function restart(record: TerminalRecord): Promise<TerminalRecord> {
    const { projectId } = record.input;
    if (projectId === null) return { ...record, opened: await api.openTerminal(record.input) };
    const trees = await api.list(projectId);
    const item = trees.find(({ path }) => path === record.opened.cwd);
    if (!item || item.missing) throw new Error("ターミナルの作業ディレクトリが見つかりません");
    const previous = record.opened.conversationId;
    const destination = previous ? await findDestination(previous) : null;
    const conversationId = item.id === null ? null : (destination?.id ?? null);
    const input = { ...record.input, worktreeId: item.id, conversationId };
    try {
      const opened = await api.openTerminal(input);
      return { ...record, input, opened: { ...opened, conversationId: destination?.id ?? null } };
    } catch (error) {
      if (
        !conversationId ||
        !(error instanceof ConversationApiError) ||
        error.status !== 404 ||
        (await findDestination(conversationId))
      )
        throw error;
      const withoutDestination = { ...input, conversationId: null };
      const reopened = await api.openTerminal(withoutDestination);
      return {
        ...record,
        input: withoutDestination,
        opened: { ...reopened, conversationId: null },
      };
    }
  };
}
