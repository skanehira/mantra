import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { CommandShellOutput } from "../../shared/api/command-shell";
import { Layout } from "./Layout";
import { BufferController } from "./controller";
import type { ShellPort } from "../lib/shell/workspace";

function fakeShell(
  resolveTarget: ShellPort["resolveTarget"] = vi.fn(async () => ({
    projectId: "p",
    conversationId: "c",
    worktreeId: null,
  })),
) {
  const send = vi.fn();
  const close = vi.fn();
  let frame!: (value: CommandShellOutput) => void;
  let lost!: () => void;
  let leave!: () => void;
  const connect = vi.fn<ShellPort["connect"]>((_input, handlers) => {
    frame = handlers.frame;
    lost = handlers.close;
    return { send, close };
  });
  const port: ShellPort = {
    onLeave(handler) {
      leave = handler;
      return () => {};
    },
    resolveTarget,
    commands: vi.fn(async () => ({ names: [], truncated: false })),
    directory: vi.fn<ShellPort["directory"]>(async () => ({
      entries: [],
      truncated: false,
      status: "listed",
    })),
    complete: vi.fn(async () => ({ status: "unavailable" as const, reason: "not_zsh" as const })),
    connect,
  };
  return {
    port,
    connect,
    send,
    close,
    frame: (value: CommandShellOutput) => act(() => frame(value)),
    lost: () => act(() => lost()),
    leave: () => act(() => leave()),
  };
}

async function openShell(command = "git status", resolveTarget?: ShellPort["resolveTarget"]) {
  cleanup();
  const shell = fakeShell(resolveTarget);
  const notices: string[] = [];
  const controller = new BufferController({
    url: "/conversations/c",
    shell: shell.port,
    notify: (message) => notices.push(message),
  });
  const focus = vi.fn();
  controller.registerWindow("main", {
    view: "conversation",
    name: "会話",
    posKey: "c",
    url: "/conversations/c",
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    focus,
    scrollCursor: () => {},
  });
  controller.update({ active: "main" });
  render(<Layout controller={controller} main={<div />} />);
  await act(async () => {
    controller.openCommand();
    await controller.command(`!${command}`);
  });
  if (!resolveTarget) await waitFor(() => expect(shell.connect).toHaveBeenCalledTimes(1));
  return { shell, controller, focus, notices };
}

const dialog = () => screen.getByRole("dialog", { name: "コマンドの実行結果" });
const output = () => screen.getByRole("region", { name: "出力" });
const headerStatus = () => dialog().querySelector("header .ml-auto")?.textContent ?? "";
const footerText = () => dialog().querySelector("footer")?.textContent ?? "";
const headerTarget = () => dialog().querySelector("header > div:nth-child(2)")?.textContent ?? "";

function makeScrollable(element: HTMLElement, height = 48, content = 240) {
  let top = 0;
  Object.defineProperty(element, "clientHeight", { value: height, configurable: true });
  Object.defineProperty(element, "scrollHeight", { value: content, configurable: true });
  Object.defineProperty(element, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, content - height));
    },
    configurable: true,
  });
}

