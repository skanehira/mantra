import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vite-plus/test";
import type { CommandShellOutput, CommandShellTarget } from "../../shared/api/command-shell";
import type { ShellPort } from "../lib/shell/workspace";
import type { BufferController } from "./controller";

const defaultTarget: CommandShellTarget = {
  projectId: "p",
  conversationId: "c",
  worktreeId: null,
};

export function fakeCommandShell(controller: BufferController, target = defaultTarget) {
  let frame!: (value: CommandShellOutput) => void;
  const send = vi.fn();
  const close = vi.fn();
  const connect = vi.fn<ShellPort["connect"]>((_input, handlers) => {
    frame = handlers.frame;
    return { send, close };
  });
  const port: ShellPort = {
    onLeave: () => () => {},
    resolveTarget: vi.fn(async () => target),
    commands: vi.fn(async () => ({ names: [], truncated: false })),
    directory: vi.fn(async () => ({ entries: [], truncated: false, status: "listed" as const })),
    complete: vi.fn(async () => ({ status: "unavailable" as const, reason: "not_zsh" as const })),
    connect,
  };
  controller.options.shell = port;
  return {
    port,
    connect,
    send,
    close,
    frame: (value: CommandShellOutput) => act(() => frame(value)),
  };
}

export async function startShellRead(
  controller: BufferController,
  command: string,
  target = defaultTarget,
) {
  const shell = fakeCommandShell(controller, target);
  await act(async () => {
    controller.openCommand();
    await controller.command(`r!${command}`);
  });
  await waitFor(() => expect(shell.connect).toHaveBeenCalled());
  shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
  return shell;
}

export async function runShellRead(
  controller: BufferController,
  command: string,
  options: {
    output?: string;
    code?: number;
    signal?: number | null;
    target?: CommandShellTarget;
  } = {},
) {
  const shell = await startShellRead(controller, command, options.target);
  if (options.output !== undefined) shell.frame({ type: "output", data: options.output });
  shell.frame({ type: "exit", code: options.code ?? 0, signal: options.signal ?? null });
  return shell;
}
