import {
  promptShellOutputSchema,
  type OpenTerminalInput,
  type PromptShellOutput,
} from "../../shared/api/terminal";
import type { CreateSurface, InputFrame } from "../pages/terminal/terminal-client";

export type ShellPort = {
  onLeave(handler: () => void): () => void;
  load(): Promise<CreateSurface>;
  connect(
    input: OpenTerminalInput,
    handlers: { frame: (frame: PromptShellOutput) => void; close: () => void },
  ): { send: (frame: InputFrame) => void; close: () => void };
};

export function browserPromptShell(browser: Window & { WebSocket: typeof WebSocket }): ShellPort {
  return {
    onLeave(handler) {
      browser.addEventListener("pagehide", handler);
      browser.addEventListener("popstate", handler);
      return () => {
        browser.removeEventListener("pagehide", handler);
        browser.removeEventListener("popstate", handler);
      };
    },
    load: async () => (await import("../pages/terminal/terminal-surface")).createPromptSurface,
    connect(input, handlers) {
      const url = new URL("/ws/prompt-shell", browser.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const socket = new browser.WebSocket(url);
      socket.onopen = () => socket.send(JSON.stringify({ type: "open", ...input }));
      socket.onmessage = ({ data }: MessageEvent<unknown>) => {
        try {
          const frame = promptShellOutputSchema.parse(JSON.parse(String(data)));
          handlers.frame(frame);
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