describe("コマンドの実行結果の画面", () => {
  it("起動中は実行先を出さずに起動中と案内を出し、started で実行先と実行中を出す", async () => {
    const { shell } = await openShell();
    const view = within(dialog());
    expect(headerStatus()).toBe("起動中");
    expect(view.getByText("!git status")).toBeTruthy();
    expect(view.queryByText(/zsh/)).toBeNull();
    expect(footerText()).toBe("Ctrl+C 止める　Esc やめる");
    expect(dialog().querySelector("section")!.className).toContain("border-l-doing");
    expect(view.getByRole("status").textContent).toBe("起動中");
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp/project" });
    expect(headerStatus()).toBe("実行中");
    expect(headerTarget()).toBe("zsh　/tmp/project");
    expect(view.getByRole("status").textContent).toBe("実行中");
    expect(shell.connect).toHaveBeenCalledWith(
      {
        projectId: "p",
        conversationId: "c",
        worktreeId: null,
        command: "git status",
        cols: 80,
        rows: 24,
      },
      expect.anything(),
    );
  });

  it.each([
    [0, null, null, "border-l-done"],
    [2, null, "終了コード 2", "border-l-wait"],
    [0, 2, "シグナル SIGINT", "border-l-wait"],
  ] as const)(
    "終了コード %s・シグナル %s の結果のヘッダーを出し、Enter で閉じて元のウィンドウへ戻る",
    async (code, signal, status, tone) => {
      const { shell, controller, focus } = await openShell();
      shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
      shell.frame({ type: "output", data: "done\n" });
      shell.frame({ type: "exit", code, signal });
      const view = within(dialog());
      expect(headerStatus()).toBe(status ?? "");
      expect(view.getByText("done")).toBeTruthy();
      expect(footerText()).toBe("Enter 続ける　Esc 閉じる");
      expect(dialog().querySelector("section")!.className).toContain(tone);
      expect(view.getByRole("status").textContent).toBe("終了");
      focus.mockClear();
      fireEvent.keyDown(dialog(), { key: "Enter" });
      expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
      expect(controller.snapshot().commandShell).toBeNull();
      expect(focus).toHaveBeenCalled();
    },
  );

  it("失敗の画面に理由と失敗を出し、Enter か Esc で閉じる", async () => {
    const { shell } = await openShell();
    shell.frame({ type: "error", code: "conflict", message: "実行先が消えました" });
    const view = within(dialog());
    expect(headerStatus()).toBe("失敗");
    expect(view.getByText("実行先が消えました")).toBeTruthy();
    expect(view.queryByText(/zsh/)).toBeNull();
    expect(footerText()).toBe("Enter 閉じる");
    expect(dialog().querySelector("section")!.className).toContain("border-l-wait");
    expect(view.getByRole("status").textContent).toBe("失敗");
    expect(shell.close).toHaveBeenCalled();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
  });

  it(":r! の失敗の画面の見出しに r!<コマンド> を出す", async () => {
    cleanup();
    const shell = fakeShell();
    const controller = new BufferController({
      url: "/conversations/c",
      shell: shell.port,
      notify: () => {},
    });
    controller.registerWindow("main", {
      view: "conversation",
      name: "会話",
      posKey: "c",
      url: "/conversations/c",
      lines: () => [],
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place: () => {},
      focus: () => {},
      scrollCursor: () => {},
    });
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      shell: {},
      submit: vi.fn(),
      close: vi.fn(),
    });
    render(<Layout controller={controller} main={<div />} />);
    await act(async () => {
      controller.openCommand();
      await controller.command("r!git status");
    });
    await waitFor(() => expect(shell.connect).toHaveBeenCalled());
    shell.frame({ type: "error", code: "conflict", message: "実行先が消えました" });
    const view = within(dialog());
    expect(view.getByText("r!git status")).toBeTruthy();
    expect(view.getByText("実行先が消えました")).toBeTruthy();
    expect(headerStatus()).toBe("失敗");
  });

  it("実行先の場所が見つからないときは接続せず、失敗の画面に理由を出す", async () => {
    const missing = await openShell(
      "git status",
      vi.fn<ShellPort["resolveTarget"]>(async () => null),
    );
    await waitFor(() =>
      expect(within(dialog()).getByText("実行先の場所が見つかりません")).toBeTruthy(),
    );
    expect(headerStatus()).toBe("失敗");
    expect(missing.shell.connect).not.toHaveBeenCalled();

    const failed = await openShell(
      "git status",
      vi.fn<ShellPort["resolveTarget"]>(async () => {
        throw new Error("boom");
      }),
    );
    await waitFor(() =>
      expect(within(dialog()).getByText("実行先の場所が見つかりません")).toBeTruthy(),
    );
    expect(headerStatus()).toBe("失敗");
    expect(failed.shell.connect).not.toHaveBeenCalled();
  });

  it("結果で見える文字が無いときは出力がありませんを出し、SGR の色と装飾を付けて描く", async () => {
    const { shell } = await openShell();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    shell.frame({ type: "exit", code: 0, signal: null });
    expect(within(output()).getByText("出力がありません")).toBeTruthy();
    fireEvent.keyDown(dialog(), { key: "Enter" });

    const second = await openShell("echo color");
    second.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    second.shell.frame({
      type: "output",
      data: "前\u001b[31m赤\u001b[1;4m太\u001b[0m後\n\u001b[38;5;208m橙\u001b[38;2;1;2;3m青",
    });
    const body = output();
    expect(body.textContent).toBe("前赤太後橙青");
    const spans = [...body.querySelectorAll("span")];
    expect(spans.map((span) => span.textContent)).toEqual(["赤", "太", "橙", "青"]);
    expect(spans[0]!.style.color).toBe("rgb(165, 31, 64)");
    expect(spans[1]!.style.color).toBe("rgb(179, 38, 74)");
    expect(spans[1]!.style.fontWeight).toBe("700");
    expect(spans[1]!.style.textDecoration).toContain("underline");
    expect(spans[2]!.style.color).toBe("rgb(255, 135, 0)");
    expect(spans[3]!.style.color).toBe("rgb(1, 2, 3)");
    second.shell.frame({ type: "output", data: "\u001b[2J\u001b]0;title\u0007" });
    expect(body.textContent).toBe("前赤太後橙青");
  });

  it("制御列を除いた見える文字が空白だけの結果は出力がありませんを出す", async () => {
    const { shell } = await openShell();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    shell.frame({ type: "output", data: "\u001b[31m \n\t \u001b[0m" });
    shell.frame({ type: "exit", code: 0, signal: null });
    expect(within(output()).getByText("出力がありません")).toBeTruthy();
  });

  it("起動中と実行中の Enter では閉じず、Ctrl+C で割り込みを送り、Esc か Ctrl+[ と地のクリックで中止して閉じ、元のウィンドウへフォーカスを戻す", async () => {
    const { shell, controller, focus } = await openShell();
    fireEvent.keyDown(dialog(), { key: "Enter" });
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).not.toBeNull();
    fireEvent.keyDown(dialog(), { key: "c", ctrlKey: true });
    expect(shell.send).not.toHaveBeenCalled();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    expect(shell.send).toHaveBeenCalledWith({ type: "interrupt" });
    shell.send.mockClear();
    fireEvent.keyDown(dialog(), { key: "Enter" });
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).not.toBeNull();
    expect(shell.close).not.toHaveBeenCalled();
    expect(controller.snapshot().commandShell?.phase).toBe("running");
    fireEvent.keyDown(dialog(), { key: "c", ctrlKey: true });
    expect(shell.send).toHaveBeenCalledWith({ type: "interrupt" });
    shell.send.mockClear();
    focus.mockClear();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(shell.close).toHaveBeenCalled();
    expect(controller.snapshot().commandShell).toBeNull();
    expect(focus).toHaveBeenCalled();

    const second = await openShell();
    second.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    second.focus.mockClear();
    fireEvent.keyDown(dialog(), { key: "[", ctrlKey: true });
    expect(second.shell.close).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
    expect(second.focus).toHaveBeenCalled();

    const third = await openShell();
    third.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    fireEvent.mouseDown(within(dialog()).getByText("!git status"));
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).not.toBeNull();
    third.focus.mockClear();
    fireEvent.mouseDown(dialog());
    expect(third.shell.close).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
    expect(third.focus).toHaveBeenCalled();

    const starting = await openShell();
    starting.focus.mockClear();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(starting.shell.close).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
    expect(starting.focus).toHaveBeenCalled();
  });

  it("起動中に押した割り込みは started を受けてから送り、起動中の大きさの変更も送り直す", async () => {
    const { shell, controller } = await openShell();
    fireEvent.keyDown(dialog(), { key: "c", ctrlKey: true });
    act(() => controller.resizeCommandShell({ cols: 100, rows: 30 }));
    expect(shell.send).not.toHaveBeenCalled();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    expect(shell.send.mock.calls).toEqual([
      [{ type: "interrupt" }],
      [{ type: "resize", cols: 100, rows: 30 }],
    ]);
  });

  it("出力のスクロールは 1 行 24px・見えている範囲・先頭と末尾へ移り、端で止まる", async () => {
    const { shell } = await openShell();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    shell.frame({ type: "output", data: "a\nb\nc\nd\ne\nf\ng\nh\ni\nj" });
    const body = output();
    makeScrollable(body, 48, 240);
    fireEvent.keyDown(dialog(), { key: "ArrowDown" });
    expect(body.scrollTop).toBe(24);
    fireEvent.keyDown(dialog(), { key: "j" });
    expect(body.scrollTop).toBe(48);
    fireEvent.keyDown(dialog(), { key: "ArrowUp" });
    expect(body.scrollTop).toBe(24);
    fireEvent.keyDown(dialog(), { key: "k" });
    fireEvent.keyDown(dialog(), { key: "k" });
    expect(body.scrollTop).toBe(0);
    fireEvent.keyDown(dialog(), { key: "PageDown" });
    expect(body.scrollTop).toBe(48);
    fireEvent.keyDown(dialog(), { key: "PageUp" });
    expect(body.scrollTop).toBe(0);
    fireEvent.keyDown(dialog(), { key: "End" });
    expect(body.scrollTop).toBe(192);
    fireEvent.keyDown(dialog(), { key: "ArrowDown" });
    expect(body.scrollTop).toBe(192);
    fireEvent.keyDown(dialog(), { key: "Home" });
    expect(body.scrollTop).toBe(0);
  });

  it("新しい出力が届くと末尾へ動かし、上へスクロールしたら End か末尾まで戻るまで追わない", async () => {
    const { shell } = await openShell();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    shell.frame({ type: "output", data: "first" });
    const body = output();
    makeScrollable(body, 48, 240);
    shell.frame({ type: "output", data: "\nsecond" });
    expect(body.scrollTop).toBe(192);
    body.scrollTop = 24;
    fireEvent.scroll(body);
    shell.frame({ type: "output", data: "\nthird" });
    expect(body.scrollTop).toBe(24);
    fireEvent.keyDown(dialog(), { key: "End" });
    expect(body.scrollTop).toBe(192);
    shell.frame({ type: "output", data: "\nfourth" });
    expect(body.scrollTop).toBe(192);
    fireEvent.keyDown(dialog(), { key: "Home" });
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 192;
    fireEvent.scroll(body);
    shell.frame({ type: "output", data: "\nfifth" });
    expect(body.scrollTop).toBe(192);
  });

  it("出力があふれるかテキストとして読めないか接続が切れると、接続を閉じて失敗の理由を出し、自動で再実行しない", async () => {
    const overflow = await openShell();
    overflow.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    overflow.shell.frame({ type: "output", data: "a".repeat(100_001) });
    expect(
      within(dialog()).getByText("出力が多すぎます。出力を絞って実行してください"),
    ).toBeTruthy();
    expect(overflow.shell.close).toHaveBeenCalled();
    expect(overflow.shell.connect).toHaveBeenCalledTimes(1);

    const unreadable = await openShell();
    unreadable.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    unreadable.shell.frame({ type: "output", data: "\u001b[?1049h" });
    expect(within(dialog()).getByText("テキストで出力するコマンドを使ってください")).toBeTruthy();
    expect(unreadable.shell.close).toHaveBeenCalled();

    const lost = await openShell();
    lost.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    lost.shell.lost();
    expect(within(dialog()).getByText("シェルとの接続が切れました")).toBeTruthy();
    expect(lost.shell.connect).toHaveBeenCalledTimes(1);
  });

  it("ほかの画面へ移るかページを離れると、実行を中止して結果を捨て、フォーカスは戻さない", async () => {
    const navigating = await openShell();
    navigating.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    navigating.focus.mockClear();
    act(() => navigating.controller.beginNavigation());
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
    expect(navigating.shell.close).toHaveBeenCalled();
    expect(navigating.controller.snapshot().commandShell).toBeNull();
    expect(navigating.focus).not.toHaveBeenCalled();

    const leaving = await openShell();
    leaving.shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    leaving.focus.mockClear();
    leaving.shell.leave();
    expect(screen.queryByRole("dialog", { name: "コマンドの実行結果" })).toBeNull();
    expect(leaving.shell.close).toHaveBeenCalled();
    expect(leaving.focus).not.toHaveBeenCalled();
  });

  it("実行中に大きさが変わると列数と行数を送り直し、出力が増えても送り直さない", async () => {
    const { shell, controller } = await openShell();
    shell.frame({ type: "started", shell: "zsh", cwd: "/tmp" });
    act(() => controller.resizeCommandShell({ cols: 100, rows: 30 }));
    expect(shell.send).toHaveBeenCalledWith({ type: "resize", cols: 100, rows: 30 });
    shell.send.mockClear();
    shell.frame({ type: "output", data: "many lines\n".repeat(50) });
    expect(shell.send).not.toHaveBeenCalled();
  });

  it("結果を開いているあいだはコマンド行を開けず、Command を伴うキーはブラウザに渡す", async () => {
    const { shell, controller } = await openShell();
    expect(controller.snapshot().command).toBeNull();
    controller.openCommand();
    expect(controller.snapshot().command).toBeNull();
    const event = new KeyboardEvent("keydown", { key: "c", metaKey: true, cancelable: true });
    expect(controller.receiveCommandShellKey(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(shell.close).not.toHaveBeenCalled();
  });
});
