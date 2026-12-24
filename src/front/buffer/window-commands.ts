import type { OpenTerminalInput, TerminalOpened } from "../../shared/api/terminal";
import { openConversationStart } from "../components/conversation/ConversationStart";
import type { ConversationApi } from "../lib/conversation/types";
import type { StartProject } from "../lib/conversation/start-modal";
import type { FindWorktreeLocation } from "../lib/worktree-location";
import type { TerminalRecord } from "../pages/terminal/terminal-page";
import { parseRoute, screenMemoryKey, type Route } from "../lib/routes";
import type { BufferController } from "./controller";
import type { SplitDirection } from "./window-layout";

export type WindowCommandPorts = {
  conversationApi: Pick<ConversationApi, "projects" | "start">;
  currentProject: (route: Route) => StartProject | null;
  locate: FindWorktreeLocation;
  openTerminal: (input: OpenTerminalInput) => Promise<TerminalOpened>;
  terminalRecord: (id: string) => TerminalRecord | undefined;
  rememberTerminal: (record: TerminalRecord) => void;
};

export function registerWindowCommands(
  controller: BufferController,
  ports: WindowCommandPorts,
): () => void {
  let opening = false;
  const openTerminalInSplit = async (direction: SplitDirection) => {
    if (opening) return;
    opening = true;
    const screen = controller.screenOpening();
    const revision = controller.splitRevision();
    try {
      const route = parseRoute(controller.options.url ?? "/");
      let input: OpenTerminalInput;
      let projectName: string | null = null;
      if (route.kind === "terminal" && route.id) {
        const record = ports.terminalRecord(route.id);
        if (!record) {
          controller.notify("ターミナルを開けませんでした", "error");
          return;
        }
        input = {
          projectId: record.input.projectId,
          worktreeId: record.input.worktreeId,
          conversationId: record.input.projectId === null ? null : record.opened.conversationId,
          cols: 120,
          rows: 40,
        };
        projectName = record.projectName;
      } else {
        const found = await ports.locate(route);
        if (controller.screenOpening() !== screen || controller.splitRevision() !== revision)
          return;
        input = {
          projectId: found?.projectId ?? null,
          worktreeId: found?.source === "project" ? found.worktreeId : null,
          conversationId: found?.conversationId ?? null,
          cols: 120,
          rows: 40,
        };
        projectName = found?.projectName ?? null;
      }
      const opened = await ports.openTerminal(input);
      ports.rememberTerminal({ opened, input, projectName });
      if (controller.screenOpening() !== screen || controller.splitRevision() !== revision) return;
      const url = `/terminals/${encodeURIComponent(opened.id)}`;
      const owner = controller.splitWindows.findScreen(screenMemoryKey(url));
      if (owner === controller.splitWindows.focused) return;
      if (owner) {
        controller.focusSplit(owner);
        return;
      }
      await controller.openInNewSplit(direction, url, "terminal");
    } catch (error) {
      controller.notify(
        error instanceof Error ? error.message : "ターミナルを開けませんでした",
        "error",
      );
    } finally {
      opening = false;
    }
  };
  const register = (name: "new" | "vnew", direction: SplitDirection) =>
    controller.commands.register({
      name,
      label:
        direction === "vertical"
          ? "上下に分割して下に会話かターミナルを開く"
          : "左右に分割して左に会話かターミナルを開く",
      where: "共通",
      run(args) {
        if (args.length === 0) {
          const route = parseRoute(controller.options.url ?? "/");
          openConversationStart(
            controller,
            ports.conversationApi,
            ports.currentProject(route),
            direction,
          );
          return;
        }
        if (args.length === 1 && args[0] === "terminal") {
          void openTerminalInSplit(direction);
          return;
        }
        controller.notify(`使い方: :${name} [terminal]`, "error");
      },
    });
  const removeNew = register("new", "vertical");
  const removeVnew = register("vnew", "horizontal");
  return () => {
    removeNew();
    removeVnew();
  };
}
