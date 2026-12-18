import { act, fireEvent } from "@testing-library/react";
import { expect, vi } from "vite-plus/test";
import type { BufferController } from "./controller";
import type { PromptShellTarget } from "../../shared/api/terminal";

export function fakePromptShell(controller: BufferController, target: PromptShellTarget) {
  const write = vi.fn<(value: string, done: () => void) => void>((_, done) => done());
  const send = vi.fn(),
    disconnect = vi.fn();
  let receive: (frame: import("../../shared/api/terminal").PromptShellOutput) => void;
  let lost: () => void;
  const connect = vi.fn<import("./prompt-shell-client").ShellPort["connect"]>((_, handlers) => {
    receive = handlers.frame;
    lost = handlers.close;
    return { send, close: disconnect };
  });
  let resize!: () => void;
  let changed!: (change: "scroll" | "resize") => void;
  let selected!: () => void;
  let cols = 48;
  const disposed = vi.fn(() => false);
  const rows = vi.fn<import("./terminal").TerminalView["rows"]>(() => ({
    length: 1,
    at: () => ({ wrapped: false, cells: [{ char: "文", width: 2 }] }),
  }));
  const leave = new Set<() => void>();
  controller.options.promptShell = {
    onLeave(handler: () => void) {
      leave.add(handler);
      return () => leave.delete(handler);
    },
    connect,
    load: async () => (host) => ({
      focus: () => host.focus(),
      blur: () => host.blur(),
      fit: () => ({ cols, rows: 1 }),
      resize: vi.fn(),
      write,
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      rows,
      cursor: () => ({ row: 0, col: 1 }),
      viewport: () => ({ top: 0, height: rows().length }),
      cols: () => cols,
      alternate: () => false,
      scrollToLine: vi.fn(),
      select: vi.fn(),
      selectLines: vi.fn(),
      clearSelection: vi.fn(),
      mouseReporting: () => false,
      selectionRange: () => ({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }),
      onSelectionChange: (fn) => {
        selected = fn;
        return () => {};
      },
      onChange: (fn) => {
        changed = fn;
        return () => {};
      },
      marker: () => ({ disposed, line: () => 0, dispose: vi.fn() }),
      setNormal: vi.fn(),
      geometry: () => ({ left: 0, top: 0, width: 8, height: 24 }),
      observe: (fn) => {
        resize = fn;
        return () => {};
      },
      onKey: vi.fn(),
      dispose: vi.fn(),
    }),
  };
  const start = async () => {
    const attempts = connect.mock.calls.length;
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "!" });
    });
    expect(connect).toHaveBeenCalledTimes(attempts + 1);
    expect(connect).toHaveBeenCalledWith({ ...target, cols: 48, rows: 1 }, expect.anything());
  };
  const opened = () => act(() => receive({ type: "opened", shell: "zsh", cwd: "/example" }));
  const output = (data: string) => act(() => receive({ type: "output", data }));
  const press = (key: string, options = {}) =>
    fireEvent.keyDown(document.activeElement!, { key, ...options });
  return {
    leave,
    disposed,
    rows,
    drag: () => act(() => selected()),
    scroll: () => act(() => changed("scroll")),
    width: (next: number) =>
      act(() => {
        const resized = cols !== next;
        cols = next;
        resize();
        if (resized) changed?.("resize");
      }),
    start,
    opened,
    output,
    press,
    write,
    connect,
    send,
    disconnect,
    lost: () => act(() => lost()),
  };
}

export async function insertOutput(
  controller: BufferController,
  target: PromptShellTarget,
  text: string,
) {
  const shell = fakePromptShell(controller, target);
  await shell.start();
  shell.opened();
  shell.output("\x1b]133;C\x07" + text + "\x1b]133;D;0\x07");
  if (controller.snapshot().mode === "TERMINAL") shell.press("Enter");
}
