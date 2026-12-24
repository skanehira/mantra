import type { BufferController } from "../../buffer/controller";
import {
  commandShellOutputSchema,
  shellCommandsSchema,
  shellCompleteSchema,
  shellDirectorySchema,
  type CommandShellInput,
  type CommandShellOutput,
  type CommandShellTarget,
  type ShellCommands,
  type ShellComplete,
  type ShellDirectory,
} from "../../../shared/api/command-shell";
import { createConversationRequest } from "../conversation/api";
import { parseRoute, type Route } from "../routes";

export type ShellTarget = CommandShellTarget;
export type ShellRunInput = CommandShellTarget & { command: string; cols: number; rows: number };
export type ShellConnection = {
  send(frame: CommandShellInput): void;
  close(): void;
};
export type ShellPort = {
  onLeave(handler: () => void): () => void;
  resolveTarget(): Promise<ShellTarget | null>;
  commands(): Promise<ShellCommands>;
  directory(target: ShellTarget, path: string): Promise<ShellDirectory>;
  complete(target: ShellTarget, text: string, signal?: AbortSignal): Promise<ShellComplete>;
  connect(
    input: ShellRunInput,
    handlers: { frame: (frame: CommandShellOutput) => void; close: () => void },
  ): ShellConnection;
};

export function createShellWorkspace({
  browser,
  controller,
  fetcher,
  worktrees,
}: {
  browser: Window & { WebSocket: typeof WebSocket };
  controller: BufferController;
  fetcher: typeof fetch;
  worktrees: { shellTarget(route: Route): Promise<ShellTarget | null> };
}): ShellPort {
  const request = createConversationRequest(fetcher);
  return {
    onLeave(handler) {
      browser.addEventListener("pagehide", handler);
      browser.addEventListener("popstate", handler);
      return () => {
        browser.removeEventListener("pagehide", handler);
        browser.removeEventListener("popstate", handler);
      };
    },
    resolveTarget() {
      return worktrees.shellTarget(parseRoute(controller.splitUrl()));
    },
    commands: async () => shellCommandsSchema.parse(await request("/shell/commands")),
    complete: async (target, text, signal) =>
      shellCompleteSchema.parse(
        await request(
          "/shell/complete",
          "POST",
          {
            projectId: target.projectId,
            conversationId: target.conversationId,
            worktreeId: target.worktreeId,
            text,
          },
          undefined,
          signal,
        ),
      ),
    directory: async (target, path) => {
      const params = new URLSearchParams();
      if (target.projectId !== null) params.set("projectId", target.projectId);
      if (target.conversationId !== null) params.set("conversationId", target.conversationId);
      if (target.worktreeId !== null) params.set("worktreeId", target.worktreeId);
      params.set("path", path);
      return shellDirectorySchema.parse(await request(`/shell/directory?${params}`));
    },
    connect(input, handlers) {
      const url = new URL("/ws/command-shell", browser.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const socket = new browser.WebSocket(url);
      socket.onopen = () => socket.send(JSON.stringify({ type: "run", ...input }));
      socket.onmessage = ({ data }: MessageEvent<unknown>) => {
        try {
          handlers.frame(commandShellOutputSchema.parse(JSON.parse(String(data))));
        } catch {
          socket.close();
        }
      };
      socket.onclose = handlers.close;
      return {
        send(frame) {
          if (socket.readyState === browser.WebSocket.OPEN) socket.send(JSON.stringify(frame));
        },
        close() {
          socket.onopen = socket.onmessage = socket.onclose = null;
          socket.close();
        },
      };
    },
  };
}
